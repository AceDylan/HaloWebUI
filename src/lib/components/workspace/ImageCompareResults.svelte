<script lang="ts">
	/**
	 * 对比的结果区: one cell per model, side by side — its name, state and time, the picture in
	 * the same render slot as a single run (作参考图 / 预览 / 发到对话 / 做视频 / 下载), 重试 for
	 * a failed one only, and 以后用它 (leave 对比, keep this model). Phones: one column; from
	 * 600px two; three only where the results area itself is wide enough (container query).
	 */
	import '$lib/components/starcore/starcore.css';
	import RenderSlot from '$lib/components/starcore/RenderSlot.svelte';
	import StatusChip from '$lib/components/teams/StatusChip.svelte';
	import SidebarModeIcon from '$lib/components/layout/Sidebar/SidebarModeIcon.svelte';
	import ArrowsPointingOut from '$lib/components/icons/ArrowsPointingOut.svelte';
	import ArrowDownTray from '$lib/components/icons/ArrowDownTray.svelte';
	import ChatBubble from '$lib/components/icons/ChatBubble.svelte';
	import { compareCellSeconds, type CompareCell } from '$lib/utils/image-compare';

	export let cells: CompareCell[] = [];
	/** The parent's clock (ms), ticking while a model draws. */
	export let now = Date.now();
	/** Pictures that arrived while the page waited: they develop once. */
	export let develop = false;
	export let sendingToVideo = false;
	export let retryDisabled = false;
	export let onPreview: (index: number) => void = () => {};
	export let onReference: (url: string) => void = () => {};
	export let onChat: (url: string) => void = () => {};
	export let onVideo: (url: string) => void = () => {};
	export let onDownload: (url: string, index: number) => void = () => {};
	export let onRetry: (index: number) => void = () => {};
	export let onAdopt: (index: number) => void = () => {};
	export let onCheck: (index: number) => void = () => {};
	export let onForget: (index: number) => void = () => {};

	const STATUS: Record<CompareCell['state'], [string, string]> = {
		active: ['running', '出图中'],
		done: ['done', '已出图'],
		failed: ['failed', '失败'],
		unknown: ['waiting_user', '待确认']
	};
	const SAVE: Record<CompareCell['save'], string> = {
		pending: '',
		active: '入图库中',
		done: '已入图库',
		handled: '已入过图库',
		failed: '没存进图库'
	};
	const slotState = (cell: CompareCell) =>
		cell.state === 'done' ? 'ready' : cell.state === 'failed' ? 'failed' : 'rendering';
</script>

<div class="ic-wrap" data-image-compare>
	<div class="ic-grid" data-count={cells.length} data-image-compare-grid>
		{#each cells as cell, index (`${cell.run.group?.id ?? ''}:${cell.run.group?.slot ?? index}`)}
			{@const seconds = compareCellSeconds(cell, now)}
			<article class="ic-cell" data-image-compare-cell={cell.value} data-state={cell.state}>
				<header class="ic-head">
					<span class="ic-name" title={cell.label} data-image-compare-model>{cell.label}</span>
					<StatusChip status={STATUS[cell.state][0]} label={STATUS[cell.state][1]} size="xs" />
					{#if seconds !== null}
						<span class="ic-time" data-image-compare-clock
							>{cell.state === 'active' ? `已等 ${seconds}s` : `用时 ${seconds}s`}</span
						>
					{/if}
				</header>

				{#if cell.state === 'unknown'}
					<div class="ic-unknown" role="status" data-image-compare-unknown>
						<p>暂时确认不了结果，可能还在画。「查询结果」只读原来那次，不会再画一张。</p>
						<div class="flex flex-wrap gap-1.5">
							<button
								type="button"
								class="tm-btn-ghost !px-2.5 !py-1 !text-xs"
								data-image-compare-check
								on:click={() => onCheck(index)}>查询结果</button
							>
							<button
								type="button"
								class="tm-btn-ghost !px-2.5 !py-1 !text-xs"
								data-image-compare-forget
								on:click={() => onForget(index)}>不再等它</button
							>
						</div>
					</div>
				{:else}
					<RenderSlot
						state={slotState(cell)}
						index={1}
						ratio={cell.ratio}
						waited={cell.state === 'active' ? seconds : null}
						error={cell.error}
						hint={cell.hint}
						{develop}
					>
						{#if cell.images[0]}
							<button
								type="button"
								class="block size-full cursor-zoom-in"
								aria-label="预览 {cell.label}"
								on:click={() => onPreview(index)}
								><img src={cell.images[0].url} alt={cell.label} loading="lazy" /></button
							>
						{/if}
						<svelte:fragment slot="actions">
							{#if cell.images[0]}
								{@const url = cell.images[0].url}
								<span class="sc-slot-pill pointer-events-none !bg-black/45 font-mono !text-2xs" data-meta
									>{cell.images[0].size || cell.sizeLabel}</span
								>
								<button
									type="button"
									class="sc-slot-pill"
									data-image-result-reference
									on:click|stopPropagation={() => onReference(url)}
									title="作参考图">作参考图</button
								>
								<button
									type="button"
									class="sc-slot-pill"
									data-icon
									on:click|stopPropagation={() => onPreview(index)}
									aria-label="预览"
									title="预览"><ArrowsPointingOut className="size-4" /></button
								>
								<button
									type="button"
									class="sc-slot-pill"
									data-icon
									data-image-result-chat
									on:click|stopPropagation={() => onChat(url)}
									aria-label="发到对话"
									title="发到对话"><ChatBubble className="size-4" /></button
								>
								<button
									type="button"
									class="sc-slot-pill"
									data-icon
									data-image-result-video={index}
									disabled={sendingToVideo}
									on:click|stopPropagation={() => onVideo(url)}
									aria-label="用这张图做视频"
									title="用这张图做视频"><SidebarModeIcon mode="video" className="size-4" /></button
								>
								<button
									type="button"
									class="sc-slot-pill"
									data-icon
									data-image-result-download
									on:click|stopPropagation={() => onDownload(url, index)}
									aria-label="下载"
									title="下载"><ArrowDownTray className="size-4" /></button
								>
							{/if}
						</svelte:fragment>
						<svelte:fragment slot="retry">
							<button
								type="button"
								class="tm-btn-ghost !px-2.5 !py-1 !text-xs"
								disabled={retryDisabled}
								data-image-compare-retry
								on:click={() => onRetry(index)}>重试</button
							>
						</svelte:fragment>
					</RenderSlot>
				{/if}

				{#if cell.note || SAVE[cell.save] || cell.state === 'done'}
					<footer class="ic-foot">
						{#if cell.note}<span class="ic-note" data-image-compare-note>{cell.note}</span>{/if}
						{#if SAVE[cell.save]}<span class="ic-save" data-image-compare-save={cell.save}>{SAVE[cell.save]}</span>{/if}
						{#if cell.state === 'done'}
							<button
								type="button"
								class="sc-opt ml-auto !py-1 !text-xs"
								title="关掉对比，以后用这个模型出图"
								data-image-compare-adopt
								on:click={() => onAdopt(index)}>以后用它</button
							>
						{/if}
					</footer>
				{/if}
			</article>
		{/each}
	</div>
</div>

<style>
	.ic-wrap {
		container-type: inline-size;
	}
	/* phones: one column; the results area decides the rest (two, three only where it is wide) */
	.ic-grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.75rem;
	}
	@container (min-width: 30rem) {
		.ic-grid {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@container (min-width: 54rem) {
		.ic-grid[data-count='3'] {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	@media (max-width: 599px) {
		.ic-grid {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	.ic-cell {
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 0.45rem;
	}
	.ic-head,
	.ic-foot {
		display: flex;
		min-width: 0;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem;
	}
	.ic-name {
		min-width: 0;
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.8125rem;
		font-weight: 600;
	}
	.ic-time,
	.ic-note,
	.ic-save {
		font-size: 0.6875rem;
		line-height: 1rem;
		color: rgb(107 114 128);
	}
	.ic-time {
		margin-left: auto;
		font-variant-numeric: tabular-nums;
	}
	:global(.dark) .ic-time,
	:global(.dark) .ic-note,
	:global(.dark) .ic-save {
		color: rgb(156 163 175);
	}
	.ic-note {
		color: rgb(180 83 9);
	}
	:global(.dark) .ic-note {
		color: rgb(252 211 77);
	}
	.ic-unknown {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		border-radius: 0.9rem;
		padding: 0.75rem;
		font-size: 0.8125rem;
		line-height: 1.4rem;
		background: rgb(245 158 11 / 0.07);
		box-shadow: inset 0 0 0 1px rgb(245 158 11 / 0.2);
	}
</style>
