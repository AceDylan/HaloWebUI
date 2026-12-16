import { describe, expect, it } from 'vitest';

import {
	WEBOBSIDIAN_VAULT_TOOL_ID,
	findVaultToolId,
	resolveAutoToolIds,
	wantsVaultTool,
	type AutoToolLike,
	type AutoToolModelLike,
	type ResolveAutoToolIdsInput
} from './auto-tools';

const canonicalVault = { id: WEBOBSIDIAN_VAULT_TOOL_ID };
const vaultName = 'WebObsidian Vault (read-only)';
const sharedVault = { id: 'shared-notes', name: vaultName, meta: { source: 'shared' } };
const localVault = { id: 'local-notes', name: '  wEbObSiDiAn vAuLt (read-only)  ' };

describe('findVaultToolId', () => {
	it('recognizes the canonical ID even without a name', () => {
		expect(findVaultToolId([canonicalVault])).toBe(canonicalVault.id);
	});

	it('prefers the canonical ID over a matching name', () => {
		expect(findVaultToolId([localVault, canonicalVault])).toBe(canonicalVault.id);
	});

	it('matches a name after normalizing whitespace and case', () => {
		expect(findVaultToolId([localVault])).toBe(localVault.id);
	});

	it('falls back to a shared tool when it is the only name match', () => {
		expect(findVaultToolId([sharedVault])).toBe(sharedVault.id);
	});

	it('prefers a non-shared tool over a shared tool with the same name', () => {
		expect(findVaultToolId([sharedVault, { ...localVault, name: vaultName }])).toBe(localVault.id);
	});

	it.each<{ tools: readonly AutoToolLike[] | null | undefined }>([
		{ tools: null },
		{ tools: undefined },
		{ tools: [] },
		{
			tools: [
				{ id: '', name: vaultName },
				{ id: '  ', name: vaultName }
			]
		},
		{ tools: [{ id: 'notes', name: 'Other notes' }] }
	])('returns null without a valid vault tool ($tools)', ({ tools }) => {
		expect(findVaultToolId(tools)).toBeNull();
	});
});

describe('wantsVaultTool', () => {
	it.each([
		'gpt-chat',
		'modelref::openai::personal::id:x::claude-chat',
		'foo-chat',
		'claude5-chat',
		'lite5-pro',
		'sparkling-chat',
		'individual-chat',
		'gpt-4o-audio-preview'
	])('enables Vault for %j', (id) => {
		expect(wantsVaultTool({ id })).toBe(true);
	});

	it('enables Vault for a workspace preset based on a chat model', () => {
		expect(wantsVaultTool({ id: 'workspace-preset', info: { base_model_id: 'gpt-chat' } })).toBe(
			true
		);
	});

	it.each([
		'hermes-agent',
		'modelref::openai::personal::id:x::hermes-agent',
		'conn.hermes-agent',
		'gpt-image',
		'sora-2',
		'grok-imagine-video',
		'jev-latest',
		'text-embedding-3-small',
		'BAAI/bge-m3',
		'intfloat/e5-large-v2',
		'bge-reranker-v2-m3',
		'tts-1',
		'gpt-4o-mini-tts',
		'whisper-1',
		'gpt-4o-transcribe',
		'omni-moderation-latest'
	])('excludes %j', (id) => {
		expect(wantsVaultTool({ id })).toBe(false);
	});

	it.each<AutoToolModelLike['info']>([
		{ base_model_id: 'hermes-agent' },
		{ meta: { base_selection_id: 'modelref::openai::personal::id:x::hermes-agent' } },
		{ base_model_id: 'gpt-image' },
		{ base_model_id: 'google/veo-3' },
		{ params: { function_calling: 'off' } }
	])('excludes a workspace preset with %j', (info) => {
		expect(wantsVaultTool({ id: 'workspace-preset', info })).toBe(false);
	});

	it('excludes custom Hermes model IDs', () => {
		const hermesIds = ['custom-agent'];
		expect(wantsVaultTool({ id: 'conn.custom-agent' }, hermesIds)).toBe(false);
		expect(
			wantsVaultTool({ id: 'workspace-preset', model_ref: { model_id: 'custom-agent' } }, hermesIds)
		).toBe(false);
		expect(wantsVaultTool({ id: 'custom-agent' })).toBe(true);
	});

	it('excludes arena entries', () => {
		expect(wantsVaultTool({ id: 'gpt-chat', owned_by: 'arena' })).toBe(false);
	});

	it.each([null, undefined, {}, { id: ' ' }])('excludes an unresolved model %j', (model) => {
		expect(wantsVaultTool(model)).toBe(false);
	});
});

describe('resolveAutoToolIds', () => {
	const current = Object.freeze([canonicalVault.id, 'calculator']);
	const defaults: ResolveAutoToolIdsInput = {
		current,
		model: { id: 'gpt-chat', info: { meta: { toolIds: ['translator', 'calculator'] } } },
		multi: false,
		tools: [canonicalVault, { id: 'calculator' }, { id: 'translator' }],
		autoVault: true
	};

	it.each([{ tools: null }, { tools: undefined }, { model: null }, { model: undefined }])(
		'copies the current selection while waiting for %j',
		(overrides) => {
			const selected = resolveAutoToolIds({ ...defaults, ...overrides });
			expect(selected).toEqual(current);
			expect(selected).not.toBe(current);
		}
	);

	it('returns an empty list when a loaded model has no available tools', () => {
		expect(resolveAutoToolIds({ ...defaults, tools: [] })).toEqual([]);
	});

	it('appends Vault after the available model defaults in their original order', () => {
		const defaultToolIds = ['translator', 'missing', 'calculator', 'translator'];
		const model = { id: 'gpt-chat', info: { meta: { toolIds: defaultToolIds } } };

		const selected = resolveAutoToolIds({ ...defaults, model });

		expect(selected).toEqual(['translator', 'calculator', canonicalVault.id]);
		expect(selected).not.toBe(current);
		expect(current).toEqual([canonicalVault.id, 'calculator']);
		expect(defaultToolIds).toEqual(['translator', 'missing', 'calculator', 'translator']);
	});

	it('keeps Vault in its configured position when it is already a model default', () => {
		const model = {
			id: 'gpt-chat',
			info: { meta: { toolIds: [canonicalVault.id, 'calculator', canonicalVault.id] } }
		};

		expect(resolveAutoToolIds({ ...defaults, model })).toEqual([canonicalVault.id, 'calculator']);
	});

	it.each(['hermes-agent', 'gpt-image', 'sora-2', 'jev-latest', 'gemini-decision-2'])(
		'removes the automatic Vault selection when switching to %j',
		(id) => {
			const model = { id, info: { meta: { toolIds: ['calculator'] } } };
			expect(resolveAutoToolIds({ ...defaults, model })).toEqual(['calculator']);
		}
	);

	it('uses the configured Hermes IDs when resolving the selection', () => {
		const model = { id: 'custom-agent', info: { meta: { toolIds: ['calculator'] } } };
		expect(resolveAutoToolIds({ ...defaults, model, hermesModelIds: ['custom-agent'] })).toEqual([
			'calculator'
		]);
	});

	it('uses model defaults when automatic Vault selection is inactive', () => {
		expect(resolveAutoToolIds({ ...defaults, autoVault: false })).toEqual([
			'translator',
			'calculator'
		]);
	});

	it('removes only Vault for a multi-model, discussion, or empty selection', () => {
		expect(resolveAutoToolIds({ ...defaults, multi: true, model: null })).toEqual(['calculator']);
	});

	it('keeps the current multi-model selection when automatic Vault selection is inactive', () => {
		const selected = resolveAutoToolIds({
			...defaults,
			multi: true,
			model: null,
			autoVault: false
		});
		expect(selected).toEqual(current);
		expect(selected).not.toBe(current);
	});

	it('uses model defaults when Vault is unavailable', () => {
		expect(resolveAutoToolIds({ ...defaults, tools: [{ id: 'calculator' }] })).toEqual([
			'calculator'
		]);
	});

	it('removes the name-matched Vault tool when entering a discussion', () => {
		const selected = resolveAutoToolIds({
			...defaults,
			current: [localVault.id, 'calculator'],
			multi: true,
			model: null,
			tools: [localVault, { id: 'calculator' }]
		});
		expect(selected).toEqual(['calculator']);
	});
});
