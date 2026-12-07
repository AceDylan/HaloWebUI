/**
 * `use:trackHeight={(h) => (dockHeight = h)}`: reports an element's height now and whenever it
 * changes. The 精答 / 讨论 pages pad their scroller by their floating dock's real height (it grows
 * with a wrapping row of actions or a taller follow-up box), so the dock never covers the last
 * lines. Without ResizeObserver it reports once.
 *
 * The first report comes from the observer, which reports every element it starts watching
 * once the page has been laid out: reading offsetHeight right away instead forced a layout of
 * the page being mounted, which every later change of that mount then threw away again.
 */
export const trackHeight = (node: HTMLElement, report: (height: number) => void) => {
	let send = report;
	const measure = () => send(node.offsetHeight || 0);
	const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
	if (observer) observer.observe(node);
	else measure();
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
