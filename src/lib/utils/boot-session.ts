import { readBootSession } from '$lib/apis/auths';
import { isPublicSharePath } from './public-share';

type BootOptions = {
	storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
	location: Pick<Location, 'pathname' | 'search' | 'hash'>;
	isDisposed: () => boolean;
	loadConfig: (token: string) => Promise<unknown>;
	accept: (user: Record<string, any>, token: string, config: unknown) => void;
	reauth: () => void;
	redirect: (url: string) => Promise<unknown>;
};

// The root layout waits for this before mounting its slot. "retry" is a closed gate,
// not an anonymous session: preserve the return URL and credential for a manual retry.
export async function restoreBootSession(options: BootOptions): Promise<'ready' | 'retry'> {
	const { storage, location, isDisposed } = options;
	const checked = storage.getItem('token');
	const optional = location.pathname === '/auth' || isPublicSharePath(location.pathname);
	const redirect = () =>
		options.redirect(
			'/auth?redirect=' + encodeURIComponent(location.pathname + location.search + location.hash)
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
