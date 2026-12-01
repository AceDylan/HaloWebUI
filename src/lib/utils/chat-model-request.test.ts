import { describe, expect, it } from 'vitest';

import {
	getChatModelSelectionHints,
	getMessageModelIndex,
	getModelDefaultReasoningEffort,
	getModelRequestId,
	getModelResolutionDetail,
	getUniqueModelIds,
	isBlockingModelResolution,
	normalizeReasoningEffortValue,
	normalizeThinkingTokenValue
} from './chat-model-request';
import { arraysEqual, extractSkillIdsFromText, stripSkillTagsFromText } from './chat-skill-tags';

// The model-request and skill-tag helpers that used to live inside Chat.svelte, called directly.

describe('model request helpers', () => {
	it('reads the server’s model-connection answer and nothing else', () => {
		expect(
			getModelResolutionDetail({
				detail: {
					code: 'model_connection_ambiguous',
					message: 'pick one',
					requested_model_id: 'gpt',
					candidates: [' a.gpt ', '', 'b.gpt']
				}
			})
		).toEqual({
			code: 'model_connection_ambiguous',
			message: 'pick one',
			requestedModelId: 'gpt',
			candidates: ['a.gpt', 'b.gpt']
		});
		expect(getModelResolutionDetail({ code: 'model_connection_stale' })?.code).toBe(
			'model_connection_stale'
		);
		expect(getModelResolutionDetail({ detail: { code: 'other' } })).toBe(null);
		expect(getModelResolutionDetail('model_connection_stale')).toBe(null);
	});

	it('blocks on stale or ambiguous resolutions only', () => {
		expect(isBlockingModelResolution({ status: 'stale' } as never)).toBe(true);
		expect(isBlockingModelResolution({ status: 'ambiguous' } as never)).toBe(true);
		expect(isBlockingModelResolution({ status: 'resolved' } as never)).toBe(false);
		expect(isBlockingModelResolution(null)).toBe(false);
	});

	it('finds a message’s model slot, saved hints and unique ids', () => {
		expect(getMessageModelIndex({ modelIdx: 2 })).toBe(2);
		expect(getMessageModelIndex({ modelIdx: '1' })).toBe(1);
		expect(getMessageModelIndex({}, 3)).toBe(3);
		expect(getChatModelSelectionHints({ model_selection_hints: [{ model_id: 'x' }] })).toEqual([
			{ model_id: 'x' }
		]);
		expect(getChatModelSelectionHints(null)).toEqual([]);
		expect(getUniqueModelIds([' a ', 'b', 'a', ''])).toEqual(['a', 'b']);
	});

	it('names a model by its selection id, else its id', () => {
		const ref = {
			id: 'ee5e02db.hermes-agent',
			model_id: 'hermes-agent',
			owned_by: 'openai',
			model_ref: { provider: 'openai', source: 'personal', connection_id: 'ee5e02db' }
		};
		expect(getModelRequestId(ref as never)).toMatch(/hermes-agent/);
		expect(getModelRequestId({ id: 'plain' } as never)).toBe('plain');
	});

	it('normalizes reasoning effort and thinking tokens', () => {
		expect(normalizeReasoningEffortValue(' High ')).toBe('high');
		expect(normalizeReasoningEffortValue('')).toBe(null);
		expect(normalizeReasoningEffortValue(undefined)).toBe(null);
		expect(normalizeThinkingTokenValue('2048.7')).toBe(2048);
		expect(normalizeThinkingTokenValue('')).toBe(null);
		expect(normalizeThinkingTokenValue('lots')).toBe(null);
		expect(
			getModelDefaultReasoningEffort({ info: { params: { reasoning_effort: 'Medium' } } } as never)
		).toBe('medium');
		expect(getModelDefaultReasoningEffort(null)).toBe(null);
	});
});

describe('skill tags', () => {
	it('reads and strips <$skill> tags', () => {
		const text = 'use <$web.search|Web> and <$pdf> please <$pdf>';
		expect(extractSkillIdsFromText(text)).toEqual(['web.search', 'pdf']);
		expect(stripSkillTagsFromText(text)).toBe('use and please');
		expect(arraysEqual(['a', 'b'], ['a', 'b'])).toBe(true);
		expect(arraysEqual(['a', 'b'], ['b', 'a'])).toBe(false);
	});
});
