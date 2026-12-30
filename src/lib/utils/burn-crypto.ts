// 阅后即焚: encryption in the browser. The server gets { iv, ciphertext }; the secret travels in the
// link's `#` part, which browsers never send. With a passphrase the AES key is derived from both,
// so neither the link nor the passphrase opens it alone.

export type Sealed = { iv: string; ciphertext: string };

/** Fits the server's limit (utils/burn_notes.py MAX_CIPHERTEXT_CHARS) once encrypted and encoded. */
export const MAX_TEXT_BYTES = 200_000;
const PBKDF2_ROUNDS = 600_000;

const encode = (bytes: Uint8Array): string => {
	let binary = '';
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const decode = (text: string) =>
	Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

const aesKey = async (secret: Uint8Array, passphrase: string): Promise<CryptoKey> => {
	if (!passphrase) {
		return crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']);
	}
	const base = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(passphrase),
		'PBKDF2',
		false,
		['deriveKey']
	);
	return crypto.subtle.deriveKey(
		{ name: 'PBKDF2', hash: 'SHA-256', salt: secret, iterations: PBKDF2_ROUNDS },
		base,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt']
	);
};

export const textBytes = (text: string): number => new TextEncoder().encode(text).length;

/** The encrypted text, and the link's fragment (without `#`): `k…`, or `p…` when a passphrase is needed. */
export const seal = async (
	text: string,
	passphrase = ''
): Promise<Sealed & { fragment: string }> => {
	const secret = crypto.getRandomValues(new Uint8Array(32));
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const sealed = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv },
		await aesKey(secret, passphrase),
		new TextEncoder().encode(text)
	);
	return {
		iv: encode(iv),
		ciphertext: encode(new Uint8Array(sealed)),
		fragment: (passphrase ? 'p' : 'k') + encode(secret)
	};
};

/** The fragment of a whole link, or null when a chat app cut it or left it out. */
export const parseFragment = (hash: string): { secret: string; locked: boolean } | null => {
	const found = /^#?([kp])([A-Za-z0-9_-]{43})$/.exec(hash);
	return found ? { secret: found[2], locked: found[1] === 'p' } : null;
};

/** The text; throws when the secret or the passphrase is wrong. */
export const unseal = async (sealed: Sealed, secret: string, passphrase = ''): Promise<string> =>
	new TextDecoder().decode(
		await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: decode(sealed.iv) },
			await aesKey(decode(secret), passphrase),
			decode(sealed.ciphertext)
		)
	);
