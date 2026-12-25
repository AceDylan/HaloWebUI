import { decode } from 'html-entities';

import { getDataUrlDownloadName } from './download-links';
import { storedFileId, videoThumbUrl } from './lazy-video';
import { resolveSafeMarkdownUrl } from './html-safety';
import { opensInlineDollarMath } from './marked/katex-extension';
import { isSourceListText } from './source-list';
import { hubNoteUrl, splitVaultNotePaths, vaultNotePath } from './hub-embed';
import {
	formatToolDuration,
	getToolCallInput,
	getToolCallOutput,
	getToolLabel,
	isOutcomeOnlyResult,
	summarizeToolNames
} from './tool-call-preview';

// The wrench the tool group in the chat uses (WrenchSolid), so a formatted
// reply shows tools the same way instead of a "工" glyph.
const TOOL_ICON_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="13" height="13" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="M12 6.75a5.25 5.25 0 0 1 6.775-5.025.75.75 0 0 1 .313 1.248l-3.32 3.319c.063.475.276.934.641 1.299.365.365.824.578 1.3.64l3.318-3.319a.75.75 0 0 1 1.248.313 5.25 5.25 0 0 1-5.472 6.756c-1.018-.086-1.87.1-2.309.634L7.344 21.3A3.298 3.298 0 1 1 2.7 16.657l8.684-7.151c.533-.44.72-1.291.634-2.309A5.342 5.342 0 0 1 12 6.75ZM4.117 19.125a.75.75 0 0 1 .75-.75h.008a.75.75 0 0 1 .75.75v.008a.75.75 0 0 1-.75.75h-.008a.75.75 0 0 1-.75-.75v-.008Z"/></svg>';

type CssValue = string | number | null | undefined;
type ActivityBlock = {
	type: 'activity';
	detailType: StructuredDetailType;
	attributes: Record<string, string>;
	summary: string;
	text: string;
};
type ParsedBlock =
	| { type: 'heading'; level: number; text: string }
	| { type: 'paragraph'; text: string }
	| { type: 'list'; ordered: boolean; start?: number; items: string[] }
	| { type: 'quote'; text: string }
	| { type: 'code'; lang: string; text: string }
	| { type: 'table'; headers: string[]; rows: string[][] }
	| { type: 'divider' }
	| { type: 'media'; tag: 'video' | 'audio'; src: string }
	| ActivityBlock
	| { type: 'activity-group'; items: ActivityBlock[] };

type StructuredDetailType = 'reasoning' | 'tool_calls' | 'code_interpreter';

/**
 * The formatted response's palette, light and dark: the same values halo.css defines as
 * `--halo-rf-<name>` (response-html-format.palette.test.ts keeps the two in step). The rendered
 * HTML never embeds these literals; it references `var(--halo-rf-<name>)` so the same fragment
 * follows the app theme. `resolveHaloThemeVars` swaps the references back to literal colors when
 * the HTML leaves the page (clipboard), so the copy still renders on its own and matches the
 * screen; the light palette is the fallback when the page has no value.
 */
export const HALO_RF_LIGHT_THEME: Record<string, string> = {
	bg: '#f5f7fc',
	surface: '#ffffff',
	panel: '#eef2f9',
	text: '#18233a',
	muted: '#52627a',
	primary: '#4338ca',
	'primary-light': '#818cf8',
	'primary-soft': '#eef2ff',
	border: '#dce4f0',
	'border-subtle': '#e8edf5',
	'code-bg': '#0f1118',
	'code-text': '#e5e8ed',
	shadow: '0 1px 2px rgba(19, 22, 29, 0.05), 0 1px 1px rgba(19, 22, 29, 0.03)',
	'shadow-md': '0 8px 24px -6px rgba(19, 22, 29, 0.1)',
	'shadow-lg': '0 24px 48px -12px rgba(19, 22, 29, 0.18)',
	'heading-glow': '0 6px 16px rgba(67, 56, 202, 0.18)',
	accent: '#f59e0b',
	'accent-soft': '#fffbeb',
	success: '#16a34a',
	danger: '#dc2626'
};

export const HALO_RF_DARK_THEME: Record<string, string> = {
	bg: '#0f1117',
	surface: '#16181e',
	panel: '#1e2129',
	text: '#e6e8ec',
	muted: '#9a9ea9',
	primary: '#81a7ff',
	'primary-light': '#acc7ff',
	'primary-soft': 'rgba(108, 152, 255, 0.12)',
	border: '#32353e',
	'border-subtle': '#262931',
	'code-bg': '#06070c',
	'code-text': '#e5e8ed',
	shadow: '0 4px 6px -1px rgba(0, 0, 0, 0.35), 0 2px 4px -2px rgba(0, 0, 0, 0.3)',
	'shadow-md': '0 8px 24px rgba(0, 0, 0, 0.3)',
	'shadow-lg': '0 12px 28px rgba(0, 0, 0, 0.45)',
	'heading-glow': '0 6px 16px rgba(127, 176, 255, 0.25)',
	accent: '#fbbf24',
	'accent-soft': 'rgba(251, 191, 36, 0.12)',
	success: '#4ade80',
	danger: '#f87171'
};

const HALO_RF_VAR_PREFIX = '--halo-rf-';
const HALO_RF_VAR_PATTERN = /var\(--halo-rf-([a-z][a-z0-9-]*)\)/g;

const rf = (name: string) => `var(${HALO_RF_VAR_PREFIX}${name})`;

/**
 * Replace every `var(--halo-rf-*)` reference in a style string with a literal value.
 * `lookup` should return the value currently in effect (e.g. from getComputedStyle); when it
 * yields nothing the light palette is used so the output never contains a dangling var().
 */
export const resolveHaloThemeVars = (
	style: string,
	lookup?: (name: string) => string | null | undefined
): string =>
	style.replace(HALO_RF_VAR_PATTERN, (match, name: string) => {
		const live = lookup?.(name)?.trim();
		if (live) {
			return live;
		}
		return HALO_RF_LIGHT_THEME[name] ?? match;
	});

export const hasHaloThemeVars = (style: string) => style.includes(HALO_RF_VAR_PREFIX);

const THEME = {
	bg: rf('bg'),
	surface: rf('surface'),
	panel: rf('panel'),
	text: rf('text'),
	muted: rf('muted'),
	primary: rf('primary'),
	primaryLight: rf('primary-light'),
	primarySoft: rf('primary-soft'),
	accent: rf('accent'),
	accentSoft: rf('accent-soft'),
	success: rf('success'),
	danger: rf('danger'),
	border: rf('border'),
	borderSubtle: rf('border-subtle'),
	codeBg: rf('code-bg'),
	codeText: rf('code-text'),
	shadow: rf('shadow'),
	shadowLg: rf('shadow-lg'),
	shadowMd: rf('shadow-md'),
	headingGlow: rf('heading-glow')
};

const normalizeText = (value: unknown) =>
	String(value ?? '')
		.replace(/\r\n?|\u2028|\u2029/g, '\n')
		.trim();

const escapeHtml = (value: unknown) =>
	String(value ?? '')
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#039;');

const escapeAttribute = (value: unknown) => escapeHtml(value).replaceAll('`', '&#096;');

const toStyle = (rules: Record<string, CssValue>) =>
	Object.entries(rules)
		.filter(([, value]) => value !== null && value !== undefined && value !== '')
		.map(([key, value]) => `${key}: ${value}`)
		.join('; ');

const compactHtml = (html: string) => {
	const preserved: string[] = [];
	const placeholder = (index: number) => `__HALO_PRE_${index}__`;

	const withPlaceholders = html.replace(/<pre\b[\s\S]*?<\/pre>/gi, (match) => {
		// 把 <pre> 内部的换行编码成字符引用，避免整段 HTML 里残留真实空行。
		// 该 HTML 片段会再经 Markdown(marked) 渲染：最外层 <div> 被当成 CommonMark
		// HTML block(type 6)，遇到第一个空行即终止，导致空行之后的内容“泄漏”回 markdown
		// 重新解析（多行代码块里的空行最易触发）。&#10; 在 `white-space: pre-wrap` 下仍渲染为换行，
		// 且经 textContent 读取时会还原为 \n，复制行为不受影响。
		preserved.push(match.replace(/\n/g, '&#10;'));
		return placeholder(preserved.length - 1);
	});

	const compacted = withPlaceholders
		.split('\n')
		.map((line) => line.trim())
		.join(' ')
		.replace(/>\s+</g, '><')
		.replace(/\s{2,}/g, ' ')
		.trim();

	return compacted.replace(/__HALO_PRE_(\d+)__/g, (_, index) => preserved[Number(index)]);
};

const isFence = (line: string) => /^\s*```/.test(line);
const isHeading = (line: string) => /^#{1,4}\s+\S/.test(line);
const isQuote = (line: string) => /^\s*>\s?/.test(line);
const isUnorderedList = (line: string) => /^\s*[-*+]\s+\S/.test(line);
const isOrderedList = (line: string) => /^\s*\d+[.)]\s+\S/.test(line);
const isList = (line: string) => isUnorderedList(line) || isOrderedList(line);
const getOrderedListStart = (line: string) => {
	const match = /^\s*(\d+)[.)]\s+\S/.exec(line);
	const start = Number.parseInt(match?.[1] ?? '', 10);

	return Number.isFinite(start) ? start : 1;
};
const isTableSeparator = (line: string) =>
	/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
const looksLikeTableRow = (line: string) => line.includes('|') && !isFence(line);

const stripTableEdges = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '');
const parseTableRow = (line: string) =>
	stripTableEdges(line)
		.split('|')
		.map((cell) => cell.trim());

const STRUCTURED_DETAIL_TYPES = new Set<StructuredDetailType>([
	'reasoning',
	'tool_calls',
	'code_interpreter'
]);
const SENSITIVE_KEYS =
	/^(password|secret|token|api[_-]?key|auth|credential|private[_-]?key|access[_-]?token)$/i;

const isDivider = (line: string) => /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line);

// The player or HTML-page preview the backend writes for a file Hermes made
// (hermes_media.media_markdown, one line each). A player is rebuilt as a player; a
// preview's frame cannot load in the formatted view, its name link above stays.
const MEDIA_PLAYER_LINE_RE =
	/^\s*<div><(video|audio) src="(\/api\/v1\/files\/[A-Za-z0-9-]+\/content)"[^>]*><\/\1><\/div>\s*$/;
const FILE_PREVIEW_LINE_RE = /^\s*<iframe src="\/api\/v1\/files\/[A-Za-z0-9-]+\/content\/html"><\/iframe>\s*$/;
const isMediaLine = (line: string) => MEDIA_PLAYER_LINE_RE.test(line) || FILE_PREVIEW_LINE_RE.test(line);
const structuredDetailsOpenPattern = /<details\b[^>]*>/i;

const decodeHtml = (value: unknown) => decode(String(value ?? ''));

const parseHtmlAttributes = (tag: string): Record<string, string> => {
	const attributes: Record<string, string> = {};
	const attributeSource = tag.replace(/^<details\b/i, '').replace(/>\s*$/i, '');
	const attributePattern = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
	let match: RegExpExecArray | null;

	while ((match = attributePattern.exec(attributeSource))) {
		attributes[match[1].toLowerCase()] = decodeHtml(match[2] ?? match[3] ?? match[4] ?? '');
	}

	return attributes;
};

const parseStructuredDetails = (raw: string): ActivityBlock | null => {
	const openTag = structuredDetailsOpenPattern.exec(raw)?.[0] ?? '';
	if (!openTag) {
		return null;
	}

	const attributes = parseHtmlAttributes(openTag);
	const detailType = attributes.type as StructuredDetailType;
	if (!STRUCTURED_DETAIL_TYPES.has(detailType)) {
		return null;
	}

	const summaryMatch = /<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(raw);
	const summary = decodeHtml((summaryMatch?.[1] ?? '').replace(/<[^>]+>/g, '')).trim();
	const text = raw
		.replace(openTag, '')
		.replace(/<summary\b[^>]*>[\s\S]*?<\/summary>/i, '')
		.replace(/<\/details>\s*$/i, '')
		.trim();

	return {
		type: 'activity',
		detailType,
		attributes,
		summary,
		text: decodeHtml(text).trim()
	};
};

const isStructuredDetailsStart = (line: string) => {
	const openTag = structuredDetailsOpenPattern.exec(line)?.[0] ?? '';
	if (!openTag) {
		return false;
	}

	return STRUCTURED_DETAIL_TYPES.has(parseHtmlAttributes(openTag).type as StructuredDetailType);
};

const parseJsonLike = (value: unknown): unknown => {
	let current: unknown = decodeHtml(value);

	for (let i = 0; i < 4 && typeof current === 'string'; i += 1) {
		const trimmed = current.trim();
		if (!trimmed) {
			return '';
		}

		try {
			current = JSON.parse(trimmed);
		} catch {
			return current;
		}
	}

	return current;
};

const maskSensitiveValue = (value: unknown): unknown => {
	if (Array.isArray(value)) {
		return value.map(maskSensitiveValue);
	}

	if (value && typeof value === 'object') {
		return Object.fromEntries(
			Object.entries(value as Record<string, unknown>).map(([key, item]) => [
				key,
				SENSITIVE_KEYS.test(key) ? '••••••••' : maskSensitiveValue(item)
			])
		);
	}

	return value;
};

const stringifyPreview = (value: unknown, maxLength = 5000) => {
	const masked = maskSensitiveValue(value);
	const text =
		typeof masked === 'string' ? masked : JSON.stringify(masked, null, 2) || String(masked ?? '');

	return text.length > maxLength ? `${text.slice(0, maxLength)}\n... 已截断` : text;
};

const truncatePlainText = (value: unknown, maxLength = 220) => {
	const text = String(value ?? '')
		.replace(/\s+/g, ' ')
		.trim();
	return text.length > maxLength ? `${text.slice(0, maxLength - 1)}...` : text;
};

const normalizeReasoningText = (value: string) =>
	normalizeText(value)
		.split('\n')
		.map((line) => line.replace(/^\s*(?:>\s?)+/, '').trimEnd())
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();

export type ResponseHtmlFormatOptions = {
	/** The Hub's note vault on the host and the Hub's origin (see hub-embed.ts). */
	vaultRoot?: string | null;
	hubOrigin?: string | null;
};

// Notes named by their host path open in the Hub (hub-embed.ts). Set only for
// the duration of one (synchronous) renderResponseHtmlFormat call.
let noteLinks: { root: string; hubOrigin: string } | null = null;

// A note link carries its vault path in data-hub-note: framed by the Hub, the
// message's click handler asks the Hub to open it instead of following href.
const noteLinkHtml = (path: string, inner: string, button = false) => {
	const href = noteLinks ? hubNoteUrl(path, noteLinks.hubOrigin) : null;
	if (!href) {
		return inner;
	}
	const style = button
		? toStyle({
				'margin-left': '4px',
				padding: '1px 6px',
				'border-radius': '6px',
				background: THEME.primarySoft,
				color: THEME.primary,
				'font-size': '12px',
				'font-weight': 650,
				'text-decoration': 'none',
				'white-space': 'nowrap'
			})
		: toStyle({
				color: THEME.primary,
				'text-decoration': 'underline',
				'text-underline-offset': '3px'
			});
	return `<a href="${escapeAttribute(href)}" target="_blank" rel="noopener noreferrer" data-hub-note="${escapeAttribute(
		path
	)}" title="在笔记中打开" style="${escapeAttribute(style)}">${inner}</a>`;
};

// Inline text is rendered in two passes. Links, images, code spans, note paths and inline math
// are rendered first and held aside as `<n>` placeholders (no reply text can form one: escapeHtml
// turns every `<` into `&lt;`); emphasis is then paired over the whole text and the held pieces
// put back. Pairing it piece by piece between code spans and links left a `**…**` that wraps
// inline code or a link unmatched, its stars shown as typed.
type HeldHtml = string[];

const holdHtml = (held: HeldHtml, html: string) => `<${held.push(html) - 1}>`;

// `$$…$$`, `\[…\]` and `\(…\)`; a single `$` opens math by the markdown path's rule
// (opensInlineDollarMath: "$12 / $80" stays text). Math is left as written for KaTeX
// (katex-auto-render.ts), only kept out of the emphasis pass so a `*` in a formula stays put.
const BRACKETED_MATH_RE = /\$\$[^$]+?\$\$|\\\[(?:\\[^]|[^\\])+?\\\]|\\\((?:\\[^]|[^\\\n])+?\\\)/y;

const holdInlineMath = (text: string, held: HeldHtml): string => {
	let masked = '';
	let cursor = 0;
	for (let index = 0; index < text.length; index += 1) {
		const char = text.charAt(index);
		if (char !== '$' && char !== '\\') continue;
		BRACKETED_MATH_RE.lastIndex = index;
		const bracketed = BRACKETED_MATH_RE.exec(text);
		const end = bracketed
			? index + bracketed[0].length
			: opensInlineDollarMath(text, index)
				? text.indexOf('$', index + 1) + 1
				: -1;
		if (end > index) {
			masked += escapeHtml(text.slice(cursor, index));
			masked += holdHtml(held, escapeHtml(text.slice(index, end)).replace(/\n+/g, '<br>'));
			cursor = end;
			index = end - 1;
		}
	}
	return masked + escapeHtml(text.slice(cursor));
};

// Text without links, escaped, with its code spans, note paths and math held aside.
const holdInlineText = (text: string, held: HeldHtml, allowNoteLinks: boolean): string => {
	let masked = '';
	let cursor = 0;
	const codePattern = /`([^`\n]+)`/g;
	let match: RegExpExecArray | null;

	const holdPlain = (plain: string) =>
		noteLinks && allowNoteLinks
			? splitVaultNotePaths(plain, noteLinks.root)
					.map((piece) =>
						piece.path
							? holdHtml(held, noteLinkHtml(piece.path, escapeHtml(piece.text)))
							: holdInlineMath(piece.text, held)
					)
					.join('')
			: holdInlineMath(plain, held);

	while ((match = codePattern.exec(text))) {
		masked += holdPlain(text.slice(cursor, match.index));
		let code = `<code style="${escapeAttribute(
			toStyle({
				padding: '1px 5px',
				'border-radius': '6px',
				background: THEME.panel,
				color: THEME.text,
				'font-size': '0.92em'
			})
		)}">${escapeHtml(match[1])}</code>`;
		const notePath = noteLinks && allowNoteLinks ? vaultNotePath(match[1], noteLinks.root) : null;
		if (notePath) {
			code += noteLinkHtml(notePath, '打开笔记', true);
		}
		masked += holdHtml(held, code);
		cursor = match.index + match[0].length;
	}

	return masked + holdPlain(text.slice(cursor));
};

// Emphasis over the whole text, then the held pieces back in place. Single `*` and `~~` follow
// the flanking rule loosely (no space just inside the delimiters), so "2 * 3 * 4" stays text.
// A space between two pieces (`a` `b`, **x** `y`) is written as a character reference:
// compactHtml drops a bare space between two tags as template indentation.
const renderEmphasis = (masked: string, held: HeldHtml): string =>
	masked
		.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
		.replace(/__([^_]+)__/g, '<strong>$1</strong>')
		.replace(/\*(?![\s*])([^*\n]*?[^\s*])\*/g, '<em>$1</em>')
		.replace(/~~(?![\s~])([^~\n]*?[^\s~])~~/g, '<del>$1</del>')
		.replace(/\n+/g, '<br>')
		.replace(/<(\d+)>/g, (placeholder, index) => held[Number(index)] ?? placeholder)
		.replace(/> +</g, '>&#32;<');

const renderInlineWithoutLinks = (value: string, allowNoteLinks = true): string => {
	const held: HeldHtml = [];
	return renderEmphasis(holdInlineText(normalizeText(value), held, allowNoteLinks), held);
};

// Pages and files of this site (a 协作台 team, its files, a chat, the workspace) are links even
// though other relative targets are not: a model's "report.md" or "/root/x" means nothing here.
const SITE_ROUTE_RE = /^\/(?:api\/v1\/|teams(?:[/?#]|$)|c\/|workspace(?:[/?#]|$))/;

const renderInline = (value: string): string => {
	const input = normalizeText(value);
	// Links and images are held aside with the rest (see holdHtml), so emphasis pairs over them.
	const held: HeldHtml = [];
	let masked = '';
	let cursor = 0;
	// [label](target) or [label](<target with spaces>).
	const linkPattern = /(!?)\[([^\]\n]{1,200})\]\((?:<([^<>\n]+)>|([^)\s]+))(?:\s+"[^"]*")?\)/g;
	let match: RegExpExecArray | null;

	while ((match = linkPattern.exec(input))) {
		masked += holdInlineText(input.slice(cursor, match.index), held, true);
		const label = match[2];
		const target = match[3] ?? match[4];

		if (match[1] === '!') {
			// Markdown image, e.g. generated images referenced as
			// ![image](/api/v1/files/<id>/content). Relative file-content
			// URLs are the norm here, unlike links below.
			const src = resolveSafeMarkdownUrl(target, {
				allowHash: false,
				allowRelative: true,
				allowDataImage: true
			});

			if (src) {
				masked += holdHtml(
					held,
					`<img src="${escapeAttribute(src)}" alt="${escapeAttribute(label)}" loading="lazy" data-halo-image-preview="true" style="${escapeAttribute(
						toStyle({
							'max-width': '100%',
							'border-radius': '12px',
							display: 'block',
							margin: '8px 0',
							cursor: 'zoom-in'
						})
					)}">`
				);
			} else {
				masked += holdInlineText(match[0], held, true);
			}

			cursor = match.index + match[0].length;
			continue;
		}

		// A link to a note on disk (there is no such page here) opens it in the Hub.
		const notePath = noteLinks ? vaultNotePath(target, noteLinks.root) : null;
		if (notePath) {
			masked += holdHtml(held, noteLinkHtml(notePath, renderInlineWithoutLinks(label, false)));
			cursor = match.index + match[0].length;
			continue;
		}

		const href = resolveSafeMarkdownUrl(target, {
			allowHash: true,
			allowRelative: SITE_ROUTE_RE.test(target.trim()),
			allowDataDownload: true
		});

		if (href) {
			const downloadName = getDataUrlDownloadName(href, label);
			masked += holdHtml(
				held,
				`<a href="${escapeAttribute(href)}"${
					downloadName ? ` download="${escapeAttribute(downloadName)}"` : ' target="_blank"'
				} rel="noopener noreferrer nofollow" style="${escapeAttribute(
					toStyle({
						color: THEME.primary,
						background: downloadName ? THEME.primarySoft : undefined,
						padding: downloadName ? '2px 8px' : undefined,
						'border-radius': downloadName ? '999px' : undefined,
						'text-decoration': downloadName ? 'none' : 'underline',
						'text-underline-offset': downloadName ? undefined : '3px',
						'font-weight': 650
					})
				)}">${downloadName ? '下载 ' : ''}${renderInlineWithoutLinks(label, false)}</a>`
			);
		} else {
			masked += holdInlineText(match[0], held, true);
		}

		cursor = match.index + match[0].length;
	}

	masked += holdInlineText(input.slice(cursor), held, true);
	return renderEmphasis(masked, held);
};

const parseBlocks = (content: string): ParsedBlock[] => {
	const lines = normalizeText(content).split('\n');
	const blocks: ParsedBlock[] = [];
	let i = 0;

	const readParagraph = () => {
		const paragraph: string[] = [];
		while (i < lines.length) {
			const line = lines[i];
			if (
				!line.trim() ||
				isFence(line) ||
				isDivider(line) ||
				isMediaLine(line) ||
				isStructuredDetailsStart(line) ||
				isHeading(line) ||
				isQuote(line) ||
				isList(line) ||
				(looksLikeTableRow(line) && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
			) {
				break;
			}

			paragraph.push(line.trim());
			i += 1;
		}

		if (paragraph.length > 0) {
			blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
		}
	};

	while (i < lines.length) {
		const line = lines[i];
		if (!line.trim()) {
			i += 1;
			continue;
		}

		if (isFence(line)) {
			const lang = line.replace(/^\s*```/, '').trim();
			const code: string[] = [];
			i += 1;
			while (i < lines.length && !isFence(lines[i])) {
				code.push(lines[i]);
				i += 1;
			}
			if (i < lines.length) i += 1;
			blocks.push({ type: 'code', lang, text: code.join('\n') });
			continue;
		}

		if (isStructuredDetailsStart(line)) {
			const details: string[] = [line];
			i += 1;
			while (i < lines.length && !/<\/details>/i.test(details.join('\n'))) {
				details.push(lines[i]);
				i += 1;
			}

			const activity = parseStructuredDetails(details.join('\n'));
			if (activity) {
				blocks.push(activity);
			}
			continue;
		}

		if (isDivider(line)) {
			blocks.push({ type: 'divider' });
			i += 1;
			continue;
		}

		if (isMediaLine(line)) {
			const player = MEDIA_PLAYER_LINE_RE.exec(line);
			if (player) {
				blocks.push({ type: 'media', tag: player[1] as 'video' | 'audio', src: player[2] });
			}
			i += 1;
			continue;
		}

		if (looksLikeTableRow(line) && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
			const headers = parseTableRow(line);
			const rows: string[][] = [];
			i += 2;
			while (i < lines.length && looksLikeTableRow(lines[i]) && lines[i].trim()) {
				rows.push(parseTableRow(lines[i]));
				i += 1;
			}
			blocks.push({ type: 'table', headers, rows });
			continue;
		}

		if (isHeading(line)) {
			const [, marker = '#', text = ''] = /^(#{1,4})\s+(.*)$/.exec(line.trim()) ?? [];
			blocks.push({ type: 'heading', level: marker.length, text });
			i += 1;
			continue;
		}

		if (isQuote(line)) {
			const quote: string[] = [];
			while (i < lines.length && isQuote(lines[i])) {
				quote.push(lines[i].replace(/^\s*>\s?/, '').trim());
				i += 1;
			}
			blocks.push({ type: 'quote', text: quote.join('\n') });
			continue;
		}

		if (isList(line)) {
			const ordered = isOrderedList(line);
			const start = ordered ? getOrderedListStart(line) : undefined;
			const items: string[] = [];
			while (i < lines.length && (ordered ? isOrderedList(lines[i]) : isUnorderedList(lines[i]))) {
				items.push(
					lines[i]
						.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
						// A task item's box, not its source ("- [x] …", a report's 建议清单).
						.replace(/^\[([ xX])\]\s+/, (_box, mark) => (mark === ' ' ? '☐ ' : '☑ '))
						.trim()
				);
				i += 1;
			}
			blocks.push({ type: 'list', ordered, start, items });
			continue;
		}

		readParagraph();
	}

	return blocks;
};

const headingFontSize = (level: number) => {
	switch (level) {
		case 1:
			return '22px';
		case 2:
			return '19px';
		case 3:
			return '17px';
		default:
			return '15px';
	}
};

const headingTag = (level: number) => `h${Math.min(Math.max(level + 1, 2), 5)}`;

const renderFlowBlock = (tag: string, inner: string, style: Record<string, CssValue>) =>
	`<${tag} style="${escapeAttribute(toStyle(style))}">${inner}</${tag}>`;

const renderFeatureBlock = (kind: string, inner: string, style: Record<string, CssValue>) =>
	`<div data-halo-block="${escapeAttribute(kind)}" style="${escapeAttribute(toStyle(style))}">${inner}</div>`;

const isEmphasisParagraph = (text: string) =>
	/^(?:核心答案|核心结论|结论|总结|注意|重点|提示|答案)\s*[：:]/.test(text.trim());

type ToolOutcomeState = 'success' | 'error' | 'interrupted' | 'done';

const TOOL_STATE_LABELS: Record<ToolOutcomeState, string> = {
	success: '已完成',
	done: '已完成',
	error: '失败',
	interrupted: '已中断'
};

const TOOL_STATE_TONES: Record<ToolOutcomeState, string> = {
	success: THEME.success,
	done: THEME.success,
	error: THEME.danger,
	interrupted: THEME.accent
};

function getToolCallOutcomeState(block: ActivityBlock): ToolOutcomeState {
	if (block.attributes.done !== 'true') return 'interrupted';
	const result = parseJsonLike(block.attributes.result ?? '');
	if (!result || typeof result !== 'object' || Array.isArray(result)) return 'done';
	const record = result as Record<string, unknown>;
	const status = String(record.status ?? '').toLowerCase();
	if (status === 'interrupted' || status === 'cancelled') return 'interrupted';
	if (status === 'error' || status === 'failed' || record.error === true) return 'error';
	return status === 'success' || status === 'ok' ? 'success' : 'done';
}

function getToolCallReason(block: ActivityBlock): string {
	const result = parseJsonLike(block.attributes.result ?? '');
	if (!result || typeof result !== 'object' || Array.isArray(result)) return '';
	const reason = (result as Record<string, unknown>).reason;
	return typeof reason === 'string' ? reason.trim() : '';
}

const getActivityMeta = (block: ActivityBlock) => {
	const done = block.attributes.done === 'true';
	const toolName = block.attributes.name || '';

	if (block.detailType === 'reasoning') {
		const duration = block.attributes.duration ? ` · ${block.attributes.duration}s` : '';
		return {
			icon: '思',
			title: done ? `思考过程${duration}` : '正在思考',
			status: done ? '已完成' : '进行中',
			tone: THEME.primary
		};
	}

	if (block.detailType === 'code_interpreter') {
		return {
			icon: '析',
			title: done ? '分析完成' : '正在分析',
			status: done ? '已完成' : '执行中',
			tone: THEME.accent
		};
	}

	// Only finished replies are rendered here: a call that is not done never
	// reported back and was cut short.
	const state = getToolCallOutcomeState(block);
	return {
		icon: '',
		iconHtml: TOOL_ICON_SVG,
		title: toolName ? getToolLabel(toolName) : block.summary || '工具',
		status: TOOL_STATE_LABELS[state],
		tone: TOOL_STATE_TONES[state]
	};
};

const renderPreviewPanel = (title: string, value: unknown) => {
	const text = stringifyPreview(value);
	if (!text.trim()) {
		return '';
	}

	return `<div style="${escapeAttribute(toStyle({ display: 'grid', gap: '6px' }))}"><div style="${escapeAttribute(
		toStyle({ color: THEME.muted, 'font-size': '12px', 'font-weight': 700 })
	)}">${escapeHtml(title)}</div><pre style="${escapeAttribute(
		toStyle({
			margin: 0,
			padding: '10px 12px',
			background: THEME.surface,
			border: `1px solid ${THEME.borderSubtle}`,
			'border-radius': '10px',
			overflow: 'auto',
			'max-height': '220px',
			color: THEME.text,
			'font-size': '12px',
			'line-height': 1.55,
			'white-space': 'pre-wrap'
		})
	)}"><code>${escapeHtml(text)}</code></pre></div>`;
};

const renderSearchResults = (value: unknown) => {
	if (!Array.isArray(value)) {
		return '';
	}

	const items = value
		.filter((item) => item && typeof item === 'object')
		.slice(0, 5)
		.map((item) => {
			const record = item as Record<string, unknown>;
			const title = truncatePlainText(record.title || record.link || '搜索结果', 90);
			const snippet = truncatePlainText(record.snippet || '', 180);
			const href = resolveSafeMarkdownUrl(record.link, {
				allowHash: false,
				allowRelative: false
			});

			return `<li style="${escapeAttribute(toStyle({ margin: 0, padding: 0 }))}"><div style="${escapeAttribute(
				toStyle({
					padding: '9px 10px',
					background: THEME.surface,
					border: `1px solid ${THEME.borderSubtle}`,
					'border-radius': '10px'
				})
			)}">${
				href
					? `<a href="${escapeAttribute(href)}" target="_blank" rel="noopener noreferrer nofollow" style="${escapeAttribute(toStyle({ color: THEME.primary, 'font-weight': 700, 'text-decoration': 'none' }))}">${escapeHtml(title)}</a>`
					: `<div style="${escapeAttribute(toStyle({ color: THEME.text, 'font-weight': 700 }))}">${escapeHtml(title)}</div>`
			}${snippet ? `<div style="${escapeAttribute(toStyle({ color: THEME.muted, 'font-size': '12px', 'line-height': 1.5, 'margin-top': '4px' }))}">${escapeHtml(snippet)}</div>` : ''}</div></li>`;
		})
		.join('');

	return items
		? `<ol style="${escapeAttribute(toStyle({ display: 'grid', gap: '8px', margin: 0, padding: 0, 'list-style': 'none' }))}">${items}</ol>`
		: '';
};

const renderActivityContent = (block: ActivityBlock) => {
	if (block.detailType === 'reasoning') {
		const reasoning = normalizeReasoningText(block.text || block.summary || '暂无可展示的思考内容');

		return `<div style="${escapeAttribute(toStyle({ color: THEME.text, 'font-size': '13px', 'line-height': 1.72 }))}">${renderInline(reasoning)}</div>`;
	}

	const plainInput =
		block.detailType === 'tool_calls' ? getToolCallInput(block.attributes.arguments ?? '') : null;
	if (plainInput !== null && isOutcomeOnlyResult(block.attributes.result ?? '')) {
		// hermes reports the command and an outcome, nothing else: show the
		// command as code and the outcome in words, not two JSON dumps.
		const state = getToolCallOutcomeState(block);
		const duration = getToolCallDurationText(block);
		const reason =
			getToolCallReason(block) || (state === 'interrupted' ? '任务在这一步回报结果前就结束了' : '');
		const outcome = [TOOL_STATE_LABELS[state], duration, reason].filter(Boolean).join(' · ');
		const preStyle = (extra: Record<string, string | number>) =>
			escapeAttribute(
				toStyle({
					margin: 0,
					padding: '10px 12px',
					border: `1px solid ${THEME.borderSubtle}`,
					'border-radius': '10px',
					overflow: 'auto',
					'max-height': '220px',
					'font-size': '12px',
					'line-height': 1.55,
					'white-space': 'pre-wrap',
					'word-break': 'break-all',
					'font-family': 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
					...extra
				})
			);
		// What the call returned, when hermes sent a preview of it.
		const output = getToolCallOutput(block.attributes.result ?? '');
		return `<pre style="${preStyle({ background: THEME.surface, color: THEME.text })}"><code>${escapeHtml(plainInput)}</code></pre><div data-halo-tool-outcome="${escapeAttribute(state)}" style="${escapeAttribute(
			toStyle({ color: TOOL_STATE_TONES[state], 'font-size': '12px', 'font-weight': 600 })
		)}">${escapeHtml(outcome)}</div>${
			output
				? `<pre data-halo-tool-output style="${preStyle({ color: THEME.muted })}"><code>${escapeHtml(output)}</code></pre>`
				: ''
		}`;
	}

	const args = parseJsonLike(block.attributes.arguments ?? '');
	const result = parseJsonLike(block.attributes.result ?? block.text ?? '');
	const files = parseJsonLike(block.attributes.files ?? '');
	const searchResults = renderSearchResults(result);
	const panels = [
		renderPreviewPanel('参数', args),
		searchResults
			? `<div style="${escapeAttribute(toStyle({ display: 'grid', gap: '8px' }))}"><div style="${escapeAttribute(toStyle({ color: THEME.muted, 'font-size': '12px', 'font-weight': 700 }))}">结果摘要</div>${searchResults}</div>`
			: renderPreviewPanel('结果', result),
		renderPreviewPanel('文件', files)
	].filter(Boolean);

	return panels.length > 0
		? panels.join('')
		: `<div style="${escapeAttribute(toStyle({ color: THEME.muted, 'font-size': '13px' }))}">暂无可展示的执行详情</div>`;
};

const renderActivityBlock = (block: ActivityBlock) => {
	const meta = getActivityMeta(block);
	return `<details data-halo-block="activity" data-halo-activity-type="${escapeAttribute(block.detailType)}" style="${escapeAttribute(
		toStyle({
			margin: '4px 0',
			background: `linear-gradient(135deg, ${THEME.primarySoft}, ${THEME.surface})`,
			border: `1px solid ${THEME.borderSubtle}`,
			'border-radius': '14px',
			overflow: 'hidden'
		})
	)}"><summary style="${escapeAttribute(
		toStyle({
			cursor: 'pointer',
			padding: '12px 14px',
			display: 'flex',
			'align-items': 'center',
			gap: '10px',
			color: THEME.text,
			'font-size': '13px',
			'font-weight': 700
		})
	)}"><span style="${escapeAttribute(
		toStyle({
			width: '24px',
			height: '24px',
			display: 'inline-flex',
			'align-items': 'center',
			'justify-content': 'center',
			'border-radius': '9px',
			background: THEME.surface,
			color: meta.tone,
			border: `1px solid ${THEME.borderSubtle}`,
			'font-size': '12px'
		})
	)}">${'iconHtml' in meta && meta.iconHtml ? meta.iconHtml : escapeHtml(meta.icon)}</span><span style="${escapeAttribute(toStyle({ flex: 1 }))}"${
		block.detailType === 'tool_calls' && block.attributes.name
			? ` title="${escapeAttribute(block.attributes.name)}"`
			: ''
	}>${escapeHtml(meta.title)}</span><span style="${escapeAttribute(
		toStyle({ color: meta.tone, 'font-size': '12px', 'font-weight': 700 })
	)}">${escapeHtml(meta.status)}</span></summary><div style="${escapeAttribute(
		toStyle({
			display: 'grid',
			gap: '10px',
			padding: '0 14px 14px 48px'
		})
	)}">${renderActivityContent(block)}</div></details>`;
};

const isToolCallsActivity = (block: ParsedBlock): block is ActivityBlock =>
	block.type === 'activity' && block.detailType === 'tool_calls';

// 连续的多个工具调用合并成一张分组卡片，避免一行一张卡片堆满屏幕。
const groupToolCallBlocks = (blocks: ParsedBlock[]): ParsedBlock[] => {
	const grouped: ParsedBlock[] = [];

	for (const block of blocks) {
		if (isToolCallsActivity(block)) {
			const previous = grouped[grouped.length - 1];

			if (previous && previous.type === 'activity-group') {
				previous.items.push(block);
				continue;
			}

			if (previous && isToolCallsActivity(previous)) {
				grouped[grouped.length - 1] = { type: 'activity-group', items: [previous, block] };
				continue;
			}
		}

		grouped.push(block);
	}

	return grouped;
};

const getToolCallLabel = (block: ActivityBlock, index: number) =>
	block.attributes.name ? getToolLabel(block.attributes.name) : block.summary || `第 ${index + 1} 步`;

// "terminal · npm test" instead of "terminal": the call's input as one line.
const getToolCallPreviewText = (block: ActivityBlock, max = 72) => {
	const args = parseJsonLike(block.attributes.arguments ?? '');
	if (args === '' || args === null || args === undefined) return '';
	let text = '';
	if (typeof args === 'string') {
		text = args;
	} else if (args && typeof args === 'object' && !Array.isArray(args)) {
		const entries = Object.entries(args as Record<string, unknown>);
		if (entries.length === 1 && typeof entries[0][1] === 'string') {
			text = entries[0][1] as string;
		} else if (entries.length > 0) {
			text = JSON.stringify(maskSensitiveValue(args));
		}
	} else {
		text = JSON.stringify(args);
	}
	return truncatePlainText(text.replace(/\s+/g, ' ').trim(), max);
};

const getToolCallOutcomeStatus = (block: ActivityBlock): 'success' | 'error' | null => {
	const state = getToolCallOutcomeState(block);
	return state === 'error' ? 'error' : state === 'success' ? 'success' : null;
};

const getToolCallDurationText = (block: ActivityBlock) => {
	const result = parseJsonLike(block.attributes.result ?? '');
	if (!result || typeof result !== 'object' || Array.isArray(result)) return '';
	const seconds = Number((result as Record<string, unknown>).duration);
	if (!Number.isFinite(seconds) || seconds <= 0) return '';
	return formatToolDuration(seconds);
};

const renderActivityGroupBlock = (block: Extract<ParsedBlock, { type: 'activity-group' }>) => {
	const total = block.items.length;
	const states = block.items.map((item) => getToolCallOutcomeState(item));
	const failedCount = states.filter((state) => state === 'error').length;
	const interruptedCount = states.filter((state) => state === 'interrupted').length;
	// "技能 20 · 终端 6", not every name in a row (same words as the run summary).
	const names = truncatePlainText(
		summarizeToolNames(
			block.items.map((item, index) => item.attributes.name || getToolCallLabel(item, index))
		),
		56
	);
	const groupStatus =
		failedCount > 0
			? `${failedCount} 个失败`
			: interruptedCount > 0
				? '已中断'
				: '已完成';
	const tone =
		failedCount > 0 ? THEME.danger : interruptedCount > 0 ? THEME.accent : THEME.success;

	const rows = block.items
		.map((item, index) => {
			const itemState = states[index];
			const itemDone = item.attributes.done === 'true';
			const itemPreview = getToolCallPreviewText(item);
			const itemDuration = itemDone ? getToolCallDurationText(item) : '';
			return `<details style="${escapeAttribute(
				toStyle({
					background: THEME.surface,
					border: `1px solid ${THEME.borderSubtle}`,
					'border-radius': '10px',
					overflow: 'hidden'
				})
			)}"><summary style="${escapeAttribute(
				toStyle({
					cursor: 'pointer',
					padding: '9px 12px',
					display: 'flex',
					'align-items': 'center',
					gap: '9px',
					color: THEME.text,
					'font-size': '12.5px',
					'font-weight': 700
				})
			)}"><span style="${escapeAttribute(
				toStyle({
					width: '20px',
					height: '20px',
					display: 'inline-flex',
					'align-items': 'center',
					'justify-content': 'center',
					'border-radius': '7px',
					background: THEME.panel,
					color: THEME.muted,
					'font-size': '11px',
					'flex-shrink': 0
				})
			)}">${index + 1}</span><span style="${escapeAttribute(
				toStyle({
					flex: 1,
					'min-width': 0,
					overflow: 'hidden',
					'text-overflow': 'ellipsis',
					'white-space': 'nowrap'
				})
			)}">${escapeHtml(getToolCallLabel(item, index))}${
				itemPreview
					? `<span style="${escapeAttribute(
							toStyle({
								'margin-left': '8px',
								color: THEME.muted,
								'font-weight': 500,
								'font-family': 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
								'font-size': '11.5px'
							})
						)}">${escapeHtml(itemPreview)}</span>`
					: ''
			}</span>${
				itemDuration
					? `<span style="${escapeAttribute(
							toStyle({
								color: THEME.muted,
								'font-size': '11px',
								'font-weight': 500,
								'flex-shrink': 0,
								'font-variant-numeric': 'tabular-nums'
							})
						)}">${escapeHtml(itemDuration)}</span>`
					: ''
			}<span style="${escapeAttribute(
				toStyle({
					color: TOOL_STATE_TONES[itemState],
					'font-size': '11px',
					'font-weight': 700,
					'flex-shrink': 0
				})
			)}">${TOOL_STATE_LABELS[itemState]}</span></summary><div style="${escapeAttribute(
				toStyle({ display: 'grid', gap: '10px', padding: '0 12px 12px' })
			)}">${renderActivityContent(item)}</div></details>`;
		})
		.join('');

	return `<details data-halo-block="activity-group" data-halo-activity-type="tool_calls" style="${escapeAttribute(
		toStyle({
			margin: '4px 0',
			background: `linear-gradient(135deg, ${THEME.primarySoft}, ${THEME.surface})`,
			border: `1px solid ${THEME.borderSubtle}`,
			'border-radius': '14px',
			overflow: 'hidden'
		})
	)}"><summary style="${escapeAttribute(
		toStyle({
			cursor: 'pointer',
			padding: '12px 14px',
			display: 'flex',
			'align-items': 'center',
			gap: '10px',
			color: THEME.text,
			'font-size': '13px',
			'font-weight': 700
		})
	)}"><span style="${escapeAttribute(
		toStyle({
			width: '24px',
			height: '24px',
			display: 'inline-flex',
			'align-items': 'center',
			'justify-content': 'center',
			'border-radius': '9px',
			background: THEME.surface,
			color: tone,
			border: `1px solid ${THEME.borderSubtle}`,
			'font-size': '12px',
			'flex-shrink': 0
		})
	)}">${TOOL_ICON_SVG}</span><span style="${escapeAttribute(
		toStyle({
			flex: 1,
			'min-width': 0,
			overflow: 'hidden',
			'text-overflow': 'ellipsis',
			'white-space': 'nowrap'
		})
	)}">${total} 步${
		names
			? `<span style="${escapeAttribute(
					toStyle({
						color: THEME.muted,
						'font-weight': 500,
						'margin-left': '8px',
						'font-size': '12px'
					})
				)}">${escapeHtml(names)}</span>`
			: ''
	}</span><span style="${escapeAttribute(
		toStyle({ color: tone, 'font-size': '12px', 'font-weight': 700, 'flex-shrink': 0 })
	)}">${escapeHtml(groupStatus)}</span></summary><div style="${escapeAttribute(
		toStyle({
			display: 'grid',
			gap: '8px',
			padding: '0 14px 14px'
		})
	)}">${rows}</div></details>`;
};

// Same content, same markup: a random id made every render a new string, and
// the headings binding in ContentRenderer re-rendered the answer until the page
// froze.
const hashText = (value: string): string => {
	let hash = 0x811c9dc5;
	for (let i = 0; i < value.length; i += 1) {
		hash ^= value.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(36);
};

const renderBlock = (block: ParsedBlock, blockId: string) => {
	switch (block.type) {
		case 'heading': {
			const tag = headingTag(block.level);
			const heading = renderFlowBlock(tag, renderInline(block.text), {
				margin: 0,
				color: THEME.text,
				'font-size': headingFontSize(block.level),
				'font-weight': 800,
				'line-height': 1.35,
				'letter-spacing': '-0.012em'
			});

			return `<div style="${escapeAttribute(
				toStyle({
					margin: block.level <= 2 ? '18px 0 4px' : '12px 0 2px',
					padding: block.level <= 2 ? '0 0 8px' : 0,
					display: 'flex',
					'align-items': 'center',
					gap: '10px',
					'border-bottom': block.level <= 2 ? `1px solid ${THEME.borderSubtle}` : undefined
				})
			)}"><span style="${escapeAttribute(
				toStyle({
					width: block.level <= 2 ? '5px' : '4px',
					height: block.level <= 2 ? '24px' : '18px',
					'border-radius': '999px',
					background: `linear-gradient(180deg, ${THEME.primary}, ${THEME.primaryLight})`,
					'box-shadow': THEME.headingGlow,
					'flex-shrink': 0
				})
			)}"></span>${heading}</div>`;
		}

		case 'paragraph':
			if (isEmphasisParagraph(block.text)) {
				return renderFeatureBlock(
					'highlight',
					`<p style="${escapeAttribute(
						toStyle({
							margin: 0,
							color: THEME.text,
							'font-size': '14.5px',
							'line-height': 1.82,
							'font-weight': 650
						})
					)}">${renderInline(block.text)}</p>`,
					{
						margin: '2px 0',
						padding: '12px 14px',
						background: `linear-gradient(135deg, ${THEME.primarySoft}, ${THEME.surface})`,
						border: `1px solid ${THEME.borderSubtle}`,
						'border-left': `4px solid ${THEME.primary}`,
						'border-radius': '14px'
					}
				);
			}

			return renderFlowBlock('p', renderInline(block.text), {
				margin: 0,
				color: THEME.text,
				'font-size': '14.5px',
				'line-height': 1.82
			});

		case 'quote':
			return renderFeatureBlock(
				'quote',
				`<blockquote style="${escapeAttribute(
					toStyle({ margin: 0, color: THEME.text, 'font-size': '14px', 'line-height': 1.78 })
				)}">${renderInline(block.text)}</blockquote>`,
				{
					margin: '4px 0',
					padding: '14px 16px',
					background: `linear-gradient(135deg, ${THEME.accentSoft}, ${THEME.surface})`,
					border: `1px solid ${THEME.borderSubtle}`,
					'border-left': `4px solid ${THEME.accent}`,
					'border-radius': '14px'
				}
			);

		case 'list': {
			const tag = block.ordered ? 'ol' : 'ul';
			const items = block.items
				.map((item, index) => {
					const marker = block.ordered ? `${(block.start ?? 1) + index}` : '';
					return `<li style="${escapeAttribute(toStyle({ margin: '7px 0', padding: 0, display: 'flex', gap: '10px', 'align-items': 'flex-start' }))}"><span style="${escapeAttribute(
						toStyle({
							width: block.ordered ? '22px' : '8px',
							height: block.ordered ? '22px' : '8px',
							'margin-top': block.ordered ? '1px' : '8px',
							'border-radius': '999px',
							background: block.ordered ? THEME.primarySoft : THEME.primary,
							color: THEME.primary,
							border: block.ordered ? `1px solid ${THEME.borderSubtle}` : undefined,
							display: 'inline-flex',
							'align-items': 'center',
							'justify-content': 'center',
							'font-size': '11px',
							'font-weight': 800,
							'flex-shrink': 0
						})
					)}">${escapeHtml(marker)}</span><span style="${escapeAttribute(toStyle({ flex: 1 }))}">${renderInline(item)}</span></li>`;
				})
				.join('');

			const list = renderFlowBlock(tag, items, {
				margin: 0,
				padding: 0,
				'list-style': 'none',
				color: THEME.text,
				'font-size': '14.5px',
				'line-height': 1.78
			});
			// a list of sources (every item one link): marked for the sci-fi layer's source strips
			return block.ordered && isSourceListText(block.items)
				? list.replace(/^<ol /, '<ol data-halo-sources="" ')
				: list;
		}

		case 'code': {
			const codeBlockId = `code-${blockId}`;
			const escapedCode = escapeHtml(block.text);

			const buttonStyle = escapeAttribute(
				toStyle({
					background: 'transparent',
					border: 'none',
					color: THEME.codeText,
					cursor: 'pointer',
					padding: '4px 8px',
					'font-size': '14px',
					opacity: 0.7,
					transition: 'opacity 0.2s'
				})
			);
			const copyButton = `<button type="button" data-halo-copy-id="${codeBlockId}" title="复制代码" aria-label="复制代码" style="${buttonStyle}">📋</button>`;

			const header = block.lang
				? `<div style="${escapeAttribute(
						toStyle({
							color: THEME.codeText,
							opacity: 0.76,
							'font-size': '12px',
							padding: '10px 14px 0',
							display: 'flex',
							'justify-content': 'space-between',
							'align-items': 'center'
						})
					)}">${escapeHtml(block.lang)}${copyButton}</div>`
				: `<div style="${escapeAttribute(
						toStyle({
							padding: '10px 14px 0',
							display: 'flex',
							'justify-content': 'flex-end'
						})
					)}">${copyButton}</div>`;

			const preStyle = escapeAttribute(
				toStyle({
					margin: 0,
					padding: '8px 14px 14px',
					overflow: 'auto',
					background: 'transparent',
					color: THEME.codeText,
					'font-size': '13px',
					'line-height': 1.65,
					'white-space': 'pre-wrap',
					'word-wrap': 'break-word',
					'overflow-wrap': 'break-word'
				})
			);

			return renderFeatureBlock(
				'code',
				`${header}<pre id="${codeBlockId}" data-halo-code="true" style="${preStyle}"><code>${escapedCode}</code></pre>`,
				{
					margin: '4px 0',
					background: THEME.codeBg,
					'border-radius': '14px',
					overflow: 'hidden',
					'box-shadow': THEME.shadowLg
				}
			);
		}

		case 'table': {
			const headers = block.headers
				.map(
					(header) =>
						`<th style="${escapeAttribute(toStyle({ padding: '8px 10px', border: `1px solid ${THEME.borderSubtle}`, background: THEME.primarySoft, color: THEME.text, 'font-size': '12px', 'text-align': 'left' }))}">${renderInline(header)}</th>`
				)
				.join('');
			const rows = block.rows
				.map(
					(row) =>
						`<tr>${row
							.map(
								(cell) =>
									`<td style="${escapeAttribute(toStyle({ padding: '8px 10px', border: `1px solid ${THEME.borderSubtle}`, color: THEME.text, 'font-size': '13px', 'vertical-align': 'top' }))}">${renderInline(cell)}</td>`
							)
							.join('')}</tr>`
				)
				.join('');

			return renderFeatureBlock(
				'table',
				`<div style="${escapeAttribute(toStyle({ overflow: 'auto', 'max-width': '100%' }))}"><table style="${escapeAttribute(toStyle({ width: '100%', 'border-collapse': 'collapse' }))}"><thead><tr>${headers}</tr></thead><tbody>${rows}</tbody></table></div>`,
				{
					margin: '4px 0',
					background: THEME.surface,
					border: `1px solid ${THEME.borderSubtle}`,
					'border-radius': '14px',
					overflow: 'hidden',
					'box-shadow': THEME.shadowMd
				}
			);
		}

		case 'divider':
			return `<hr data-halo-block="divider" style="${escapeAttribute(
				toStyle({
					margin: '6px 0',
					border: 0,
					height: '1px',
					background: `linear-gradient(90deg, transparent, ${THEME.borderSubtle}, transparent)`
				})
			)}">`;

		case 'media':
			return `<div data-halo-block="media"><${block.tag} src="${escapeAttribute(block.src)}" controls preload="${
				block.tag === 'video' ? 'none' : 'metadata'
			}"${
				block.tag === 'video'
					? `${storedFileId(block.src) ? ` poster="${escapeAttribute(videoThumbUrl(storedFileId(block.src)))}"` : ''} playsinline`
					: ''
			} style="${escapeAttribute(
				block.tag === 'video'
					? toStyle({ 'max-width': '100%', 'max-height': '70vh', 'border-radius': '12px', background: '#000' })
					: toStyle({ width: '100%', 'max-width': '520px' })
			)}"></${block.tag}></div>`;

		case 'activity':
			return renderActivityBlock(block);

		case 'activity-group':
			return renderActivityGroupBlock(block);
	}
};

export const isKnownInlineHtmlFormatFragment = (content: unknown): content is string =>
	typeof content === 'string' &&
	/(data-html-render-mcp\s*=\s*["']inline["']|data-halo-response-html-format\s*=\s*["']inline["'])/i.test(
		content
	);

export const renderResponseHtmlFormat = (
	content: string,
	options: ResponseHtmlFormatOptions = {}
): string => {
	const root = typeof options.vaultRoot === 'string' ? options.vaultRoot : '';
	const hubOrigin = typeof options.hubOrigin === 'string' ? options.hubOrigin : '';
	noteLinks = root && hubOrigin && hubNoteUrl('x.md', hubOrigin) ? { root, hubOrigin } : null;
	try {
		return renderResponseHtml(content);
	} finally {
		noteLinks = null;
	}
};

const renderResponseHtml = (content: string): string => {
	const normalized = normalizeText(content);
	if (!normalized) {
		return '';
	}

	if (isKnownInlineHtmlFormatFragment(normalized)) {
		return normalized;
	}

	const blocks = groupToolCallBlocks(parseBlocks(normalized));
	if (blocks.length === 0) {
		return '';
	}

	const fragmentId = hashText(normalized);
	const body = blocks.map((block, index) => renderBlock(block, `${fragmentId}-${index}`)).join('');
	const root = `<div data-halo-response-html-format="inline" style="${escapeAttribute(
		toStyle({
			margin: '8px 0',
			padding: '1px',
			background: `linear-gradient(135deg, ${THEME.primarySoft}, ${THEME.bg} 48%, ${THEME.accentSoft})`,
			color: THEME.text,
			border: `1px solid ${THEME.borderSubtle}`,
			'border-radius': '20px',
			'box-shadow': THEME.shadow,
			'font-family':
				"var(--font-sans, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif)",
			'line-height': 1.6,
			'max-width': '100%',
			overflow: 'hidden'
		})
	)}"><div style="${escapeAttribute(
		toStyle({
			background: THEME.surface,
			'border-radius': '19px',
			padding: '22px 24px'
		})
	)}"><div style="${escapeAttribute(toStyle({ display: 'flex', 'flex-direction': 'column', gap: '12px' }))}">${body}</div></div></div>`;

	return compactHtml(root);
};
