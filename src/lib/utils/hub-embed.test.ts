import { describe, expect, it, vi } from 'vitest';

import { readFileSync } from 'node:fs';

import {
	HUB_REAUTH_GUARD_MS,
	acceptHubBeacon,
	acceptHubOpen,
	acceptHubPortLeave,
	acceptHubTaskWindow,
	acceptHubTheme,
	answerHubBeacon,
	answerHubDesign,
	answerHubReload,
	askHubOpen,
	postPortToHub,
	wantsHubWindow,
	askHubTaskWindow,
	findHubBeacon,
	followHubTheme,
	hubTheme,
	hubNoteUrl,
	hubPlacePath,
	hubReturnPath,
	isFramed,
	keepHistoryWithHub,
	openNoteInHub,
	parseHubTicket,
	postActivityToHub,
	postAuthStateToHub,
	postPlaceToHub,
	postReadyToHub,
	rememberHubOrigin,
	requestHubReauth,
	splitVaultNotePaths,
	stripHubTicket,
	takeHubTicket,
	vaultNotePath
} from './hub-embed';

const TICKET = [
	'v2',
	'chat',
	'1790000000',
	'Zm9vYmFyYmF6cXV4MTIzNDU2',
	'aHR0cHM6Ly9iZXN0LmFjZWR5bGFuLnVzOjU1MjY',
	'aHR0cHM6Ly9ob3N0LmFjZWR5bGFuLnVzOjMwMDE',
	'a'.repeat(64)
].join('.');

describe('parseHubTicket', () => {
	it('reads the ticket from the fragment, with or without the leading #', () => {
		expect(parseHubTicket(`#hub_ticket=${TICKET}`)).toBe(TICKET);
		expect(parseHubTicket(`hub_ticket=${TICKET}&other=1`)).toBe(TICKET);
	});

	it('ignores fragments that carry no ticket', () => {
		expect(parseHubTicket('')).toBeNull();
		expect(parseHubTicket('#token=abc')).toBeNull();
	});

	it('refuses anything that is not shaped like a v2 ticket', () => {
		for (const bad of [
			'v1.enter.1790000000.nonce.sig',
			TICKET.replace('v2.', 'v3.'),
			`${TICKET}.extra`,
			TICKET.split('.').slice(0, 6).join('.'),
			`${TICKET}<script>`,
			`v2.${'a'.repeat(2000)}.b.c.d.e.f`
		]) {
			expect(parseHubTicket(`#hub_ticket=${encodeURIComponent(bad)}`)).toBeNull();
		}
	});
});

describe('stripHubTicket', () => {
	it('drops only the ticket and keeps path, query and other fragment parameters', () => {
		const url = new URL(`https://host.example:3001/auth?redirect=%2Fc%2F1#hub_ticket=${TICKET}`);
		expect(stripHubTicket(url)).toBe('/auth?redirect=%2Fc%2F1');

		const mixed = new URL(`https://host.example:3001/auth#a=1&hub_ticket=${TICKET}&b=2`);
		expect(stripHubTicket(mixed)).toBe('/auth#a=1&b=2');
	});
});

describe('takeHubTicket', () => {
	const history = () => ({ state: { 'sveltekit:history': 3 }, replaceState: vi.fn() });

	it('returns the ticket and scrubs it from the address, keeping the history state', () => {
		const h = history();
		const ticket = takeHubTicket({ href: `https://host.example:3001/auth#hub_ticket=${TICKET}` }, h);
		expect(ticket).toBe(TICKET);
		expect(h.replaceState).toHaveBeenCalledTimes(1);
		expect(h.replaceState).toHaveBeenCalledWith(h.state, '', '/auth');
	});

	it('scrubs a malformed ticket too, but does not hand it on', () => {
		const h = history();
		expect(takeHubTicket({ href: 'https://host.example:3001/auth#hub_ticket=garbage' }, h)).toBeNull();
		expect(h.replaceState).toHaveBeenCalledTimes(1);
		expect(h.replaceState).toHaveBeenCalledWith(h.state, '', '/auth');
	});

	it('leaves an ordinary address alone (OAuth puts #token= here)', () => {
		const h = history();
		expect(takeHubTicket({ href: 'https://host.example:3001/auth#token=abc' }, h)).toBeNull();
		expect(h.replaceState).not.toHaveBeenCalled();
	});
});

describe('keepHistoryWithHub', () => {
	const fakeHistory = () => {
		const calls: string[] = [];
		const history = {
			state: null as unknown,
			pushState(data: unknown, _unused: string, url?: string | URL | null) {
				calls.push(`push ${url}`);
				this.state = data;
			},
			replaceState(data: unknown, _unused: string, url?: string | URL | null) {
				calls.push(`replace ${url}`);
				this.state = data;
			}
		};
		return { calls, history };
	};

	it('framed by the Hub, a navigation replaces the entry and keeps its state', () => {
		const { calls, history } = fakeHistory();
		const win = { parent: {}, history };
		expect(keepHistoryWithHub(win)).toBe(true);
		const state = { 'sveltekit:history': 3 };
		win.history.pushState(state, '', '/c/abc');
		win.history.replaceState(null, '', '/');
		expect(calls).toEqual(['replace /c/abc', 'replace /']);
		expect(history.state).toBe(null);
		win.history.pushState(state, '', '/c/def');
		expect(history.state).toBe(state);
	});

	it('on its own, history is left alone', () => {
		const { calls, history } = fakeHistory();
		const win: { parent: unknown; history: typeof history } = { parent: null, history };
		win.parent = win;
		expect(keepHistoryWithHub(win)).toBe(false);
		win.history.pushState(null, '', '/c/abc');
		expect(calls).toEqual(['push /c/abc']);
		expect(isFramed(win)).toBe(false);
		expect(isFramed({ parent: {} })).toBe(true);
	});
});

describe('postActivityToHub', () => {
	const framed = () => {
		const parent = { postMessage: vi.fn() };
		return { win: { parent }, parent };
	};

	it('posts the state to the configured Hub origin when framed', () => {
		const { win, parent } = framed();
		expect(postActivityToHub('done', 'https://best.acedylan.us:5526', win)).toBe(true);
		expect(parent.postMessage).toHaveBeenCalledWith(
			{ source: 'halowebui', type: 'activity', state: 'done' },
			'https://best.acedylan.us:5526'
		);
	});

	it('stays quiet when not framed or no Hub is configured', () => {
		const top: any = { postMessage: vi.fn() };
		top.parent = top;
		expect(postActivityToHub('done', 'https://best.acedylan.us:5526', top)).toBe(false);
		expect(top.postMessage).not.toHaveBeenCalled();

		const { win, parent } = framed();
		expect(postActivityToHub('running', undefined, win)).toBe(false);
		expect(postActivityToHub('running', '', win)).toBe(false);
		expect(postActivityToHub('running', '*', win)).toBe(false);
		expect(postActivityToHub('running', 'https://hub.example/path', win)).toBe(false);
		expect(parent.postMessage).not.toHaveBeenCalled();
	});
});

const ROOT = '/root/Documents/Obsidian Vault';
const HUB = 'https://best.acedylan.us:5526';

describe('vaultNotePath', () => {
	it('gives the vault-relative path of a note under the root', () => {
		expect(vaultNotePath(`${ROOT}/项目/HaloWebUI.md`, ROOT)).toBe('项目/HaloWebUI.md');
		expect(vaultNotePath(` ${ROOT}/a b（2026-09-27）.md `, `${ROOT}/`)).toBe(
			'a b（2026-09-27）.md'
		);
		expect(vaultNotePath(`file://${ROOT}/x.md`, ROOT)).toBe('x.md');
	});

	it('reads a percent-encoded link target', () => {
		expect(vaultNotePath(encodeURI(`${ROOT}/项目/HaloWebUI.md`), ROOT)).toBe('项目/HaloWebUI.md');
		expect(vaultNotePath('/root/Documents/Obsidian%20Vault/%E9%A1%B9.md', ROOT)).toBe('项.md');
		expect(vaultNotePath('/root/Documents/Obsidian%ZZVault/x.md', ROOT)).toBeNull();
	});

	it('refuses anything that is not a note inside the vault', () => {
		for (const bad of [
			`${ROOT}`,
			`${ROOT}/`,
			`${ROOT}/项目`,
			`${ROOT}/a.png`,
			`${ROOT}/../etc/x.md`,
			`${ROOT}/.obsidian/x.md`,
			`${ROOT}//x.md`,
			`${ROOT}/a\\b.md`,
			`${ROOT}Other/x.md`,
			'/etc/x.md',
			'项目/HaloWebUI.md',
			`${ROOT}/${'x'.repeat(600)}.md`
		]) {
			expect(vaultNotePath(bad, ROOT), bad).toBeNull();
		}
		expect(vaultNotePath(`${ROOT}/x.md`, '')).toBeNull();
		expect(vaultNotePath(`${ROOT}/x.md`, 'relative')).toBeNull();
		expect(vaultNotePath(`${ROOT}/x.md`, undefined)).toBeNull();
	});
});

describe('splitVaultNotePaths', () => {
	it('leaves text without the root alone', () => {
		expect(splitVaultNotePaths('nothing here', ROOT)).toEqual([
			{ text: 'nothing here', path: null }
		]);
		expect(splitVaultNotePaths(`${ROOT}/x.md`, '')).toEqual([{ text: `${ROOT}/x.md`, path: null }]);
	});

	it('cuts out paths with spaces and CJK, ending at the first .md', () => {
		const text = `记录已更新：${ROOT}/系统/Hermes/YCE 更新 v2.3.3（2026-08-11）.md，另见 ${ROOT}/项目/HaloWebUI.md。`;
		expect(splitVaultNotePaths(text, ROOT)).toEqual([
			{ text: '记录已更新：', path: null },
			{
				text: `${ROOT}/系统/Hermes/YCE 更新 v2.3.3（2026-08-11）.md`,
				path: '系统/Hermes/YCE 更新 v2.3.3（2026-08-11）.md'
			},
			{ text: '，另见 ', path: null },
			{ text: `${ROOT}/项目/HaloWebUI.md`, path: '项目/HaloWebUI.md' },
			{ text: '。', path: null }
		]);
	});

	it('keeps the vault folder itself and non-note files as plain text', () => {
		expect(splitVaultNotePaths(`Vault 是 ${ROOT}，每 15 分钟提交。`, ROOT)).toEqual([
			{ text: `Vault 是 ${ROOT}，每 15 分钟提交。`, path: null }
		]);
		expect(splitVaultNotePaths(`${ROOT}/附件/a.png 和 ${ROOT}/.git/x.md`, ROOT)).toEqual([
			{ text: `${ROOT}/附件/a.png 和 ${ROOT}/.git/x.md`, path: null }
		]);
	});

	it('does not stop inside a longer name', () => {
		expect(splitVaultNotePaths(`${ROOT}/a.mdx.md!`, ROOT)).toEqual([
			{ text: `${ROOT}/a.mdx.md`, path: 'a.mdx.md' },
			{ text: '!', path: null }
		]);
	});
});

describe('hubNoteUrl / openNoteInHub', () => {
	it('builds the Hub address for a note', () => {
		expect(hubNoteUrl('项目/a b.md', HUB)).toBe(`${HUB}/?note=%E9%A1%B9%E7%9B%AE%2Fa%20b.md#vault`);
		expect(hubNoteUrl('x.md', 'https://hub.example/path')).toBeNull();
		expect(hubNoteUrl('x.md', undefined)).toBeNull();
	});

	it('asks only the Hub, and only when framed', () => {
		const parent = { postMessage: vi.fn() };
		expect(openNoteInHub('项目/x.md', HUB, { parent })).toBe(true);
		expect(parent.postMessage).toHaveBeenCalledWith(
			{ source: 'halowebui', type: 'open-note', path: '项目/x.md' },
			HUB
		);

		const top: any = { postMessage: vi.fn() };
		top.parent = top;
		expect(openNoteInHub('项目/x.md', HUB, top)).toBe(false);
		expect(top.postMessage).not.toHaveBeenCalled();
		expect(openNoteInHub('项目/x.md', '*', { parent })).toBe(false);
		expect(parent.postMessage).toHaveBeenCalledTimes(1);
	});
});

describe('requestHubReauth', () => {
	const memory = () => {
		const data = new Map<string, string>();
		return {
			getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
			setItem: (k: string, v: string) => void data.set(k, String(v))
		};
	};

	it('lands on the same chat, never on a query', () => {
		expect(hubReturnPath('/c/0b5e-42')).toBe('/c/0b5e-42');
		expect(hubReturnPath('/')).toBe('/');
		expect(hubReturnPath('/?q=hi')).toBe('/');
		expect(hubReturnPath('/c/../admin')).toBe('/');
		expect(hubReturnPath('/workspace')).toBe('/');
		// a 讨论台 room comes back through its chat address (which opens the room)
		expect(hubReturnPath('/discuss/0b5e-42')).toBe('/c/0b5e-42');
		expect(hubReturnPath('/answer/0b5e-42')).toBe('/c/0b5e-42');
		expect(hubReturnPath('/answer')).toBe('/');
		expect(hubReturnPath('/discuss')).toBe('/');
		expect(hubReturnPath('/discuss/../x')).toBe('/');
		expect(hubReturnPath(undefined)).toBe('/');
	});

	it('asks only the Hub, once a minute, and only when framed', () => {
		const store = memory();
		const parent = { postMessage: vi.fn() };
		expect(requestHubReauth(HUB, '/c/abc', { parent }, store, 1_000_000)).toBe(true);
		expect(parent.postMessage).toHaveBeenCalledWith(
			{ source: 'halowebui', type: 'reauth', path: '/c/abc' },
			HUB
		);
		expect(requestHubReauth(HUB, '/c/abc', { parent }, store, 1_000_000 + 5_000)).toBe(false);
		expect(
			requestHubReauth(HUB, '/', { parent }, store, 1_000_000 + HUB_REAUTH_GUARD_MS)
		).toBe(true);
		expect(parent.postMessage).toHaveBeenCalledTimes(2);

		const top: any = { postMessage: vi.fn() };
		top.parent = top;
		expect(requestHubReauth(HUB, '/', top, memory(), 1)).toBe(false);
		expect(requestHubReauth('*', '/', { parent }, memory(), 1)).toBe(false);
		expect(requestHubReauth(HUB, '/', { parent }, null, 1)).toBe(false);
		expect(parent.postMessage).toHaveBeenCalledTimes(2);
	});

	it('uses the origin remembered while signed in once the config no longer names it', () => {
		const store = memory();
		const parent = { postMessage: vi.fn() };
		expect(requestHubReauth(undefined, '/', { parent }, store, 1)).toBe(false);
		rememberHubOrigin('https://evil.example/path', store);
		expect(requestHubReauth(undefined, '/', { parent }, store, 1)).toBe(false);
		rememberHubOrigin(HUB, store);
		expect(requestHubReauth(undefined, '/c/x', { parent }, store, 1)).toBe(true);
		expect(parent.postMessage).toHaveBeenCalledWith(
			{ source: 'halowebui', type: 'reauth', path: '/c/x' },
			HUB
		);
	});
});

describe('postReadyToHub / postAuthStateToHub', () => {
	it('tells only the Hub, and only when framed', () => {
		const parent = { postMessage: vi.fn() };
		expect(postReadyToHub(HUB, { parent })).toBe(true);
		expect(parent.postMessage).toHaveBeenLastCalledWith(
			{ source: 'halowebui', type: 'ready' },
			HUB
		);
		expect(postAuthStateToHub('signing-in', HUB, { parent })).toBe(true);
		expect(parent.postMessage).toHaveBeenLastCalledWith(
			{ source: 'halowebui', type: 'auth', state: 'signing-in' },
			HUB
		);
		expect(postAuthStateToHub('form', HUB, { parent })).toBe(true);
		expect(parent.postMessage).toHaveBeenLastCalledWith(
			{ source: 'halowebui', type: 'auth', state: 'form' },
			HUB
		);

		const top: any = { postMessage: vi.fn() };
		top.parent = top;
		expect(postReadyToHub(HUB, top)).toBe(false);
		expect(postReadyToHub('*', { parent })).toBe(false);
		expect(postAuthStateToHub('form', undefined, { parent })).toBe(false);
		expect(top.postMessage).not.toHaveBeenCalled();
		expect(parent.postMessage).toHaveBeenCalledTimes(3);
	});
});

describe('hubPlacePath / postPlaceToHub', () => {
	it('names the chat on screen, a brand-new one included', () => {
		expect(hubPlacePath('/c/abc-1', '')).toBe('/c/abc-1');
		// A new chat has its id before the address catches up.
		expect(hubPlacePath('/', 'f00d-2')).toBe('/c/f00d-2');
		expect(hubPlacePath('/', '')).toBe('/');
		expect(hubPlacePath('/', 'local')).toBe('/');
		// Elsewhere the old chat id does not count.
		expect(hubPlacePath('/workspace', 'f00d-2')).toBe('/');
		expect(hubPlacePath('/c/abc?x=1', '')).toBe('/');
	});

	it('tells only the Hub, and only when framed', () => {
		const parent = { postMessage: vi.fn() };
		expect(postPlaceToHub('/c/abc', HUB, { parent })).toBe(true);
		expect(parent.postMessage).toHaveBeenCalledWith(
			{ source: 'halowebui', type: 'place', path: '/c/abc' },
			HUB
		);
		expect(postPlaceToHub('/settings', HUB, { parent })).toBe(true);
		expect(parent.postMessage).toHaveBeenLastCalledWith(
			{ source: 'halowebui', type: 'place', path: '/' },
			HUB
		);

		const top: any = { postMessage: vi.fn() };
		top.parent = top;
		expect(postPlaceToHub('/c/abc', HUB, top)).toBe(false);
		expect(postPlaceToHub('/c/abc', '*', { parent })).toBe(false);
		expect(postPlaceToHub('/c/abc', undefined, { parent })).toBe(false);
		expect(parent.postMessage).toHaveBeenCalledTimes(2);
	});
});

describe("the Hub's theme", () => {
	const memory = (init: Record<string, string> = {}) => {
		const data = new Map(Object.entries(init));
		return {
			getItem: (k: string) => data.get(k) ?? null,
			setItem: (k: string, v: string) => void data.set(k, v),
			data
		};
	};
	const parent = {};
	const framed = { parent };
	const fakeDoc = (classes: string[]) => {
		const set = new Set(classes);
		const meta = { content: '', setAttribute: (_: string, v: string) => (meta.content = v) };
		return {
			documentElement: {
				classList: {
					add: (c: string) => set.add(c),
					remove: (...c: string[]) => c.forEach((x) => set.delete(x)),
					contains: (c: string) => set.has(c)
				}
			},
			querySelector: () => meta,
			set,
			meta
		} as any;
	};

	it('is known only framed, and only as dark or light', () => {
		expect(hubTheme(framed, memory({ 'halowebui.hubTheme': 'dark' }))).toBe('dark');
		expect(hubTheme(framed, memory({ 'halowebui.hubTheme': 'light' }))).toBe('light');
		expect(hubTheme(framed, memory({ 'halowebui.hubTheme': 'system' }))).toBeNull();
		expect(hubTheme(framed, memory())).toBeNull();
		const top: any = {};
		top.parent = top;
		expect(hubTheme(top, memory({ 'halowebui.hubTheme': 'dark' }))).toBeNull();
	});

	it('is taken from the parent on the Hub origin only', () => {
		const msg = { source: 'hub', type: 'theme', theme: 'light' };
		const store = memory();
		expect(acceptHubTheme({ source: parent, origin: HUB, data: msg }, HUB, framed, store)).toBe('light');
		// The origin kept at sign-in stands in when the config has none.
		const kept = memory({ 'halowebui.hubOrigin': HUB });
		expect(acceptHubTheme({ source: parent, origin: HUB, data: msg }, null, framed, kept)).toBe('light');
		expect(acceptHubTheme({ source: parent, origin: HUB, data: msg }, null, framed, store)).toBeNull();
		expect(acceptHubTheme({ source: parent, origin: 'https://evil.example', data: msg }, HUB, framed, store)).toBeNull();
		expect(acceptHubTheme({ source: {}, origin: HUB, data: msg }, HUB, framed, store)).toBeNull();
		for (const data of [
			{ ...msg, theme: 'system' },
			{ ...msg, theme: 'oled-dark' },
			{ ...msg, source: 'halowebui' },
			{ ...msg, type: 'place' },
			'light',
			null
		]) {
			expect(acceptHubTheme({ source: parent, origin: HUB, data }, HUB, framed, store)).toBeNull();
		}
		const top: any = {};
		top.parent = top;
		expect(acceptHubTheme({ source: top, origin: HUB, data: msg }, HUB, top, store)).toBeNull();
	});

	it('repaints only while the setting here is "system", and is kept for the tab either way', () => {
		const store = memory();
		const doc = fakeDoc(['dark']);
		expect(followHubTheme('light', 'system', doc, store)).toBe(true);
		expect([...doc.set]).toEqual(['light']);
		expect(doc.meta.content).toBe('#ffffff');
		expect(store.data.get('halowebui.hubTheme')).toBe('light');

		const chosen = fakeDoc(['dark']);
		expect(followHubTheme('light', 'dark', chosen, store)).toBe(false);
		expect([...chosen.set]).toEqual(['dark']);
		expect(followHubTheme('dark', 'system', doc, store)).toBe(true);
		expect([...doc.set]).toEqual(['dark']);
		expect(store.data.get('halowebui.hubTheme')).toBe('dark');
	});
});

describe('app.html boot script and the Hub theme', () => {
	// The inline script that sets the theme before anything paints.
	const html = readFileSync(new URL('../../app.html', import.meta.url), 'utf8');
	const start = html.indexOf('// On page load or when changing themes');
	const source = html.slice(start, html.indexOf('</script>', start));

	const boot = ({ hash = '', framed = true, theme = 'system', deviceDark = false, kept = '' }) => {
		const classes = new Set<string>();
		const session = new Map<string, string>(kept ? [['halowebui.hubTheme', kept]] : []);
		const replaced: string[] = [];
		const win: any = {};
		win.parent = framed ? {} : win;
		const env = {
			window: Object.assign(win, {
				matchMedia: () => ({ matches: deviceDark, addEventListener: () => {} })
			}),
			document: {
				documentElement: {
					classList: {
						add: (c: string) => classes.add(c),
						remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
						contains: (c: string) => classes.has(c)
					}
				},
				querySelector: () => null,
				getElementById: () => null
			},
			location: { hash, pathname: '/auth', search: '?redirect=%2Fc%2F1' },
			history: { state: null, replaceState: (_s: unknown, _t: string, url: string) => replaced.push(url) },
			sessionStorage: {
				getItem: (k: string) => session.get(k) ?? null,
				setItem: (k: string, v: string) => void session.set(k, v)
			},
			localStorage: { theme } as Record<string, string>
		};
		new Function(...Object.keys(env), source)(...Object.values(env));
		return { classes: [...classes], replaced, session };
	};

	it('paints with the Hub theme from the address and removes it from there, keeping the ticket', () => {
		const out = boot({ hash: `#hub_ticket=${TICKET}&hub_theme=dark`, deviceDark: false });
		expect(out.classes).toEqual(['dark']);
		expect(out.replaced).toEqual([`/auth?redirect=%2Fc%2F1#hub_ticket=${TICKET}`]);
		expect(out.session.get('halowebui.hubTheme')).toBe('dark');
		expect(parseHubTicket(out.replaced[0].split('#')[1])).toBe(TICKET);
	});

	it('keeps the Hub theme for the tab after a reload', () => {
		expect(boot({ kept: 'light', deviceDark: true }).classes).toEqual(['light']);
	});

	it('leaves an explicit choice, and pages outside the Hub, alone', () => {
		expect(boot({ hash: '#hub_theme=light', theme: 'dark' }).classes).toEqual(['dark']);
		const top = boot({ hash: '#hub_theme=light', framed: false, deviceDark: true });
		expect(top.classes).toEqual(['dark']);
		expect(top.replaced).toEqual([]);
		expect(boot({ hash: '#hub_theme=purple', deviceDark: true }).classes).toEqual(['dark']);
	});
});

describe("the Hub's question: where is the orb", () => {
	const parent = {};
	const framed = { parent };
	const store = { getItem: () => null, setItem: () => {} };
	const ask = (data: unknown, origin = HUB, source: unknown = parent) =>
		acceptHubBeacon({ source, origin, data }, HUB, framed, store);
	const view = { innerWidth: 1000, innerHeight: 800 };
	const orbAt = (left: number, top: number, size: number, animations: any[] = []) => ({
		getBoundingClientRect: () => ({ left, top, width: size, height: size, right: left + size, bottom: top + size }),
		getAnimations: () => animations
	});
	const docWith = (orb: unknown) => ({ querySelector: (sel: string) => (sel === '[data-halo-orb]' ? orb : null) }) as any;

	it('is taken only from the Hub, our parent, with an id', () => {
		expect(ask({ source: 'hub', type: 'beacon', id: 3, wait: 900 })).toEqual({ id: 3, wait: 900, origin: HUB });
		expect(ask({ source: 'hub', type: 'beacon', id: 4 })).toEqual({ id: 4, wait: 0, origin: HUB });
		expect(ask({ source: 'hub', type: 'beacon', id: 5, wait: 1e9 })?.wait).toBe(1500);
		expect(ask({ source: 'hub', type: 'beacon', id: 3 }, 'https://evil.example')).toBeNull();
		expect(ask({ source: 'hub', type: 'beacon', id: 3 }, HUB, {})).toBeNull();
		expect(ask({ source: 'hub', type: 'beacon', id: '3' })).toBeNull();
		expect(ask({ source: 'hub', type: 'enter', id: 3 })).toBeNull();
		expect(ask(null)).toBeNull();
	});

	it('names the orb on screen by centre and radius, and nothing off screen', () => {
		expect(findHubBeacon(docWith(orbAt(456, 200, 88)), view)).toEqual({ x: 500, y: 244, r: 44 });
		expect(findHubBeacon(docWith(null), view)).toBeNull();
		expect(findHubBeacon(docWith(orbAt(456, -200, 88)), view)).toBeNull();
		expect(findHubBeacon(docWith(orbAt(456, 900, 88)), view)).toBeNull();
		expect(findHubBeacon(docWith(orbAt(0, 0, 0)), view)).toBeNull();
	});

	it('answers to the Hub only, with the orb or none', async () => {
		const win = { parent: { postMessage: vi.fn() } };
		const found = await answerHubBeacon({ id: 7, wait: 0, origin: HUB }, () => true, docWith(orbAt(456, 200, 88)), view, win);
		expect(found).toEqual({ x: 500, y: 244, r: 44 });
		expect(win.parent.postMessage).toHaveBeenLastCalledWith({ source: 'halowebui', type: 'beacon', id: 7, x: 500, y: 244, r: 44 }, HUB);
		await answerHubBeacon({ id: 8, wait: 0, origin: HUB }, () => true, docWith(null), view, win);
		expect(win.parent.postMessage).toHaveBeenLastCalledWith({ source: 'halowebui', type: 'beacon', id: 8, none: true }, HUB);
	});

	it('waits for the new chat to draw its orb, but not on an open chat', async () => {
		const win = { parent: { postMessage: vi.fn() } };
		let orb: unknown = null;
		setTimeout(() => (orb = orbAt(456, 200, 88)), 120);
		const doc = { querySelector: () => orb } as any;
		expect(await answerHubBeacon({ id: 1, wait: 1000, origin: HUB }, () => true, doc, view, win)).toEqual({ x: 500, y: 244, r: 44 });
		const t0 = Date.now();
		expect(await answerHubBeacon({ id: 2, wait: 1000, origin: HUB }, () => false, docWith(null), view, win)).toBeNull();
		expect(Date.now() - t0).toBeLessThan(100);
	});

	it('measures an orb still rising in once it has settled', async () => {
		const win = { parent: { postMessage: vi.fn() } };
		let top = 210;
		let settle = () => {};
		const rise = { finished: new Promise<void>((r) => (settle = r)), effect: { getComputedTiming: () => ({ endTime: 720 }) } };
		const forever = { finished: new Promise(() => {}), effect: { getComputedTiming: () => ({ endTime: Infinity }) } };
		const orb = { ...orbAt(456, 0, 88, [rise, forever]), getBoundingClientRect: () => ({ left: 456, top, width: 88, height: 88, right: 544, bottom: top + 88 }) };
		setTimeout(() => { top = 200; settle(); }, 60);
		expect(await answerHubBeacon({ id: 1, wait: 1000, origin: HUB }, () => true, docWith(orb), view, win)).toEqual({ x: 500, y: 244, r: 44 });
	});
});

describe("the Hub's question: what is at this spot", () => {
	const store = { getItem: () => null, setItem: () => {} };
	const node = (tag: string, attrs: Record<string, string>, text: string, parentElement: unknown = null) => ({
		localName: tag,
		classList: (attrs.class ?? '').split(' ').filter(Boolean),
		textContent: text,
		parentElement,
		getAttribute: (name: string) => attrs[name] ?? null,
		matches: () => tag === 'button',
		querySelector: () => null,
		closest: () => null,
		getBoundingClientRect: () => ({ left: 10, top: 20, width: 40, height: 30 })
	});

	it('is answered to the Hub only, with structure and names but no text or ids of chats', () => {
		const html = node('html', {}, '');
		const card = node('div', { id: 'chat-input', class: 'a b c d' }, 'what I am writing', html);
		const button = node('button', { class: 'send' }, ' Send  now ', card);
		vi.stubGlobal('document', { elementFromPoint: () => button, documentElement: html });
		vi.stubGlobal('location', { hash: '', pathname: '/c/0f8e2b1c-5d4a-4e3b-9c7d-112233445566' });
		const parent = { postMessage: vi.fn() };
		const ask = (data: object, origin = HUB, source: unknown = parent) =>
			answerHubDesign({ source, origin, data: { source: 'hub', type: 'design', id: 5, x: 12, y: 22, ...data } }, HUB, { parent }, store);
		expect(ask({}, 'https://evil.example')).toBe(false);
		expect(ask({}, HUB, {})).toBe(false);
		expect(ask({ x: null })).toBe(false);
		expect(parent.postMessage).not.toHaveBeenCalled();
		expect(ask({})).toBe(true);
		const rect = { x: 10, y: 20, w: 40, h: 30 };
		expect(parent.postMessage).toHaveBeenCalledWith(
			{
				source: 'halowebui',
				type: 'design',
				id: 5,
				page: '/c/:id',
				chain: [
					{ tag: 'button', id: '', cls: ['send'], name: 'Send now', ...rect },
					{ tag: 'div', id: 'chat-input', cls: ['a', 'b', 'c'], name: '', ...rect }
				]
			},
			HUB
		);
		vi.unstubAllGlobals();
	});
});

describe('reloading together with the Hub', () => {
	const HUB = 'https://hub.example';
	const post = vi.fn();
	const parent = { postMessage: post };
	const framed = { parent };
	const page = { idle: vi.fn(() => false), leaving: vi.fn() };
	const say = (data: unknown, origin = HUB, source: unknown = parent) =>
		answerHubReload({ source, origin, data }, HUB, page, framed, null);

	it('answers whether somebody is busy here, and keeps the place when the Hub goes', () => {
		expect(say({ source: 'hub', type: 'idle', id: 7 })).toBe(true);
		expect(post).toHaveBeenCalledWith({ source: 'halowebui', type: 'idle', id: 7, idle: false }, HUB);
		expect(page.leaving).not.toHaveBeenCalled();
		expect(say({ source: 'hub', type: 'reloading' })).toBe(true);
		expect(page.leaving).toHaveBeenCalledTimes(1);
	});

	it('listens to nobody but the Hub', () => {
		post.mockClear();
		expect(say({ source: 'hub', type: 'idle', id: 7 }, 'https://evil.example')).toBe(false);
		expect(say({ source: 'hub', type: 'idle', id: 7 }, HUB, {})).toBe(false);
		expect(say({ source: 'hub', type: 'idle' })).toBe(false);
		expect(say({ source: 'hub', type: 'enter' })).toBe(false);
		expect(post).not.toHaveBeenCalled();
	});
});

describe('置顶小窗 opened by the Hub', () => {
	const post = vi.fn();
	const parent = { postMessage: post };
	const framed = { parent };
	const from = (data: unknown, origin = HUB, source: unknown = parent) => ({ source, origin, data });

	it('asks the Hub, and only when framed by one', () => {
		expect(askHubTaskWindow(HUB, framed)).toBe(true);
		expect(post).toHaveBeenLastCalledWith({ source: 'halowebui', type: 'task-window' }, HUB);
		expect(askHubOpen('/c/abc', HUB, framed)).toBe(true);
		expect(post).toHaveBeenLastCalledWith({ source: 'halowebui', type: 'open', path: '/c/abc' }, HUB);
		expect(askHubTaskWindow(undefined, framed)).toBe(false);
	});

	it('takes the state of the window from the Hub alone', () => {
		const open = { source: 'hub', type: 'task-window', open: true };
		expect(acceptHubTaskWindow(from(open), HUB, framed, null)).toEqual({ open: true, error: '' });
		expect(
			acceptHubTaskWindow(from({ ...open, open: false, error: '不行' }), HUB, framed, null)
		).toEqual({ open: false, error: '不行' });
		expect(acceptHubTaskWindow(from(open, 'https://evil.example'), HUB, framed, null)).toBeNull();
		expect(acceptHubTaskWindow(from(open, HUB, {}), HUB, framed, null)).toBeNull();
		expect(acceptHubTaskWindow(from({ ...open, open: 1 }), HUB, framed, null)).toBeNull();
	});

	it('opens pages of this app only, and never one that sends a prompt', () => {
		const ask = (path: unknown, ...more: [string?, unknown?]) =>
			acceptHubOpen(from({ source: 'hub', type: 'open', path }, ...more), HUB, framed, null);
		for (const path of ['/', '/c/abc', '/teams/t1?tab=log#x']) expect(ask(path)).toBe(path);
		for (const path of ['//evil.example', '/\\evil.example', 'https://evil.example', '/?q=hi', '', 7])
			expect(ask(path)).toBeNull();
		expect(ask('/c/abc', 'https://evil.example')).toBeNull();
		expect(ask('/c/abc', HUB, {})).toBeNull();
	});
});

describe("星港 in a window on the Hub's home page", () => {
	const post = vi.fn();
	const parent = { postMessage: post };
	const framed = { parent };
	const from = (data: unknown, origin = HUB, source: unknown = parent) => ({ source, origin, data });

	it('tells the Hub when the port is on screen and when it is gone', () => {
		expect(postPortToHub({ open: true, wide: true }, HUB, framed)).toBe(true);
		expect(post).toHaveBeenLastCalledWith({ source: 'halowebui', type: 'port', open: true, wide: true }, HUB);
		expect(postPortToHub({ open: false, away: false }, HUB, framed)).toBe(true);
		expect(post).toHaveBeenLastCalledWith({ source: 'halowebui', type: 'port', open: false, away: false }, HUB);
		expect(postPortToHub({ open: false, away: false }, undefined, framed)).toBe(false);
	});

	it('knows a page meant for the window, and closes for the Hub alone', () => {
		expect(wantsHubWindow(from({ source: 'hub', type: 'open', path: '/port/city', window: true }))).toBe(true);
		expect(wantsHubWindow(from({ source: 'hub', type: 'open', path: '/port/city' }))).toBe(false);
		expect(wantsHubWindow(from(null))).toBe(false);
		const leave = { source: 'hub', type: 'port-leave' };
		expect(acceptHubPortLeave(from(leave), HUB, framed, null)).toBe(true);
		expect(acceptHubPortLeave(from(leave, 'https://evil.example'), HUB, framed, null)).toBe(false);
		expect(acceptHubPortLeave(from(leave, HUB, {}), HUB, framed, null)).toBe(false);
		expect(acceptHubPortLeave(from({ ...leave, source: 'x' }), HUB, framed, null)).toBe(false);
		expect(acceptHubPortLeave(from('port-leave'), HUB, framed, null)).toBe(false);
	});
});
