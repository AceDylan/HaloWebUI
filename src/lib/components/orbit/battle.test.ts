import { describe, expect, it } from 'vitest';
import type { HermesBackgroundRun, RunBeat } from '$lib/apis/hermes';
import { endedRun, reportOf } from '$lib/components/chat/run-ended';
import type { RunStep } from '$lib/components/starcore/run-model';
import { BLOWS, clockOf, FAILED_COLOR, foeAt, remember, runBlows, runView, SHOWN, tagOf, tally } from './battle';
import { castOf, modeBlows, modeSays, modeView } from './mode-fight';
import { LEG_STEPS } from './orbit';
import { partyOf, raidOf, raidView, releaseStage, spoilsOf } from './raid';

const planet = () => 3;

describe('a running task as a fight', () => {
	it('takes one piece of the foe for each step really taken, and never says how much is left of the task', () => {
		const start = runView('r0', 0, planet);
		expect(start.life).toHaveLength(LEG_STEPS);
		expect(start.life.every((piece) => piece === null)).toBe(true);
		expect(start.left).toBe(`再做 ${LEG_STEPS} 步打掉`);
		remember('r1', [{ n: 16, k: 'forge' }, { n: 17, k: 'test' }]);
		const view = runView('r1', 18, planet);
		expect(view.title).toMatch(/^第 2 关 · /);
		expect(view.life.slice(0, 4)).toEqual([BLOWS.forge.color, BLOWS.test.color, BLOWS.other.color, null]);
		expect(view.left).toBe('第 18 步 · 再做 12 步打掉');
		expect(`${view.title}${view.left}`).not.toMatch(/%|共|\//);
	});
	it('is the same on every device, with a big one every fourth level', () => {
		for (const seed of ['a', 'b', '20270101-184625-070050a1']) {
			const foes = Array.from({ length: 8 }, (_, level) => foeAt(seed, level));
			expect(foes.map((foe) => foe.boss)).toEqual([false, false, false, true, false, false, false, true]);
			expect(foes).toEqual(Array.from({ length: 8 }, (_, level) => foeAt(seed, level)));
			expect(foes.every((foe) => foe.name && /^(?:foe|boss)-\d+$/.test(foe.art))).toBe(true);
			expect(foes[0].art).not.toBe(foes[1].art);
		}
	});
	it('strikes what was done, says what did not work, and calls out a level won', () => {
		remember('r2', [{ n: 14, k: 'scout', w: 'raid.ts' }, { n: 15, k: 'test', w: 'vitest', f: true }, { n: 16, k: 'ship' }]);
		const blows = runBlows('r2', 13, 16, planet);
		expect(blows.map((blow) => blow.tag)).toEqual(['查 raid.ts', '测 vitest 没成', '发布']);
		expect(blows[1]).toMatchObject({ failed: true, color: FAILED_COLOR, fell: '第 1 关 打赢了' });
		expect(blows[1].before.key).not.toBe(blows[1].view.key);
		expect(blows[2].fell).toBeUndefined();
		// steps nobody told about are blows without words
		expect(runBlows('r2', 16, 17, planet)[0].tag).toBe('');
		// a page opened late does not replay an hour
		expect(runBlows('r2', 0, 200, planet)).toHaveLength(SHOWN);
		expect(runBlows('r2', 5, 5, planet)).toEqual([]);
	});
	it('words a step, a whole run and its clock', () => {
		expect(tagOf({ n: 1, k: 'web', w: '官方文档' } as RunBeat)).toBe('上网查 官方文档');
		expect(tally(47, 754)).toBe('打赢 3 关 · 47 步 · 13 分钟');
		expect(tally(4, 3700)).toBe('4 步 · 1 小时 2 分');
		expect(tally(0, 0)).toBe('');
		expect([clockOf(0), clockOf(727), clockOf(3727)]).toEqual(['00:00', '12:07', '1:02:07']);
	});
});

describe('how a fight ends', () => {
	const run = (run_id: string, more = {}) => ({ run_id, agent: 'officlaude', chat_id: 'c', step: 9, started_at: 1, ...more }) as HermesBackgroundRun;
	const A = '20270101-184625-070050a1';
	const chat = (status: string, id = A, currentId = 'b') => ({
		currentId,
		messages: {
			a: { id: 'a', role: 'user', content: `[后台任务完成通知] officlaude 运行 ${id} 已结束，状态：${status}，会话：x。` },
			b: { id: 'b', role: 'assistant', parentId: 'a', content: '做完了', timestamp: 500 },
			c: { id: 'c', role: 'user', parentId: 'b', content: '继续' }
		}
	});
	it('is over when the run left the list, not while another round of it goes on', () => {
		const ended = endedRun([run(A)], [], null);
		expect(ended).toMatchObject({ run: { run_id: A }, big: true });
		expect(endedRun([], [], ended)).toBe(ended);
		expect(endedRun([run(A)], [run(`${A}-a2`)], null)).toBeNull();
		expect(endedRun([], [run(`${A}-a2`)], ended)).toBeNull();
		expect(endedRun([run('x'), run(A)], [run('x')], null)).toMatchObject({ run: { run_id: A }, big: false });
		expect(endedRun([run('x', { agent: 'someone' })], [], null)).toBeNull();
	});
	it('shows what the report says, and only while that is the last word', () => {
		expect(reportOf(chat('success'), run(A))).toEqual({ id: 'b', at: 500, won: true });
		expect(reportOf(chat('success', `${A}-a2`), run(A))?.won).toBe(true);
		expect(reportOf(chat('failed'), run(A))?.won).toBe(false);
		// a question, a stop and a spent quota have cards of their own
		for (const status of ['question', 'stopped', 'quota_blocked']) expect(reportOf(chat(status), run(A))).toBeNull();
		expect(reportOf(chat('success', 'another'), run(A))).toBeNull();
		expect(reportOf(chat('success', A, 'c'), run(A))).toBeNull();
		expect(reportOf(null, run(A))).toBeNull();
	});
});

describe('精答 / 讨论 / 生图 as a fight', () => {
	const steps = (...states: RunStep['state'][]): RunStep[] => states.map((state, i) => ({ key: `k${i}`, label: ['分派', '检索', '作答'][i], state }));
	it('has one foe for each step, the last one big', () => {
		const view = modeView('answer', 's', steps('done', 'active', 'pending'));
		expect(view.title).toBe('第 2 / 3 步 · 检索');
		expect(view.life.map(Boolean)).toEqual([true, false, false]);
		expect(view.foe.boss).toBe(false);
		expect(modeView('answer', 's', steps('done', 'done', 'active')).foe.boss).toBe(true);
		expect(modeView('image', 's', steps('active')).foe.boss).toBe(false);
	});
	it('strikes only when something happened', () => {
		const before = steps('done', 'active', 'pending');
		expect(modeBlows('answer', 's', before, steps('done', 'active', 'pending'))).toEqual([]);
		const noted = before.map((s) => (s.state === 'active' ? { ...s, note: '找到十二个来源，在挑能用的那几个' } : s));
		expect(modeBlows('answer', 's', before, noted)).toMatchObject([{ tag: '找到十二个来源，在挑能用的…', failed: false }]);
		const [fell] = modeBlows('answer', 's', before, steps('done', 'done', 'active'));
		expect(fell).toMatchObject({ fell: '检索 好了', before: { title: '第 2 / 3 步 · 检索' }, view: { title: '第 3 / 3 步 · 作答' } });
	});
	it('says what the console says, and every mode has someone to send', () => {
		const now = steps('done', 'active', 'pending');
		expect(modeSays(now, [{ key: 'now', label: '当前动作', value: '读笔记', wide: true }])).toBe('读笔记');
		expect(modeSays(now, [])).toBe('正在检索');
		for (const kind of ['answer', 'discuss', 'team', 'image', 'video', 'auto'] as const)
			expect(castOf(kind, now).filter((one) => one.state === 'on')).toHaveLength(1);
	});
});

describe('a team as a raid party', () => {
	const tasks = [
		{ id: 'a', key: 'T1', title: '规划', executor: 'officlaude', attempts: 1, step: 'plan' },
		{ id: 'b', key: 'T2', title: '写后端接口', executor: 'codex', attempts: 1, step: 'backend' },
		{ id: 'c', key: 'T3', title: '回归测试', executor: 'codex', attempts: 1 }
	] as never[];
	const at = (...list: string[]) => new Map(['a', 'b', 'c'].map((id, i) => [id, { status: list[i] === 'done' ? 'done' : 'running', sub_status: list[i] }]));
	it('shows who is at it among the others, once each', () => {
		const raid = raidOf('t', tasks, at('done', 'running', 'waiting_deps'));
		const party = partyOf(raid.stages, (stage) => stage.name);
		expect(party.map((one) => one.state)).toEqual(['ok', 'on', 'wait', 'wait']);
		expect(new Set(party.map((one) => one.art)).size).toBe(party.length);
		expect(party.length).toBeLessThanOrEqual(4);
		const view = raidView('t', raid.stages);
		expect(view.title).toMatch(/^第 2 \/ 4 关 · /);
		expect(view.life.map(Boolean)).toEqual([true, false, false, false]);
	});
	it('has the release as a last stage that pays nothing and costs no star', () => {
		const met = { status: 'ready', verdict: 'met', items: [] } as never;
		const raid = raidOf('t', tasks, at('done', 'done', 'done'), met);
		const release = releaseStage({ status: 'running', steps: [{ key: 'push', label: '推送', status: 'done' }, { key: 'ci', label: '等 CI', status: 'running' }] });
		expect(release).toMatchObject({ id: 'release', name: '发布', state: 'fight' });
		expect(release?.hp).toBeCloseTo(0.55);
		expect(raidView('t', [...raid.stages, release!]).title).toBe('第 5 / 5 关 · 发布');
		expect(raid.stages).toHaveLength(4);
		expect([raid.stars, spoilsOf(raid)]).toEqual([3, 60 + 25 * 4 + 180]);
		expect(releaseStage({ status: 'failed' })?.state).toBe('stuck');
		expect(releaseStage({ status: 'succeeded' })).toMatchObject({ state: 'won', hp: 0 });
		expect(releaseStage({ status: 'skipped' })).toBeNull();
		expect(releaseStage(null)).toBeNull();
	});
});
