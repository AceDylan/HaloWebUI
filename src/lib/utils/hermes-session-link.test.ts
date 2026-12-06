import { beforeEach, describe, expect, it, vi } from 'vitest';

const importHermesSession = vi.fn();
const getChatById = vi.fn();

vi.mock('$lib/apis/hermes', () => ({ importHermesSession: (...args: unknown[]) => importHermesSession(...args) }));
vi.mock('$lib/apis/chats', () => ({ getChatById: (...args: unknown[]) => getChatById(...args) }));

import { isHermesSessionId, resolveHermesSessionChat } from './hermes-session-link';

const SID = '20261206_203339_a2435e94';

describe('hermes session links (/c/<hermes session id>)', () => {
	beforeEach(() => {
		importHermesSession.mockReset();
		getChatById.mockReset();
	});

	it('tells Hermes session ids from HaloWebUI chat ids', () => {
		expect(isHermesSessionId(SID)).toBe(true);
		expect(isHermesSessionId('59f01dfc-8f9c-48b4-b56e-7132f230df73')).toBe(false);
		expect(isHermesSessionId('cron_abc_20261206_101500')).toBe(false);
		expect(isHermesSessionId(undefined)).toBe(false);
	});

	it('imports a Telegram / QQ conversation opened before it was imported', async () => {
		importHermesSession.mockResolvedValue({ chat_id: SID, created: true });
		getChatById.mockResolvedValue({ id: SID, chat: {} });
		const result = await resolveHermesSessionChat('t', SID, null);
		expect(importHermesSession).toHaveBeenCalledWith('t', SID);
		expect(result).toEqual({ chat: { id: SID, chat: {} }, imported: true });
	});

	it('stays missing when Hermes has no such conversation', async () => {
		importHermesSession.mockRejectedValue('not found');
		expect(await resolveHermesSessionChat('t', SID, null)).toEqual({ chat: null, imported: false });
		expect(getChatById).not.toHaveBeenCalled();
	});

	it('refreshes an imported conversation in the background and shows it at once', async () => {
		importHermesSession.mockReturnValue(new Promise(() => {}));
		const chat = { id: SID, meta: { hermes_session: { source: 'telegram' } } };
		expect(await resolveHermesSessionChat('t', SID, chat)).toEqual({ chat, imported: false });
		expect(importHermesSession).toHaveBeenCalledTimes(1);
	});

	it('leaves ordinary chats alone', async () => {
		const chat = { id: 'x', meta: {} };
		expect(await resolveHermesSessionChat('t', 'x', chat)).toEqual({ chat, imported: false });
		expect(await resolveHermesSessionChat('t', 'missing-uuid', null)).toEqual({ chat: null, imported: false });
		expect(importHermesSession).not.toHaveBeenCalled();
	});
});
