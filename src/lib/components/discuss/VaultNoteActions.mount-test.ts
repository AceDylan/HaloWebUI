// A user's actual source / archive path, never a search for a possibly duplicated title.
import { afterEach, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const path = '资料/同名 路径 #2.md';
let app: { $destroy: () => void } | undefined;

afterEach(() => {
	app?.$destroy();
	app = undefined;
	document.body.innerHTML = '';
	vi.restoreAllMocks();
});

it('opens the precise source note from the expanded excerpt', async () => {
	const { config } = await import('$lib/stores');
	config.set({ hub_origin: 'https://hub.example' } as Parameters<typeof config.set>[0]);
	const Panel = (await import('./VaultNotesPanel.svelte')).default;
	app = new Panel({ target: document.body, props: { notes: [
		{ n: 1, path, title: '同名', excerpt: 'example' }, {n: 2, path: '日记/同名.md', title: '同名', excerpt: 'another'}
	] } });
	document.body.querySelector<HTMLButtonElement>('[data-vault-notes-toggle]')!.click();
	await tick();
	const hrefs = Array.from(document.body.querySelectorAll('[data-open-vault-path]'), a => a.getAttribute('href'));
	expect(hrefs).toEqual([path, '日记/同名.md'].map(p => 'https://hub.example/?note=' + encodeURIComponent(p) + '#vault'));
});

it('offers the saved path without a Hub and preserves a manual copy fallback', async () => {
	const { config } = await import('$lib/stores');
	config.set(undefined);
	const Chips = (await import('./FinishChips.svelte')).default;
	const save = vi.fn(async () => ({ action: 'deduped', path }));
	app = new Chips({ target: document.body, props: { pictureAllowed: false, vaultAllowed: true,
		onSaveVault: save, onPicture: vi.fn(), onCard: vi.fn() } });
	document.body.querySelector<HTMLButtonElement>('[data-save-vault]')!.click();
	await tick();
	document.body.querySelector<HTMLButtonElement>('[data-save-vault-cat="inbox"]')!.click();
	await new Promise(r => setTimeout(r, 0));
	expect(document.body.querySelector('[data-open-vault-path]')).toBeFalsy();
	const copy = document.body.querySelector<HTMLButtonElement>('[data-copy-vault-path]')!;
	const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
	const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined);
	Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
	try {
		copy.click(); await new Promise(r => setTimeout(r, 0));
		expect(document.body.querySelector<HTMLInputElement>('input[readonly]')?.value).toBe(path);
		expect(copy.textContent).not.toContain('已复制');
		copy.click(); await new Promise(r => setTimeout(r, 0));
		expect(writeText).toHaveBeenCalledWith(path);
		expect(copy.textContent).toContain('已复制路径');
		expect(save).toHaveBeenCalledTimes(1);
	} finally {
		if (previous) Object.defineProperty(navigator, 'clipboard', previous);
		else Reflect.deleteProperty(navigator, 'clipboard');
	}
});
