import type { SvelteComponent } from 'svelte';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	return {
		page: writable({ url: new URL('http://localhost/') }),
		navigating: writable(null),
		updated: { subscribe: writable(false).subscribe }
	};
});

vi.mock('bits-ui', async () => {
	const { default: PassThrough } = await import('$lib/test-support/PassThrough.svelte');
	const group = {
		Root: PassThrough,
		Trigger: PassThrough,
		Content: PassThrough,
		Item: PassThrough,
		Separator: PassThrough,
		Sub: PassThrough,
		SubTrigger: PassThrough,
		SubContent: PassThrough,
		CheckboxItem: PassThrough,
		Value: PassThrough,
		Input: PassThrough,
		PrevButton: PassThrough,
		NextButton: PassThrough,
		Page: PassThrough,
		Overlay: PassThrough,
		Portal: PassThrough,
		Title: PassThrough,
		Description: PassThrough,
		Close: PassThrough
	};
	return {
		Dialog: group,
		DropdownMenu: group,
		Select: group,
		Switch: group,
		Popover: group,
		Pagination: group
	};
});

vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

vi.mock('lucide-svelte', async () => {
	const { default: PassThrough } = await import('$lib/test-support/PassThrough.svelte');
	return {
		AudioLines: PassThrough,
		Image: PassThrough
	};
});

vi.mock('./MessageInput/QuickCommands.svelte', async () => import('$lib/test-support/PassThrough.svelte'));
vi.mock('./MessageInput/Commands.svelte', async () => import('$lib/test-support/PassThrough.svelte'));
vi.mock('./MessageInput/HermesRunOptions.svelte', async () => import('$lib/test-support/PassThrough.svelte'));
vi.mock('./MessageInput/ImageGenerationPanel.svelte', async () => import('$lib/test-support/PassThrough.svelte'));
vi.mock('./MessageInput/InputVariablesModal.svelte', async () => import('$lib/test-support/PassThrough.svelte'));
vi.mock('./MessageInput/ModePicker.svelte', async () => import('$lib/test-support/PassThrough.svelte'));
vi.mock('./MessageInput/SendMenu.svelte', async () => import('$lib/test-support/PassThrough.svelte'));
vi.mock('./MessageInput/InputMenu.svelte', async () => import('$lib/test-support/PassThrough.svelte'));
vi.mock('./MessageInput/VoiceRecording.svelte', async () => import('$lib/test-support/PassThrough.svelte'));
vi.mock('./MessageInput/FilesOverlay.svelte', async () => import('$lib/test-support/PassThrough.svelte'));
vi.mock('./MessageInput/CommandSuggestionList.svelte', async () => import('$lib/test-support/PassThrough.svelte'));
vi.mock('./MessageInput/ContextUsageRing.svelte', async () => import('$lib/test-support/PassThrough.svelte'));
vi.mock('./ToolServersModal.svelte', async () => import('$lib/test-support/PassThrough.svelte'));
vi.mock('./CloudDraftBanner.svelte', async () => import('$lib/test-support/PassThrough.svelte'));

vi.mock('$lib/workers/KokoroWorker', () => ({ KokoroWorker: class {} }));
vi.mock('$lib/utils/live-voice/session', () => ({ primeLiveAudioContext: vi.fn() }));

const sleep = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms));

type ComponentCtor = new (opts: {
	target: Element;
	props?: Record<string, unknown>;
	context?: Map<string, unknown>;
}) => SvelteComponent;

let stores: typeof import('$lib/stores');
let MessageInput: ComponentCtor;
let app: SvelteComponent | null = null;
let target: HTMLElement | null = null;

beforeAll(async () => {
	stores = await import('$lib/stores');
	MessageInput = (await import('./MessageInput.svelte')).default as unknown as ComponentCtor;
}, 120_000);

beforeEach(() => {
	localStorage.clear();
	stores.mobile.set(false);
	stores.settings.set({ richTextInput: false, ctrlEnterToSend: false } as never);
	stores.user.set({
		id: 'u1',
		name: 'Tester',
		role: 'user',
		permissions: { chat: { stt: false } }
	} as never);
	stores.config.set({ features: {} } as never);
	stores.models.set([{ id: 'gpt-4o', name: 'GPT-4o' }] as never);
	stores.chatId.set('chat-1');
});

afterEach(() => {
	app?.$destroy();
	app = null;
	target?.remove();
	target = null;
	document.body.innerHTML = '';
});

const mountInput = async (props: Record<string, unknown> = {}) => {
	const submitted: string[] = [];
	const stopResponse = vi.fn();
	const createMessagePair = vi.fn();

	target = document.createElement('div');
	document.body.appendChild(target);
	app = new MessageInput({
		target,
		props: {
			history: { currentId: null, messages: {} },
			selectedModels: ['gpt-4o'],
			prompt: '',
			files: [],
			taskIds: null,
			stopResponse,
			createMessagePair,
			...props
		},
		context: new Map([['i18n', writable({ t: (s: string) => s, language: 'zh-CN' })]])
	});
	app.$on('submit', (e: CustomEvent<string>) => {
		submitted.push(e.detail);
	});
	await sleep(30);
	return { root: target, submitted, stopResponse };
};

describe('MessageInput focus, submit and stop interactions', () => {
	it('focuses #chat-input, disables submit for empty/whitespace input, and submits on form submit & Enter when non-empty', async () => {
		const { root, submitted } = await mountInput();
		const textarea = root.querySelector('#chat-input') as HTMLTextAreaElement;
		const sendBtn = root.querySelector('#send-message-button') as HTMLButtonElement;
		const form = root.querySelector('form') as HTMLFormElement;

		expect(textarea).toBeTruthy();
		expect(textarea.tagName).toBe('TEXTAREA');
		expect(textarea.disabled).toBe(false);
		let focusCount = 0;
		textarea.addEventListener('focus', () => {
			focusCount += 1;
		});
		textarea.focus();
		textarea.dispatchEvent(new Event('focus', { bubbles: false }));
		expect(focusCount).toBe(1);

		// Empty input: disabled and ignores form submit / Enter
		expect(sendBtn.disabled).toBe(true);
		expect(sendBtn.getAttribute('type')).toBe('submit');
		form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		const emptyEnter = Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), {
			key: 'Enter'
		});
		textarea.dispatchEvent(emptyEnter);
		await sleep(20);
		expect(submitted).toEqual([]);

		// Whitespace-only input: remains disabled and ignores submit / Enter
		app!.$set({ prompt: '   \n\t  ' });
		await sleep(20);
		expect(sendBtn.disabled).toBe(true);
		form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		const wsEnter = Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), {
			key: 'Enter'
		});
		textarea.dispatchEvent(wsEnter);
		await sleep(20);
		expect(submitted).toEqual([]);

		// Non-empty input: send button enables, form submit and Enter each dispatch once
		app!.$set({ prompt: '请总结本季度数据' });
		await sleep(20);
		expect(sendBtn.disabled).toBe(false);
		expect(sendBtn.getAttribute('type')).toBe('submit');

		form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		await sleep(20);
		expect(submitted).toEqual(['请总结本季度数据']);

		const enterEvt = Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), {
			key: 'Enter'
		});
		textarea.dispatchEvent(enterEvt);
		await sleep(20);
		expect(submitted).toEqual(['请总结本季度数据', '请总结本季度数据']);
	});

	it('arms release only for one explicit send, never writes the instruction into the draft', async () => {
		const { root, submitted } = await mountInput({ showHermesOptions: true, prompt: '修复导航' });
		const release = vi.fn();
		app!.$on('submitRelease', (event) => release(event.detail));
		const toggle = root.querySelector<HTMLButtonElement>('[data-halo-release]')!;
		const textarea = root.querySelector<HTMLTextAreaElement>('#chat-input')!;
		const send = () => root.querySelector('form')!.dispatchEvent(
			new Event('submit', { bubbles: true, cancelable: true })
		);
		expect(toggle.getAttribute('aria-pressed')).toBe('false');
		toggle.click();
		await sleep(10);
		expect(toggle.getAttribute('aria-pressed')).toBe('true');
		expect(textarea.value).toBe('修复导航');
		expect(release).not.toHaveBeenCalled();
		toggle.click();
		send();
		expect(submitted).toEqual(['修复导航']);
		toggle.click();
		textarea.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), {
			key: 'Enter'
		}));
		await sleep(20);
		expect(release).toHaveBeenCalledWith('修复导航');
		expect(toggle.getAttribute('aria-pressed')).toBe('false');
		send();
		expect(submitted).toEqual(['修复导航', '修复导航']);
		toggle.click();
		send();
		expect(release).toHaveBeenCalledTimes(2);
	});

	it('clears authorization on edit or destination change and hides it for ineligible messages', async () => {
		const { root } = await mountInput({ showHermesOptions: true, prompt: '修复导航' });
		const toggle = () => root.querySelector<HTMLButtonElement>('[data-halo-release]');
		for (const props of [{ prompt: '换个需求' }, { hermesOptions: { dispatch: 'codex' } }, null]) {
			toggle()!.click();
			await sleep(10);
			expect(toggle()!.getAttribute('aria-pressed')).toBe('true');
			if (props) app!.$set(props);
			else stores.chatId.set('chat-2');
			await sleep(10);
			expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
		}
		for (const prompt of ['', '  ', '不要按发布流程做', '/ed', '/work 修复', '/codex']) {
			app!.$set({ prompt });
			await sleep(10);
			expect(toggle()).toBeFalsy();
		}
		app!.$set({ prompt: '/codex 修复导航' });
		await sleep(10);
		expect(toggle()).toBeTruthy();
		for (const props of [{ taskIds: ['busy'] }, { hermesOptions: { dispatch: 'team' } }, { showHermesOptions: false }]) {
			app!.$set({ prompt: '修复', taskIds: null, hermesOptions: { dispatch: '' }, ...props });
			await sleep(10);
			expect(toggle()).toBeFalsy();
		}
	});

	it('renders an explicit type="button" stop control while responding, stops without submitting draft text, and keeps the draft', async () => {
		const { root, submitted, stopResponse } = await mountInput({
			prompt: '草稿内容不能被连带发出',
			taskIds: ['task-1'],
			history: {
				currentId: 'm-assistant',
				messages: {
					'm-assistant': { id: 'm-assistant', role: 'assistant', content: '正在生成…', done: false }
				}
			}
		});

		const stopBtn = root.querySelector('[data-halo-stop-button]') as HTMLButtonElement;
		const steerBtn = root.querySelector('#steer-message-button') as HTMLButtonElement;
		const textarea = root.querySelector('#chat-input') as HTMLTextAreaElement;

		expect(stopBtn).toBeTruthy();
		expect(stopBtn.getAttribute('type')).toBe('button');
		expect(steerBtn).toBeTruthy();
		expect(steerBtn.getAttribute('type')).toBe('button');
		expect(steerBtn.className).toContain('max-md:min-w-10');
		expect(steerBtn.className).toContain('max-md:min-h-10');
		expect(steerBtn.className).toContain('[@media(hover:none)_and_(pointer:coarse)]:min-w-10');
		expect(steerBtn.className).toContain('[@media(hover:none)_and_(pointer:coarse)]:min-h-10');
		expect(steerBtn.className).toContain('inline-flex items-center justify-center');
		expect(root.querySelector('#send-message-button')).toBeFalsy();

		stopBtn.click();
		await sleep(20);

		expect(stopResponse).toHaveBeenCalledTimes(1);
		expect(submitted).toEqual([]);
		expect(textarea.value).toBe('草稿内容不能被连带发出');
	});

	it('arms long-running task stop on first click and only calls stopResponse on second click while preserving draft', async () => {
		const startedAt = Math.floor(Date.now() / 1000) - 180;
		const { root, submitted, stopResponse } = await mountInput({
			prompt: '保留这条草稿',
			taskIds: ['task-long'],
			stopConfirmAfterSeconds: 60,
			runStartedAt: startedAt,
			history: {
				currentId: 'm-long',
				messages: {
					'm-long': { id: 'm-long', role: 'assistant', content: '执行中…', done: false }
				}
			}
		});

		const stopBtn = root.querySelector('[data-halo-stop-button]') as HTMLButtonElement;
		const textarea = root.querySelector('#chat-input') as HTMLTextAreaElement;

		expect(stopBtn).toBeTruthy();
		expect(stopBtn.getAttribute('type')).toBe('button');
		expect(stopBtn.getAttribute('data-halo-stop-armed')).toBeNull();

		// First click arms stop without stopping or submitting draft
		stopBtn.click();
		await sleep(20);
		expect(stopBtn.getAttribute('data-halo-stop-armed')).toBe('true');
		expect(stopResponse).not.toHaveBeenCalled();
		expect(submitted).toEqual([]);
		expect(textarea.value).toBe('保留这条草稿');

		// Second click executes stop, clears armed state, still does not submit draft
		stopBtn.click();
		await sleep(20);
		expect(stopResponse).toHaveBeenCalledTimes(1);
		expect(stopBtn.getAttribute('data-halo-stop-armed')).toBeNull();
		expect(submitted).toEqual([]);
		expect(textarea.value).toBe('保留这条草稿');
	});

	it('keeps what was picked under a report until the reply stands in the chat', async () => {
		const { readSuggestionDraft } = await import('$lib/utils/suggestion-drafts');
		const run = '20261225-172401-2b1a7b5a';
		const history = {
			currentId: 'r',
			messages: {
				r: {
					id: 'r',
					parentId: null,
					role: 'assistant',
					done: true,
					childrenIds: [] as string[],
					content: '✅ 已完成\n\n建议清单：\n- [x] 1. 加监控\n- [ ] 2. 重构设置页'
				}
			} as Record<string, unknown>
		};
		const { root, submitted } = await mountInput({
			history,
			showHermesOptions: true,
			hermesContinuation: { runner: 'codex', runId: run, status: 'success' }
		});
		const note = root.querySelector('[data-halo-suggestions-note]') as HTMLTextAreaElement;
		note.value = '只改手机端';
		note.dispatchEvent(new Event('input'));
		await sleep(10);
		const button = Array.from(root.querySelectorAll('button')).find(
			(b) => b.textContent?.trim() === '做选中的 1 项'
		) as HTMLButtonElement;
		button.click();
		await sleep(20);
		expect(submitted).toEqual(['做建议清单第 1 项，没选的先留着不做\n补充要求：只改手机端']);
		// Asked for, not sent yet (no model picked, …): still there.
		app!.$set({ history });
		await sleep(10);
		expect(readSuggestionDraft(run).note).toBe('只改手机端');

		(history.messages.r as { childrenIds: string[] }).childrenIds.push('u');
		history.messages.u = { id: 'u', parentId: 'r', role: 'user', content: submitted[0] };
		history.currentId = 'u';
		app!.$set({ history });
		await sleep(10);
		expect(readSuggestionDraft(run)).toEqual({});
	});

	it('answers a run that stopped to ask with taps, and opens its side chat', async () => {
		const { get } = await import('svelte/store');
		const { runnerSideChat, chatId } = await import('$lib/stores');
		chatId.set('chat-1');
		const { root, submitted } = await mountInput({
			history: {
				currentId: 'r',
				messages: {
					r: {
						id: 'r',
						parentId: null,
						role: 'assistant',
						done: true,
						childrenIds: [],
						content:
							'要你定一下。\n\nQUESTION:\n1. 旧配置？\n   - A. 保留（推荐）\n   - B. 清理\n\n建议清单：\n- [x] 1. 加监控'
					}
				}
			},
			showHermesOptions: true,
			hermesContinuation: { runner: 'codex', runId: '20261225-172401-aaaa1111', status: 'question' }
		});
		const button = (label: string) =>
			Array.from(root.querySelectorAll('button')).find(
				(b) => b.textContent?.trim() === label
			) as HTMLButtonElement;
		expect(button('按推荐做')).toBeUndefined();
		expect(root.querySelector('#halo-run-suggestions')).toBeFalsy();
		button('旁聊').click();
		expect(get(runnerSideChat)).toMatchObject({ agent: 'codex', chat_id: 'chat-1' });
		runnerSideChat.set(null);
		button('确认并继续').click();
		await sleep(20);
		expect(submitted).toEqual(['回答你的问题：\n1. 旧配置？\n   → A. 保留']);
	});

	it('still offers side chat under a plain finished report with no quick replies or links', async () => {
		const { get } = await import('svelte/store');
		const { runnerSideChat, chatId } = await import('$lib/stores');
		chatId.set('chat-1');
		runnerSideChat.set(null);
		const { root } = await mountInput({
			history: {
				currentId: 'r',
				messages: {
					r: {
						id: 'r',
						parentId: null,
						role: 'assistant',
						done: true,
						childrenIds: [],
						content: '检查完毕，一切正常。'
					}
				}
			},
			showHermesOptions: true,
			hermesContinuation: { runner: 'offiagy', runId: '20261225-231534-844e714b', status: 'success' }
		});
		const ask = root.querySelector('[data-halo-report-ask]') as HTMLButtonElement | null;
		expect(ask).toBeTruthy();
		ask!.click();
		expect(get(runnerSideChat)).toMatchObject({
			agent: 'offiagy',
			run_id: '20261225-231534-844e714b',
			chat_id: 'chat-1'
		});
	});
});
