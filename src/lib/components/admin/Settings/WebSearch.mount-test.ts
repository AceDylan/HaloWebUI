// Mounts the 联网搜索 settings page. The engine picker lists only the engines in use; an engine
// saved before the others were dropped still shows (so the picker is not blank) and can be left.
// The dropped engines' stored settings go back unchanged with the rest of the config.
import type { Writable } from 'svelte/store';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
import type WebSearchPage from './WebSearch.svelte';

installDominoDom('http://localhost/settings/web-search');

// The tab strip keeps the tab in the address (?tab=): goto moves this page store along.
const nav = vi.hoisted(() => ({ page: null as unknown as Writable<{ url: URL }> }));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	nav.page = writable({ url: new URL('http://localhost/settings/web-search') });
	return { page: nav.page };
});
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (href: string) => nav.page.set({ url: new URL(href, 'http://localhost') }))
}));

const api = vi.hoisted(() => ({
	getRAGConfig: vi.fn(),
	updateRAGConfig: vi.fn(),
	verifyPlaywrightWebConfig: vi.fn(),
	verifyTavilyWebConfig: vi.fn()
}));
vi.mock('$lib/apis/retrieval', () => api);
const tasks = vi.hoisted(() => ({
	getTaskConfig: vi.fn(),
	updateTaskConfig: vi.fn()
}));
vi.mock('$lib/apis', () => tasks);
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }
}));
// bits-ui's Select needs pointer events the test DOM lacks: a native <select> stands in.
vi.mock('$lib/components/common/HaloSelect.svelte', async () => ({
	default: (await import('../../workspace/test-stubs/SelectStub.svelte')).default
}));
vi.mock('./SmartSearchUsage.svelte', async () => ({
	default: (await import('$lib/test-support/PassThrough.svelte')).default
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

// Settings of the engines this page no longer offers, as a save must send them back.
const RETIRED_FIELDS = {
	SEARXNG_QUERY_URL: 'http://searx.local/search?q=<query>',
	GOOGLE_PSE_API_KEY: 'pse-key',
	GOOGLE_PSE_ENGINE_ID: 'pse-id',
	BRAVE_SEARCH_API_KEY: 'brave-key',
	KAGI_SEARCH_API_KEY: 'kagi-key',
	MOJEEK_SEARCH_API_KEY: 'mojeek-key',
	BOCHA_SEARCH_API_KEY: 'bocha-key',
	SERPSTACK_API_KEY: 'serpstack-key',
	SERPSTACK_HTTPS: false,
	SERPER_API_KEY: 'serper-key',
	SERPLY_API_KEY: 'serply-key',
	DDGS_BACKEND: 'html',
	SEARCHAPI_API_KEY: 'searchapi-key',
	SEARCHAPI_ENGINE: 'google',
	SERPAPI_API_KEY: 'serpapi-key',
	SERPAPI_ENGINE: 'bing',
	JINA_API_KEY: 'jina-key',
	JINA_API_BASE_URL: 'https://s.jina.ai/',
	BING_SEARCH_V7_ENDPOINT: 'https://api.bing.microsoft.com/v7.0/search',
	BING_SEARCH_V7_SUBSCRIPTION_KEY: 'bing-key',
	PERPLEXITY_API_KEY: 'pplx-key',
	SOUGOU_API_SID: 'sougou-sid',
	SOUGOU_API_SK: 'sougou-sk'
};
const webConfig = (engine: string) => ({
	ENABLE_WEB_SEARCH: true,
	ENABLE_NATIVE_WEB_SEARCH: false,
	DEFAULT_WEB_SEARCH_MODE: 'off',
	WEB_SEARCH_ENGINE: engine,
	WEB_SEARCH_RESULT_COUNT: 5,
	WEB_SEARCH_CONCURRENT_REQUESTS: 3,
	WEB_SEARCH_DOMAIN_FILTER_LIST: [],
	BYPASS_WEB_SEARCH_EMBEDDING_AND_RETRIEVAL: true,
	WEB_SEARCH_TRUST_ENV: true,
	TAVILY_API_KEY: 'tvly-key',
	TAVILY_SEARCH_API_BASE_URL: 'https://api.tavily.com',
	TAVILY_SEARCH_API_FORCE_MODE: false,
	TAVILY_EXTRACT_API_BASE_URL: 'https://api.tavily.com',
	TAVILY_EXTRACT_API_FORCE_MODE: false,
	TAVILY_EXTRACT_DEPTH: 'basic',
	EXA_API_KEY: 'exa-key',
	GROK_API_KEY: 'grok-key',
	GROK_API_BASE_URL: 'http://grok.local',
	GROK_API_MODEL: 'grok-search',
	GROK_API_MODE: 'chat_completions',
	WEB_LOADER_ENGINE: 'firecrawl',
	ENABLE_WEB_LOADER_SSL_VERIFICATION: false,
	PLAYWRIGHT_WS_URL: '',
	PLAYWRIGHT_TIMEOUT: 10000,
	FIRECRAWL_API_BASE_URL: 'https://api.firecrawl.dev',
	FIRECRAWL_API_KEY: 'fc-key',
	FIRECRAWL_TIMEOUT: 30,
	YOUTUBE_LOADER_LANGUAGE: ['en'],
	YOUTUBE_LOADER_PROXY_URL: '',
	YOUTUBE_LOADER_TRANSLATION: '',
	...RETIRED_FIELDS
});

let app: { $destroy: () => void } | null = null;
let target: HTMLElement;
let WebSearch: typeof WebSearchPage;

beforeAll(async () => {
	WebSearch = (await import('./WebSearch.svelte')).default;
}, 120_000);

beforeEach(() => {
	vi.clearAllMocks();
	tasks.getTaskConfig.mockResolvedValue({
		ENABLE_SEARCH_QUERY_GENERATION: true,
		ENABLE_RETRIEVAL_QUERY_GENERATION: true,
		AUTO_WEB_SEARCH_DECISION_USE_MAIN_MODEL: false
	});
	tasks.updateTaskConfig.mockResolvedValue({});
	api.updateRAGConfig.mockResolvedValue({ status: true });
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
});

const engineSelect = () =>
	Array.from(target.querySelectorAll<HTMLSelectElement>('select')).find((el) =>
		(el.getAttribute('data-select-stub') ?? '').startsWith('smart_search,')
	);
const engineOptions = () =>
	Array.from(engineSelect()?.querySelectorAll('option') ?? []).map((option) => option.value);

const mount = async (engine: string) => {
	api.getRAGConfig.mockResolvedValue({ status: true, web: webConfig(engine) });
	localStorage.token = 'tok';
	const { writable } = await import('svelte/store');
	const i18n = writable({ language: 'zh-CN', t: (key: string) => key });
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new WebSearch({
		target,
		props: { saveHandler: vi.fn() },
		context: new Map<string, unknown>([['i18n', i18n]])
	});
	await waitFor(engineSelect, 'the engine select');
};

const chooseEngine = (engine: string) => {
	const select = engineSelect();
	if (!select) throw new Error('no engine select');
	for (const option of Array.from(select.querySelectorAll('option'))) {
		option.selected = option.value === engine;
	}
	select.dispatchEvent(new Event('change'));
};

describe('Web search settings', () => {
	it('lists only the engines in use', async () => {
		await mount('smart_search');
		expect(engineOptions()).toEqual(['smart_search', 'tavily', 'exa', 'grok']);
		expect(target.querySelector('[data-retired-engine]')).toBeFalsy();

		chooseEngine('grok');
		await waitFor(() => (target.textContent ?? '').includes('Grok API Base URL'), 'the Grok settings');
	});

	it('keeps a saved dropped engine selectable, moves off it, and sends its settings back unchanged', async () => {
		await mount('searxng');
		expect(engineOptions()).toEqual(['smart_search', 'tavily', 'exa', 'grok', 'searxng']);
		expect(target.querySelector('[data-retired-engine]')).toBeTruthy();

		chooseEngine('tavily');
		await waitFor(() => (target.textContent ?? '').includes('Tavily Search Base URL'), 'the Tavily settings');
		expect(target.querySelector('[data-retired-engine]')).toBeFalsy();
		// Still offered until saved, so the change can be undone from the picker.
		expect(engineOptions()).toContain('searxng');

		target.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
		await waitFor(() => api.updateRAGConfig.mock.calls.length > 0, 'the save call');

		const { web } = api.updateRAGConfig.mock.calls[0][1];
		expect(web).toMatchObject({ ...RETIRED_FIELDS, WEB_SEARCH_ENGINE: 'tavily', WEB_LOADER_ENGINE: 'firecrawl' });
		await waitFor(() => !engineOptions().includes('searxng'), 'the saved engine list');
	});
});
