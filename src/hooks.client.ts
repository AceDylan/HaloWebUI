import type { HandleClientError } from '@sveltejs/kit';
import { installClientErrorWatch, noteRouteError } from '$lib/utils/client-error-watch';

// Before the app hydrates: an error while it starts up is caught too.
installClientErrorWatch();

/** A route's load or render failed: SvelteKit shows routes/+error.svelte; the console keeps the
 *  error as before (SvelteKit's default), and a chunk lost to a deploy offers the new version. */
export const handleError: HandleClientError = ({ error, status }) => {
	console.error(error);
	noteRouteError(error, status);
};
