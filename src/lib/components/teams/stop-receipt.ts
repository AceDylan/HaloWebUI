import type { TeamControlResult } from '$lib/apis/teams';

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
