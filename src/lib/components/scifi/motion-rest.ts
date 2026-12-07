/**
 * Decoration rests while nobody is using the page. After REST_AFTER_MS without a pointer move,
 * a click, a key, the wheel, a touch or a scroll, `halo-motion-rest` goes on <html> and the
 * store reads true: motion-gate.css holds the endless backdrop decoration still where it is
 * (the landing's orbit and reactor, the floor, the nebula, the mode emblems), the star field
 * stops drawing and the orbit stops turning. The first input lets them go on from there.
 *
 * A page left open used to keep the main thread busy with them for good (2026-12-07: on the new
 * chat page about half of it, idle), which also made the first click after a pause wait.
 * Signs of work (a reply being written, a tool running, spinners) are not decoration and keep
 * moving. Window focus is not used: inside the Bookmark Hub frame the page shows without having
 * it, and the decoration would stand still from the start.
 *
 * Active while anything subscribes (StarField, ModelOrbit); the class goes when the last leaves.
 */
import { readable } from 'svelte/store';

export const REST_AFTER_MS = 60_000;
export const REST_CLASS = 'halo-motion-rest';
/** How often the quiet time is checked: the input handlers only note a time stamp. */
const CHECK_EVERY_MS = 5_000;
const INPUTS = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

export const motionRest = readable(false, (set) => {
	if (typeof window === 'undefined' || typeof document === 'undefined') return;
	let last = Date.now();
	let resting = false;
	const rest = (on: boolean) => {
		if (on === resting) return;
		resting = on;
		document.documentElement.classList.toggle(REST_CLASS, on);
		set(on);
	};
	const wake = () => {
		last = Date.now();
		if (resting) rest(false);
	};
	const timer = setInterval(() => {
		if (!resting && Date.now() - last >= REST_AFTER_MS) rest(true);
	}, CHECK_EVERY_MS);
	const options = { capture: true, passive: true };
	for (const type of INPUTS) window.addEventListener(type, wake, options);
	// scroll does not bubble: caught on the way down, from any scroller
	window.addEventListener('scroll', wake, options);
	return () => {
		clearInterval(timer);
		for (const type of INPUTS) window.removeEventListener(type, wake, options);
		window.removeEventListener('scroll', wake, options);
		rest(false);
	};
});
