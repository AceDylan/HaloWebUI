import type { SvelteComponent } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
import { clearSuggestionDraft, readSuggestionDraft } from '$lib/utils/suggestion-drafts';

installDominoDom('http://localhost/c/1');

const tick = () => new Promise((r) => setTimeout(r, 0));
let app: SvelteComponent | null = null;
afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
	window.localStorage?.clear();
});

const recommend = [
	{ label: '按推荐做', text: '按你推荐的做' },
	{ label: '按推荐做并发布', text: '按你推荐的做，按发布流程做', release: true }
];

describe('HermesQuickReplies', () => {
	it('sends the reply in one tap, once, and is ready again for the next run', async () => {
		const { default: QuickReplies } = await import('./HermesQuickReplies.svelte');
		const target = document.createElement('div');
		document.body.appendChild(target);
		const onSend = vi.fn();
		app = new QuickReplies({
			target,
			props: { replies: recommend, runner: 'reclaude', runId: 'run-1', onSend }
		});
		await tick();
		const group = target.querySelector('[data-halo-quick-replies]')!;
		expect(group.getAttribute('role')).toBe('group');
		const buttons = () => Array.from(target.querySelectorAll('button')) as HTMLButtonElement[];
		expect(buttons().map((b) => b.getAttribute('type'))).toEqual(['button', 'button']);
		expect(buttons().map((b) => b.textContent?.trim())).toEqual(['按推荐做', '按推荐做并发布']);
		// The publishing one says so to a screen reader too.
		expect(buttons()[1].getAttribute('aria-label')).toContain('发布');
		expect(buttons()[1].hasAttribute('data-release')).toBe(true);
		expect(buttons()[0].hasAttribute('data-release')).toBe(false);

		buttons()[1].click();
		buttons()[1].click();
		buttons()[0].click();
		await tick();
		expect(onSend).toHaveBeenCalledTimes(1);
		expect(onSend).toHaveBeenCalledWith('按你推荐的做，按发布流程做', false);
		expect(buttons().every((b) => b.disabled)).toBe(true);

		// The next report (another run): tappable again.
		app.$set({ replies: [{ label: '继续', text: '继续' }], runId: 'run-2' });
		await tick();
		expect(buttons().map((b) => b.disabled)).toEqual([false]);
		buttons()[0].click();
		expect(onSend).toHaveBeenLastCalledWith('继续', false);

		// Nothing to offer: no row at all.
		app.$set({ replies: [] });
		await tick();
		expect(target.querySelector('[data-halo-quick-replies]')).toBeFalsy();
	});

	it('says what 换 X 接手 does instead of reading its command out, and sends the command', async () => {
		const { default: QuickReplies } = await import('./HermesQuickReplies.svelte');
		const target = document.createElement('div');
		document.body.appendChild(target);
		const onSend = vi.fn();
		const hint = '换 offiagy 接着做，带上你的原话、已有的结果和日志';
		app = new QuickReplies({
			target,
			props: {
				replies: [
					{ label: '继续', text: '继续' },
					{ label: '换 offiagy 接手', text: '/offiagy 接手 run-1', hint }
				],
				runner: 'codex',
				runId: 'run-1',
				onSend
			}
		});
		await tick();
		const [resume, handoff] = Array.from(target.querySelectorAll('button')) as HTMLButtonElement[];
		expect(resume.getAttribute('aria-label')).toBe('发送「继续」');
		expect(handoff.getAttribute('aria-label')).toBe(hint);
		expect(handoff.getAttribute('title')).toBe(hint);
		handoff.click();
		expect(onSend).toHaveBeenCalledWith('/offiagy 接手 run-1', false);
	});

	it('lets a send that stopped short be tried again after a while', async () => {
		vi.useFakeTimers();
		try {
			const { default: QuickReplies } = await import('./HermesQuickReplies.svelte');
			const target = document.createElement('div');
			document.body.appendChild(target);
			const onSend = vi.fn();
			app = new QuickReplies({
				target,
				props: { replies: [{ label: '继续', text: '继续' }], runner: 'codex', runId: 'r', onSend }
			});
			const button = () => target.querySelector('button') as HTMLButtonElement;
			button().click();
			await vi.advanceTimersByTimeAsync(10);
			expect(button().disabled).toBe(true);
			await vi.advanceTimersByTimeAsync(5000);
			expect(button().disabled).toBe(false);
			button().click();
			expect(onSend).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('sends the ticked suggestions, the recommended ones to begin with', async () => {
		const { default: QuickReplies } = await import('./HermesQuickReplies.svelte');
		const target = document.createElement('div');
		document.body.appendChild(target);
		const onSend = vi.fn();
		const suggestions = [
			{ n: 1, title: '加监控', detail: '掉线时提醒', on: true },
			{ n: 2, title: '重构设置页', detail: '', on: false }
		];
		const mount = () =>
			new QuickReplies({
				target,
				props: { replies: recommend, suggestions, runner: 'officlaude', runId: 'run-9', onSend }
			});
		app = mount();
		await tick();
		const labels = () =>
			Array.from(target.querySelectorAll('button'))
				.slice(0, 4)
				.map((b) => b.textContent?.trim());
		const boxes = () => Array.from(target.querySelectorAll('input')) as HTMLInputElement[];
		const change = async (index: number, checked: boolean) => {
			boxes()[index].checked = checked;
			boxes()[index].dispatchEvent(new Event('change'));
			await tick();
		};
		// In place of 按推荐做, which would leave out what is ticked here.
		const all = '全部做并发布 2 项';
		expect(labels()).toEqual(['收起清单', '做选中的 1 项', '做并发布 1 项', all]);
		expect(boxes().map((box) => box.checked)).toEqual([true, false]);

		await change(0, false);
		const buttons = () => Array.from(target.querySelectorAll('button')) as HTMLButtonElement[];
		expect(
			buttons()
				.slice(0, 4)
				.map((b) => b.disabled)
		).toEqual([false, true, true, false]);
		await change(1, true);
		expect(labels()).toEqual(['收起清单', '做选中的 1 项', '做并发布 1 项', all]);

		// Typing hides the row; it comes back with the same ticks, folded or not as it was.
		buttons()[0].click();
		await tick();
		app.$destroy();
		app = mount();
		await tick();
		expect(labels()[0]).toBe('挑一挑（已选 1/2）');
		expect(boxes()).toEqual([]);
		buttons()[2].click();
		expect(onSend).toHaveBeenCalledWith('做建议清单第 2 项，没选的先留着不做，按发布流程做', true);
	});

	it('keeps the list folded where it would cover the report: a phone, a low screen', async () => {
		const { default: QuickReplies } = await import('./HermesQuickReplies.svelte');
		const suggestions = [
			{ n: 1, title: '甲', detail: '', on: true },
			{ n: 2, title: '乙', detail: '', on: false }
		];
		const before = window.matchMedia;
		try {
			for (const [low, run] of [[true, 'run-low'], [false, 'run-high']] as const) {
				window.matchMedia = ((query: string) => ({ matches: low && query.includes('max-height') })) as never;
				const target = document.createElement('div');
				document.body.appendChild(target);
				app = new QuickReplies({ target, props: { replies: recommend, suggestions, runner: 'reclaude', runId: run, onSend: vi.fn() } });
				await tick();
				expect(target.querySelectorAll('input').length).toBe(low ? 0 : 2);
				app.$destroy();
				app = null;
			}
		} finally {
			window.matchMedia = before;
		}
	});

	it('does and publishes the whole list in one tap, offered while not all of it is ticked', async () => {
		const { default: QuickReplies } = await import('./HermesQuickReplies.svelte');
		const target = document.createElement('div');
		document.body.appendChild(target);
		const onSend = vi.fn();
		const suggestions = [
			{ n: 1, title: '加监控', detail: '', on: false },
			{ n: 3, title: '重构设置页', detail: '', on: false }
		];
		app = new QuickReplies({
			target,
			props: { replies: recommend, suggestions, runner: 'codex', runId: 'run-11', onSend }
		});
		await tick();
		const all = () =>
			Array.from(target.querySelectorAll('button')).find((b) =>
				b.textContent?.includes('全部做并发布 2 项')
			) as HTMLButtonElement;
		expect(all().disabled).toBe(false);
		expect(all().hasAttribute('data-release')).toBe(true);
		all().click();
		expect(onSend).toHaveBeenCalledWith(
			'做建议清单第 1、3 项，没选的先留着不做，按发布流程做',
			true
		);
		app.$set({ suggestions: suggestions.map((item) => ({ ...item, on: true })), runId: 'run-12' });
		await tick();
		expect(all()).toBeUndefined();
	});

	it('sends what was added with the picks, and hands them to another runner when asked', async () => {
		const { default: QuickReplies } = await import('./HermesQuickReplies.svelte');
		const target = document.createElement('div');
		document.body.appendChild(target);
		const onSend = vi.fn();
		const suggestions = [{ n: 1, title: '加监控', detail: '', on: true }];
		const mount = () =>
			new QuickReplies({
				target,
				props: { replies: recommend, suggestions, runner: 'codex', runId: 'run-10', onSend }
			});
		app = mount();
		await tick();
		const button = (label: string) =>
			Array.from(target.querySelectorAll('button')).find(
				(b) => b.textContent?.trim() === label
			) as HTMLButtonElement;
		// The run that wrote the list, unless another is picked.
		expect(button('codex').getAttribute('aria-pressed')).toBe('true');
		const note = target.querySelector('textarea') as HTMLTextAreaElement;
		note.value = '只改手机端';
		note.dispatchEvent(new Event('input'));
		button('官方 Claude').click();
		await tick();
		expect(button('官方 Claude').getAttribute('aria-pressed')).toBe('true');
		expect(button('codex').getAttribute('aria-pressed')).toBe('false');

		// Folded and mounted again: kept, and the folded row says there is a note and who does it.
		button('收起清单').click();
		app.$destroy();
		app = mount();
		await tick();
		expect(button('挑一挑（已选 1/1，有补充）')).toBeTruthy();
		button('让 官方 Claude 做并发布 1 项').click();
		expect(onSend).toHaveBeenCalledWith(
			'/officlaude 接手 run-10 做建议清单第 1 项，没选的先留着不做，按发布流程做\n补充要求：只改手机端',
			true
		);
		// Kept in this browser until the message is in the chat (MessageInput.svelte clears it).
		expect(readSuggestionDraft('run-10')).toMatchObject({
			note: '只改手机端',
			doer: 'officlaude',
			open: false
		});
		clearSuggestionDraft('run-10');
		app.$destroy();
		app = mount();
		await tick();
		expect(button('codex').getAttribute('aria-pressed')).toBe('true');
		expect((target.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
	});

	it('offers a second opinion and the pages to open, also with nothing else to answer', async () => {
		const { default: QuickReplies } = await import('./HermesQuickReplies.svelte');
		const target = document.createElement('div');
		document.body.appendChild(target);
		const onSend = vi.fn();
		app = new QuickReplies({
			target,
			props: {
				replies: [],
				reviews: [{ label: '让 Codex 复核', text: '/codex 复核 run-1' }],
				links: [{ title: '监控页', url: 'https://m.example.com/' }],
				runner: 'officlaude',
				runId: 'run-1',
				onSend
			}
		});
		await tick();
		const link = target.querySelector('a')!;
		expect(link.getAttribute('href')).toBe('https://m.example.com/');
		expect(link.getAttribute('rel')).toContain('noopener');
		expect(link.textContent?.trim()).toBe('打开：监控页');
		const button = target.querySelector('button') as HTMLButtonElement;
		expect(button.textContent?.trim()).toBe('让 Codex 复核');
		button.click();
		button.click();
		expect(onSend).toHaveBeenCalledTimes(1);
		expect(onSend).toHaveBeenCalledWith('/codex 复核 run-1', false);
	});

	it('still shows the side chat entry when a plain report has only onAsk', async () => {
		const { default: QuickReplies } = await import('./HermesQuickReplies.svelte');
		const target = document.createElement('div');
		document.body.appendChild(target);
		const onAsk = vi.fn();
		app = new QuickReplies({
			target,
			props: {
				replies: [],
				reviews: [],
				links: [],
				runner: 'codex',
				runId: 'run-plain',
				onAsk
			}
		});
		await tick();
		const ask = target.querySelector('[data-halo-report-ask]') as HTMLButtonElement | null;
		expect(ask).toBeTruthy();
		expect(ask!.textContent?.trim()).toBe('旁聊');
		ask!.click();
		expect(onAsk).toHaveBeenCalledTimes(1);
	});
});
