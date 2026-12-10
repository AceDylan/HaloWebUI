import { readBootSession, type BootSessionUser } from '$lib/apis/auths';
import { shareSignInReturn } from './system-share';
import { isPublicSharePath } from './public-share';

// Config is fetched before the login check and, on some deployments, again after it.
// Both must also have a deadline or a cold tab can stay on its splash screen forever.
export async function readBootConfig<T>(
	token: string,
	fetchConfig: (token: string, signal: AbortSignal) => Promise<T>
): Promise<T> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 15000);
	try {
		return await fetchConfig(token, controller.signal);
	} finally {
		clearTimeout(timeout);
	}
}

type BootOptions = {
	configToken: string | null;
	storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
	location: Pick<Location, 'pathname' | 'search' | 'hash'>;
	isDisposed: () => boolean;
	loadConfig: (token: string) => Promise<unknown>;
	accept: (user: BootSessionUser, token: string, config: unknown) => void;
	reauth: () => void;
	redirect: (url: string) => Promise<unknown>;
};

// The root layout waits for this before mounting its slot. "retry" is a closed gate,
// not an anonymous session: preserve the return URL and credential for a manual retry.
export async function restoreBootSession(options: BootOptions): Promise<'ready' | 'retry'> {
	const { storage, location, isDisposed } = options;
	const checked = storage.getItem('token');
	if (checked !== options.configToken || isDisposed()) return 'retry';
	const optional = location.pathname === '/auth' || isPublicSharePath(location.pathname);
	const redirect = () =>
		options.redirect(
			'/auth?redirect=' + encodeURIComponent(shareSignInReturn(location))
		);
	if (!checked) {
		if (!optional) await redirect();
		return 'ready';
	}
	const stillCurrent = () => !isDisposed() && storage.getItem('token') === checked;
	const result = await readBootSession(checked);
	if (!stillCurrent()) return 'retry';
	if (result.state === 'unauthorized') {
		storage.removeItem('token');
		if (!optional) {
			options.reauth();
			await redirect();
		}
		return 'ready';
	}
	if (result.state !== 'verified') return optional ? 'ready' : 'retry';
	const token = result.session.token ?? checked;
	const config = await options.loadConfig(token).catch(() => null);
	if (!stillCurrent()) return 'retry';
	if (result.session.token) storage.setItem('token', token);
	options.accept(result.session, token, config);
	return 'ready';
}
