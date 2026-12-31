import { readFileSync } from 'node:fs';
import { parse, preprocess } from 'svelte/compiler';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { RELEASE_INSTRUCTION } from '$lib/utils/hermes';
import { hasUploadingFiles } from '$lib/utils/send-after-upload';

// Actual composer submit + queue drain, with the upload clock and send boundary replaced.
type Decl = { id: { name?: string }; init: { start: number; end: number } };
type Attachment = { id: string; status: string; type: string };
type Queued = { id: string; chatId: string; prompt: string; files: Attachment[]; state?: string };
type Invoke = (text: string, options?: { release: boolean }) => Promise<void>;
let install: (context: object, name: string) => Invoke;
beforeAll(async () => {
	const filename = 'src/lib/components/chat/Chat.svelte';
	const { code } = await preprocess(readFileSync(filename, 'utf8'), vitePreprocess(), { filename });
	const declarations = (
		parse(code).instance!.content.body as Array<{ declarations?: Decl[] }>
	).flatMap((n) => n.declarations ?? []);
	install = (ctx, name) => {
		const { init } = declarations.find((n) => n.id.name === name)!;
		return new Function('s', `with(s) {return (${code.slice(init.start, init.end)})}`)(ctx);
	};
});

function fixture() {
	const a = { id: 'A', status: 'uploading', type: 'file' };
	const b = { id: 'B', status: 'uploading', type: 'file' };
	const s = {
		RELEASE_INSTRUCTION,
		prompt: 'first',
		files: [a],
		$chatId: 'chat',
		$user: { id: 'user' },
		$settings: {},
		$config: { file: { max_count: 10 } },
		activeChatLoadToken: 0,
		composerTextRevision: 0,
		activeImageGenerationReferenceFiles: [],
		selectedModels: ['model'],
		$models: [{id:'model'}, {id:'other'}],
		getModelSelectionId:(m: {id:string}) => m.id,
		getModelChatDisplayName:(m: {id:string}) => m.id,
		hermesRunActive:false,
		queueFeatureIntent:()=>'features',
		findBlockingSelectedModelResolution: () => null,
		resolveSelectedModel: (value: string) => ({ value, status: 'resolved' }),
		chatFiles: [],
		hasUploadingFiles,
		waitingForUploads: false,
		createMessagesList: () => [],
		isFailedUploadFile: (f: { status: string }) => f.status === 'failed',
		normalizeInputFileForMessage: (f: Record<string, unknown>) => ({ ...f }),
		atSelectedModel: undefined,
		hermesOptions: {},
		parseWorkCommand: () => null,
		taskIds: [] as string[],
		drainingQueue: false,
		messageQueue: [] as Queued[],
		captureFirstMessage: () => null,
		takeHermesOptionsForMessage: () => null,
		canUseChatImageGeneration: () => false,
		showHermesOptions: false,
		uuidv4: () => 'turn',
		saveSessionSelectedModels: vi.fn(),
		history: { messages: {} as Record<string, unknown>, currentId: null },
		document: { getElementById: () => null },
		sendPrompt: vi.fn(),
		cloudDraft: { clear: vi.fn(), close: vi.fn(), flush: vi.fn() },
		toast: { info: vi.fn(), warning: vi.fn(), error: vi.fn() },
		$i18n: { t: (msg: string) => msg }
	};
	let poll!: () => void;
	const waitForUploads = (read: () => Attachment[], cancelled: () => boolean) =>
		new Promise((resolve) => {
			poll = () =>
				resolve(cancelled() ? 'cancelled' : hasUploadingFiles(read()) ? 'timeout' : 'ready');
		});
	const withActions = Object.assign(s, {
		waitForUploads,
		submitPrompt: install(s, 'submitPrompt'),
		drainQueuedMessage: install(s, 'drainQueuedMessage'),
		retryQueuedMessage: install(s, 'retryQueuedMessage')
	});
	return { s: withActions, a, b, poll: () => poll() };
}

describe('composer submission owns the draft it observed', () => {
	it('appends the release instruction to the actual turn and still consumes the original draft', async () => {
		const { s } = fixture();
		s.files = [];
		s.prompt = '修复导航\n\n保留样式';
		await s.submitPrompt('修复导航\n保留样式', { release: true });
		expect(s.history.messages.turn).toMatchObject({ content: '修复导航\n保留样式\n按发布流程做' });
		expect(s.sendPrompt.mock.calls[0][1]).toBe('修复导航\n保留样式\n按发布流程做');
		expect(s.prompt).toBe('');
		expect(s.cloudDraft.clear).toHaveBeenCalledOnce();
	});

	it.each(['edit', 'busy', 'report'])('cancels release when the upload is overtaken by %s', async (change) => {
		const { s, a, poll } = fixture();
		const sent = s.submitPrompt('first', { release: true });
		if (change === 'edit') s.prompt = 'second';
		if (change === 'busy') s.taskIds = ['new-task'];
		if (change === 'report') Object.assign(s.history, { currentId: 'new-report' });
		a.status = 'uploaded';
		poll();
		await sent;
		expect(s.sendPrompt).not.toHaveBeenCalled();
		expect(s.messageQueue).toEqual([]);
		expect(s.prompt).toBe(change === 'edit' ? 'second' : 'first');
		expect(s.toast.warning).toHaveBeenCalledWith(expect.stringContaining('重新确认'));
	});

	it('sends only the original upload, never waits for B or consumes the next draft', async () => {
		const { s, a, b, poll } = fixture();
		const sent = s.submitPrompt('first');
		s.prompt = 'next';
		s.composerTextRevision++;
		s.files = [a, b];
		await s.submitPrompt('next'); // Do not admit the same pending upload twice.
		a.status = 'uploaded';
		poll();
		await sent;
		expect(s.sendPrompt).toHaveBeenCalledTimes(1);
		expect(s.history.messages.turn).toMatchObject({ content: 'first', files: [a] });
		expect(s.prompt).toBe('next');
		expect(s.files).toEqual([b]);
	});

	it.each(['leave and return', 'remove attachment', 'switch model', 'timeout'])(
		'does not send or replace a draft after %s',
		async (action) => {
			const { s, a, b, poll } = fixture();
			const sent = s.submitPrompt('first');
			if (action === 'leave and return') s.activeChatLoadToken++;
			if (action === 'remove attachment') s.files = [b];
			if (action === 'switch model') s.selectedModels = ['other'];
			if (action !== 'timeout') a.status = 'uploaded';
			s.prompt = 'different';
			s.composerTextRevision++;
			poll();
			await sent;
			expect(s.sendPrompt).not.toHaveBeenCalled();
			expect(s.prompt).toBe('different');
			expect(s.waitingForUploads).toBe(false);
		}
	);

	it.each(['unchanged','missing','changed tools'])('locks the queued route (%s)', async (scenario) => {
		const {s} = fixture();
		s.files=[]; s.taskIds=['busy'];
		await s.submitPrompt('first');
		expect(s.messageQueue[0]).toMatchObject({route:{ids:['model'],labels:['model'],mentioned:false}});
		s.selectedModels=['other']; s.taskIds=[];
		if(scenario === 'missing') s.$models=[{id:'other'}];
		if(scenario === 'changed tools') s.queueFeatureIntent=()=> 'other-tools';
		await s.drainQueuedMessage('chat');
		if(scenario !== 'unchanged') {
			expect(s.sendPrompt).not.toHaveBeenCalled(); expect(s.messageQueue[0].state).toBe('blocked');
		} else {
			expect(s.history.messages.turn).toMatchObject({models:['model']});
			expect(s.sendPrompt.mock.calls[0][3].queuedRoute.ids).toEqual(['model']);
			expect(s.selectedModels).toEqual(['other']);
		}
	});
	it('keeps a queued message that fails actual max-files validation; manual retry admits it once', async () => {
		const { s, a, b } = fixture();
		s.$config.file = { max_count: 0 };
		a.status = 'uploaded';
		s.files = [b];
		s.messageQueue = [{ id: 'q1', chatId: 'chat', prompt: 'queued', files: [a] }];
		await s.drainQueuedMessage('chat');
		expect(s.messageQueue[0]).toMatchObject({ id: 'q1', state: 'blocked', files: [a] });
		s.$config.file.max_count = 2;
		await s.drainQueuedMessage('chat');
		expect(s.sendPrompt).not.toHaveBeenCalled();
		await s.retryQueuedMessage('q1');
		expect(s.messageQueue).toEqual([]);
		expect(s.history.messages.turn).toMatchObject({ content: 'queued', files: [a] });
		expect(s.sendPrompt).toHaveBeenCalledTimes(1);
		expect(s.prompt).toBe('first');
		expect(s.files).toEqual([b]);
	});

	it('clears the cloud draft after consuming an emptied composer, but not when user typed a replacement draft', async () => {
		const { s: clean } = fixture();
		clean.files = [];
		await clean.submitPrompt('first');
		expect(clean.prompt).toBe('');
		expect(clean.cloudDraft.clear).toHaveBeenCalledTimes(1);

		const { s, a, poll } = fixture();
		const sent = s.submitPrompt('first');
		s.prompt = 'new draft while uploading';
		s.composerTextRevision++;
		a.status = 'uploaded';
		poll();
		await sent;
		expect(s.prompt).toBe('new draft while uploading');
		expect(s.cloudDraft.clear).not.toHaveBeenCalled();
	});
});
