import type { SvelteComponent } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
import { parseRunQuestions } from '$lib/utils/run-questions';

installDominoDom('http://localhost/c/1');

const tick = () => new Promise((r) => setTimeout(r, 0));
let app: SvelteComponent | null = null;
let target: HTMLElement;
afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
	window.localStorage?.clear();
});

const REPORT = `QUESTION:
1. 旧配置怎么处理？
   - A. 保留：随时能退回
   - B. 清理
2. 应用到哪些项目？（可多选）
   - A. Hub（推荐）
   - B. HaloWebUI
3. 放哪个目录？`;

const mount = async (report = REPORT, runId = 'run-1') => {
	// the rules of answering, on the plain card; a pilot asking one by one is orbit/honor.mount-test
	(await import('$lib/stores')).settings.set({ playLayer: false } as never);
	const { default: Card } = await import('./RunQuestionCard.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	const onSend = vi.fn();
	app = new Card({
		target,
		props: { questions: parseRunQuestions(report), runner: 'codex', runId, onSend }
	});
	await tick();
	return onSend;
};
const button = (label: string) =>
	Array.from(target.querySelectorAll('button')).find(
		(b) => b.textContent?.trim() === label
	) as HTMLButtonElement;
const inputs = () => Array.from(target.querySelectorAll('input')) as HTMLInputElement[];
const choose = async (index: number) => {
	inputs()[index].dispatchEvent(new Event('change'));
	await tick();
};
const write = async (n: number, text: string) => {
	const field = target.querySelector(`[data-halo-question-own="${n}"]`) as HTMLTextAreaElement;
	field.value = text;
	field.dispatchEvent(new Event('input'));
	await tick();
};

describe('RunQuestionCard', () => {
	it('sends once every question has a choice or words', async () => {
		const onSend = await mount();
		expect(inputs().map((i) => i.getAttribute('type'))).toEqual([
			'radio',
			'radio',
			'checkbox',
			'checkbox'
		]);
		expect(target.querySelector('[role="status"]')?.textContent).toContain('第 1、3 题还没选');
		expect(button('确认并继续').disabled).toBe(true);

		await choose(1);
		await choose(3);
		await write(3, '/data/conf');
		expect(button('确认并继续').disabled).toBe(false);
		button('确认并发布').click();
		expect(onSend).toHaveBeenCalledWith(
			'回答你的问题：\n1. 旧配置怎么处理？\n   → B. 清理\n' +
				'2. 应用到哪些项目？\n   → A. Hub；B. HaloWebUI\n3. 放哪个目录？\n   → /data/conf\n按发布流程做。'
		);
	});

	it('takes own words in place of a single choice, besides several', async () => {
		const onSend = await mount();
		await choose(0);
		await write(1, '先挪走');
		await write(2, '还有网关');
		await write(3, '随便');
		button('确认并继续').click();
		expect(onSend.mock.calls[0][0]).toContain('1. 旧配置怎么处理？\n   → 先挪走\n');
		expect(onSend.mock.calls[0][0]).toContain('→ A. Hub；还有网关\n');
		// A choice made afterwards takes the place of the words.
		await choose(0);
		button('确认并继续').click();
		expect(onSend.mock.calls[1][0]).toContain('→ A. 保留：随时能退回\n');
	});

	it('keeps the answers of a run for when the card comes back', async () => {
		await mount();
		await choose(1);
		await write(3, '/data');
		app?.$destroy();
		const onSend = await mount();
		button('确认并继续').click();
		expect(onSend.mock.calls[0][0]).toContain('→ B. 清理\n');
		expect(onSend.mock.calls[0][0]).toContain('→ /data');
		// Another run starts from what it recommends.
		app?.$destroy();
		await mount(REPORT, 'run-2');
		expect(button('确认并继续').disabled).toBe(true);
	});

	it('is folded on a phone and says what is chosen', async () => {
		vi.stubGlobal('matchMedia', undefined);
		const before = window.matchMedia;
		window.matchMedia = (() => ({ matches: true })) as never;
		try {
			await mount('QUESTION: 怎么做？\n- A. 保留（推荐）\n- B. 清理');
			expect(inputs()).toEqual([]);
			expect(target.querySelector('[role="status"]')?.textContent).toContain('已选：保留');
			// in full and before the buttons: what is confirmed may be a release
			expect(target.querySelector('[role="status"]')?.className).toMatch(/order-first(?!.*truncate)/);
			expect(button('确认并继续').disabled).toBe(false);
			button('打开选项').click();
			await tick();
			expect(inputs()).toHaveLength(2);
		} finally {
			window.matchMedia = before;
			vi.unstubAllGlobals();
		}
	});

	it('does not reset edits when the parent passes a fresh questions array for the same run', async () => {
		const onSend = await mount();
		await choose(1);
		await write(3, '/srv/new');
		window.localStorage.clear();
		// Parent re-renders with a newly parsed array for the same runId/questions.
		app!.$set({ questions: parseRunQuestions(REPORT) });
		await tick();
		button('确认并继续').click();
		expect(onSend).toHaveBeenCalledTimes(1);
		expect(onSend.mock.calls[0][0]).toContain('→ B. 清理\n');
		expect(onSend.mock.calls[0][0]).toContain('→ /srv/new');
	});
});
