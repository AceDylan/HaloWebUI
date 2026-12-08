// 精答工作台: labels, the stages a run goes through, and live socket events applied to a run.
import type { AnswerPart, AnswerRun, AnswerStatus, AssistantAction } from '$lib/apis/answers';
import { pictureElapsed, pictureState, pictureStep } from '$lib/components/discuss/model';
import { settleSteps, workedSeconds, type RunStep, type RunStepState, type Span } from '$lib/components/starcore/run-model';

export const STATUS_LABEL: Record<AnswerStatus, string> = {
	routing: '挑选助手',
	inspecting: '本机取证',
	researching: '查资料',
	answering: '回答中',
	done: '已答完',
	stopped: '已停止',
	error: '出错',
	interrupted: '已中断'
};

export const isLive = (status: AnswerStatus | string | null | undefined) =>
	status === 'routing' || status === 'inspecting' || status === 'researching' || status === 'answering';

export const ACTION_LABEL: Record<AssistantAction, string> = {
	use: '选用',
	template: '选用模板',
	update: '升级',
	create: '新建',
	temporary: '临时',
	direct: '直接回答'
};

/** What happened to the assistant, as a sentence: 「新建了「合同审查」」. */
export const actionSentence = (action: AssistantAction | undefined, name: string) =>
	action === 'create'
		? `新建了「${name}」`
		: action === 'update'
			? `升级了「${name}」`
			: action === 'temporary'
				? `临时组了一个「${name}」`
				: action === 'template'
					? `选用了内置模板「${name}」`
				: action === 'direct'
					? `由 ${name} 直接回答`
					: `选用了「${name}」`;

export type StageState = 'waiting' | 'active' | 'done' | 'error' | 'stopped' | 'skipped';
export type Stage = { key: 'route' | 'assistant' | 'inspect' | 'research' | 'answer' | 'picture'; label: string; state: StageState; note: string };

const partState = (status: string | undefined, started: boolean): StageState =>
	status === 'done'
		? 'done'
		: status === 'error'
			? 'error'
			: status === 'stopped'
				? 'stopped'
				: status === 'streaming' || status === 'running' || (status === 'waiting' && started)
					? 'active'
					: 'waiting';

/** A finished answer whose picture (结论配图) is still being drawn: not quite done yet. */
export const isDrawing = (run: AnswerRun | null | undefined, nowSeconds?: number) =>
	run?.status === 'done' && pictureState(run.illustration, nowSeconds) === 'generating';

/** The steps of a run as the page shows them: 理解问题 → 助手 → (查资料) → 作答 → (配图). */
export const stagesOf = (run: AnswerRun, nowSeconds: number = Date.now() / 1000): Stage[] => {
	const ended = !isLive(run.status);
	const plan = run.plan ?? { status: 'running' };
	const assistant = run.assistant;
	const route: Stage = {
		key: 'route',
		label: '理解问题',
		state: plan.status === 'running' ? 'active' : plan.status === 'error' ? 'error' : plan.status === 'stopped' ? 'stopped' : 'done',
		note: plan.status === 'running' ? `${run.planner.name} 正在读你的助手库` : plan.status === 'error' ? '调度没成功' : ''
	};
	const pick: Stage = {
		key: 'assistant',
		label: assistant ? `${ACTION_LABEL[assistant.action] ?? '选用'}助手` : '挑选助手',
		state: assistant ? 'done' : ended ? 'skipped' : 'waiting',
		note: assistant ? assistant.name : ''
	};
	const stages: Stage[] = [route, pick];
	if (run.localInspect) {
		const ins = run.localInspect;
		const state: StageState =
			ins.status === 'done' || ins.status === 'empty'
				? 'done'
				: ins.status === 'skipped'
					? 'skipped'
					: ins.status === 'error'
						? 'error'
						: ins.status === 'stopped'
							? 'stopped'
							: ins.status === 'running'
								? 'active'
								: ended
									? 'skipped'
									: 'waiting';
		stages.push({
			key: 'inspect',
			label: '本机取证',
			state,
			note:
				ins.status === 'done'
					? `${ins.sources?.length || 0} 项`
					: ins.status === 'empty'
						? '无补充'
						: ins.status === 'error'
							? '未取成'
							: ''
		});
	}
	if (plan.webSearch || run.research) {
		const research = run.research;
		const state: StageState = research
			? research.status === 'done' || research.status === 'empty'
				? 'done'
				: research.status === 'skipped'
					? 'skipped'
					: research.status === 'error'
					? 'error'
					: research.status === 'stopped'
						? 'stopped'
						: 'active'
			: ended
				? 'skipped'
				: 'waiting';
		const researchNote =
			research?.status === 'running'
				? (research.found ?? 0) > 0
					? `已找到 ${research.found} 篇`
					: research.queries?.length
						? `${research.queries.length} 个搜索词`
						: ''
				: research?.status === 'done'
					? research.note
						? `${research.sources.length} 个来源 · 部分未查完`
						: `${research.sources.length} 个来源`
					: research?.status === 'empty'
						? '没查到'
						: research?.status === 'error'
							? '没查成'
							: research?.status === 'skipped'
								? '不需要'
								: '';
		stages.push({
			key: 'research',
			label: '联网查资料',
			state,
			note: researchNote
		});
	}
	const answer = run.answer;
	const answerState = partState(answer?.status, !!(answer?.startedAt || answer?.retry));
	stages.push({
		key: 'answer',
		label: '作答',
		state: answerState === 'waiting' && ended ? 'skipped' : answerState,
		note: answer?.retry ? `${answer.retry.reason}，稍后重试` : answer?.thinking && !answer.content ? '思考中' : ''
	});
	const picture = run.status === 'done' ? pictureState(run.illustration, nowSeconds) : null;
	if (picture) {
		const spent = pictureElapsed(run.illustration, nowSeconds);
		stages.push({
			key: 'picture',
			label: '配图',
			state: picture === 'generating' ? 'active' : picture === 'ready' ? 'done' : 'error',
			note:
				picture === 'generating'
					? `${pictureStep(run.illustration)}${spent ? ` · ${spent}s` : ''}`
					: picture === 'failed'
						? '没画成'
						: run.illustration?.seconds
							? `${Math.round(run.illustration.seconds)}s`
							: ''
		});
	}
	return stages;
};

const STEP_STATE: Record<StageState, RunStepState> = {
	waiting: 'pending',
	active: 'active',
	done: 'done',
	error: 'failed',
	stopped: 'stopped',
	skipped: 'skipped'
};
// the step each working status is at, for the moment between two steps when none says so yet
const STATUS_STEP: Partial<Record<AnswerStatus, Stage['key']>> = {
	routing: 'route',
	inspecting: 'inspect',
	researching: 'research',
	answering: 'answer'
};

/**
 * The steps of a run as both its page and its card in a chat show them (the starcore rail):
 * stagesOf in the shared vocabulary. A step marked skipped only because the run ended before it
 * reads as not reached; a run that ended without an answer is marked where it ended.
 */
export const runStepsOf = (run: AnswerRun, nowSeconds: number = Date.now() / 1000): RunStep[] => {
	const live = isLive(run.status);
	// skipped as in "not needed" (the step said so itself), not "the run ended first"
	const notNeeded = (key: Stage['key']) =>
		(key === 'inspect' && run.localInspect?.status === 'skipped') || (key === 'research' && run.research?.status === 'skipped');
	let steps: RunStep[] = stagesOf(run, nowSeconds).map((s) => ({
		key: s.key,
		label: s.label,
		state: s.state === 'skipped' && !notNeeded(s.key) ? 'pending' : STEP_STATE[s.state],
		...(s.note ? { note: s.note } : {})
	}));
	if (live && !steps.some((s) => s.state === 'active')) {
		const key = STATUS_STEP[run.status];
		steps = steps.map((s) => (s.key === key && s.state === 'pending' ? { ...s, state: 'active' } : s));
	}
	if (!live && run.status !== 'done') steps = settleSteps(steps, run.status === 'error' ? 'failed' : 'stopped');
	return steps;
};

/** The parts of a run that carry their own times, for how long it actually worked. */
export const answerSpans = (run: AnswerRun): Span[] => [
	{ from: run.plan?.startedAt, to: run.plan?.endedAt },
	{ from: run.localInspect?.startedAt, to: run.localInspect?.endedAt },
	{ from: run.research?.startedAt, to: run.research?.endedAt },
	{ from: run.answer?.startedAt, to: run.answer?.endedAt }
];

/**
 * Seconds the run worked (its page and its card show the same figure). Not endedAt − startedAt:
 * a run answered again later (重试) keeps its first start, so that would count the days between.
 */
export const answerWorked = (run: AnswerRun | null | undefined, nowSeconds: number = Date.now() / 1000): number | null =>
	run
		? workedSeconds(answerSpans(run), {
				live: isLive(run.status),
				nowMs: nowSeconds * 1000,
				fallback: { from: run.startedAt, to: run.endedAt }
			})
		: null;

/** What the run is doing right now, in one line (both entries show this). */
export const answerActivity = (run: AnswerRun | null | undefined): string => {
	if (!run) return '';
	const assistant = run.assistant;
	if (run.status === 'routing') return `${run.planner?.name ?? '调度器'} 在从助手库挑最合适的助手`;
	if (run.status === 'inspecting') return `${assistant?.name ?? '助手'} 在本机只读取证`;
	if (run.status === 'researching') return `${assistant?.name ?? '助手'} 在网上查资料`;
	if (run.status === 'answering')
		return run.answer?.retry
			? `${run.answer.retry.reason}，稍后重试`
			: run.answer?.thinking && !run.answer?.content
				? `${assistant?.name ?? '助手'} 在思考`
				: `${assistant?.name ?? '助手'} 在回答`;
	return assistant ? actionSentence(assistant.action, assistant.name) : '';
};

/** The button that answers a stopped / failed run again. */
export const retryLabel = (run: AnswerRun | null | undefined) =>
	run?.assistant && run.plan?.status === 'done' ? `让「${run.assistant.name}」重新回答` : '重新开始';

export type AnswerEvent = {
	kind: 'state' | 'delta' | 'answer' | 'end' | 'meta';
	chatId: string;
	runId?: string;
	v?: number;
	run?: AnswerRun;
	offset?: number;
	text?: string;
	answer?: Partial<AnswerPart>;
	status?: AnswerStatus;
	title?: string;
	folderId?: string | null;
};

/**
 * Apply one live event to a run. Returns the new run and whether the page fell behind (a delta
 * that does not line up with the text it has): then it should fetch the run again.
 */
export const applyEvent = (run: AnswerRun | null, event: AnswerEvent): { run: AnswerRun | null; stale: boolean } => {
	if (event.kind === 'state' && event.run) return { run: event.run, stale: false };
	if (!run || (event.runId && event.runId !== run.id)) return { run, stale: event.kind === 'delta' };
	if (event.kind === 'delta') {
		const have = run.answer.content ?? '';
		const offset = event.offset ?? 0;
		if (offset > have.length) return { run, stale: true };
		const answer = {
			...run.answer,
			content: have.slice(0, offset) + (event.text ?? ''),
			status: run.answer.status === 'waiting' ? 'streaming' : run.answer.status,
			thinking: event.text ? false : run.answer.thinking
		} as AnswerPart;
		return { run: { ...run, answer }, stale: false };
	}
	if (event.kind === 'answer' && event.answer) {
		return { run: { ...run, answer: { ...run.answer, ...event.answer } }, stale: false };
	}
	if (event.kind === 'end' && event.status) return { run: { ...run, status: event.status }, stale: false };
	return { run, stale: false };
};

/** The question with its answer, for handing to another mode as background. */
export const answerContext = (run: AnswerRun): string => {
	const who = run.assistant ? `「${run.assistant.name}」` : '助手';
	const sources = (run.research?.sources ?? []).map((s) => `[${s.n}] ${s.title || s.url} ${s.url}`).join('\n');
	return `问题：${run.question}\n\n${who}的回答：\n${run.answer.content}${sources ? `\n\n资料：\n${sources}` : ''}`;
};

export const QUICK: { title: string; hint: string; text: string }[] = [
	{ title: '合同条款', hint: '会找或建一位合同审查助手', text: '租房合同里写「押金在退租后 60 天内退还，房屋有任何损坏从押金扣除」，这条对租客有什么风险？怎么改？' },
	{ title: '代码排错', hint: '会用懂这门语言的助手', text: 'Python 里 `for i in range(len(lst)): lst.remove(lst[i])` 为什么会报 IndexError？正确写法是什么？' },
	{ title: '旅行规划', hint: '需要最新信息时会先联网', text: '十一月去成都玩 3 天，预算 3000 元，给我一个不赶的行程。' },
	{ title: '写作润色', hint: '会按写作要求升级助手', text: '把这段话改得更像正式邮件：\n\n（把原文贴在这里）' }
];
