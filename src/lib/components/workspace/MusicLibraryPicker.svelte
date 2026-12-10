<script lang="ts">
	import { onDestroy } from 'svelte';
	import { getMusicPage, type MusicFile } from '$lib/apis/video-studio';

	export let owner: string;
	export let onPick: (file: MusicFile) => void;
	let open = false;
	let query = '', asked = '';
	let rows: MusicFile[] = [];
	let next: string | null = null;
	let busy = false, failed = false, failedMore = false, dirty = false, serial = 0;
	const read = async (more = false) => {
		const q = query.trim();
		if (more && (!next || q !== asked || busy)) return;
		const before = more ? next : null;
		const epoch = ++serial, account = owner;
		asked = q; dirty = false;
		if (!more) { rows = []; next = null; }
		busy = true; failed = false;
		try {
			const page = await getMusicPage(localStorage.token, q, before);
			if (epoch !== serial || account !== owner) return;
			if (!Array.isArray(page?.items)) throw new Error('missing music page');
			const old = new Set(rows.map(r => r.id));
			rows = [...rows, ...page.items.filter(r => !old.has(r.id))];
			next = page.next;
		} catch {
			if (epoch === serial && account === owner) { failed = true; failedMore = more; }
		} finally { if (epoch === serial) busy = false; }
	};
	const close = () => { ++serial; open = false; busy = failed = dirty = false; query = asked = ''; rows = []; next = null; };
	onDestroy(close);
</script>
<div class="space-y-2">
	<button type="button" class="sc-opt" aria-expanded={open} data-music-library-toggle on:click={() => {
		if (open) close(); else { open = true; void read(); }
	}}>{open ? '收起音乐库' : '从全部已上传音乐选择'}</button>
	{#if open}
		<section aria-label="全部已上传音乐" class="space-y-2">
			<div class="flex gap-1">
				<input type="search" bind:value={query} maxlength="200" class="min-w-0 flex-1 rounded-lg text-sm" aria-label="搜索已上传的音乐" placeholder="搜索歌曲文件名" data-music-search
					on:input={() => { dirty = true; ++serial; rows = []; next = null; busy = failed = false; }}
					on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void read(); } }} />
				<button type="button" class="sc-opt" on:click={() => read()} data-music-search-submit>搜索</button>
			</div>
			{#if dirty}<p class="text-xs" role="status">按搜索查看匹配的音乐。</p>
			{:else}
				{#each rows as row (row.id)}
					<button type="button" class="block w-full truncate text-left text-sm" data-music-library-pick={row.id} on:click={() => { onPick(row); close(); }}>
						♪ {row.name} <span class="text-xs opacity-70">{new Date(row.createdAt).toLocaleDateString()} · {row.id.slice(-6)}</span>
					</button>
				{/each}
				{#if busy}<p class="text-xs" role="status">正在读取音乐…</p>
				{:else if failed}<p class="text-xs" role="status">音乐列表暂时无法读取。 <button type="button" class="sc-opt" data-music-retry on:click={() => read(failedMore)}>重新读取</button></p>
				{:else if !rows.length}<p class="text-xs" role="status">{asked ? '没有匹配的音乐。' : '还没有上传过音乐。'}</p>
				{:else if next}<button type="button" class="sc-opt" data-music-more on:click={() => read(true)}>查看更多音乐</button>{/if}
			{/if}
		</section>
	{/if}
</div>
