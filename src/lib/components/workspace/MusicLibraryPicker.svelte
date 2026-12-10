<script lang="ts">
	/** 全部已上传音乐: every MP3 the user uploaded, searched by name and read a page at a time. */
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
	}}>{open ? '收起全部音乐' : '从全部音乐里选'}</button>
	{#if open}
		<section aria-label="全部已上传音乐" class="vs-well space-y-2 p-2.5">
			<div class="flex items-center gap-2">
				<input type="search" bind:value={query} maxlength="200" class="halo-input !h-9 min-w-0 flex-1" aria-label="搜索已上传的音乐" placeholder="搜索歌曲文件名" data-music-search
					on:input={() => { dirty = true; ++serial; rows = []; next = null; busy = failed = false; }}
					on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void read(); } }} />
				<button type="button" class="sc-opt" on:click={() => read()} data-music-search-submit>搜索</button>
			</div>
			{#if dirty}<p class="text-xs text-gray-500 dark:text-gray-400" role="status">点「搜索」或按回车查看匹配的音乐。</p>
			{:else}
				<div class="tm-scroll max-h-64 space-y-0.5 overflow-y-auto empty:hidden">
					{#each rows as row (row.id)}
						<button type="button" class="flex w-full items-baseline gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-gray-800 transition hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-white/[0.06]" title={row.name} data-music-library-pick={row.id} on:click={() => { onPick(row); close(); }}>
							<span class="min-w-0 flex-1 truncate">♪ {row.name}</span>
							<span class="shrink-0 text-2xs text-gray-500 dark:text-gray-400">{new Date(row.createdAt).toLocaleDateString()}</span>
						</button>
					{/each}
				</div>
				{#if busy}<p class="text-xs text-gray-500 dark:text-gray-400" role="status">正在读取音乐…</p>
				{:else if failed}<p class="flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400" role="status">音乐列表暂时读不到。 <button type="button" class="sc-opt" data-music-retry on:click={() => read(failedMore)}>重新读取</button></p>
				{:else if !rows.length}<p class="text-xs text-gray-500 dark:text-gray-400" role="status">{asked ? '没有匹配的音乐。' : '还没有上传过音乐。'}</p>
				{:else if next}<button type="button" class="sc-opt" data-music-more on:click={() => read(true)}>查看更多音乐</button>{/if}
			{/if}
		</section>
	{/if}
</div>
