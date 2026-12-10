/** The server stopped the local workflow, not necessarily the upstream model provider. */
export type ModeStopReceipt = {
	stopped: boolean;
	stop_state: 'stopped' | 'ended' | 'accepted' | 'unconfirmed';
};

export function stopNotice(receipt: Partial<ModeStopReceipt> & { running?: boolean }, status?: string) {
	if (receipt.running === false && receipt.stopped === true && status === 'stopped' && (!receipt.stop_state || receipt.stop_state === 'stopped'))
		return { pending: false, stopped: true, message: '已停止' };
	if (receipt.running === false && (status === 'done' || status === 'error'))
		return { pending: false, stopped: false, message: '任务已结束，无需停止' };
	return {
		pending: true,
		stopped: false,
		message: receipt.stop_state === 'accepted' ? '已请求停止，等待任务结束' : '尚未确认停止，正在核对状态'
	};
}
