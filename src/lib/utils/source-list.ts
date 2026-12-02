/**
 * A list of sources: an ordered list whose every item is one link and nothing else, the way a
 * search reply ends ("资料来源" / "Sources" followed by `1. [title](url)` lines). Both renderings
 * mark such a list with `data-halo-sources` and the sci-fi layer draws it as numbered source
 * strips (scifi-instruments.css). Recognising the shape is all this does: the reply's text is
 * not changed.
 */

// [label](target) or [label](<target with spaces>), optionally with a "title"; not an image.
const LINK_ONLY = /^\[[^\]\n]{1,200}\]\((?:<[^<>\n]+>|[^)\s]+)(?:\s+"[^"]*")?\)$/;

/** One list item in markdown source (the formatted card's parser hands these over). */
export const isLinkOnlyText = (text: unknown): boolean =>
	typeof text === 'string' && LINK_ONLY.test(text.trim());

export const isSourceListText = (items: unknown): boolean =>
	Array.isArray(items) && items.length > 0 && items.every(isLinkOnlyText);

type InlineToken = { type?: string; raw?: string; tokens?: InlineToken[] };
type ListItemToken = { task?: boolean; tokens?: InlineToken[] };

const isBlank = (token: InlineToken) =>
	token.type === 'space' || (token.type === 'text' && !token.raw?.trim());

/** One item of a marked list token: a single text (or paragraph) holding a single link. */
const isLinkOnlyItem = (item: ListItemToken): boolean => {
	if (!item || item.task) return false;
	const blocks = (item.tokens ?? []).filter((token) => token.type !== 'space');
	if (blocks.length !== 1 || !['text', 'paragraph'].includes(blocks[0].type ?? '')) return false;
	const inline = (blocks[0].tokens ?? []).filter((token) => !isBlank(token));
	return inline.length === 1 && inline[0].type === 'link';
};

/** A marked `list` token (MarkdownTokens.svelte). */
export const isSourceListToken = (
	token: { ordered?: boolean; items?: ListItemToken[] } | null | undefined
): boolean =>
	Boolean(token?.ordered) &&
	Array.isArray(token?.items) &&
	token.items.length > 0 &&
	token.items.every(isLinkOnlyItem);
