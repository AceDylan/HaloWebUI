/**
 * `use:trackHeight={(h) => (dockHeight = h)}`: reports an element's height now and whenever it
 * changes. The 精答 / 讨论 pages pad their scroller by their floating dock's real height (it grows
 * with a wrapping row of actions or a taller follow-up box), so the dock never covers the last
 * lines. Without ResizeObserver it reports once.
 */
export const trackHeight = (node: HTMLElement, report: (height: number) => void) => {
	let send = report;
	const measure = () => send(node.offsetHeight || 0);
	measure();
	const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
	observer?.observe(node);
	return {
		update(next: (height: number) => void) {
			send = next;
			measure();
		},
		destroy() {
			observer?.disconnect();
			send(0);
		}
	};
};
