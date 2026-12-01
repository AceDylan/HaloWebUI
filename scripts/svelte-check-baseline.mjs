#!/usr/bin/env node
/**
 * svelte-check against a recorded error count: the project carries thousands of old type errors
 * (the i18n store's type, mostly), so a plain `svelte-check` cannot gate anything. This runs it,
 * counts the errors, and fails when there are more than scripts/svelte-check-baseline.json says.
 * Fewer passes and says so; `--update` writes the new, lower count (it never raises it unless
 * `--update --allow-increase` is given on purpose).
 *
 *   npm run check:baseline
 *   npm run check:baseline -- --update
 *
 * Heavy: run it on the home PC (pc-repo) or in CI, not on the 6 GB server.
 * Exit 0: not more errors than the baseline. Exit 1: more. Exit 2: could not run.
 */
import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASELINE = new URL('./svelte-check-baseline.json', import.meta.url);
const args = process.argv.slice(2);
const update = args.includes('--update');
const allowIncrease = args.includes('--allow-increase');

const run = (cmd, cmdArgs) =>
	spawnSync(cmd, cmdArgs, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, shell: false });

const sync = run('npx', ['svelte-kit', 'sync']);
if (sync.status !== 0) {
	console.error('check:baseline: svelte-kit sync failed\n' + sync.stderr);
	process.exit(2);
}
const started = Date.now();
// Straight into a file: through a pipe, svelte-check's exit cuts off the end of its output (the
// summary line among it) once there are thousands of lines.
const dir = mkdtempSync(join(tmpdir(), 'svelte-check-'));
const outFile = join(dir, 'out.txt');
const fd = openSync(outFile, 'w');
const check = spawnSync('npx', ['svelte-check', '--tsconfig', './tsconfig.json', '--output', 'machine'], {
	stdio: ['ignore', fd, 'pipe'],
	encoding: 'utf8',
	maxBuffer: 64 * 1024 * 1024
});
closeSync(fd);
const output = readFileSync(outFile, 'utf8');
rmSync(dir, { recursive: true, force: true });
const done = /COMPLETED\s+(\d+)\s+FILES\s+(\d+)\s+ERRORS\s+(\d+)\s+WARNINGS/.exec(output);
if (!done) {
	console.error(
		`check:baseline: svelte-check did not finish (status ${check.status}${check.error ? `, ${check.error.message}` : ''})\n` +
			`${output.slice(-1000)}\n${(check.stderr ?? '').slice(-2000)}`
	);
	process.exit(2);
}
const [, files, errors, warnings] = done.map(Number);
const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
const seconds = Math.round((Date.now() - started) / 1000);
console.log(
	`check:baseline: ${errors} errors, ${warnings} warnings in ${files} files (${seconds}s); baseline ${baseline.errors} errors.`
);

// the files with the most errors, to start from
const perFile = new Map();
for (const line of output.split('\n')) {
	const m = /^\d+\s+ERROR\s+"([^"]+)"/.exec(line);
	if (m) perFile.set(m[1], (perFile.get(m[1]) ?? 0) + 1);
}

if (update && (errors < baseline.errors || allowIncrease)) {
	writeFileSync(BASELINE, JSON.stringify({ ...baseline, errors, recordedAt: new Date().toISOString().slice(0, 10) }, null, '\t') + '\n');
	console.log(`check:baseline: baseline set to ${errors}.`);
	process.exit(0);
}
if (errors > baseline.errors) {
	console.log(`check:baseline: ${errors - baseline.errors} more error(s) than the baseline. Errors per file (top 15):`);
	for (const [file, n] of [...perFile].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${n}\t${file}`);
	process.exit(1);
}
if (errors < baseline.errors) {
	console.log(`check:baseline: ${baseline.errors - errors} fewer than the baseline — lower it: npm run check:baseline -- --update`);
}
