/** 找茬审片: one watches the finished video and presses where something is wrong, without pausing;
 * then what was pressed is compared with what 自动审片 found. Pure reckoning, no page. */
import type { VideoFinding, VideoTask } from '$lib/apis/video-studio';
import { findingLine, findingsRequest, revisionLines, type VideoReviewNote } from './video-review-notes';

/** What is usually wrong, one press each. `ask`: what to put into the next brief about it. */
export const REASONS = [
	{ key: 'still', label: '画面卡住', often: '你常标画面卡住', ask: '画面不要长时间停着不动。' },
	{ key: 'sub', label: '字幕错', often: '你常改字幕', ask: '字幕逐句核对，错字和断句都要检查。' },
	{ key: 'sound', label: '声音不对', often: '你常改声音', ask: '配音和音效逐段听一遍，别忽大忽小。' },
	{ key: 'cut', label: '衔接突兀', often: '你常改衔接', ask: '镜头衔接要自然，别突然跳。' },
	{ key: 'match', label: '画面和旁白对不上', often: '你常改画面和旁白', ask: '画面要和旁白说的对上。' },
	{ key: 'fast', label: '太快', often: '你常嫌节奏太快', ask: '节奏放慢一点，给人看清的时间。' },
	{ key: 'slow', label: '太慢', often: '你常嫌节奏太慢', ask: '节奏紧凑一点，不要拖。' }
] as const;
export type ReasonKey = (typeof REASONS)[number]['key'];

const parts = (text: string) => text.split('；').filter((part) => part.trim());
export const reasonsIn = (text: string) => REASONS.filter((reason) => parts(text).includes(reason.label));
/** The reason put into the mark's words, or taken out; what was typed stays. */
export function toggleReason(text: string, label: string): string {
	const now = parts(text);
	return (now.includes(label) ? now.filter((part) => part !== label) : [label, ...now]).join('；');
}

/** A press comes a little after what it is about. */
export const EARLY = 1.5;
export const LATE = 3;
/** Two presses this close are one. */
export const APART = 1;

export const pressedTwice = (marks: readonly { at: number }[], at: number) => marks.some((mark) => Math.abs(mark.at - at) < APART);

const hits = (finding: VideoFinding, at: number) => at >= finding.at - EARLY && at <= Math.max(finding.end, finding.at) + LATE;

export type Hunt = {
	both: { finding: VideoFinding; marks: VideoReviewNote[] }[];
	/** only 自动审片 */
	theirs: VideoFinding[];
	/** only the one who watched */
	mine: VideoReviewNote[];
	/** of a version this file may not be */
	elsewhere: VideoFinding[];
};

/** 横版 / 竖版, as a file's own shape or name says it; '' when neither does. */
export function shapeOf(video: { name?: string; title?: string }, width = 0, height = 0): '横版' | '竖版' | '' {
	const name = `${video.title ?? ''} ${video.name ?? ''}`;
	const said = ['横版', '竖版'].filter((word) => name.includes(word));
	if (said.length === 1) return said[0] as '横版' | '竖版';
	if (!width || !height || width === height) return '';
	return width > height ? '横版' : '竖版';
}

/** The findings this file is to be held against, and those of the other version. With one version
 * only, or a shape nobody can tell, they are all its own. */
export function findingsOf(findings: readonly VideoFinding[], shape: string): { own: VideoFinding[]; elsewhere: VideoFinding[] } {
	const versions = new Set(findings.map((finding) => finding.version));
	if (versions.size < 2 || !shape) return { own: [...findings], elsewhere: [] };
	const own = findings.filter((finding) => !finding.version || finding.version.includes(shape));
	if (!own.length) return { own: [...findings], elsewhere: [] };
	return { own, elsewhere: findings.filter((finding) => !own.includes(finding)) };
}

/** Whether the findings are of two versions and nothing says which one this file is. */
export const versionUnclear = (findings: readonly VideoFinding[], shape: string) =>
	new Set(findings.map((finding) => finding.version)).size > 1 && !findings.some((finding) => shape && finding.version.includes(shape));

export function huntOf(findings: readonly VideoFinding[], marks: readonly VideoReviewNote[], shape = ''): Hunt {
	const { own, elsewhere } = findingsOf(findings, shape);
	const both: Hunt['both'] = [];
	const theirs: VideoFinding[] = [];
	for (const finding of own) {
		const found = marks.filter((mark) => hits(finding, mark.at));
		if (found.length) both.push({ finding, marks: found });
		else theirs.push(finding);
	}
	return { both, theirs, mine: marks.filter((mark) => !own.some((finding) => hits(finding, mark.at))), elsewhere };
}

/** Coins for a whole one: the same for everyone who watched it, more for what both found. */
export const huntCoins = (hunt: Hunt) => Math.min(120, 60 + 15 * hunt.both.length);

/** What goes back to the maker: the findings as they always went, and what one saw oneself. */
export function huntRequest(findings: { finding: VideoFinding; marks: VideoReviewNote[] }[], mine: VideoReviewNote[], video: { name: string; fileId: string }): string {
	const said = (marks: VideoReviewNote[]) => [...new Set(marks.map((mark) => mark.text.trim()).filter(Boolean))].join('；');
	const rows = findings.map(({ finding, marks }) => (said(marks) ? { ...finding, text: `${finding.text}（我也看到了：${said(marks)}）` } : finding));
	const own = revisionLines(mine, video);
	if (!rows.length) return own.join('\n');
	return own.length ? `${findingsRequest(rows)}\n我自己看出来的，也一起改：\n${own.join('\n')}` : findingsRequest(rows);
}

/** One round of a task: its findings are played or passed over once. */
export const huntId = (task: Pick<VideoTask, 'chatId' | 'messageId'>) => `${task.chatId}|${task.messageId}`;
/** The round's findings when there are any and the work on it is done. */
export const huntable = (task: VideoTask | null | undefined) =>
	!!task && task.state === 'done' && !!task.review?.findings.length && task.review.fileIds.length > 0;

export const findingKey = findingLine;
