import { describe, expect, it } from 'vitest';
import {
	readSavedComposer,
	resolveStoredWebSearchState,
	sanitizeChatImageGenerationOptions
} from './chat-composer-state';

describe('readSavedComposer', () => {
	it('is null when nothing about the composer was saved', () => {
		for (const state of [null, undefined, {}, { prompt: 'hi', systemPrompt: 'x' }]) {
			expect(readSavedComposer(state, 'off')).toBeNull();
		}
	});

	it('reads both spellings, the server one first', () => {
		const server = readSavedComposer(
			{
				selected_tool_ids: [' a ', '', null],
				image_generation_enabled: 0,
				reasoning_effort: 'HIGH'
			},
			'off'
		);
		expect(server).toMatchObject({
			selectedToolIds: ['a'],
			imageGenerationEnabled: false,
			reasoningEffort: 'high'
		});
		const local = readSavedComposer(
			{ selectedToolIds: ['b'], selected_tool_ids: ['a'], maxThinkingTokens: '1024.6' },
			'off'
		);
		expect(local).toMatchObject({ selectedToolIds: ['a'], maxThinkingTokens: 1024 });
	});

	it('tells "not saved" (undefined) from "saved as not set" (null)', () => {
		const saved = readSavedComposer({ reasoning_effort: null }, 'halo')!;
		expect(saved.reasoningEffort).toBeNull();
		expect(saved.maxThinkingTokens).toBeUndefined();
		expect(saved.selectedToolIds).toBeUndefined();
		expect(saved.toolSelectionTouched).toBeUndefined();
		expect(saved).toMatchObject({ webSearchMode: 'halo', webSearchModeSource: 'default' });
	});

	it('never restores the dispatch of an earlier message', () => {
		const saved = readSavedComposer({ hermes_options: { dispatch: 'codex', model: 'm' } }, 'off')!;
		expect(saved.hermesOptions).toMatchObject({ dispatch: '', model: 'm' });
	});
});

describe('resolveStoredWebSearchState', () => {
	it.each([
		[null, 'auto', 'default'],
		[{ webSearchMode: 'native' }, 'native', 'user'],
		[{ webSearchMode: 'native', webSearchModeSource: 'model' }, 'native', 'model'],
		[{ webSearchMode: 'nonsense' }, 'auto', 'user'],
		[{ webSearchEnabled: true }, 'halo', 'user'],
		[{ webSearchModeTouched: true }, 'auto', 'user'],
		[{ webSearchModeSource: 'nonsense' }, 'auto', 'default']
	])('%j → %s, %s', (value, mode, source) => {
		expect(resolveStoredWebSearchState(value, 'auto')).toEqual({ mode, source });
	});
});

it('keeps only known picture options that have a value', () => {
	expect(
		sanitizeChatImageGenerationOptions({ size: '1x1', n: 0, quality: '', model_ref: 'x', other: 1 })
	).toEqual({ size: '1x1', n: 0 });
	expect(sanitizeChatImageGenerationOptions(['size'])).toEqual({});
});
