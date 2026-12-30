// JSON 与编码.

/** Re-indents JSON without reading its numbers: JSON.parse would round a 19-digit id. */
const reprint = (text: string, indent: string): string => {
	let out = '';
	let depth = 0;
	const line = () => (indent ? '\n' + indent.repeat(depth) : '');
	for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g)) {
		if (token === '{' || token === '[') {
			depth++;
			out += token + line();
		} else if (token === '}' || token === ']') {
			depth--;
			const open = token === '}' ? '{' : '[';
			const bare = out.trimEnd();
			out = bare.endsWith(open) && !/"$/.test(bare) ? bare + token : out + line() + token;
		} else if (token === ',') out += token + line();
		else if (token === ':') out += indent ? ': ' : ':';
		else out += token;
	}
	return out;
};

export type JsonProblem = { message: string; line: number; column: number; excerpt: string };
export class JsonError extends Error {
	constructor(public problem: JsonProblem) {
		super(problem.message);
	}
}

/** Where JSON stops being JSON. Browsers word it differently and some give no position. */
export const jsonErrorAt = (text: string): { at: number; message: string } | null => {
	let i = 0;
	const fail = (message: string, at = i) => {
		throw { at, message };
	};
	const space = () => {
		while (/[ \t\n\r]/.test(text[i] ?? '')) i++;
	};
	const string = () => {
		const start = i++;
		for (;;) {
			const c = text[i];
			if (c === undefined || c === '\n') fail('这个字符串少了结尾的双引号', start);
			if (c === '"') return void i++;
			if (c < ' ') fail('字符串里有没转义的控制字符');
			if (c === '\\') {
				if (!/^(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/.test(text.slice(i + 1, i + 6)))
					fail('反斜杠后面写得不对');
				i++;
			}
			i++;
		}
	};
	const list = (close: string, item: () => void) => {
		i++;
		space();
		if (text[i] === close) return void i++;
		for (;;) {
			item();
			space();
			if (text[i] === close) return void i++;
			if (text[i] !== ',')
				fail(i >= text.length ? `少了结尾的 ${close}` : `这里少了逗号，或少了 ${close}`);
			i++;
			space();
			if (text[i] === close) fail(`${close} 前面多了一个逗号`);
		}
	};
	const value = (): void => {
		space();
		const c = text[i];
		if (c === undefined) fail('内容到这里就断了');
		if (c === '"') return string();
		if (c === '[') return list(']', value);
		if (c === '{') {
			return list('}', () => {
				space();
				if (text[i] !== '"')
					fail(text[i] === "'" ? '要用双引号，不能用单引号' : '键名要用双引号包起来');
				string();
				space();
				if (text[i] !== ':') fail('键名后面少了冒号');
				i++;
				value();
			});
		}
		const word = text
			.slice(i)
			.match(/^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)(?![\w.+-])/);
		if (!word) {
			fail(
				c === "'" ? '要用双引号，不能用单引号' : c === '/' ? 'JSON 里不能写注释' : '这个值写得不对'
			);
		}
		i += word![0].length;
	};
	try {
		value();
		space();
		if (i < text.length) fail('后面多了内容');
		return null;
	} catch (error) {
		if (error && typeof error === 'object' && 'at' in error)
			return error as { at: number; message: string };
		throw error;
	}
};

export const formatJson = (raw: string, indent = '  '): string => {
	const text = raw.replace(/^\ufeff/, '').trim();
	try {
		JSON.parse(text);
	} catch (error) {
		const found = jsonErrorAt(text);
		const at = found?.at ?? 0;
		const before = text.slice(0, at).split('\n');
		throw new JsonError({
			message: found?.message ?? (error as Error).message,
			line: before.length,
			column: before.at(-1)!.length + 1,
			excerpt: text.slice(Math.max(0, at - 24), at + 24).replace(/\s+/g, ' ')
		});
	}
	return reprint(text, indent);
};

// ---- encodings ----

const utf8 = (text: string) => new TextEncoder().encode(text);
const fromUtf8 = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const binary = (bytes: Uint8Array) => {
	let out = '';
	for (let i = 0; i < bytes.length; i += 8192)
		out += String.fromCharCode(...bytes.subarray(i, i + 8192));
	return out;
};
const fromBase64 = (text: string) => {
	const clean = text
		.replace(/^data:[^,]*,/, '')
		.replace(/\s/g, '')
		.replace(/-/g, '+')
		.replace(/_/g, '/')
		.replace(/=+$/, '');
	if (!/^[A-Za-z0-9+/]*$/.test(clean) || clean.length % 4 === 1)
		throw new Error('这不是完整的 Base64');
	return Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
};

export type Codec = 'base64' | 'url' | 'unicode' | 'html';
export const CODECS: { value: Codec; label: string }[] = [
	{ value: 'base64', label: 'Base64' },
	{ value: 'url', label: 'URL' },
	{ value: 'unicode', label: '\\u 转义' },
	{ value: 'html', label: 'HTML' }
];

export const encode = (text: string, codec: Codec): string => {
	if (codec === 'base64') return btoa(binary(utf8(text)));
	if (codec === 'url') return encodeURIComponent(text);
	if (codec === 'unicode') {
		return text.replace(
			/[^\x20-\x7e\n\r\t]/g,
			(c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
		);
	}
	return text.replace(
		/[&<>"']/g,
		(c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
	);
};

/** Throws what is wrong, in words for the page. */
export const decode = async (text: string, codec: Codec): Promise<string> => {
	if (codec === 'base64') {
		const bytes = fromBase64(text);
		try {
			return fromUtf8(bytes);
		} catch {
			throw new Error('解出来不是文字（可能是图片或加密内容）');
		}
	}
	if (codec === 'url') {
		try {
			return decodeURIComponent(text.replace(/\+/g, ' '));
		} catch {
			throw new Error('% 后面写得不完整，解不开');
		}
	}
	if (codec === 'unicode') {
		return text
			.replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (m, hex) =>
				parseInt(hex, 16) <= 0x10ffff ? String.fromCodePoint(parseInt(hex, 16)) : m
			)
			.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
	}
	return (await import('html-entities')).decode(text);
};

export type Jwt = {
	header: unknown;
	payload: Record<string, unknown> | null;
	times: { label: string; at: number }[];
};
export const decodeJwt = (raw: string): Jwt => {
	const parts = raw
		.trim()
		.replace(/^Bearer\s+/i, '')
		.split('.');
	if (parts.length !== 3) throw new Error('JWT 是用两个点隔开的三段');
	const read = (part: string) => {
		try {
			return JSON.parse(fromUtf8(fromBase64(part)));
		} catch {
			throw new Error('解不开，可能没复制完整');
		}
	};
	const [header, payload] = [read(parts[0]), read(parts[1])];
	const times = (
		[
			['签发', 'iat'],
			['生效', 'nbf'],
			['过期', 'exp']
		] as const
	)
		.filter(([, key]) => typeof payload?.[key] === 'number')
		.map(([label, key]) => ({ label, at: Number(payload?.[key]) * 1000 }));
	return { header, payload, times };
};

export const HASHES = ['SHA-256', 'SHA-1', 'SHA-512'] as const;
export const hashes = async (
	data: Uint8Array | ArrayBuffer
): Promise<{ name: string; hex: string }[]> => {
	if (!globalThis.crypto?.subtle) throw new Error('浏览器只在 https 页面里提供哈希计算');
	return Promise.all(
		HASHES.map(async (name) => ({
			name,
			hex: Array.from(new Uint8Array(await crypto.subtle.digest(name, data as BufferSource)), (b) =>
				b.toString(16).padStart(2, '0')
			).join('')
		}))
	);
};
export const textBytes = utf8;
