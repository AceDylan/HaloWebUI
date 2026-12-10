import { describe, expect, it, vi } from 'vitest';
import { replaceFromDirectory } from './directory-sync';

const file = (name: string, size = 1) => ({ name, size }) as File;
const ops = () => ({
	pick: vi.fn<[], Promise<File[]>>().mockResolvedValue([file('a'), file('b')]),
	maxBytes: 10,
	upload: vi.fn(async (f: File) => ({ id: f.name })),
	release: vi.fn().mockResolvedValue(true),
	publish: vi.fn().mockResolvedValue({ id: 'kb' }),
	stillCurrent: vi.fn(() => true)
});

describe('non-destructive directory sync', () => {
	it('does nothing on cancellation, empty folder, unreadable directory, and empty/oversized file', async () => {
		const o = ops();
		o.pick.mockRejectedValueOnce(new DOMException('cancelled', 'AbortError'));
		await expect(replaceFromDirectory(o)).rejects.toMatchObject({ name: 'AbortError' });
		o.pick.mockResolvedValueOnce([]);
		await expect(replaceFromDirectory(o)).resolves.toBeNull();
		o.pick.mockRejectedValueOnce(new Error('cannot read a file'));
		await expect(replaceFromDirectory(o)).rejects.toThrow();
		for (const size of [0, 20]) {
			o.pick.mockResolvedValueOnce([file('good'), file('bad', size)]);
			await expect(replaceFromDirectory(o)).rejects.toThrow();
		}
		expect(o.upload).not.toHaveBeenCalled();
		expect(o.release).not.toHaveBeenCalled();
		expect(o.publish).not.toHaveBeenCalled();
	});
	it('cleans only fresh standalone uploads when an upload or account check fails', async () => {
		const o = ops();
		o.upload.mockResolvedValueOnce({ id: 'new-a' }).mockRejectedValueOnce(new Error('read failed'));
		await expect(replaceFromDirectory(o)).rejects.toThrow();
		expect(o.release.mock.calls).toEqual([['new-a']]);
		expect(o.publish).not.toHaveBeenCalled();
		o.stillCurrent.mockReturnValueOnce(true).mockReturnValueOnce(false);
		await expect(replaceFromDirectory(o)).rejects.toThrow();
		expect(o.release).toHaveBeenLastCalledWith('a');
		expect(o.publish).not.toHaveBeenCalled();
	});
	it('publishes exactly once with every receipt and never deletes possibly committed files', async () => {
		const o = ops();
		o.publish.mockRejectedValueOnce(new TypeError('lost publish response'));
		await expect(replaceFromDirectory(o)).rejects.toThrow();
		expect(o.publish.mock.calls).toEqual([[['a', 'b']]]);
		expect(o.release).not.toHaveBeenCalled();
		await expect(replaceFromDirectory(o)).resolves.toEqual({ id: 'kb' });
	});
});
