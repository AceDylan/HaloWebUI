import type { RunnerRun } from '$lib/apis/hermes';

export const crew = [
	{
		name: 'Claude',
		face: '🦊',
		role: '大副',
		station: '指挥桥',
		gear: ['罗盘', '跃迁图', '星环权杖'],
		lines: ['航线画好了，路过的星星也标好了。', '别告诉机械师，我又给飞船加了一层。']
	},
	{
		name: 'Codex',
		face: '🤖',
		role: '机械师',
		station: '动力舱',
		gear: ['扳手', '聚能锤', '反物质炉'],
		lines: ['多出来的这颗螺丝，先放你那儿。', '引擎调好了，水族箱也顺手修了。']
	},
	{
		name: 'AGY',
		face: '🐱',
		role: '探险家',
		station: '观测台',
		gear: ['望远镜', '星尘网', '引力透镜'],
		lines: ['舰长，前方那片星云好像一条鱼。', '发现一颗小行星，申请命名为罐头。']
	}
];
export function pilot(agent: string) {
	return agent.includes('claude') ? 0 : agent === 'codex' ? 1 : agent.includes('agy') ? 2 : -1;
}
export type Logbook = Record<string, [number, number]>;
type Flight = Pick<RunnerRun, 'run_id' | 'agent' | 'status' | 'parent_run' | 'started_at'>;
export function settle(old: Logbook, runs: Flight[]) {
	const book = { ...old };
	const links = new Map(runs.map((r) => [r.run_id, r.parent_run]));
	for (const r of runs.slice().sort((a, b) => a.started_at - b.started_at)) {
		const who = pilot(r.agent);
		if (who < 0 || r.status !== 'success') continue;
		let id = r.run_id;
		const seen = new Set<string>();
		while (links.get(id) && !seen.has(id)) {
			seen.add(id);
			id = links.get(id)!;
		}
		if (!Object.prototype.hasOwnProperty.call(book, id)) book[id] = [who, r.started_at];
	}
	return book;
}
export const hulls = ['星尘艇', '晨曦号', '巡星舰', '远航母舰', '星门方舟'];
export const stages = [0, 5, 30, 200, 1000];
export const worlds = [
	'海盐',
	'琥珀',
	'薄荷',
	'流萤',
	'鲸落',
	'银杏',
	'静海',
	'浮冰',
	'绯红',
	'月桂',
	'晨雾',
	'暮砂'
];
export const fish = [
	'🐟 蓝鳍鱼',
	'🐠 日光鲷',
	'🦐 彗尾虾',
	'🐡 泡泡豚',
	'🦑 星云鱿',
	'🐋 月光鲸',
	'🛸 失踪的飞碟',
	'🦊 宇航狐'
];
export function catchIndex(p: number) {
	return [0.27, 0.5, 0.68, 0.82, 0.91, 0.96, 0.99, 1].findIndex((n) => p < n);
}
export function shuffle<T>(source: T[], rand = Math.random) {
	const a = source.slice();
	for (let i = a.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		[a[i], a[j]] = [a[j], a[i]];
	}
	return a;
}
