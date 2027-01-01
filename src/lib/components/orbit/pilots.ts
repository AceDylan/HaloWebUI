/** Who flies, and which reports bring a crate. Apart from the games' data: every chat page loads it. */
export function pilotOf(agent: string): number {
	const a = (agent || '').toLowerCase();
	return a.includes('claude') ? 0 : a.includes('codex') ? 1 : a.includes('agy') ? 2 : -1;
}

/** Crates lie under reports, and are marked one by one when opened, since this moment (seconds). */
export const CRATES_FROM = Date.UTC(2027, 0, 1, 1) / 1000;
const REPORT_DAYS = 3;

/** Under which reports a crate stands: those of the last days, none from before there were any. */
export const reportHasCrate = (agent: string, at: number, now = Date.now() / 1000) =>
	pilotOf(agent) >= 0 && at > Math.max(CRATES_FROM, now - REPORT_DAYS * 86400);
