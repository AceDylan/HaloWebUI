/**
 * The composer's pop-up panels (方式 = ModePicker, 谁来执行 = HermesRunOptions). The composer
 * sits under the message list's stacking context (the list covered a panel positioned inside
 * it): a panel lives on <body>, placed next to its button, within what is on screen — on a phone
 * the keyboard and the browser bars take part of the window.
 */

const GAP = 8;

/** Svelte action: moves the node to <body> for as long as it is mounted. */
export const portal = (node: HTMLElement) => {
	document.body.appendChild(node);
	return {
		destroy() {
			node.remove();
		}
	};
};

/**
 * The panel's inline style next to `button`: `width` wide, or the whole visible width (less a
 * margin) when that is narrower than `fullWidthBelow`. Above the button unless it only fits
 * below (a new chat's composer mid-screen), and never taller than the room on that side — on a
 * phone the panel always opened upward and its top went past the top of the screen. What does
 * not fit scrolls (.halo-dispatch). Null without a button or a window.
 */
export const composerPanelStyle = (
	button: HTMLElement | null | undefined,
	panel: HTMLElement | null | undefined,
	{ width: panelWidth, fullWidthBelow }: { width: number; fullWidthBelow: number }
): string | null => {
	if (!button || typeof window === 'undefined') return null;
	const rect = button.getBoundingClientRect();
	const view = window.visualViewport;
	const viewTop = view?.offsetTop ?? 0;
	const viewLeft = view?.offsetLeft ?? 0;
	const viewWidth = view?.width ?? window.innerWidth;
	const viewHeight = view?.height ?? window.innerHeight;
	const width = viewWidth < fullWidthBelow ? viewWidth - GAP * 2 : panelWidth;
	const left = Math.max(viewLeft + GAP, Math.min(rect.left, viewLeft + viewWidth - width - GAP));
	const above = rect.top - viewTop - GAP * 2;
	const below = viewTop + viewHeight - rect.bottom - GAP * 2;
	const needed = panel?.scrollHeight ?? 0;
	const up = above >= needed || above >= below;
	const place = up
		? `top: ${Math.round(rect.top - GAP)}px; transform: translateY(-100%);`
		: `top: ${Math.round(rect.bottom + GAP)}px;`;
	return (
		`position: fixed; left: ${Math.round(left)}px; ${place} ` +
		`max-height: ${Math.max(0, Math.round(up ? above : below))}px; ` +
		`width: ${Math.round(width)}px; z-index: 9999;`
	);
};

/** The phone keyboard opening or closing moves the button without resizing the window. */
export const listenViewport = (on: boolean, handler: () => void) => {
	const view = typeof window === 'undefined' ? null : window.visualViewport;
	if (!view) return;
	if (on) {
		view.addEventListener('resize', handler);
		view.addEventListener('scroll', handler);
	} else {
		view.removeEventListener('resize', handler);
		view.removeEventListener('scroll', handler);
	}
};
