/**
 * AGENTS.md: an endless animation the browser has to paint again every frame (a conic gradient
 * turned through an @property angle, background-position, box-shadow, stroke-dashoffset, a
 * filter…) stops on touch screens, in narrow windows and when motion is reduced:
 *   (prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse)
 * This reads every stylesheet under src/ (the .css files and each .svelte's <style>) and fails
 * on one that is not gated, in either of the two ways the app does it:
 *   - it only runs inside a fine-pointer desktop query (starcore.css: hover/pointer fine,
 *     prefers-reduced-motion: no-preference, min-width ≥ 768px), or
 *   - for each of its selectors, rules under those conditions stop it (animation: none, an
 *     animation that only moves transform / opacity, or display: none): motion-gate.css for
 *     the global sheets, the component's own <style> otherwise.
 * Animations that only move transform / opacity run on the compositor and may stay; so may
 * steps() ones (a few repaints a cycle, not one a frame).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss, { type AtRule, type Declaration, type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const THREE = '(prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse)';
/** The global sheets in the order routes/+layout.svelte imports them (later wins a tie). */
const GLOBAL_ORDER = [
	'tailwind.css',
	'app.css',
	'halo.css',
	'scifi.css',
	'scifi-modes.css',
	'scifi-cinema.css',
	'scifi-instruments.css',
	'halo-orbit.css',
	'starcore-light.css',
	'motion-gate.css'
];
/** Animated properties that do not repaint every frame. */
const CHEAP = new Set(['transform', 'opacity', 'translate', 'rotate', 'scale', 'visibility', 'animation-timing-function']);
/** Tailwind's own keyframes (animate-spin…), not defined under src/. */
const BUILTIN: Record<string, string[]> = {
	spin: ['transform'],
	ping: ['transform', 'opacity'],
	pulse: ['opacity'],
	bounce: ['transform', 'animation-timing-function']
};

type Sheet = { file: string; offset: number; root: postcss.Root; global: boolean };

const walk = (dir: string, out: string[] = []) => {
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) walk(path, out);
		else if (/\.(css|svelte)$/.test(name)) out.push(path);
	}
	return out;
};

const sheets: Sheet[] = [];
for (const path of walk(SRC)) {
	const file = relative(SRC, path);
	const text = readFileSync(path, 'utf8');
	if (path.endsWith('.css')) {
		sheets.push({ file, offset: 0, root: postcss.parse(text, { from: path }), global: true });
		continue;
	}
	for (const match of text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
		const offset = text.slice(0, match.index! + match[0].indexOf('>') + 1).split('\n').length - 1;
		sheets.push({ file, offset, root: postcss.parse(match[1], { from: path }), global: false });
	}
}

/** Splits at top-level commas (not inside parentheses). */
const splitTop = (value: string, by = ','): string[] => {
	const parts: string[] = [];
	let depth = 0;
	let current = '';
	for (const ch of value) {
		if (ch === '(') depth += 1;
		if (ch === ')') depth -= 1;
		if (ch === by && depth === 0) {
			parts.push(current);
			current = '';
		} else current += ch;
	}
	parts.push(current);
	return parts.map((part) => part.trim()).filter(Boolean);
};
const norm = (selector: string) => selector.replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').replace(/"/g, "'").trim();

// keyframes: per sheet (a component's own) and global (plain .css, or -global- in a component)
const globalFrames = new Map<string, Set<string>>();
const localFrames = new Map<Sheet, Map<string, Set<string>>>();
for (const sheet of sheets) {
	const local = new Map<string, Set<string>>();
	sheet.root.walkAtRules(/keyframes$/, (at) => {
		const props = new Set<string>();
		at.walkDecls((decl) => props.add(decl.prop));
		const isGlobal = sheet.global || at.params.startsWith('-global-');
		const name = at.params.replace(/^-global-/, '').trim();
		const target = isGlobal ? globalFrames : local;
		target.set(name, new Set([...(target.get(name) ?? []), ...props]));
	});
	localFrames.set(sheet, local);
}
const framesOf = (sheet: Sheet, name: string) =>
	localFrames.get(sheet)!.get(name) ?? globalFrames.get(name) ?? (BUILTIN[name] ? new Set(BUILTIN[name]) : null);

/** The keyframes of one animation in a shorthand, or null if none is known. */
const nameIn = (sheet: Sheet, part: string) =>
	splitTop(part, ' ').find((token) => framesOf(sheet, token)) ?? null;

/** Does this shorthand part repaint every frame? */
const repaints = (sheet: Sheet, part: string): boolean | 'unknown' => {
	if (/\bsteps?\(|\bstep-(start|end)\b/.test(part)) return false;
	const name = nameIn(sheet, part);
	if (!name) return 'unknown';
	return [...framesOf(sheet, name)!].some((prop) => !CHEAP.has(prop));
};

const mediaOf = (node: postcss.Node): AtRule[] => {
	const out: AtRule[] = [];
	for (let at = node.parent; at && at.type !== 'root'; at = at.parent) {
		if (at.type === 'atrule' && (at as AtRule).name === 'media') out.push(at as AtRule);
	}
	return out;
};
const branches = (params: string) => splitTop(params).map((b) => b.replace(/\s+/g, ' ').toLowerCase());

/** Runs only on fine-pointer desktops with motion allowed. */
const desktopOnly = (params: string) =>
	branches(params).every((b) => {
		const min = Number(/min-width:\s*(\d+)px/.exec(b)?.[1] ?? 0);
		return /prefers-reduced-motion: no-preference/.test(b) && /(pointer: fine|hover: hover)/.test(b) && min >= 768;
	});

/** Which of reduced motion (R), narrow (N), coarse touch (C) a media query applies to as a whole. */
const covers = (params: string): Set<string> => {
	const out = new Set<string>();
	for (const b of branches(params)) {
		if (b === '(prefers-reduced-motion: reduce)') out.add('R');
		const max = /^\(max-width: (\d+)px\)$/.exec(b);
		if (max && Number(max[1]) >= 767) out.add('N');
		if (b === '(hover: none) and (pointer: coarse)' || b === '(pointer: coarse)') out.add('C');
	}
	return out;
};

// --- selector matching: does a stopping rule's selector reach every element of the animated one?
const compounds = (selector: string) => splitTop(selector, ' ');
const simples = (compound: string): string[] => {
	const out: string[] = [];
	let depth = 0;
	let current = '';
	for (let i = 0; i < compound.length; i += 1) {
		const ch = compound[i];
		if (depth === 0 && current && /[.#[:]/.test(ch) && !(ch === ':' && compound[i - 1] === ':')) {
			out.push(current);
			current = '';
		}
		if (ch === '(' || ch === '[') depth += 1;
		if (ch === ')' || ch === ']') depth -= 1;
		current += ch;
	}
	if (current) out.push(current);
	return out;
};
const pseudoElement = (compound: string) => simples(compound).filter((s) => s.startsWith('::')).join('');
const within = (k: string, s: string) => k === '*' || simples(k).every((part) => simples(s).includes(part));
/** BEM: `.block` is an ancestor of `.block__part`. */
const bemAncestor = (k: string, s: string) =>
	simples(k).length === 1 && k.startsWith('.') && simples(s).some((part) => part.startsWith(`${k}__`));
/** Every element (or pseudo-element) `animated` matches, `stopper` matches too. */
const reaches = (stopper: string, animated: string): boolean => {
	if (norm(stopper) === norm(animated)) return true;
	if (/[>+~]/.test(stopper)) return false;
	const k = compounds(norm(stopper));
	const s = compounds(norm(animated));
	const kLast = k.at(-1)!;
	const sLast = s.at(-1)!;
	if (pseudoElement(kLast) !== pseudoElement(sLast)) return false;
	const strip = (c: string) => simples(c).filter((part) => !part.startsWith('::')).join('') || '*';
	if (!within(strip(kLast), strip(sLast))) return false;
	let j = s.length - 2;
	for (let i = k.length - 2; i >= 0; i -= 1) {
		while (j >= 0 && !within(k[i], s[j])) j -= 1;
		if (j >= 0) {
			j -= 1;
			continue;
		}
		if (i === k.length - 2 && bemAncestor(k[i], sLast)) continue;
		return false;
	}
	return true;
};

type Stopper = { sheet: Sheet; line: number; selectors: string[]; important: boolean; covers: Set<string> };
const stoppers: Stopper[] = [];
for (const sheet of sheets) {
	sheet.root.walkDecls((decl) => {
		const rule = decl.parent as Rule;
		if (rule?.type !== 'rule') return;
		const media = mediaOf(decl);
		if (media.length !== 1) return;
		let stops = false;
		if (decl.prop === 'display' && decl.value.trim() === 'none') stops = true;
		if (decl.prop === 'animation' || decl.prop === 'animation-name') {
			stops = splitTop(decl.value).every((part) => part === 'none' || !/infinite/.test(part) || repaints(sheet, part) === false);
		}
		if (!stops) return;
		stoppers.push({
			sheet,
			line: decl.source!.start!.line,
			selectors: splitTop(rule.selector).map(norm),
			important: !!decl.important,
			covers: covers(media[0].params)
		});
	});
}

/** A stopper outranks the animated rule: !important, or the same selector later in the cascade. */
const outranks = (stop: Stopper, sheet: Sheet, line: number, selector: string, important: boolean) => {
	if (important) return false;
	if (stop.important) return true;
	if (!stop.selectors.includes(selector)) return false;
	if (stop.sheet === sheet) return stop.line > line;
	return (
		sheet.global &&
		stop.sheet.global &&
		GLOBAL_ORDER.indexOf(stop.sheet.file) > GLOBAL_ORDER.indexOf(sheet.file) &&
		GLOBAL_ORDER.indexOf(sheet.file) >= 0
	);
};

type Endless = { where: string; selector: string; frames: string; gated: string };
const audit = () => {
	const gated: Endless[] = [];
	const ungated: Endless[] = [];
	const unknown: string[] = [];
	for (const sheet of sheets) {
		sheet.root.walkDecls(/^animation$/, (decl: Declaration) => {
			const rule = decl.parent as Rule;
			if (rule?.type !== 'rule' || !/infinite/.test(decl.value)) return;
			const line = sheet.offset + decl.source!.start!.line;
			const where = `${sheet.file}:${line}`;
			const parts = splitTop(decl.value).filter((part) => /infinite/.test(part));
			const costly = parts.filter((part) => {
				const verdict = repaints(sheet, part);
				if (verdict === 'unknown') unknown.push(`${where} ${part}`);
				return verdict === true;
			});
			if (!costly.length) return;
			const frames = costly
				.map((part) => `${nameIn(sheet, part)}{${[...framesOf(sheet, nameIn(sheet, part)!)!].join(',')}}`)
				.join(' ');
			const media = mediaOf(decl);
			if (media.length && media.every((at) => desktopOnly(at.params))) {
				gated.push({ where, selector: norm(rule.selector), frames, gated: 'desktop-only query' });
				return;
			}
			const missing: string[] = [];
			const via = new Set<string>();
			for (const selector of splitTop(rule.selector).map(norm)) {
				const seen = new Set<string>();
				for (const stop of stoppers) {
					if (!stop.sheet.global && stop.sheet.file !== sheet.file) continue;
					if (!stop.selectors.some((k) => reaches(k, selector))) continue;
					if (!outranks(stop, sheet, decl.source!.start!.line, selector, !!decl.important)) continue;
					stop.covers.forEach((c) => seen.add(c));
					if (stop.covers.size) via.add(`${stop.sheet.file}:${stop.sheet.offset + stop.line}`);
				}
				const lacking = ['R', 'N', 'C'].filter((c) => !seen.has(c));
				if (lacking.length) missing.push(`${selector} [no ${lacking.join('/')}]`);
			}
			const entry = { where, selector: norm(rule.selector), frames, gated: [...via].join(' ') };
			if (missing.length) ungated.push({ ...entry, selector: missing.join(' | ') });
			else gated.push(entry);
		});
	}
	return { gated, ungated, unknown };
};

describe('motion gate (AGENTS.md: no endless repaints on touch screens)', () => {
	const { gated, ungated, unknown } = audit();
	// MOTION_GATE_REPORT=1 npx vitest run src/motion-gate.test.ts: the list of what is gated, how
	if (process.env.MOTION_GATE_REPORT) {
		console.log(gated.map((e) => `${e.where} ${e.selector} ${e.frames} <- ${e.gated}`).join('\n'));
	}

	it('stops every endless repainting animation on touch, narrow and reduced motion', () => {
		expect(
			ungated.map((e) => `${e.where} ${e.selector} ${e.frames}`),
			'Gate these in motion-gate.css (global sheets) or in the component under ' + THREE
		).toEqual([]);
		// the audit does see them: the ones this gate was written for
		const seen = gated.map((e) => e.selector).join('\n');
		for (const selector of [
			'.halo-composer[data-halo-live]::after',
			'.glass-section-dirty',
			'.shimmer',
			'.halo-orbit__current',
			"[data-ring='run'] .tm-avatar-ring"
		]) {
			expect(seen).toContain(selector);
		}
	});

	it('knows the keyframes of every endless animation', () => {
		expect(unknown).toEqual([]);
	});

	it('loads the gate after the sheets it stops, with the three conditions', () => {
		const layout = readFileSync(join(SRC, 'routes/+layout.svelte'), 'utf8');
		const imports = [...layout.matchAll(/import '\.\.\/([\w-]+\.css)';/g)].map((m) => m[1]);
		expect(imports.at(-1)).toBe('motion-gate.css');
		expect(imports).toEqual(GLOBAL_ORDER);
		const gate = readFileSync(join(SRC, 'motion-gate.css'), 'utf8');
		expect(gate).toContain(`@media ${THREE} {`);
	});
});
