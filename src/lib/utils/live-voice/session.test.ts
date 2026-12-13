import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	HEARTBEAT_MS,
	LiveVoiceSession,
	RECONNECT_DELAYS_MS,
	STALE_SOCKET_MS,
	type LiveServerEvent,
	type LiveStatus
} from './session';

class FakeSocket {
	static CONNECTING = 0;
	static OPEN = 1;
	static CLOSING = 2;
	static CLOSED = 3;
	static all: FakeSocket[] = [];
	readyState = FakeSocket.CONNECTING;
	binaryType = '';
	sent: Record<string, unknown>[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: unknown }) => void) | null = null;
	onclose: ((event: { code: number }) => void) | null = null;
	onerror: (() => void) | null = null;
	constructor(public url: string) {
		FakeSocket.all.push(this);
	}
	send(data: string) {
		this.sent.push(JSON.parse(data));
	}
	close() {
		this.readyState = FakeSocket.CLOSED;
	}
	accept() {
		this.readyState = FakeSocket.OPEN;
		this.onopen?.();
	}
	message(event: Record<string, unknown>) {
		this.onmessage?.({ data: JSON.stringify(event) });
	}
	drop(code = 1006) {
		this.readyState = FakeSocket.CLOSED;
		this.onclose?.({ code });
	}
}

const last = () => FakeSocket.all[FakeSocket.all.length - 1];

describe('LiveVoiceSession connection', () => {
	let statuses: LiveStatus[];
	let events: LiveServerEvent[];
	let ended: string[];
	let session: LiveVoiceSession;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal('WebSocket', FakeSocket);
		FakeSocket.all = [];
		statuses = [];
		events = [];
		ended = [];
		session = new LiveVoiceSession(
			'ws://test/api/v1/live/ws',
			{ token: 'tok', chat_id: null, context: [] },
			{
				onStatus: (status) => statuses.push(status),
				onEvent: (event) => events.push(event),
				onLevel: () => undefined,
				onEnded: (reason) => ended.push(reason)
			}
		);
		// open() 还要麦克风和音频；这里只测连接部分。
		(session as unknown as { connect: () => void }).connect();
	});

	afterEach(() => {
		session.hangUp();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	const connectAndReady = () => {
		last().accept();
		last().message({ type: 'ready', model: 'm', resume_id: 'rid-1' });
	};

	it('resumes the same call after an unexpected disconnect', () => {
		connectAndReady();
		expect(FakeSocket.all[0].sent[0]).toEqual({ type: 'start', token: 'tok', chat_id: null, context: [] });
		expect(statuses.at(-1)).toBe('listening');

		session.setChatId('chat-9');
		FakeSocket.all[0].drop();
		expect(statuses.at(-1)).toBe('reconnecting');
		expect(ended).toEqual([]);
		// 断线期间按的批准先存着
		session.send({ type: 'approval', ref: 'r1', choice: 'deny' });
		// 过时的画面帧不补发
		session.send({ type: 'video', data: 'frame' });

		vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
		expect(FakeSocket.all).toHaveLength(2);
		last().accept();
		expect(last().sent[0]).toEqual({
			type: 'start',
			token: 'tok',
			chat_id: 'chat-9',
			context: [],
			resume: 'rid-1'
		});
		last().message({ type: 'resumed' });
		expect(statuses.at(-1)).toBe('listening');
		expect(last().sent).toContainEqual({ type: 'approval', ref: 'r1', choice: 'deny' });
		expect(last().sent.some((payload) => payload.type === 'video')).toBe(false);
		expect(ended).toEqual([]);
	});

	it('ends instead of retrying when it never got through or the call is gone', () => {
		last().drop();
		expect(ended).toEqual(['连接已断开']);
	});

	it('stops retrying when the server says the call is over', () => {
		connectAndReady();
		FakeSocket.all[0].drop();
		vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
		last().accept();
		last().message({ type: 'error', message: '这次通话已经结束了（断线太久），可以重新开始' });
		last().drop(4410);
		expect(ended).toEqual(['这次通话已经结束了（断线太久），可以重新开始']);
	});

	it('gives up after the last retry', () => {
		connectAndReady();
		for (const delay of RECONNECT_DELAYS_MS) {
			last().drop();
			vi.advanceTimersByTime(delay);
		}
		last().drop();
		expect(ended).toHaveLength(1);
		expect(ended[0]).toContain('网络断开太久');
	});

	it('pings every 15 seconds, hides pongs, and replaces a silent socket', () => {
		connectAndReady();
		vi.advanceTimersByTime(HEARTBEAT_MS);
		expect(FakeSocket.all[0].sent).toContainEqual({ type: 'ping' });
		FakeSocket.all[0].message({ type: 'pong' });
		expect(events.some((event) => event.type === 'pong')).toBe(false);

		// 半开的连接：什么都收不到，也不报关闭
		vi.advanceTimersByTime(STALE_SOCKET_MS + HEARTBEAT_MS);
		expect(statuses.at(-1)).toBe('reconnecting');
		vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
		expect(FakeSocket.all).toHaveLength(2);
		expect(ended).toEqual([]);
	});

	it('retries a reconnect that hangs while connecting', () => {
		connectAndReady();
		FakeSocket.all[0].drop();
		vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
		expect(FakeSocket.all).toHaveLength(2);
		vi.advanceTimersByTime(10_000 + RECONNECT_DELAYS_MS[1]);
		expect(FakeSocket.all).toHaveLength(3);
	});
});
