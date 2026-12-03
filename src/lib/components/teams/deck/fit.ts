/**
 * A one-line row of read-outs that is too narrow drops whole read-outs, last first (the row's order
 * is its priority), until the rest fits — never one cut in half. A dropped one carries
 * `data-fit-hidden` (deck.css hides it). Only a row that cannot wrap ever overflows, so a wrapping
 * row is left alone.
 */
export const fitReadouts = (node: HTMLElement) => {
	const kids = Array.from(node.children) as HTMLElement[];
	for (const k of kids) k.removeAttribute('data-fit-hidden');
	for (let i = kids.length - 1; i >= 1 && node.scrollWidth > node.clientWidth + 1; i--) {
		kids[i].setAttribute('data-fit-hidden', '');
	}
};

/** `use:fitRow`: refits when the row is resized or what it says changes (a clock ticking). */
export const fitRow = (node: HTMLElement) => {
	const run = () => fitReadouts(node);
	const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(run) : null;
	const change = typeof MutationObserver !== 'undefined' ? new MutationObserver(run) : null;
	resize?.observe(node);
	change?.observe(node, { childList: true, subtree: true, characterData: true });
	run();
	return {
		destroy() {
			resize?.disconnect();
			change?.disconnect();
		}
	};
};
