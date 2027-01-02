// Mounts the 置顶小窗's content: a question is answered in it, a command approved, a team member's
// question sent to the team, and a task that ends is shown and can be put away.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const hermes = vi.hoisted(() => ({
	getTaskInbox: vi.fn(),
	getTaskInboxAsk: vi.fn(),
	answerTaskInboxAsk: vi.fn()
}));
const teams = vi.hoisted(() => ({ getTeam: vi.fn(), sendTeamMessage: vi.fn() }));
vi.mock('$lib/apis/hermes', () => hermes);
vi.mock('$lib/apis/teams', () => teams);
vi.mock('$lib/utils/hermes-activity', () => ({ refreshHermesActivitySoon: vi.fn() }));

const until = async (check: () => unknown) => {
	const end = Date.now() + 8000;
	while (!check()) {
		if (Date.now() > end) throw new Error(`timed out: ${document.body.textContent}`);
		await new Promise((done) => setTimeout(done, 10));
	}
};
const RUN = '20261230-101500-abcdef12';
const row = (id: string, more: Record<string, unknown> = {}) => ({
	id,
	bucket: 'attention',
	kind: 'runner',
	source: 'telegram',
	title: `任务 ${id}`,
	status: 'question',
	status_label: '等你回答',
	timestamp: Date.now() / 1000,
	...more
});
const inbox = (more: Record<string, unknown> = {}) => ({ days: 7, attention: [], running: [], ended: [], hidden: [], ...more });

/** The host window's clock, turned by hand. */
let poll: () => void;
let later: (() => void)[];
const host = {
	setInterval: (run: () => void) => ((poll = run), 1),
	clearInterval: vi.fn(),
	setTimeout: (run: () => void) => (later.push(run), 1)
};
let app: { $destroy: () => void } | null = null;
const opened: string[] = [];
const mount = async () => {
	const { default: TaskWindow } = await import('./TaskWindow.svelte');
	const target = document.createElement('div');
	document.body.appendChild(target);
	app = new TaskWindow({
		target,
		props: { host: host as never, onOpen: (href: string) => opened.push(href) }
	});
	return target;
};
const button = (words: string) =>
	Array.from(document.body.querySelectorAll('button')).find((el) => el.textContent?.trim() === words) as HTMLButtonElement;

beforeEach(() => {
	later = [];
	opened.length = 0;
	(globalThis as unknown as { localStorage: Record<string, string> }).localStorage.token = 'tok';
	for (const mock of [...Object.values(hermes), ...Object.values(teams)]) mock.mockReset();
	hermes.answerTaskInboxAsk.mockResolvedValue(undefined);
});
afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

it('answers a run that asks, once, with the words the page would send', async () => {
	hermes.getTaskInbox.mockResolvedValue(inbox({ attention: [row(`runner-stat:${RUN}`, { run_id: RUN, agent: 'reclaude' })] }));
	hermes.getTaskInboxAsk.mockResolvedValue({
		type: 'question', run_id: RUN, runner: 'reclaude', where: 'Telegram',
		question: 'QUESTION:\n1. 旧配置怎么处理？\n   - A. 保留（推荐）：随时能退回\n   - B. 清理：不能恢复'
	});
	await mount();
	await until(() => document.body.querySelector('[data-halo-run-questions]'));
	expect(document.body.textContent).toContain('旧配置怎么处理');
	button('确认并继续').click();
	await until(() => document.body.textContent?.includes('已经回答'));
	expect(hermes.answerTaskInboxAsk).toHaveBeenCalledTimes(1);
	const [, id, answer] = hermes.answerTaskInboxAsk.mock.calls[0];
	expect(id).toBe(`runner-stat:${RUN}`);
	expect(answer.text).toContain('A. 保留');
	expect(answer.text).not.toContain('按发布流程做');
	expect(button('确认并继续')).toBeUndefined();
});

it('says why an answer did not go in and lets it be sent again', async () => {
	hermes.getTaskInbox.mockResolvedValue(inbox({ attention: [row('hermes:c1', { kind: 'hermes', source: 'web', href: '/c/c1' })] }));
	hermes.getTaskInboxAsk.mockResolvedValue({
		type: 'approval', ref: 'r1', command: 'rm -r build', cut: false, description: '',
		choices: [{ key: 'once', label: '允许（这一次）' }, { key: 'deny', label: '拒绝' }]
	});
	hermes.answerTaskInboxAsk.mockRejectedValueOnce({ detail: '这次命令审批已经结束了' });
	await mount();
	await until(() => button('允许（这一次）'));
	expect(document.body.textContent).toContain('rm -r build');
	button('允许（这一次）').click();
	await until(() => document.body.textContent?.includes('这次命令审批已经结束了'));
	button('拒绝').click();
	await until(() => document.body.textContent?.includes('已经回答'));
	expect(hermes.answerTaskInboxAsk.mock.calls[1].slice(1)).toEqual(['hermes:c1', { choice: 'deny', ref: 'r1' }]);
});

it('lets a command that is too long to be shown whole only be refused here', async () => {
	hermes.getTaskInbox.mockResolvedValue(inbox({ attention: [row('hermes:c2', { kind: 'hermes', source: 'web', href: '/c/c2' })] }));
	hermes.getTaskInboxAsk.mockResolvedValue({
		type: 'approval', ref: 'r2', command: 'echo 1 && …', cut: true, description: '',
		choices: [{ key: 'once', label: '允许（这一次）' }, { key: 'always', label: '总是允许' }, { key: 'deny', label: '拒绝' }]
	});
	await mount();
	await until(() => button('拒绝'));
	expect(button('允许（这一次）')).toBeUndefined();
	expect(button('总是允许')).toBeUndefined();
	expect(document.body.querySelector('[data-halo-task-ask-cut]')).toBeTruthy();
	button('去看全文').click();
	expect(opened).toEqual(['/c/c2']);
	expect(hermes.answerTaskInboxAsk).not.toHaveBeenCalled();
});

it("sends a team member's question to the team, and opens what cannot be answered here", async () => {
	hermes.getTaskInbox.mockResolvedValue(inbox({
		attention: [
			row('team:t1', { kind: 'team', source: 'web', href: '/teams/t1' }),
			row('team:t2', { kind: 'team', source: 'web', href: '/teams/t2', status_label: '等你批准' })
		]
	}));
	teams.getTeam.mockImplementation(async (_token: string, id: string) => ({
		live: { tasks: id === 't1'
			? [{ id: 't_1', member: '小研', sub_status: 'waiting_user', attempts: 1, current_run: { question: '用哪个？\nA. 甲（推荐）\nB. 乙' } }]
			: [] }
	}));
	teams.sendTeamMessage.mockResolvedValue({});
	await mount();
	await until(() => button('就这样回答') && button('去处理'));
	button('就这样回答').click();
	await until(() => document.body.textContent?.includes('已经回答'));
	expect(teams.sendTeamMessage.mock.calls[0].slice(1, 3)).toEqual(['t1', 't_1']);
	expect(teams.sendTeamMessage.mock.calls[0][3]).toContain('A. 甲');
	button('去处理').click();
	expect(opened).toEqual(['/teams/t2']);
	expect(hermes.getTaskInboxAsk).not.toHaveBeenCalled();
});

it('lights up a task that ends while it is open, until it is put away', async () => {
	const running = row(`runner-stat:${RUN}`, { run_id: RUN, bucket: 'running', status_label: 'codex运行中', summary: '已运行 3 分钟', activity: '改文件', session_id: '20261230_101500_abcdef' });
	hermes.getTaskInbox.mockResolvedValue(inbox({ running: [running] }));
	await mount();
	await until(() => document.body.textContent?.includes('在做：改文件'));
	expect(document.body.querySelector('.flash')).toBeFalsy();
	hermes.getTaskInbox.mockResolvedValue(inbox({ ended: [{ ...running, bucket: 'ended', status: 'done', status_label: '已完成', timestamp: Date.now() / 1000 + 1 }] }));
	poll();
	await until(() => document.body.querySelector('.done.flash'));
	for (const run of later.splice(0)) run();
	await until(() => !document.body.querySelector('.flash'));
	button('看结果').click();
	expect(opened).toEqual(['/c/20261230_101500_abcdef']);
	await until(() => document.body.textContent?.includes('现在没有任务在跑'));
	// a failed read keeps what is shown and says so
	hermes.getTaskInbox.mockRejectedValue(new Error('offline'));
	poll();
	await until(() => document.body.textContent?.includes('正在重试'));
	expect(document.body.textContent).toContain('现在没有任务在跑');
});
