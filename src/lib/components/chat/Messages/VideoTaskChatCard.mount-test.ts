import { afterEach, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/c/chat-v');
const api = vi.hoisted(() => ({
	getVideoTask: vi.fn(),
	stopVideoTask: vi.fn(),
	replyVideoTask: vi.fn(),
	videoPoster: () => '',
	videoTaskLive: (task: { state?: string } | null) => task?.state === 'running' || task?.state === 'background'
}));
vi.mock('$lib/apis/video-studio', () => api);
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast: toasts }));

const task = {
	id: 'chat-v',
	chatId: 'chat-v',
	messageId: 'round-2',
	cardMessageId: 'reply-2',
	title: '番茄工作法',
	maker: 'officlaude',
	state: 'replied',
	waiting: 'question',
	question: '第二句是什么？',
	now: '在等你回复：第二句是什么？',
	prep: null,
	steps: 0,
	startedAt: 100,
	endedAt: 200,
	videos: [],
	runner: null,
	error: '',
	endedIn: null
};
let app: { $destroy(): void; $set(props: Record<string, unknown>): void } | undefined;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const mount = async (messageId: string, refreshKey = '') => {
	const Card = (await import('./VideoTaskChatCard.svelte')).default;
	app = new Card({ target: document.body, props: { chatId: 'chat-v', messageId, refreshKey } });
	await vi.waitFor(() => expect(document.querySelector('[data-video-task="chat-v"]')).toBeTruthy());
	await tick();
};
afterEach(() => {
	api.getVideoTask.mockReset();
	api.replyVideoTask.mockReset();
	toasts.success.mockClear();
	toasts.error.mockClear();
	app?.$destroy();
	app = undefined;
	document.body.innerHTML = '';
});

it('takes answers only on the card of the round the task is at; older cards just show it', async () => {
	api.getVideoTask.mockResolvedValue(task);
	await mount('reply-1');
	expect(document.body.textContent).toContain('等你回复');
	expect(document.querySelector('[data-video-task-reply]')).toBeFalsy();
	app?.$destroy();
	document.body.innerHTML = '';
	await mount('reply-2');
	expect(document.querySelector('[data-video-task-reply="question"]')).toBeTruthy();
	expect(document.querySelector('[data-video-task-question]')?.textContent).toContain('第二句是什么');
});

it('the chat moving on (answered in the chat or on Telegram) reads a waiting card again once, then no polling', async () => {
	api.getVideoTask.mockResolvedValue(task);
	await mount('reply-2', 'reply-2:1');
	await sleep(1200);
	expect(api.getVideoTask).toHaveBeenCalledTimes(1);
	// the user's message, then the reply streaming and done: read once, about a second later
	api.getVideoTask.mockResolvedValue({ ...task, state: 'running', waiting: null, question: '', now: '在做' });
	app!.$set({ refreshKey: 'user-3:0' });
	app!.$set({ refreshKey: 'reply-3:0' });
	await sleep(300);
	expect(api.getVideoTask).toHaveBeenCalledTimes(1);
	await vi.waitFor(() => expect(api.getVideoTask).toHaveBeenCalledTimes(2), { timeout: 3000 });
	await vi.waitFor(() => expect(document.querySelector('[data-video-task-reply]')).toBeFalsy());

	// gone before the second: nothing read
	api.getVideoTask.mockResolvedValue(task);
	app?.$destroy();
	app = undefined;
	document.body.innerHTML = '';
	await mount('reply-2', 'a');
	const calls = api.getVideoTask.mock.calls.length;
	app!.$set({ refreshKey: 'b' });
	app?.$destroy();
	app = undefined;
	await sleep(1300);
	expect(api.getVideoTask).toHaveBeenCalledTimes(calls);
});

it('back in the foreground, a card waiting for an answer is read again', async () => {
	api.getVideoTask.mockResolvedValue(task);
	await mount('reply-2');
	expect(api.getVideoTask).toHaveBeenCalledTimes(1);
	Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
	document.dispatchEvent(new Event('visibilitychange'));
	await vi.waitFor(() => expect(api.getVideoTask).toHaveBeenCalledTimes(2));
	// a finished one is not
	api.getVideoTask.mockResolvedValue({ ...task, state: 'done', waiting: null });
	app!.$set({ refreshKey: 'x' });
	app!.$set({ refreshKey: 'y' });
	await vi.waitFor(() => expect(api.getVideoTask).toHaveBeenCalledTimes(3), { timeout: 3000 });
	document.dispatchEvent(new Event('visibilitychange'));
	await sleep(50);
	expect(api.getVideoTask).toHaveBeenCalledTimes(3);
});

// A runner that halted: out of quota (goes on by itself), failed or stopped elsewhere. The card says
// so and offers 继续 / 换 X 接手 (the runners given by the server); left alone, nothing changes.
const halted = {
	...task,
	maker: 'officlaude',
	state: 'background',
	waiting: null,
	question: '',
	now: 'officlaude 额度用完，约 22:41 重置后接着做',
	endedAt: null,
	runner: { runId: 'r1', agent: 'officlaude', step: 12 },
	stopRef: 'runner:r1',
	pause: { resumeAt: '22:41' },
	takeover: {
		reason: 'quota',
		resume: false,
		targets: [
			{ key: 'claude', label: '官方 Claude' },
			{ key: 'codex', label: 'codex' }
		]
	}
};
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as T | null;
const type = async (value: string) => {
	const box = q<HTMLTextAreaElement>('[data-video-task-handoff-text]')!;
	box.value = value;
	box.dispatchEvent(new Event('input'));
	await tick();
};

it('waiting for the quota: says it goes on by itself, nothing moves, and it can be stopped', async () => {
	api.getVideoTask.mockResolvedValue(halted);
	await mount('');
	expect(q('[data-status]')?.textContent).toContain('等额度重置');
	expect(q('[data-step="make"]')?.getAttribute('data-state')).toBe('pending');
	expect(q('[data-video-task]')?.querySelector('[data-sc-live]')).toBeFalsy();
	expect(q('[data-cell="now"]')?.hasAttribute('data-live')).toBe(false);
	expect(q<HTMLButtonElement>('[data-video-task-stop]')?.disabled).toBe(false);
	expect(q('[data-video-task-takeover-note]')?.textContent).toBe(
		'约 22:41 额度重置后会自动接着做，不用管。等不及可以换人接手，已经做好的部分会带过去。'
	);
	expect(q('[data-video-task-resume]')).toBeFalsy();
	expect([...document.querySelectorAll('[data-video-task-handoff]')].map((b) => b.textContent?.trim())).toEqual([
		'换 官方 Claude 接手',
		'换 codex 接手'
	]);
	// no reset time known
	app?.$destroy();
	document.body.innerHTML = '';
	api.getVideoTask.mockResolvedValue({ ...halted, pause: { resumeAt: '' } });
	await mount('');
	expect(q('[data-video-task-takeover-note]')?.textContent).toMatch(/^额度重置后会自动接着做，不用管。/);
});

it('换 X 接手 is confirmed in place, sent once with what was added, and the card follows the new round', async () => {
	api.getVideoTask.mockResolvedValue(halted);
	let answer!: (value: unknown) => void;
	api.replyVideoTask.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
	await mount('');
	q<HTMLButtonElement>('[data-video-task-handoff="codex"]')!.click();
	await tick();
	await tick();
	const confirm = q('[data-video-task-handoff-confirm="codex"]')!;
	expect(confirm.getAttribute('role')).toBe('group');
	expect(document.getElementById(confirm.getAttribute('aria-labelledby')!)?.textContent).toBe('换 codex 接手');
	expect(confirm.textContent).toContain('原来的执行器会停止等待，不再自动接着做。');
	const box = q<HTMLTextAreaElement>('[data-video-task-handoff-text]')!;
	expect(box.getAttribute('placeholder')).toBe('补充要求（可不写）');
	expect(box.getAttribute('maxlength')).toBe('4000');
	expect(document.querySelector(`label[for="${box.id}"]`)).toBeTruthy();
	expect(api.replyVideoTask).not.toHaveBeenCalled();
	await type('  保留字幕样式  ');
	const go = q<HTMLButtonElement>('[data-video-task-handoff-send]')!;
	expect(go.textContent?.trim()).toBe('确认换 codex 接手');
	go.click();
	go.click();
	await tick();
	expect(q<HTMLButtonElement>('[data-video-task-handoff-send]')?.disabled).toBe(true);
	expect(api.replyVideoTask).toHaveBeenCalledTimes(1);
	const [, chatId, form] = api.replyVideoTask.mock.calls[0];
	expect(chatId).toBe('chat-v');
	expect(form).toMatchObject({ action: 'handoff', target: 'codex', text: '保留字幕样式', expectedRef: 'round-2' });
	answer({
		...halted,
		messageId: 'round-3',
		pause: null,
		takeover: null,
		maker: 'codex',
		tookOverFrom: 'officlaude',
		runner: { runId: 'r2', agent: 'codex' },
		now: 'codex 接手制作'
	});
	await vi.waitFor(() => expect(q('[data-video-task-takeover]')).toBeFalsy());
	expect(toasts.success).toHaveBeenCalledWith('已换 codex 接手');
	expect(q('[data-video-task-facts]')?.textContent).toContain('接手自 officlaude');
	expect(q('[data-status]')?.textContent).toContain('后台制作');
});

it('取消 (or Esc) folds the confirmation without sending', async () => {
	api.getVideoTask.mockResolvedValue(halted);
	await mount('');
	q<HTMLButtonElement>('[data-video-task-handoff="claude"]')!.click();
	await tick();
	await type('随便');
	q<HTMLButtonElement>('[data-video-task-handoff-cancel]')!.click();
	await tick();
	await tick();
	expect(q('[data-video-task-handoff-confirm]')).toBeFalsy();
	expect(q('[data-video-task-handoff="claude"]')).toBeTruthy();
	q<HTMLButtonElement>('[data-video-task-handoff="codex"]')!.click();
	await tick();
	// the text was dropped with the cancel
	expect(q<HTMLTextAreaElement>('[data-video-task-handoff-text]')!.value).toBe('');
	q('[data-video-task-handoff-text]')!.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true }), { key: 'Escape' }));
	await tick();
	expect(q('[data-video-task-handoff-confirm]')).toBeFalsy();
	expect(api.replyVideoTask).not.toHaveBeenCalled();
});

it('failed: 继续 goes at once to the same runner; only handing over when it cannot', async () => {
	const failed = {
		...halted,
		state: 'failed',
		endedIn: 'runner',
		pause: null,
		now: 'officlaude 出错退出',
		endedAt: 300,
		takeover: { reason: 'failed', resume: true, targets: [{ key: 'codex', label: 'codex' }] }
	};
	api.getVideoTask.mockResolvedValue(failed);
	api.replyVideoTask.mockResolvedValue({ ...failed, state: 'background', takeover: null, endedAt: null, messageId: 'round-3' });
	await mount('');
	expect(q('[data-video-task-takeover="failed"]')).toBeTruthy();
	expect(q('[data-video-task-takeover-note]')?.textContent).toBe('已经做好的部分还在，可以接着做，也可以换人接手。');
	q<HTMLButtonElement>('[data-video-task-resume]')!.click();
	await vi.waitFor(() => expect(api.replyVideoTask).toHaveBeenCalledTimes(1));
	const form = api.replyVideoTask.mock.calls[0][2];
	expect(form).toMatchObject({ action: 'resume', text: '', expectedRef: 'round-2' });
	expect('target' in form).toBe(false);
	await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('已让它接着做'));
	expect(q('[data-video-task-takeover]')).toBeFalsy();

	app?.$destroy();
	document.body.innerHTML = '';
	api.getVideoTask.mockResolvedValue({ ...failed, state: 'stopped', takeover: { reason: 'stopped', resume: false, targets: failed.takeover.targets } });
	await mount('');
	expect(q('[data-video-task-takeover-note]')?.textContent).toBe('已经做好的部分还在，可以换人接手。');
	expect(q('[data-video-task-resume]')).toBeFalsy();
});

it('an older backend (no pause, no takeover) shows the card as before', async () => {
	const { pause, takeover, ...old } = halted;
	void pause;
	void takeover;
	api.getVideoTask.mockResolvedValue(old);
	await mount('');
	expect(q('[data-status]')?.textContent).toContain('后台制作');
	expect(q('[data-step="make"]')?.getAttribute('data-state')).toBe('active');
	expect(q('[data-video-task-takeover]')).toBeFalsy();
	app?.$destroy();
	document.body.innerHTML = '';
	api.getVideoTask.mockResolvedValue({ ...old, state: 'failed', endedIn: 'runner', endedAt: 300 });
	await mount('');
	expect(q('[data-video-task-takeover]')).toBeFalsy();
	expect(q('[data-video-task-reply]')).toBeFalsy();
	// an older round's card never offers it
	app?.$destroy();
	document.body.innerHTML = '';
	api.getVideoTask.mockResolvedValue(halted);
	await mount('reply-1');
	expect(q('[data-video-task-takeover]')).toBeFalsy();
});

it('a 409 reads the task again and keeps what was written', async () => {
	api.getVideoTask.mockResolvedValue(halted);
	api.replyVideoTask.mockRejectedValue({ status: 409, detail: '任务已经往前走了' });
	await mount('');
	q<HTMLButtonElement>('[data-video-task-handoff="codex"]')!.click();
	await tick();
	await type('保留字幕');
	q<HTMLButtonElement>('[data-video-task-handoff-send]')!.click();
	await vi.waitFor(() => expect(api.getVideoTask).toHaveBeenCalledTimes(2));
	await vi.waitFor(() => expect(q('[data-video-task-reply-error]')?.textContent).toContain('任务已经往前走了'));
	expect(q<HTMLTextAreaElement>('[data-video-task-handoff-text]')!.value).toBe('保留字幕');
	expect(q<HTMLButtonElement>('[data-video-task-handoff-send]')!.disabled).toBe(false);
	// taken over on Telegram meanwhile: the re-read task folds it
	api.replyVideoTask.mockClear();
	api.replyVideoTask.mockRejectedValue({ status: 409, detail: '已被接手' });
	api.getVideoTask.mockResolvedValue({ ...halted, pause: null, takeover: null, messageId: 'round-3', tookOverFrom: 'officlaude' });
	q<HTMLButtonElement>('[data-video-task-handoff-send]')!.click();
	await vi.waitFor(() => expect(q('[data-video-task-takeover]')).toBeFalsy());
});

it('back in the foreground, a failed or stopped card is read again (it may have been taken over elsewhere)', async () => {
	api.getVideoTask.mockResolvedValue({ ...halted, state: 'failed', pause: null, endedAt: 300 });
	await mount('');
	expect(api.getVideoTask).toHaveBeenCalledTimes(1);
	Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
	document.dispatchEvent(new Event('visibilitychange'));
	await vi.waitFor(() => expect(api.getVideoTask).toHaveBeenCalledTimes(2));
});

const reviewed = {
	...task,
	state: 'done',
	waiting: null,
	question: '',
	now: '成片在家里电脑',
	review: {
		checked: '已查：停滞、黑屏。',
		fileIds: [],
		findings: [
			{ at: 12.5, end: 16, sure: true, text: '画面静止：3.5 秒完全没有变化', version: '' },
			{ at: 62, end: 62, sure: false, text: '画面与旁白：对不上', version: '竖版' }
		]
	}
};

it('自动审片: the measured findings start ticked, and only the ticked ones go back as 再改一版', async () => {
	api.getVideoTask.mockResolvedValue(reviewed);
	api.replyVideoTask.mockResolvedValue({ ...reviewed, state: 'running', review: null, messageId: 'round-3' });
	await mount('reply-2');
	const boxes = () => Array.from(document.querySelectorAll<HTMLInputElement>('[data-video-task-finding]'));
	expect(boxes().map((box) => box.checked)).toEqual([true, false]);
	const send = () => document.querySelector<HTMLButtonElement>('[data-video-task-findings-send]')!;
	expect(send().textContent).toContain('返工选中的 1 处');
	boxes()[0].checked = false;
	boxes()[0].dispatchEvent(new Event('change'));
	await tick();
	expect(send().disabled).toBe(true);
	boxes()[1].checked = true;
	boxes()[1].dispatchEvent(new Event('change'));
	await tick();
	send().click();
	await vi.waitFor(() => expect(api.replyVideoTask).toHaveBeenCalledTimes(1));
	const form = api.replyVideoTask.mock.calls[0][2];
	expect([form.action, form.expectedRef]).toEqual(['again', 'round-2']);
	expect(form.text).toContain('- 竖版 1:02.0 画面与旁白：对不上');
	expect(form.text).not.toContain('画面静止');
	await vi.waitFor(() => expect(document.querySelector('[data-video-task-review]')).toBeFalsy());
});

it('a review without findings says so, and a video that was not reviewed says nothing', async () => {
	api.getVideoTask.mockResolvedValue({ ...reviewed, review: { ...reviewed.review, findings: [] } });
	await mount('reply-2');
	expect(document.querySelector('[data-video-task-review]')?.textContent).toContain('未发现需要返工的问题');
	expect(document.querySelector('[data-video-task-findings-send]')).toBeFalsy();
	app?.$destroy();
	document.body.innerHTML = '';
	api.getVideoTask.mockResolvedValue({ ...reviewed, review: null });
	await mount('reply-2');
	expect(document.querySelector('[data-video-task-review]')).toBeFalsy();
	expect(document.querySelector('[data-video-task-revise-open]')).toBeTruthy();
});
