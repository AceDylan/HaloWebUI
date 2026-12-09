/**
 * Citations to individual paragraphs: a [n] chip in an answer numbers a whole
 * source, so the sentence it follows is matched against that source's text and
 * the closest paragraph is shown first (and linked into the page where possible).
 */

const BLOCK_SELECTOR = 'p, li, td, th, blockquote, h1, h2, h3, h4, h5, h6, dd, dt';
const SENTENCE_END = /[。！？!?；;]|\.(?=\s|$)/;
const MIN_CLAIM_CHARS = 8;
const LONG_PARAGRAPH = 600;
const MIN_SCORE = 0.25;

// Text of ``node`` up to ``chip``, other citation chips left out; true once the chip is reached.
const collectTextBefore = (node: Node, chip: Element, out: string[]): boolean => {
	for (const child of Array.from(node.childNodes)) {
		if (child === chip) return true;
		if (child.nodeType === 1) {
			const element = child as Element;
			if (element.hasAttribute?.('data-inline-citation')) {
				if (element.contains(chip)) return true;
				continue;
			}
			if (collectTextBefore(element, chip, out)) return true;
		} else if (child.nodeType === 3) {
			out.push(child.nodeValue ?? '');
		}
	}
	return false;
};

/** The sentence (or two, when short) right before a citation chip, chips left out. */
export const claimBeforeCitation = (chip: Element | null | undefined): string => {
	if (!chip) return '';
	const block = chip.closest?.(BLOCK_SELECTOR) ?? chip.parentElement;
	if (!block) return '';
	const parts: string[] = [];
	collectTextBefore(block, chip, parts);
	const before = parts.join('').replace(/\s+/g, ' ').trim();
	const sentences = before
		.split(new RegExp(`(?<=${SENTENCE_END.source})`))
		.map((part) => part.trim())
		.filter(Boolean);
	let claim = sentences.pop() ?? '';
	while (claim.length < MIN_CLAIM_CHARS && sentences.length > 0) {
		claim = `${sentences.pop()} ${claim}`;
	}
	return claim.slice(-400);
};

/** Paragraphs of a source text; very long ones are cut at sentence ends. */
export const splitParagraphs = (text: string): string[] => {
	const paragraphs = String(text ?? '')
		.split(/\n\s*\n|\n(?=\s*(?:[-*•]|\d+[.)、])\s)/)
		.flatMap((block) => block.split(/\n/))
		.map((part) => part.replace(/\s+/g, ' ').trim())
		.filter((part) => part.length > 0);
	return paragraphs.flatMap((paragraph) => {
		if (paragraph.length <= LONG_PARAGRAPH) return [paragraph];
		const pieces: string[] = [];
		let current = '';
		for (const sentence of paragraph.split(new RegExp(`(?<=${SENTENCE_END.source})`))) {
			if (current && current.length + sentence.length > LONG_PARAGRAPH / 2) {
				pieces.push(current.trim());
				current = '';
			}
			current += sentence;
		}
		if (current.trim()) pieces.push(current.trim());
		return pieces;
	});
};

const bigrams = (text: string): Set<string> => {
	const normalized = text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
	const grams = new Set<string>();
	for (let i = 0; i < normalized.length - 1; i += 1) grams.add(normalized.slice(i, i + 2));
	return grams;
};

export type CitedParagraph = { documentIndex: number; paragraph: string; score: number };

/** The paragraph across ``documents`` that covers most of ``claim``, or null when none is close. */
export const findCitedParagraph = (
	claim: string,
	documents: { document?: string | null }[]
): CitedParagraph | null => {
	const claimGrams = bigrams(claim ?? '');
	if (claimGrams.size < 4) return null;
	let best: CitedParagraph | null = null;
	documents.forEach((entry, documentIndex) => {
		for (const paragraph of splitParagraphs(entry?.document ?? '')) {
			const grams = bigrams(paragraph);
			let shared = 0;
			for (const gram of claimGrams) if (grams.has(gram)) shared += 1;
			const score = shared / claimGrams.size;
			if (!best || score > best.score) best = { documentIndex, paragraph, score };
		}
	});
	return best && (best as CitedParagraph).score >= MIN_SCORE ? best : null;
};

/** ``url`` with a text fragment that scrolls the page to ``paragraph`` (best effort). */
export const paragraphLink = (url: string, paragraph: string): string => {
	if (!/^https?:\/\//i.test(url)) return url;
	const text = paragraph.replace(/\s+/g, ' ').trim();
	if (!text) return url;
	const base = url.split('#')[0];
	const start = text.slice(0, 40);
	const end = text.length > 80 ? text.slice(-20) : '';
	const fragment = end
		? `${encodeURIComponent(start)},${encodeURIComponent(end)}`
		: encodeURIComponent(text.slice(0, 80));
	return `${base}#:~:text=${fragment}`;
};
