<script lang="ts">
	/**
	 * 对比的结果区: one cell per model, side by side — its name, state and time, the picture in
	 * the same render slot as a single run (作参考图 / 预览 / 发到对话 / 做视频 / 下载), 重试 for
	 * a failed one only, and 以后用它 (leave 对比, keep this model). Phones: one column; from
	 * 600px two; three only where the results area itself is wide enough (container query).
	 *
	 * Covered (蒙眼选, orbit/blind.ts): the cells stand in another order with a number for a name, and
	 * nothing that tells them apart (who was first, a note, an error's words) is shown until one is
	 * picked or the names are asked for.
	 */
	import '$lib/components/starcore/starcore.css';
	import RenderSlot from '$lib/components/starcore/RenderSlot.svelte';
	import StatusChip from '$lib/components/teams/StatusChip.svelte';
	import SidebarModeIcon from '$lib/components/layout/Sidebar/SidebarModeIcon.svelte';
	import ArrowsPointingOut from '$lib/components/icons/ArrowsPointingOut.svelte';
	import ArrowDownTray from '$lib/components/icons/ArrowDownTray.svelte';
	import ChatBubble from '$lib/components/icons/ChatBubble.svelte';
	import { compareCellSeconds, requestRatio, type CompareCell } from '$lib/utils/image-compare';
	import { artUrl } from '$lib/components/orbit/art';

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
	/** Where each cell stands; null: as they were sent. */
	export let order: number[] | null = null;
	/** The names are covered. `lit`: every picture is there, so one can be picked. */
	export let cover: { lit: boolean } | null = null;
	/** The cell picked while its name was covered. */
	export let winner = -1;
	/** 1–3 pick while covered: off while something lies over the page. */
	export let keys = true;
	export let onPick: (index: number) => void = () => {};
	export let onNone: (end: 'tie' | 'none') => void = () => {};
	export let onPeek: () => void = () => {};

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

	$: places = order && order.length === cells.length ? order : cells.map((_, i) => i);
	// while covered every cell waits for the last one: who was first would say who it is
	$: looks = cells.map((cell) => (cover && !cover.lit && cell.state !== 'unknown' ? 'active' : cell.state));
	$: since = Math.min(...cells.map((cell) => cell.startedAt));
	$: drawn = cells.filter((cell) => cell.state === 'done').length;
	const onKey = (event: KeyboardEvent) => {
		if (!cover?.lit || !keys || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
		if ((event.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
		const index = places[Number(event.key) - 1];
		if (index === undefined || cells[index].state !== 'done') return;
		event.preventDefault();
		onPick(index);
	};
</script>

<svelte:window on:keydown={onKey} />

<div class="ic-wrap" data-image-compare data-covered={cover ? 'true' : undefined}>
	{#if cover}
		<div class="ic-blind" role="status" data-image-compare-blind>
			<p>
				{#if cover.lit}先别管是谁画的，挑你最喜欢的一张
				{:else}到齐了一起亮出来，先不说哪张是谁画的 · {drawn}/{cells.length}{/if}
			</p>
			<button type="button" class="tm-btn-ghost shrink-0" data-image-compare-peek on:click={onPeek}>看名字</button>
		</div>
	{/if}
	<div class="ic-grid" data-count={cells.length} data-image-compare-grid>
		{#each places as index, place (`${cells[index].run.group?.id ?? ''}:${cells[index].run.group?.slot ?? index}`)}
			{@const cell = cells[index]}
			{@const look = looks[index]}
			{@const name = cover ? `${place + 1} 号` : cell.label}
			{@const seconds = !cover
				? compareCellSeconds(cell, now)
				: look === 'active'
					? Math.max(0, Math.floor((now - (cover.lit ? cell.startedAt : since)) / 1000))
					: null}
			<article class="ic-cell" data-image-compare-cell={cover ? place + 1 : cell.value} data-state={look}>
				<header class="ic-head">
					{#if !cover && winner === index}<img class="ic-cup" src={artUrl('icon-cup')} alt="你挑的" />{/if}
					<span class="ic-name" title={name} data-image-compare-model>{name}</span>
					<StatusChip status={STATUS[look][0]} label={STATUS[look][1]} size="xs" />
					{#if seconds !== null}
						<span class="ic-time" data-image-compare-clock
							>{look === 'active' ? `已等 ${seconds}s` : `用时 ${seconds}s`}</span
						>
					{/if}
				</header>

				{#if look === 'unknown'}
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
						state={look === 'active' ? 'rendering' : slotState(cell)}
						index={1}
						ratio={cover && look === 'active' ? requestRatio(cell.run.payload) : cell.ratio}
						waited={look === 'active' ? seconds : null}
						error={cover ? '这一格没画出来，原因等揭晓后再看。' : cell.error}
						hint={cover ? '' : cell.hint}
						{develop}
					>
						{#if cell.images[0]}
							<button
								type="button"
								class="block size-full cursor-zoom-in"
								aria-label="预览 {name}"
								on:click={() => onPreview(index)}
								><img src={cell.images[0].url} alt={name} loading="lazy" /></button
							>
						{/if}
						<svelte:fragment slot="actions">
							{#if cell.images[0] && !cover}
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

				{#if cover}
					{#if cover.lit && cell.state === 'done'}
						<button type="button" class="ic-pick" data-image-compare-pick={place + 1} on:click={() => onPick(index)}>挑这张</button>
					{/if}
				{:else if cell.note || SAVE[cell.save] || cell.state === 'done'}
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
	{#if cover?.lit}
		<div class="ic-none">
			<button type="button" class="tm-btn-ghost" data-image-compare-none="tie" on:click={() => onNone('tie')}>分不出</button>
			<button type="button" class="tm-btn-ghost" data-image-compare-none="none" on:click={() => onNone('none')}>都不行</button>
		</div>
	{/if}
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
	.ic-blind {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		margin-bottom: 0.75rem;
		padding: 0.35rem 0.4rem 0.35rem 0.8rem;
		border-radius: 0.9rem;
		background: rgb(99 102 241 / 0.08);
		font-size: 0.8125rem;
		line-height: 1.3rem;
		font-variant-numeric: tabular-nums;
	}
	.ic-blind p {
		min-width: 0;
		margin: 0;
	}
	.ic-blind button,
	.ic-none button {
		min-height: 2.5rem;
	}
	.ic-none {
		display: flex;
		justify-content: center;
		gap: 0.6rem;
		margin-top: 0.75rem;
	}
	.ic-none button {
		flex: 0 1 9rem;
	}
	.ic-pick {
		min-height: 2.75rem;
		border-radius: 0.9rem;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
		font-size: 0.875rem;
		font-weight: 700;
	}
	.ic-pick:active {
		transform: translateY(1px);
	}
	.ic-cup {
		width: 1.6rem;
		height: 1.6rem;
		margin: -0.2rem 0;
		object-fit: contain;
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
