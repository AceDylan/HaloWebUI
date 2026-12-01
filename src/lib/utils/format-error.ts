/**
 * Any error as a sentence a person can read: the API helpers throw the server's `detail` (a
 * string, or for a validation error a list of { loc, msg }), some code throws Error, some a
 * payload with `message` / `error` nested a level or two. `${error}` turned the objects into
 * "[object Object]" in toasts. Strings come back as they are.
 */
const FIELDS = ['detail', 'message', 'msg', 'error', 'error_description', 'description', 'reason'];
const MAX = 400;

const clip = (text: string) => (text.length > MAX ? `${text.slice(0, MAX - 1)}…` : text);

const read = (error: unknown, depth: number): string => {
	if (error === null || error === undefined) return '';
	if (typeof error === 'string') return error;
	if (typeof error === 'number' || typeof error === 'boolean' || typeof error === 'bigint') {
		return String(error);
	}
	if (depth > 4) return '';
	if (Array.isArray(error)) {
		return error
			.map((item) => read(item, depth + 1))
			.filter((text) => text.trim())
			.join('; ');
	}
	if (error instanceof Error && error.message) return error.message;
	if (typeof error === 'object') {
		const value = error as Record<string, unknown>;
		// FastAPI validation item: { loc: ['body', 'name'], msg: 'field required' }
		if (Array.isArray(value.loc) && typeof value.msg === 'string') {
			const where = value.loc.filter((part) => part !== 'body').join('.');
			return where ? `${where}: ${value.msg}` : value.msg;
		}
		for (const field of FIELDS) {
			const text = read(value[field], depth + 1);
			if (text.trim()) return text;
		}
		if (error instanceof Error) return error.name;
		try {
			const json = JSON.stringify(error);
			return json && json !== '{}' ? json : '';
		} catch {
			return '';
		}
	}
	return '';
};

export const formatError = (error: unknown, fallback = '出错了，请稍后再试'): string => {
	if (typeof error === 'string') return error.trim() ? error : fallback;
	const text = read(error, 0);
	return text.trim() ? clip(text) : fallback;
};
