import { describe, expect, it } from 'vitest';

import { hasUploadingFiles, waitForUploads } from './send-after-upload';

describe('send after upload', () => {
	it('sees uploading files only', () => {
		expect(hasUploadingFiles([])).toBe(false);
		expect(hasUploadingFiles(null)).toBe(false);
		expect(hasUploadingFiles([{ status: 'uploaded' }, { status: 'failed' }])).toBe(false);
		expect(hasUploadingFiles([{ status: 'uploaded' }, { status: 'uploading' }])).toBe(true);
	});

	it('is ready once every upload settles', async () => {
		const files = [{ status: 'uploading' }];
		setTimeout(() => (files[0].status = 'uploaded'), 20);
		await expect(
			waitForUploads(
				() => files,
				() => false,
				{ intervalMs: 5 }
			)
		).resolves.toBe('ready');
	});

	it('is ready when the uploading file is removed', async () => {
		let files: { status: string }[] = [{ status: 'uploading' }];
		setTimeout(() => (files = []), 20);
		await expect(
			waitForUploads(
				() => files,
				() => false,
				{ intervalMs: 5 }
			)
		).resolves.toBe('ready');
	});

	it('stops when cancelled or when the cap is reached', async () => {
		const files = [{ status: 'uploading' }];
		let cancelled = false;
		setTimeout(() => (cancelled = true), 20);
		await expect(
			waitForUploads(
				() => files,
				() => cancelled,
				{ intervalMs: 5 }
			)
		).resolves.toBe('cancelled');
		await expect(
			waitForUploads(
				() => files,
				() => false,
				{ intervalMs: 5, timeoutMs: 20 }
			)
		).resolves.toBe('timeout');
	});
});
