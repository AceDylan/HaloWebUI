// Mounts the 文档 settings page. 嵌入模型 and 检索设置 only show in retrieval mode (the mode picked
// on the page, saved or not); the RAG prompt, which every mode uses, lives under 文档处理. Saving
// outside retrieval mode sends the hidden fields back as they were and leaves the embedding and
// reranking settings alone.
import type { Writable } from 'svelte/store';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
import type DocumentsPage from './Documents.svelte';

installDominoDom('http://localhost/settings/documents');

// The tab strip keeps the tab in the address (?tab=): goto moves this page store along.
const nav = vi.hoisted(() => ({ page: null as unknown as Writable<{ url: URL }> }));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	nav.page = writable({ url: new URL('http://localhost/settings/documents') });
	return { page: nav.page };
});
const goto = vi.hoisted(() =>
	vi.fn(async (href: string) => nav.page.set({ url: new URL(href, 'http://localhost') }))
);
vi.mock('$app/navigation', () => ({ goto }));

const api = vi.hoisted(() => ({
	resetVectorDB: vi.fn(),
	getEmbeddingConfig: vi.fn(),
	updateEmbeddingConfig: vi.fn(),
	getRerankingConfig: vi.fn(),
	updateRerankingConfig: vi.fn(),
	getRAGConfig: vi.fn(),
	updateRAGConfig: vi.fn()
}));
vi.mock('$lib/apis/retrieval', () => api);
vi.mock('$lib/apis/knowledge', () => ({ reindexKnowledgeFiles: vi.fn() }));
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }
}));
// bits-ui's Select needs pointer events the test DOM lacks: a native <select> stands in.
vi.mock('$lib/components/common/HaloSelect.svelte', async () => ({
	default: (await import('../../workspace/test-stubs/SelectStub.svelte')).default
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async <T>(probe: () => T | null | undefined | false, what: string): Promise<T> => {
	const started = Date.now();
	for (;;) {
		const value = probe();
		if (value) return value;
		if (Date.now() - started > 8000) throw new Error(`timed out waiting for ${what}`);
		await sleep(15);
	}
};

// Retrieval fields set to non-defaults, so a save that rebuilt them would show.
const RETRIEVAL_FIELDS = {
	TOP_K: 7,
	TOP_K_RERANKER: 5,
	RELEVANCE_THRESHOLD: 0.25,
	ENABLE_RAG_HYBRID_SEARCH: true,
	ENABLE_RAG_HYBRID_SEARCH_ENRICHED_TEXTS: true,
	RAG_HYBRID_SEARCH_BM25_WEIGHT: 0.3,
	RAG_FULL_CONTEXT: true
};
const ragConfig = (mode: string) => ({
	status: true,
	FILE_PROCESSING_DEFAULT_MODE: mode,
	BYPASS_EMBEDDING_AND_RETRIEVAL: mode !== 'retrieval',
	RAG_TEMPLATE: 'Answer from {{CONTEXT}}',
	RAG_SYSTEM_CONTEXT: 'Stay on topic.',
	...RETRIEVAL_FIELDS,
	DOCUMENT_PROVIDER: 'local_default',
	CONTENT_EXTRACTION_ENGINE: '',
	CHUNK_SIZE: 1000,
	CHUNK_OVERLAP: 100,
	FILE_MAX_SIZE: null,
	FILE_MAX_COUNT: null,
	ALLOWED_FILE_EXTENSIONS: []
});

let app: { $destroy: () => void } | null = null;
let target: HTMLElement;
let Documents: typeof DocumentsPage;

beforeAll(async () => {
	Documents = (await import('./Documents.svelte')).default;
}, 120_000);

beforeEach(() => {
	vi.clearAllMocks();
	api.getEmbeddingConfig.mockResolvedValue({
		embedding_engine: 'openai',
		embedding_model: 'text-embedding-3-small',
		embedding_batch_size: 16,
		openai_config: { url: 'https://api.example.com/v1', key: 'sk-embed' }
	});
	api.getRerankingConfig.mockResolvedValue({
		reranking_engine: 'jina',
		reranking_model: 'jina-reranker-m0',
		api_config: { url: 'https://api.jina.ai/v1', key: 'jina-key' }
	});
	api.updateRAGConfig.mockResolvedValue({ status: true });
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
});

const tabs = () =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('[role="tab"]')).map((el) =>
		(el.textContent ?? '').trim()
	);

const mount = async (mode: string, href: string) => {
	nav.page.set({ url: new URL(href) });
	api.getRAGConfig.mockResolvedValue(ragConfig(mode));
	localStorage.token = 'tok';
	const { writable } = await import('svelte/store');
	const i18n = writable({ language: 'zh-CN', t: (key: string) => key });
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Documents({ target, context: new Map<string, unknown>([['i18n', i18n]]) });
	// The page renders before the settings arrive (as retrieval mode, with two tabs until then).
	await waitFor(
		() =>
			mode === 'retrieval'
				? tabs().length === 4
				: target.querySelector('[data-retrieval-tabs-hint]'),
		'the saved settings'
	);
	// For 400 ms after loading, the page takes any change as the saved state (BASELINE_SYNC_WINDOW_MS).
	await sleep(450);
};

const currentUrl = () => {
	let url!: URL;
	nav.page.subscribe((value) => (url = value.url))();
	return url;
};

const clickTab = (label: string) => {
	const tab = Array.from(target.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
		(el) => (el.textContent ?? '').trim() === label
	);
	if (!tab) throw new Error(`no ${label} tab`);
	tab.click();
};

const chooseMode = (mode: string) => {
	// Domino's selector engine splits on the commas inside an attribute value; match in JS.
	const select = Array.from(target.querySelectorAll<HTMLSelectElement>('select')).find(
		(el) => el.getAttribute('data-select-stub') === 'retrieval,full_context,native_file'
	);
	if (!select) throw new Error('no mode select');
	for (const option of Array.from(select.querySelectorAll('option'))) {
		option.selected = option.value === mode;
	}
	select.dispatchEvent(new Event('change'));
};

describe('Documents settings', () => {
	it('outside retrieval mode shows only 文档处理 and 危险区域, and a stale ?tab= lands on 文档处理', async () => {
		await mount('full_context', 'http://localhost/settings/documents?tab=embedding');

		expect(tabs()).toEqual(['文档处理', '危险区域']);
		expect(target.querySelector('[data-retrieval-tabs-hint]')).toBeTruthy();
		// The RAG prompt is used in every mode, so it stays on the first tab.
		expect(target.querySelector('[data-rag-prompt]')).toBeTruthy();
		expect(target.textContent).not.toContain('嵌入引擎');
		await waitFor(() => !currentUrl().searchParams.has('tab'), 'the address to drop ?tab=');
		expect(goto).toHaveBeenCalledWith(
			'/settings/documents',
			expect.objectContaining({ replaceState: true })
		);

		chooseMode('retrieval');
		await waitFor(() => tabs().length === 4, 'the retrieval tabs');
		expect(tabs()).toEqual(['文档处理', '嵌入模型', '检索设置', '危险区域']);
		expect(target.querySelector('[data-retrieval-tabs-hint]')).toBeFalsy();

		clickTab('检索设置');
		await waitFor(() => (target.textContent ?? '').includes('全文模式'), 'the retrieval tab');
		expect(target.textContent).not.toContain('RAG 提示模板');

		// The mode is picked on 文档处理; leaving retrieval mode hides the two tabs again.
		clickTab('文档处理');
		await waitFor(() => target.querySelector('[data-rag-prompt]'), 'the first tab');
		chooseMode('full_context');
		await waitFor(() => tabs().length === 2, 'the tabs to hide again');
	});

	it('in retrieval mode keeps ?tab=retrieval', async () => {
		await mount('retrieval', 'http://localhost/settings/documents?tab=retrieval');
		await waitFor(() => (target.textContent ?? '').includes('全文模式'), 'the retrieval tab');
		expect(target.querySelector('[data-rag-prompt]')).toBeFalsy();
		expect(currentUrl().searchParams.get('tab')).toBe('retrieval');
		expect(goto).not.toHaveBeenCalled();
	});

	it('saves outside retrieval mode with the hidden fields as they were', async () => {
		await mount('full_context', 'http://localhost/settings/documents');

		const template = await waitFor(
			() =>
				Array.from(target.querySelectorAll('textarea')).find(
					(el) => el.value === 'Answer from {{CONTEXT}}'
				),
			'the RAG template field'
		);
		template.value = 'Use only {{CONTEXT}}';
		template.dispatchEvent(new Event('input'));
		// The RAG prompt counts toward 文档处理's unsaved state now.
		await waitFor(() => (target.textContent ?? '').includes('Unsaved'), 'the unsaved mark');

		const form = target.querySelector('form');
		form?.dispatchEvent(new Event('submit', { cancelable: true }));
		await waitFor(() => api.updateRAGConfig.mock.calls.length > 0, 'the save call');

		const body = api.updateRAGConfig.mock.calls[0][1];
		expect(body).toMatchObject({
			...RETRIEVAL_FIELDS,
			FILE_PROCESSING_DEFAULT_MODE: 'full_context',
			RAG_SYSTEM_CONTEXT: 'Stay on topic.',
			RAG_TEMPLATE: 'Use only {{CONTEXT}}'
		});
		expect(api.updateEmbeddingConfig).not.toHaveBeenCalled();
		expect(api.updateRerankingConfig).not.toHaveBeenCalled();
	});
});
