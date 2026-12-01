import { describe, expect, it } from 'vitest';
import {
	classifyClientError,
	clientErrorSignature,
	createNoticeGate,
	type ClientErrorInput
} from './client-errors';

const ORIGIN = 'https://halo.example.com';
const named = (name: string, message: string, stack = `${name}: ${message}\n    at x (${ORIGIN}/_app/a.js:1:2)`) =>
	Object.assign(new Error(message), { name, stack });
const kind = (input: ClientErrorInput) => classifyClientError(input, ORIGIN);

describe('classifyClientError', () => {
	it('owns up to an Error thrown by the page (a broken $: statement)', () => {
		const error = new TypeError("Cannot read properties of undefined (reading 'id')");
		expect(kind({ error, source: 'rejection' })).toBe('error');
		expect(
			kind({ error, source: 'error', message: `Uncaught ${error}`, filename: `${ORIGIN}/_app/immutable/chunks/x.js` })
		).toBe('error');
	});

	it('stays quiet about cancelled requests, network drops and blocked APIs', () => {
		expect(kind({ error: new DOMException('The user aborted a request.', 'AbortError'), source: 'rejection' })).toBe('ignore');
		expect(kind({ error: named('CanceledError', 'canceled'), source: 'rejection' })).toBe('ignore');
		expect(kind({ error: Object.assign(new Error('x'), { code: 'ERR_CANCELED' }), source: 'rejection' })).toBe('ignore');
		expect(kind({ error: new Error('signal is aborted without reason'), source: 'rejection' })).toBe('ignore');
		expect(kind({ error: new TypeError('Failed to fetch'), source: 'rejection' })).toBe('ignore');
		expect(kind({ error: new TypeError('NetworkError when attempting to fetch resource.'), source: 'rejection' })).toBe('ignore');
		expect(kind({ error: new TypeError('Load failed'), source: 'rejection' })).toBe('ignore');
		expect(kind({ error: named('NotAllowedError', "play() failed because the user didn't interact"), source: 'rejection' })).toBe('ignore');
		expect(kind({ error: named('TimeoutError', 'signal timed out'), source: 'rejection' })).toBe('ignore');
	});

	it('ignores what the API layer rejects with (strings, payloads) and empty rejections', () => {
		expect(kind({ error: 'Not authenticated', source: 'rejection' })).toBe('ignore');
		expect(kind({ error: { detail: 'Model not found' }, source: 'rejection' })).toBe('ignore');
		expect(kind({ error: undefined, source: 'rejection' })).toBe('ignore');
	});

	it('ignores ResizeObserver noise, cross-origin "Script error." and other people\'s scripts', () => {
		expect(kind({ error: null, message: 'ResizeObserver loop completed with undelivered notifications.', source: 'error' })).toBe('ignore');
		expect(kind({ error: null, message: 'ResizeObserver loop limit exceeded', source: 'error' })).toBe('ignore');
		expect(kind({ error: null, message: 'Script error.', filename: '', source: 'error' })).toBe('ignore');
		expect(
			kind({ error: new Error('boom'), message: 'Uncaught Error: boom', filename: 'chrome-extension://abc/content.js', source: 'error' })
		).toBe('ignore');
		expect(
			kind({ error: new Error('boom'), message: 'Uncaught Error: boom', filename: 'https://cdn.example.net/widget.js', source: 'error' })
		).toBe('ignore');
		const fromExtension = named('TypeError', 'x is null', 'TypeError: x is null\n    at f (chrome-extension://abc/inject.js:3:9)');
		expect(kind({ error: fromExtension, source: 'rejection' })).toBe('ignore');
		expect(kind({ error: named('Error', 'y', 'Error: y\n@webkit-masked-url://hidden/:1:2'), source: 'rejection' })).toBe('ignore');
	});

	it('asks for a reload into the new version when a chunk is gone after a deploy', () => {
		const chrome = new TypeError(`Failed to fetch dynamically imported module: ${ORIGIN}/_app/immutable/nodes/3.abc.js`);
		expect(kind({ error: chrome, source: 'rejection' })).toBe('update');
		expect(kind({ error: new TypeError('error loading dynamically imported module'), source: 'rejection' })).toBe('update');
		expect(kind({ error: new TypeError('Importing a module script failed.'), source: 'rejection' })).toBe('update');
		expect(kind({ error: new Error('Unable to preload CSS for /_app/immutable/assets/x.css'), source: 'preload' })).toBe('update');
		expect(kind({ error: undefined, source: 'preload' })).toBe('update');
		// a route whose code could not load: the error page shows, and so does the reload offer
		expect(kind({ error: chrome, source: 'route' })).toBe('update');
	});

	it('leaves a failed route to its error page', () => {
		expect(kind({ error: new Error('load failed hard'), source: 'route' })).toBe('ignore');
	});
});

describe('clientErrorSignature', () => {
	it('is the same for the same mistake and differs between mistakes', () => {
		const a = () => named('TypeError', 'a is undefined');
		expect(clientErrorSignature({ error: a(), source: 'rejection' })).toBe(
			clientErrorSignature({ error: a(), source: 'rejection' })
		);
		expect(clientErrorSignature({ error: a(), source: 'rejection' })).not.toBe(
			clientErrorSignature({ error: named('TypeError', 'b is undefined'), source: 'rejection' })
		);
	});
});

describe('createNoticeGate', () => {
	it('says an error once, then holds off for the cooldown, and never repeats the same one', () => {
		const gate = createNoticeGate({ cooldownMs: 1000 });
		expect(gate.admit('ignore', 'x', 0)).toBe(false);
		expect(gate.admit('error', 'a', 0)).toBe(true);
		expect(gate.admit('error', 'a', 10)).toBe(false);
		expect(gate.admit('error', 'b', 500)).toBe(false); // within the cooldown
		expect(gate.admit('error', 'b', 5000)).toBe(false); // already seen while held off
		expect(gate.admit('error', 'a', 5000)).toBe(false); // the same mistake never twice
		expect(gate.admit('error', 'c', 5000)).toBe(true);
	});

	it('offers the new version once; after it, errors keep quiet', () => {
		const gate = createNoticeGate({ cooldownMs: 0 });
		expect(gate.admit('update', 'u', 0)).toBe(true);
		expect(gate.admit('update', 'u2', 1)).toBe(false);
		expect(gate.admit('error', 'a', 2)).toBe(false);
	});
});
