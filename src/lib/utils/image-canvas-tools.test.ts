import { describe, expect, it } from 'vitest';
import {
	clampNormPoint,
	clampStop,
	computeGridCells,
	emptyAnnotationHistory,
	evenStops,
	pushAnnotation,
	redoAnnotation,
	scaleForCanvas,
	undoAnnotation,
	type AnnotationItem
} from './image-canvas-tools';

describe('image-canvas-tools', () => {
	it('computes even stops and gap-free integer grid cells', () => {
		expect(evenStops(1)).toEqual([]);
		expect(evenStops(2)).toEqual([0.5]);
		expect(evenStops(3)).toEqual([0.333333, 0.666667]);

		const cells = computeGridCells(1001, 601, [0.5], [0.5]);
		expect(cells).toHaveLength(4);
		expect(cells[0]).toEqual({ index: 0, row: 0, col: 0, x: 0, y: 0, w: 501, h: 301 });
		expect(cells[1]).toEqual({ index: 1, row: 0, col: 1, x: 501, y: 0, w: 500, h: 301 });
		expect(cells[2]).toEqual({ index: 2, row: 1, col: 0, x: 0, y: 301, w: 501, h: 300 });
		expect(cells[3]).toEqual({ index: 3, row: 1, col: 1, x: 501, y: 301, w: 500, h: 300 });
		expect(cells[0].w + cells[1].w).toBe(1001);
		expect(cells[0].h + cells[2].h).toBe(601);
	});

	it('clamps interior stops without crossing neighbors or edges', () => {
		expect(clampStop([0.33, 0.66], 0, 0.01, 0.06)).toEqual([0.06, 0.66]);
		expect(clampStop([0.33, 0.66], 0, 0.9, 0.06)).toEqual([0.6, 0.66]);
		expect(clampStop([0.33, 0.66], 1, 0.99, 0.06)).toEqual([0.33, 0.94]);
		expect(clampStop([0.33, 0.66], 1, 0.1, 0.06)).toEqual([0.33, 0.39]);
	});

	it('scales oversized images while keeping normal images untouched', () => {
		expect(scaleForCanvas(1024, 1536, 2048)).toEqual({ width: 1024, height: 1536, scale: 1 });
		const big = scaleForCanvas(4096, 2048, 2048);
		expect(big.width).toBe(2048);
		expect(big.height).toBe(1024);
		expect(big.scale).toBeCloseTo(0.5);
	});

	it('handles annotation undo/redo stack and clears redo on new push', () => {
		const a: AnnotationItem = {
			id: '1',
			tool: 'rect',
			color: '#ef4444',
			widthRatio: 0.0075,
			start: { x: 0.1, y: 0.1 },
			end: { x: 0.5, y: 0.5 }
		};
		const b: AnnotationItem = {
			id: '2',
			tool: 'text',
			color: '#facc15',
			widthRatio: 0.0075,
			pos: { x: 0.2, y: 0.2 },
			text: '改红色'
		};
		let h = emptyAnnotationHistory();
		h = pushAnnotation(h, a);
		h = pushAnnotation(h, b);
		expect(h.items).toHaveLength(2);
		h = undoAnnotation(h);
		expect(h.items).toEqual([a]);
		expect(h.redo).toEqual([b]);
		h = redoAnnotation(h);
		expect(h.items).toEqual([a, b]);
		h = undoAnnotation(h);
		h = pushAnnotation(h, { ...a, id: '3' });
		expect(h.redo).toEqual([]);
		expect(h.items.map((x) => x.id)).toEqual(['1', '3']);
	});

	it('clamps normalized pointer coordinates inside [0, 1]', () => {
		expect(clampNormPoint(-0.2, 1.5)).toEqual({ x: 0, y: 1 });
		expect(clampNormPoint(Number.NaN, 0.4)).toEqual({ x: 0, y: 0.4 });
	});
});
