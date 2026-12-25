<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { toast } from 'svelte-sonner';
	import Modal from '$lib/components/common/Modal.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';
	import { WEBUI_API_BASE_URL } from '$lib/constants';
	import { uploadFileReliably } from '$lib/utils/reliable-upload';
	import {
		GRID_MAX_DIV,
		GRID_MIN_DIV,
		GRID_PRESETS,
		clampStop,
		computeGridCells,
		evenStops,
		scaleForCanvas
	} from '$lib/utils/image-canvas-tools';

	export let show = false;
	export let imageUrl = '';
	export let imageTitle = '';
	export let imagePrompt = '';
	export let maxReferences = 4;

	const dispatch = createEventDispatcher<{
		savedGallery: { urls: { url: string; width: number; height: number; index: number }[] };
		useReferences: { urls: string[] };
	}>();

	let rows = 2;
	let cols = 2;
	let rowStops: number[] = evenStops(2);
	let colStops: number[] = evenStops(2);
	let selected = new Set<number>([0, 1, 2, 3]);
	let imgEl: HTMLImageElement | null = null;
	let stageEl: HTMLDivElement | null = null;
	let naturalWidth = 0;
	let naturalHeight = 0;
	let loadError = false;
	let exporting = false;
	let exportProgress = '';
	let dragging: { axis: 'row' | 'col'; index: number } | null = null;
	let prevUrl = '';

	const resetSelection = (r: number, c: number) => {
		const next = new Set<number>();
		for (let i = 0; i < r * c; i++) next.add(i);
		selected = next;
	};

	const setGrid = (r: number, c: number) => {
		const safeR = Number.isFinite(r) ? r : rows;
		const safeC = Number.isFinite(c) ? c : cols;
		rows = Math.max(GRID_MIN_DIV, Math.min(GRID_MAX_DIV, Math.round(safeR)));
		cols = Math.max(GRID_MIN_DIV, Math.min(GRID_MAX_DIV, Math.round(safeC)));
		rowStops = evenStops(rows);
		colStops = evenStops(cols);
		resetSelection(rows, cols);
	};

	$: if (show && imageUrl !== prevUrl) {
		prevUrl = imageUrl;
		loadError = false;
		naturalWidth = 0;
		naturalHeight = 0;
		setGrid(2, 2);
	}
	$: if (!show) {
		prevUrl = '';
		dragging = null;
	}

	$: totalCells = rows * cols;
	$: selectedCount = selected.size;
	$: colBounds = [0, ...colStops, 1];
	$: rowBounds = [0, ...rowStops, 1];
	$: cellsMeta = Array.from({ length: totalCells }, (_, i) => {
		const row = Math.floor(i / cols);
		const col = i % cols;
		return {
			index: i,
			row,
			col,
			left: colBounds[col] * 100,
			top: rowBounds[row] * 100,
			width: (colBounds[col + 1] - colBounds[col]) * 100,
			height: (rowBounds[row + 1] - rowBounds[row]) * 100
		};
	});

	const toggleCell = (idx: number) => {
		const next = new Set(selected);
		if (next.has(idx)) next.delete(idx);
		else next.add(idx);
		selected = next;
	};

	const selectAll = () => resetSelection(rows, cols);
	const invertSelection = () => {
		const next = new Set<number>();
		for (let i = 0; i < totalCells; i++) {
			if (!selected.has(i)) next.add(i);
		}
		selected = next;
	};

	const startDrag = (axis: 'row' | 'col', index: number, event: PointerEvent) => {
		event.stopPropagation();
		event.preventDefault();
		dragging = { axis, index };
		(event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId);
	};

	const onStagePointerMove = (event: PointerEvent) => {
		if (!dragging || !stageEl) return;
		const rect = stageEl.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		if (dragging.axis === 'col') {
			const val = (event.clientX - rect.left) / rect.width;
			colStops = clampStop(colStops, dragging.index, val);
		} else {
			const val = (event.clientY - rect.top) / rect.height;
			rowStops = clampStop(rowStops, dragging.index, val);
		}
	};

	const onStagePointerUp = () => {
		dragging = null;
	};

	const onImgLoad = () => {
		if (!imgEl) return;
		naturalWidth = imgEl.naturalWidth || 0;
		naturalHeight = imgEl.naturalHeight || 0;
		loadError = naturalWidth <= 0 || naturalHeight <= 0;
	};

	const sliceSelectedAndUpload = async (limit?: number) => {
		if (!imgEl || !naturalWidth || !naturalHeight) {
			toast.error('图片尚未加载完成');
			return [];
		}
		const chosen = Array.from(selected).sort((a, b) => a - b);
		if (!chosen.length) {
			toast.info('请至少勾选 1 个宫格');
			return [];
		}
		const targetIndexes = limit ? chosen.slice(0, limit) : chosen;
		if (limit && chosen.length > limit) {
			toast.info(`参考图最多还能带入 ${limit} 张，已按顺序切取前 ${limit} 格`);
		}
		const rects = computeGridCells(naturalWidth, naturalHeight, colStops, rowStops);
		const results: { url: string; width: number; height: number; index: number }[] = [];
		exporting = true;
		try {
			for (let k = 0; k < targetIndexes.length; k++) {
				const cellIdx = targetIndexes[k];
				const rect = rects[cellIdx];
				if (!rect) continue;
				exportProgress = `正在切分上传 ${k + 1}/${targetIndexes.length}…`;
				const scaled = scaleForCanvas(rect.w, rect.h);
				const canvas = document.createElement('canvas');
				canvas.width = scaled.width;
				canvas.height = scaled.height;
				const ctx = canvas.getContext('2d');
				if (!ctx) throw new Error('浏览器不支持 Canvas 导出');
				ctx.drawImage(
					imgEl,
					rect.x,
					rect.y,
					rect.w,
					rect.h,
					0,
					0,
					scaled.width,
					scaled.height
				);
				const blob = await new Promise<Blob | null>((resolve) =>
					canvas.toBlob((b) => resolve(b), 'image/png')
				);
				if (!blob) throw new Error('生成图片失败');
				const safeBase = (imageTitle || imagePrompt || 'grid')
					.replace(/[^\u4e00-\u9fa5A-Za-z0-9_-]+/g, '_')
					.slice(0, 24);
				const file = new File([blob], `${safeBase || 'grid'}_${cellIdx + 1}.png`, {
					type: 'image/png'
				});
				const { file: uploaded } = await uploadFileReliably(localStorage.token, file, {
					process: false
				});
				if (!uploaded?.id) throw new Error('上传切分图失败');
				results.push({
					url: `${WEBUI_API_BASE_URL}/files/${uploaded.id}/content`,
					width: scaled.width,
					height: scaled.height,
					index: cellIdx + 1
				});
			}
			return results;
		} catch (error) {
			console.warn('Grid split failed', error);
			toast.error(error instanceof Error ? error.message : '宫格切分失败');
			return [];
		} finally {
			exporting = false;
			exportProgress = '';
		}
	};

	const saveToGallery = async () => {
		const results = await sliceSelectedAndUpload();
		if (!results.length) return;
		dispatch('savedGallery', { urls: results });
		show = false;
	};

	const useAsReferences = async () => {
		const results = await sliceSelectedAndUpload(Math.max(1, maxReferences));
		if (!results.length) return;
		dispatch('useReferences', { urls: results.map((r) => r.url) });
		show = false;
	};
</script>

<Modal bind:show size="3xl">
	<div
		class="flex max-h-[90dvh] flex-col gap-3 px-4 pb-4 pt-3.5 text-gray-800 sm:px-5 dark:text-gray-100"
		data-image-grid-split-modal
	>
		<div class="flex items-center justify-between gap-2">
			<div class="min-w-0">
				<div class="text-base font-semibold">宫格切分</div>
				<div class="text-xs text-gray-500 dark:text-gray-400">
					纯浏览器切分，不扣模型额度；可拖动虚线微调切口，点格子勾选要保留的图
				</div>
			</div>
			<button
				type="button"
				class="rounded-full p-1 text-gray-400 transition hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800 dark:hover:text-gray-200"
				aria-label="关闭"
				disabled={exporting}
				on:click={() => (show = false)}
			>
				<XMark className="size-4" />
			</button>
		</div>

		<!-- Presets & custom rows/cols -->
		<div class="flex flex-wrap items-center gap-2 text-xs">
			<div class="flex flex-wrap items-center gap-1.5">
				{#each GRID_PRESETS as preset (preset.label)}
					<button
						type="button"
						class="sc-opt !min-h-7 !px-2.5 !py-1 {rows === preset.rows && cols === preset.cols ? 'is-on' : ''}"
						disabled={exporting}
						data-grid-preset={preset.label}
						on:click={() => setGrid(preset.rows, preset.cols)}
					>
						{preset.label}
					</button>
				{/each}
			</div>
			<div class="flex flex-wrap items-center gap-1.5 text-gray-600 dark:text-gray-300">
				<label class="flex items-center gap-1">
					<span>行</span>
					<input
						type="number"
						min={GRID_MIN_DIV}
						max={GRID_MAX_DIV}
						value={rows}
						disabled={exporting}
						class="w-12 rounded-lg border border-gray-300 bg-transparent px-1.5 py-0.5 text-center dark:border-gray-700"
						on:change={(e) => {
							const raw = e.currentTarget.value.trim();
							setGrid(raw === '' ? rows : Number(raw), cols);
							e.currentTarget.value = String(rows);
						}}
					/>
				</label>
				<span>×</span>
				<label class="flex items-center gap-1">
					<span>列</span>
					<input
						type="number"
						min={GRID_MIN_DIV}
						max={GRID_MAX_DIV}
						value={cols}
						disabled={exporting}
						class="w-12 rounded-lg border border-gray-300 bg-transparent px-1.5 py-0.5 text-center dark:border-gray-700"
						on:change={(e) => {
							const raw = e.currentTarget.value.trim();
							setGrid(rows, raw === '' ? cols : Number(raw));
							e.currentTarget.value = String(cols);
						}}
					/>
				</label>
				<button
					type="button"
					class="sc-opt !min-h-7 !px-2 !py-1"
					disabled={exporting}
					on:click={() => {
						rowStops = evenStops(rows);
						colStops = evenStops(cols);
					}}
				>
					重置均分
				</button>
				<button
					type="button"
					class="sc-opt !min-h-7 !px-2 !py-1"
					disabled={exporting}
					on:click={selectAll}
				>
					全选
				</button>
				<button
					type="button"
					class="sc-opt !min-h-7 !px-2 !py-1"
					disabled={exporting}
					on:click={invertSelection}
				>
					反选
				</button>
			</div>
		</div>

		<!-- Interactive split preview -->
		<div
			class="relative flex min-h-[220px] flex-1 items-center justify-center overflow-auto rounded-xl bg-gray-950/90 p-2"
			on:pointermove={onStagePointerMove}
			on:pointerup={onStagePointerUp}
			on:pointercancel={onStagePointerUp}
		>
			{#if loadError}
				<div class="p-6 text-center text-sm text-rose-400">
					图片加载失败，无法进行切分（仅支持同源或允许跨域的图片）。
				</div>
			{:else if imageUrl}
				<div
					bind:this={stageEl}
					class="relative inline-block max-h-[55dvh] max-w-full select-none"
				>
					<img
						bind:this={imgEl}
						src={imageUrl}
						alt="待切分图片"
						crossorigin="anonymous"
						class="block max-h-[55dvh] max-w-full rounded-lg object-contain"
						on:load={onImgLoad}
						on:error={() => (loadError = true)}
					/>

					{#if naturalWidth > 0 && naturalHeight > 0}
						<!-- Clickable cells -->
						{#each cellsMeta as cell (cell.index)}
							{@const isOn = selected.has(cell.index)}
							<button
								type="button"
								class="absolute flex items-start justify-start border border-white/25 transition {isOn
									? 'bg-transparent hover:bg-white/5'
									: 'bg-black/60 hover:bg-black/45'}"
								style="left:{cell.left}%;top:{cell.top}%;width:{cell.width}%;height:{cell.height}%"
								aria-pressed={isOn}
								aria-label="第 {cell.index + 1} 格"
								data-grid-cell={cell.index}
								on:click={() => toggleCell(cell.index)}
							>
								<span
									class="m-1.5 inline-flex size-6 items-center justify-center rounded-full text-2xs font-bold shadow {isOn
										? 'bg-emerald-500 text-white'
										: 'bg-black/70 text-gray-300'}"
								>
									{cell.index + 1}
								</span>
							</button>
						{/each}

						<!-- Draggable vertical cut handles -->
						{#each colStops as stop, idx (idx)}
							<div
								class="absolute bottom-0 top-0 z-10 w-5 -translate-x-1/2 cursor-col-resize touch-none"
								style="left:{stop * 100}%"
								title="拖动微调竖切线"
								on:pointerdown={(e) => startDrag('col', idx, e)}
							>
								<div class="mx-auto h-full w-0.5 border-l-2 border-dashed border-amber-300 shadow" />
							</div>
						{/each}

						<!-- Draggable horizontal cut handles -->
						{#each rowStops as stop, idx (idx)}
							<div
								class="absolute left-0 right-0 z-10 h-5 -translate-y-1/2 cursor-row-resize touch-none"
								style="top:{stop * 100}%"
								title="拖动微调横切线"
								on:pointerdown={(e) => startDrag('row', idx, e)}
							>
								<div class="my-auto h-0.5 w-full border-t-2 border-dashed border-amber-300 shadow" />
							</div>
						{/each}
					{/if}
				</div>
			{/if}
		</div>

		<!-- Footer actions -->
		<div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
			<span class="text-gray-500 dark:text-gray-400">
				{#if exportProgress}
					{exportProgress}
				{:else if naturalWidth > 0}
					原图 {naturalWidth}×{naturalHeight} · 已选 {selectedCount}/{totalCells} 格
				{:else}
					正在加载原图…
				{/if}
			</span>
			<div class="flex flex-wrap items-center gap-2">
				<button
					type="button"
					class="workspace-secondary-button text-xs"
					disabled={exporting || !selectedCount || loadError || !naturalWidth}
					data-grid-split-refs
					on:click={useAsReferences}
				>
					选中设为参考图
				</button>
				<button
					type="button"
					class="workspace-primary-button text-xs"
					disabled={exporting || !selectedCount || loadError || !naturalWidth}
					data-grid-split-save
					on:click={saveToGallery}
				>
					切分存入图库（{selectedCount}）
				</button>
			</div>
		</div>
	</div>
</Modal>
