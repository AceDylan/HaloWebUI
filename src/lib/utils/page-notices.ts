/**
 * The page's own status line, fixed under the top bar and centred (styles: halo.css, "page
 * notices"): 「重连中」 while the socket stays down (connection-watch.ts), and one notice at a
 * time for an uncaught error or a new version that is waiting for a quiet moment to load itself
 * (app-update.ts), each with 「刷新」.
 *
 * Plain DOM on purpose: after an error inside a Svelte update nothing Svelte renders changes any
 * more, and this is exactly when the notice has to appear. It never takes the focus, sits clear
 * of the composer and the top bar's buttons, and lets taps through around it.
 *
 * 「刷新」 does not throw away a draft: with text in a composer, the first tap copies it to the
 * clipboard (or says it may be lost) and the second one reloads.
 */

export type PageNoticeKind = 'error' | 'updating' | 'update';

const TEXT: Record<PageNoticeKind, string> = {
	error: '页面遇到错误，部分内容可能不再更新',
	updating: 'HaloWebUI 已更新，空闲时会自动刷新',
	update: 'HaloWebUI 已更新，刷新后可用新版本'
};
/** Which one stays when two want to show: a reload fixes an error too. */
const RANK: Record<PageNoticeKind, number> = { error: 0, updating: 1, update: 2 };
const DRAFT_COPIED = '已复制输入框里的草稿，刷新后可粘贴回来';
const DRAFT_AT_RISK = '输入框里还有没发出去的内容，刷新后可能丢失';
const RECONNECTING = '重连中…';
/** An error notice goes by itself; a new version waits for the reload. */
const ERROR_NOTICE_MS = 30_000;

const COMPOSERS = '#chat-input, [data-scifi-conduit] textarea, [data-scifi-conduit] [contenteditable="true"]';
const CLOSE_ICON =
	'<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

/** What is typed into the composers on the page, or ''. */
export const composerDraft = (doc: Document): string => {
	const seen = new Set<Element>();
	const parts: string[] = [];
	doc.querySelectorAll(COMPOSERS).forEach((el) => {
		if (seen.has(el)) return;
		seen.add(el);
		const node = el as HTMLElement & { value?: unknown };
		const text =
			typeof node.value === 'string' ? node.value : (node.innerText ?? node.textContent ?? '');
		if (text.trim()) parts.push(text.trim());
	});
	return parts.join('\n\n');
};

const copyText = async (text: string): Promise<boolean> => {
	try {
		if (!navigator.clipboard?.writeText) return false;
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		return false;
	}
};

export type PageNotices = {
	show: (kind: PageNoticeKind) => void;
	hide: () => void;
	setReconnecting: (on: boolean) => void;
};

export const createPageNotices = ({
	doc = document,
	reload = () => window.location.reload(),
	copy = copyText,
	timers = { setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms), clearTimeout: (h: any) => clearTimeout(h) }
}: {
	doc?: Document;
	reload?: () => void;
	copy?: (text: string) => Promise<boolean>;
	timers?: { setTimeout: (cb: () => void, ms: number) => unknown; clearTimeout: (handle: any) => void };
} = {}): PageNotices => {
	let stack: HTMLElement | null = null;
	let link: HTMLElement | null = null;
	let notice: HTMLElement | null = null;
	let noticeKind: PageNoticeKind | null = null;
	let autoHide: unknown = null;

	const ensureStack = () => {
		if (stack?.isConnected) return stack;
		if (!doc.body) return null;
		stack = doc.createElement('div');
		stack.className = 'halo-page-notices';
		doc.body.appendChild(stack);
		return stack;
	};
	const stopAutoHide = () => {
		if (autoHide !== null) timers.clearTimeout(autoHide);
		autoHide = null;
	};
	const hide = () => {
		stopAutoHide();
		notice?.remove();
		notice = null;
		noticeKind = null;
	};

	const show = (kind: PageNoticeKind) => {
		if (notice?.isConnected && noticeKind && RANK[noticeKind] >= RANK[kind]) return;
		const host = ensureStack();
		if (!host) return;
		hide();

		const el = doc.createElement('div');
		el.className = 'halo-page-notice';
		el.setAttribute('role', 'status');
		el.setAttribute('aria-live', 'polite');
		el.setAttribute('data-kind', kind);

		const dot = doc.createElement('span');
		dot.className = 'halo-page-notice__dot';
		dot.setAttribute('aria-hidden', 'true');
		const text = doc.createElement('p');
		text.className = 'halo-page-notice__text';
		text.textContent = TEXT[kind];
		const action = doc.createElement('button');
		action.type = 'button';
		action.className = 'halo-page-notice__action';
		action.textContent = '刷新';
		const close = doc.createElement('button');
		close.type = 'button';
		close.className = 'halo-page-notice__close';
		close.setAttribute('aria-label', '关闭');
		close.innerHTML = CLOSE_ICON;

		let draftChecked = false;
		action.addEventListener('click', async () => {
			const draft = draftChecked ? '' : composerDraft(doc);
			if (!draft) {
				reload();
				return;
			}
			draftChecked = true;
			stopAutoHide();
			const copied = await copy(draft);
			text.textContent = copied ? DRAFT_COPIED : DRAFT_AT_RISK;
			action.textContent = copied ? '刷新' : '仍然刷新';
		});
		close.addEventListener('click', hide);

		for (const part of [dot, text, action, close]) el.appendChild(part);
		host.appendChild(el);
		notice = el;
		noticeKind = kind;
		if (kind === 'error') autoHide = timers.setTimeout(hide, ERROR_NOTICE_MS);
	};

	const setReconnecting = (on: boolean) => {
		if (!on) {
			link?.remove();
			link = null;
			return;
		}
		if (link?.isConnected) return;
		const host = ensureStack();
		if (!host) return;
		const el = doc.createElement('div');
		el.className = 'halo-page-notice halo-page-notice--link';
		el.setAttribute('role', 'status');
		el.setAttribute('aria-live', 'polite');
		el.setAttribute('data-halo-reconnecting', '');
		const dot = doc.createElement('span');
		dot.className = 'halo-page-notice__dot';
		dot.setAttribute('aria-hidden', 'true');
		const label = doc.createElement('span');
		label.textContent = RECONNECTING;
		el.appendChild(dot);
		el.appendChild(label);
		// the link mark stays above the notice
		host.insertBefore(el, host.firstChild);
		link = el;
	};

	return { show, hide, setReconnecting };
};

let shared: PageNotices | null = null;
/** The page's one set of notices (created on first use, in the browser). */
export const pageNotices = (): PageNotices => (shared ??= createPageNotices());
