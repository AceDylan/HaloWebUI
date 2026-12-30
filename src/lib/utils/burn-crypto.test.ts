import { describe, expect, it } from 'vitest';
import { MAX_TEXT_BYTES, parseFragment, seal, unseal } from './burn-crypto';

describe('burn-crypto', () => {
	it('opens with the link alone, and what the server gets does not contain the text or the key', async () => {
		const text = 'API_KEY=sk-测试-😀\nline 2';
		const { fragment, ...sealed } = await seal(text);
		const key = parseFragment('#' + fragment)!;
		expect(key.locked).toBe(false);
		expect(sealed.iv).toMatch(/^[A-Za-z0-9_-]{16}$/);
		expect(sealed.ciphertext).toMatch(/^[A-Za-z0-9_-]+$/);
		expect(JSON.stringify(sealed)).not.toContain(key.secret);
		expect(await unseal(sealed, key.secret)).toBe(text);
	});

	it('needs the passphrase too when one was set', async () => {
		const { fragment, ...sealed } = await seal('secret', '口令');
		const key = parseFragment(fragment)!;
		expect(key.locked).toBe(true);
		await expect(unseal(sealed, key.secret)).rejects.toThrow();
		await expect(unseal(sealed, key.secret, '错的')).rejects.toThrow();
		expect(await unseal(sealed, key.secret, '口令')).toBe('secret');
	});

	it('refuses another key, and never repeats one', async () => {
		const [a, b] = [await seal('same'), await seal('same')];
		expect(a.fragment).not.toBe(b.fragment);
		expect(a.ciphertext).not.toBe(b.ciphertext);
		await expect(unseal(a, parseFragment(b.fragment)!.secret)).rejects.toThrow();
	});

	it('tells a cut link from a whole one', async () => {
		const { fragment } = await seal('x');
		expect(parseFragment('')).toBeNull();
		expect(parseFragment('#' + fragment.slice(0, -1))).toBeNull();
		expect(parseFragment('#x' + fragment.slice(1))).toBeNull();
	});

	it('keeps the largest text within the server limit', async () => {
		const { ciphertext } = await seal('a'.repeat(MAX_TEXT_BYTES));
		expect(ciphertext.length).toBeLessThanOrEqual(280_000);
	});
});
