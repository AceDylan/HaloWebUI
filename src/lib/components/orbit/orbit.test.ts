import { expect, it } from 'vitest';
import { settle, catchIndex, shuffle } from './orbit';
it('counts first success once across continuation and refresh', () => {
	const run = {
		run_id: 'one',
		parent_run: '',
		status: 'success',
		started_at: 1,
		agent: 'officlaude'
	};
	const rows = [
		{ ...run, run_id: 'two', parent_run: 'one', started_at: 2, agent: 'codex' },
		run,
		{ ...run, run_id: 'three', status: 'error' }
	];
	expect(settle(settle({}, rows), rows)).toEqual({ one: [0, 1] });
	expect(settle({}, [rows[0]])).toEqual({ one: [1, 2] });
});
it('can land every species and preserves the deck', () => {
	expect([0, 0.27, 0.5, 0.68, 0.82, 0.91, 0.96, 0.999].map(catchIndex)).toEqual([
		0, 1, 2, 3, 4, 5, 6, 7
	]);
	const deck = [1, 2, 1, 2];
	expect(shuffle(deck).sort()).toEqual([1, 1, 2, 2]);
	expect(deck[1]).toBe(2);
});
