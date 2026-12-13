// The memory API bodies: only the chat's query names the answering model (so the server can
// leave the Hermes 画像 out for Hermes); saving a memory sends just its content.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addNewMemory, queryMemory } from './index';

const sent = () => JSON.parse((vi.mocked(fetch).mock.calls[0][1] as RequestInit).body as string);

describe('memory api', () => {
	afterEach(() => vi.unstubAllGlobals());

	const stubFetch = () =>
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
		);

	it('queryMemory sends the model id when given', async () => {
		stubFetch();
		await queryMemory('t', '晚饭吃什么', 'hermes-agent');
		expect(sent()).toEqual({ content: '晚饭吃什么', model_id: 'hermes-agent' });
	});

	it('queryMemory without a model sends the content only', async () => {
		stubFetch();
		await queryMemory('t', '晚饭吃什么');
		expect(sent()).toEqual({ content: '晚饭吃什么' });
	});

	it('addNewMemory sends the content only', async () => {
		stubFetch();
		await addNewMemory('t', '喜欢猫');
		expect(sent()).toEqual({ content: '喜欢猫' });
	});
});
