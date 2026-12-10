import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom();
const api = vi.hoisted(() => ({ getFolderDeletePreview: vi.fn(), deleteReviewedFolder: vi.fn() }));
vi.mock('$lib/apis/folders/contents', () => api);
vi.mock('$lib/i18n', () => ({
	translateWithDefault: (_i: unknown, _k: string, en: string, vars: Record<string, string> = {}) =>
		en.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k]))
}));
type DialogClass = typeof import('./FolderDeleteDialog.svelte').default;
let Dialog: DialogClass;
let dialog: InstanceType<DialogClass> | undefined;
const download = vi.fn();
const sample = {
	name: 'My folder', subfolders: 3, chats: 7, nested_chats: 4, visible: 5, hidden: 2,
	archived: 2, pinned: 1, revision: 'a'.repeat(64)
};
const wait = () => new Promise<void>(resolve => setTimeout(resolve, 5));
const button = (label: string) => Array.from(document.querySelectorAll('button')).find(
	(b) => b.textContent?.trim() === label
) as HTMLButtonElement;
const mount = async () => {
	const { writable } = await import('svelte/store');
	localStorage.token = 'fixture';
	const target = document.createElement('div');
	document.body.appendChild(target);
	dialog = new Dialog({ target, props: { folderId: 'f', download }, context: new Map([
		['i18n', writable({ t: (label: string) => label })]
	]) });
	await wait();
};
beforeAll(async () => { Dialog = (await import('./FolderDeleteDialog.svelte')).default; });
afterEach(() => {
	dialog?.$destroy(); dialog = undefined; document.body.innerHTML = ''; vi.resetAllMocks();
});

describe('reviewing a folder deletion', () => {
	it('disables deletion while loading and on failure; retry shows server counts and export does not delete', async () => {
		let reject!: (e: Error) => void;
		api.getFolderDeletePreview.mockImplementationOnce(() => new Promise((_, r) => reject = r));
		await mount();
		expect(button('Delete permanently').disabled).toBe(true);
		reject(new Error('offline'));
		await wait();
		expect(document.querySelector('[role="alert"]')?.textContent).toBe('offline');
		expect(button('Delete permanently').disabled).toBe(true);
		api.getFolderDeletePreview.mockResolvedValueOnce(sample);
		button('Reload preview').click();
		await wait();
		expect(document.body.textContent).toContain('7 chats in total, including 4 in subfolders');
		expect(document.body.textContent).toContain('5 visible in folder lists; 2 hidden');
		button('Export chats first').click();
		await wait();
		expect(download).toHaveBeenCalledWith(sample.revision);
		expect(api.deleteReviewedFolder).not.toHaveBeenCalled();
		expect(document.body.textContent).toContain('Check the backup file first');
	});
	it('re-fetches a changed scope, requiring a separate confirmation with the new revision', async () => {
		const newer = { ...sample, name: 'Renamed', revision: 'b'.repeat(64) };
		api.getFolderDeletePreview.mockResolvedValueOnce(sample).mockResolvedValueOnce(newer);
		api.deleteReviewedFolder.mockRejectedValueOnce({ status: 409 }).mockResolvedValueOnce(undefined);
		await mount();
		const deleted = vi.fn();
		dialog!.$on('deleted', deleted);
		button('Delete permanently').click();
		await wait();
		expect(api.deleteReviewedFolder).toHaveBeenCalledTimes(1);
		expect(deleted).not.toHaveBeenCalled();
		expect(document.body.textContent).toContain('Renamed');
		expect(document.body.textContent).toContain('Review the updated scope');
		button('Delete permanently').click();
		await wait();
		expect(api.deleteReviewedFolder.mock.calls).toEqual([['fixture', 'f', sample.revision], ['fixture', 'f', newer.revision]]);
		expect(deleted).toHaveBeenCalledTimes(1);
	});
	it('will not act on a preview obtained under an old account', async () => {
		api.getFolderDeletePreview.mockResolvedValueOnce(sample);
		await mount();
		localStorage.token = 'new-account';
		button('Delete permanently').click();
		button('Export chats first').click();
		await wait();
		expect(api.deleteReviewedFolder).not.toHaveBeenCalled();
		expect(download).not.toHaveBeenCalled();
	});
});
