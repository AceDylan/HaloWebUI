// KaTeX loads with the first formula on the page, not with the chat. Before it arrives a formula
// shows its TeX (KatexRenderer) or the HTML keeps its delimiters (KatexHtml); then both render
// exactly what they render once it is loaded (the other KaTeX tests check that output).
import { afterEach, describe, expect, it } from 'vitest';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const { tick } = await import('svelte');
const loader = await import('./katex-loader');
const { default: KatexHtml } = await import('$lib/components/chat/Messages/Markdown/KatexHtml.svelte');
const { default: KatexRenderer } = await import(
	'$lib/components/chat/Messages/Markdown/KatexRenderer.svelte'
);

const apps: any[] = [];
const mount = (Component: any, props: Record<string, unknown>) => {
	const target = document.createElement('div');
	document.body.appendChild(target);
	apps.push(
		new Component({
			target,
			props,
			context: new Map([['i18n', writable({ t: (key: string) => key })]])
		})
	);
	return target;
};

afterEach(() => {
	apps.splice(0).forEach((app) => app.$destroy());
	document.body.innerHTML = '';
});

describe('KaTeX on demand', () => {
	it('waits for KaTeX, then renders the formulas already on the page', async () => {
		expect(loader.katexNow()).toBeNull();
		const html = mount(KatexHtml, { html: '能量 $E = mc^2$ 守恒' });
		const inline = mount(KatexRenderer, { content: 'a^2+b^2', source: '$a^2+b^2$' });
		await tick();
		expect(html.querySelectorAll('.katex')).toHaveLength(0);
		expect(html.textContent).toBe('能量 $E = mc^2$ 守恒');
		expect(inline.querySelector('.katex')).toBeFalsy();
		expect(inline.querySelector('.katex-pending')?.textContent).toBe('$a^2+b^2$');

		await loader.loadKatex();
		await tick();
		await tick();
		expect(html.querySelectorAll('.katex')).toHaveLength(1);
		expect(html.textContent).toContain('守恒');
		expect(inline.querySelector('.katex-pending')).toBeFalsy();
		expect(inline.querySelectorAll('.katex')).toHaveLength(1);

		// from now on a formula renders at once
		const later = mount(KatexRenderer, { content: 'x', displayMode: true });
		expect(later.querySelectorAll('.katex-display')).toHaveLength(1);
	});
});
