// 拼长图: where two scrolled screenshots show the same thing. The status bar (its clock moves), a fixed
// header and a bottom bar are in both, at the same place; the scrolled content is in both, moved up.

/** One image as rows of a few averaged columns, 0–255. */
export type Rows = { height: number; width: number; data: Uint8Array };
export type Overlap = {
	/** keep the upper image down to here … */
	upper: number;
	/** … and the lower one from here */
	lower: number;
};

/** Averages RGBA pixels into `width` grey columns, row by row. */
export const toRows = (
	pixels: Uint8ClampedArray,
	imageWidth: number,
	height: number,
	width = 32
): Rows => {
	const data = new Uint8Array(width * height);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const from = Math.floor((x * imageWidth) / width);
			const to = Math.max(from + 1, Math.floor(((x + 1) * imageWidth) / width));
			let sum = 0;
			for (let i = from; i < to; i++) {
				const p = (y * imageWidth + i) * 4;
				sum += pixels[p] * 0.299 + pixels[p + 1] * 0.587 + pixels[p + 2] * 0.114;
			}
			data[y * width + x] = sum / (to - from);
		}
	}
	return { height, width, data };
};

/** How far apart the same spot may be, 0–255 (JPEG noise). One column over it makes the rows differ: in
 *  a list of look-alike cards only the number in the corner tells them apart. */
const SAME = 8;
/** Rows that must agree where the picture changes going down (blank space and the sides of a card look
 *  like themselves wherever they are moved): at least this many, and 4% of the screen, or the same
 *  button in two unrelated screenshots would do. */
const MIN_ACTIVE = 24;
/** How far down a change is looked for: soft edges take a few rows. */
const STEP = 3;
/** Rows in a row that may differ (a cursor, a hairline). */
const GAP = 2;

/** The longest stretch of the upper image that shows up higher in the lower one; null when none. */
export const findOverlap = (upper: Rows, lower: Rows): Overlap | null => {
	if (upper.width !== lower.width) return null;
	const w = upper.width;
	const active = new Uint8Array(lower.height);
	for (let y = STEP; y < lower.height; y++) {
		for (let x = 0; x < w && !active[y]; x++) {
			const change = lower.data[y * w + x] - lower.data[(y - STEP) * w + x];
			if (Math.abs(change) > SAME) active[y] = 1;
		}
	}
	const enough = Math.max(MIN_ACTIVE, Math.round(lower.height * 0.04));
	const best = { score: 0, upper: 0, lower: 0 };
	for (let shift = 1; shift < upper.height - enough; shift++) {
		const last = Math.min(lower.height, upper.height - shift);
		if (last <= best.score) break;
		let score = 0;
		let misses = 0;
		let end = 0;
		const close = () => {
			if (score >= enough && score > best.score) {
				Object.assign(best, { score, upper: end + shift, lower: end });
			}
			score = misses = 0;
		};
		for (let y = 0; y < last; y++) {
			const a = (y + shift) * w;
			const b = y * w;
			let x = 0;
			while (x < w && Math.abs(upper.data[a + x] - lower.data[b + x]) <= SAME) x++;
			if (x === w) {
				score += active[y];
				misses = 0;
				end = y + 1;
			} else if (++misses > GAP) close();
		}
		close();
	}
	return best.score ? { upper: best.upper, lower: best.lower } : null;
};
