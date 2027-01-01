<script lang="ts">
	/**
	 * 灵感库: pictures with the prompts that made them (utils/image-inspiration.ts). A tap on a
	 * picture puts its prompt and frame on the workbench; the corner button shows it large with the
	 * whole prompt. Kept mounted after the first visit, so coming back finds the same place in the list.
	 */
	import { onDestroy, tick } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { user } from '$lib/stores';
	import { playOn } from '$lib/components/orbit/on';
	import {
		getInspirationItems,
		getInspirationSummary,
		inspirationThumbUrl,
		setInspirationHidden
	} from '$lib/apis/image-inspiration';
	import {
		INSPIRATION_SHUFFLE_RANGE,
		type InspirationItem,
		type InspirationSummary
	} from '$lib/utils/image-inspiration';
	import { copyToClipboard } from '$lib/utils';
	import LoadMore from '$lib/components/common/LoadMore.svelte';
	import Modal from '$lib/components/common/Modal.svelte';
	import ArrowPath from '$lib/components/icons/ArrowPath.svelte';
	import ArrowsPointingOut from '$lib/components/icons/ArrowsPointingOut.svelte';
	import Clipboard from '$lib/components/icons/Clipboard.svelte';
	import EyeSlash from '$lib/components/icons/EyeSlash.svelte';
	import LightBulb from '$lib/components/icons/LightBulb.svelte';
	import MagnifyingGlass from '$lib/components/icons/MagnifyingGlass.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';

	/** The tab is the one shown. */
	export let active = false;
	/** An administrator can take a picture off for everyone. */
	export let admin = false;
	export let onUse: (item: InspirationItem) => void;
	/** Saves it as a template of the user's own; false when that did not work. */
	export let onSave: (item: InspirationItem) => Promise<boolean>;
	export let tr: (zh: string, en: string) => string = (zh) => zh;

	const PAGE = 40;

	let summary: InspirationSummary | null = null;
	let items: InspirationItem[] = [];
	let total = 0;
	let loading = false;
	let failed = false;
	let category = '';
	let subcategory = '';
	let search = '';
	let asked = '';
	let start = Math.floor(Math.random() * INSPIRATION_SHUFFLE_RANGE);
	let turn = 0;
	let controller: AbortController | null = null;
	let searchTimer: ReturnType<typeof setTimeout> | null = null;

	let shown: InspirationItem | null = null;
	let showDetail = false;
	let saved = new Set<string>();
	let saving = '';

	const readPage = async (more = false) => {
		if (more && (loading || items.length >= total)) return;
		const mine = more ? turn : ++turn;
		controller?.abort();
		controller = new AbortController();
		loading = true;
		failed = false;
		try {
			const page = await getInspirationItems(
				localStorage.token,
				{ category, subcategory, q: asked, start, offset: more ? items.length : 0, limit: PAGE },
				controller.signal
			);
			if (mine !== turn) return;
			const known = new Set(more ? items.map((item) => item.id) : []);
			const fresh = page.items.filter((item) => !known.has(item.id));
			items = more ? [...items, ...fresh] : fresh;
			// an empty page ends the list even if the library was replaced meanwhile
			total = page.items.length ? page.total : items.length;
		} catch {
			if (mine === turn) failed = true;
		} finally {
			if (mine === turn) loading = false;
		}
	};

	const readSummary = async () => {
		try {
			summary = await getInspirationSummary(localStorage.token);
		} catch {
			failed = true;
		}
	};

	// Read when the tab is first shown, never before: the rest of the studio does not wait for it.
	// A library brought in meanwhile shows on the next visit.
	const open = async () => {
		if (summary?.ready || loading) return;
		loading = true;
		failed = false;
		await readSummary();
		loading = false;
		if (summary?.ready) await readPage();
	};
	$: if (active) void open();

	const pick = (nextCategory: string, nextSubcategory = '') => {
		category = nextCategory;
		subcategory = nextSubcategory;
		void readPage();
	};
	const searchNow = () => {
		if (searchTimer) clearTimeout(searchTimer);
		searchTimer = null;
		if (search.trim() === asked) return;
		asked = search.trim();
		void readPage();
	};
	const searchSoon = () => {
		if (searchTimer) clearTimeout(searchTimer);
		searchTimer = setTimeout(searchNow, 350);
	};
	const another = () => {
		start = Math.floor(Math.random() * INSPIRATION_SHUFFLE_RANGE);
		void readPage();
	};
	const clearAll = () => {
		search = '';
		asked = '';
		pick('');
	};

	$: subcategories = summary?.categories.find((item) => item.name === category)?.subcategories ?? [];

	const use = (item: InspirationItem) => {
		showDetail = false;
		onUse(item);
	};
	const openDetail = (item: InspirationItem) => {
		shown = item;
		showDetail = true;
	};
	const save = async (item: InspirationItem) => {
		if (saving || saved.has(item.id)) return;
		saving = item.id;
		try {
			if (await onSave(item)) saved = new Set([...saved, item.id]);
		} finally {
			saving = '';
		}
	};
	const copy = async (item: InspirationItem) => {
		if (await copyToClipboard(item.prompt)) toast.success(tr('提示词已复制', 'Prompt copied'));
	};
	const hide = async (item: InspirationItem) => {
		try {
			await setInspirationHidden(localStorage.token, item.id, true);
		} catch {
			toast.error(tr('没隐藏成，再试一次', 'Could not hide it. Try again.'));
			return;
		}
		const at = items.findIndex((one) => one.id === item.id);
		items = items.filter((one) => one.id !== item.id);
		total = Math.max(0, total - 1);
		showDetail = false;
		toast.success(tr('这张对所有账号都不再显示', 'No account sees this picture any more'), {
			action: {
				label: tr('撤回', 'Undo'),
				onClick: async () => {
					try {
						await setInspirationHidden(localStorage.token, item.id, false);
						if (at >= 0) items = [...items.slice(0, at), item, ...items.slice(at)];
						total += 1;
					} catch {
						toast.error(tr('没撤回成，再试一次', 'Could not undo. Try again.'));
					}
				}
			}
		});
	};

	// The tabs share one scrolling page: leaving for the workbench moves it, coming back returns.
	let root: HTMLElement;
	let scroller: HTMLElement | null = null;
	let scrolledTo = 0;
	const findScroller = (): HTMLElement | null => {
		for (let node = root?.parentElement; node; node = node.parentElement) {
			const overflow = typeof getComputedStyle === 'function' ? getComputedStyle(node)?.overflowY : '';
			if (overflow === 'auto' || overflow === 'scroll') return node;
		}
		return null;
	};
	const noteScroll = () => {
		if (active && scroller) scrolledTo = scroller.scrollTop;
	};
	const watchScroll = async (now: boolean) => {
		await tick();
		if (!now || !root) return;
		if (!scroller) {
			scroller = findScroller();
			scroller?.addEventListener('scroll', noteScroll, { passive: true });
		}
		if (scroller && active) scroller.scrollTop = scrolledTo;
	};
	$: void watchScroll(active);

	onDestroy(() => {
		if (searchTimer) clearTimeout(searchTimer);
		controller?.abort();
		scroller?.removeEventListener('scroll', noteScroll);
	});
</script>

<div class="workspace-section" bind:this={root} data-image-inspiration>
	<div class="mb-3 flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
		<div class="min-w-0">
			<div class="text-lg font-semibold text-gray-900 dark:text-gray-100">
				{tr('灵感库', 'Inspiration')}
			</div>
			<div class="text-xs text-gray-500 dark:text-gray-400">
				{tr(
					'点图把提示词和画幅填进工作台，右上角看大图和全文',
					'Tap a picture to put its prompt and frame on the workbench'
				)}
			</div>
		</div>
		{#if summary?.ready}
			<button
				type="button"
				class="workspace-secondary-button text-xs"
				disabled={loading}
				on:click={another}
				data-inspiration-another
			>
				<ArrowPath className="size-3.5" />
				<span>{tr('换一批', 'Show others')}</span>
			</button>
		{/if}
	</div>

	{#if summary?.ready}
		<form class="workspace-search mb-3" role="search" on:submit|preventDefault={searchNow}>
			<MagnifyingGlass className="size-4 shrink-0 text-gray-400" />
			<input
				bind:value={search}
				on:input={searchSoon}
				maxlength="100"
				enterkeyhint="search"
				placeholder={tr('搜标题和提示词，比如：雨夜 霓虹', 'Search titles and prompts')}
				aria-label={tr('搜索灵感库', 'Search the inspiration library')}
				class="min-w-0 flex-1 bg-transparent text-base outline-none sm:text-sm"
				data-inspiration-search
			/>
			{#if search}
				<button
					type="button"
					class="rounded-full p-1 text-gray-400 transition hover:text-gray-600 dark:hover:text-gray-200"
					aria-label={tr('清空搜索', 'Clear the search')}
					on:click={() => {
						search = '';
						searchNow();
					}}
				>
					<XMark className="size-3.5" />
				</button>
			{/if}
		</form>

		<div class="tm-fade-x scrollbar-hidden mb-2 flex gap-1.5 overflow-x-auto pb-0.5" role="group" aria-label={tr('分类', 'Categories')} data-inspiration-categories>
			<button type="button" class="sc-opt min-h-8 shrink-0 {category ? '' : 'is-on'}" aria-pressed={!category} on:click={() => pick('')}>
				{tr('全部', 'All')} <span class="tabular-nums opacity-60">{summary.total}</span>
			</button>
			{#each summary.categories as one (one.name)}
				<button
					type="button"
					class="sc-opt min-h-8 shrink-0 {category === one.name ? 'is-on' : ''}"
					aria-pressed={category === one.name}
					data-inspiration-category={one.name}
					on:click={() => pick(one.name)}
				>
					{one.name} <span class="tabular-nums opacity-60">{one.count}</span>
				</button>
			{/each}
		</div>
		{#if subcategories.length > 1}
			<div class="tm-fade-x scrollbar-hidden mb-2 flex gap-1.5 overflow-x-auto pb-0.5" role="group" aria-label={tr('小类', 'Subcategories')} data-inspiration-subcategories>
				{#each subcategories as one (one.name)}
					<button
						type="button"
						class="sc-opt min-h-8 shrink-0 {subcategory === one.name ? 'is-on' : ''}"
						aria-pressed={subcategory === one.name}
						data-inspiration-subcategory={one.name}
						on:click={() => pick(category, subcategory === one.name ? '' : one.name)}
					>
						{one.name} <span class="tabular-nums opacity-60">{one.count}</span>
					</button>
				{/each}
			</div>
		{/if}

		{#if $playOn && $user?.id && items.length >= 3 && !asked}
			{#await import('$lib/components/orbit/InspirationBlindBox.svelte') then { default: InspirationBlindBox }}
				<InspirationBlindBox {items} owner={$user.id} onUse={use} />
			{:catch}<!-- optional play layer -->{/await}
		{/if}

		{#if items.length}
			<div class="il-grid mt-3" aria-busy={loading}>
				{#each items as item (item.id)}
					<div class="il-tile group">
						<button
							type="button"
							class="il-pick"
							aria-label={tr(`用「${item.title}」的提示词`, `Use the prompt of “${item.title}”`)}
							data-inspiration-use={item.id}
							on:click={() => use(item)}
						>
							<img
								src={inspirationThumbUrl(item)}
								alt=""
								class="size-full object-cover"
								loading="lazy"
								decoding="async"
							/>
							<span class="il-title">
								{#if item.needs_reference}<span class="il-mark">{tr('要参考图', 'Needs a reference')}</span>{/if}
								<span class="line-clamp-2">{item.title}</span>
							</span>
						</button>
						<button
							type="button"
							class="il-more"
							aria-label={tr(`看「${item.title}」的大图和提示词`, `Show “${item.title}” and its prompt`)}
							title={tr('看大图和提示词', 'Show it with its prompt')}
							data-inspiration-open={item.id}
							on:click={() => openDetail(item)}
						>
							<ArrowsPointingOut className="size-4" />
						</button>
					</div>
				{/each}
			</div>
			{#if failed}
				<div class="py-3 text-center text-xs text-gray-500 dark:text-gray-400" role="alert">
					{tr('后面的没加载出来。', 'The rest did not load.')}
					<button type="button" class="underline underline-offset-2" on:click={() => readPage(true)}>{tr('再试一次', 'Try again')}</button>
				</div>
			{:else}
				<LoadMore
					more={items.length < total}
					{loading}
					onMore={() => readPage(true)}
					shown={items.length}
					{total}
				/>
			{/if}
		{:else if loading}
			<div class="il-grid mt-3" aria-hidden="true">
				{#each [...Array(8).keys()] as slot (slot)}<div class="il-tile"></div>{/each}
			</div>
		{:else if failed}
			<div class="workspace-empty-state" role="alert">
				<div class="text-sm">{tr('没加载出来。', 'It did not load.')}</div>
				<button type="button" class="workspace-secondary-button mt-4 text-xs" on:click={() => readPage()}>{tr('再试一次', 'Try again')}</button>
			</div>
		{:else}
			<div class="workspace-empty-state" data-inspiration-none>
				<div class="text-sm">{tr('没有符合的，换个词或分类试试。', 'Nothing matches. Try other words or another category.')}</div>
				<button type="button" class="workspace-secondary-button mt-4 text-xs" on:click={clearAll}>{tr('看全部', 'Show all')}</button>
			</div>
		{/if}

		<p class="mt-3 text-2xs text-gray-500 dark:text-gray-500">
			{tr(
				'图和提示词由 prompt-gallery 从网上收集，自己找灵感用；商用或转发前先查清版权。',
				'Collected from the web by prompt-gallery, for your own inspiration. Check the rights before commercial use or sharing.'
			)}
		</p>
	{:else if failed}
		<div class="workspace-empty-state" role="alert">
			<div class="text-sm">{tr('没加载出来。', 'It did not load.')}</div>
			<button type="button" class="workspace-secondary-button mt-4 text-xs" on:click={open}>{tr('再试一次', 'Try again')}</button>
		</div>
	{:else if summary}
		<div class="workspace-empty-state" data-inspiration-empty>
			<div class="mx-auto flex size-14 items-center justify-center rounded-2xl bg-gray-100 text-gray-400 dark:bg-gray-800 dark:text-gray-500">
				<LightBulb className="size-7" />
			</div>
			<div class="mt-4 text-base font-semibold text-gray-900 dark:text-gray-100">{tr('灵感库还是空的', 'Nothing here yet')}</div>
			<div class="mx-auto mt-2 max-w-md text-sm">
				{#if admin}
					{tr('图片不随程序一起装。在服务器上运行一次下面这条，再回到这里：', 'The pictures are not part of the program. Run this once on the server, then come back:')}
					<code class="mt-3 block overflow-x-auto rounded-lg bg-gray-900/[0.05] px-3 py-2 text-left text-xs whitespace-pre dark:bg-white/[0.06]">docker exec halowebui python -m open_webui.utils.image_inspiration_import</code>
				{:else}
					{tr('等管理员把图片放进来就能看了。', 'Pictures appear here once an administrator brings them in.')}
				{/if}
			</div>
		</div>
	{:else}
		<div class="il-grid mt-3" aria-hidden="true">
			{#each [...Array(8).keys()] as slot (slot)}<div class="il-tile"></div>{/each}
		</div>
	{/if}
</div>

<Modal bind:show={showDetail} size="lg">
	{#if shown}
		<div class="il-detail" data-inspiration-detail={shown.id}>
			<div class="il-detail-picture">
				<img src={inspirationThumbUrl(shown)} alt={shown.title} width={shown.width} height={shown.height} decoding="async" />
			</div>
			<div class="flex min-w-0 flex-col gap-3 text-gray-800 dark:text-gray-100">
				<div class="flex items-start justify-between gap-3">
					<div class="min-w-0">
						<div class="text-base font-semibold break-words">{shown.title}</div>
						<div class="mt-1 text-xs text-gray-500 dark:text-gray-400">
							{shown.category} · {shown.subcategory} · {shown.width}×{shown.height}
						</div>
					</div>
					<button
						type="button"
						class="-mt-1 -mr-1 shrink-0 rounded-full p-2 text-gray-400 transition hover:text-gray-600 dark:hover:text-gray-200"
						aria-label={tr('关闭', 'Close')}
						on:click={() => (showDetail = false)}
					>
						<XMark className="size-4" />
					</button>
				</div>
				{#if shown.needs_reference || shown.has_blanks}
					<ul class="space-y-1 text-xs text-amber-800 dark:text-amber-200" data-inspiration-notes>
						{#if shown.needs_reference}
							<li>{tr('要配一张你自己的参考图，填进工作台后点「参考图」加上。', 'It works from a picture of yours: add one with “Reference” on the workbench.')}</li>
						{/if}
						{#if shown.has_blanks}
							<li>{tr('括号里的词要换成你自己的内容。', 'Replace the words in brackets with your own.')}</li>
						{/if}
					</ul>
				{/if}
				<div class="il-prompt tm-scroll" data-inspiration-prompt>{shown.prompt}</div>
				{#if shown.negative}
					<div class="text-xs text-gray-500 dark:text-gray-400">
						<span class="font-medium">{tr('不要出现', 'Avoid')}</span>
						{shown.negative}
					</div>
				{/if}
				<div class="flex flex-wrap items-center gap-2">
					<button type="button" class="workspace-primary-button" data-inspiration-detail-use on:click={() => shown && use(shown)}>
						{tr('填进工作台', 'Put on the workbench')}
					</button>
					<button
						type="button"
						class="workspace-secondary-button"
						disabled={saving === shown.id || saved.has(shown.id)}
						data-inspiration-save
						on:click={() => shown && save(shown)}
					>
						{saved.has(shown.id) ? tr('已存为模板', 'Saved') : tr('存为模板', 'Save as template')}
					</button>
					<button
						type="button"
						class="workspace-secondary-button !px-2.5"
						aria-label={tr('复制提示词', 'Copy the prompt')}
						title={tr('复制提示词', 'Copy the prompt')}
						on:click={() => shown && copy(shown)}
					>
						<Clipboard className="size-4" />
					</button>
					{#if admin}
						<button
							type="button"
							class="workspace-secondary-button ml-auto text-xs"
							title={tr('不适合家里人看的，点这里对所有账号隐藏', 'Take it off for every account')}
							data-inspiration-hide
							on:click={() => shown && hide(shown)}
						>
							<EyeSlash className="size-4" />
							<span>{tr('不再显示', 'Hide')}</span>
						</button>
					{/if}
				</div>
			</div>
		</div>
	{/if}
</Modal>

<style>
	/* two on a phone, more on a fold or a desktop, whatever width the page around it leaves */
	.il-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(46%, 10.5rem), 1fr));
		gap: 0.6rem;
	}
	@media (min-width: 900px) {
		.il-grid {
			grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
			gap: 0.75rem;
		}
	}
	.il-tile {
		position: relative;
		aspect-ratio: 3 / 4;
		overflow: hidden;
		border-radius: 0.8rem;
		background: rgb(15 23 42 / 0.06);
		/* a long list stays light: tiles out of sight are not laid out or painted */
		content-visibility: auto;
		contain-intrinsic-size: auto 11rem auto 15rem;
	}
	:global(.dark) .il-tile {
		background: rgb(255 255 255 / 0.05);
	}
	.il-pick {
		display: block;
		width: 100%;
		height: 100%;
		cursor: pointer;
		text-align: left;
	}
	.il-pick:focus-visible,
	.il-more:focus-visible {
		outline: 2px solid hsl(var(--sc-hue, 212 96% 50%));
		outline-offset: -2px;
	}
	.il-pick:active img {
		opacity: 0.85;
	}
	.il-title {
		position: absolute;
		inset: auto 0 0;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.25rem;
		padding: 1.6rem 0.6rem 0.5rem;
		font-size: 12px;
		line-height: 1.35;
		color: #fff;
		background: linear-gradient(to top, rgb(0 0 0 / 0.72), transparent);
		pointer-events: none;
	}
	.il-mark {
		border-radius: 9999px;
		background: rgb(0 0 0 / 0.55);
		padding: 0.05rem 0.45rem;
		font-size: 11px;
	}
	.il-more {
		position: absolute;
		top: 0.3rem;
		right: 0.3rem;
		display: flex;
		width: 2.25rem;
		height: 2.25rem;
		align-items: center;
		justify-content: center;
		border-radius: 0.7rem;
		color: #fff;
		background: rgb(0 0 0 / 0.42);
		transition: background-color 0.15s ease;
	}
	.il-more:hover {
		background: rgb(0 0 0 / 0.65);
	}
	.il-detail {
		display: grid;
		gap: 1rem;
		padding: 1rem;
	}
	.il-detail-picture {
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		border-radius: 0.8rem;
		background: rgb(15 23 42 / 0.05);
	}
	:global(.dark) .il-detail-picture {
		background: rgb(255 255 255 / 0.04);
	}
	.il-detail-picture img {
		width: auto;
		height: auto;
		max-width: 100%;
		max-height: 46dvh;
		object-fit: contain;
	}
	.il-prompt {
		max-height: 34dvh;
		overflow-y: auto;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		border-radius: 0.8rem;
		background: rgb(15 23 42 / 0.04);
		padding: 0.7rem 0.8rem;
		font-size: 13px;
		line-height: 1.65;
	}
	:global(.dark) .il-prompt {
		background: rgb(255 255 255 / 0.04);
	}
	@media (min-width: 600px) {
		.il-detail {
			grid-template-columns: minmax(0, 0.9fr) minmax(0, 1fr);
			align-items: start;
			padding: 1.25rem;
		}
		.il-detail-picture img {
			max-height: 74dvh;
		}
		.il-prompt {
			max-height: 48dvh;
		}
	}
</style>
