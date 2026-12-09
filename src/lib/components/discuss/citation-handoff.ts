// Editable drafts only. Preserve each cited row atomically rather than letting handOff()
// cut a URL when the conclusion already fills the destination's character budget.
import type { DiscussAsk } from '$lib/apis/discussions';
import { HANDOFF_CONTEXT_MAX, HANDOFF_TEXT_MAX } from '$lib/utils/handoff';
import { vaultVerificationLabel } from '$lib/utils/vault-verification';

const short = (text: string, max: number) =>
	text.length <= max ? text : text.slice(0, Math.max(0, max - 1)).trimEnd() + '…';
// Control characters (U+0000–U+001F, U+007F) count as whitespace here.
const isControl = (ch: string) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f;
const oneLine = (text: string) =>
	Array.from(text, (ch) => (isControl(ch) ? ' ' : ch)).join('').replace(/\s+/g, ' ').trim();

function sourceUrl(value: string): string | null {
	if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || Array.from(value).some((ch) => ch === ' ' || ch === '\\' || isControl(ch))) return null;
	try {
		const u = new URL(value);
		return u.hostname && !u.username && !u.password ? value : null;
	} catch {
		return null;
	}
}

function citedRows(ask: DiscussAsk, body: string): { rows: string[]; omitted: boolean } {
	// Match the numbered citation syntax used by linkCitations; skip code and Markdown link labels.
	const prose = body.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).filter((_, i) => i % 2 === 0).join('\n');
	const refs = new Set(Array.from(prose.matchAll(/(?<![\\[])\[(\d{1,2})\](?![(:\]])/g), (m) => Number(m[1])));
	const sources = ask.research?.sources ?? [];
	// Pre-linked Markdown is already evidence in the text. Include it in the bounded appendix
	// only when both its original number and URL agree with this round's research.
	for (const match of prose.matchAll(/(?<![\\])\[(?:\[(\d{1,2})\]|(\d{1,2}))\]\((https?:\/\/[^\s)]+)(?:\s+"[^"\n]*")?\)/gi)) {
		const n = Number(match[1] ?? match[2]);
		if (sources.some((s) => s.n === n && s.url === match[3])) refs.add(n);
	}
	const rows: string[] = [];
	let omitted = false;
	for (const n of refs) {
		const matches = sources.filter((s) => s.n === n);
		const source = matches[0];
		const url = source && sourceUrl(source.url);
		if (!url || matches.some((s) => s.url !== url)) {
			omitted = true;
			continue;
		}
		const title = short(oneLine(source.title || ''), 120);
		rows.push([`[${n}]`, title, url].filter(Boolean).join(' '));
	}
	const notes = ask.notes ?? [];
	for (const note of notes) {
		if (!note.title || !prose.includes(`《${note.title}》`)) continue;
		// Shared titles in different folders do not establish which note the writer used.
		if (!note.path || notes.some((other) => other.title === note.title && other.path !== note.path)) {
			omitted = true;
			continue;
		}
		rows.push([`《${short(oneLine(note.title), 120)}》`, vaultVerificationLabel(note.verificationStatus), oneLine(note.path)].filter(Boolean).join(' · '));
	}
	return { rows, omitted };
}

export const discussionDraft = (ask: DiscussAsk, to: 'chat' | 'answer'): string => {
	const chat = to === 'chat';
	const budget = chat ? HANDOFF_TEXT_MAX : HANDOFF_CONTEXT_MAX;
	const head = chat ? `接着这次多模型讨论聊。\n\n问题：${short(ask.question, 1600)}\n\n讨论结论：\n` : '多模型讨论的结论：\n';
	const end = chat ? '\n\n我想继续问：' : '';
	const body = ask.conclusion?.content?.trim() ?? '';
	const { rows, omitted } = citedRows(ask, body);
	const heading = '\n\n结论引用的资料：';
	const notice = '\n（部分引用未附可用链接或路径，请查看原讨论。）';
	const available = budget - head.length - end.length;
	let left = available - Math.min(body.length, 1200) - heading.length - notice.length;
	const kept: string[] = [];
	for (const row of rows) {
		if (row.length + 1 > left) continue;
		kept.push(row);
		left -= row.length + 1;
	}
	const evidence = (kept.length ? heading + '\n' + kept.join('\n') : '')
		+ (omitted || kept.length < rows.length ? notice : '');
	const bodyRoom = available - evidence.length;
	const cut = '\n（结论已截短，全文见原讨论。）';
	const summary = body.length > bodyRoom ? body.slice(0, bodyRoom - cut.length).trimEnd() + cut : body;
	return head + summary + evidence + end;
};
