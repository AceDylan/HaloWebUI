import { describe, expect, it } from 'vitest';
import { trackShiftKey } from './shift-key';

describe('trackShiftKey', () => {
	it('follows Shift, lets go on blur, and removes every listener it added', () => {
		const target = new EventTarget();
		const states: boolean[] = [];
		const stop = trackShiftKey((down) => states.push(down), target as any);
		const key = (type: string, key: string) =>
			target.dispatchEvent(Object.assign(new Event(type), { key }));
		key('keydown', 'Shift');
		key('keydown', 'a');
		key('keyup', 'Shift');
		key('keydown', 'Shift');
		target.dispatchEvent(new Event('blur'));
		expect(states).toEqual([true, false, true, false]);
		stop();
		key('keydown', 'Shift');
		target.dispatchEvent(new Event('blur'));
		expect(states).toHaveLength(4);
	});
});
