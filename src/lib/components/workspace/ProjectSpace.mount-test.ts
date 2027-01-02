// 项目空间: 「出发前还缺什么」 says what a task of this project would have to guess, and follows what is typed.
import { afterEach, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/workspace/files?tab=projects');

vi.mock('$app/navigation', () => ({ goto: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('$app/stores', async () => {
	const { readable } = await import('svelte/store');
	return { page: readable({ url: new URL('http://localhost/workspace/files?tab=projects') }) };
});
vi.mock('$lib/apis/folders', () => ({
	getFolders: vi.fn(async () => [{ id: 'f1', name: 'halowebui', system_prompt: '用中文写' }]),
	createNewFolder: vi.fn()
}));
vi.mock('$lib/apis/teams', () => ({ listTeamSchedules: vi.fn(async () => ({ schedules: [] })) }));
vi.mock('$lib/apis/personal', () => ({
	personal: vi.fn(async () => ({ chats: [], teams: [], files: [], notes: [] })),
	saved: vi.fn(async () => [{ id: 'f1', revision: 'r1', directory: '/opt/halowebui', text: '', delivery: '', dispatch: '' }]),
	saveWork: vi.fn()
}));
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

let app: { $destroy: () => void } | null = null;
afterEach(() => {
	app?.$destroy();
	document.body.innerHTML = '';
});

it('lists what is still missing before a task sets out', async () => {
	const { default: ProjectSpace } = await import('./ProjectSpace.svelte');
	app = new ProjectSpace({ target: document.body });
	const card = () => document.querySelector('[data-halo-project-ready]');
	await vi.waitFor(() => expect(card()).toBeTruthy(), 10_000);
	expect(card()?.textContent).toContain('出发前还缺 1 样');
	expect(card()?.querySelectorAll('.is-ok').length).toBe(2);
	const field = document.getElementById('project-delivery') as HTMLInputElement;
	field.value = '推到开发分支就停';
	field.dispatchEvent(new Event('input'));
	await vi.waitFor(() => expect(card()?.textContent).toContain('都齐了'));
}, 60_000);
