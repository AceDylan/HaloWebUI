// An explicit cancellation is not an acknowledgement. Keep its ID per tab/account,
// including after reload; restoring the record only reads the original job.
import { get, writable } from 'svelte/store';
import { cancelStudioPrep, getStudioPrep, type StudioPrepKind } from '$lib/apis/studio-prep';

type Receipt = { id: string; original: string; memoryOnly?: boolean };
// `stalled`: the automatic checks are over without an answer; only then is there anything to decide
type State = Receipt & { busy: boolean; missing: boolean; stalled: boolean; message: string };
// A cancelled job ends a moment after the server accepts the cancel
export const cancelRechecks = { times: 5, ms: 1500 };
const valid = (value: unknown): value is Receipt => {
	const v = value as Receipt;
	return typeof v?.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v.id) && typeof v.original === 'string';
};
const waiting = (r: Receipt): State => ({ ...r, busy: false, missing: false, stalled: false, message: '取消待确认，原增强可能仍在运行。' });

const bounded = async <T>(request: (signal: AbortSignal) => Promise<T>) => {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 12000);
	try { return await request(controller.signal); } finally { clearTimeout(timer); }
};

export const createStudioCancel = (kind: StudioPrepKind, owner: () => string, token: () => string,
	onFinish: (message: string) => void) => {
	const state = writable<State | null>(null);
	let rechecks = 0;
	const unanswered = (next: State) => {
		const again = !next.missing && rechecks < cancelRechecks.times;
		state.set({ ...next, stalled: !again });
		if (!again) return;
		rechecks++;
		setTimeout(() => { if (get(state)?.id === next.id) void check(); }, cancelRechecks.ms);
	};
	const key = (user: string) => 'halo.studio.cancel.v1:' + kind + ':' + user;
	const read = (user: string): Receipt | null => {
		try {
			const saved = JSON.parse(sessionStorage.getItem(key(user)) ?? 'null');
			return valid(saved) ? saved : null;
		} catch { return null; }
	};
	const finish = (user: string, id: string, message: string) => {
		try { if (read(user)?.id === id) sessionStorage.removeItem(key(user)); } catch { /* private mode */ }
		state.set(null);
		onFinish(message);
	};
	const check = async (send = false) => {
		const receipt = get(state), user = owner();
		if (!receipt || receipt.busy || !user) return;
		state.set({ ...receipt, busy: true });
		const current = () => owner() === user && get(state)?.id === receipt.id;
		// A positive terminal response is authoritative; a timeout, running acknowledgement
		// or absent response is not. On the latter paths do one read of this exact job.
		const accept = (job: Awaited<ReturnType<typeof getStudioPrep>>) => {
			if (!job || job.id !== receipt.id || job.kind !== kind) return false;
			if (job.status === 'cancelled' || job.status === 'done' || job.status === 'error') {
				finish(user, receipt.id, job.status === 'cancelled' ? '已确认原增强已取消。' + (job.run ? '之前交给精答或讨论的独立任务请到对应页面查看。' : '')
					: job.status === 'done' ? '原增强在取消前已完成，未覆盖草稿，也未开始制作。'
					: '已确认原增强失败，没有开始制作。');
				return true;
			}
			return false;
		};
		if (send) {
			try {
				const response = await bounded(signal => cancelStudioPrep(token(), receipt.id, signal));
				if (!current() || accept(response)) return;
			} catch { /* read back after a lost response */ }
		}
		if (!current()) return;
		try {
			const job = await bounded(signal => getStudioPrep(token(), receipt.id, signal));
			if (!current() || accept(job)) return;
			unanswered({ ...waiting(receipt), message: job?.id === receipt.id && job.kind === kind && job.status === 'running'
				? '服务端仍显示增强在运行，尚未确认取消。' : '暂时无法确认原增强状态。' });
		} catch (error) {
			if (!current()) return;
			const missing = (error as { status?: number })?.status === 404;
			unanswered({ ...waiting(receipt), missing, message: missing ? '服务端找不到原增强，无法确认它是否已取消。'
				: '暂时读不到原增强；不会另开任务。请检查网络或登录状态后再查。' });
		}
	};
	return { subscribe: state.subscribe, check,
		restore() {
			const user = owner(), saved = user && read(user);
			if (!saved) return null;
			rechecks = 0;
			state.set(waiting(saved));
			void check(); // never re-POST on reload
			return saved;
		},
		begin(id: string, original: string) {
			const user = owner(), r: Receipt = { id, original };
			if (!user || !valid(r) || get(state)) return;
			try { sessionStorage.setItem(key(user), JSON.stringify(r)); } catch { r.memoryOnly = true; }
			state.set(waiting(r));
			rechecks = 0;
			void check(true);
		},
		/** Never leave the studio locked behind a job nobody can answer for. */
		forget() {
			const s = get(state), user = owner();
			if (s?.stalled && !s.busy && user) finish(user, s.id, '不再等待原增强；它如果还在运行，结果不会写进草稿。');
		}
	};
};
