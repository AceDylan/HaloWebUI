/**
 * 机舱工具连招仪 (ToolChain — Batch 8):
 * Summarizes multi-step tool call chains inside `ToolCallGroup.svelte` (when expanded):
 * classifies actions (terminal / file / web search / image / other), surfaces failure triage
 * with a 1-click troubleshooting prompt copy, and awards daily-capped logbook coins.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { CHAIN_COINS, marked, takePerk } from './perk';
import { add, num } from './save';

export type ToolActionKind = 'terminal' | 'file' | 'search' | 'image' | 'other';

export interface ToolCallLike {
	name: string;
	state: 'running' | 'success' | 'done' | 'error' | 'interrupted';
	preview?: string;
}

export interface ToolChainSummary {
	total: number;
	done: number;
	running: number;
	failed: number;
	interrupted: number;
	counts: Record<ToolActionKind, number>;
	topKind: ToolActionKind;
	topLabel: string;
	healthBadge: string;
	issues: ToolCallLike[];
}

export const TOOL_KIND_LABELS: Record<ToolActionKind, string> = {
	terminal: '终端执行',
	file: '文件读写',
	search: '联网检索',
	image: '生图创作',
	other: '通用工具'
};

export function classifyToolName(rawName: string): ToolActionKind {
	const name = (rawName || '').toLowerCase();
	if (/(terminal|bash|shell|exec|command|cmd|python|run_)/.test(name)) return 'terminal';
	if (/(read|write|edit|patch|file|glob|grep|find|list_dir|view_|replace)/.test(name)) return 'file';
	if (/(search|fetch|web|browse|url|scrape|crawl)/.test(name)) return 'search';
	if (/(image|draw|paint|video|render|media)/.test(name)) return 'image';
	return 'other';
}

export function analyzeToolChain(calls: readonly ToolCallLike[]): ToolChainSummary {
	const list = Array.isArray(calls) ? calls : [];
	const counts: Record<ToolActionKind, number> = {
		terminal: 0,
		file: 0,
		search: 0,
		image: 0,
		other: 0
	};
	let done = 0;
	let running = 0;
	let failed = 0;
	let interrupted = 0;
	const issues: ToolCallLike[] = [];

	for (const c of list) {
		counts[classifyToolName(c.name)] += 1;
		if (c.state === 'running') running += 1;
		else if (c.state === 'error') {
			failed += 1;
			issues.push(c);
		} else if (c.state === 'interrupted') {
			interrupted += 1;
			issues.push(c);
		} else {
			done += 1;
		}
	}

	let topKind: ToolActionKind = 'other';
	let topCount = -1;
	for (const k of ['terminal', 'file', 'search', 'image', 'other'] as ToolActionKind[]) {
		if (counts[k] > topCount && counts[k] > 0) {
			topCount = counts[k];
			topKind = k;
		}
	}

	const healthBadge =
		running > 0
			? `连招执行中（${done}/${list.length}）`
			: failed > 0
				? `${failed} 步报错需核查`
				: interrupted > 0
					? `${interrupted} 步中断`
					: '全步顺畅通关';

	return {
		total: list.length,
		done,
		running,
		failed,
		interrupted,
		counts,
		topKind,
		topLabel: TOOL_KIND_LABELS[topKind],
		healthBadge,
		issues
	};
}

export function buildToolRetryPrompt(issues: readonly ToolCallLike[]): string {
	if (!issues.length) return '';
	const lines = ['刚才的工具调用里有几步没有正常完成，请针对下面几项复查原因并补做：'];
	for (const item of issues.slice(0, 5)) {
		const status = item.state === 'error' ? '报错' : '中断';
		const detail = item.preview ? `（${item.preview}）` : '';
		lines.push(`- [${status}] ${item.name || '未知工具'}${detail}`);
	}
	return lines.join('\n');
}

export const toolChainRewarded = (s: OrbitSave, runKey: string) => marked(s, 'chain', runKey);

export function claimToolChainReward(
	s: OrbitSave,
	runKey: string,
	totalSteps: number,
	issueCount: number
): number {
	if (!runKey || totalSteps <= 0) return 0;
	const fresh = !marked(s, 'chain', runKey);
	const paid = takePerk(s, 'chain', runKey, CHAIN_COINS);
	if (fresh) {
		add(s, 'chain.steps', Math.max(1, Math.round(totalSteps)));
		if (issueCount > 0) add(s, 'chain.issues', Math.round(issueCount));
	}
	return paid;
}

export function chainStatsOf(s: OrbitSave) {
	return {
		runs: num(s, 'perk.chain'),
		steps: num(s, 'chain.steps'),
		issues: num(s, 'chain.issues')
	};
}
