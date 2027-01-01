// The starcore console, mounted: the head (sigil, eyebrow with the record id, title, status, facts,
// the way to the other entry), the rail, the read-outs that have a value, the body, the controls and
// the foot; folded, only the head and the rail's summary; and the scan line only when it sees the run
// finish (never for a run already finished when it opens).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

let app: any;
let target: any;
const tick = () => new Promise((r) => setTimeout(r, 0));

const mount = async (props: Record<string, unknown>) => {
	const { default: Host } = await import('$lib/test-support/RunConsoleHost.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Host({ target, props });
};
const text = (sel: string) => (target.querySelector(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim();

afterEach(() => {
	app?.$destroy();
	app = null;
	target?.remove();
});

const steps = [
	{ key: 'route', label: '理解问题', state: 'done' },
	{ key: 'answer', label: '作答', state: 'active' },
	{ key: 'report', label: '发回对话', state: 'pending' }
];
const telemetry = [
	{ key: 'stage', label: '阶段', value: '作答', lamp: 'moving', valueAttrs: { 'data-stage': true } },
	{ key: 'now', label: '当前动作', value: '合同审查 在回答', wide: true, live: true },
	{ key: 'sources', label: '来源', value: '' },
	{ key: 'clock', label: '已用', value: '12s', num: true, attrs: { 'data-clock': true } }
];

describe('RunConsole', () => {
	it('lays out the head, the rail, the read-outs with a value, the body, the controls and the foot', async () => {
		await mount({ steps, telemetry, live: true, tone: 'moving' });
		const root = target.querySelector('[data-host-console]');
		// the shell the other chat cards share, in the mode's hue
		expect(root.className).toContain('wb-shell');
		expect(root.getAttribute('data-wb-kind')).toBe('answer');
		expect(root.getAttribute('data-sc-live')).toBe('true');
		expect(text('[data-sc-eyebrow]')).toBe('ANSWER · #f515e9 · 追问 1 · 3 分钟前');
		expect(target.querySelector('[data-sc-sigil]').getAttribute('data-state')).toBe('live');
		expect(text('.sc-title')).toBe('押金多久退？');
		expect(text('[data-host-status]')).toBe('回答中');
		expect(text('[data-host-facts]')).toBe('精答 · 合同审查');
		expect(target.querySelector('.sc-aside [data-host-open]')).toBeTruthy();
		expect(target.querySelector('[data-host-stage]').getAttribute('data-live')).toBe('true');
		expect([...target.querySelectorAll('[data-step]')].map((li: any) => li.getAttribute('data-state'))).toEqual(['done', 'active', 'pending']);
		// only read-outs with a value; the hooks land on the cell or on the value
		expect([...target.querySelectorAll('[data-cell]')].map((c: any) => c.getAttribute('data-cell'))).toEqual(['stage', 'now', 'clock']);
		expect(text('[data-stage]')).toBe('作答');
		expect(text('[data-clock]')).toBe('已用 12s');
		expect(target.querySelector('[data-cell="now"]').getAttribute('data-wide')).toBe('true');
		expect(target.querySelector('[data-cell="clock"]').getAttribute('data-num')).toBe('true');
		expect(target.querySelector('[data-cell="stage"] .sc-lamp').getAttribute('data-tone')).toBe('moving');
		expect(text('[data-host-body]')).toBe('正在写的回答');
		expect(target.querySelector('[data-sc-actions] [data-host-stop]')).toBeTruthy();
		expect(text('[data-host-foot]')).toBe('回答已写好');
		expect(target.querySelector('[data-sc-scan]')).toBeFalsy();
	});

	it('plays the scan line when it sees the run finish, and not for one finished before it opened', async () => {
		await mount({ steps, telemetry, live: true, tone: 'moving' });
		app.$set({ live: false, tone: 'arriving' });
		await tick();
		expect(target.querySelector('[data-sc-scan]')).toBeTruthy();
		expect(target.querySelector('[data-sc-sigil]').getAttribute('data-state')).toBe('done');
		await new Promise((r) => setTimeout(r, 1000));
		expect(target.querySelector('[data-sc-scan]')).toBeFalsy();
		// arriving → delivered is not a second finish
		app.$set({ tone: 'done' });
		await tick();
		expect(target.querySelector('[data-sc-scan]')).toBeFalsy();
		app.$destroy();
		target.remove();

		await mount({ steps, telemetry: [], live: false, tone: 'done' });
		await tick();
		expect(target.querySelector('[data-sc-scan]')).toBeFalsy();
		app.$set({ tone: 'done' });
		await tick();
		expect(target.querySelector('[data-sc-scan]')).toBeFalsy();
	});

	it('folded: the head and the rail summary only; failed: the sigil says so', async () => {
		await mount({ steps, telemetry, compact: true, tone: 'attention', variant: 'page' });
		const root = target.querySelector('[data-host-console]');
		expect(root.getAttribute('data-sc-compact')).toBe('true');
		expect(root.getAttribute('data-sc-variant')).toBe('page');
		expect(target.querySelector('.sc-rail').getAttribute('data-dense')).toBe('true');
		expect(target.querySelector('[data-cell]')).toBeFalsy();
		expect(target.querySelector('[data-host-body]')).toBeFalsy();
		expect(target.querySelector('[data-host-stop]')).toBeFalsy();
		expect(target.querySelector('[data-host-status]')).toBeTruthy();
		expect(target.querySelector('[data-sc-sigil]').getAttribute('data-state')).toBe('failed');
	});

	it('is a fight while it runs, by the models at work, and shows the last foe fall before it makes room', async () => {
		const { user } = await import('$lib/stores');
		user.set({ id: 'u1', role: 'user' } as never);
		try {
			await mount({ steps, telemetry, live: true, tone: 'moving', cast: [{ model: 'gpt-chat', name: '调度' }, { model: 'claude-chat', name: '合同审查', on: true }] });
			const scene = () => target.querySelector('[data-halo-battle]');
			// loaded when it is needed: its first compile takes a while on a busy machine
			await vi.waitFor(() => expect(scene()).toBeTruthy(), 45_000);
			expect(scene().getAttribute('data-battle-style')).toBe('deep');
			expect([...target.querySelectorAll('.party img')].map((img: Element) => img.getAttribute('src'))).toEqual(['/static/port/hero-gpt-0.webp', '/static/port/hero-claude-0.webp']);
			expect(target.querySelector('.party .is-on').textContent).toContain('合同审查');
			app.$set({ live: false, tone: 'done', steps: steps.map((step) => ({ ...step, state: 'done' })) });
			await tick();
			expect(scene().getAttribute('data-mood')).toBe('won');
			// whoever does not see the picture has the rail all along
			expect(target.querySelectorAll('[data-step]')).toHaveLength(3);
			await vi.waitFor(() => expect(scene()).toBeFalsy(), 8000);
		} finally {
			user.set(undefined as never);
		}
	});
});
