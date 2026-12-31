// What 「内容预览」 can show of a chat, asked before the panel opens: the panel closes itself when it
// finds nothing, so opening it first looked like a click that did nothing.
import { marked, type Token } from 'marked';
import { toast } from 'svelte-sonner';

import {
	extractSvgMarkupBlocks,
	normalizeSvgMarkup
} from '$lib/components/chat/Messages/Markdown/svgMarkupTokens';
import { createMessagesList } from '$lib/utils';
import { getHtmlPreviewProblem, stripThinkingBlocks, type HtmlPreviewProblem } from './html-preview';

/** Svelte context: the answer a code block sits in, as the panel will read it. */
export const ANSWER_SOURCE_CONTEXT = 'answerSource';

/** Every SVG drawing in an answer, each once. */
export const extractSvgPreviews = (answer: string): string[] => {
	const content = stripThinkingBlocks(answer);
	const previews = new Set<string>();
	const append = (markup: string) => {
		const normalized = normalizeSvgMarkup(markup);
		if (normalized) previews.add(normalized);
	};

	marked.walkTokens(marked.lexer(content), (token: Token) => {
		if (token.type !== 'code') return;
		const language = String(token.lang ?? '')
			.trim()
			.toLowerCase()
			.split(/\s+/, 1)[0];
		const code = String(token.text ?? '');
		if (language === 'svg' || (language === 'xml' && code.includes('<svg'))) append(code);
	});
	extractSvgMarkupBlocks(content).forEach(append);

	return [...previews];
};

const PROBLEM_TEXT: Record<HtmlPreviewProblem, string> = {
	'no-html': '这条回答里没有 HTML，单独的 CSS 或 JS 不能预览',
	'several-html': '这条回答里有多段 HTML，无法确定预览哪一段',
	'separate-code': '这条回答把 CSS 或 JS 单独分成了代码块，需要合并进同一段 HTML 才能预览'
};

type ChatMessage = { role?: string; content?: unknown } | null | undefined;
type ChatHistory = { currentId?: string | null; messages?: Record<string, unknown> };

// One id: clicking again replaces the notice instead of piling up more.
const NOTICE = 'halo-nothing-to-preview';

/** For 「内容预览」 in the chat menu: whether the panel has something to show; says so when not. */
export const checkChatPreview = (history: ChatHistory | null | undefined): boolean => {
	const messages: ChatMessage[] = history?.currentId
		? createMessagesList(history, history.currentId)
		: [];
	const answers = messages
		.filter((message) => message?.role !== 'user' && message?.content)
		.map((message) => String(message?.content))
		.reverse();

	let reason: string | undefined;
	for (const answer of answers) {
		const problem = getHtmlPreviewProblem(answer);
		if (!problem || extractSvgPreviews(answer).length > 0) return true;
		if (problem !== 'no-html') reason ??= PROBLEM_TEXT[problem];
	}

	toast.info('这个对话里没有可预览的网页或 SVG', { id: NOTICE, description: reason });
	return false;
};

/** For 「打开预览」 on a code block: whether its answer can be previewed; says why when not. */
export const checkAnswerPreview = (answer: string): boolean => {
	const problem = getHtmlPreviewProblem(answer);
	if (problem) toast.info(PROBLEM_TEXT[problem], { id: NOTICE, description: undefined });
	return !problem;
};
