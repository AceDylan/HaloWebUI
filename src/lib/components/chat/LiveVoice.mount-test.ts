import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom();

type Callbacks = {
	onStatus: (status: string) => void;
	onEvent: (event: Record<string, unknown>) => void;
	onLevel: (input: number, output: number) => void;
	onEnded: (reason: string) => void;
};

type Fake = {
	sent: Record<string, unknown>[];
	start: Record<string, unknown>;
	callbacks: Callbacks;
	hangUp: ReturnType<typeof vi.fn>;
	retryMic: ReturnType<typeof vi.fn>;
};

const sessions = vi.hoisted(() => [] as Fake[]);
const openError = vi.hoisted(() => ({ value: null as null | { name: string } }));

vi.mock('$lib/utils/live-voice/session', () => {
	class FakeSession {
		sent: Record<string, unknown>[] = [];
		start: Record<string, unknown>;
		callbacks: Callbacks;
		hangUp = vi.fn((reason = '') => {
			this.callbacks.onStatus('ended');
			this.callbacks.onEnded(reason);
		});
		setMuted = vi.fn();
		retryMic = vi.fn(async () => true);
		setChatId = vi.fn((chatId: string) => this.send({ type: 'chat', chat_id: chatId }));
		stopCamera = vi.fn();
		startCamera = vi.fn(async () => undefined);
		constructor(_url: string, start: Record<string, unknown>, callbacks: Callbacks) {
			this.start = start;
			this.callbacks = callbacks;
			sessions.push(this);
		}
		async open() {
			if (openError.value) throw openError.value;
		}
		send(payload: Record<string, unknown>) {
			this.sent.push(payload);
		}
	}
	return {
		LiveVoiceSession: FakeSession,
		hasMultipleCameras: vi.fn(async () => true),
		liveSocketUrl: () => 'ws://test/api/v1/live/ws'
	};
});
vi.mock('svelte-sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock(
	'$lib/components/common/Tooltip.svelte',
	() => import('$lib/test-support/PassThrough.svelte')
);
vi.mock('$lib/stores', async () => {
	const { writable } = await import('svelte/store');
	return { chatId: writable(''), settings: writable({ playLayer: false }), user: writable(null) };
});
vi.mock('lucide-svelte', async () => {
	const { default: PassThrough } = await import('$lib/test-support/PassThrough.svelte');
	return {
		ArrowDown: PassThrough,
		AudioLines: PassThrough,
		CircleAlert: PassThrough,
		CircleCheck: PassThrough,
		LoaderCircle: PassThrough,
		Mic: PassThrough,
		MicOff: PassThrough,
		PhoneOff: PassThrough,
		SwitchCamera: PassThrough,
		Video: PassThrough,
		VideoOff: PassThrough,
		X: PassThrough
	};
});

const { tick } = await import('svelte');
const { chatId } = await import('$lib/stores');
type Writable<T> = import('svelte/store').Writable<T>;
const { default: LiveVoice } = await import('./LiveVoice.svelte');

// 批准卡刚弹出的 600ms 内不认点击和按键（和对话里的批准弹窗一样）。
const waitForArming = () => new Promise((resolve) => setTimeout(resolve, 650));

const pressKey = (key: string) => {
	const event = new Event('keydown', { bubbles: true, cancelable: true }) as KeyboardEvent;
	Object.defineProperty(event, 'key', { value: key });
	window.dispatchEvent(event);
};

const settle = async () => {
	for (let i = 0; i < 5; i++) {
		await tick();
		await Promise.resolve();
	}
};

const button = (target: HTMLElement, label: string) =>
	Array.from(target.querySelectorAll('button')).find(
		(el) => el.getAttribute('aria-label') === label || el.textContent?.trim() === label
	) as HTMLButtonElement | undefined;

describe('LiveVoice', () => {
	let target: HTMLElement;
	let component: InstanceType<typeof LiveVoice> | null;
	let turns: { user: string; assistant: string }[];
	let onClose: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		sessions.length = 0;
		openError.value = null;
		(chatId as Writable<string>).set('');
		localStorage.setItem('token', 'tok');
		target = document.createElement('div');
		document.body.appendChild(target);
		turns = [];
		onClose = vi.fn();
		component = new LiveVoice({
			target,
			props: {
				getContext: () => [{ role: 'user', content: '之前' }],
				onTurn: (turn: { user: string; assistant: string }) => {
					turns.push(turn);
				},
				onClose
			}
		});
	});

	afterEach(() => {
		component?.$destroy();
		component = null;
		target.remove();
	});

	it('starts with the chat context and writes each finished turn into the chat', async () => {
		await settle();
		const session = sessions[0];
		expect(session.start).toEqual({ token: 'tok', chat_id: null, context: [{ role: 'user', content: '之前' }] });
		session.callbacks.onStatus('listening');
		session.callbacks.onEvent({ type: 'transcript', role: 'user', text: '查下磁盘' });
		session.callbacks.onEvent({ type: 'transcript', role: 'assistant', text: '交给 Hermes' });
		session.callbacks.onEvent({ type: 'hermes', id: 'c1', state: 'running', task: '查磁盘' });
		await settle();
		expect(target.textContent).toContain('查下磁盘');
		expect(target.textContent).toContain('Hermes 处理中');
		expect(target.textContent).toContain('在听');
		session.callbacks.onEvent({ type: 'turn_complete' });
		session.callbacks.onEvent({ type: 'hermes', id: 'c1', state: 'done', task: '查磁盘', output: '剩 40G' });
		session.callbacks.onEvent({ type: 'transcript', role: 'assistant', text: '还剩 40G' });
		session.callbacks.onEvent({ type: 'turn_complete' });
		await settle();
		expect(turns).toEqual([
			{ user: '查下磁盘', assistant: '交给 Hermes' },
			{ user: '', assistant: '还剩 40G\n\n---\n\n**交给 Hermes：**查磁盘\n\n剩 40G' }
		]);
		expect(target.textContent).toContain('Hermes 已完成');

		// 新对话建好后把对话 ID 补告诉服务器
		(chatId as Writable<string>).set('chat-1');
		await settle();
		expect(session.sent).toContainEqual({ type: 'chat', chat_id: 'chat-1' });
	});

	it('answers a Hermes approval from the card', async () => {
		await settle();
		const session = sessions[0];
		session.callbacks.onEvent({
			type: 'approval',
			ref: 'r1',
			description: '删除临时文件',
			command: 'rm -rf /tmp/x',
			choices: ['once', 'session', 'deny']
		});
		await settle();
		expect(target.textContent).toContain('rm -rf /tmp/x');
		const dock = target.querySelector('[data-testid="live-voice-approvals"]');
		expect(dock?.textContent).toContain('后自动拒绝');
		// 按钮顺序和对话里的批准弹窗一致：拒绝、允许一次、本对话内允许
		expect(
			Array.from(dock!.querySelectorAll('[data-live-approval-choice]')).map((el) =>
				el.getAttribute('data-live-approval-choice')
			)
		).toEqual(['deny', 'once', 'session']);
		const allowBtn = button(target, '本对话内允许')!;
		allowBtn.click();
		await settle();
		// 刚弹出时的点击不算
		expect(session.sent).not.toContainEqual({ type: 'approval', ref: 'r1', choice: 'session' });
		await waitForArming();
		allowBtn.click();
		await settle();
		expect(session.sent).toContainEqual({ type: 'approval', ref: 'r1', choice: 'session' });
		expect(allowBtn.disabled).toBe(true);
		session.callbacks.onEvent({ type: 'approval_done', ref: 'r1', choice: 'session', accepted: true });
		await settle();
		expect(target.textContent).not.toContain('rm -rf /tmp/x');
	});

	it('updates header status when muted, shows full ended reason, and detaches running jobs', async () => {
		await settle();
		const session = sessions[0];
		session.callbacks.onStatus('listening');
		session.callbacks.onEvent({ type: 'hermes', id: 'j-run', state: 'running', task: '导出日志' });
		await settle();
		button(target, '静音')!.click();
		await settle();
		expect(target.textContent).toContain('已静音，点麦克风继续说');
		expect(target.textContent).not.toContain('在听，直接说');

		session.callbacks.onEnded('连接因网络波动断开，请检查网络后重试');
		await settle();
		expect(target.querySelector('[data-testid="live-voice-ended-reason"]')?.textContent).toContain(
			'连接因网络波动断开'
		);
		expect(target.textContent).toContain('Hermes 后台继续处理中');
		expect(target.textContent).not.toContain('Hermes 处理中');
		expect(target.textContent).toContain('结果会留在 Hermes 会话里');
	});

	it('says where a detached Hermes result goes once the chat exists', async () => {
		await settle();
		const session = sessions[0];
		(chatId as Writable<string>).set('chat-2');
		session.callbacks.onStatus('listening');
		session.callbacks.onEvent({ type: 'hermes', id: 'j1', state: 'running', task: '导出日志' });
		await settle();
		expect(target.textContent).toContain('挂断后它会继续做完，结果会写回这个对话');
		const card = target.querySelector('[data-testid="live-voice-job"]')!;
		expect(card.className).toContain('sc-row-live');
		expect(card.querySelector('.sc-edge')).toBeTruthy();
		session.callbacks.onEnded('网络断开太久，通话已结束');
		await settle();
		expect(target.textContent).toContain('Hermes 做完后会把结果写进这个对话');
		expect(target.querySelector('[data-testid="live-voice-job"]')!.className).not.toContain('sc-row-live');
	});

	it('colours the sigil and status dot by state', async () => {
		await settle();
		const session = sessions[0];
		const sigil = () => target.querySelector('[data-testid="live-voice-sigil"]')!;
		expect(target.querySelector('[role="dialog"]')!.className).toContain('halo-modal');
		session.callbacks.onStatus('connecting');
		await settle();
		expect(sigil().getAttribute('data-tone')).toBe('wait');
		session.callbacks.onStatus('listening');
		await settle();
		expect(sigil().getAttribute('data-tone')).toBe('listening');
		expect(sigil().getAttribute('data-state')).toBe('live');
		session.callbacks.onStatus('speaking');
		await settle();
		expect(sigil().getAttribute('data-tone')).toBe('speaking');
		expect(target.querySelector('[data-testid="live-voice-status-dot"]')!.getAttribute('data-tone')).toBe(
			'speaking'
		);
	});

	it('shows a lost microphone and retries it from the mic button', async () => {
		await settle();
		const session = sessions[0];
		session.callbacks.onStatus('listening');
		session.callbacks.onEvent({ type: 'mic', state: 'lost' });
		await settle();
		expect(target.textContent).toContain('麦克风断开了，点麦克风重试');
		expect(target.querySelector('[data-testid="live-voice-sigil"]')!.getAttribute('data-state')).toBe(
			'failed'
		);
		button(target, '重新连接麦克风')!.click();
		await settle();
		expect(session.retryMic).toHaveBeenCalled();
		session.callbacks.onEvent({ type: 'mic', state: 'ok' });
		await settle();
		expect(target.textContent).toContain('在听，直接说');
	});

	it('denies the oldest approval on Esc instead of hanging up', async () => {
		await settle();
		const session = sessions[0];
		session.callbacks.onStatus('listening');
		session.callbacks.onEvent({ type: 'approval', ref: 'r1', description: '', command: 'ls', choices: ['once', 'deny'] });
		session.callbacks.onEvent({ type: 'approval', ref: 'r2', description: '', command: 'pwd', choices: ['once', 'deny'] });
		await settle();
		pressKey('Escape');
		await settle();
		expect(session.sent).toEqual([]);
		await waitForArming();
		pressKey('Escape');
		await settle();
		expect(session.sent).toContainEqual({ type: 'approval', ref: 'r1', choice: 'deny' });
		expect(session.sent).not.toContainEqual({ type: 'approval', ref: 'r2', choice: 'deny' });
		expect(session.hangUp).not.toHaveBeenCalled();
	});

	it('warns before hanging up over a pending approval', async () => {
		await settle();
		const session = sessions[0];
		session.callbacks.onStatus('listening');
		session.callbacks.onEvent({ type: 'approval', ref: 'r1', description: '', command: 'ls', choices: ['once', 'deny'] });
		await settle();
		button(target, '挂断')!.click();
		await settle();
		expect(session.hangUp).not.toHaveBeenCalled();
		expect(target.querySelector('[data-testid="live-voice-hangup-warning"]')?.textContent).toContain(
			'还有 1 条命令等你批准'
		);
		button(target, '挂断')!.click();
		await settle();
		expect(session.hangUp).toHaveBeenCalled();
	});

	it('ensures chat creation on first transcript and separates barge-in turns', async () => {
		component?.$destroy();
		sessions.length = 0;
		const onEnsureChat = vi.fn(async () => {
			(chatId as Writable<string>).set('chat-early');
			return 'chat-early';
		});
		component = new LiveVoice({
			target,
			props: {
				getContext: () => [],
				onEnsureChat,
				onTurn: (turn: { user: string; assistant: string }) => {
					turns.push(turn);
				},
				onClose
			}
		});
		await settle();
		const session = sessions[0];
		session.callbacks.onStatus('listening');
		session.callbacks.onEvent({ type: 'transcript', role: 'user', text: '讲个故事' });
		session.callbacks.onEvent({ type: 'transcript', role: 'assistant', text: '从前有座山' });
		session.callbacks.onEvent({ type: 'transcript', role: 'user', text: '停一下查磁盘' });
		session.callbacks.onEvent({ type: 'interrupted' });
		session.callbacks.onEvent({ type: 'transcript', role: 'assistant', text: '好的去查' });
		session.callbacks.onEvent({ type: 'turn_complete' });
		await settle();
		expect(onEnsureChat).toHaveBeenCalledTimes(1);
		expect(session.sent).toContainEqual({ type: 'chat', chat_id: 'chat-early' });
		expect(turns).toEqual([
			{ user: '讲个故事', assistant: '从前有座山' },
			{ user: '停一下查磁盘', assistant: '好的去查' }
		]);
	});

	it('flushes the unfinished turn and closes when the user hangs up', async () => {
		await settle();
		const session = sessions[0];
		session.callbacks.onEvent({ type: 'transcript', role: 'user', text: '再见' });
		button(target, '挂断')!.click();
		await settle();
		expect(session.hangUp).toHaveBeenCalled();
		expect(turns).toEqual([{ user: '再见', assistant: '' }]);
		expect(onClose).toHaveBeenCalled();
	});

	it('keeps the panel open with the reason and reconnects on request', async () => {
		await settle();
		sessions[0].callbacks.onEvent({ type: 'end', reason: '10 分钟没有人说话，已自动挂断' });
		sessions[0].callbacks.onEnded('10 分钟没有人说话，已自动挂断');
		await settle();
		expect(target.textContent).toContain('10 分钟没有人说话');
		expect(onClose).not.toHaveBeenCalled();
		button(target, '重新连接')!.click();
		await settle();
		expect(sessions).toHaveLength(2);
	});

	it('explains a refused microphone instead of closing', async () => {
		component?.$destroy();
		sessions.length = 0;
		openError.value = { name: 'NotAllowedError' };
		component = new LiveVoice({
			target,
			props: { getContext: () => [], onTurn: () => undefined, onClose }
		});
		await settle();
		expect(target.textContent).toContain('没有麦克风权限');
		expect(button(target, '重新连接')).toBeTruthy();
	});
});
