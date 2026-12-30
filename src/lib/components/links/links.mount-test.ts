// 链接工具: what 阅后即焚 sends to the server, and a digest from paste to result.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/workspace/links');

vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false, version: 'test' }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast }));
const burn = vi.hoisted(() => ({ createBurnNote: vi.fn(), peekBurnNote: vi.fn(), discardBurnNote: vi.fn() }));
vi.mock('$lib/apis/burn', () => burn);
const links = vi.hoisted(() => ({
	startLinkDigest: vi.fn(), startVideoDigest: vi.fn(), getLinkDigest: vi.fn(), cancelLinkDigest: vi.fn(),
	getLinkDigestMaterial: vi.fn()
}));
vi.mock('$lib/apis/links', () => links);
const files = vi.hoisted(() => ({ uploadFile: vi.fn() }));
vi.mock('$lib/apis/files', () => files);
const goto = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto }));
const notes = vi.hoisted(() => ({ createNewNote: vi.fn() }));
vi.mock('$lib/apis/notes', () => notes);
vi.mock('$lib/components/teams/ReportMarkdown.svelte', async () => ({
	default: (await import('$lib/components/common/Spinner.svelte')).default
}));

import { parseFragment, unseal } from '$lib/utils/burn-crypto';
import { takeHandoff } from '$lib/utils/handoff';

const until = async (check: () => boolean, ms = 8000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out: ' + document.body.innerHTML.slice(0, 800));
		await new Promise((r) => setTimeout(r, 20));
	}
};
const button = (label: string) =>
	Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;
const write = async (value: string) => {
	const area = document.querySelector('textarea')!;
	area.value = value;
	area.dispatchEvent(new Event('input', { bubbles: true }));
};

let BurnComposer: typeof import('./BurnComposer.svelte').default;
let LinkDigest: typeof import('./LinkDigest.svelte').default;
let stores: typeof import('$lib/stores');
let app: { $destroy: () => void } | undefined;
beforeAll(async () => {
	stores = await import('$lib/stores'); // reads `location`: only once the DOM is in
	BurnComposer = (await import('./BurnComposer.svelte')).default;
	LinkDigest = (await import('./LinkDigest.svelte')).default;
}, 60000);
beforeEach(() => {
	sessionStorage.clear(); // the test DOM backs both storages with one map
	localStorage.token = 't';
	[...Object.values(burn), ...Object.values(links), notes.createNewNote, files.uploadFile, goto, toast.error].forEach((f) => f.mockReset());
});
afterEach(() => {
	app?.$destroy();
	document.body.innerHTML = '';
});

const job = {
	id: 'j1', url: 'https://example.com/a', source: 'example.com', status: 'running', step: '正在读取',
	title: '', author: '', note: '', model: '', text: '', error: '', created_at: 1
};

describe('BurnComposer', () => {
	it('sends only ciphertext; the link it shows opens it', async () => {
		burn.createBurnNote.mockResolvedValue({ id: 'n1', expires_at: Date.now() + 600_000 });
		app = new BurnComposer({ target: document.body });
		await write('sk-super-secret');
		await until(() => !button('生成链接').disabled);
		button('生成链接').click();
		await until(() => !!document.querySelector('[data-burn-link="waiting"]'));
		const [, sent] = burn.createBurnNote.mock.calls[0];
		const link = new URL((document.querySelector('input[readonly]') as HTMLInputElement).value);
		const key = parseFragment(link.hash)!;
		expect(link.pathname).toBe('/burn/n1');
		expect(Object.keys(sent).sort()).toEqual(['ciphertext', 'iv']);
		expect(JSON.stringify(sent)).not.toContain(key.secret);
		expect(await unseal(sent, key.secret)).toBe('sk-super-secret');
		// not kept anywhere in the page or the browser
		expect(document.body.innerHTML).not.toContain('sk-super-secret');
		for (let i = 0; i < localStorage.length; i++) {
			expect(localStorage.getItem(localStorage.key(i)!)).not.toContain('sk-super-secret');
		}

		burn.discardBurnNote.mockResolvedValue(true);
		button('立即销毁').click();
		await until(() => !!document.querySelector('[data-burn-link="destroyed"]'));
		expect(burn.discardBurnNote).toHaveBeenCalledWith('t', 'n1');
	});
});

describe('LinkDigest', () => {
	it('follows a digest to its end and saves it as a note with its source', async () => {
		links.startLinkDigest.mockResolvedValue(job);
		links.getLinkDigest.mockResolvedValue({ ...job, status: 'done', title: '番茄钟', text: '**一句话**：专注' });
		notes.createNewNote.mockResolvedValue({ id: 'note 1' });
		app = new LinkDigest({ target: document.body });
		await write('https://example.com/a');
		await until(() => !button('出要点').disabled);
		button('出要点').click();
		await until(() => !!document.querySelector('[data-link-digest-result="done"]'));
		expect(links.startLinkDigest).toHaveBeenCalledWith('t', 'https://example.com/a');
		button('存为笔记').click();
		await until(() => !!document.querySelector('a[href="/workspace/notes?item=note%201"]'));
		expect(notes.createNewNote.mock.calls[0][1]).toEqual({
			title: '番茄钟', content: '**一句话**：专注\n\n来源：https://example.com/a'
		});
	});

	it('comes back to a running digest after a reload, and shows why one failed', async () => {
		sessionStorage.setItem('halo.linkDigest.job', 'j1');
		links.getLinkDigest.mockResolvedValue({ ...job, status: 'error', error: 'B 站不让服务器读取视频' });
		app = new LinkDigest({ target: document.body });
		await until(() => !!document.querySelector('[role="alert"]'));
		expect(document.querySelector('[role="alert"]')?.textContent).toContain('B 站');
	});

	it('says when a restart dropped the digest', async () => {
		links.startLinkDigest.mockResolvedValue(job);
		links.getLinkDigest.mockRejectedValue(Object.assign(new Error('x'), { status: 404 }));
		app = new LinkDigest({ target: document.body });
		await write('https://example.com/a');
		await until(() => !button('出要点').disabled);
		button('出要点').click();
		await until(() => !!document.querySelector('[data-link-digest-result="error"]'));
		expect(document.body.textContent).toContain('重新提交');
		expect(sessionStorage.getItem('halo.linkDigest.job')).toBeFalsy();
	});

	const finished = async (extra: Record<string, unknown>) => {
		sessionStorage.setItem('halo.linkDigest.job', 'j1');
		links.getLinkDigest.mockResolvedValue({ ...job, status: 'done', text: '**一句话**：专注', ...extra });
		stores.user.set({ id: 'u1', role: 'admin' } as never);
		app = new LinkDigest({ target: document.body });
		await until(() => !!document.querySelector('[data-link-digest-result="done"]'));
	};
	const handed = () => takeHandoff(sessionStorage, 'chat', { ownerId: 'u1' });

	it('接着问: the points and the article go to a new chat as one file, unsent', async () => {
		await finished({ title: '番茄钟/入门' });
		expect(button('派 runner 细看')).toBeUndefined();
		links.getLinkDigestMaterial.mockResolvedValue({ text: '全文在这里' });
		files.uploadFile.mockResolvedValue({ id: 'f1' });
		button('接着问').click();
		await until(() => goto.mock.calls.length > 0);
		const [, file, options] = files.uploadFile.mock.calls[0];
		expect(file.name).toBe('番茄钟 入门.md');
		expect(options).toEqual({ processingMode: 'full_context' });
		const text = await file.text();
		for (const part of ['专注', '来源：https://example.com/a', '## 原文\n\n全文在这里']) expect(text).toContain(part);
		expect(handed()).toMatchObject({
			send: false, text: '《番茄钟/入门》的内容在附件里。我想问：', files: [{ id: 'f1', type: 'file' }]
		});
	});

	it('接着问 still works after a restart dropped the article, and stays put when the upload fails', async () => {
		await finished({ title: '番茄钟' });
		links.getLinkDigestMaterial.mockRejectedValue(Object.assign(new Error('x'), { status: 404 }));
		files.uploadFile.mockRejectedValueOnce('磁盘满了').mockResolvedValue({ id: 'f2' });
		button('接着问').click();
		await until(() => toast.error.mock.calls.length > 0);
		expect(goto).not.toHaveBeenCalled();
		button('接着问').click();
		await until(() => goto.mock.calls.length > 0);
		expect(await files.uploadFile.mock.calls[1][1].text()).not.toContain('## 原文');
	});

	it('a repository can be handed to a runner, through the Hermes model', async () => {
		stores.config.set({ hermes_agent_model_ids: ['hermes-agent'] } as never);
		stores.models.set([{ id: 'hermes-agent', name: 'Hermes' }] as never);
		await finished({ title: 'a/b', repo: 'a/b' });
		button('派 runner 细看').click();
		const entry = handed();
		expect(entry?.text).toMatch(/^\/codex https:\/\/github\.com\/a\/b /);
		expect(entry?.models[0]).toContain('hermes-agent');
		expect(entry?.send).toBe(false);
	});
});
