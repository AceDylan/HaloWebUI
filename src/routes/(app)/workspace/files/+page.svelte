<script lang="ts">
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import { onDestroy } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { user, models, modelsStatus, config, selectedAssistantScene } from '$lib/stores';
	import { knownModels, paletteDestinations } from '$lib/utils/destinations';
	import { WEBUI_API_BASE_URL } from '$lib/constants';
	import { handOff, HANDOFF_PATH } from '$lib/utils/handoff';
	import { formatError } from '$lib/utils/format-error';
	import {
		personal,
		library,
		asAttachment,
		resolveLegacyTemplate,
		type PersonalFile,
		type Library
	} from '$lib/apis/personal';
	import FileUpload from '$lib/components/workspace/FileUpload.svelte';
	import { readFormDraft } from '$lib/utils/mode-form-draft';
	import ProjectSpace from '$lib/components/workspace/ProjectSpace.svelte';
	import WorkShelf from '$lib/components/workspace/WorkShelf.svelte';
	import SavedPages from '$lib/components/workspace/SavedPages.svelte';
	import { playOn } from '$lib/components/orbit/on';

	let order = 'recent',
		missing = false;
	let q = '',
		kind = '',
		origin = '',
		favorite = false;
	let uploading = false;
	// Selection belongs to this account and file tab, independent of list pages and filters.
	let selected: PersonalFile[] = [];
	let selectionOwner: string | undefined;
	let expanded = false;
	function removeSelection(id: string) {
		selected = selected.filter((file) => file.id !== id);
	}
	function addSelection(rows: PersonalFile[]) {
		const next = new Map(selected.map((file) => [file.id, file]));
		for (const file of rows) {
			if (next.size >= 80) break;
			next.set(file.id, file);
		}
		selected = [...next.values()];
	}
	function selectCargoRows(rows: Array<{ id: string }>) {
		const ids = new Set(rows.map((r) => r.id));
		addSelection(result.items.filter((f) => ids.has(f.id)));
	}
	let result: Library = { items: [], bytes: 0, total: 0 };
	let preview: PersonalFile | null = null;
	let pending = false,
		editing = false,
		error = '',
		sequence = 0;
	let timer: ReturnType<typeof setTimeout>;
	$: section = $page.url.searchParams.get('tab') || '';
	$: tab = ['pages', 'projects', 'chat'].includes(section) ? section : 'files';
	$: entry = $page.url.searchParams.get('entry') || '';
	$: folder = $page.url.searchParams.get('folder') || '';
	$: canManagePrompts =
		$user?.role === 'admin' ||
		Boolean(($user?.permissions?.workspace as { prompts?: boolean } | undefined)?.prompts);
	let lastLegacyRedirectKey = '';
	let legacyRedirectSeq = 0;
	async function redirectLegacyTemplate(ownerId: string, legacyEntry: string, allowManage: boolean) {
		const seq = ++legacyRedirectSeq;
		if (!allowManage) {
			toast.info('任务模板已并入「提示词」，可在聊天输入框点「提示词」使用');
			await goto('/workspace/files?tab=files', { replaceState: true });
			return;
		}
		if (legacyEntry) {
			const resolved = await resolveLegacyTemplate(legacyEntry).catch(() => null);
			if (seq !== legacyRedirectSeq || $user?.id !== ownerId) return;
			if (resolved?.prompt_id) {
				await goto('/workspace/prompts/edit?id=' + encodeURIComponent(resolved.prompt_id), {
					replaceState: true
				});
				return;
			}
		}
		if (seq === legacyRedirectSeq && $user?.id === ownerId) {
			await goto('/workspace/prompts', { replaceState: true });
		}
	}
	$: if (section === 'template' && $user?.id) {
		const key = `${$user.id}:${entry}`;
		if (key !== lastLegacyRedirectKey) {
			lastLegacyRedirectKey = key;
			void redirectLegacyTemplate($user.id, entry, canManagePrompts);
		}
	} else {
		lastLegacyRedirectKey = '';
	}
	$: picked = selected.map((f) => f.id);
	$: outside = selected.length - result.items.filter((f) => picked.includes(f.id)).length;
	$: remaining = result.items.filter((f) => !picked.includes(f.id)).length;
	$: if (!selected.length) expanded = false;
	$: filtered = !!(q || kind || origin || favorite);
	$: maxSelection = picked.length >= 80;
	$: target = $page.url.searchParams.get('item');
	// Seed the field on navigation only. Edits after opening a search hit belong to the user.
	function readRoute(url: URL) {
		q = url.searchParams.get('q') || '';
	}
	$: readRoute($page.url);
	$: allowed = paletteDestinations($config, $user, knownModels($models, $modelsStatus)).map(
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
	async function load(more = false, focus = '') {
		const rev = ++sequence;
		pending = true;
		error = '';
		if (!more) {
			missing = false;
			preview = null;
			result = { items: [], bytes: 0, total: 0 };
		}
		try {
			const data = await library(q.trim(), {
				kind,
				order,
				item: focus,
				origin,
				favorite: String(favorite),
				offset: String(more ? offset : 0)
			});
			if (rev !== sequence) return;
			const latest = new Map(data.items.map((f) => [f.id, f]));
			if (data.preview) latest.set(data.preview.id, data.preview);
			selected = selected.map((f) => latest.get(f.id) ?? f);
			offset = (more ? offset : 0) + data.items.length;
			const known = new Set(result.items.map((f) => f.id));
			result = { ...data, items: [...result.items, ...data.items.filter((f) => !known.has(f.id))] };
			if (focus) {
				preview = data.preview ?? data.items.find((f) => f.id === focus) ?? null;
				missing = !preview;
			}
		} catch (e) {
			if (rev === sequence) error = formatError(e);
		} finally {
			if (rev === sequence) pending = false;
		}
	}
	let offset = 0;
	let lastRoute = '';
	function refresh(owner: string | undefined, route: string) {
		const focus = owner && route !== lastRoute ? target || '' : '';
		lastRoute = owner ? route : '';
		missing = false;
		error = '';
		pending = !!owner && tab === 'files' && section !== 'template';
		sequence++;
		clearTimeout(timer);
		preview = null;
		if (owner !== selectionOwner || tab !== 'files') selected = [];
		selectionOwner = owner;
		result = { items: [], bytes: 0, total: 0 };
		if (tab === 'files' && section !== 'template' && owner)
			timer = setTimeout(() => load(false, focus), 200);
	}
	$: {
		// Changing any of these invalidates pagination and the pending preview.
		void [q, kind, origin, favorite, order, tab, target];
		refresh($user?.id, $page.url.href);
	}
	onDestroy(() => {
		sequence++;
		legacyRedirectSeq++;
		clearTimeout(timer);
	});
	async function label(ids: string[], patch: { name?: string; favorite?: boolean }) {
		if (editing || !ids.length) return;
		editing = true;
		const rev = sequence;
		try {
			await personal('files', 'PATCH', { ids, ...patch });
			if (rev !== sequence) return;
			const update = (f: PersonalFile): PersonalFile =>
				ids.includes(f.id)
					? { ...f, ...patch, name: patch.name === undefined ? f.name : patch.name || f.original }
					: f;
			selected = selected.map(update);
			if (preview) preview = update(preview);
			if ((favorite && patch.favorite === false) || (q.trim() && patch.name !== undefined)) {
				await load(false, preview?.id);
			} else {
				result.items = result.items.map(update);
			}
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
	function resetFilters() {
		q = kind = origin = '';
		favorite = false;
	}
	async function reuse(
		to: 'chat' | 'studio' | 'video' | 'answer' | 'discuss' | 'teams',
		rows: PersonalFile[]
	) {
		if (!$user?.id) return;
		if (uploading) return toast.info('请等上传结束，或先停止上传');
		if (['answer', 'discuss', 'studio'].includes(to) && rows.length > 4)
			return toast.error('这个工作台最多接收 4 个附件，请减少选择');
		if (to === 'teams' && rows.some((f) => (f.size ?? 0) > 50 * 1024 * 1024))
			return toast.error('协作台每份附件不能超过 50 MB');
		if (
			(to === 'answer' || to === 'discuss') &&
			readFormDraft($user.id, to) &&
			!confirm('该工作台有未提交的草稿。确定用所选文件替换本标签页的草稿？')
		)
			return;
		if (!rows.length || rows.length > 8) return toast.error('请选择 1–8 个文件');
		if (!handOff(sessionStorage, { to, ownerId: $user?.id, files: rows.map(asAttachment) }))
			return toast.error('无法暂存附件，请检查浏览器存储');
		if (to === 'chat') selectedAssistantScene.set(null);
		await goto(HANDOFF_PATH[to]);
	}
</script>

{#key $user?.id}
	<div class="personal space-y-4 text-sm text-gray-800 dark:text-gray-100">
		<header class="halo-page-head">
			<div class="min-w-0 max-w-3xl">
				<h1 class="halo-page-title">我的文件与项目</h1>
				<p class="halo-page-desc">
					上传的资料、AI 生成的作品、收藏的小网页、项目设置和未发送草稿都在这里。
				</p>
			</div>
		</header>
		<nav
			class="halo-seg halo-seg-tabs inline-flex max-w-full flex-wrap items-center"
			aria-label="文件与项目"
		>
			{#each [['files', '我的文件'], ['pages', '小网页'], ['projects', '项目空间'], ['chat', '未发送草稿']] as t}
				<a
					class="flex min-w-0 items-center"
					data-active={tab === t[0] ? '' : undefined}
					aria-current={tab === t[0] ? 'page' : undefined}
					href={'/workspace/files?tab=' + t[0]}>{t[1]}</a
				>
			{/each}
		</nav>
		{#if section === 'template'}
			<p role="status">正在前往提示词…</p>
		{:else if tab === 'pages'}
			<SavedPages pageId={$page.url.searchParams.get('page') || ''} />
		{:else if tab === 'projects'}
			{#key folder}<ProjectSpace />{/key}
		{:else if tab === 'chat'}
			{#key 'chat:' + entry}<WorkShelf {entry} category="chat" standalone />{/key}
		{:else}
			<div class="flex flex-wrap gap-2 items-center">
				<input
					type="search"
					aria-label="搜索文件"
					class="workspace-field grow basis-48"
					placeholder="搜索文件名"
					bind:value={q}
					maxlength="256"
				/>
				<select class="workspace-field" aria-label="来源" bind:value={origin}
					><option value="">全部来源</option><option value="upload">我的上传</option><option
						value="generated">AI 生成</option
					></select
				>
				<select class="workspace-field" aria-label="类型" bind:value={kind}>
					{#each [['', '全部类型'], ['image', '图片'], ['video', '视频'], ['audio', '音频'], ['document', '文档与其他'], ['archive', '压缩包']] as entry}
						<option value={entry[0]}>{entry[1]}</option>
					{/each}
				</select>
				<button
					class="workspace-chip"
					aria-pressed={favorite}
					on:click={() => (favorite = !favorite)}>{favorite ? '★' : '☆'} 收藏</button
				>
				{#if filtered}<button class="workspace-chip" on:click={resetFilters}>清除筛选</button>{/if}
				<FileUpload bind:uploading finished={() => load(false, preview?.id)} />
			</div>
			<div class="flex flex-wrap gap-2 items-center text-xs">
				<select class="workspace-field" aria-label="排序" bind:value={order}
					><option value="recent">最新在前</option><option value="oldest">最早在前</option></select
				>
				<span class="opacity-70">{result.total} 份 · 已知大小 {size(result.bytes)}</span>
				{#if result.items.length}
					<button
						class="workspace-chip"
						disabled={editing || maxSelection || !remaining}
						on:click={() => addSelection(result.items)}
					>
						{maxSelection
							? '已选满 80 份'
							: remaining + picked.length > 80
								? '再选 ' + (80 - picked.length) + ' 份'
								: '全选已加载'}
					</button>
				{/if}
			</div>
			{#if picked.length}
				<div
					class="sticky top-0 z-10 max-h-[48dvh] overflow-auto flex flex-wrap gap-2 items-center text-xs p-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-overlay)] shadow-sm"
				>
					<button
						class="workspace-chip"
						aria-expanded={expanded}
						on:click={() => (expanded = !expanded)}
					>
						已选 {picked.length}{outside ? '（含列表外 ' + outside + ' 份）' : ''} · {expanded
							? '收起'
							: '查看'}
					</button>
					<button class="workspace-chip" on:click={() => (selected = [])}>清空选择</button>
					{#if expanded}
						<div class="flex w-full max-h-[22dvh] flex-wrap gap-1 overflow-auto overscroll-contain">
							{#each selected as row (row.id)}
								<button
									class="workspace-chip max-w-full"
									aria-label={'取消选择 ' + row.name}
									on:click={() => removeSelection(row.id)}
								>
									<span class="truncate">{row.name}</span><span aria-hidden="true">×</span>
								</button>
							{/each}
						</div>
					{/if}
					<button
						class="workspace-chip"
						disabled={editing}
						on:click={() => label(picked, { favorite: true })}>批量收藏</button
					>
					<button
						class="workspace-chip"
						disabled={editing}
						on:click={() => label(picked, { favorite: false })}>取消收藏</button
					>
					{#if picked.length <= 8}
						<button class="workspace-chip" on:click={() => reuse('chat', selected)}
							>带去新对话</button
						>
						{#if picked.length <= 4}
							<button class="workspace-chip" on:click={() => reuse('answer', selected)}
								>带去精答</button
							>
							<button class="workspace-chip" on:click={() => reuse('discuss', selected)}
								>带去讨论</button
							>
							{#if allowed.includes('studio') && selected.every((f) => f.mime.startsWith('image/'))}
								<button class="workspace-chip" on:click={() => reuse('studio', selected)}
									>作参考图</button
								>
							{/if}
						{:else}<span>精答、讨论和参考图最多 4 份</span>{/if}
						{#if allowed.includes('teams')}<button
								class="workspace-chip"
								on:click={() => reuse('teams', selected)}>带去协作</button
							>{/if}
						{#if allowed.includes('video')}<button
								class="workspace-chip"
								on:click={() => reuse('video', selected)}>作视频素材</button
							>{/if}
					{:else}<span>转交最多 8 份，批量收藏最多 80 份</span>{/if}
				</div>
			{/if}
			{#if missing}<p role="status">目标文件已移除或当前账号无权查看。</p>{/if}
			{#if preview}
				{@const f = preview}
				<div class="workspace-section space-y-2">
					<div class="flex justify-between items-center gap-2">
						<strong class="break-all">{f.name}</strong><button
							class="workspace-chip"
							on:click={() => (preview = null)}>关闭</button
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
						<a class="workspace-chip" href={url(f) + '?download=true'} download={f.original}>下载</a
						>
						{#if f.chat}<a class="workspace-chip" href={'/c/' + encodeURIComponent(f.chat)}
								>来源对话</a
							>{/if}
						<button class="workspace-chip" disabled={editing} on:click={() => rename(f)}
							>重命名</button
						>
						<button class="workspace-chip" on:click={() => reuse('chat', [f])}>发到对话</button>
						<button class="workspace-chip" on:click={() => reuse('answer', [f])}>带去精答</button>
						<button class="workspace-chip" on:click={() => reuse('discuss', [f])}>带去讨论</button>
						{#if allowed.includes('teams')}<button
								class="workspace-chip"
								on:click={() => reuse('teams', [f])}>带去协作</button
							>{/if}
						{#if allowed.includes('studio') && f.mime.startsWith('image/')}<button
								class="workspace-chip"
								on:click={() => reuse('studio', [f])}>作参考图</button
							>{/if}
						{#if allowed.includes('video')}<button
								class="workspace-chip"
								on:click={() => reuse('video', [f])}>作视频素材</button
							>{/if}
					</div>
				</div>
			{/if}
			{#if $playOn && $user?.id && !pending && result.items.length > 0}
				{#await import('$lib/components/orbit/CargoAuditBar.svelte') then { default: CargoAuditBar }}
					<CargoAuditBar
						files={result.items}
						totalCount={result.total}
						totalBytes={result.bytes}
						{filtered}
						owner={$user.id}
						onSelectFiles={selectCargoRows}
						onStarFiles={(ids) => void label(ids, { favorite: true })}
					/>
				{:catch}<!-- optional play layer -->{/await}
			{/if}
			<div class="cards">
				{#each result.items as f (f.id)}
					<div class="workspace-surface flex items-center gap-2 min-w-0 p-3">
						<input
							type="checkbox"
							disabled={maxSelection && !picked.includes(f.id)}
							aria-label={'选择 ' + f.name}
							checked={picked.includes(f.id)}
							on:change={(e) =>
								e.currentTarget.checked ? addSelection([f]) : removeSelection(f.id)}
							value={f.id}
						/>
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
							class="workspace-chip"
							aria-label={'收藏 ' + f.name}
							aria-pressed={f.favorite}
							disabled={editing}
							on:click={() => label([f.id], { favorite: !f.favorite })}
							>{f.favorite ? '★' : '☆'}</button
						>
					</div>
				{/each}
			</div>
			{#if error}<button
					class="workspace-chip"
					on:click={() => load(!!result.items.length, result.items.length ? '' : target || '')}
					>{error} · 重试</button
				>
			{:else if pending}<p role="status">正在读取…</p>
			{:else if offset < result.total}<button class="workspace-chip" on:click={() => load(true)}
					>加载更多</button
				>
			{:else if !result.items.length}<p class="workspace-empty-state">
					{filtered
						? '没有匹配的文件，试试清除筛选。'
						: '还没有文件。上传的资料和生成的作品会显示在这里。'}
				</p>{/if}
		{/if}
	</div>
{/key}

<style>
	.personal input[type='checkbox'] {
		width: 20px;
		height: 20px;
		flex: none;
	}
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
</style>
