/**
 * Whether Shift is held (the workspace lists delete without asking while it is). Returns the
 * cleanup: call it from a synchronous onMount — an async onMount's returned function is ignored
 * by Svelte, which left three window listeners behind per visit to Tools / Functions / Models.
 */
export const trackShiftKey = (
	onChange: (down: boolean) => void,
	target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window
): (() => void) => {
	const keydown = (event: Event) => {
		if ((event as KeyboardEvent).key === 'Shift') onChange(true);
	};
	const keyup = (event: Event) => {
		if ((event as KeyboardEvent).key === 'Shift') onChange(false);
	};
	const blur = () => onChange(false);
	target.addEventListener('keydown', keydown);
	target.addEventListener('keyup', keyup);
	target.addEventListener('blur', blur);
	return () => {
		target.removeEventListener('keydown', keydown);
		target.removeEventListener('keyup', keyup);
		target.removeEventListener('blur', blur);
	};
};
