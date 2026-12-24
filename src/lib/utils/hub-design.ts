// The Hub's "改界面" (point at something, say what should change) also works on this page. The button,
// the frame around the choice and the form are all the Hub's; it asks {source:'hub', type:'design',
// id, x, y} — "what is at this spot of yours?" — and gets the element there and the ones around it.
//
// Only structure leaves this page: tag, id, classes, size, and what a control or heading is called.
// Never an input's value or body text, and no name that holds something shaped like a key.

export interface DesignLevel {
	tag: string;
	id: string;
	cls: string[];
	name: string;
	x: number;
	y: number;
	w: number;
	h: number;
}

const NAMED =
	'button, a, summary, label, h1, h2, h3, h4, h5, h6, legend, th, [role="tab"], [role="menuitem"]';
const OWN_HEADING = ':scope > :is(h1, h2, h3, h4), :scope > * > :is(h1, h2, h3, h4)';
const LEVELS_MAX = 24;

function shortName(text: string | null | undefined): string {
	const name = (text || '').replace(/\s+/g, ' ').trim();
	return /[\w-]{24,}/.test(name) ? '' : Array.from(name).slice(0, 40).join('');
}

function nameOf(el: Element): string {
	const label = el.getAttribute('aria-label') || el.getAttribute('title');
	if (label) return shortName(label);
	return shortName((el.matches(NAMED) ? el : el.querySelector(OWN_HEADING))?.textContent);
}

/** What is at (x, y) of this frame: the element first, then each one around it. */
export function designChain(x: number, y: number): DesignLevel[] {
	const hit = document.elementFromPoint(x, y);
	const chain: DesignLevel[] = [];
	// an icon's strokes stand for the control around the icon
	for (
		let el = hit?.closest('svg')?.parentElement ?? hit;
		el && el !== document.documentElement && chain.length < LEVELS_MAX;
		el = el.parentElement
	) {
		const b = el.getBoundingClientRect();
		chain.push({
			tag: el.localName,
			id: el.getAttribute('id') || '',
			cls: Array.from(el.classList).slice(0, 3),
			name: nameOf(el),
			x: b.left,
			y: b.top,
			w: b.width,
			h: b.height
		});
	}
	return chain;
}

/** The screen on show, without its query and without ids in it. */
export function designPage(): string {
	const path = location.hash.startsWith('#/')
		? location.hash.slice(1).split('?')[0]
		: location.pathname;
	return path.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ':id').slice(0, 60);
}

/** The answer to a design question, or null when `data` is not one. Check who asks first. */
export function answerDesign(
	data: unknown
): { type: 'design'; id: number; page: string; chain: DesignLevel[] } | null {
	const ask = data as {
		source?: unknown;
		type?: unknown;
		id?: unknown;
		x?: unknown;
		y?: unknown;
	} | null;
	if (
		!ask ||
		typeof ask !== 'object' ||
		ask.source !== 'hub' ||
		ask.type !== 'design' ||
		!Number.isSafeInteger(ask.id)
	)
		return null;
	if (!Number.isFinite(ask.x) || !Number.isFinite(ask.y)) return null;
	return {
		type: 'design',
		id: ask.id as number,
		page: designPage(),
		chain: designChain(ask.x as number, ask.y as number)
	};
}
