/**
 * Skill tags in a chat prompt (`<$skill-id|label>`): the ids a text names, the text without
 * them, and comparing two id lists. Pure helpers moved verbatim out of Chat.svelte.
 */

export const arraysEqual = (left: string[] = [], right: string[] = []) =>
	left.length === right.length && left.every((value, index) => value === right[index]);

export const extractSkillIdsFromText = (text: string) => {
	const matches = [...String(text ?? '').matchAll(/<\$([\w.\-:/]+)(?:\|[^>]+)?>/g)];
	return Array.from(
		new Set(matches.map((match) => String(match?.[1] ?? '').trim()).filter(Boolean))
	);
};

export const stripSkillTagsFromText = (text: string) =>
	String(text ?? '')
		.replace(/<\$([\w.\-:/]+)(?:\|[^>]+)?>\s*/g, '')
		.trim();
