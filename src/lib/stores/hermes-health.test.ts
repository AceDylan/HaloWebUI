import { afterEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

const mocks = vi.hoisted(() => ({ toast: { warning: vi.fn() } }));
vi.mock('svelte-sonner', () => ({ toast: mocks.toast }));
vi.mock('$lib/apis/hermes', () => ({ getHermesHealth: vi.fn() }));

const {
	createHermesHealth,
	hermesHealthTitle,
	noticeHermesDownOnSend,
	HERMES_DOWN_SEND_NOTICE,
	HERMES_HEALTH_POLL_MS
} = await import('./hermes-health');

type Listener = () => void;

const fakeEnv = (states: Array<'ok' | 'degraded' | 'down' | Error>) => {
	let clock = 0;
	const timers = new Map<number, { fn: () => void; ms: number }>();
	let nextTimer = 1;
	const listeners = {
		doc: new Map<string, Set<Listener>>(),
		win: new Map<string, Set<Listener>>()
	};
	const target = (bag: Map<string, Set<Listener>>) => ({
		addEventListener: (type: string, fn: Listener) => {
			if (!bag.has(type)) bag.set(type, new Set());
			bag.get(type)!.add(fn);
		},
		removeEventListener: (type: string, fn: Listener) => bag.get(type)?.delete(fn)
	});
	const doc = { ...target(listeners.doc), visibilityState: 'visible' };
	const fetchState = vi.fn(async () => {
		const next = states.length > 1 ? states.shift()! : states[0];
		if (next instanceof Error) throw next;
		return next;
	});
	const env = {
		fetchState,
		doc,
		win: target(listeners.win),
		setInterval: (fn: () => void, ms: number) => {
			const id = nextTimer++;
			timers.set(id, { fn, ms });
			return id;
		},
		clearInterval: (id: unknown) => void timers.delete(id as number),
		now: () => clock
	};
	return {
		env,
		fetchState,
		timers,
		listenerCount: () =>
			[...listeners.doc.values(), ...listeners.win.values()].reduce((n, set) => n + set.size, 0),
		advance: (ms: number) => (clock += ms),
		tick: () => [...timers.values()].forEach((t) => t.fn()),
		setVisible: (visible: boolean) => {
			doc.visibilityState = visible ? 'visible' : 'hidden';
			listeners.doc.get('visibilitychange')?.forEach((fn) => fn());
		},
		focus: () => listeners.win.get('focus')?.forEach((fn) => fn())
	};
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
	mocks.toast.warning.mockReset();
});

describe('Hermes gateway health store', () => {
	it('does not ask anything until something shows it', async () => {
		const fake = fakeEnv(['ok']);
		createHermesHealth(fake.env);
		await settle();
		expect(fake.fetchState).not.toHaveBeenCalled();
		expect(fake.timers.size).toBe(0);
	});

	it('asks once on subscribing, then every 60 s while visible, and stops when nobody shows it', async () => {
		const fake = fakeEnv(['ok', 'down', 'degraded']);
		const health = createHermesHealth(fake.env);
		const seen: string[] = [];
		const stop = health.subscribe((state) => seen.push(state));
		await settle();
		expect(fake.fetchState).toHaveBeenCalledTimes(1);
		expect([...fake.timers.values()].map((t) => t.ms)).toEqual([HERMES_HEALTH_POLL_MS]);

		fake.advance(HERMES_HEALTH_POLL_MS);
		fake.tick();
		await settle();
		fake.advance(HERMES_HEALTH_POLL_MS);
		fake.tick();
		await settle();
		expect(fake.fetchState).toHaveBeenCalledTimes(3);
		expect(seen).toEqual(['unknown', 'ok', 'down', 'degraded']);

		stop();
		expect(fake.timers.size).toBe(0);
		expect(fake.listenerCount()).toBe(0);
	});

	it('stops polling while the page is hidden and asks again when it comes back', async () => {
		const fake = fakeEnv(['ok', 'down']);
		const health = createHermesHealth(fake.env);
		const stop = health.subscribe(() => {});
		await settle();
		expect(fake.fetchState).toHaveBeenCalledTimes(1);

		fake.setVisible(false);
		expect(fake.timers.size).toBe(0);

		fake.advance(5 * 60_000);
		fake.setVisible(true);
		await settle();
		expect(fake.fetchState).toHaveBeenCalledTimes(2);
		expect(get(health)).toBe('down');
		expect(fake.timers.size).toBe(1);
		stop();
	});

	it('does not repeat a check made seconds ago when the window regains focus', async () => {
		const fake = fakeEnv(['ok']);
		const health = createHermesHealth(fake.env);
		const stop = health.subscribe(() => {});
		await settle();
		fake.advance(3_000);
		fake.focus();
		await settle();
		expect(fake.fetchState).toHaveBeenCalledTimes(1);
		fake.advance(20_000);
		fake.focus();
		await settle();
		expect(fake.fetchState).toHaveBeenCalledTimes(2);
		// focus never starts a second timer
		expect(fake.timers.size).toBe(1);
		stop();
	});

	it('keeps the last known state when HaloWebUI itself does not answer', async () => {
		const fake = fakeEnv(['down', new Error('offline')]);
		const health = createHermesHealth(fake.env);
		const stop = health.subscribe(() => {});
		await settle();
		expect(health.current()).toBe('down');
		fake.advance(HERMES_HEALTH_POLL_MS);
		fake.tick();
		await settle();
		expect(fake.fetchState).toHaveBeenCalledTimes(2);
		expect(health.current()).toBe('down');
		stop();
	});
});

describe('sending while the gateway is down', () => {
	it('shows a notice that does not hold the message back, only when down', async () => {
		const fake = fakeEnv(['ok']);
		const health = createHermesHealth(fake.env);
		expect(noticeHermesDownOnSend(health)).toBe(false);
		await health.check(true);
		expect(noticeHermesDownOnSend(health)).toBe(false);
		expect(mocks.toast.warning).not.toHaveBeenCalled();

		const down = fakeEnv(['down']);
		const downHealth = createHermesHealth(down.env);
		await downHealth.check(true);
		expect(noticeHermesDownOnSend(downHealth)).toBe(true);
		expect(mocks.toast.warning).toHaveBeenCalledWith(HERMES_DOWN_SEND_NOTICE, {
			id: 'hermes-down-on-send'
		});
		expect(HERMES_DOWN_SEND_NOTICE).toBe('Hermes 网关暂时连不上，消息会自动重试约 1 分钟');
	});

	it('has words for the states worth a dot and none for the rest', () => {
		expect(hermesHealthTitle('down')).toContain('连不上');
		expect(hermesHealthTitle('degraded')).toContain('降级');
		expect(hermesHealthTitle('ok')).toBe('');
		expect(hermesHealthTitle('unknown')).toBe('');
	});
});
