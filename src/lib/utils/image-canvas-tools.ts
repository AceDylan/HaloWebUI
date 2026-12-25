// Pure geometry and state helpers for the image studio's client-side grid split
// and doodle/annotation tools (zero server or model cost).

export type GridPreset = {
	label: string;
	rows: number;
	cols: number;
};

export const GRID_PRESETS: GridPreset[] = [
	{ label: '2×2', rows: 2, cols: 2 },
	{ label: '3×3', rows: 3, cols: 3 },
	{ label: '1×2', rows: 1, cols: 2 },
	{ label: '2×1', rows: 2, cols: 1 },
	{ label: '2×3', rows: 2, cols: 3 },
	{ label: '3×2', rows: 3, cols: 2 }
];

export const GRID_MIN_DIV = 1;
export const GRID_MAX_DIV = 5;
export const MAX_EXPORT_SIDE = 2048;

export type GridCellRect = {
	index: number;
	row: number;
	col: number;
	x: number;
	y: number;
	w: number;
	h: number;
};

/** Interior cut positions in (0, 1) dividing a side into `count` equal segments. */
export const evenStops = (count: number): number[] => {
	const n = Math.max(GRID_MIN_DIV, Math.min(GRID_MAX_DIV, Math.round(count)));
	const stops: number[] = [];
	for (let i = 1; i < n; i++) {
		stops.push(Number((i / n).toFixed(6)));
	}
	return stops;
};

/** Clamps one interior cut handle so adjacent lines stay separated by `minGap`. */
export const clampStop = (
	stops: number[],
	index: number,
	value: number,
	minGap = 0.06
): number[] => {
	if (index < 0 || index >= stops.length) return [...stops];
	const lo = (index === 0 ? 0 : stops[index - 1]) + minGap;
	const hi = (index === stops.length - 1 ? 1 : stops[index + 1]) - minGap;
	const clamped = Math.max(lo, Math.min(hi, value));
	const next = [...stops];
	next[index] = Number(clamped.toFixed(6));
	return next;
};

/** Converts normalized interior stops into gap-free integer pixel rectangles. */
export const computeGridCells = (
	width: number,
	height: number,
	colStops: number[],
	rowStops: number[]
): GridCellRect[] => {
	const W = Math.max(1, Math.round(width));
	const H = Math.max(1, Math.round(height));
	const xs = [
		0,
		...colStops
			.filter((v) => Number.isFinite(v) && v > 0 && v < 1)
			.sort((a, b) => a - b)
			.map((v) => Math.max(1, Math.min(W - 1, Math.round(v * W)))),
		W
	];
	const ys = [
		0,
		...rowStops
			.filter((v) => Number.isFinite(v) && v > 0 && v < 1)
			.sort((a, b) => a - b)
			.map((v) => Math.max(1, Math.min(H - 1, Math.round(v * H)))),
		H
	];
	const cells: GridCellRect[] = [];
	let index = 0;
	for (let row = 0; row < ys.length - 1; row++) {
		for (let col = 0; col < xs.length - 1; col++) {
			const x = xs[col];
			const y = ys[row];
			const w = Math.max(1, xs[col + 1] - x);
			const h = Math.max(1, ys[row + 1] - y);
			cells.push({ index, row, col, x, y, w, h });
			index++;
		}
	}
	return cells;
};

/** Caps export canvas dimensions to prevent mobile/tab OOM on >4K originals. */
export const scaleForCanvas = (
	width: number,
	height: number,
	maxSide = MAX_EXPORT_SIDE
): { width: number; height: number; scale: number } => {
	const W = Math.max(1, Math.round(width));
	const H = Math.max(1, Math.round(height));
	const longest = Math.max(W, H);
	if (longest <= maxSide) {
		return { width: W, height: H, scale: 1 };
	}
	const scale = maxSide / longest;
	return {
		width: Math.max(1, Math.round(W * scale)),
		height: Math.max(1, Math.round(H * scale)),
		scale
	};
};

// ---- Doodle / Annotation model (normalized [0..1] coordinates) ----

export type AnnotationTool = 'freehand' | 'rect' | 'arrow' | 'text';

export type AnnotationColor = {
	label: string;
	value: string;
};

export const ANNOTATION_COLORS: AnnotationColor[] = [
	{ label: '红', value: '#ef4444' },
	{ label: '黄', value: '#facc15' },
	{ label: '蓝', value: '#3b82f6' },
	{ label: '绿', value: '#22c55e' },
	{ label: '白', value: '#ffffff' },
	{ label: '黑', value: '#111827' }
];

export type AnnotationWidthOption = {
	label: string;
	/** Relative to image short side (e.g. 0.006 = 6px on a 1000px image). */
	ratio: number;
};

export const ANNOTATION_WIDTHS: AnnotationWidthOption[] = [
	{ label: '细', ratio: 0.004 },
	{ label: '中', ratio: 0.0075 },
	{ label: '粗', ratio: 0.013 }
];

export type NormPoint = { x: number; y: number };

export type AnnotationItem =
	| {
			id: string;
			tool: 'freehand';
			color: string;
			widthRatio: number;
			points: NormPoint[];
	  }
	| {
			id: string;
			tool: 'rect';
			color: string;
			widthRatio: number;
			start: NormPoint;
			end: NormPoint;
	  }
	| {
			id: string;
			tool: 'arrow';
			color: string;
			widthRatio: number;
			start: NormPoint;
			end: NormPoint;
	  }
	| {
			id: string;
			tool: 'text';
			color: string;
			widthRatio: number;
			pos: NormPoint;
			text: string;
	  };

export type AnnotationHistory = {
	items: AnnotationItem[];
	redo: AnnotationItem[];
};

export const emptyAnnotationHistory = (): AnnotationHistory => ({ items: [], redo: [] });

export const pushAnnotation = (
	history: AnnotationHistory,
	item: AnnotationItem
): AnnotationHistory => ({
	items: [...history.items, item],
	redo: []
});

export const undoAnnotation = (history: AnnotationHistory): AnnotationHistory => {
	if (!history.items.length) return history;
	const last = history.items[history.items.length - 1];
	return {
		items: history.items.slice(0, -1),
		redo: [...history.redo, last]
	};
};

export const redoAnnotation = (history: AnnotationHistory): AnnotationHistory => {
	if (!history.redo.length) return history;
	const restored = history.redo[history.redo.length - 1];
	return {
		items: [...history.items, restored],
		redo: history.redo.slice(0, -1)
	};
};

export const clampNormPoint = (x: number, y: number): NormPoint => ({
	x: Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0)),
	y: Math.max(0, Math.min(1, Number.isFinite(y) ? y : 0))
});

/** Renders normalized annotations onto a 2D canvas of arbitrary size. */
export const renderAnnotations = (
	ctx: CanvasRenderingContext2D,
	width: number,
	height: number,
	items: AnnotationItem[]
): void => {
	const base = Math.max(300, Math.min(width, height));
	ctx.save();
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';
	for (const item of items) {
		const lw = Math.max(2, Math.round(item.widthRatio * base));
		ctx.strokeStyle = item.color;
		ctx.fillStyle = item.color;
		ctx.lineWidth = lw;
		if (item.tool === 'freehand') {
			if (item.points.length < 2) continue;
			ctx.beginPath();
			ctx.moveTo(item.points[0].x * width, item.points[0].y * height);
			for (let i = 1; i < item.points.length; i++) {
				ctx.lineTo(item.points[i].x * width, item.points[i].y * height);
			}
			ctx.stroke();
		} else if (item.tool === 'rect') {
			const x = Math.min(item.start.x, item.end.x) * width;
			const y = Math.min(item.start.y, item.end.y) * height;
			const w = Math.abs(item.end.x - item.start.x) * width;
			const h = Math.abs(item.end.y - item.start.y) * height;
			if (w >= 1 && h >= 1) {
				ctx.strokeRect(x, y, w, h);
			}
		} else if (item.tool === 'arrow') {
			const x1 = item.start.x * width;
			const y1 = item.start.y * height;
			const x2 = item.end.x * width;
			const y2 = item.end.y * height;
			const dx = x2 - x1;
			const dy = y2 - y1;
			const dist = Math.hypot(dx, dy);
			if (dist < 2) continue;
			ctx.beginPath();
			ctx.moveTo(x1, y1);
			ctx.lineTo(x2, y2);
			ctx.stroke();
			const head = Math.max(lw * 3.2, Math.min(dist * 0.35, lw * 5.5));
			const angle = Math.atan2(dy, dx);
			ctx.beginPath();
			ctx.moveTo(x2, y2);
			ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
			ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
			ctx.closePath();
			ctx.fill();
		} else if (item.tool === 'text' && item.text.trim()) {
			const fontSize = Math.max(16, Math.round(lw * 4.4));
			ctx.font = `700 ${fontSize}px system-ui, -apple-system, "Noto Sans CJK SC", sans-serif`;
			ctx.textBaseline = 'top';
			const x = item.pos.x * width;
			const y = item.pos.y * height;
			const halo = item.color.toLowerCase() === '#111827' ? '#ffffff' : '#000000';
			ctx.lineWidth = Math.max(3, Math.round(fontSize * 0.16));
			ctx.strokeStyle = halo;
			ctx.strokeText(item.text, x, y);
			ctx.fillStyle = item.color;
			ctx.fillText(item.text, x, y);
		}
	}
	ctx.restore();
};
