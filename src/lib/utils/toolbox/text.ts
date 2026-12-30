// 文字整理: turn a model's Markdown, or text copied out of a PDF, into something to paste elsewhere.

export type TidyOptions = {
	markdown: boolean;
	emoji: boolean;
	blankLines: boolean;
	joinLines: boolean;
	spacing: boolean;
	punctuation: boolean;
	width: boolean;
	dedupe: boolean;
};

export const TIDY_OPTIONS: { key: keyof TidyOptions; label: string; hint: string }[] = [
	{ key: 'markdown', label: '去 Markdown 符号', hint: '去掉 #、**、```、表格线，只留文字' },
	{ key: 'emoji', label: '去表情', hint: '去掉 emoji' },
	{ key: 'blankLines', label: '去空行', hint: '段落之间不留空行' },
	{ key: 'joinLines', label: '合并断行', hint: '从 PDF 复制出来、一句断成几行的，接回一段' },
	{ key: 'spacing', label: '中英文加空格', hint: '「用AI写」变成「用 AI 写」' },
	{ key: 'punctuation', label: '标点改中文', hint: '中文后面的 , . ? 改成 ，。？' },
	{ key: 'width', label: '全角转半角', hint: 'ＡＢＣ１２３ 变成 ABC123' },
	{ key: 'dedupe', label: '去重复行', hint: '一样的行只留第一次出现的' }
];

export const defaultTidy = (): TidyOptions => ({
	markdown: true,
	emoji: false,
	blankLines: false,
	joinLines: false,
	spacing: false,
	punctuation: false,
	width: false,
	dedupe: false
});

const CJK = '\\u3400-\\u9fff\\uf900-\\ufaff';

/** Markdown's marks gone, its words, line breaks and list numbers kept. Code is left as written. */
export const stripMarkdown = (text: string): string => {
	const kept: string[] = [];
	// Private-use marks: what is already plain text must not be read as Markdown again.
	const keep = (value: string) => `\ue000${kept.push(value) - 1}\ue001`;
	let out = text
		.replace(/[\ue000\ue001]/g, '')
		.replace(
			/^([ \t]*)(`{3,}|~{3,})[^\n]*\n([\s\S]*?)(?:\n[ \t]*\2[`~]*[ \t]*(?=\n|$)|$(?![\s\S]))/gm,
			(_m, _i, _f, code) => keep(code)
		)
		.replace(/(`+)([^`\n]|[^`\n][^\n]*?[^`\n])\1(?!`)/g, (_m, _t, code) =>
			keep(code.trim() || code)
		)
		.replace(/\\([\\`*_{}[\]()#+\-.!|~>])/g, (_m, mark) => keep(mark));
	out = out
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
		.replace(/\[([^\]\n]+)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"\n]*")?\s*\)/g, (_m, label, url) =>
			label === url || /^#/.test(url) ? label : `${label}（${keep(url)}）`
		)
		.replace(/<((?:https?:\/\/|mailto:)[^>\s]+)>/g, (_m, url) => keep(url))
		.replace(/https?:\/\/[^\s<>（）]+/g, (url) => keep(url))
		.replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$\n?/gm, (line) =>
			line.includes('|') ? '' : line
		)
		.replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_m, row) =>
			row
				.split('|')
				.map((cell: string) => cell.trim())
				.join('\t')
		)
		.replace(/^[ \t]{0,3}(?:[-*_][ \t]*){3,}$/gm, '')
		.replace(/^[ \t]{0,3}#{1,6}[ \t]+(.*?)[ \t]*#*[ \t]*$/gm, '$1')
		.replace(/^[ \t]{0,3}(?:>[ \t]?)+/gm, '')
		.replace(
			/^([ \t]*)[-*+][ \t]+\[([ xX])\][ \t]+/gm,
			(_m, indent, done) => `${indent}${done === ' ' ? '☐' : '☑'} `
		)
		.replace(/^([ \t]*)[-*+][ \t]+/gm, '$1• ')
		.replace(/(\*\*\*|___)(?=\S)([^\n]*?\S)\1/g, '$2')
		.replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, '$1')
		.replace(/(^|[^\w])__(?=\S)([^\n]*?\S)__(?!\w)/gm, '$1$2')
		.replace(/~~(?=\S)([^\n]*?\S)~~/g, '$1')
		.replace(/==(?=\S)([^\n=]*?\S)==/g, '$1')
		.replace(/\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, '$1')
		.replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/gm, '$1$2');
	// what was kept can hold another mark (a link inside code), so the newest go back first
	for (let i = kept.length - 1; i >= 0; i--) out = out.split(`\ue000${i}\ue001`).join(kept[i]);
	return out.replace(/\n{3,}/g, '\n\n').trim();
};

const EMOJI =
	/(?:\p{Regional_Indicator}{2}|[0-9#*]\ufe0f?\u20e3|\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?(?:\u200d\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?)*)[ \t]?/gu;
/** © ® ™ and the arrows are text, not stickers. */
const TEXT_SYMBOL = /^[\u00a9\u00ae\u2122\u2194-\u21aa\u203c\u2049\u2139]/;
export const stripEmoji = (text: string) =>
	text.replace(EMOJI, (mark) => (TEXT_SYMBOL.test(mark) && !mark.includes('\ufe0f') ? mark : ''));

/** Runs `change` on everything but links and e-mail addresses. */
const outsideLinks = (text: string, change: (part: string) => string) =>
	text
		.split(/(https?:\/\/[^\s<>（）]+|[\w.+-]+@[\w-]+\.[\w.-]+)/)
		.map((part, i) => (i % 2 ? part : change(part)))
		.join('');

export const spaceMixed = (text: string) =>
	outsideLinks(text, (part) =>
		part
			.replace(new RegExp(`([${CJK}])([A-Za-z0-9@#$])`, 'g'), '$1 $2')
			.replace(new RegExp(`([A-Za-z0-9%])([${CJK}])`, 'g'), '$1 $2')
	);

const PUNCTUATION: Record<string, string> = {
	',': '，',
	'.': '。',
	'?': '？',
	'!': '！',
	':': '：',
	';': '；'
};
export const chinesePunctuation = (text: string) =>
	outsideLinks(text, (part) =>
		part
			.replace(
				new RegExp(`(?<=[${CJK}”’」』）])([,?!:;])[ \\t]*`, 'g'),
				(_m, mark) => PUNCTUATION[mark]
			)
			// 第1.2节 and file.txt keep their dot
			.replace(new RegExp(`(?<=[${CJK}”’」』）])\\.(?![.\\w])[ \\t]*`, 'g'), '。')
			.replace(new RegExp(`\\(([^()\\n]*[${CJK}][^()\\n]*)\\)`, 'g'), '（$1）')
	);

export const halfWidth = (text: string) =>
	text
		.replace(/[\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]/g, (c) =>
			String.fromCharCode(c.charCodeAt(0) - 0xfee0)
		)
		.replace(/\u3000/g, ' ');

/** A sentence broken over several lines, back in one; blank lines, lists and headings stay apart. */
export const joinBrokenLines = (text: string) =>
	text
		.split(/\n[ \t]*\n/)
		.map((block) =>
			block.split('\n').reduce((all, raw) => {
				const line = raw.trim();
				if (!all) return line;
				if (!line) return all;
				if (/^(?:[•☐☑\-*+#>|]|\d+[.)、]|[（(]?[一二三四五六七八九十]+[)）、.])/.test(line))
					return `${all}\n${line}`;
				if (/[A-Za-z]-$/.test(all) && /^[a-z]/.test(line)) return all.slice(0, -1) + line;
				const latin = /[\x21-\x7e]$/.test(all) && /^[\x21-\x7e]/.test(line);
				return all + (latin ? ' ' : '') + line;
			}, '')
		)
		.join('\n\n');

export const tidyText = (text: string, options: TidyOptions): string => {
	let out = text.replace(/\r\n?/g, '\n').replace(/[\u200b\ufeff]/g, '');
	if (options.markdown) out = stripMarkdown(out);
	if (options.emoji) out = stripEmoji(out);
	if (options.width) out = halfWidth(out);
	if (options.joinLines) out = joinBrokenLines(out);
	if (options.punctuation) out = chinesePunctuation(out);
	if (options.spacing) out = spaceMixed(out);
	let lines = out.split('\n').map((line) => line.trimEnd());
	if (options.dedupe) {
		const seen = new Set<string>();
		lines = lines.filter((line) => {
			const key = line.trim();
			if (!key) return true;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	}
	if (options.blankLines) lines = lines.filter((line) => line.trim());
	return lines
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
};

/** 字数 the way Word counts it: each Chinese character, and each run of letters or digits, is one. */
export const countText = (text: string) => {
	const han = (text.match(new RegExp(`[${CJK}]`, 'g')) ?? []).length;
	const words = (text.match(/[A-Za-z0-9]+(?:[.'’_-][A-Za-z0-9]+)*/g) ?? []).length;
	const lines = text.split('\n').filter((line) => line.trim()).length;
	return {
		words: han + words,
		chars: [...text.replace(/\s/g, '')].length,
		lines,
		/** read aloud at an unhurried 240 characters a minute */
		seconds: Math.round(((han + words) / 240) * 60)
	};
};
