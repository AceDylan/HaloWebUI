import { WEBUI_BASE_URL, WEBUI_BUILD_HASH } from '$lib/constants';

/**
 * An open tab keeps running the bundle it loaded. After a deploy the server is a newer build;
 * app-update.ts asks here which one, and reloads the tab when that differs from its own.
 */
const TIMEOUT_MS = 10_000;

const knownBuild = (build: unknown): build is string =>
	typeof build === 'string' && build !== '' && build !== 'dev-build';

/** The build this page runs, or '' when it has none to compare (a dev server). */
export const runningBuild = (build: unknown = WEBUI_BUILD_HASH): string =>
	knownBuild(build) ? build : '';

/** The build serving now; null while the server is away or does not say. */
export const fetchServingBuild = async (fetchImpl: typeof fetch = fetch): Promise<string | null> => {
	const abort = new AbortController();
	const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
	try {
		const res = await fetchImpl(`${WEBUI_BASE_URL}/api/version`, {
			cache: 'no-store',
			signal: abort.signal
		});
		if (!res.ok) return null;
		const build = (await res.json())?.build;
		return knownBuild(build) ? build : null;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
};
