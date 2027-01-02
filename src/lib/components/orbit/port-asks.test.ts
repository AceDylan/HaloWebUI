import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchPortAsks, portAskKey } from './port-asks';

const hermes = vi.hoisted(() => ({
	getTaskInbox: vi.fn(),
	getTaskInboxAsk: vi.fn(),
	answerTaskInboxAsk: vi.fn()
}));
const teams = vi.hoisted(() => ({
	getTeam: vi.fn(),
	sendTeamMessage: vi.fn()
}));

vi.mock('$lib/apis/hermes', () => hermes);
vi.mock('$lib/apis/teams', () => teams);

describe('port-asks: fetching and answering runner / team / approval asks inside 星港', () => {
	beforeEach(() => {
		hermes.getTaskInbox.mockReset();
		hermes.getTaskInboxAsk.mockReset();
		hermes.answerTaskInboxAsk.mockReset().mockResolvedValue(undefined);
		teams.getTeam.mockReset();
		teams.sendTeamMessage.mockReset().mockResolvedValue(undefined);
	});

	it('resolves runner QUESTION:, team waiting_user question, and inbox approval fallback', async () => {
		hermes.getTaskInbox.mockResolvedValue({
			attention: [
				{
					id: 'runner-stat:r-1',
					kind: 'runner',
					bucket: 'attention',
					title: '确认分支',
					status: 'waiting',
					status_label: '等你回答',
					summary: '',
					agent: 'officlaude',
					timestamp: 1000,
					href: '/c/c-1'
				},
				{
					id: 'team:t-1',
					kind: 'team',
					bucket: 'attention',
					title: '协作台方案',
					status: 'waiting_user',
					status_label: '等你确认',
					summary: '',
					agent: '',
					timestamp: 2000,
					href: '/teams/t-1'
				},
				{
					id: 'hermes:h-1',
					kind: 'hermes',
					bucket: 'attention',
					title: '高危命令',
					status: 'approval',
					status_label: '等你审批',
					summary: '',
					agent: 'hermes',
					timestamp: 3000,
					href: '/c/c-2'
				}
			],
			running: [],
			ended: [],
			source_status: {}
		});

		hermes.getTaskInboxAsk.mockImplementation(async (_t: string, id: string) => {
			if (id === 'runner-stat:r-1') {
				return {
					type: 'question',
					run_id: 'r-1',
					runner: 'officlaude',
					question: 'QUESTION:\n1. 切新分支吗？\n   - A. 切（推荐）：稳妥\n   - B. 不切：直接改'
				};
			}
			return {
				type: 'approval',
				command: 'rm -rf tmp-cache',
				description: '清理临时缓存',
				cut: false,
				choices: [
					{ key: 'once', label: '这次允许' },
					{ key: 'deny', label: '拒绝' }
				],
				ref: 'ref-1'
			};
		});

		teams.getTeam.mockResolvedValue({
			live: {
				tasks: [
					{
						id: 'tk-9',
						member: '架构师',
						sub_status: 'waiting_user',
						quota: false,
						attempts: 1,
						current_run: { question: '需要用哪个库？A. SQLite（推荐） B. Postgres' }
					}
				]
			}
		});

		const list = await fetchPortAsks('tok');
		expect(list).toHaveLength(3);

		// 1) Runner QUESTION:
		expect(list[0].ask.type).toBe('question');
		if (list[0].ask.type === 'question') {
			expect(list[0].ask.member).toBe(false);
			expect(list[0].ask.questions).toHaveLength(1);
			await list[0].ask.send('1. A. 切');
			expect(hermes.answerTaskInboxAsk).toHaveBeenCalledWith('tok', 'runner-stat:r-1', { text: '1. A. 切' });
		}

		// 2) Team waiting_user
		expect(list[1].ask.type).toBe('question');
		if (list[1].ask.type === 'question') {
			expect(list[1].ask.member).toBe(true);
			expect(list[1].ask.runner).toBe('架构师');
			await list[1].ask.send('用 SQLite');
			expect(teams.sendTeamMessage).toHaveBeenCalledWith('tok', 't-1', 'tk-9', '用 SQLite');
		}

		// 3) Inbox approval fallback
		expect(list[2].ask.type).toBe('approval');
		if (list[2].ask.type === 'approval') {
			await list[2].ask.send('deny');
			expect(hermes.answerTaskInboxAsk).toHaveBeenCalledWith('tok', 'hermes:h-1', {
				choice: 'deny',
				ref: 'ref-1'
			});
		}

		// Already-answered key is skipped until its timestamp advances.
		const skip = new Set([portAskKey({ id: 'runner-stat:r-1', timestamp: 1000 })]);
		const filtered = await fetchPortAsks('tok', skip);
		expect(filtered.map((item) => item.id)).toEqual(['team:t-1', 'hermes:h-1']);
	});

	it('returns an empty list gracefully when inbox fails or token is empty', async () => {
		expect(await fetchPortAsks('')).toEqual([]);
		hermes.getTaskInbox.mockRejectedValue(new Error('offline'));
		expect(await fetchPortAsks('tok')).toEqual([]);
	});
});
