<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { toast } from 'svelte-sonner';
	import Modal from '$lib/components/common/Modal.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';
	import { WEBUI_API_BASE_URL } from '$lib/constants';
	import { uploadFileReliably } from '$lib/utils/reliable-upload';
	import {
		ANNOTATION_COLORS,
		ANNOTATION_WIDTHS,
		clampNormPoint,
		emptyAnnotationHistory,
		pushAnnotation,
		redoAnnotation,
		renderAnnotations,
		scaleForCanvas,
		undoAnnotation,
		type AnnotationHistory,
		type AnnotationItem,
		type AnnotationTool,
		type NormPoint
	} from '$lib/utils/image-canvas-tools';

	export let show = false;
	export let imageUrl = '';
	export let imageTitle = '';
	export let replaceRefIndex: number | null = null;

	const dispatch = createEventDispatcher<{
		useReference: { url: string; replaceIndex: number | null };
		saveGallery: { url: string; width: number; height: number };
	}>();

	let tool: AnnotationTool = 'rect';
	let color = ANNOTATION_COLORS[0].value;
	let widthRatio = ANNOTATION_WIDTHS[1].ratio;
	let history: AnnotationHistory = emptyAnnotationHistory();
	let draft: AnnotationItem | null = null;
	let pendingTextPos: NormPoint | null = null;
	let pendingTextValue = '';

	let imgEl: HTMLImageElement | null = null;
	let overlayCanvas: HTMLCanvasElement | null = null;
	let naturalWidth = 0;
	let naturalHeight = 0;
	let loadError = false;
	let saving = false;
	let prevUrl = '';
	let strokeCounter = 0;

	$: if (show && imageUrl !== prevUrl) {
		prevUrl = imageUrl;
		history = emptyAnnotationHistory();
		draft = null;
		pendingTextPos = null;
		pendingTextValue = '';
		naturalWidth = 0;
		naturalHeight = 0;
		loadError = false;
	}
	$: if (!show) {
		prevUrl = '';
		history = emptyAnnotationHistory();
		draft = null;
		pendingTextPos = null;
		pendingTextValue = '';
		naturalWidth = 0;
		naturalHeight = 0;
		loadError = false;
	}

	const nextId = () => `ann_${Date.now()}_${++strokeCounter}`;

	const redrawOverlay = () => {
		if (!overlayCanvas || !naturalWidth || !naturalHeight) return;
		const scaled = scaleForCanvas(naturalWidth, naturalHeight, 1400);
		if (overlayCanvas.width !== scaled.width || overlayCanvas.height !== scaled.height) {
			overlayCanvas.width = scaled.width;
			overlayCanvas.height = scaled.height;
		}
		const ctx = overlayCanvas.getContext('2d');
		if (!ctx) return;
		ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
		const all = draft ? [...history.items, draft] : history.items;
		renderAnnotations(ctx, overlayCanvas.width, overlayCanvas.height, all);
	};

	$: if (overlayCanvas && naturalWidth > 0 && (history || draft || !draft)) {
		redrawOverlay();
	}

	const onImgLoad = () => {
		if (!imgEl) return;
		naturalWidth = imgEl.naturalWidth || 0;
		naturalHeight = imgEl.naturalHeight || 0;
		loadError = naturalWidth <= 0 || naturalHeight <= 0;
		redrawOverlay();
	};

	const pointFromEvent = (event: PointerEvent): NormPoint => {
		if (!overlayCanvas) return { x: 0, y: 0 };
		const rect = overlayCanvas.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
		return clampNormPoint((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
	};

	const onPointerDown = (event: PointerEvent) => {
		if (saving || !naturalWidth) return;
		event.preventDefault();
		const pt = pointFromEvent(event);
		if (tool === 'text') {
			pendingTextPos = pt;
			pendingTextValue = '';
			return;
		}
		overlayCanvas?.setPointerCapture?.(event.pointerId);
		if (tool === 'freehand') {
			draft = { id: nextId(), tool: 'freehand', color, widthRatio, points: [pt] };
		} else if (tool === 'rect') {
			draft = { id: nextId(), tool: 'rect', color, widthRatio, start: pt, end: pt };
		} else if (tool === 'arrow') {
			draft = { id: nextId(), tool: 'arrow', color, widthRatio, start: pt, end: pt };
		}
	};

	const onPointerMove = (event: PointerEvent) => {
		if (!draft) return;
		event.preventDefault();
		const pt = pointFromEvent(event);
		if (draft.tool === 'freehand') {
			draft = { ...draft, points: [...draft.points, pt] };
		} else if (draft.tool === 'rect' || draft.tool === 'arrow') {
			draft = { ...draft, end: pt };
		}
	};

	const finishStroke = () => {
		if (!draft) return;
		const finished = draft;
		draft = null;
		const keep =
			finished.tool === 'freehand'
				? finished.points.length >= 2
				: finished.tool === 'rect' || finished.tool === 'arrow'
					? Math.hypot(finished.end.x - finished.start.x, finished.end.y - finished.start.y) >= 0.008
					: false;
		if (keep) {
			history = pushAnnotation(history, finished);
		}
	};

	const commitText = () => {
		if (!pendingTextPos) return;
		const txt = pendingTextValue.trim();
		if (txt) {
			history = pushAnnotation(history, {
				id: nextId(),
				tool: 'text',
				color,
				widthRatio,
				pos: pendingTextPos,
				text: txt
			});
		}
		pendingTextPos = null;
		pendingTextValue = '';
	};

	const exportAndUpload = async () => {
		if (!imgEl || !naturalWidth || !naturalHeight) {
			toast.error('图片尚未加载完成');
			return null;
		}
		if (pendingTextPos && pendingTextValue.trim()) {
			commitText();
		}
		saving = true;
		try {
			const scaled = scaleForCanvas(naturalWidth, naturalHeight);
			const canvas = document.createElement('canvas');
			canvas.width = scaled.width;
			canvas.height = scaled.height;
			const ctx = canvas.getContext('2d');
			if (!ctx) throw new Error('浏览器不支持 Canvas 导出');
			ctx.drawImage(imgEl, 0, 0, scaled.width, scaled.height);
			renderAnnotations(ctx, scaled.width, scaled.height, history.items);
			const blob = await new Promise<Blob | null>((resolve) =>
				canvas.toBlob((b) => resolve(b), 'image/png')
			);
			if (!blob) throw new Error('导出标注图失败');
			const safeBase = (imageTitle || 'annotated')
				.replace(/[^\u4e00-\u9fa5A-Za-z0-9_-]+/g, '_')
				.slice(0, 24);
			const file = new File([blob], `${safeBase || 'annotated'}_mark.png`, { type: 'image/png' });
			const { file: uploaded } = await uploadFileReliably(localStorage.token, file, {
				process: false
			});
			if (!uploaded?.id) throw new Error('上传标注图失败');
			return {
				url: `${WEBUI_API_BASE_URL}/files/${uploaded.id}/content`,
				width: scaled.width,
				height: scaled.height
			};
		} catch (error) {
			console.warn('Annotate export failed', error);
			toast.error(error instanceof Error ? error.message : '保存标注失败');
			return null;
		} finally {
			saving = false;
		}
	};

	const applyAsReference = async () => {
		const res = await exportAndUpload();
		if (!res) return;
		dispatch('useReference', { url: res.url, replaceIndex: replaceRefIndex });
		show = false;
	};

	const saveToGallery = async () => {
		const res = await exportAndUpload();
		if (!res) return;
		dispatch('saveGallery', res);
		show = false;
	};
</script>

<Modal bind:show size="3xl">
	<div
		class="flex max-h-[90dvh] flex-col gap-3 px-4 pb-4 pt-3.5 text-gray-800 sm:px-5 dark:text-gray-100"
		data-image-annotate-modal
	>
		<div class="flex items-center justify-between gap-2">
			<div class="min-w-0">
				<div class="text-base font-semibold">涂鸦标注（红框批注改图）</div>
				<div class="text-xs text-gray-500 dark:text-gray-400">
					直接框出要改的位置并写批注，作为参考图喂给生图模型效果更准；原图不会被覆盖
				</div>
			</div>
			<button
				type="button"
				class="rounded-full p-1 text-gray-400 transition hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800 dark:hover:text-gray-200"
				aria-label="关闭"
				disabled={saving}
				on:click={() => (show = false)}
			>
				<XMark className="size-4" />
			</button>
		</div>

		<!-- Toolbar -->
		<div class="flex flex-wrap items-center gap-2 text-xs">
			<div class="flex flex-wrap items-center gap-1">
				{#each [
					{ key: 'rect', label: '框选' },
					{ key: 'arrow', label: '箭头' },
					{ key: 'freehand', label: '画笔' },
					{ key: 'text', label: '文字' }
				] as item (item.key)}
					<button
						type="button"
						class="sc-opt !min-h-7 !px-2.5 !py-1 {tool === item.key ? 'is-on' : ''}"
						disabled={saving}
						data-annotate-tool={item.key}
						on:click={() => (tool = item.key)}
					>
						{item.label}
					</button>
				{/each}
			</div>

			<div class="flex items-center gap-1.5" role="radiogroup" aria-label="颜色">
				{#each ANNOTATION_COLORS as c (c.value)}
					<button
						type="button"
						class="size-5 rounded-full ring-2 transition {color === c.value
							? 'scale-110 ring-gray-900 dark:ring-white'
							: 'ring-gray-300 dark:ring-gray-700'}"
						style="background-color:{c.value}"
						title={c.label}
						aria-label={c.label}
						aria-pressed={color === c.value}
						disabled={saving}
						on:click={() => (color = c.value)}
					/>
				{/each}
			</div>

			<div class="flex items-center gap-1">
				{#each ANNOTATION_WIDTHS as w (w.label)}
					<button
						type="button"
						class="sc-opt !min-h-7 !px-2 !py-0.5 {widthRatio === w.ratio ? 'is-on' : ''}"
						disabled={saving}
						on:click={() => (widthRatio = w.ratio)}
					>
						{w.label}
					</button>
				{/each}
			</div>

			<div class="ml-auto flex items-center gap-1">
				<button
					type="button"
					class="sc-opt !min-h-7 !px-2 !py-1"
					disabled={saving || !history.items.length}
					data-annotate-undo
					on:click={() => (history = undoAnnotation(history))}
				>
					撤销
				</button>
				<button
					type="button"
					class="sc-opt !min-h-7 !px-2 !py-1"
					disabled={saving || !history.redo.length}
					data-annotate-redo
					on:click={() => (history = redoAnnotation(history))}
				>
					重做
				</button>
				<button
					type="button"
					class="sc-opt !min-h-7 !px-2 !py-1"
					disabled={saving || !history.items.length}
					on:click={() => (history = emptyAnnotationHistory())}
				>
					清空
				</button>
			</div>
		</div>

		<!-- Drawing stage -->
		<div class="relative flex min-h-[220px] flex-1 items-center justify-center overflow-auto rounded-xl bg-gray-950/90 p-2">
			{#if loadError}
				<div class="p-6 text-center text-sm text-rose-400">
					图片加载失败，无法打开标注画板。
				</div>
			{:else if imageUrl}
				<div class="relative inline-block max-h-[54dvh] max-w-full select-none">
					<img
						bind:this={imgEl}
						src={imageUrl}
						alt="待标注图片"
						crossorigin="anonymous"
						class="block max-h-[54dvh] max-w-full rounded-lg object-contain"
						on:load={onImgLoad}
						on:error={() => (loadError = true)}
					/>
					<canvas
						bind:this={overlayCanvas}
						class="absolute inset-0 size-full touch-none {tool === 'text' ? 'cursor-text' : 'cursor-crosshair'}"
						on:pointerdown={onPointerDown}
						on:pointermove={onPointerMove}
						on:pointerup={finishStroke}
						on:pointercancel={finishStroke}
					/>
					{#if pendingTextPos}
						<span
							class="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-rose-500 shadow"
							style="left:{pendingTextPos.x * 100}%;top:{pendingTextPos.y * 100}%"
						/>
					{/if}
				</div>
			{/if}
		</div>

		<!-- Inline text input bar when text tool is tapped -->
		{#if pendingTextPos}
			<div class="flex flex-wrap items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-50/70 px-3 py-2 text-xs dark:bg-amber-950/30">
				<span class="shrink-0 font-medium text-amber-800 dark:text-amber-200">文字批注：</span>
				<input
					type="text"
					bind:value={pendingTextValue}
					placeholder="输入要写在红点处的批注（如：换成拿咖啡杯）"
					class="min-w-[160px] flex-1 rounded-lg border border-gray-300 bg-white px-2.5 py-1 text-sm text-gray-900 outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
					on:keydown={(e) => {
						if (e.key === 'Enter') {
							e.preventDefault();
							commitText();
						} else if (e.key === 'Escape') {
							pendingTextPos = null;
							pendingTextValue = '';
						}
					}}
				/>
				<button type="button" class="workspace-primary-button text-xs" on:click={commitText}>
					放上画布
				</button>
				<button
					type="button"
					class="workspace-secondary-button text-xs"
					on:click={() => {
						pendingTextPos = null;
						pendingTextValue = '';
					}}
				>
					取消
				</button>
			</div>
		{/if}

		<!-- Footer -->
		<div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
			<span class="text-gray-500 dark:text-gray-400">
				{saving
					? '正在合成并上传标注图…'
					: history.items.length
						? `已标注 ${history.items.length} 处`
						: '在图片上拖动绘制，选「文字」后点击图片落字'}
			</span>
			<div class="flex flex-wrap items-center gap-2">
				<button
					type="button"
					class="workspace-secondary-button text-xs"
					disabled={saving || loadError || !naturalWidth}
					data-annotate-save-gallery
					on:click={saveToGallery}
				>
					存进图库
				</button>
				<button
					type="button"
					class="workspace-primary-button text-xs"
					disabled={saving || loadError || !naturalWidth}
					data-annotate-use-ref
					on:click={applyAsReference}
				>
					{replaceRefIndex !== null ? '替换此参考图' : '作为参考图去改图'}
				</button>
			</div>
		</div>
	</div>
</Modal>
