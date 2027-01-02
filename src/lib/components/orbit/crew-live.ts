/** 在岗: who of the partners (heroes.ts) really works, and how much. Two books say so: the model
 * gateway's log of calls (llm-gateway, read by the Hermes plugin model_calls.py) and what HaloWebUI
 * itself keeps (answers by model, finished background tasks). Nobody is on duty by being listed
 * here: a model that is switched off in the gateway goes to sleep by itself, one that comes back wakes. */
import { derived, get, writable } from 'svelte/store';
import { type FaultKind, type GatewayCalls, getOrbitCrew, type ModelCall, type ModelCalls, type ModelFault, type OrbitCrew, type OrbitSave, type OrbitTotals, type RunnerVoyage } from '$lib/apis/hermes';
import { hermesBackgroundRuns } from '$lib/stores';
import { type Hero, heroes, heroFor, type HeroId } from './heroes';
import { CRATES_FROM, pilotOf } from './pilots';
import { dayKey, hash, seeded, shuffle } from './rand';
import { add } from './save';
import { totals } from './records';
import type { Module } from './styles';
import { voyages } from './voyages';

export type Duty = 'busy' | 'duty' | 'standby' | 'rest';
export const dutyNames: Record<Duty, string> = { busy: '正在忙', duty: '在岗', standby: '待命', rest: '休眠' };
export type Span = 'today' | 'week' | 'month';
const SPANS: Span[] = ['today', 'week', 'month'];

export interface CrewNow {
	hero: Hero;
	who: number;
	duty: Duty;
	/** through the model gateway */
	calls: Record<Span, ModelCalls>;
	/** answers in HaloWebUI */
	said: Record<Span, number>;
	/** background tasks finished */
	tasks: Record<Span, number>;
	/** calls of each of the last 24 hours, the present one last */
	hours: number[];
	/** the last call that went well: the version behind the name, and its channel */
	last: ({ model: string } & GatewayCalls['latest'][string]) | null;
	running: ModelCall[];
	/** background tasks of theirs that run now */
	out: number;
	/** by feature, the last thirty days */
	rooms: Array<{ room: Room; n: number }>;
	faults: ModelFault[];
	/** the names it was called by this month, the busiest first */
	names: string[];
}

export type Room = 'task' | 'chat' | 'answer' | 'discuss' | 'team' | 'image' | 'video' | 'auto' | 'judge' | 'recall';
/** what somebody does all day, where it is, and by which of the books it is counted */
export const rooms: Array<{ id: Room; name: string; about: string; href: string; unit: string }> = [
	{ id: 'task', name: '后台任务', about: '派给 Claude、Codex、AGY 去做的活', href: '/', unit: '件' },
	{ id: 'chat', name: '普通对话', about: '在对话里回答', href: '/', unit: '次' },
	{ id: 'answer', name: '精答', about: '挑最合适的助手来答', href: '/answer', unit: '次' },
	{ id: 'discuss', name: '讨论台', about: '坐上席位、主持和总结', href: '/discuss', unit: '次' },
	{ id: 'team', name: '协作台', about: '在协作里当成员', href: '/teams', unit: '次' },
	{ id: 'image', name: '生图', about: '画进图库的图', href: '/workspace/images?tab=gallery', unit: '张' },
	{ id: 'video', name: '视频', about: '视频工作台里的对话', href: '/workspace/videos', unit: '次' },
	{ id: 'auto', name: '自动分流', about: '从自动分流开始的对话', href: '/auto', unit: '次' },
	{ id: 'judge', name: '快速判断', about: '起标题、判断要不要联网、该交给谁', href: '/settings/models', unit: '次' },
	{ id: 'recall', name: '记忆与知识检索', about: '把说过的话和资料找回来', href: '/workspace/knowledge', unit: '次' }
];
export const roomOf = (id: Room) => rooms.find((r) => r.id === id)!;

const NONE: ModelCalls = { n: 0, bad: 0, gone: 0, ms: 0, tokens: 0, cost: 0 };
const plus = (a: ModelCalls, b: ModelCalls): ModelCalls => ({
	n: a.n + b.n,
	bad: a.bad + b.bad,
	gone: a.gone + b.gone,
	ms: a.n + b.n ? Math.round((a.ms * a.n + b.ms * b.n) / (a.n + b.n)) : 0,
	tokens: a.tokens + b.tokens,
	cost: a.cost + b.cost
});
/** of a hundred calls, how many went well; those the client broke off itself are not counted */
export const wellOf = (c: ModelCalls) => (c.n - c.gone > 0 ? Math.round((1 - c.bad / (c.n - c.gone)) * 1000) / 10 : null);

/** What the gateway would have to have a channel for, for somebody to be reachable. */
const CALLED: Partial<Record<HeroId, string[]>> = {
	gpt: ['gpt-chat'],
	gemini: ['gemini-chat', 'gemini-flash'],
	deepseek: ['deepseek-chat'],
	glm: ['glm-chat'],
	kimi: ['kimi-chat'],
	grok: ['grok-chat'],
	mistral: ['mistral-chat'],
	qwen: ['qwen-chat', 'qwen3-max'],
	minimax: ['minimax-chat'],
	jev: ['auto-fast', 'gemini-decision'],
	image: ['gpt-image'],
	halo: ['auto-chat'],
	index: ['baai/bge-m3'],
	claude: ['claude-chat']
};
const fits = (pattern: string, name: string) => (pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name);
export const reachable = (id: HeroId, served: readonly string[]) =>
	// Hermes, Codex and AGY have a way of their own beside the gateway
	id === 'hermes' || id === 'codex' || id === 'agy' || (CALLED[id] ?? []).some((name) => served.some((pattern) => fits(pattern, name)));

const midnightOf = (now: Date, back = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back).getTime() / 1000;

/** `book` null: not asked yet, or not this account's business; then only the answers so far speak. */
export function rosterOf(
	book: OrbitCrew | null,
	log: readonly RunnerVoyage[],
	models: OrbitTotals['models'],
	busy: readonly { agent: string }[] = [],
	now = new Date()
): CrewNow[] {
	const calls = book?.calls ?? null;
	const from: Record<Span, number> = { today: midnightOf(now), week: midnightOf(now, 6), month: midnightOf(now, 29) };
	const all = new Map<HeroId, CrewNow>(
		heroes.map((hero, who) => [
			hero.id,
			{
				hero, who, duty: 'standby', hours: Array(24).fill(0), last: null, running: [], out: 0, rooms: [], faults: [], names: [],
				calls: { today: NONE, week: NONE, month: NONE },
				said: { today: 0, week: 0, month: 0 },
				tasks: { today: 0, week: 0, month: 0 }
			}
		])
	);
	const of = (model: string) => all.get(heroFor(model))!;
	const room = (one: CrewNow, id: Room, n: number) => {
		if (n <= 0) return;
		const had = one.rooms.find((r) => r.room === id);
		if (had) had.n += n;
		else one.rooms.push({ room: id, n });
	};
	for (const span of SPANS) {
		for (const [model, cell] of Object.entries(calls?.[span] ?? {})) of(model).calls[span] = plus(of(model).calls[span], cell);
		for (const [model, n] of Object.entries(book?.halo[span] ?? {})) of(model).said[span] += n;
	}
	for (const [model, cell] of Object.entries(calls?.month ?? {}).sort((a, b) => b[1].n - a[1].n)) {
		const one = of(model);
		one.names.push(model);
		if (one.hero.id === 'jev') room(one, 'judge', cell.n);
		if (one.hero.id === 'index') room(one, 'recall', cell.n);
	}
	for (const [id, by] of Object.entries(book?.halo.rooms ?? {})) for (const [model, n] of Object.entries(by)) if (rooms.some((r) => r.id === id)) room(of(model), id as Room, n);
	for (const v of log) {
		const one = all.get(heroes[pilotOf(v.agent)]?.id);
		if (!one) continue;
		for (const span of SPANS) if (v.at >= from[span]) one.tasks[span]++;
	}
	for (const [model, last] of Object.entries(calls?.latest ?? {})) {
		const one = of(model);
		if (!one.last || last.at > one.last.at) one.last = { model, ...last };
	}
	for (const [model, row] of Object.entries(calls?.hours ?? {})) row.forEach((n, i) => (of(model).hours[i] += n));
	for (const call of calls?.running ?? []) of(call.model).running.push(call);
	for (const run of busy) {
		const one = all.get(heroes[pilotOf(run.agent)]?.id);
		if (one) one.out++;
	}
	for (const fault of calls?.faults ?? []) of(fault.model).faults.push(fault);
	for (const one of all.values()) {
		room(one, 'task', one.tasks.month);
		one.rooms.sort((a, b) => b.n - a.n);
		const week = one.calls.week.n + one.said.week + one.tasks.week;
		const month = one.calls.month.n + one.said.month + one.tasks.month;
		if (one.running.length || one.out) one.duty = 'busy';
		else if (week) one.duty = 'duty';
		else if (!calls) one.duty = Object.keys(models ?? {}).some((model) => heroFor(model) === one.hero.id) && !book ? 'duty' : 'standby';
		else one.duty = month || reachable(one.hero.id, calls.served) ? 'standby' : 'rest';
	}
	return [...all.values()];
}
/** The version a call went out as; what answered is told beside it where it gave another name. */
export const versionOf = (call: Pick<ModelCall, 'upstream' | 'reported'>) => (call.reported ? `${call.upstream}（上游自报 ${call.reported}）` : call.upstream);
/** What a partner is connected to right now. The gateway tells the last call of the last 24 hours only:
 * without one it was not asked there today, which is not the same as never being there. */
export function lineOf(one: CrewNow): string {
	if (one.last) return `${versionOf(one.last)} · ${one.last.channel}`;
	if (one.names.length) return `${one.names[0]} · ${one.hours.some((n) => n > 0) ? '近一天没接成功过' : '近一天没走网关'}`;
	if (one.hero.id === 'hermes') return '走 Hermes 自己的主模型';
	return one.tasks.month ? '走自己的命令行，不经过网关' : '最近没有调用';
}
export const onDuty = (one: CrewNow) => one.duty === 'busy' || one.duty === 'duty';
const rank: Record<Duty, number> = { busy: 0, duty: 1, standby: 2, rest: 3 };
/** how much somebody did this week, whatever it was */
export const weekOf = (one: CrewNow) => worth(one.hero.id, one.calls.week.n, one.said.week, one.tasks.week);
export const byDuty = (list: readonly CrewNow[]) => [...list].sort((a, b) => rank[a.duty] - rank[b.duty] || weekOf(b) - weekOf(a) || a.who - b.who);

// ---- the book itself ----
export const crewBook = writable<OrbitCrew | null>(null);
/** HaloWebUI itself could not be asked (the gateway's own absence stands in the book) */
export const crewLost = writable(false);
let askedAt = 0;
let day = '';
let asking: Promise<void> | null = null;
/** Admins only: others are refused, and stay with what their own answers say. */
export function loadCrew(maxAgeMs = 0): Promise<void> {
	if (day !== dayKey()) askedAt = 0;
	if (Date.now() - askedAt < maxAgeMs) return asking ?? Promise.resolve();
	askedAt = Date.now();
	day = dayKey();
	return (asking ??= getOrbitCrew(localStorage.token, midnightOf(new Date()))
		.then((found) => {
			if (!found?.halo) throw new Error('empty');
			crewBook.set(found);
			crewLost.set(false);
		})
		.catch(() => {
			askedAt = 0;
			crewLost.set(true);
		})
		.finally(() => (asking = null)));
}
export const roster = derived([crewBook, voyages, totals, hermesBackgroundRuns], ([$book, $voyages, $totals, $runs]) => rosterOf($book, $voyages, $totals.models, $runs));
export const crewOf = (id: HeroId, list: readonly CrewNow[] = get(roster)) => list.find((one) => one.hero.id === id)!;

const VISITORS = 4;
/** Who beside the three of the crew is about in the port today: of those who really work, some, by the day. */
export const visitorsOf = (list: readonly CrewNow[], day = dayKey()): number[] =>
	shuffle(list.filter((one) => one.who > 2 && onDuty(one)).map((one) => one.who), seeded(hash(`visit.${day}`))).slice(0, VISITORS);

const AT: Partial<Record<Module, Room>> = { task: 'task', chat: 'chat', answer: 'answer', discuss: 'discuss', image: 'image', video: 'video', team: 'team', auto: 'judge', link: 'chat', files: 'recall' };
const USUAL: Record<Module, HeroId[]> = { task: ['claude'], chat: ['hermes'], answer: ['gpt'], discuss: ['gpt', 'gemini', 'claude'], image: ['image'], video: ['gpt'], team: ['claude', 'codex', 'agy'], auto: ['jev'], cron: ['hermes'], link: ['gpt'], files: ['index'] };
/** Who really works in a part of HaloWebUI, the busiest first; the usual ones while nobody did. */
export function workersOf(module: Module, list: readonly CrewNow[]): HeroId[] {
	const room = AT[module];
	const by = list.flatMap((one) => one.rooms.filter((r) => r.room === room).map((r) => ({ id: one.hero.id, n: r.n }))).sort((a, b) => b.n - a.n);
	return (by.length ? by.map((one) => one.id) : USUAL[module]).slice(0, USUAL[module].length);
}

// ---- what real work is worth in the games ----
/** A glance into the card index is not a picture painted, nor that a task carried through. */
const WEIGHT: Partial<Record<HeroId, number>> = { index: 0.3, jev: 0.4, gemini: 1.5, image: 1.5, gpt: 1, codex: 0.3, claude: 2 };
const TASK = 12;
const SAID = 4;
export const worth = (id: HeroId, calls: number, said: number, tasks: number) =>
	// an answer of a model is a call of it too: only Hermes', who asks others, are counted as answers
	Math.round(calls * (WEIGHT[id] ?? 3) + (id === 'hermes' ? said * SAID : 0) + tasks * TASK);

export interface Live {
	/** in hundredths, but speed: points */
	atk: number;
	spd: number;
	crit: number;
	why: { atk: string; spd: string; crit: string };
}
const secs = (ms: number) => (ms >= 10_000 ? `${Math.round(ms / 1000)} 秒` : `${(ms / 1000).toFixed(1)} 秒`);
/** What the real books give a partner in 星门讨伐: busy today → strong, quick to answer → fast, few failures → a sure hand. */
export function liveOf(one: CrewNow | undefined): Live {
	if (!one || !onDuty(one)) return { atk: 0, spd: 0, crit: 0, why: { atk: '最近七天没干活', spd: '没有最近的用时', crit: '没有最近的记录' } };
	const did = worth(one.hero.id, one.calls.today.n, one.said.today, one.tasks.today);
	const atk = did ? Math.min(18, Math.round(4 * Math.log2(1 + did / 6))) : 0;
	const ms = one.calls.week.ms;
	const spd = !ms ? 5 : Math.max(0, Math.min(12, Math.round(12 - 3.2 * Math.log2(Math.max(1, ms / 900)))));
	const well = wellOf(one.calls.week);
	const crit = well === null ? 5 : Math.max(0, Math.round((well - 90) * 1.0));
	return {
		atk, spd, crit,
		why: {
			atk: did ? `今天出勤 ${did} 分` : '今天还没开工',
			spd: ms ? `平均 ${secs(ms)} 回话` : '不经过网关，按平均手速算',
			crit: well === null ? '不经过网关，按平均稳度算' : `七天成功率 ${well}%`
		}
	};
}

// ---- 出勤: real work turned into training, once for each day and never twice ----
export const DUTY_DAYS = 7;
export const DUTY_MOST = 240;
const dutyKey = (id: HeroId) => `gt.c.${id}`;
export interface DutyPay {
	id: HeroId;
	points: number;
}
/** What each did on the last seven days and was not fetched yet, by day. */
export function dutyWaiting(s: OrbitSave, book: OrbitCrew | null, log: readonly RunnerVoyage[], now = new Date()): Array<DutyPay & { day: string }> {
	const out: Array<DutyPay & { day: string }> = [];
	const days = book?.calls?.days ?? [];
	for (let back = 0; back < DUTY_DAYS; back++) {
		const key = dayKey(-back, now);
		const from = Math.max(midnightOf(now, back), CRATES_FROM);
		const to = midnightOf(now, back - 1);
		const did = new Map<HeroId, number>();
		const put = (id: HeroId, points: number) => did.set(id, (did.get(id) ?? 0) + points);
		for (const [model, n] of Object.entries(days[back] ?? {})) put(heroFor(model), worth(heroFor(model), n, 0, 0));
		for (const v of log) if (v.at >= from && v.at < to && pilotOf(v.agent) >= 0) put(heroes[pilotOf(v.agent)].id, TASK);
		if (!back) for (const [model, n] of Object.entries(book?.halo.today ?? {})) if (heroFor(model) === 'hermes') put('hermes', n * SAID);
		for (const [id, points] of did) {
			const left = Math.min(DUTY_MOST, points) - (s.day[key]?.[dutyKey(id)] ?? 0);
			if (left > 0) out.push({ id, points: left, day: key });
		}
	}
	return out;
}
/** To be used inside `change`. One point is ten of experience; every twenty a soul crystal. */
export function takeDuty(s: OrbitSave, list: ReturnType<typeof dutyWaiting>): DutyPay[] {
	const sum = new Map<HeroId, number>();
	for (const { id, points, day: key } of list) {
		s.day[key] = { ...s.day[key], [dutyKey(id)]: (s.day[key]?.[dutyKey(id)] ?? 0) + points };
		sum.set(id, (sum.get(id) ?? 0) + points);
		const before = s.n[`gt.duty.${id}`] ?? 0;
		add(s, `gt.duty.${id}`, points);
		add(s, `gt.x.${id}`, points * 10);
		add(s, `gt.s.${id}.in`, Math.floor((before + points) / 20) - Math.floor(before / 20));
	}
	return [...sum].map(([id, points]) => ({ id, points })).sort((a, b) => b.points - a.points);
}

// ---- failures, in words ----
export const faultNames: Record<FaultKind, { name: string; what: string; do: string }> = {
	slow: { name: '超时巨像', what: '等太久没回话', do: '换个快一点的型号，或在网关里把这条渠道往后排' },
	limit: { name: '限流门神', what: '被限流', do: '等一会儿再用，或者给它加一条备用渠道' },
	cut: { name: '断线章鱼', what: '说到一半断线', do: '偶尔一次不用管；总断就换渠道' },
	refuse: { name: '拒答封印', what: '请求被拒绝', do: '多半是内容被安全规则拦了，或参数不被接受；换个说法再试' },
	down: { name: '宕机机房', what: '上游出错', do: '上游自己的问题，网关会自动换下一条渠道' },
	auth: { name: '锁眼守卫', what: '密钥不认', do: '去网关检查这条渠道的密钥和额度' }
};
