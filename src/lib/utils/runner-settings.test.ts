import { describe, expect, it } from 'vitest';
import type { HermesRunnerRow } from '$lib/apis/hermes';
import {
	effortRequired,
	rebaseRunnerDrafts,
	runnerChanges,
	runnerDraftsFrom,
	searchModels,
	withModel
} from './runner-settings';

const row = (over: Partial<HermesRunnerRow>): HermesRunnerRow => ({
	name: 'codex',
	label: 'codex',
	engine: 'Codex',
	scope: '',
	editable: true,
	reason: '',
	model: 'gpt-a',
	effort: 'high',
	default_model: null,
	effort_optional: true,
	models: [
		{ id: 'gpt-a', name: 'GPT-A', efforts: ['low', 'high', 'ultra'], common: true },
		{ id: 'gpt-b', efforts: ['low'], common: true },
		{ id: 'relay/other' }
	],
	efforts: ['low', 'medium', 'high'],
	models_at: 0,
	error: '',
	...over
});
const offiagy = row({
	name: 'offiagy',
	model: '',
	effort: '',
	default_model: 'AGY 默认',
	effort_optional: false,
	efforts: [],
	models: [
		{ id: 'neon', efforts: ['low', 'high', 'xhigh'] },
		{ id: 'orchestrator', efforts: [] }
	]
});

describe('runner settings', () => {
	it('keeps the effort when the new model takes it, drops it when not', () => {
		const draft = { model: 'gpt-a', effort: 'high' };
		expect(withModel(row({}), draft, 'gpt-b')).toEqual({ model: 'gpt-b', effort: '' });
		// a model that lists none: the runner's own efforts apply
		expect(withModel(row({}), draft, 'relay/other')).toEqual({
			model: 'relay/other',
			effort: 'high'
		});
	});

	it('names an effort for a model whose id carries it', () => {
		expect(withModel(offiagy, { model: '', effort: '' }, 'neon')).toEqual({
			model: 'neon',
			effort: 'high'
		});
		expect(effortRequired(offiagy, 'neon')).toBe(true);
		expect(withModel(offiagy, { model: 'neon', effort: 'low' }, 'orchestrator').effort).toBe('');
		expect(withModel(offiagy, { model: 'neon', effort: 'low' }, '')).toEqual({
			model: '',
			effort: ''
		});
	});

	it('sends what changed with the values it was read at', () => {
		const reclaude = row({ name: 'reclaude', model: 'opus', follow: true });
		const relay = row({ name: 'cchclaude', model: 'opus-5', long_context: true });
		const rows = [row({}), reclaude, relay];
		const drafts = runnerDraftsFrom(rows);
		expect(runnerChanges(rows, drafts)).toEqual({ changes: {}, items: [] });
		drafts.codex = { model: 'gpt-b', effort: '' };
		drafts.reclaude = { model: 'opus', effort: 'high', follow: false };
		drafts.cchclaude = { ...drafts.cchclaude, long_context: false };
		const out = runnerChanges(rows, drafts);
		expect(out.changes.codex).toEqual({
			model: 'gpt-b',
			effort: '',
			was: { model: 'gpt-a', effort: 'high' }
		});
		expect(out.changes.reclaude.was).toEqual({ model: 'opus', effort: 'high', follow: true });
		expect(out.items.map((item) => item.line)).toEqual([
			'codex：gpt-a · 高 → gpt-b',
			'reclaude：跟随 officlaude → opus · 高',
			'cchclaude：opus-5（1M） · 高 → opus-5 · 高'
		]);
	});

	it('keeps edits over newly read values and takes the rest', () => {
		const before = [row({}), row({ name: 'agy', model: 'x' })];
		const drafts = { ...runnerDraftsFrom(before), codex: { model: 'gpt-b', effort: 'low' } };
		const next = [row({ effort: 'low' }), row({ name: 'agy', model: 'y' })];
		const out = rebaseRunnerDrafts(before, drafts, next);
		expect(out.codex).toEqual({ model: 'gpt-b', effort: 'low' });
		expect(out.agy.model).toBe('y');
	});

	it('searches by every word, usual names first', () => {
		const models = [
			{ id: 'x/claude-opus-5' },
			{ id: 'claude-opus-5', common: true },
			{ id: 'gpt-5' }
		];
		expect(searchModels(models, 'OPUS 5').map((m) => m.id)).toEqual([
			'claude-opus-5',
			'x/claude-opus-5'
		]);
		expect(searchModels(models, '  ')).toEqual([]);
	});
});
