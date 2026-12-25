import { describe, expect, it } from 'vitest';
import {
	applyHeadTail,
	cutOutRange,
	formatTimecode,
	initialSegments,
	parseTimecode,
	totalSegmentsDuration
} from './video-trim';

describe('video-trim', () => {
	it('initializes and trims head/tail bounds', () => {
		const init = initialSegments(30);
		expect(init).toHaveLength(1);
		expect(totalSegmentsDuration(init)).toBe(30);

		const trimmed = applyHeadTail(init, 2.5, 25.0, 30);
		expect(trimmed).toHaveLength(1);
		expect(trimmed[0].start).toBe(2.5);
		expect(trimmed[0].end).toBe(25);
		expect(totalSegmentsDuration(trimmed)).toBe(22.5);
	});

	it('cuts out a middle range by splitting the segment into two', () => {
		const init = initialSegments(20);
		const after = cutOutRange(init, 6, 11);
		expect(after).toHaveLength(2);
		expect(after.map((s) => [s.start, s.end])).toEqual([
			[0, 6],
			[11, 20]
		]);
		expect(totalSegmentsDuration(after)).toBe(15);
	});

	it('drops slivers shorter than MIN_TRIM_SEGMENT when cutting near edges', () => {
		const init = initialSegments(10);
		const after = cutOutRange(init, 0.1, 3);
		expect(after).toHaveLength(1);
		expect([after[0].start, after[0].end]).toEqual([3, 10]);
	});

	it('formats and parses mm:ss.t and plain seconds', () => {
		expect(formatTimecode(0)).toBe('00:00.0');
		expect(formatTimecode(65.44)).toBe('01:05.4');
		expect(parseTimecode('01:05.4')).toBe(65.4);
		expect(parseTimecode('12.5')).toBe(12.5);
		expect(parseTimecode('bad')).toBeNull();
	});
});
