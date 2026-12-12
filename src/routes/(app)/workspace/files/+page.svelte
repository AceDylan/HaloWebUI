<script lang="ts">
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import { onDestroy } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { user, models, modelsStatus, config, selectedAssistantScene } from '$lib/stores';
	import { knownModels, libraryDestinations } from '$lib/utils/destinations';
	import { WEBUI_API_BASE_URL } from '$lib/constants';
	import { handOff, HANDOFF_PATH } from '$lib/utils/handoff';
	import { formatError } from '$lib/utils/format-error';
	import {
		personal,
		library,
		asAttachment,
		type PersonalFile,
		type Library
	} from '$lib/apis/personal';
	import ProjectSpace from '$lib/components/workspace/ProjectSpace.svelte';
	import WorkShelf from '$lib/components/workspace/WorkShelf.svelte';

	let q = '',
		kind = '',
		origin = '',
		favorite = false;
	let picked: string[] = [];
	let result: Library = { items: [], bytes: 0, total: 0 };
	let preview: PersonalFile | null = null;
	let pending = false,
		editing = false,
		error = '',
		sequence = 0;
	let timer: ReturnType<typeof setTimeout>;
	$: tab = $page.url.searchParams.get('tab') || 'files';
	$: target = $page.url.searchParams.get('item');
	$: q = $page.url.searchParams.get('q') || '';
	$: allowed = libraryDestinations($config, $user, knownModels($models, $modelsStatus)).map(
		(d) => d.key
	);
	const size = (n: number | null) =>
		n == null
			? '大小未知'
			: n < 1024
				? n + ' B'
				: n < 1048576
					? Math.ceil(n / 1024) + ' KB'
					: (n / 1048576).toFixed(1) + ' MB';
	const url = (row: PersonalFile) =>
		WEBUI_API_BASE_URL + '/files/' + encodeURIComponent(row.id) + '/content';
	async function load(more = false) {
		const rev = ++sequence;
		pending = true;
		error = '';
		if (!more) {
			picked = [];
			preview = null;
			result = { items: [], bytes: 0, total: 0 };
		}
		try {
			const data = await library(q.trim(), {
				kind,
				origin,
				favorite: String(favorite),
				offset: String(result.items.length)
			});
			if (rev !== sequence) return;
			result = { ...data, items: [...result.items, ...data.items] };
			if (target && !more) preview = data.items.find((f) => f.id === target) ?? null;
		} catch (e) {
			if (rev === sequence) error = formatError(e);
		} finally {
			if (rev === sequence) pending = false;
		}
	}
	function refresh(owner: string | undefined) {
		sequence++;
		clearTimeout(timer);
		preview = null;
		picked = [];
		result = { items: [], bytes: 0, total: 0 };
		if (tab === 'files' && owner) timer = setTimeout(() => load(), 200);
	}
	$: {
		// Changing any of these invalidates pagination and the pending preview.
		void [q, kind, origin, favorite, tab, target];
		refresh($user?.id);
	}
	onDestroy(() => {
		sequence++;
		clearTimeout(timer);
	});
	async function label(ids: string[], patch: { name?: string; favorite?: boolean }) {
		if (editing || !ids.length) return;
		editing = true;
		try {
			await personal('files', 'PATCH', { ids, ...patch });
			await load();
		} catch (e) {
			toast.error(formatError(e));
		} finally {
			editing = false;
		}
	}
	function rename(f: PersonalFile) {
		const name = window.prompt('修改显示名称，留空恢复原名', f.name);
		if (name !== null) void label([f.id], { name: name.trim() });
	}
	async function reuse(to: 'chat' | 'studio' | 'video', rows: PersonalFile[]) {
		if (!rows.length || rows.length > 8) return toast.error('请选择 1–8 个文件');
		if (!handOff(sessionStorage, { to, ownerId: $user?.id, files: rows.map(asAttachment) }))
			return toast.error('无法暂存附件，请检查浏览器存储');
		if (to === 'chat') selectedAssistantScene.set(null);
		await goto(HANDOFF_PATH[to]);
	}
</script>

<div class="personal space-y-4 text-sm text-gray-800 dark:text-gray-100">
	<nav class="flex flex-wrap items-center gap-2">
		{#each [['files', '我的文件'], ['projects', '项目空间'], ['template', '任务模板'], ['chat', '对话草稿']] as t}
			<a
				class="rounded-xl px-3 py-2 {tab === t[0]
					? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
					: 'bg-gray-500/10'}"
				href={'/workspace/files?tab=' + t[0]}>{t[1]}</a
			>
		{/each}
	</nav>
	{#if tab === 'projects'}
		<ProjectSpace />
	{:else if tab === 'template' || tab === 'chat'}
		{#key tab}<WorkShelf category={tab === 'template' ? 'template' : 'chat'} standalone />{/key}
	{:else}
		<div class="flex flex-wrap gap-2 items-center">
			<input
				type="search"
				aria-label="搜索文件"
				class="min-w-0 grow"
				placeholder="搜索文件名"
				bind:value={q}
				maxlength="256"
			/>
			<select aria-label="来源" bind:value={origin}
				><option value="">全部来源</option><option value="upload">我的上传</option><option
					value="generated">AI 生成</option
				></select
			>
			<select aria-label="类型" bind:value={kind}>
				{#each [['', '全部类型'], ['image', '图片'], ['video', '视频'], ['audio', '音频'], ['document', '文档与其他'], ['archive', '压缩包']] as entry}
					<option value={entry[0]}>{entry[1]}</option>
				{/each}
			</select>
			<button aria-pressed={favorite} on:click={() => (favorite = !favorite)}
				>{favorite ? '★' : '☆'} 收藏</button
			>
		</div>
		<div class="flex flex-wrap gap-2 items-center text-xs">
			<span class="opacity-70">最近添加 · {result.total} 份 · 已知大小 {size(result.bytes)}</span>
			{#if picked.length}
				<span>已选 {picked.length}</span>
				<button disabled={editing} on:click={() => label(picked, { favorite: true })}
					>批量收藏</button
				>
				<button disabled={editing} on:click={() => label(picked, { favorite: false })}
					>取消收藏</button
				>
				<button
					on:click={() =>
						reuse(
							'chat',
							result.items.filter((f) => picked.includes(f.id))
						)}>带去新对话</button
				>
				<button on:click={() => (picked = [])}>清空选择</button>
			{/if}
		</div>
		{#if preview}
			{@const f = preview}
			<div class="rounded-2xl border border-gray-400/25 p-3 space-y-2">
				<div class="flex justify-between items-center gap-2">
					<strong class="break-all">{f.name}</strong><button on:click={() => (preview = null)}
						>关闭</button
					>
				</div>
				{#if f.mime.startsWith('image/')}
					<img
						src={url(f)}
						alt={f.name}
						class="mx-auto max-h-[45dvh] object-contain"
						on:error={() => toast.error('预览失败，请从原任务恢复或重新上传')}
					/>
				{:else if f.mime.startsWith('video/')}
					<video controls playsinline src={url(f)} class="mx-auto max-h-[45dvh]"
						><track kind="captions" /></video
					>
				{:else if f.mime.startsWith('audio/')}<audio controls src={url(f)} class="max-w-full"
					></audio>
				{:else if f.mime === 'application/pdf' || f.mime === 'text/plain'}
					<iframe title={f.name} sandbox="" src={url(f)} class="w-full h-[40dvh]"></iframe>
				{:else}<p>请下载原文件查看，或带到对话中分析。</p>{/if}
				<div class="flex flex-wrap gap-2 text-xs items-center">
					<a class="underline" href={url(f) + '?download=true'} download={f.original}>下载</a>
					{#if f.chat}<a class="underline" href={'/c/' + encodeURIComponent(f.chat)}>来源对话</a
						>{/if}
					<button on:click={() => rename(f)}>重命名</button>
					<button on:click={() => reuse('chat', [f])}>发到对话</button>
					{#if allowed.includes('studio') && f.mime.startsWith('image/')}<button
							on:click={() => reuse('studio', [f])}>作参考图</button
						>{/if}
					{#if allowed.includes('video')}<button on:click={() => reuse('video', [f])}
							>作视频素材</button
						>{/if}
				</div>
			</div>
		{/if}
		<div class="cards">
			{#each result.items as f (f.id)}
				<div
					class="flex items-center gap-2 min-w-0 p-3 rounded-2xl border border-gray-400/25 bg-white/60 dark:bg-gray-900/60"
				>
					<input type="checkbox" aria-label={'选择 ' + f.name} bind:group={picked} value={f.id} />
					<button
						class="min-w-0 flex-1 text-left flex gap-3 items-center"
						on:click={() => {
							preview = f;
							document.getElementById('workspace-container')?.scrollTo(0, 0);
						}}
					>
						{#if f.mime.startsWith('image/')}<img
								loading="lazy"
								class="size-10 rounded-lg object-cover"
								src={url(f).replace(/content$/, 'thumb')}
								alt=""
							/>{/if}
						<span class="min-w-0"
							><span class="block truncate">{f.name}</span><small class="opacity-65"
								>{f.generated ? 'AI 生成' : '上传'} · {size(f.size)} · {new Date(
									f.created * 1000
								).toLocaleDateString()}</small
							></span
						>
					</button>
					<button
						aria-label={'收藏 ' + f.name}
						aria-pressed={f.favorite}
						disabled={editing}
						on:click={() => label([f.id], { favorite: !f.favorite })}
						>{f.favorite ? '★' : '☆'}</button
					>
				</div>
			{/each}
		</div>
		{#if error}<button on:click={() => load(!!result.items.length)}>{error} · 重试</button>
		{:else if pending}<p role="status">正在读取…</p>
		{:else if result.items.length < result.total}<button on:click={() => load(true)}
				>加载更多</button
			>
		{:else if !result.items.length}<p class="text-center py-12 opacity-70">
				没有匹配的文件，试试更换筛选条件。
			</p>{/if}
	{/if}
</div>

<style>
	.personal {
		container-type: inline-size;
	}
	.cards {
		display: grid;
		gap: 12px;
		grid-template-columns: minmax(0, 1fr);
	}
	@container (min-width:600px) {
		.cards {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@container (min-width:900px) {
		.cards {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	button,
	select,
	input[type='search'] {
		padding: 8px 10px;
		border-radius: 12px;
		background: rgb(125 140 160 / 0.1);
		min-height: 36px;
	}
	button[aria-pressed='true'] {
		color: #0284c7;
	}
	button:disabled {
		opacity: 0.5;
	}
</style>
