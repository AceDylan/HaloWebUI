import { describe, expect, it } from 'vitest';
import type { Acceptance, AcceptanceItem } from '$lib/apis/teams';
import { acceptanceCount, acceptanceItems, gradeNote, onlineCheckPending } from './acceptance';

const pass: AcceptanceItem = { title: '导出按钮', result: 'pass' };
const fail: AcceptanceItem = { title: '导出成 PDF', result: 'fail', grade: 'missing' };
const live: AcceptanceItem = { title: '线上能打开', result: 'unverified', grade: 'after_release' };
const ready = (over: Partial<Acceptance> = {}): Acceptance => ({ status: 'ready', verdict: 'partial', ...over });

describe('the acceptance in words', () => {
	it('counts the requirements that passed; the older check only its gaps', () => {
		expect(acceptanceCount(ready({ items: [pass, fail, live] }))).toBe('1/3 项通过');
		expect(acceptanceCount(ready({ gaps: [{ title: 'a', detail: '' }] }))).toBe('1 处缺口');
		expect(acceptanceCount(ready())).toBe('');
		expect(acceptanceCount(null)).toBe('');
		expect(acceptanceItems({ status: 'checking', items: [pass] })).toEqual([]);
	});

	it('says what follows from a requirement that did not pass', () => {
		expect([pass, fail, live].map(gradeNote)).toEqual(['', '没做到', '上线后自动核验']);
		expect(gradeNote({ ...live, grade: 'minor', online: true })).toBe('上线后核验');
	});

	it('keeps reading while the look at the live service is to come or under way', () => {
		const a = ready({ items: [pass, live] });
		const shipped = { status: 'succeeded', finished_at: 1000 };
		expect(onlineCheckPending(a, shipped, 1060)).toBe(true);
		expect(onlineCheckPending(a, shipped, 1000 + 3600)).toBe(false);
		expect(onlineCheckPending(a, { status: 'running' }, 1060)).toBe(false);
		expect(onlineCheckPending(ready({ items: [pass] }), shipped, 1060)).toBe(false);
		expect(onlineCheckPending({ ...a, online: { status: 'running' } }, shipped, 9999)).toBe(true);
		expect(onlineCheckPending({ ...a, online: { status: 'done' } }, shipped, 1060)).toBe(false);
	});
});
