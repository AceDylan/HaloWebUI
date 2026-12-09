// Mounts the 两步验证 block: off → 开启 shows the QR code and the key, the password and a
// code turn it on and the recovery codes are shown once; a wrong code says so.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	status: { enabled: false, recovery_codes_left: 0 },
	enableTotp: vi.fn(),
	disableTotp: vi.fn(),
	renewTotpRecoveryCodes: vi.fn()
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));

vi.mock('svelte-sonner', () => ({ toast }));
vi.mock('$lib/apis/auths', () => ({
	getTotpStatus: vi.fn(async () => api.status),
	startTotpSetup: vi.fn(async () => ({
		secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
		otpauth_url: 'otpauth://totp/HaloWebUI%3Ame?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'
	})),
	enableTotp: api.enableTotp,
	disableTotp: api.disableTotp,
	renewTotpRecoveryCodes: api.renewTotpRecoveryCodes
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async <T>(probe: () => T | null | undefined | false, label: string) => {
	const started = Date.now();
	for (;;) {
		const value = probe();
		if (value) return value as T;
		if (Date.now() - started > 5000) throw new Error(`timed out waiting for ${label}`);
		await sleep(10);
	}
};
const button = (text: string) =>
	Array.from(document.body.querySelectorAll('button')).find(
		(b) => b.textContent?.trim() === text
	) as HTMLButtonElement;
const type = (input: HTMLInputElement, value: string) => {
	input.value = value;
	input.dispatchEvent(new Event('input'));
};

let TwoStepSignIn: typeof import('./TwoStepSignIn.svelte').default;
let app: InstanceType<typeof TwoStepSignIn> | undefined;

beforeAll(async () => {
	TwoStepSignIn = (await import('./TwoStepSignIn.svelte')).default;
});

const mount = async () => {
	const { writable } = await import('svelte/store');
	const i18n = writable({
		t: (key: string, o?: { count?: number }) => (o?.count !== undefined ? `${key}:${o.count}` : key)
	});
	const target = document.createElement('div');
	document.body.appendChild(target);
	app = new TwoStepSignIn({ target, context: new Map<string, unknown>([['i18n', i18n]]) });
};

afterEach(() => {
	app?.$destroy();
	document.body.innerHTML = '';
	vi.clearAllMocks();
	api.status = { enabled: false, recovery_codes_left: 0 };
});

describe('TwoStepSignIn', () => {
	it('turns on with the password and a code, then shows the recovery codes once', async () => {
		await mount();
		await waitFor(() => button('Turn on'), 'turn-on button');
		button('Turn on').click();

		await waitFor(() => document.body.querySelector('img[src^="data:image/svg+xml"]'), 'QR code');
		expect(document.body.textContent).toContain('JBSW Y3DP EHPK 3PXP');
		const appLink = Array.from(document.body.querySelectorAll('a')).find((a) =>
			a.getAttribute('href')?.startsWith('otpauth://')
		);
		expect(appLink).toBeTruthy();

		api.enableTotp.mockResolvedValueOnce({ recovery_codes: ['abcde-fghij', 'kmnpq-rstuv'] });
		api.status = { enabled: true, recovery_codes_left: 2 };
		const [password, code] = Array.from(
			document.body.querySelectorAll('form input')
		) as HTMLInputElement[];
		type(password, 'secret-pass');
		type(code, '123456');
		document.body.querySelector('form')!.dispatchEvent(new Event('submit'));

		await waitFor(() => document.body.textContent?.includes('abcde-fghij'), 'recovery codes');
		expect(api.enableTotp).toHaveBeenCalledWith(undefined, 'secret-pass', '123456');
		await waitFor(() => button('Turn off'), 'turn-off button');
		expect(document.body.textContent).toContain('{{count}} recovery codes left.:2');
	});

	it('says so when the code is wrong and keeps the form open', async () => {
		api.status = { enabled: true, recovery_codes_left: 8 };
		await mount();
		await waitFor(() => button('Turn off'), 'turn-off button');
		button('Turn off').click();
		await waitFor(() => document.body.querySelector('form'), 'form');

		api.disableTotp.mockRejectedValueOnce('TOTP_INVALID');
		const [password, code] = Array.from(
			document.body.querySelectorAll('form input')
		) as HTMLInputElement[];
		type(password, 'secret-pass');
		type(code, '000000');
		document.body.querySelector('form')!.dispatchEvent(new Event('submit'));

		await waitFor(() => toast.error.mock.calls.length > 0, 'error toast');
		expect(toast.error.mock.calls[0][0]).toBe(
			'That code is wrong or already used. Wait for the next one and try again.'
		);
		expect(document.body.querySelector('form')).toBeTruthy();
	});
});
