// Pure time-range math for the video library's lightweight head/tail trim
// and middle-segment cut modal (#113).

export type TrimSegment = {
	id: string;
	start: number;
	end: number;
	mute: boolean;
};

export const MIN_TRIM_SEGMENT = 0.2;

let segSeq = 0;
const newSegId = () => `seg_${++segSeq}`;

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export const initialSegments = (duration: number): TrimSegment[] => {
	const d = Number.isFinite(duration) && duration > 0 ? round3(duration) : 0;
	if (d < MIN_TRIM_SEGMENT) return [];
	return [{ id: newSegId(), start: 0, end: d, mute: false }];
};

/** Applies head/tail bounds to a single-segment trim (or clamps outer bounds of multi-segments). */
export const applyHeadTail = (
	segments: TrimSegment[],
	head: number,
	tail: number,
	duration: number
): TrimSegment[] => {
	const lo = Math.max(0, Math.min(duration, round3(head)));
	const hi = Math.max(lo, Math.min(duration, round3(tail)));
	if (hi - lo < MIN_TRIM_SEGMENT) return segments;
	if (segments.length <= 1) {
		return [{ id: segments[0]?.id || newSegId(), start: lo, end: hi, mute: segments[0]?.mute ?? false }];
	}
	const out: TrimSegment[] = [];
	for (const seg of segments) {
		const s = Math.max(seg.start, lo);
		const e = Math.min(seg.end, hi);
		if (e - s >= MIN_TRIM_SEGMENT) {
			out.push({ ...seg, start: round3(s), end: round3(e) });
		}
	}
	return out.length ? out : segments;
};

/** Removes [cutStart, cutEnd] from the kept segments, splitting any segment it crosses. */
export const cutOutRange = (
	segments: TrimSegment[],
	cutStart: number,
	cutEnd: number
): TrimSegment[] => {
	const a = round3(Math.min(cutStart, cutEnd));
	const b = round3(Math.max(cutStart, cutEnd));
	if (b - a < 0.05) return segments;
	const next: TrimSegment[] = [];
	for (const seg of segments) {
		if (b <= seg.start || a >= seg.end) {
			next.push(seg);
			continue;
		}
		if (a - seg.start >= MIN_TRIM_SEGMENT) {
			next.push({ id: newSegId(), start: seg.start, end: a, mute: seg.mute });
		}
		if (seg.end - b >= MIN_TRIM_SEGMENT) {
			next.push({ id: newSegId(), start: b, end: seg.end, mute: seg.mute });
		}
	}
	return next;
};

export const totalSegmentsDuration = (segments: TrimSegment[]): number =>
	round3(segments.reduce((sum, seg) => sum + Math.max(0, seg.end - seg.start), 0));

export const formatTimecode = (seconds: number): string => {
	if (!Number.isFinite(seconds) || seconds < 0) return '00:00.0';
	const totalTenths = Math.round(seconds * 10);
	const tenths = totalTenths % 10;
	const whole = Math.floor(totalTenths / 10);
	const mins = Math.floor(whole / 60);
	const secs = whole % 60;
	return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
};

export const parseTimecode = (raw: string): number | null => {
	const text = String(raw || '').trim();
	if (!text) return null;
	if (/^\d+(?:\.\d+)?$/.test(text)) {
		const v = Number(text);
		return Number.isFinite(v) && v >= 0 ? round3(v) : null;
	}
	const m = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(text);
	if (!m) return null;
	const mins = Number(m[1]);
	const secs = Number(m[2]);
	if (!Number.isFinite(mins) || !Number.isFinite(secs) || secs >= 60) return null;
	return round3(mins * 60 + secs);
};
