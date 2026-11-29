import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

it('repairs newer, same-size stale copies in both static serving paths', () => {
	const cwd = mkdtempSync(join(tmpdir(), 'halo-static-'));
	try {
		const backend = join(cwd, 'backend/open_webui/static');
		mkdirSync(join(backend, 'assets'), { recursive: true });
		mkdirSync(join(cwd, 'static/assets'), { recursive: true });
		mkdirSync(join(cwd, 'static/static'));
		for (const [source, target] of [
			[join(cwd, 'static/static/icon'), join(backend, 'icon')],
			[join(backend, 'assets/font'), join(cwd, 'static/assets/font')]
		]) {
			writeFileSync(source, 'new');
			writeFileSync(target, 'old');
			utimesSync(source, 10, 10);
			utimesSync(target, 20, 20);
		}
		execFileSync(process.execPath, [resolve('scripts/sync-static.js')], { cwd });
		expect(readFileSync(join(backend, 'icon'), 'utf8')).toBe('new');
		expect(readFileSync(join(cwd, 'static/assets/font'), 'utf8')).toBe('new');
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});
