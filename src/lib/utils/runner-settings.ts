// 「Runner」 on the 「Hermes 模型」 page: the default model and thinking effort each background
// runner starts with. What can be picked is what the runner itself lists (Hermes reads it from the
// CLI or its relay); a change is sent with the values the page showed, so a save never overwrites
// one made on the server in between.
import type { HermesRunnerChange, HermesRunnerModel, HermesRunnerRow } from '$lib/apis/hermes';
import { effortLabel } from './hermes-routing';

export type RunnerDraft = {
	model: string;
	effort: string;
	long_context?: boolean;
	follow?: boolean;
};
export type RunnerDrafts = Record<string, RunnerDraft>;

/** How many search results a long model list shows at once. */
export const RUNNER_SEARCH_LIMIT = 30;

const valueOf = (row: HermesRunnerRow): RunnerDraft => ({
	model: row.model,
	effort: row.effort,
	...(row.long_context === undefined ? {} : { long_context: row.long_context }),
	...(row.follow === undefined ? {} : { follow: row.follow })
});

export const runnerDraftsFrom = (rows: HermesRunnerRow[]): RunnerDrafts =>
	Object.fromEntries(rows.map((row) => [row.name, valueOf(row)]));

/** The efforts that model takes on this runner (the ones the model lists, else the runner's). */
export const runnerEfforts = (row: HermesRunnerRow, model: string): string[] =>
	row.models.find((m) => m.id === model)?.efforts ?? row.efforts;

/** A runner whose model id carries the effort has to name one; the rest may leave it to the model. */
export const effortRequired = (row: HermesRunnerRow, model: string) =>
	!row.effort_optional &&
	runnerEfforts(row, model).length > 0 &&
	!row.models.find((m) => m.id === model)?.bare;

/** Another model: the effort stays when that model takes it. */
export const withModel = (row: HermesRunnerRow, draft: RunnerDraft, model: string): RunnerDraft => {
	const efforts = runnerEfforts(row, model);
	let effort = efforts.includes(draft.effort) ? draft.effort : '';
	if (!effort && effortRequired(row, model)) {
		effort = efforts.includes('high') ? 'high' : efforts[efforts.length - 1];
	}
	return { ...draft, model, effort };
};

export const modelText = (model: HermesRunnerModel) =>
	model.name && model.name !== model.id ? `${model.name} · ${model.id}` : model.id;

/** Every word typed has to appear in the name; the best-known names come first. */
export const searchModels = (models: HermesRunnerModel[], query: string) => {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return [];
	return models
		.filter((m) => words.every((word) => modelText(m).toLowerCase().includes(word)))
		.sort((a, b) => Number(Boolean(b.common)) - Number(Boolean(a.common)));
};

export const runnerValueText = (row: HermesRunnerRow, value: RunnerDraft) => {
	if (value.follow) return '跟随 officlaude';
	const model = value.model || row.default_model || '未设置';
	const window = value.long_context ? '（1M）' : '';
	const effort = value.effort ? ` · ${effortLabel(value.effort)}` : '';
	return `${model}${window}${effort}`;
};

const same = (a: RunnerDraft, b: RunnerDraft) =>
	// while it follows officlaude its own model and effort say nothing
	a.follow && b.follow
		? true
		: a.model === b.model &&
			a.effort === b.effort &&
			Boolean(a.long_context) === Boolean(b.long_context) &&
			Boolean(a.follow) === Boolean(b.follow);

/** What the save sends, and one plain line per runner. */
export const runnerChanges = (rows: HermesRunnerRow[], drafts: RunnerDrafts) => {
	const changes: Record<string, HermesRunnerChange> = {};
	const items: { name: string; line: string }[] = [];
	for (const row of rows) {
		const draft = drafts[row.name];
		const was = valueOf(row);
		if (!draft || same(was, draft)) continue;
		changes[row.name] = { ...draft, was };
		items.push({
			name: row.name,
			line: `${row.name}：${runnerValueText(row, was)} → ${runnerValueText(row, draft)}`
		});
	}
	return { changes, items };
};

/** Newly read values, with the edits not saved yet still on top. */
export const rebaseRunnerDrafts = (
	before: HermesRunnerRow[],
	drafts: RunnerDrafts,
	next: HermesRunnerRow[]
): RunnerDrafts => {
	const edited = runnerChanges(before, drafts).changes;
	return Object.fromEntries(
		next.map((row) => [row.name, edited[row.name] ? drafts[row.name] : valueOf(row)])
	);
};
