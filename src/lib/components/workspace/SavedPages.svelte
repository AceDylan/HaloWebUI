<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import {
		deletePage,
		listPages,
		openPage,
		renamePage,
		savePageState,
		type OpenPage,
		type SavedPage
	} from '$lib/apis/pages';
	import { pendingMessageReveal } from '$lib/stores';
	import { copyToClipboard } from '$lib/utils';
	import { isDarkMode } from '$lib/utils/dark-mode';
	import { formatError } from '$lib/utils/format-error';
	import {
		HTML_PREVIEW_REFERRER_POLICY,
		HTML_PREVIEW_SANDBOX,
		isInlineHtmlPreviewCopyMessage
	} from '$lib/utils/html-preview';
	import {
		hasSameOriginPreviewImages,
		inlineSameOriginPreviewImages
	} from '$lib/utils/html-preview-images';
	import {
		buildSavedPage,
		readPageState,
		savedPageHref,
		type PageState
	} from '$lib/utils/saved-page';

	/** The page to show; '' for the list. */
	export let pageId = '';

	let rows: SavedPage[] = [];
	let loading = true;
	let error = '';
	let query = '';
	let busy = false;

	let shown: OpenPage | null = null;
	let document = '';
	let frame: HTMLIFrameElement;
	let sequence = 0;

	$: term = query.trim().toLowerCase();
	$: visible = rows.filter((row) => !term || row.title.toLowerCase().includes(term));
	$: void show(pageId);

	async function load() {
		loading = true;
		error = '';
		try {
			rows = await listPages();
		} catch (e) {
			error = formatError(e);
		} finally {
			loading = false;
		}
	}
	onMount(load);

	async function show(id: string) {
		flush();
		const seq = ++sequence;
		shown = null;
		document = '';
		error = '';
		if (!id) return;
		try {
			const page = await openPage(id);
			if (seq !== sequence) return;
			shown = page;
			// built once: a rebuild (another theme) would throw away what is being typed in it
			const built = buildSavedPage(page.html, page.state, $isDarkMode ? 'dark' : 'light');
			const ready = hasSameOriginPreviewImages(built)
				? await inlineSameOriginPreviewImages(built).catch(() => built)
				: built;
			if (seq === sequence) document = ready;
		} catch (e) {
			if (seq === sequence) error = formatError(e);
		}
	}

	// What the page stores for itself, written a moment after the last change.
	let waiting: { id: string; state: PageState } | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let told = false;
	function flush(leaving = false) {
		clearTimeout(timer);
		const next = waiting;
		waiting = null;
		if (!next) return;
		savePageState(next.id, next.state, leaving).catch((e) => {
			if (!told) toast.error(`填的内容没有保存：${formatError(e)}`);
			told = true;
		});
	}
	function onMessage(event: MessageEvent) {
		if (!shown || !frame?.contentWindow || event.source !== frame.contentWindow) return;
		if (isInlineHtmlPreviewCopyMessage(event.data)) {
			void copyToClipboard(event.data.text).then((ok) =>
				ok ? toast.success('已复制') : toast.error('复制失败')
			);
			return;
		}
		const state = readPageState(event.data);
		if (!state) return;
		waiting = { id: shown.id, state };
		clearTimeout(timer);
		timer = setTimeout(flush, 600);
	}
	const leave = () => flush(true);
	onDestroy(() => {
		sequence++;
		flush(true);
	});

	async function rename(page: SavedPage) {
		const title = window.prompt('改个名字', page.title)?.trim();
		if (!title || title === page.title || busy) return;
		busy = true;
		try {
			const saved = await renamePage(page.id, title.slice(0, 80));
			rows = rows.map((row) => (row.id === page.id ? { ...row, title: saved.title } : row));
			if (shown?.id === page.id) shown = { ...shown, title: saved.title };
		} catch (e) {
			toast.error(formatError(e));
		} finally {
			busy = false;
		}
	}
	async function remove(page: SavedPage) {
		if (busy || !confirm(`从收藏里删除「${page.title}」？里面填的内容也会删掉，原对话不受影响。`)) return;
		busy = true;
		try {
			if (waiting?.id === page.id) waiting = null;
			await deletePage(page.id);
			rows = rows.filter((row) => row.id !== page.id);
			if (pageId === page.id) await goto('/workspace/files?tab=pages', { replaceState: true });
		} catch (e) {
			toast.error(formatError(e));
		} finally {
			busy = false;
		}
	}
	const reveal = (page: SavedPage) =>
		pendingMessageReveal.set({ chatId: page.chat_id, messageId: page.message_id });
	const day = (at: number) => new Date(at * 1000).toLocaleDateString('zh-CN');
</script>

<svelte:window on:message={onMessage} on:pagehide={leave} />

{#if pageId}
	<section class="flex min-w-0 flex-col gap-2" data-halo-saved-page-view>
		<div class="flex flex-wrap items-center gap-2">
			<a class="workspace-chip" href="/workspace/files?tab=pages">← 全部小网页</a>
			{#if shown}
				<h2 class="min-w-0 flex-1 basis-40 truncate text-base font-semibold" title={shown.title}>
					{shown.title}
				</h2>
				<button class="workspace-chip" on:click={() => frame?.requestFullscreen?.()}>全屏</button>
				<button class="workspace-chip" disabled={busy} on:click={() => shown && rename(shown)}
					>改名</button
				>
				{#if shown.chat_id}
					<a
						class="workspace-chip"
						href={`/c/${encodeURIComponent(shown.chat_id)}`}
						on:click={() => shown && reveal(shown)}>原对话</a
					>
				{/if}
				<button class="workspace-chip" disabled={busy} on:click={() => shown && remove(shown)}
					>删除</button
				>
			{/if}
		</div>
		{#if error}
			<p role="alert" class="text-red-600 dark:text-red-400">
				{error}
				<button class="workspace-chip ml-2" on:click={() => show(pageId)}>重试</button>
			</p>
		{:else if document}
			<iframe
				bind:this={frame}
				title={shown?.title ?? '小网页'}
				srcdoc={document}
				class="page-frame w-full rounded-xl border border-[var(--surface-border)] {$isDarkMode
					? 'bg-gray-900'
					: 'bg-white'}"
				sandbox={HTML_PREVIEW_SANDBOX}
				referrerpolicy={HTML_PREVIEW_REFERRER_POLICY}
				allow="fullscreen"
			></iframe>
			<p class="text-xs text-gray-500 dark:text-gray-400">
				勾选和填写的内容会自动保存。为了安全，小网页不能联网。
			</p>
		{:else}
			<p role="status" class="text-gray-500">正在打开…</p>
		{/if}
	</section>
{:else}
	<section class="space-y-3" data-halo-saved-pages>
		{#if rows.length > 6}
			<input
				type="search"
				class="workspace-field w-full sm:max-w-xs"
				aria-label="搜索小网页"
				placeholder="搜索小网页"
				bind:value={query}
			/>
		{/if}
		{#if error}
			<p role="alert" class="text-red-600 dark:text-red-400">
				{error}
				<button class="workspace-chip ml-2" on:click={load}>重试</button>
			</p>
		{:else if loading}
			<p role="status" class="text-gray-500">正在读取…</p>
		{:else if !rows.length}
			<div class="rounded-2xl border border-dashed border-[var(--surface-border)] p-6 leading-6">
				<p class="font-medium">还没有收藏小网页</p>
				<p class="mt-1 text-gray-500 dark:text-gray-400">
					在对话里让 AI 做一个，比如「做一个房贷计算器网页」「做一份能打勾的出行清单」。做好后点网页右上角的「⋯
					→ 收藏为小网页」，下次在这里点开就能用。
				</p>
			</div>
		{:else}
			<ul class="page-grid m-0 list-none gap-2.5 p-0">
				{#each visible as row (row.id)}
					<li
						class="m-0 flex min-w-0 flex-col gap-2 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-overlay)]/70 p-3"
						data-halo-saved-page={row.id}
					>
						<a class="min-w-0 rounded-lg hover:underline" href={savedPageHref(row.id)}>
							<span class="line-clamp-2 break-words font-medium">{row.title}</span>
							<span class="text-xs text-gray-500 dark:text-gray-400">{day(row.at)} 收藏</span>
						</a>
						<div class="mt-auto flex flex-wrap gap-1.5">
							<a class="workspace-chip" href={savedPageHref(row.id)}>打开</a>
							<button class="workspace-chip" disabled={busy} on:click={() => rename(row)}>改名</button>
							<button class="workspace-chip" disabled={busy} on:click={() => remove(row)}>删除</button>
						</div>
					</li>
				{:else}
					<li class="m-0 text-gray-500">没有叫这个名字的小网页</li>
				{/each}
			</ul>
		{/if}
	</section>
{/if}

<style>
	.page-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr));
	}
	/* the page gets the screen, minus the title, the tabs and its own bar */
	.page-frame {
		height: max(24rem, calc(100dvh - 19rem));
	}
	@media (max-width: 599px) {
		.page-frame {
			height: max(24rem, calc(100dvh - 15rem));
		}
	}
</style>
