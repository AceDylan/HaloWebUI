import { readFileSync } from 'node:fs';
import { parse, preprocess } from 'svelte/compiler';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { HermesSteerError } from '$lib/apis/hermes';
import { isResponseStopped } from './chat-reply-stop';

// Exercise the real submission path, including the branch after /steer. Only
// transport and unrelated composer services are faked; nothing leaves this test.
type Decl = { id: { name?: string }; init: { start: number; end: number } };
type Attachment = { id: string; failed?: boolean };
type LiveReply = {
	id: string;
	role: string;
	done: boolean;
	hermesRun?: { active: boolean; run_id?: string };
};
type ActiveRun = { chat_id: string; message_id: string; run_id: string };
type Installed = {
	submitPrompt: (text: string, options?: { queuedFiles?: Attachment[] }) => Promise<void>;
	flushDraftEdit: () => void;
};
let install: (s: object) => Installed;
beforeAll(async () => {
	const filename = 'src/lib/components/chat/Chat.svelte';
	const { code } = await preprocess(readFileSync(filename, 'utf8'), vitePreprocess(), { filename });
	const body = parse(code).instance!.content.body as Array<{
		type: string;
		start: number;
		end: number;
		declarations?: Decl[];
	}>;
	const declarations = body.flatMap((n) => n.declarations ?? []);
	install = (s) => {
		const load = (name: string) => {
			const { init } = declarations.find((n) => n.id.name === name)!;
			return new Function('s', `with (s) { return (${code.slice(init.start, init.end)}) }`)(s);
		};
		for (const name of ['getHistoryMessage', 'steerRunningReply'])
			Object.assign(s, { [name]: load(name) });
		const update = body.find(
			(n) =>
				n.type === 'LabeledStatement' &&
				code.slice(n.start, n.end).includes('steerDraftRevision += 1')
		)!;
		const flush = new Function('s', `with (s) { ${code.slice(update.start, update.end)} }`);
		return { submitPrompt: load('submitPrompt'), flushDraftEdit: () => flush(s) };
	};
});
function fixture() {
	let resolve!: (v: unknown) => void;
	let reject!: (v: Error) => void;
	const receipt = new Promise((yes, no) => {
		resolve = yes;
		reject = no;
	});
	const reply = {
		id: 'a',
		role: 'assistant',
		done: false,
		hermesRun: { active: true, run_id: 'run-a' }
	};
	const messages: Record<string, LiveReply> = { a: reply };
	const state = {
		activeChatLoadToken: 1,
		$user: { id: 'owner' },
		$chatId: 'origin',
		$hermesActiveRuns: [] as ActiveRun[],
		$settings: {},
		$config: {},
		localStorage: { token: 'test' },
		$i18n: { t: (key: string) => key },
		toast: { success: vi.fn(), error: vi.fn() },
		HermesSteerError,
		isResponseStopped,
		steerHermesRun: vi.fn(() => receipt),
		commitHistoryMessage: vi.fn(),
		cloudDraft: { clear: vi.fn(), close: vi.fn(), flush: vi.fn() },
		history: { messages, currentId: 'a' },
		prompt: 'guide',
		files: [] as Attachment[],
		steerDraftRevision: 1,
		composerTextRevision: 1,
		waitingForUploads: false,
		messageQueue: [],
		taskIds: [],
		hermesRunActive: true,
		selectedModels: ['hermes-agent'],
		activeImageGenerationReferenceFiles: [],
		chatFiles: [],
		multiModelDiscussionEnabled: false,
		parseWorkCommand: () => null,
		hasUploadingFiles: () => false,
		isFailedUploadFile: (f: Attachment) => f.failed,
		resolveSelectedModel: (m: string) => ({ status: 'resolved', value: m }),
		createMessagesList: () => [reply],
		findBlockingSelectedModelResolution: () => null
	};
	const s = Object.assign(state, install(state));
	return { s, reply, resolve, reject };
}

const accepted = { accepted: true, run_id: 'run-a' };
describe('running Hermes guidance receipts', () => {
	it('clears only the submitted text; keeps failed attachments, including for rich-text line breaks', async () => {
		const { s, resolve } = fixture();
		const failed = [{ id: 'old', failed: true }];
		s.files = failed;
		s.prompt = 'one\n\ntwo';
		const sent = s.submitPrompt('one\ntwo');
		expect(s.steerHermesRun).toHaveBeenCalledWith('test', 'origin', 'a', 'run-a', 'one\ntwo');
		expect(s.prompt).toBe('one\n\ntwo');
		resolve(accepted);
		await sent;
		expect(s.prompt).toBe('');
		expect(s.files).toBe(failed);
		expect(s.toast.success).toHaveBeenCalledTimes(1);
		expect(s.cloudDraft.clear).toHaveBeenCalledTimes(1);
	});

	it.each([
		'different text',
		'retyped same text',
		'added files',
		'programmatic text',
		'queued text'
	])('never clears a replacement or unrelated draft on success: %s', async (edit) => {
		const { s, resolve } = fixture();
		const sent = s.submitPrompt(
			edit === 'programmatic text' ? 'external' : 'guide',
			edit === 'queued text' ? { queuedFiles: [] } : {}
		);
		if (edit === 'different text' || edit === 'retyped same text') {
			s.prompt = 'my new guidance';
			s.flushDraftEdit();
			if (edit === 'retyped same text') {
				s.prompt = 'guide';
				s.flushDraftEdit();
			}
		} else if (edit === 'added files') {
			// In-place file change, even before Svelte flushes the binding.
			s.files.push({ id: 'keep-this' });
		}
		const draft = s.prompt;
		const files = [...s.files];
		resolve(accepted);
		await sent;
		expect(s.prompt).toBe(draft);
		expect(s.files).toEqual(files);
		expect(s.messageQueue).toEqual([]);
	});

	for (const outcome of ['accepted', 'refused']) {
		it.each([
			'other chat',
			'returned to same chat',
			'other account',
			'other reply',
			'replacement run',
			'naturally ended'
		])(`ignores a late ${outcome} receipt after %s`, async (change) => {
			const { s, reply, resolve, reject } = fixture();
			const sent = s.submitPrompt('guide');
			expect(s.steerHermesRun).toHaveBeenCalledTimes(1);
			if (change === 'other chat') s.$chatId = 'elsewhere';
			if (change === 'returned to same chat') s.activeChatLoadToken += 2;
			if (change === 'other account') s.$user = { id: 'next-owner' };
			if (change === 'other reply') {
				s.history.currentId = 'b';
				s.history.messages.b = { ...reply, id: 'b' };
			}
			if (change === 'replacement run') reply.hermesRun.run_id = 'run-b';
			if (change === 'naturally ended') reply.hermesRun.active = false;
			// Same text on purpose: comparing prompt strings alone is not enough.
			if (outcome === 'accepted') resolve(accepted);
			else reject(new HermesSteerError(409, 'no longer taking input'));
			await sent;
			expect(s.prompt).toBe('guide');
			expect(s.commitHistoryMessage).not.toHaveBeenCalled();
			expect(s.toast.success).not.toHaveBeenCalled();
			expect(s.toast.error).not.toHaveBeenCalled();
			expect(s.messageQueue).toEqual([]);
		});
	}

	it('waits for a known run ID without sending or auto-replaying a draft', async () => {
		const { s } = fixture();
		delete s.history.messages.a.hermesRun;
		s.$hermesActiveRuns = [{ chat_id: 'origin', message_id: 'other', run_id: 'run-b' }];
		await s.submitPrompt('guide');
		expect(s.toast.error).toHaveBeenCalledOnce();
		s.$hermesActiveRuns = [{ chat_id: 'origin', message_id: 'a', run_id: 'run-a' }];
		expect(s.steerHermesRun).not.toHaveBeenCalled();
		expect(s.prompt).toBe('guide');
		expect(s.messageQueue).toEqual([]);
	});

	it('pins a sidebar ID only when the chat and assistant reply match', async () => {
		const { s, resolve } = fixture();
		delete s.history.messages.a.hermesRun;
		s.$hermesActiveRuns = [{ chat_id: 'origin', message_id: 'a', run_id: 'run-a' }];
		const sent = s.submitPrompt('guide');
		expect(s.steerHermesRun).toHaveBeenCalledWith('test', 'origin', 'a', 'run-a', 'guide');
		resolve(accepted);
		await sent;
		expect(s.prompt).toBe('');
		expect(s.toast.success).toHaveBeenCalledOnce();
	});

	it('keeps the draft on a target conflict; never retries, queues or ends the successor', async () => {
		const { s, reject } = fixture();
		const sent = s.submitPrompt('guide');
		reject(new HermesSteerError(409, 'changed', 'steer_target_changed'));
		await sent;
		expect(s.toast.error).toHaveBeenCalledOnce();
		expect(s.steerHermesRun).toHaveBeenCalledOnce();
		expect(s.commitHistoryMessage).not.toHaveBeenCalled();
		expect(s.prompt).toBe('guide');
		expect(s.messageQueue).toEqual([]);
	});

	it.each([404, 409])(
		'marks only the matching reply inactive on definitive HTTP %i',
		async (status) => {
			const { s, reply, reject } = fixture();
			const sent = s.submitPrompt('guide');
			reject(new HermesSteerError(status, 'ended'));
			await sent;
			expect(s.commitHistoryMessage).toHaveBeenCalledWith(reply);
			expect(reply.hermesRun).toMatchObject({
				active: false,
				reason: 'steer_rejected',
				run_id: 'run-a'
			});
			expect(s.prompt).toBe('guide');
			expect(s.messageQueue).toEqual([]);
		}
	);

	it.each([
		'timeout',
		'refused receipt',
		'missing run id',
		'non-string run id',
		'different run receipt'
	])(
		'handles an uncertain receipt without ending, requeueing or replaying: %s',
		async (failure) => {
			const { s, resolve, reject } = fixture();
			const sent = s.submitPrompt('guide');
			if (failure === 'timeout') reject(new TypeError('network timeout'));
			else
				resolve(
					failure === 'missing run id'
						? { accepted: true }
						: failure === 'non-string run id'
							? { accepted: true, run_id: 42 }
							: failure === 'different run receipt'
								? { ...accepted, run_id: 'another' }
								: { accepted: false }
				);
			await sent;
			expect(s.toast.error).toHaveBeenCalledTimes(1);
			expect(s.steerHermesRun).toHaveBeenCalledTimes(1);
			expect(s.commitHistoryMessage).not.toHaveBeenCalled();
			expect(s.prompt).toBe('guide');
			expect(s.messageQueue).toEqual([]);
		}
	);
});
