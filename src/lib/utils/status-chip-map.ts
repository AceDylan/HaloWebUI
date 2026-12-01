/**
 * Hand-written status pills that now use the teams' StatusChip (one colour per state across the
 * app): the task inbox's rows and the 自动 routing card. Each maps its own state to a StatusChip
 * status (teams/model.ts SUB_STATUS_TONE): running → run (pulsing sky), waiting on you → user
 * (amber), failed → fail (red), stopped → stop, done → done (green check), else idle (grey).
 */
export const inboxChipStatus = (item: {
	bucket?: string | null;
	unread?: boolean;
	status?: string | null;
}): string => {
	if (item.bucket === 'attention') return 'waiting_user';
	if (item.bucket === 'running') return 'running';
	if (item.status === 'failed') return 'failed';
	if (item.status === 'stopped') return 'stopped';
	if (item.unread) return 'done';
	return 'idle';
};

export const autoRouteChipStatus = (
	row: { status?: string | null; blocked?: unknown } | null | undefined
): string => {
	if (!row) return 'running';
	if (row.blocked) return 'waiting_user';
	if (row.status === 'error' || row.status === 'interrupted') return 'failed';
	if (row.status === 'dispatched') return 'done';
	return 'running';
};
