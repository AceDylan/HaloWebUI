// The 色卡 in an image prompt (backend utils/studio_prep.py, IMAGE_COLOUR_CARD): the #RRGGBB values
// in the text with the role written before each, for the studio to show as swatches.

export type PaletteColor = { hex: string; role: string };

const PALETTE_MAX = 12;
const ROLE_MAX_CHARS = 12;

/** The words right before a colour: 「- 云隙暖光 #F6D98D」, 「主色：#7CB6E8」, 「辅助色 #8AA0E3、暗部色 #1B2752」. */
const roleOf = (before: string): string => {
	const role = (before.split(/[、，,；;。|\n]/).pop() ?? '')
		.replace(/^\s*(?:[-*•·]|\d+[.、)])\s*/, '')
		.replace(/[\s:：=（(【[“"'*`]+$/, '')
		.replace(/^[\s)）】\]”"'*`]+/, '')
		.replace(/^.*[:：]\s*/, '')
		.trim();
	return role.length <= ROLE_MAX_CHARS ? role : '';
};

export const promptPalette = (prompt: string | null | undefined): PaletteColor[] => {
	const colors = new Map<string, PaletteColor>();
	let from = 0;
	for (const match of String(prompt ?? '').matchAll(/#[0-9a-f]{6}(?![0-9a-z])/gi)) {
		const hex = match[0].toUpperCase();
		const role = roleOf(match.input!.slice(from, match.index));
		from = match.index! + match[0].length;
		if (!colors.has(hex)) colors.set(hex, { hex, role });
	}
	return [...colors.values()].slice(0, PALETTE_MAX);
};
