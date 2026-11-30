// An image reply in a chat: its pictures in the image studio's render slots; with the task's own
// statuses it is the image's console (提交 → 渲染 with the real count, the wait), without them only
// the slots.
import { afterEach, describe, expect, it } from 'vitest';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

let app: any;
let target: any;
const tick = () => new Promise((r) => setTimeout(r, 0));

const mount = async (props: Record<string, unknown>) => {
	const { default: ImageGenerationRun } = await import('./ImageGenerationRun.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new ImageGenerationRun({
		target,
		props,
		context: new Map<string, any>([['i18n', writable({ t: (key: string) => key, language: 'zh-CN' })]])
	});
};
const text = (sel: string) => (target.querySelector(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim();
const steps = () =>
	[...target.querySelectorAll('[data-step]')].map((li: any) => `${li.getAttribute('data-step')}:${li.getAttribute('data-state')}`);
const slots = () => [...target.querySelectorAll('[data-render-slot]')].map((el: any) => el.getAttribute('data-state'));

afterEach(() => {
	app?.$destroy();
	app = null;
	target?.remove();
});

const created = { action: 'image_generation', description: 'Image request created', total: 2, done: true };
const waiting = { action: 'image_generation', description: 'Waiting for upstream image service', total: 2, done: false };

describe('ImageGenerationRun', () => {
	it('while it draws: the console with the real count and the wait, a slot per picture', async () => {
		await mount({
			items: [{ state: 'ready', file: { url: '/api/v1/files/a/content' } }, { state: 'rendering' }],
			statuses: [created, waiting, { action: 'image_generation', description: 'Generated {{count}} of {{total}} images', count: 1, total: 2, done: false }],
			live: true,
			messageId: 'msg-123456',
			prompt: '一只橘猫',
			startedAt: Math.floor(Date.now() / 1000) - 12
		});
		expect(target.querySelector('[data-image-run]').getAttribute('data-image-run')).toBe('moving');
		expect(text('[data-sc-eyebrow]')).toBe('IMAGE · #msg123 · 2 张');
		expect(text('.sc-title')).toBe('一只橘猫');
		expect(steps()).toEqual(['submit:done', 'render:active']);
		expect(target.querySelector('[data-step="render"] [data-step-meter]').getAttribute('data-step-meter')).toBe('1/2');
		expect(slots()).toEqual(['ready', 'rendering']);
		expect(text('[data-image-run-clock]')).toMatch(/^已等 1\ds$/);
		expect(text('[data-render-slot="2"]')).toContain('已等');
	});

	it('done: the rail as one line, a failed picture said in its slot', async () => {
		await mount({
			items: [{ state: 'ready', file: { url: '/a' } }, { state: 'failed', error: '上游没有返回这张图片。' }],
			statuses: [created, waiting, { action: 'image_generation', description: 'Generated {{count}} of {{total}} images', count: 1, total: 2, failed: 1, done: true }],
			live: false,
			messageId: 'm2',
			prompt: '一只橘猫'
		});
		expect(target.querySelector('[data-image-run]').getAttribute('data-image-run')).toBe('partial');
		expect(steps()).toEqual(['submit:done', 'render:done']);
		expect(target.querySelector('.sc-rail').getAttribute('data-dense')).toBe('true');
		expect(target.querySelector('[data-cell]')).toBeFalsy();
		expect(text('[data-render-slot="2"] [data-render-slot-error]')).toBe('上游没有返回这张图片。');
		expect(text('[data-status]')).toBe('1/2 张完成');
	});

	it('a finished reply with a place still empty: that picture never came, not "still drawing"', async () => {
		await mount({
			items: [{ state: 'ready', file: { url: '/a' } }, { state: 'rendering' }],
			statuses: [created, waiting],
			live: false,
			messageId: 'm4'
		});
		expect(slots()).toEqual(['ready', 'failed']);
		expect(text('[data-render-slot="2"] [data-render-slot-error]')).toBe('这张图片没有返回。');
		expect(target.querySelector('[data-image-run]').getAttribute('data-image-run')).toBe('partial');
	});

	it('an older reply without the task’s statuses: only the slots, nothing made up', async () => {
		await mount({ items: [{ state: 'ready', file: { url: '/a' } }], statuses: [], live: false, messageId: 'm3' });
		expect(target.querySelector('[data-image-run]').getAttribute('data-image-run')).toBe('plain');
		expect(target.querySelector('.sc-console')).toBeFalsy();
		expect(slots()).toEqual(['ready']);
		await tick();
	});
});
