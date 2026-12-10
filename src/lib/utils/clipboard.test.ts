import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { copyToClipboard } from './clipboard';

const focus = vi.fn(), select = vi.fn(), remove = vi.fn(), exec = vi.fn();
beforeEach(() => {
	vi.stubGlobal('HTMLElement', class {});
	vi.stubGlobal('document', {
		activeElement: null,
		createElement: () => ({ style: {}, focus, select, remove, value: '' }),
		body: { appendChild: vi.fn() },
		execCommand: exec
	});
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

it.each([true, false])('preserves the legacy copy result %s, also for a partial Clipboard implementation', async result => {
	vi.stubGlobal('navigator', { clipboard: {} });
	exec.mockReturnValue(result);
	expect(await copyToClipboard('abc')).toBe(result);
	expect(exec).toHaveBeenCalledWith('copy');
	expect(remove).toHaveBeenCalledOnce();
});
it('removes temporary text after a thrown legacy copy and returns false', async () => {
	vi.stubGlobal('navigator', {});
	exec.mockImplementation(() => { throw new Error('denied'); });
	expect(await copyToClipboard('abc')).toBe(false);
	expect(remove).toHaveBeenCalledOnce();
});
it('does not report success or attempt to override a rejected modern write', async () => {
	const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce(undefined);
	vi.stubGlobal('navigator', { clipboard: { writeText } });
	expect(await copyToClipboard('abc')).toBe(false);
	expect(await copyToClipboard('abc')).toBe(true);
	expect(exec).not.toHaveBeenCalled();
});
