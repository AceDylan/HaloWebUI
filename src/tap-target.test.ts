/**
 * .halo-tap-target (halo.css) gives a small key a 40px tap area on touch screens: an invisible
 * ::after, positioned absolutely around the key. The key has to be positioned itself; otherwise
 * the ::after takes the size of whatever positioned ancestor it finds. The dialog header's close
 * key was not (2026-12-01 to 12-02): on a phone the close area covered the whole dialog, and a tap
 * on a tab, the search field or a row closed it. This reads every .svelte under src/ and fails on
 * a halo-tap-target key that is neither given a position utility nor a class whose rule in a
 * stylesheet under src/ sets one.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss, { type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const POSITION = /^(relative|absolute|fixed|sticky)$/;

const files = (dir: string): string[] =>
	readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? files(path) : [path];
	});

/** Classes a stylesheet rule of their own (`.name { position: relative }`) positions. */
const positionedClasses = (): Set<string> => {
	const classes = new Set<string>();
	for (const sheet of files(SRC).filter((file) => file.endsWith('.css'))) {
		postcss.parse(readFileSync(sheet, 'utf8')).walkDecls('position', (decl) => {
			if (!POSITION.test(decl.value.trim())) return;
			for (const selector of (decl.parent as Rule).selectors ?? []) {
				const name = selector.trim().match(/^\.([\w-]+)$/)?.[1];
				if (name) classes.add(name);
			}
		});
	}
	return classes;
};

describe('.halo-tap-target', () => {
	it('is only put on keys that are positioned themselves', () => {
		const positioned = positionedClasses();
		const loose: string[] = [];
		for (const file of files(SRC).filter((name) => name.endsWith('.svelte'))) {
			for (const match of readFileSync(file, 'utf8').matchAll(
				/class="([^"]*\bhalo-tap-target\b[^"]*)"/g
			)) {
				const names = match[1].split(/[\s{}'"?:]+/);
				if (names.some((name) => POSITION.test(name) || positioned.has(name))) continue;
				loose.push(`${relative(SRC, file)}: ${match[1]}`);
			}
		}
		expect(loose).toEqual([]);
	});
});
