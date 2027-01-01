import type { RunnerModel } from '$lib/apis/hermes';
import { effortLabel } from './hermes-routing';
import { formatRunDuration, getToolCallState, getToolLabel } from './tool-call-preview';

/**
 * What a finished agent reply did, in one line: "20 步 · 终端 8 · 读文件 5 ·
 * 1 分 37 秒 · 1 个失败". Shown above the visual card, which replaces the
 * reply text and with it the tool transcript.
 */

export type RunToolToken = { attributes: Record<string, string> };

const TOOL_DETAILS_RE = /<details\s+type="tool_calls"([^>]*)>/gi;
const ATTRIBUTE_RE = /([\w-]+)="([^"]*)"/g;

export const extractToolCallTokens = (content: string): RunToolToken[] => {
	const tokens: RunToolToken[] = [];
	for (const match of String(content ?? '').matchAll(TOOL_DETAILS_RE)) {
		const attributes: Record<string, string> = { type: 'tool_calls' };
		for (const attribute of match[1].matchAll(ATTRIBUTE_RE)) {
			// Values stay html-escaped, as marked hands them to ToolCallGroup.
			attributes[attribute[1]] = attribute[2];
		}
		tokens.push({ attributes });
	}
	return tokens;
};

export { TOOL_LABELS_ZH, formatRunDuration } from './tool-call-preview';

export const summarizeRunActivity = (
	tokens: RunToolToken[],
	durationSeconds: number | null = null,
	maxTools = 3
): string => {
	if (tokens.length === 0) return '';
	const counts = new Map<string, number>();
	let failed = 0;
	let interrupted = 0;
	for (const token of tokens) {
		const label = getToolLabel(token.attributes?.name ?? '');
		counts.set(label, (counts.get(label) ?? 0) + 1);
		const state = getToolCallState(token.attributes, true);
		if (state === 'error') failed += 1;
		if (state === 'interrupted') interrupted += 1;
	}
	const parts = [`${tokens.length} 步`];
	for (const [label, count] of [...counts.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, maxTools)) {
		parts.push(`${label} ${count}`);
	}
	const duration = formatRunDuration(durationSeconds);
	if (duration) parts.push(duration);
	if (failed > 0) parts.push(`${failed} 个失败`);
	if (interrupted > 0) parts.push(`${interrupted} 个中断`);
	return parts.join(' · ');
};


type Usual = { low: number; high: number; long: number };

/** "平时 8 到 20 分钟"; '' while there are too few finished tasks to say. */
export const usualText = (usual: Usual | null | undefined): string => {
	if (!usual || !(usual.high > 0)) return '';
	if (usual.high < 60) return '平时不到 1 分钟';
	// past an hour and a half in hours, with one decimal; before that in whole minutes, from 1 up
	const hours = usual.high >= 90 * 60;
	const of = (seconds: number) => (hours ? Math.max(1, Math.round(seconds / 360)) / 10 : Math.max(1, Math.round(seconds / 60)));
	const [low, high] = [of(usual.low), of(usual.high)];
	const unit = hours ? '小时' : '分钟';
	return low === high ? `平时 ${high} ${unit}左右` : `平时 ${low} 到 ${high} ${unit}`;
};

/** Clearly longer than it usually takes: past nine in ten, and not by a hair. */
export const runsLong = (run: { started_at?: number | null; usual?: Usual | null }, nowSeconds: number): boolean =>
	!!run.usual && !!run.started_at && nowSeconds - Number(run.started_at) > Math.max(run.usual.long, run.usual.high * 1.25, 120);

/** "reclaude · 已运行 12 分钟（平时 8 到 20 分钟） · 第 198 步": a background runner in one line. */
export const describeBackgroundRun = (
	run: { agent?: string; started_at?: number | null; step?: number | null; usual?: Usual | null },
	nowSeconds: number
): string => {
	const parts = [run.agent || 'runner'];
	if (run.started_at) {
		const minutes = Math.max(0, Math.floor((nowSeconds - Number(run.started_at)) / 60));
		const usual = usualText(run.usual);
		const note = usual ? `（${runsLong(run, nowSeconds) ? '比平时久，' : ''}${usual}）` : '';
		parts.push(
			(minutes >= 60
				? `已运行 ${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`
				: minutes > 0
					? `已运行 ${minutes} 分钟`
					: '刚开始') + note
		);
	}
	if (run.step) parts.push(`第 ${run.step} 步`);
	return parts.join(' · ');
};


// The reporter posts every few minutes (at least every 3); twice that without a word means the
// runner may be stuck rather than working.
const STALE_AFTER_SECONDS = 7 * 60;
/** Minutes without news, once they are too many; 0 before. */
export const quietMinutes = (run: { updated_at: number }, nowSeconds: number): number => {
	const quiet = nowSeconds - Number(run.updated_at || 0);
	return run.updated_at && quiet > STALE_AFTER_SECONDS ? Math.floor(quiet / 60) : 0;
};

/** A runner uses its own settings, independent of the Hermes composer. */
export const runnerModelLabel = (run: RunnerModel): string => {
	const model = run.model?.trim();
	const effort = run.reasoning_effort?.trim().toLowerCase();
	const level = effort === 'minimal' ? '极低' : effort === 'auto' ? '自动' : effortLabel(effort, '未上报');
	const source = run.model_source === 'config' ? '（配置）' : '';
	return `${model || '模型未上报'} · 思考强度 ${level}${source}`;
};
