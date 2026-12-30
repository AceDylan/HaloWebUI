/**
 * What the image studio's gallery says under a picture and where it says the picture came from.
 * The stored prompt is never changed: it is what was sent, and the preview and the search use it.
 */

export type GalleryOrigin = 'workbench' | 'chat' | 'hermes' | 'team';

/** The 来源 filter, in the order shown; '' is 全部. Matches models/image_studio.py GALLERY_ORIGINS. */
export const GALLERY_ORIGIN_FILTERS: { value: '' | GalleryOrigin; zh: string; en: string }[] = [
	{ value: '', zh: '全部', en: 'All' },
	{ value: 'workbench', zh: '工作台', en: 'Studio' },
	{ value: 'chat', zh: '对话', en: 'Chats' },
	{ value: 'hermes', zh: 'Hermes', en: 'Hermes' },
	{ value: 'team', zh: '协作', en: 'Teams' }
];

type GalleryOriginFields = { source?: unknown; teamId?: unknown; chatId?: unknown };

/** Hermes's pictures say so; a team result's has teamId, a chat's chatId; the rest are the studio's. */
export const galleryOrigin = (image: GalleryOriginFields): GalleryOrigin => {
	if (`${image.source ?? ''}`.trim().toLowerCase() === 'hermes') return 'hermes';
	if (`${image.teamId ?? ''}`.trim()) return 'team';
	if (`${image.chatId ?? ''}`.trim()) return 'chat';
	return 'workbench';
};

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

// An edit sent with its instructions: 「这是图片编辑任务，不是从零生成。…本轮修改：<the request>」
const EDIT_TASK = /这是图片编辑任务/;
const EDIT_REQUEST = /本轮修改\s*[：:]/g;
// A generation prompt built from a template: Hermes's illustration template (team results) or
// the hand-drawn infographic fallback (integrations/hermes-plugin/halowebui-teams/illustrate.py).
const TEMPLATE_PROMPT =
	/^\s*(?:Create a new image from scratch\.|\[System \/ Prompt\]|请把下面的内容画成一张手绘风格的信息图)/i;
const TEMPLATE_TITLE = /^\s*标题\s*[：:]\s*(.+)$/m;

const editRequest = (prompt: string): string => {
	let rest = '';
	for (const match of prompt.matchAll(EDIT_REQUEST)) rest = prompt.slice((match.index ?? 0) + match[0].length);
	return oneLine(rest);
};

const templateContent = (prompt: string): string => {
	const title = prompt.match(TEMPLATE_TITLE)?.[1];
	if (title && oneLine(title)) return oneLine(title);
	const lines = prompt.split('\n').map(oneLine).filter(Boolean);
	return lines.length > 1 ? lines[lines.length - 1] : '';
};

/**
 * The words under a gallery picture: its title; for an edit, the request of that turn; for a
 * template's prompt, the chat's title, else what was put into the template; else the prompt.
 */
export const galleryCaption = (image: { title?: unknown; prompt?: unknown; chatTitle?: unknown }): string => {
	const title = oneLine(`${image.title ?? ''}`);
	if (title) return title;
	const prompt = `${image.prompt ?? ''}`;
	if (EDIT_TASK.test(prompt)) {
		const request = editRequest(prompt);
		if (request) return request;
	}
	if (TEMPLATE_PROMPT.test(prompt)) {
		const chatTitle = oneLine(`${image.chatTitle ?? ''}`);
		if (chatTitle) return chatTitle;
		const content = templateContent(prompt);
		if (content) return content;
	}
	return oneLine(prompt);
};

const RATIO_IN_TEXT = /(\d+(?:\.\d+)?)\s*[x×*:：/]\s*(\d+(?:\.\d+)?)/i;
const ratioValueOf = (text: unknown): number | null => {
	const match = `${text ?? ''}`.match(RATIO_IN_TEXT);
	if (!match) return null;
	const [width, height] = [Number(match[1]), Number(match[2])];
	return width > 0 && height > 0 ? width / height : null;
};

/**
 * Which of `ratios` a picture's recorded size is (real pixels like 1254x1254, a ratio like 9:16,
 * or 「竖版 2:3」), allowing 3% for the pixels a model rounds to (`tolerance`); null when none is
 * close or the size says no shape (自动 / auto).
 */
export const closestRatio = (size: unknown, ratios: string[], tolerance = 0.03): string | null => {
	const value = ratioValueOf(size);
	if (!value) return null;
	let best: string | null = null;
	let bestDiff = Infinity;
	for (const ratio of ratios) {
		const candidate = ratioValueOf(ratio);
		if (!candidate) continue;
		const diff = Math.abs(Math.log(value / candidate));
		if (diff < bestDiff) {
			best = ratio;
			bestDiff = diff;
		}
	}
	return bestDiff <= tolerance ? best : null;
};
