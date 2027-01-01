import type {
	ResearchSource,
	AskStatus,
	DiscussAsk,
	DiscussMode,
	DiscussRetry,
	DiscussSeat,
	DiscussSignoff,
	DiscussStance,
	DiscussTurn,
	ModeCard,
	ModeIllustration,
	TurnStatus
} from '$lib/apis/discussions';
import { citationEvidence } from './citation-handoff';
import { aliasesOf, aliasLine, scoreRows, shownScore } from './review-table';
import { settleSteps, workedSeconds, type RunStep, type Span } from '$lib/components/starcore/run-model';

/** 讨论台: the formats, the seat colours and the reducer for the live events. */

export type ModeSpec = {
	value: DiscussMode;
	label: string;
	/** One line under the label. */
	hint: string;
	rounds: number;
	/** Fixed rounds (review: answer, then review). */
	fixedRounds?: boolean;
	/** Roles the first seats get when left empty (the backend fills the same). */
	roles: string[];
	/** What each round is called. */
	roundName: (round: number, total: number) => string;
};

export const MODES: ModeSpec[] = [
	{
		value: 'roundtable',
		label: '圆桌讨论',
		hint: '先各自作答，再互相补充、纠错',
		rounds: 2,
		roles: [],
		roundName: (r) => (r === 1 ? '各自作答' : '互相回应')
	},
	{
		value: 'compare',
		label: '各自回答',
		hint: '各答各的、互不可见，主持人对比并合并最好的',
		rounds: 1,
		fixedRounds: true,
		roles: [],
		roundName: (r) => (r === 1 ? '各自作答' : '互相回应')
	},
	{
		value: 'debate',
		label: '正反辩论',
		hint: '分正反方交锋，主持人裁决',
		rounds: 3,
		roles: ['正方', '反方', '评审', '正方二辩', '反方二辩'],
		roundName: (r, total) => (r === 1 ? '立论' : r < total ? '反驳' : '总结陈词')
	},
	{
		value: 'review',
		label: '独立评审',
		hint: '各自作答后匿名互评打分，择优合成',
		rounds: 2,
		fixedRounds: true,
		roles: [],
		roundName: (r) => (r === 1 ? '各自作答' : '匿名互评')
	},
	{
		value: 'brainstorm',
		label: '头脑风暴',
		hint: '发散点子、互相延伸，挑出最值得做的',
		rounds: 2,
		roles: [],
		roundName: (r) => (r === 1 ? '发散' : '延伸与筛选')
	}
];

/** 「挑毛病」 on a chat's reply. Started from that reply, so it is not one of the formats offered. */
export const CRITIQUE_SPEC: ModeSpec = {
	value: 'critique',
	label: '挑毛病',
	hint: '只找会影响结果的错误和遗漏，不重写回答',
	rounds: 1,
	fixedRounds: true,
	roles: [],
	roundName: (r) => (r === 1 ? '找错误和遗漏' : '互相回应')
};

export const modeSpec = (mode: string | null | undefined): ModeSpec =>
	mode === CRITIQUE_SPEC.value ? CRITIQUE_SPEC : (MODES.find((m) => m.value === mode) ?? MODES[0]);

/** A seat of a discussion not started yet. */
/** A seat of a discussion not started yet. `assist`: matched to each question (auto, the default
 * when 自动匹配 is on), the one picked (pick: `assistant` is `model:<id>` / `builtin:<id>`), or the
 * role only (generic). */
export type SeatDraft = {
	model: string;
	role: string;
	assist?: 'auto' | 'pick' | 'generic';
	assistant?: string;
	assistantName?: string;
	duty?: string;
};

export const MIN_SEATS = 2;
export const MAX_SEATS = 5;
export const MAX_ROUNDS = 4;

/** Each seat keeps one hue everywhere (ring, card edge, stance list): ion blue, violet, amber, teal, rose. */
export const SEAT_HUES = [226, 268, 38, 172, 344];
export const seatHue = (index: number) => SEAT_HUES[index % SEAT_HUES.length];

export const seatIndex = (seats: DiscussSeat[], seatId: string) =>
	Math.max(
		0,
		seats.findIndex((s) => s.id === seatId)
	);

export const STATUS_LABEL: Record<AskStatus, string> = {
	running: '讨论中',
	concluding: '主持人总结中',
	done: '已有结论',
	stopped: '已停止',
	error: '出错',
	interrupted: '被中断'
};

export const isLive = (status: AskStatus | string | null | undefined) =>
	status === 'running' || status === 'concluding';

/** Rounds of an ask with their turns, in seat order. */
export const roundsOf = (ask: DiscussAsk): { round: number; turns: DiscussTurn[] }[] => {
	const byRound = new Map<number, DiscussTurn[]>();
	for (const turn of ask.turns ?? []) {
		if (!byRound.has(turn.round)) byRound.set(turn.round, []);
		byRound.get(turn.round)!.push(turn);
	}
	const order = new Map(ask.seats.map((s, i) => [s.id, i]));
	return [...byRound.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([round, turns]) => ({
			round,
			turns: [...turns].sort((a, b) => (order.get(a.seat) ?? 0) - (order.get(b.seat) ?? 0))
		}));
};

export type Section = { title: string; body: string };

/** Split a conclusion into its "## " sections (same rule as the backend). */
export const parseSections = (content: string): Section[] => {
	const sections: Section[] = [];
	let current: Section | null = null;
	for (const line of (content ?? '').split('\n')) {
		const m = line.match(/^##\s+(.+?)\s*$/);
		if (m) {
			current = { title: m[1].trim(), body: '' };
			sections.push(current);
		} else if (current) {
			current.body += line + '\n';
		} else if (line.trim()) {
			current = { title: '', body: line + '\n' };
			sections.push(current);
		}
	}
	return sections.map((s) => ({ ...s, body: trimRules(s.body) }));
};

const RULE_LINE = /^\s*([-*_])(\s*\1){2,}\s*$/;

/** A section without the --- separators models like to put between sections. */
const trimRules = (body: string) => {
	const lines = body.trim().split('\n');
	while (lines.length && (!lines[0].trim() || RULE_LINE.test(lines[0]))) lines.shift();
	while (lines.length && (!lines[lines.length - 1].trim() || RULE_LINE.test(lines[lines.length - 1]))) lines.pop();
	return lines.join('\n');
};

export type SectionKind = 'answer' | 'agree' | 'disagree' | 'positions' | 'next' | 'check' | 'other';

const SECTION_KINDS: [SectionKind, RegExp][] = [
	['answer', /^(结论|conclusion|verdict|answer)/i],
	['agree', /^(共识|agreements?|consensus)/i],
	['disagree', /^(分歧|disagreements?)/i],
	['positions', /^(各方立场|立场|positions?|stances?)/i],
	['next', /^(下一步|next steps?)/i],
	['check', /^(参与者复核|participant check)/i]
];

export const STANCE_LABEL: Record<DiscussStance['kind'], string> = { agree: '同意', partial: '有保留', disagree: '反对' };

/** 「参与者复核」 in a line: running, everyone confirmed, or how many objected. */
export const signoffText = (signoff: DiscussSignoff | null | undefined): string => {
	if (!signoff?.items?.length) return '';
	if (signoff.status === 'running') return '参与者复核中…';
	if (signoff.status === 'stopped') return '复核被停止';
	const objected = signoff.items.filter((i) => i.status === 'objection').length;
	const confirmed = signoff.items.filter((i) => i.status === 'ok').length;
	if (objected) return `${objected} 位参与者提了异议`;
	return confirmed ? `${confirmed} 位参与者确认无误` : '';
};

/** Why the rounds changed (圆桌讨论), or '' when they ran as planned. */
export const adaptText = (adapt: DiscussAsk['adapt']): string => {
	if (!adapt) return '';
	if (adapt.kind === 'agreed')
		return `第一轮大家说法一致，没有开第二轮${adapt.reason ? `：${adapt.reason}` : ''}`;
	return adapt.kind === 'early'
		? `第 ${adapt.round} 轮大家都表示同意，提前收尾（原定 ${adapt.planned} 轮）`
		: `第 ${adapt.planned} 轮仍有人反对，自动加了第 ${adapt.round} 轮`;
};

export const sectionKind = (title: string, index: number): SectionKind => {
	for (const [kind, re] of SECTION_KINDS) if (re.test(title.trim())) return kind;
	return index === 0 ? 'answer' : 'other';
};

/** The answer part of a conclusion (its first section). */
export const conclusionAnswer = (content: string) => {
	const sections = parseSections(content);
	return sections.length ? sections[0].body || content.trim() : (content ?? '').trim();
};

export const tokens = (n: number | undefined | null) => {
	if (!n) return '';
	return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `${n}`;
};

// --- 结论配图: the picture a finished answer / conclusion gets after its text -------------------

// a picture still "being drawn" long after the server's own limit (7 min) was cut off by a restart
export const PICTURE_STALE_SECONDS = 8 * 60;

/** Where the picture stands now; one cut off by a restart reads as failed. null: none is drawn. */
export const pictureState = (
	picture: Pick<ModeIllustration, 'status' | 'startedAt'> | null | undefined,
	nowSeconds: number = Date.now() / 1000
): ModeIllustration['status'] | null => {
	if (!picture?.status) return null;
	const started = (picture.startedAt ?? 0) / 1000;
	if (picture.status === 'generating' && started && nowSeconds - started > PICTURE_STALE_SECONDS) return 'failed';
	return picture.status;
};

/** 结论卡片 being designed takes at most AGY's timeout (5 min); one older was cut off by a restart. */
export const CARD_STALE_SECONDS = 6 * 60;

/** Whether the card is still being designed. */
export const cardDesigning = (
	card: Pick<ModeCard, 'status' | 'startedAt'> | null | undefined,
	nowSeconds: number = Date.now() / 1000
): boolean =>
	card?.status === 'designing' &&
	!(card.startedAt && nowSeconds - card.startedAt / 1000 > CARD_STALE_SECONDS);

/** The card's HTML once it is ready, else ''. */
export const cardHtml = (card: ModeCard | null | undefined): string =>
	card?.status === 'ready' && card.html?.trim() ? card.html : '';

/** A text and its card as a chat reply carries them: the card's fenced html block after the text. */
export const withCard = (text: string, html: string): string =>
	html ? `${(text ?? '').trim()}\n\n\`\`\`\`html\n${html}\n\`\`\`\`` : text;

/** Why it was not drawn. */
export const pictureError = (picture: ModeIllustration | null | undefined, nowSeconds?: number) =>
	picture?.status === 'generating' && pictureState(picture, nowSeconds) === 'failed'
		? '配图被中断（服务重启）'
		: picture?.error || '生图出错';

/** The picture to show: the finished one, or the one before while a new one is drawn. */
export const pictureUrl = (picture: ModeIllustration | null | undefined, nowSeconds: number = Date.now() / 1000): string =>
	(pictureState(picture, nowSeconds) === 'ready' ? picture?.url : picture?.before?.url) ?? '';

/** What drawing is at: 「在提炼图上的要点」 / 「在画图」. */
export const pictureStep = (picture: ModeIllustration | null | undefined) =>
	picture?.step === 'draw' ? '在画图' : '在提炼图上的要点';

/** Seconds since drawing began. */
export const pictureElapsed = (picture: ModeIllustration | null | undefined, nowSeconds: number) =>
	picture?.startedAt ? Math.max(0, Math.floor(nowSeconds - picture.startedAt / 1000)) : 0;

export const seconds = (from?: number | null, to?: number | null) =>
	from && to ? Math.max(0, Math.round((to - from) / 1000)) : null;

/** Short status text of a turn for its header. */
/** "限流，12 秒后重试（1/3）" while a refused call waits to be made again. */
export const retryText = (retry: DiscussRetry | null | undefined, nowSeconds: number = Date.now() / 1000) => {
	if (!retry) return '';
	const left = Math.max(0, Math.ceil(retry.until / 1000 - nowSeconds));
	return `${retry.reason}，${left ? `${left} 秒后` : '正在'}重试（${retry.n}/${retry.of}）`;
};

export const turnStatusText = (
	turn: { status: TurnStatus; thinking?: boolean; error?: string | null; retry?: DiscussRetry | null },
	nowSeconds?: number
) => {
	if (turn.retry && (turn.status === 'waiting' || turn.status === 'streaming')) return retryText(turn.retry, nowSeconds);
	if (turn.status === 'waiting') return '等待发言';
	if (turn.status === 'streaming') return turn.thinking ? '思考中' : '发言中';
	if (turn.status === 'error') return '未能发言';
	if (turn.status === 'stopped') return '已停止';
	return '';
};

// -------------------------------------------------------------------------------------------
// The steps of one question (the starcore rail, on its page and on its card in a chat)

const partFinished = (s: string | undefined) => s === 'done' || s === 'empty' || s === 'error' || s === 'skipped';

/** Rounds whose every seat has spoken (or could not): the 讨论 step's real count. */
export const roundsSpoken = (ask: DiscussAsk): number =>
	roundsOf(ask).filter(({ turns }) => turns.length > 0 && turns.every((t) => t.status === 'done' || t.status === 'error')).length;

/**
 * 主持人安排 → 匹配助手 → 本机取证 → 查资料 → 讨论 (its rounds counted) → 写结论 → 配图, each only when
 * the question has it. A question that ended without a conclusion is marked where it ended.
 */
export const runStepsOf = (ask: DiscussAsk, nowSeconds: number = Date.now() / 1000): RunStep[] => {
	const steps: RunStep[] = [];
	const live = isLive(ask.status);
	// the table has had its say once the moderator took up the conclusion (written, writing, or
	// it broke off): 「用已有发言写结论」 ends the talk early, with the rounds it had
	const concluded = ask.conclusion?.status;
	const talked =
		ask.status === 'concluding' ||
		ask.status === 'done' ||
		concluded === 'done' ||
		concluded === 'streaming' ||
		concluded === 'error' ||
		concluded === 'stopped';
	const planning = ask.planning?.status;
	if (ask.planning) {
		steps.push({
			key: 'plan',
			label: '安排',
			state:
				planning === 'running' || (planning === 'waiting' && live && !ask.seats.length)
					? 'active'
					: planning === 'stopped'
						? 'stopped'
						: planning === 'waiting' && !talked
							? 'pending'
							: 'done',
			...(planning === 'error' ? { note: '用了默认安排' } : {})
		});
	}
	const matching = ask.matching?.status;
	if (ask.matching) {
		steps.push({
			key: 'match',
			label: '匹配助手',
			state: matching === 'running' ? 'active' : matching === 'stopped' ? 'stopped' : matching === 'waiting' && !talked ? 'pending' : 'done',
			...(matching === 'error' ? { note: '没匹配上，用通用角色' } : {})
		});
	}
	const inspect = ask.localInspect?.status;
	if (ask.localInspect) {
		steps.push({
			key: 'inspect',
			label: '本机取证',
			state:
				inspect === 'running'
					? 'active'
					: inspect === 'skipped'
						? 'skipped'
						: inspect === 'stopped' && !talked
							? 'stopped'
							: partFinished(inspect) || talked
								? 'done'
								: 'pending',
			...(inspect === 'done'
				? { note: `${ask.localInspect.sources?.length || 0} 项` }
				: inspect === 'empty'
					? { note: '无补充' }
					: inspect === 'error'
						? { note: '未取成' }
						: {})
		});
	}
	const research = ask.research?.status;
	const sources = ask.research?.sources?.length ?? 0;
	if (ask.research) {
		const found = ask.research.found ?? 0;
		const queries = ask.research.queries?.length ?? 0;
		const researchNote =
			research === 'running'
				? found > 0
					? `已找到 ${found} 篇`
					: queries > 0
						? `${queries} 个搜索词`
						: ''
				: sources > 0
					? ask.research.note
						? `${sources} 个来源 · 部分未查完`
						: `${sources} 个来源`
					: research === 'empty'
						? '没查到'
						: research === 'error'
							? '没查成'
							: research === 'skipped'
								? '不需要'
								: '';
		steps.push({
			key: 'research',
			label: '查资料',
			state:
				research === 'running'
					? 'active'
					: research === 'skipped'
						? 'skipped'
						: research === 'stopped' && !talked
							? 'stopped'
							: partFinished(research) || talked
								? 'done'
								: 'pending',
			...(researchNote ? { note: researchNote } : {})
		});
	}
	const before = steps.some((s) => s.state === 'active');
	const total = Math.max(0, ask.rounds || 0);
	// rounds every seat has spoken in, as counted from the turns (a talk cut short shows fewer)
	const spoken = Math.min(roundsSpoken(ask), total);
	const round = Math.min(ask.round || 0, total);
	steps.push({
		key: 'talk',
		label: ask.critique ? '挑毛病' : '讨论',
		state: talked ? 'done' : ask.status === 'running' && !before ? 'active' : 'pending',
		...(total
			? { meter: { done: spoken, total, ...(round && !talked && ask.status === 'running' && !before ? { current: round } : {}) } }
			: {}),
		...(total
			? {
					note: talked
						? `${spoken} 轮`
						: round && ask.status === 'running' && !before
							? `第 ${round}/${total} 轮`
							: spoken
								? `说完 ${spoken}/${total} 轮`
								: `共 ${total} 轮`
				}
			: {})
	});
	steps.push({
		key: 'conclude',
		label: '写结论',
		state: ask.conclusion?.status === 'done' || ask.status === 'done' ? 'done' : ask.status === 'concluding' ? 'active' : 'pending',
		...(ask.conclusion?.standIn ? { note: `${ask.conclusion.name} 代写` } : {})
	});
	const picture = ask.status === 'done' ? pictureState(ask.illustration, nowSeconds) : null;
	if (picture) {
		steps.push({
			key: 'picture',
			label: '配图',
			state: picture === 'generating' ? 'active' : picture === 'ready' ? 'done' : 'failed',
			...(picture === 'failed' ? { note: '没画成，只发回文字' } : picture === 'generating' ? { note: pictureStep(ask.illustration) } : {})
		});
	}
	return !live && ask.status !== 'done' ? settleSteps(steps, ask.status === 'error' ? 'failed' : 'stopped') : steps;
};

/** The parts of a question that carry their own times, for how long it actually worked. */
export const askSpans = (ask: DiscussAsk): Span[] => [
	{ from: ask.planning?.startedAt, to: ask.planning?.endedAt },
	{ from: ask.matching?.startedAt, to: ask.matching?.endedAt },
	{ from: ask.localInspect?.startedAt, to: ask.localInspect?.endedAt },
	{ from: ask.research?.startedAt, to: ask.research?.endedAt },
	// 补查 between rounds (the backend times each one)
	...(ask.research?.lookups ?? []).map((l: any) => ({ from: l?.startedAt, to: l?.endedAt })),
	...(ask.turns ?? []).map((t) => ({ from: t.startedAt, to: t.endedAt })),
	{ from: ask.conclusion?.startedAt, to: ask.conclusion?.endedAt },
	{ from: ask.signoff?.startedAt, to: ask.signoff?.endedAt }
];

/** Seconds a question worked: its page and its card show the same figure (see answerWorked). */
export const askWorked = (ask: DiscussAsk | null | undefined, nowSeconds: number = Date.now() / 1000): number | null =>
	ask
		? workedSeconds(askSpans(ask), {
				live: isLive(ask.status),
				nowMs: nowSeconds * 1000,
				fallback: { from: ask.startedAt, to: ask.endedAt }
			})
		: null;

/** Who is speaking now (seat labels). */
export const speakersOf = (ask: DiscussAsk | null | undefined): string[] =>
	(ask?.turns ?? [])
		.filter((t) => t.status === 'streaming' || (t.status === 'waiting' && t.startedAt))
		.map((t) => ask!.seats.find((s) => s.id === t.seat)?.label ?? '')
		.filter(Boolean);

/** What the question is doing right now, in one line (both entries show this). */
export const askActivity = (ask: DiscussAsk | null | undefined): string => {
	if (!ask) return '';
	if (ask.status === 'concluding')
		return ask.signoff?.status === 'running' ? '参与者在复核结论' : `${ask.conclusion?.name ?? '主持人'} 在写结论`;
	if (ask.status === 'running') {
		if (ask.planning?.status === 'running') return `主持人 ${ask.moderator?.name ?? ''} 在安排讨论方式和席位`;
		if (ask.matching?.status === 'running') return '在给每个席位匹配助手';
		if (ask.localInspect?.status === 'running') return '在本机只读取证';
		if (ask.research?.status === 'running') return '在网上查资料，查完放上讨论桌';
		if (ask.glance?.status === 'running') return `主持人 ${ask.moderator?.name ?? ''} 在看第一轮说法是否一致`;
		const speaking = speakersOf(ask);
		if (speaking.length) return `${speaking.join('、')} ${ask.critique ? '在找错误和遗漏' : '在发言'}`;
		return ask.round ? `第 ${ask.round}/${ask.rounds} 轮` : '准备开始';
	}
	if (ask.status === 'done' && ask.critique) return `${ask.seats.length} 个模型看过了，${ask.conclusion?.name ?? '主持人'} 合并好了`;
	if (ask.status === 'done')
		return `${ask.seats.length} 个模型讨论了 ${ask.rounds} 轮，${ask.conclusion?.name ?? '主持人'} 写好了结论`;
	return '';
};

/** The button that picks a stopped / failed / cut-off question up again. */
export const resumeLabel = (status: string | null | undefined) =>
	status === 'stopped' ? '从停下的地方继续' : status === 'interrupted' ? '从中断处继续' : '从出错处继续';

// -------------------------------------------------------------------------------------------
// Live events: { kind: 'state' | 'delta' | 'turn' | 'end' | 'meta', askId, v, ... }

export type DiscussEvent = {
	kind: 'state' | 'delta' | 'turn' | 'end' | 'meta';
	chatId: string;
	askId: string;
	v: number;
	ask?: DiscussAsk;
	parts?: { t: string; o: number; x: string }[];
	turn?: Partial<DiscussTurn> & { id: string };
	status?: AskStatus;
	title?: string;
	folderId?: string | null;
};

/**
 * Apply one live event to the asks of a discussion. Returns the new asks and whether the
 * client fell behind (a delta that does not line up with what it has): then it should fetch
 * the whole discussion again.
 */
export const applyEvent = (
	asks: DiscussAsk[],
	event: DiscussEvent
): { asks: DiscussAsk[]; stale: boolean } => {
	const index = asks.findIndex((a) => a.id === event.askId);
	if (event.kind === 'state' && event.ask) {
		if (index === -1) return { asks: [...asks, event.ask], stale: false };
		const next = [...asks];
		next[index] = event.ask;
		return { asks: next, stale: false };
	}
	if (index === -1) return { asks, stale: event.kind === 'delta' || event.kind === 'turn' };
	const ask: DiscussAsk = { ...asks[index], turns: [...asks[index].turns], conclusion: { ...asks[index].conclusion } };
	let stale = false;

	const target = (key: string): { content: string } & Record<string, any> | null => {
		if (key === 'conclusion') return ask.conclusion;
		const i = ask.turns.findIndex((t) => t.id === key);
		if (i === -1) return null;
		ask.turns[i] = { ...ask.turns[i] };
		return ask.turns[i];
	};

	if (event.kind === 'delta') {
		for (const part of event.parts ?? []) {
			const t = target(part.t);
			if (!t) {
				stale = true;
				continue;
			}
			const have = t.content ?? '';
			if (part.o > have.length) {
				stale = true;
				continue;
			}
			t.content = have.slice(0, part.o) + part.x;
			if (t.status === 'waiting') t.status = 'streaming';
			if (part.x) t.thinking = false;
		}
	} else if (event.kind === 'turn' && event.turn) {
		const t = target(event.turn.id);
		if (!t) {
			stale = true;
		} else {
			const { content, ...rest } = event.turn;
			Object.assign(t, rest);
			if (typeof content === 'string') t.content = content;
		}
	} else if (event.kind === 'end' && event.status) {
		ask.status = event.status;
	}
	const next = [...asks];
	next[index] = ask;
	return { asks: next, stale };
};

/** 正反辩论: what the moderator's 胜方 line says. */
export const WINNER: Record<string, string> = { pro: '正方更有道理', con: '反方更有道理', tie: '两边分不出高下' };

/** Partial assistant Markdown can stop in an open fence. Close just that fence in the
 * rendered export so the next speaker and the reference list don't become its code. */
function speakerMarkdown(text: string, justProse = false) {
	const prose: string[] = [];
	let fence = '';
	for (const line of text.split(/\r?\n/)) {
		const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
		if (!match) {
			if (justProse && !fence) prose.push(line);
			continue;
		}
		const [, mark, tail] = match;
		if (!fence) {
			if (mark[0] !== '`' || !tail.includes('`')) fence = mark;
		} else if (mark[0] === fence[0] && mark.length >= fence.length && !tail.trim()) fence = '';
	}
	if (justProse) return prose.join('\n');
	return fence ? text + '\n' + fence : text;
}

function literalPath(path: string) {
	const runs = path.match(/`+/g) ?? [];
	const fence = '`'.repeat(Math.max(0, ...runs.map(run => run.length)) + 1);
	return runs.length ? `${fence} ${path} ${fence}` : `${fence}${path}${fence}`;
}

/** Markdown of a whole discussion, for copying / saving. */
export const discussionMarkdown = (title: string, asks: DiscussAsk[]): string => {
	const out: string[] = [`# ${title}`];
	for (const ask of asks) {
		const spec = modeSpec(ask.mode);
		out.push(`\n## 问题\n\n${ask.question}`);
		out.push(
			`\n> ${spec.label} · ${ask.seats.map((s) => s.label + (s.role && !s.label.includes(s.role) ? `（${s.role}）` : '')).join('、')} · 主持人 ${ask.moderator.name}`
		);
		if (ask.status !== 'done') out.push(`\n> 本问题状态：${STATUS_LABEL[ask.status] ?? ask.status}（未完成）`);
		const bodies: string[] = [];
		const rounds = new Map(roundsOf(ask).map(r => [r.round, r.turns]));
		for (const note of ask.interjections ?? []) if (!rounds.has(note.afterRound)) rounds.set(note.afterRound, []);
		for (const [round, turns] of [...rounds].sort(([a], [b]) => a - b)) {
			if (round > 0) out.push(`\n### 第 ${round} 轮 · ${spec.roundName(round, ask.rounds)}`);
			for (const turn of turns) {
				const seat = ask.seats.find((s) => s.id === turn.seat);
				out.push(`\n**${seat?.label ?? turn.seat}**`);
				if (turn.status !== 'done') {
					const state = turn.status === 'error' && turn.content ? '中途出错' : turnStatusText(turn) || turn.status;
					out.push(`\n（${state}${turn.error ? '：' + turn.error : ''}${turn.content ? '；发言不完整' : ''}）`);
				}
				const aliases = aliasLine(aliasesOf(ask, turn));
				if (aliases && turn.content) out.push(`\n（${aliases}）`);
				if (turn.content) {
					out.push('\n' + speakerMarkdown(turn.content));
					bodies.push(turn.content);
				}
			}
			for (const note of (ask.interjections ?? []).filter((note) => note.afterRound === round)) {
				out.push(`\n**${note.card ? '你举牌' : '你插话'}**\n\n${note.text}`);
				bodies.push(note.text);
			}
		}
		const scored = scoreRows(ask);
		if (scored.length)
			out.push(
				`\n### 评审打的分\n\n${scored.map((row) => `- ${row.seat.label}：平均 ${shownScore(row.average)}（${row.by.map((one) => `${one.label} 给 ${shownScore(one.score)}`).join('，')}）`).join('\n')}`
			);
		const conclusion = ask.conclusion;
		if (conclusion) {
			const state = conclusion.status === 'done' ? '' : ' · 未完成';
			out.push(`\n### 主持人结论（${conclusion.name}${state}）`);
			if (conclusion.winner) out.push(`\n> ${WINNER[conclusion.winner]}`);
			if (conclusion.content) {
				out.push('\n' + speakerMarkdown(conclusion.content));
				bodies.push(conclusion.content);
			} else {
				out.push('\n（尚无结论正文）');
			}
		}
		// Resolve each speaker independently: an unclosed code fence in an interrupted
		// turn must not swallow later citations. Never append unrelated candidate notes.
		const web = new Map<number, string>();
		const notes = new Map<string, string>();
		let omitted = false;
		for (const body of bodies) {
			const evidence = citationEvidence(speakerMarkdown(body, true), ask.research?.sources, ask.notes, 'markdown-export');
			for (const ref of evidence.web) web.set(ref.n, `- [${ref.n}] [${ref.title || domainOf(ref.url)}](${ref.url})`);
			for (const ref of evidence.notes) notes.set(ref.path, `- 《${ref.title}》：${literalPath(ref.path)}`);
			omitted ||= evidence.omitted;
		}
		if (web.size) out.push(`\n### 引用的网页\n\n${[...web.values()].join('\n')}`);
		if (notes.size) out.push(`\n### 引用的笔记\n\n${[...notes.values()].join('\n')}`);
		if (omitted) out.push('\n> 部分出处无法唯一对应到原资料，请在原讨论中核对。');
	}
	return out.join('\n') + '\n';
};

/** What "交给 Hermes 核查" sends (the user edits it first): the question, the conclusion and,
 * when the seats looked things up, the sources its [n] marks point at. */
export const hermesHandoffPrompt = (ask: DiscussAsk, purpose: 'verify' | 'execute' = 'verify'): string => {
	const instructions = purpose === 'execute' ? ['请按下面的讨论结论执行。'] : [
		'下面是一次多模型讨论的结论。请用你的工具（联网搜索、读文件等）核查其中需要事实支撑的说法：哪些成立、哪些不成立或要修正，并给出依据。',
		'如果结论里有可以直接做的下一步，先说你打算怎么做，等我确认再动手。'
	];
	const lines = [
		...instructions,
		'',
		`问题：${ask.question}`,
		'',
		'讨论结论：',
		ask.conclusion?.content ?? ''
	];
	const sources = ask.research?.sources ?? [];
	if (sources.length) {
		lines.push('', '讨论时查到的资料（结论里的 [n] 指这些）：');
		lines.push(...sources.map((s) => `[${s.n}] ${s.title || domainOf(s.url)} ${s.url}`));
	}
	return lines.join('\n');
};

// -------------------------------------------------------------------------------------------
// Models

type ModelLike = {
	id: string;
	name?: string;
	selection_id?: string;
	owned_by?: string;
	info?: {
		meta?: { profile_image_url?: string; hidden?: boolean; discussion_profile?: { lead?: boolean } | null };
	};
	meta?: { profile_image_url?: string };
};

/** The model that moderates / dispatches when nobody chose one: the first whose 选用卡 says it
 * may lead, else (before cards said so) the first claude / gpt by name, else the first — each
 * first among the models ``skip`` does not rule out. */
export const defaultLead = <T extends ModelLike>(models: T[], skip: (m: T) => boolean = () => false): T | undefined => {
	const lead = (m: T) => m.info?.meta?.discussion_profile?.lead === true;
	const named = (m: T) => /claude|gpt/i.test(m.name ?? m.id);
	return (
		models.find((m) => lead(m) && !skip(m)) ??
		models.find((m) => named(m) && !skip(m)) ??
		models.find(lead) ??
		models.find(named) ??
		models[0]
	);
};

/** The model a seat or a selection id points at (selection id or plain id). */
export const modelById = <T extends ModelLike>(models: T[] | null | undefined, id: string): T | undefined =>
	(models ?? []).find((m) => m.selection_id === id || m.id === id);

export const modelIcon = (model: ModelLike | undefined) =>
	model?.info?.meta?.profile_image_url ?? model?.meta?.profile_image_url ?? '/static/favicon.png';

/** The id a seat is sent with. */
export const modelRef = (model: ModelLike) => model.selection_id || model.id;

// -------------------------------------------------------------------------------------------
// Research notes

/** "example.com" from a URL (for source chips). */
export const domainOf = (url: string) => {
	try {
		return new URL(url).hostname.replace(/^www\./, '');
	} catch {
		return url;
	}
};

/**
 * Turn the [n] citations of the research notes into links ("[[2]](url)"), outside code. Only
 * numbers that are notes; "[n](...)" and "[n]: ..." are left alone.
 */
export const linkCitations = (markdown: string, sources: ResearchSource[] | null | undefined): string => {
	if (!markdown || !sources?.length) return markdown ?? '';
	const byN = new Map(sources.map((s) => [s.n, s]));
	return markdown
		.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
		.map((part, i) =>
			i % 2 === 1
				? part
				: part.replace(/\[(\d{1,2})\](?![(:\]])/g, (whole, n) => {
						const source = byN.get(Number(n));
						if (!source) return whole;
						// A bare "|" (or a line break) in a table cell ends the cell, and with it the link.
						const title = (source.title || '').replace(/\s+/g, ' ').replace(/"/g, "'").replace(/[\\|]/g, '\\$&');
						return `[[${n}]](${source.url.replace(/\|/g, '%7C')} "${title}")`;
					})
		)
		.join('');
};

/** 「后来怎么样」 in words (讨论台's page asks some weeks after a choice was settled). */
export const OUTCOME_LABEL: Record<'good' | 'bad' | 'no' | 'later', string> = {
	good: '照做了，挺好',
	bad: '照做了，不理想',
	no: '没照它做',
	later: '还没定'
};
/** What is said beside the conclusion it was noted for (not beside one written since). */
export const outcomeText = (note: { value: string; at: number } | null | undefined, writtenAt?: number | null): string =>
	note && (note.value === 'good' || note.value === 'bad' || note.value === 'no') && note.at >= (writtenAt ?? 0)
		? `后来：${OUTCOME_LABEL[note.value]}`
		: '';
