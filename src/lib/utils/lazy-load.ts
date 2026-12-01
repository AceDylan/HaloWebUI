/**
 * Parts of the app that load when first needed instead of with the page (dialogs, the KaTeX and
 * CodeMirror renderers, the built-in templates, the drive pickers): routes/(app) and the chat
 * page no longer carry them in their first load (lazy-boundaries.test.ts keeps it that way).
 *
 * A load the person asked for (opening a dialog) says 「正在加载…」 when it takes a moment, and
 * a failed one never ends in a click that did nothing: a part lost to a deploy brings up the
 * 「有新版本」 notice (page-notices.ts), anything else says it could not load. Loads the page does
 * on its own (a formula renderer) stay quiet and are tried again next time.
 */
import { toast } from 'svelte-sonner';
import { classifyClientError } from './client-errors';
import { pageNotices } from './page-notices';

export type Lazy<T> = {
	/** The module's default export once loaded, else null. */
	readonly loaded: T | null;
	/** Loads it (once; a failed load is tried again on the next call). Null when it failed. */
	load: () => Promise<T | null>;
};

const LOADING_TOAST = 'halo-lazy-loading';
const SLOW_MS = 400;

/** Says why a part of the app did not arrive. */
export const reportLoadFailure = (error: unknown, { quiet = false } = {}) => {
	console.warn('[halo] could not load a part of the page', error);
	if (classifyClientError({ error, source: 'rejection' }) === 'update') {
		pageNotices().show('update');
		return;
	}
	if (!quiet) toast.error('加载失败，请检查网络后重试');
};

export const lazy = <T>(
	importer: () => Promise<{ default: T }>,
	{ feedback = false }: { feedback?: boolean } = {}
): Lazy<T> => {
	let value: T | null = null;
	let pending: Promise<T | null> | null = null;
	return {
		get loaded() {
			return value;
		},
		load() {
			if (value !== null) return Promise.resolve(value);
			pending ??= (async () => {
				const slow = feedback
					? setTimeout(() => toast.loading('正在加载…', { id: LOADING_TOAST }), SLOW_MS)
					: null;
				try {
					value = (await importer()).default;
					return value;
				} catch (error) {
					reportLoadFailure(error, { quiet: !feedback });
					return null;
				} finally {
					if (slow !== null) {
						clearTimeout(slow);
						toast.dismiss(LOADING_TOAST);
					}
					pending = null;
				}
			})();
			return pending;
		}
	};
};
