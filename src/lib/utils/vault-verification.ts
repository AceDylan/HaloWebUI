// Only these labels are presentation data, never render a frontmatter value as markup.
// Older runs did not save a status, so absence is not evidence of a human review.
// Agent-written notes are almost all `status: verified`: only drafts and an author's
// explicit review get a visible label, the ordinary cases stay quiet (empty string).
const labels = {
	ai_draft: 'AI 整理 · 待核实',
	draft: '草稿 · 待核实',
	human_verified: '笔记作者标记：已人工核实',
	marked_verified: '',
	unknown: ''
} as const;

export type VaultVerification = keyof typeof labels;
export const vaultVerificationLabel = (value?: VaultVerification): string =>
	value && Object.prototype.hasOwnProperty.call(labels, value) ? labels[value] : labels.unknown;
