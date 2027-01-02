import { describe, expect, it } from 'vitest';
import { ENOUGH, kindOf, settleBout, spoken, verdictOf, type Bout } from './arena';
import { keepPick } from './blind';
import { QUIZ_COINS } from './perk';
import { emptySave, num } from './save';

const bout = (id: string, question = '写个 python 脚本'): Bout => ({
	id, question, kind: kindOf(question),
	sides: [{ model: 'm1', label: '甲家', text: 'a' }, { model: 'm2', label: '乙家', text: 'b' }]
});
const names = new Map([['m1', '甲家'], ['m2', '乙家']]);

describe('真题擂台', () => {
	it('tells the kind of a question and reads an answer without its thinking', () => {
		expect([kindOf('帮我看下这段 SQL 为什么慢'), kindOf('把这句翻译成英文'), kindOf('冬至为什么吃饺子')]).toEqual(['code', 'write', 'ask']);
		expect(spoken({ choices: [{ message: { content: '<details type="reasoning">想</details>\n答案' } }] })).toBe('答案');
		expect(spoken(null)).toBe('');
	});

	it('counts a bout once, by its kind, and names a favourite only when it is clear', () => {
		const s = emptySave();
		expect(settleBout(s, bout('b1'), 'm1')).toBe(QUIZ_COINS);
		expect(settleBout(s, bout('b1'), 'm2')).toBe(0);
		// ChatBlindBar keeps the same bout among all blind picks, with the names
		expect(keepPick(s, 'd', 'b1', ['m1', 'm2'], 'm1', names)).toBe(true);
		expect(num(s, 'quiz.code')).toBe(1);
		expect(verdictOf(s, 'code')).toBeNull();
		for (let i = 2; i <= ENOUGH.bouts; i++) settleBout(s, bout(`b${i}`), i === 2 ? 'm2' : 'm1');
		expect(verdictOf(s, 'code')).toMatchObject({ name: '甲家', won: ENOUGH.won, bouts: ENOUGH.bouts });
		expect(verdictOf(s, 'ask')).toBeNull();
	});
});
