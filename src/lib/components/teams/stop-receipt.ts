import type { TeamControlResult } from '$lib/apis/teams';

/** What 「接着做」 did: what goes on, and what still waits for the user as it did before the stop. */
export const continuedSaid = (result: TeamControlResult): string => {
	if (!result.changed) return '它已经在做了';
	const goes = result.continued?.length
		? `${result.continued.join('、')} 从停下的地方继续`
		: '接着做了，做完的保留';
	return result.waiting?.length ? `${goes}；${result.waiting.join('、')} 还等你处理` : goes;
};

/** A stopped board is a dispatch barrier, not a process receipt (including older plugins). */
export const teamStopNotice = (result: TeamControlResult): { verified: boolean; text: string } =>
	result.state === 'stopped' && result.stop_confirmed === true
		? {
				verified: true,
				text: result.terminal_tasks?.length
					? '已停止派发；部分成员已自行结束，其余成员已确认停止'
					: '已停止派发，成员任务均已确认不再运行'
			}
		: { verified: false, text: '尚未确认成员已停止，请核对回执后重试' };
