// 「反馈这个页面」 in the avatar menu: a new Hermes chat whose message already says which page this
// is and how it is shown, so a screenshot with 「这里有问题」 is enough for a report that points at
// the component (Hermes skill screenshot-issue-report reads these lines). Only fills the composer:
// the person adds the screenshot and sends it.

export type PageState = {
	path: string;
	width: number;
	height: number;
	dpr: number;
	touch: boolean;
	dark: boolean;
	embedded: boolean;
	version: string;
	build: string;
};

/** The page as it is shown now. Query and hash are left out: they can carry a question or a ticket. */
export const readPageState = (version: string, build: string, win: Window = window): PageState => ({
	path: win.location.pathname,
	width: win.innerWidth,
	height: win.innerHeight,
	dpr: Math.round((win.devicePixelRatio || 1) * 100) / 100,
	touch: !!win.matchMedia?.('(pointer: coarse)').matches,
	dark: win.document.documentElement.classList.contains('dark'),
	embedded: win.parent !== win,
	version,
	build
});

export const pageFeedbackText = (page: PageState): string =>
	[
		'这里有问题（截图见附件）：',
		'',
		'页面信息（自动填的，不用改）',
		'- 项目：HaloWebUI',
		`- 页面：${page.path}${page.embedded ? '（嵌在 Hub 里）' : ''}`,
		`- 视口：${page.width}×${page.height}，DPR ${page.dpr}，${page.touch ? '触屏' : '鼠标'}，${page.dark ? '深色' : '浅色'}`,
		`- 前端版本：${page.version}${page.build ? `（${page.build.slice(0, 8)}）` : ''}`
	].join('\n');

/** The new chat with that message in its composer, unsent. */
export const pageFeedbackHref = (page: PageState, hermesModel: string): string =>
	`/?${new URLSearchParams({ 'fresh-chat': 'true', models: hermesModel, q: pageFeedbackText(page) })}`;
