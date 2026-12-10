// Same citation mapping for manual note exports and editable cross-mode drafts.
import type { DiscussAsk, ResearchSource, VaultNote } from '$lib/apis/discussions';
import type { AnswerRun } from '$lib/apis/answers';
import type { ArchiveEvidence } from '$lib/apis/vault';
import { HANDOFF_CONTEXT_MAX, HANDOFF_TEXT_MAX, teamBackgroundHeading, type HandoffOrigin } from '$lib/utils/handoff';
import { vaultVerificationLabel } from '$lib/utils/vault-verification';

const short = (text: string, max: number) =>
	text.length <= max ? text : text.slice(0, Math.max(0, max - 1)).trimEnd() + '…';
const isControl = (ch: string) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f;
const oneLine = (text: string) =>
	Array.from(text, (ch) => (isControl(ch) ? ' ' : ch)).join('').replace(/\s+/g, ' ').trim();

function sourceUrl(value: string): string | null {
	if (typeof value !== 'string' || value.length > 2048 || !/^https?:\/\//i.test(value)
		|| /[\s<>"`\\]/u.test(value) || Array.from(value).some(isControl)) return null;
	try {
		const u = new URL(value);
		return u.hostname && !u.username && !u.password ? value : null;
	} catch {
		return null;
	}
}

function safeNotePath(p: string, literal: boolean) {
	return typeof p === 'string' && p.length <= 1024 && p.endsWith('.md') && !Array.from(p).some(isControl)
		&& (literal ? !/[\\:]/.test(p) : !/[\\:|`<>#^[\]]/.test(p)) && !p.split('/').some((s) => !s || s === '..' || s === '.');
}

export function citationEvidence(body: string, sources: ResearchSource[] = [], notes: VaultNote[] = [], target: 'bounded-draft' | 'markdown-export' = 'bounded-draft'): ArchiveEvidence {
	// A portable Markdown export prints paths as literal code spans, not editable Hub/wiki links.
	const literal = target === 'markdown-export';
	const prose = body.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).filter((_, i) => i % 2 === 0).join('\n');
	const refs = new Set(Array.from(prose.matchAll(/(?<![\\[])\[(\d{1,2})\](?![(:\]])/g), (m) => Number(m[1])));
	const evidence: ArchiveEvidence = { web: [], notes: [], background: [], omitted: false };
	for (const match of prose.matchAll(/(?<![\\])\[(?:\[(\d{1,2})\]|(\d{1,2}))\]\((https?:\/\/[^\s)]+)(?:\s+"[^"\n]*")?\)/gi)) {
		const n = Number(match[1] ?? match[2]);
		if (sources.some((s) => s.n === n && s.url === match[3])) refs.add(n);
		else evidence.omitted = true;
	}
	// A titled Markdown link can cite a numbered research row, but only if the
	// exact URL has one original number. Never assign a number to a model's own URL.
	for (const m of prose.matchAll(/(?<![!\\[])\[([^\][\n]+)\]\((https?:\/\/[^\s)]+)(?:\s+"[^"\n]*")?\)/gi)) {
		if (/^\d+$/.test(m[1])) continue;
		const hits = sources.filter((s) => s.url === m[2]);
		if (hits.length && hits.every((s) => s.n === hits[0].n)) refs.add(hits[0].n);
		else evidence.omitted = true;
	}
	for (const n of refs) {
		const matches = sources.filter((s) => s.n === n);
		const source = matches[0];
		const url = source && sourceUrl(source.url);
		if (!url || n < 1 || matches.some((s) => s.url !== url) || evidence.web.length >= 32) {
			evidence.omitted = true;
			continue;
		}
		evidence.web.push({ n, title: short(oneLine(source.title || ''), 120), url });
	}
	// Keep a bounded list of other research candidates, never label them cited.
	for (const s of sources) {
		const url = sourceUrl(s.url);
		if (!url || refs.has(s.n) || evidence.web.some((w) => w.url === url) || evidence.background.some((w) => w.url === url)) continue;
		evidence.background.push({ title: short(oneLine(s.title || ''), 120), url });
		if (evidence.background.length === 12) break;
	}
	for (const title of new Set(notes.map((n) => n.title))) {
		if (!title || !prose.includes(`《${title}》`)) continue;
		const matches = notes.filter((n) => n.title === title);
		const n = matches[0];
		if (!safeNotePath(n.path, literal) || matches.some((m) => m.path !== n.path) || evidence.notes.length >= 24) {
			evidence.omitted = true;
			continue;
		}
		const status = n.verificationStatus;
		evidence.notes.push({
			title: literal ? title : short(oneLine(title), 120), path: n.path,
			...(status && matches.every((m) => m.verificationStatus === status) && vaultVerificationLabel(status) ? { verificationStatus: status } : {})
		});
	}
	return evidence;
}

function evidenceDraft(head: string, body: string, evidence: ArchiveEvidence, budget: number, end: string, origin: string, heading: string, minBody = 1200) {
	const rows = [...evidence.web.map((s) => [`[${s.n}]`, s.title, s.url].filter(Boolean).join(' ')),
		...evidence.notes.map((n) => [`《${n.title}》`, vaultVerificationLabel(n.verificationStatus), n.path].filter(Boolean).join(' · '))];
	const notice = `\n（部分引用未附可用链接或路径，请查看原${origin}。）`;
	const available = budget - head.length - end.length;
	let left = available - Math.min(body.length, minBody) - heading.length - notice.length;
	const kept: string[] = [];
	for (const row of rows) {
		if (row.length + 1 > left) continue;
		kept.push(row);
		left -= row.length + 1;
	}
	const appendix = (kept.length ? heading + '\n' + kept.join('\n') : '')
		+ (evidence.omitted || kept.length < rows.length ? notice : '');
	const bodyRoom = available - appendix.length;
	const cut = `\n（结论已截短，全文见原${origin}。）`;
	const summary = body.length > bodyRoom ? body.slice(0, bodyRoom - cut.length).trimEnd() + cut : body;
	return head + summary + appendix + end;
}

export const discussionDraft = (ask: DiscussAsk, to: 'chat' | 'answer'): string => {
	const chat = to === 'chat';
	const head = chat ? `接着这次多模型讨论聊。\n\n问题：${short(ask.question, 1600)}\n\n讨论结论：\n` : '多模型讨论的结论：\n';
	const body = ask.conclusion?.content?.trim() ?? '';
	return evidenceDraft(head, body, citationEvidence(body, ask.research?.sources, ask.notes), chat ? HANDOFF_TEXT_MAX : HANDOFF_CONTEXT_MAX,
		chat ? '\n\n我想继续问：' : '', '讨论', '\n\n结论引用的资料：');
};

// The form accepts 8k, but the Hermes planning prompt takes 6k (plan.py) and the
// board shared with members takes 4k (teams.create_team). Fit the *whole* draft there.
const TEAM_BOARD_GOAL_MAX = 4000;

function teamEvidenceDraft(from: HandoffOrigin, question: string, prefix: string, head: string,
	body: string, evidence: ArchiveEvidence, origin: string) {
	const room = TEAM_BOARD_GOAL_MAX - teamBackgroundHeading(from).length - prefix.length;
	question = question.trim();
	const context = evidenceDraft(head, body, evidence, room - Math.min(800, question.length),
		'', origin, '\n\n结论引用的资料：', 800);
	const questionRoom = room - context.length;
	if (question.length <= questionRoom) return { text: prefix + question, context };
	// Preserve both the request and constraints often written at the end, with a way back to the full text.
	const gap = `\n（原问题中段已省略，全文见原${origin}。）\n`;
	const kept = questionRoom - gap.length;
	const start = question.slice(0, Math.ceil(kept / 2)).replace(/[\uD800-\uDBFF]$/, '');
	const end = question.slice(-Math.floor(kept / 2)).replace(/^[\uDC00-\uDFFF]/, '');
	return { text: prefix + start + gap + end, context };
}

export const discussionTeamDraft = (ask: DiscussAsk, from: HandoffOrigin) => {
	const body = ask.conclusion?.content?.trim() ?? '';
	return teamEvidenceDraft(from, ask.question, '按讨论结论去做：', '讨论结论：\n', body,
		citationEvidence(body, ask.research?.sources, ask.notes), '讨论');
};

export const answerDraft = (run: AnswerRun, budget = HANDOFF_CONTEXT_MAX): string => {
	const who = run.assistant ? `「${short(oneLine(run.assistant.name), 180)}」` : '助手';
	const body = run.answer.content ?? '';
	return evidenceDraft(`问题：${short(run.question, 1600)}\n\n${who}的回答：\n`, body,
		citationEvidence(body, run.research?.sources, run.notes), budget, '', '精答', '\n\n资料：');
};

export const answerContinuation = (run: AnswerRun, to: 'teams' | 'discuss', from: HandoffOrigin) => {
	if (to === 'discuss') return { text: run.question, context: answerDraft(run) };
	// The question goes in the goal; don't repeat it in a space-limited team background.
	const who = run.assistant ? `「${short(oneLine(run.assistant.name), 180)}」` : '助手';
	const body = run.answer.content ?? '';
	return teamEvidenceDraft(from, run.question, '按这个回答去做：', `${who}的回答：\n`, body,
		citationEvidence(body, run.research?.sources, run.notes), '精答');
};
