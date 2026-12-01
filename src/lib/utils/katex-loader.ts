/**
 * KaTeX (with mhchem, auto-render and its stylesheet) loads with the first formula on the page,
 * not with the chat: most answers have none. Until it is here a formula shows its TeX source
 * (KatexRenderer.svelte) or HTML keeps its delimiters (katex-auto-render.ts); then both render
 * exactly as before, and every later formula renders at once.
 */
import { writable } from 'svelte/store';
import type { default as Katex } from 'katex';
import type { default as AutoRender } from 'katex/contrib/auto-render';
import { reportLoadFailure } from './lazy-load';

let katex: typeof Katex | null = null;
let autoRender: typeof AutoRender | null = null;
let loading: Promise<void> | null = null;

/** True once KaTeX is loaded: components waiting on it render again. */
export const katexReady = writable(false);

/** KaTeX if loaded, else null. */
export const katexNow = () => katex;
/** KaTeX's auto-render if loaded, else null. */
export const autoRenderNow = () => autoRender;

export const loadKatex = (): Promise<void> =>
	(loading ??= Promise.all([
		import('katex'),
		import('katex/contrib/auto-render'),
		// both register on the katex module above (\ce / \pu macros; the formula styles)
		import('katex/contrib/mhchem'),
		import('katex/dist/katex.min.css')
	])
		.then(([katexModule, autoRenderModule]) => {
			katex = katexModule.default;
			autoRender = autoRenderModule.default;
			katexReady.set(true);
		})
		.catch((error) => {
			loading = null;
			reportLoadFailure(error, { quiet: true });
			throw error;
		}));
