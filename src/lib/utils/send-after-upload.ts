/**
 * Sending while attachments upload: the message waits for its files, then goes out.
 * Uploads end as 'uploaded', 'failed' or by being removed; the cap only guards
 * against an item that never settles.
 */

export type UploadWaitResult = 'ready' | 'cancelled' | 'timeout';

export const UPLOAD_WAIT_TIMEOUT_MS = 10 * 60 * 1000;

export const hasUploadingFiles = (files: any[] | null | undefined): boolean =>
	Array.isArray(files) && files.some((file) => file?.status === 'uploading');

export const waitForUploads = async (
	getFiles: () => any[] | null | undefined,
	isCancelled: () => boolean,
	{ intervalMs = 250, timeoutMs = UPLOAD_WAIT_TIMEOUT_MS } = {}
): Promise<UploadWaitResult> => {
	const deadline = Date.now() + timeoutMs;
	while (true) {
		if (isCancelled()) return 'cancelled';
		if (!hasUploadingFiles(getFiles())) return 'ready';
		if (Date.now() >= deadline) return 'timeout';
		await new Promise((resolve) => setTimeout(resolve, intervalMs));
	}
};
