import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { HALO_RF_DARK_THEME, HALO_RF_LIGHT_THEME } from './response-html-format';

// The formatted reply's palette has one set of values: halo.css defines it for the page
// (--halo-rf-*), response-html-format.ts holds the same for copied HTML. They must not drift
// (they did: the screen's primary was #2c56f1, a copy got #2563eb), and no other stylesheet
// may define them again.
const palette = (file: string, selector: string) => {
	const out: Record<string, string> = {};
	postcss.parse(readFileSync(file, 'utf8')).walkRules((rule) => {
		if (rule.selector !== selector || rule.parent?.type !== 'root') return;
		rule.walkDecls(/^--halo-rf-/, (decl) => {
			out[decl.prop.slice('--halo-rf-'.length)] = decl.value.replace(/\s+/g, ' ');
		});
	});
	return out;
};

describe('formatted reply palette', () => {
	it('is the same in halo.css and the TS constants, light and dark', () => {
		expect(palette('src/halo.css', ':root')).toEqual(HALO_RF_LIGHT_THEME);
		expect(palette('src/halo.css', '.dark')).toEqual(HALO_RF_DARK_THEME);
	});

	it('is defined nowhere else', () => {
		for (const file of ['src/app.css', 'src/scifi.css', 'src/scifi-cinema.css', 'src/scifi-modes.css']) {
			expect(readFileSync(file, 'utf8'), file).not.toMatch(/--halo-rf-[a-z-]+\s*:/);
		}
	});
});
