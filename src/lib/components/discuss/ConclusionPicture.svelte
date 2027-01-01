<script lang="ts">
	import { toast } from 'svelte-sonner';
	import type { ModeIllustration } from '$lib/apis/discussions';
	import { WEBUI_BASE_URL } from '$lib/constants';
	import ImagePreview from '$lib/components/common/ImagePreview.svelte';
	import { now } from '$lib/components/teams/clock';
	import { pictureElapsed, pictureError, pictureState, pictureStep, pictureUrl } from './model';

	/** 结论配图 of a finished answer (精答) or conclusion (讨论台): drawn on its own once the text is
	 *  done, in the owner's 「手绘万能图」 template, and kept in the image studio gallery too.
	 *  「重画」 draws it again, with what should be different; the picture there is stays until the
	 *  new one is ready, and for good when that fails. */
	export let illustration: ModeIllustration | null | undefined;
	export let alt = '配图';
	/** Draws it again; null where this user may not. */
	export let redraw: ((wish?: string) => Promise<unknown>) | null = null;

	let showPreview = false;
	let asking = false;
	let starting = false;
	let wish = '';
	let field: HTMLInputElement;

	$: status = pictureState(illustration, $now);
	$: elapsed = pictureElapsed(illustration, $now);
	$: url = pictureUrl(illustration, $now);
	$: src = url.startsWith('/') ? `${WEBUI_BASE_URL}${url}` : url;
	// what it is of: the one shown, which while drawing is the one before
	$: shown = status === 'ready' ? illustration : illustration?.before;
	// the new one did not come: this is the one before
	$: lost = !url ? '' : status === 'failed' ? pictureError(illustration, $now) : status === 'ready' ? (illustration?.error ?? '') : '';

	const ask = () => {
		asking = !asking;
		// where there is a keyboard, straight into the line; on a phone it would cover the picture
		if (asking && window.matchMedia?.('(pointer: fine)').matches) setTimeout(() => field?.focus());
	};
	const again = async () => {
		if (!redraw || starting) return;
		starting = true;
		try {
			await redraw(wish.trim() || undefined);
			asking = false;
			wish = '';
		} catch (e: unknown) {
			toast.error((e instanceof Error ? e.message : typeof e === 'string' ? e : '') || '没能开始，请稍后再试');
		} finally {
			starting = false;
		}
	};
</script>

{#if status === 'generating'}
	<div class="dc-picture tm-live mb-3 flex items-center gap-3 rounded-xl bg-gray-500/5 px-3.5 py-3" data-mode-picture="generating">
		<svg class="size-4 shrink-0 text-gray-400" viewBox="0 0 16 16" fill="none" aria-hidden="true"
			><rect x="2.25" y="3" width="11.5" height="10" rx="1.6" stroke="currentColor" stroke-width="1.3" /><circle cx="6" cy="6.6" r="1.2" stroke="currentColor" stroke-width="1.2" /><path
				d="m2.75 11.5 3.2-2.9 2.3 2 2.1-1.7 2.9 2.6"
				stroke="currentColor"
				stroke-width="1.3"
				stroke-linejoin="round"
			/></svg
		>
		<div class="min-w-0 flex-1 text-xs text-gray-500 dark:text-gray-400">
			<span class="tm-shimmer text-xsm font-medium text-gray-800 dark:text-gray-100">{url ? '正在重画' : '正在配图'}</span>
			<span>
				· {illustration?.template ? `「${illustration.template}」· ` : ''}{pictureStep(illustration)}{elapsed
					? ` · 已 ${elapsed}s`
					: ''}{url ? ' · 画好前先留着这张' : ''}
			</span>
			{#if illustration?.wish}<span class="block break-words" data-mode-picture-wish>这次的要求：{illustration.wish}</span>{/if}
		</div>
	</div>
{/if}
{#if url}
	<figure class="dc-picture mb-4 {status === 'generating' ? 'opacity-60' : ''}" data-mode-picture="ready">
		<!-- a preview in place (the file link itself is a download) -->
		<button
			type="button"
			class="block w-full cursor-zoom-in overflow-hidden rounded-xl bg-gray-500/5"
			title="看大图"
			on:click={() => (showPreview = true)}
			data-mode-picture-open
		>
			<img {src} {alt} class="w-full object-contain" loading="lazy" draggable="false" />
		</button>
		<figcaption class="mt-1.5 flex items-center justify-between gap-3 text-2xs text-gray-500 dark:text-gray-500">
			<span class="min-w-0">
				配图：{shown?.template ?? '模板'}{shown?.model ? ` · ${shown.model}` : ''} · 已存进<a
					href="/workspace/images?tab=gallery"
					class="underline-offset-2 hover:text-gray-700 hover:underline dark:hover:text-gray-200">生图图库</a
				>
			</span>
			{#if redraw && status !== 'generating'}
				<button type="button" class="dc-chip min-h-10 shrink-0" aria-expanded={asking} on:click={ask} data-mode-picture-again>{asking ? '不画了' : '重画'}</button>
			{/if}
		</figcaption>
	</figure>
	{#if lost || (asking && redraw && status !== 'generating')}
		<div class="-mt-3 mb-4">
			{#if lost}<p class="text-2xs text-amber-700 dark:text-amber-300" data-mode-picture-lost>没重画成：{lost}。上面还是原来那张。</p>{/if}
			{#if asking && redraw && status !== 'generating'}
				<form class="mt-1.5 flex items-center gap-2" on:submit|preventDefault={again} data-mode-picture-form>
					<input
						bind:this={field}
						bind:value={wish}
						maxlength="200"
						enterkeyhint="done"
						aria-label="这次想改什么"
						placeholder="想改什么？如：字少一点、只画价格对比（可不填）"
						class="h-10 min-w-0 flex-1 rounded-lg border border-gray-200 bg-transparent px-3 text-base outline-hidden placeholder:text-gray-400 focus:border-gray-400 sm:text-sm dark:border-gray-700 dark:focus:border-gray-500"
					/>
					<button type="submit" class="dc-chip min-h-10 shrink-0" disabled={starting} data-mode-picture-go>{starting ? '在开始…' : '开始重画'}</button>
				</form>
				<p class="mt-1 text-2xs text-gray-500">会再花一次生图，通常 1–3 分钟；原来那张仍在图库里。</p>
			{/if}
		</div>
	{/if}
{:else if status === 'failed'}
	<p class="mb-2 text-2xs text-gray-500 dark:text-gray-500" title={pictureError(illustration, $now)} data-mode-picture="failed">
		配图没画成：{pictureError(illustration, $now)}
	</p>
{/if}

{#if src}
	<ImagePreview bind:show={showPreview} {src} {alt} />
{/if}
