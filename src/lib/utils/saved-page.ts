/**
 * A page from 小网页收藏夹, ready for the preview frame. The frame's sandbox gives a page no storage
 * (localStorage throws there), so a kept checklist would forget every tick: a stand-in is put in
 * front of the page's own scripts, filled with what it stored last time, and tells the host what
 * changes. A page that stores nothing itself gets its form fields (ticks, inputs) put back.
 */
import {
	buildHtmlArtifactPreview,
	hardenHtmlPreviewDocument,
	type HtmlPreviewColorScheme
} from './html-preview';

export type PageState = Record<string, string>;

export const PAGE_STATE_MESSAGE_TYPE = 'halo-saved-page-state';
/** The server's limit is 100 KB of UTF-8 (routers/pages.py). */
const PAGE_STATE_MAX_BYTES = 95_000;
const FIELDS_KEY = '__halo_fields__';

export const readPageState = (data: unknown): PageState | null => {
	const message = data as { type?: unknown; state?: unknown } | null;
	if (typeof message !== 'object' || message?.type !== PAGE_STATE_MESSAGE_TYPE) return null;
	const state = message.state;
	if (typeof state !== 'object' || state === null || Array.isArray(state)) return null;
	if (!Object.values(state).every((value) => typeof value === 'string')) return null;
	return new TextEncoder().encode(JSON.stringify(state)).length <= PAGE_STATE_MAX_BYTES
		? (state as PageState)
		: null;
};

const inScript = (value: unknown) =>
	JSON.stringify(value).replace(
		/[<\u2028\u2029]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
	);

const storageStandIn = (state: PageState) => `<script data-halo-saved-page="true">(() => {
	const FIELDS = ${inScript(FIELDS_KEY)};
	let timer = 0;
	let ownStorage = false;
	const make = (data, changed) => {
		const api = {
			getItem: (key) => { ownStorage = true; return data.has(String(key)) ? data.get(String(key)) : null; },
			setItem: (key, value) => { ownStorage = true; data.set(String(key), String(value)); changed(); },
			removeItem: (key) => { data.delete(String(key)); changed(); },
			clear: () => { data.clear(); changed(); },
			key: (index) => [...data.keys()][index] ?? null
		};
		return new Proxy(api, {
			get: (_, key) => key === 'length' ? data.size : key in api ? api[key] : data.has(key) ? data.get(key) : undefined,
			set: (_, key, value) => { api.setItem(key, value); return true; },
			deleteProperty: (_, key) => { api.removeItem(key); return true; },
			has: (_, key) => key in api || data.has(key),
			ownKeys: () => [...data.keys()],
			getOwnPropertyDescriptor: (_, key) => data.has(key)
				? { value: data.get(key), writable: true, enumerable: true, configurable: true } : undefined
		});
	};
	const kept = new Map(Object.entries(${inScript(state)}));
	let fields = {};
	try { fields = JSON.parse(kept.get(FIELDS) || '{}') || {}; } catch {}
	kept.delete(FIELDS);
	const send = () => {
		clearTimeout(timer);
		timer = setTimeout(() => {
			const state = Object.fromEntries(kept);
			if (!ownStorage && Object.keys(fields).length) state[FIELDS] = JSON.stringify(fields);
			parent.postMessage({ type: ${inScript(PAGE_STATE_MESSAGE_TYPE)}, state }, '*');
		}, 150);
	};
	for (const [name, storage] of [['localStorage', make(kept, send)], ['sessionStorage', make(new Map(), () => {})]]) {
		try { Object.defineProperty(window, name, { configurable: true, value: storage }); } catch {}
	}
	const all = () => [...document.querySelectorAll('input, select, textarea')]
		.filter((el) => !['password', 'file', 'button', 'submit', 'reset', 'image', 'hidden'].includes(el.type));
	const nameOf = (el, index) => el.id ? '#' + el.id : index + ':' + el.type + ':' + (el.name || '');
	const tick = (el) => el.type === 'checkbox' || el.type === 'radio';
	const note = (event) => {
		if (!event.isTrusted || ownStorage) return;
		const list = all();
		if (!list.includes(event.target)) return;
		fields = {};
		list.forEach((el, index) => { fields[nameOf(el, index)] = tick(el) ? el.checked : el.value; });
		send();
	};
	document.addEventListener('input', note, true);
	document.addEventListener('change', note, true);
	window.addEventListener('load', () => setTimeout(() => {
		if (ownStorage) return;
		all().forEach((el, index) => {
			const value = fields[nameOf(el, index)];
			if (value === undefined) return;
			if (tick(el) ? el.checked === value : el.value === value) return;
			if (tick(el)) el.checked = value === true; else el.value = String(value);
			for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }));
		});
	}, 0));
})();</script>`;

/** The HTML source as the only code block of an answer, which is what the preview is built from. */
const fenced = (html: string) => {
	const longest = Math.max(2, ...[...html.matchAll(/`+/g)].map((run) => run[0].length));
	const fence = '`'.repeat(longest + 1);
	return `${fence}html\n${html}\n${fence}`;
};

export const buildSavedPage = (
	html: string,
	state: PageState,
	colorScheme: HtmlPreviewColorScheme
): string => {
	const page =
		buildHtmlArtifactPreview(fenced(html), { colorScheme }) ??
		hardenHtmlPreviewDocument(html, undefined, colorScheme);
	const standIn = storageStandIn(state);
	return page.replace(/<head\b[^>]*>/i, (head) => head + standIn);
};

/** What to call it: the page's own title, else its first heading, else the chat's. */
export const savedPageTitle = (html: string, fallback = ''): string => {
	let title = '';
	try {
		const page = new DOMParser().parseFromString(html, 'text/html');
		title = page.title || page.querySelector('h1, h2')?.textContent || '';
	} catch {
		// no name of its own
	}
	const clean = (text: string) => text.replace(/\s+/g, ' ').trim();
	return [...(clean(title) || clean(fallback) || '小网页')].slice(0, 60).join('');
};

export const savedPageHref = (id: string) =>
	`/workspace/files?tab=pages&page=${encodeURIComponent(id)}`;
