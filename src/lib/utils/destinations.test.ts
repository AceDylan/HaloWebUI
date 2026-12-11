import { describe, expect, it } from 'vitest';
import {
	canUseHermes,
	knownModels,
	libraryDestinations,
	paletteDestinations,
	teamsDestination
} from './destinations';

const config = {
	features: { enable_agent_teams: true, enable_image_generation: true },
	hermes_agent_model_ids: ['hermes-agent']
};
const chat = { id: 'openai.gpt-chat', name: 'gpt-chat' };
const hermes = { id: 'hermes.hermes-agent', name: 'Hermes', original_id: 'hermes-agent' };
const member = { role: 'user', permissions: { features: { image_generation: true } } };
const admin = { role: 'admin' };
const keys = (list: { key: string }[]) => list.map((d) => d.key);

describe('协作 and 视频 follow the account’s Hermes model', () => {
	it('hides them from a member without one', () => {
		expect(canUseHermes(config, member, [chat])).toBe(false);
		expect(teamsDestination(config, member, [chat])).toBeNull();
		expect(keys(libraryDestinations(config, member, [chat]))).not.toContain('video');
		expect(keys(paletteDestinations(config, member, [chat]))).not.toContain('teams');
	});

	it('shows them to a member with one', () => {
		expect(canUseHermes(config, member, [chat, hermes])).toBe(true);
		expect(teamsDestination(config, member, [chat, hermes])?.href).toBe('/teams');
		expect(keys(libraryDestinations(config, member, [chat, hermes]))).toContain('video');
	});

	it('promises nothing while the list is loading', () => {
		expect(canUseHermes(config, member, null)).toBe(false);
		expect(teamsDestination(config, member, null)).toBeNull();
	});

	it('always shows them to an admin, whose page says how to add Hermes', () => {
		expect(canUseHermes(config, admin, [])).toBe(true);
		expect(teamsDestination(config, admin, null)?.key).toBe('teams');
		expect(keys(libraryDestinations(config, admin, null))).toContain('video');
	});

	it('keeps 协作 off when agent teams are off', () => {
		expect(teamsDestination({ features: {} }, admin, [hermes])).toBeNull();
	});
});

describe('knownModels', () => {
	it('is the list once it is in, and null before', () => {
		expect(knownModels([], 'loading')).toBeNull();
		expect(knownModels([], 'idle')).toBeNull();
		expect(knownModels([], 'error')).toBeNull();
		expect(knownModels([], 'ready')).toEqual([]);
		expect(knownModels([chat], 'loading')).toEqual([chat]);
	});
});
