<script lang="ts">
	import { slide } from 'svelte/transition';

	import type { DiscussResearch, DouyinImage } from '$lib/apis/discussions';
	import ImagePreview from '$lib/components/common/ImagePreview.svelte';
	import { now } from '$lib/components/teams/clock';
	import { WEBUI_BASE_URL } from '$lib/constants';
	import { domainOf } from './model';

	/** The web notes every seat reads before round 1: looking up, then the numbered sources. */
	export let research: DiscussResearch;

	let open = false;
	let imagesOpen = true;
	let previewIdx: number | null = null;
	let showPreview = false;

	const safeHttpUrl = (url: unknown): string => {
		const raw = typeof url === 'string' ? url.trim() : '';
		return /^https?:\/\//i.test(raw) ? raw : '';
	};

	const imgSrc = (url: string): string => (url.startsWith('/') ? `${WEBUI_BASE_URL}${url}` : url);

	const imgAlt = (img: Pick<DouyinImage, 'title' | 'author' | 'index' | 'total'>): string => {
		const title = (img.title || '抖音图片').trim();
		const author = (img.author || '').trim();
		const base = author ? `${title} · ${author}` : title;
		return img.total && img.total > 1 ? `${base}（${img.index ?? 1}/${img.total}）` : base;
	};

	const kindLabel = (kind?: string): string =>
		kind === 'image' ? '原图' : kind === 'avatar' ? '头像' : '封面';

	const stepPreview = (delta: number) => {
		if (previewIdx === null || douyinImages.length < 2) return;
		previewIdx = (previewIdx + delta + douyinImages.length) % douyinImages.length;
	};

	$: running = research.status === 'running' || research.status === 'waiting';
	$: waited = research.startedAt ? Math.max(0, Math.floor($now - research.startedAt / 1000)) : 0;
	$: douyinImages = (research.douyin?.images ?? []).filter((img): img is DouyinImage => Boolean(img?.url));
	$: activeImage = previewIdx !== null ? (douyinImages[previewIdx] ?? null) : null;
	$: previewActions = (() => {
		if (!activeImage) return [];
		const list: { id: string; label: string; keepOpen?: boolean; run: () => void }[] = [];
		if (douyinImages.length > 1) {
			list.push({
				id: 'prev',
				label: '上一张',
				keepOpen: true,
				run: () => stepPreview(-1)
			});
			list.push({
				id: 'next',
				label: '下一张',
				keepOpen: true,
				run: () => stepPreview(1)
			});
		}
		const link = safeHttpUrl(activeImage.work_url);
		if (link) {
			list.push({
				id: 'origin',
				label: '原作品',
				keepOpen: true,
				run: () => {
					window.open(link, '_blank', 'noopener,noreferrer');
				}
			});
		}
		return list;
	})();

	const openPreviewAt = (idx: number) => {
		if (idx < 0 || idx >= douyinImages.length) return;
		previewIdx = idx;
		showPreview = true;
	};

	const openPreviewByUrl = (url: string) => {
		const idx = douyinImages.findIndex((img) => img.url === url);
		if (idx >= 0) openPreviewAt(idx);
	};

	$: douyinNotice = (() => {
		const dy = research.douyin;
		if (!dy || dy.status === 'skipped') return '';
		if (dy.status === 'ok') {
			if (dy.images_requested && douyinImages.length === 0) {
				return '抖音图片：本次未能拉取到可显示的图片，请点击来源链接在抖音查看。';
			}
			return '';
		}
		if (dy.status === 'auth_required') {
			const where = dy.login?.where === 'telegram' ? 'Telegram' : dy.login?.where === 'qqbot' ? 'QQ' : '';
			return `抖音来源：登录过期，${where ? `二维码已发到 ${where}，` : ''}扫码后再问一次即可用上抖音数据。`;
		}
		if (dy.status === 'empty') {
			const words = (dy.keywords ?? []).join('、');
			return `抖音来源：抖音这次没返回结果${words ? `（${words}）` : ''}${dy.fallback_web ? '，已改用联网搜索继续。' : '，可以稍后再试。'}`;
		}
		return `抖音来源：没查成（${dy.error || '未知错误'}）。`;
	})();
</script>

<div class="dc-research flex flex-col gap-2" data-discuss-research={research.status}>
	{#if running}
		<div class="flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
			<span class="size-3 shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent" aria-hidden="true" />
			<span>正在联网查资料{waited ? `… ${waited} 秒` : '…'}</span>
			{#each research.queries ?? [] as q}
				<span class="dc-chip !py-0.5">{q}</span>
			{/each}
			<span class="text-gray-400 dark:text-gray-500">查到的资料会同时给每位参与者</span>
		</div>
	{:else if research.status === 'done'}
		<div class="flex flex-wrap items-center gap-1.5">
			<button
				type="button"
				class="dc-chip !text-gray-700 dark:!text-gray-200"
				aria-expanded={open}
				on:click={() => (open = !open)}
				data-discuss-research-toggle
			>
				<svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
					><circle cx="8" cy="8" r="6.2" stroke="currentColor" stroke-width="1.3" /><path
						d="M1.8 8h12.4M8 1.8c1.8 2 1.8 10.4 0 12.4M8 1.8c-1.8 2-1.8 10.4 0 12.4"
						stroke="currentColor"
						stroke-width="1.1"
					/></svg
				>
				资料 · {research.sources.length} 个来源
				<svg class="size-3 transition-transform {open ? 'rotate-180' : ''}" viewBox="0 0 12 12" fill="none" aria-hidden="true"
					><path d="m3 4.5 3 3 3-3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg
				>
			</button>
			{#each research.sources as source (source.n)}
				<a
					href={source.url}
					target="_blank"
					rel="noopener noreferrer"
					class="dc-chip max-w-[12rem] truncate"
					title={source.title}
					><span class="tm-num text-gray-400">[{source.n}]</span> {domainOf(source.url)}</a
				>
			{/each}
		</div>
		{#if open}
			<ol class="flex flex-col gap-2 rounded-xl bg-gray-500/5 p-3" transition:slide={{ duration: 180 }} data-discuss-sources>
				{#each research.sources as source (source.n)}
					<li class="flex min-w-0 flex-col gap-1 text-xs leading-relaxed">
						<div class="min-w-0 truncate">
							<a href={source.url} target="_blank" rel="noopener noreferrer" class="font-medium text-gray-800 hover:underline dark:text-gray-100"
								><span class="tm-num mr-1 text-gray-400">[{source.n}]</span>{source.title}</a
							>
							<span class="ml-1 text-gray-400">{domainOf(source.url)}</span>
						</div>
						<div class="dc-excerpt text-gray-500 dark:text-gray-400">{source.excerpt}</div>
						{#if source.images && source.images.length > 0}
							<div class="mt-0.5 flex gap-1.5 overflow-x-auto pb-0.5" data-douyin-source-thumbs>
								{#each source.images as thumb (thumb.url)}
									<button
										type="button"
										class="size-12 shrink-0 cursor-zoom-in overflow-hidden rounded-lg border border-gray-500/15 bg-gray-500/10"
										title="看大图"
										on:click={() => openPreviewByUrl(thumb.url)}
									>
										<img src={imgSrc(thumb.url)} alt={thumb.title || source.title} class="size-full object-cover" loading="lazy" draggable="false" />
									</button>
								{/each}
							</div>
						{/if}
					</li>
				{/each}
			</ol>
		{/if}
	{:else}
		<p class="text-xs text-gray-400 dark:text-gray-500">
			{research.status === 'skipped'
				? '判断这个问题不需要联网查资料。'
				: research.status === 'empty'
				? '联网没有找到可用的资料，讨论照常进行。'
				: research.status === 'stopped'
					? '查资料被停止。'
					: `联网查资料失败：${research.error || '未知原因'}。讨论照常进行。`}
		</p>
	{/if}
	{#if douyinImages.length > 0}
		<div class="flex flex-col gap-2" data-douyin-images>
			<div class="flex flex-wrap items-center gap-2">
				<button
					type="button"
					class="dc-chip !text-gray-700 dark:!text-gray-200"
					aria-expanded={imagesOpen}
					on:click={() => (imagesOpen = !imagesOpen)}
					data-douyin-images-toggle
				>
					<svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
						><rect x="2.25" y="3" width="11.5" height="10" rx="1.6" stroke="currentColor" stroke-width="1.3" /><circle cx="6" cy="6.6" r="1.2" stroke="currentColor" stroke-width="1.2" /><path
							d="m2.75 11.5 3.2-2.9 2.3 2 2.1-1.7 2.9 2.6"
							stroke="currentColor"
							stroke-width="1.3"
							stroke-linejoin="round"
						/></svg
					>
					抖音图片 · {douyinImages.length} 张
					<svg class="size-3 transition-transform {imagesOpen ? 'rotate-180' : ''}" viewBox="0 0 12 12" fill="none" aria-hidden="true"
						><path d="m3 4.5 3 3 3-3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg
					>
				</button>
				<span class="text-2xs text-gray-400 dark:text-gray-500">点击看大图</span>
			</div>
			{#if imagesOpen}
				<div
					class="grid grid-cols-2 gap-2 min-[600px]:grid-cols-3"
					transition:slide={{ duration: 160 }}
					data-douyin-images-grid
				>
					{#each douyinImages as img, idx (img.id || img.url)}
						{@const workLink = safeHttpUrl(img.work_url)}
						<figure
							class="flex min-w-0 flex-col overflow-hidden rounded-xl border border-gray-500/10 bg-gray-500/5"
							data-douyin-image-card
						>
							<button
								type="button"
								class="relative block aspect-[4/3] w-full cursor-zoom-in overflow-hidden bg-gray-500/10"
								title="看大图"
								on:click={() => openPreviewAt(idx)}
								data-douyin-image-open
							>
								<img
									src={imgSrc(img.url)}
									alt={imgAlt(img)}
									class="size-full object-cover"
									loading="lazy"
									draggable="false"
								/>
								<span class="pointer-events-none absolute top-1.5 left-1.5 rounded-md bg-black/55 px-1.5 py-0.5 text-[10px] leading-none text-white">
									{kindLabel(img.image_kind)}
								</span>
								{#if img.total && img.total > 1}
									<span class="tm-num pointer-events-none absolute right-1.5 bottom-1.5 rounded-md bg-black/55 px-1.5 py-0.5 text-[10px] leading-none text-white">
										{img.index ?? 1}/{img.total}
									</span>
								{/if}
							</button>
							<figcaption class="flex min-w-0 items-center justify-between gap-1.5 px-2 py-1.5 text-2xs leading-snug text-gray-600 dark:text-gray-300">
								<span class="min-w-0 truncate" title={imgAlt(img)}>
									{#if img.source_n}<span class="tm-num mr-0.5 text-gray-400">[{img.source_n}]</span>{/if}{img.title || img.author || '抖音图片'}
								</span>
								{#if workLink}
									<a
										href={workLink}
										target="_blank"
										rel="noopener noreferrer"
										class="shrink-0 text-gray-400 underline-offset-2 hover:text-gray-700 hover:underline dark:hover:text-gray-200"
									>原作品</a>
								{/if}
							</figcaption>
						</figure>
					{/each}
				</div>
			{/if}
		</div>
	{/if}
	{#if douyinNotice}
		<p class="text-xs text-amber-600 dark:text-amber-400" data-douyin-research-notice>{douyinNotice}</p>
	{/if}
	{#each research.lookups ?? [] as lookup (lookup.round)}
		<p class="flex flex-wrap items-center gap-1.5 text-2xs text-gray-400 dark:text-gray-500" data-discuss-lookup={lookup.status}>
			{#if lookup.status === 'running'}
				<span class="size-2.5 shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent" aria-hidden="true" />
			{/if}
			<span>第 {lookup.round} 轮后补查</span>
			{#each lookup.queries as q}
				<span class="dc-chip !py-0.5">{q}</span>
			{/each}
			<span
				>{lookup.status === 'running'
					? '查找中…'
					: lookup.status === 'done'
						? `新增 ${lookup.added} 个来源`
						: lookup.status === 'empty'
							? '没有新资料'
							: lookup.status === 'stopped'
								? '已停止'
								: `失败：${lookup.error || '未知原因'}`}</span
			>
		</p>
	{/each}
</div>

{#if activeImage}
	<ImagePreview
		bind:show={showPreview}
		src={imgSrc(activeImage.url)}
		alt={imgAlt(activeImage)}
		actions={previewActions}
	/>
{/if}
