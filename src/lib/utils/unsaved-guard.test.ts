import { describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({ beforeNavigate: vi.fn() }));
const { handleLeave, UNSAVED_MESSAGE } = await import('./unsaved-guard');

const nav = (type = 'link') => ({ type, cancel: vi.fn() });

describe('unsaved changes guard', () => {
	it('lets any navigation go when nothing is unsaved, without asking', () => {
		const ask = vi.fn();
		const n = nav();
		expect(handleLeave(n, false, ask)).toBe('go');
		expect(ask).not.toHaveBeenCalled();
		expect(n.cancel).not.toHaveBeenCalled();
	});

	it('asks before an in-app navigation and stays when the answer is no', () => {
		const stay = nav('goto');
		expect(handleLeave(stay, true, () => false)).toBe('cancel');
		expect(stay.cancel).toHaveBeenCalledOnce();
		const ask = vi.fn(() => true);
		const go = nav('popstate');
		expect(handleLeave(go, true, ask)).toBe('go');
		expect(ask).toHaveBeenCalledWith(UNSAVED_MESSAGE);
		expect(go.cancel).not.toHaveBeenCalled();
	});

	it('hands closing or reloading the tab to the browser prompt', () => {
		const ask = vi.fn();
		const leave = nav('leave');
		expect(handleLeave(leave, true, ask)).toBe('cancel');
		expect(leave.cancel).toHaveBeenCalledOnce();
		expect(ask).not.toHaveBeenCalled();
	});
});
