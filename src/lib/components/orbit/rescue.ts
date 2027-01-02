/** 物流救船: a 定时任务 that did not go through is a ship lying halfway. Sent once more by one's own
 * press, it is home when the next run went well; only then the rescue is paid. */
import type { HermesJob, OrbitSave } from '$lib/apis/hermes';
import { scheduleOutcomes } from '$lib/components/workspace/schedule-outcomes';
import { FLEET_COINS, takePerk } from './perk';
import { change, num } from './save';
import { syncedRows } from './synced';

interface Sent {
	/** ms */
	at: number;
	/** its last run when it was sent: another one since then is the answer */
	last: string;
	name: string;
}
/** An answer that has not come after so long belongs to the schedule, not to the rescue. */
const WAIT = 3 * 86400_000;
const { read, write } = syncedRows<Sent>('cargo.rescue', 'halo.orbit.rescue.v1', 12, (row) => row.at);

export const noteRescue = (job: HermesJob, now = Date.now()) => write({ ...read(), [job.id]: { at: now, last: job.last_run_at ?? '', name: job.name } });
export const rescuing = (id: string, now = Date.now()) => {
	const row = read()[id];
	return !!row && now - row.at < WAIT;
};

export interface RescueNews {
	name: string;
	ok: boolean;
	coins: number;
	error: string;
}
/** What became of the ships that were sent: read with every list of tasks. To be called with the save open. */
export function settleRescues(jobs: readonly HermesJob[], now = Date.now()): RescueNews[] {
	const rows = read();
	const news: RescueNews[] = [];
	const left: typeof rows = {};
	for (const [id, row] of Object.entries(rows)) {
		const job = jobs.find((one) => one.id === id);
		if (!job || now - row.at > WAIT) continue;
		if (job.state === 'running' || (job.last_run_at ?? '') === row.last) {
			left[id] = row;
			continue;
		}
		const o = scheduleOutcomes(job);
		// neither well nor badly as far as one can tell: no news yet
		if (o.execution === 'unknown' && o.delivery !== 'failed') {
			left[id] = row;
			continue;
		}
		const ok = o.execution === 'ok' && o.delivery !== 'failed';
		let coins = 0;
		if (ok) change((s) => (coins = takePerk(s, 'fleet', `${id}:${row.last}`, FLEET_COINS)));
		news.push({ name: job.name || row.name, ok, coins, error: ok ? '' : o.executionError || o.deliveryError });
	}
	if (Object.keys(left).length !== Object.keys(rows).length) write(left);
	return news;
}
export const rescueText = (one: RescueNews) =>
	one.ok ? `「${one.name}」救回来了${one.coins ? `，救援奖 +${one.coins} 星币` : ''}` : `「${one.name}」又没跑成${one.error ? `：${one.error.slice(0, 80)}` : ''}`;
export const rescuedCount = (s: OrbitSave) => num(s, 'perk.fleet');
