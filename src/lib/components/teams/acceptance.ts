import type { Acceptance, AcceptanceItem } from '$lib/apis/teams';

/** The lead's acceptance in words, for the chips, the read-outs and the list (AcceptanceReport). */

export const RESULT_WORD: Record<AcceptanceItem['result'], string> = {
	pass: '通过',
	fail: '失败',
	unverified: '未验证'
};

const VERDICT_WORD: Record<string, string> = { met: '目标已达成', partial: '部分达成', unmet: '没有达成' };

export const acceptanceItems = (a?: Acceptance | null): AcceptanceItem[] =>
	a?.status === 'ready' ? (a.items ?? []) : [];

/** 「3/5 项通过」 with a line per requirement; the older check only counted what was missing. */
export const acceptanceCount = (a?: Acceptance | null): string => {
	const items = acceptanceItems(a);
	if (items.length) return `${items.filter((i) => i.result === 'pass').length}/${items.length} 项通过`;
	return a?.status === 'ready' && a.gaps?.length ? `${a.gaps.length} 处缺口` : '';
};

/** What did not pass and will not be checked by itself later. */
export const acceptanceOpen = (a?: Acceptance | null): AcceptanceItem[] =>
	acceptanceItems(a).filter((i) => i.result !== 'pass' && !i.online && i.grade !== 'after_release');

/** Those, as words to the lead (components/teams/LeadDesk.svelte). */
export const openItemsText = (a?: Acceptance | null): string => {
	const open = acceptanceOpen(a);
	return open.length ? ['请接着补齐验收里还没过的几项：', ...open.map((i, n) => `${n + 1}. ${i.title}`)].join('\n') : '';
};

export const acceptanceVerdict = (a?: Acceptance | null): string => VERDICT_WORD[a?.verdict ?? ''] ?? '已验收';

/** What follows from a requirement that did not pass. */
export const gradeNote = (item: AcceptanceItem): string => {
	if (item.online) return '上线后核验';
	switch (item.grade) {
		case 'missing':
			return '没做到';
		case 'unverified':
			return '关键要求';
		case 'after_release':
			return '上线后自动核验';
		case 'minor':
			return '不影响发布';
		default:
			return '';
	}
};

/** The checks after the release that are still to come or under way: the page keeps reading. */
export const onlineCheckPending = (
	a: Acceptance | null | undefined,
	deploy: { status?: string; finished_at?: number | null } | null | undefined,
	now = Date.now() / 1000
): boolean => {
	if (a?.online?.status === 'running') return true;
	return (
		deploy?.status === 'succeeded' &&
		!a?.online &&
		now - Number(deploy.finished_at ?? 0) < 300 &&
		acceptanceItems(a).some((i) => i.grade === 'after_release')
	);
};
