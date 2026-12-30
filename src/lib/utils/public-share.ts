/**
 * Links made for people without an account: a shared chat (`/s/<id>`, that one conversation) and
 * a 阅后即焚 note (`/burn/<id>`). The sign-in redirect skips them.
 */
export const isPublicSharePath = (pathname: string | null | undefined): boolean =>
	/^\/(s|burn)\/[^/]+\/?$/.test(String(pathname ?? ''));
