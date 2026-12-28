import { readFileSync } from 'node:fs';
import postcss, { type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

import { ACCENT_KEY, CONTRAST_KEY } from './appearance-accent';
import { SCIFI_KEY } from '$lib/components/scifi/scifi';

const readSrc = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

const haloCss = readSrc('../../halo.css');
const scifiCss = readSrc('../../scifi.css');
const scifiCinemaCss = readSrc('../../scifi-cinema.css');
const scifiInstrumentsCss = readSrc('../../scifi-instruments.css');
const scifiModesCss = readSrc('../../scifi-modes.css');
const starcoreLightCss = readSrc('../../starcore-light.css');
const appHtml = readSrc('../../app.html');
const selectorSvelte = readSrc('../components/chat/ModelSelector/Selector.svelte');
const navbarSvelte = readSrc('../components/chat/Navbar.svelte');
const chatItemSvelte = readSrc('../components/layout/Sidebar/ChatItem.svelte');
const interfacePrefsSvelte = readSrc('../components/settings/InterfacePreferences.svelte');
const hubEmbedTs = readSrc('./hub-embed.ts');

const STARCORE_TOKENS = {
	'--sc-bg': '#F5F6F9',
	'--sc-surface': '#FFFFFF',
	'--sc-text': '#131D33',
	'--sc-muted': '#525E76',
	'--sc-border': '#DFE4ED',
	'--sc-accent': '#1F3F8F',
	'--sc-focus': '#1F3F8F',
	'--sc-gold': '#B8924F',
	'--sc-radius-card': '16px',
	'--sc-radius-control': '10px'
} as const;

const STARCORE_SPACING = {
	'--sc-space-1': '4px',
	'--sc-space-2': '8px',
	'--sc-space-3': '12px',
	'--sc-space-4': '16px',
	'--sc-space-5': '24px',
	'--sc-space-6': '32px'
} as const;

const norm = (s: string) => s.replace(/\s+/g, ' ').replace(/"/g, "'").trim();

const collectDecls = (cssText: string, selectorMatch: string | RegExp) => {
	const out: Record<string, string> = {};
	postcss.parse(cssText).walkRules((rule: Rule) => {
		const matched = rule.selectors.some((sel) =>
			typeof selectorMatch === 'string'
				? norm(sel) === norm(selectorMatch)
				: selectorMatch.test(norm(sel))
		);
		if (!matched) return;
		rule.walkDecls((decl) => {
			out[decl.prop] = decl.value.trim();
		});
	});
	return out;
};

const findDecl = (cssText: string, selectorMatch: string | RegExp, prop: string) => {
	let found: { value: string; important: boolean } | null = null;
	postcss.parse(cssText).walkRules((rule: Rule) => {
		const matched = rule.selectors.some((sel) =>
			typeof selectorMatch === 'string'
				? norm(sel) === norm(selectorMatch)
				: selectorMatch.test(norm(sel))
		);
		if (!matched) return;
		rule.walkDecls(prop, (decl) => {
			found = { value: decl.value.trim(), important: Boolean(decl.important) };
		});
	});
	return found;
};

const hexToLuminance = (hex: string) => {
	const raw = hex.replace(/^#/, '');
	const parts = [0, 2, 4].map((i) => Number.parseInt(raw.slice(i, i + 2), 16) / 255);
	const [r, g, b] = parts.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrastRatio = (fgHex: string, bgHex: string) => {
	const l1 = hexToLuminance(fgHex);
	const l2 = hexToLuminance(bgHex);
	return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
};

describe('Starcore Light v2 theme contract', () => {
	const lightTokens = collectDecls(haloCss, 'html:not(.dark)');
	const defaultLightTokens = collectDecls(haloCss, 'html:not(.dark):not([data-halo-accent])');
	const presetLightTokens = collectDecls(haloCss, 'html:not(.dark)[data-halo-accent]');
	const darkTokens = collectDecls(haloCss, '.dark');

	it('defines all 10 Starcore Light v2 tokens and spacing scale inside html:not(.dark) without polluting .dark', () => {
		for (const [name, expected] of Object.entries(STARCORE_TOKENS)) {
			expect(lightTokens[name], name).toBe(expected);
			expect(darkTokens[name], `.dark must not override ${name}`).toBeUndefined();
		}
		for (const [name, expected] of Object.entries(STARCORE_SPACING)) {
			expect(lightTokens[name], name).toBe(expected);
		}
		expect(lightTokens['--sc-bg']).toMatch(/^#[0-9A-Fa-f]{6}$/);
		expect(lightTokens['--sc-radius-card']).toMatch(/^\d+px$/);
		expect(lightTokens['--sc-radius-control']).toMatch(/^\d+px$/);
		expect(lightTokens['--frame-bg']).toBe('var(--sc-bg)');
		expect(lightTokens['--surface-base']).toBe('var(--sc-surface)');
		expect(lightTokens['--surface-overlay']).toBe('var(--sc-surface)');
		expect(lightTokens['--surface-border']).toBe('var(--sc-border)');
		expect(lightTokens['--panel-radius']).toBe('var(--sc-radius-card)');
	});

	it('keeps WCAG AA (>= 4.5:1) contrast for primary button, focus, primary text and muted text', () => {
		const bg = lightTokens['--sc-bg'];
		const surface = lightTokens['--sc-surface'];
		const text = lightTokens['--sc-text'];
		const muted = lightTokens['--sc-muted'];
		const accent = lightTokens['--sc-accent'];
		const focus = lightTokens['--sc-focus'];

		// White label on primary sapphire CTA button
		expect(contrastRatio('#FFFFFF', accent)).toBeGreaterThanOrEqual(4.5);
		// Focus/accent against white surface and light canvas
		expect(contrastRatio(focus, surface)).toBeGreaterThanOrEqual(4.5);
		expect(contrastRatio(focus, bg)).toBeGreaterThanOrEqual(4.5);
		// Primary body text against white surface and light canvas
		expect(contrastRatio(text, surface)).toBeGreaterThanOrEqual(4.5);
		expect(contrastRatio(text, bg)).toBeGreaterThanOrEqual(4.5);
		// Muted secondary text against white surface and light canvas
		expect(contrastRatio(muted, surface)).toBeGreaterThanOrEqual(4.5);
		expect(contrastRatio(muted, bg)).toBeGreaterThanOrEqual(4.5);
	});

	it('keeps the light drawing scoped to light, still, and out of text colours', () => {
		postcss.parse(starcoreLightCss).walkRules((rule: Rule) => {
			for (const sel of rule.selectors)
				expect(norm(sel)).toMatch(/^html\.halo-scifi:not\(\.dark\) /);
			rule.walkDecls((decl) => {
				expect(decl.value, `${rule.selector} ${decl.prop}`).not.toMatch(/\binfinite\b/);
				if (decl.prop === 'color') expect(decl.value).not.toContain('--sc-gold');
			});
		});
	});

	it('gives every mode the one accent in light and leaves the dark hues alone', () => {
		const modes = collectDecls(
			starcoreLightCss,
			'html.halo-scifi:not(.dark) :is([data-wb-kind], [data-sc-kind], [data-halo-mode])'
		);
		expect(modes['--sc-hue']).toBe('var(--tm-accent, 223 64% 34%)');
		const body = collectDecls(starcoreLightCss, 'html.halo-scifi:not(.dark) body');
		for (const scale of ['cyan', 'sky', 'indigo'])
			for (const step of [50, 100, 200, 300, 400, 500, 600, 700, 800, 900])
				expect(body[`--color-${scale}-${step}`]).toBe(`var(--color-primary-${step})`);
		const teamsCss = readSrc('../components/teams/teams.css');
		expect(teamsCss).toMatch(
			/\.dark :is\(\[data-wb-kind='answer'\][^{]+\{\s*--sc-hue: 32 100% 64%/
		);
	});

	it('leaves no Starcore Light v1 indigo behind', () => {
		const v1 = /#(?:4338ca|3730a3|6366f1|818cf8|f5f7fc)\b|\b(?:67 56 202|99 102 241)\b/i;
		for (const css of [
			haloCss,
			scifiCss,
			scifiCinemaCss,
			scifiInstrumentsCss,
			scifiModesCss,
			starcoreLightCss
		])
			expect(css.match(v1)?.[0]).toBeUndefined();
	});

	it('preserves existing theme IDs, storage keys and Hub theme compatibility without overwriting user choices', () => {
		expect(interfacePrefsSvelte).toContain("type ThemePreference = 'light' | 'dark' | 'system'");
		expect(appHtml).toContain('localStorage.theme');
		expect(appHtml).toContain(`'${SCIFI_KEY}'`);
		expect(appHtml).toContain(`'${ACCENT_KEY}'`);
		expect(appHtml).toContain(`'${CONTRAST_KEY}'`);
		expect(hubEmbedTs).toContain('halowebui.hubTheme');
		expect(appHtml).toContain('#ffffff');
	});

	it('routes primary controls through --halo-action and --halo-focus so accent presets still take effect', () => {
		expect(lightTokens['--halo-action']).toBe('var(--sc-accent)');
		expect(defaultLightTokens['--halo-focus']).toBe('var(--sc-focus)');
		expect(defaultLightTokens['--color-primary-600']).toBe('#1f3f8f');
		// Under a non-default preset, --halo-action maps to the preset's 600 step (not hardcoded sapphire)
		expect(presetLightTokens['--halo-action']).toBe('var(--color-primary-600)');
		expect(presetLightTokens['--halo-action']).not.toBe('#1F3F8F');
		expect(presetLightTokens['--halo-action']).not.toBe('var(--sc-accent)');

		// Light sci-fi focus only pins --sc-focus when no accent preset is active
		const scifiDefaultFocus = collectDecls(
			scifiInstrumentsCss,
			'html.halo-scifi:not(.dark):not([data-halo-accent])'
		);
		expect(scifiDefaultFocus['--halo-focus']).toBe('var(--sc-focus)');

		// Primary CTA buttons use var(--halo-action) with white text
		const primaryButtonDecls = collectDecls(haloCss, 'html:not(.dark) .halo-button--primary');
		expect(primaryButtonDecls['background-color']).toBe('var(--halo-action)');
		expect(primaryButtonDecls['color']).toBe('#ffffff');

		const workspacePrimaryDecls = collectDecls(
			haloCss,
			'html:not(.dark) .workspace-primary-button'
		);
		expect(workspacePrimaryDecls['background-color']).toBe('var(--halo-action)');
		expect(workspacePrimaryDecls['color']).toBe('#ffffff');

		const newChatDecls = collectDecls(haloCss, 'html:not(.dark) #sidebar #sidebar-new-chat-button');
		expect(newChatDecls['background-color']).toBe('var(--halo-action)');
		expect(newChatDecls['color']).toBe('#ffffff');

		const editPrimaryDecls = collectDecls(
			haloCss,
			'html:not(.dark) .halo-edit-key.halo-edit-key--primary'
		);
		expect(editPrimaryDecls['background-color']).toBe('var(--halo-action)');
		expect(editPrimaryDecls['color']).toBe('#ffffff');

		const scifiModesPrimary = collectDecls(
			scifiModesCss,
			/^html\.halo-scifi:not\(\.dark\) :is\(\[data-teams-ui\] \.tm-btn-primary[^)]*\)$/
		);
		expect(scifiModesPrimary['background']).toBe('var(--halo-action)');
		expect(scifiModesPrimary['color']).toBe('#ffffff');
		const scifiModesPrimaryAfter = collectDecls(
			scifiModesCss,
			/^html\.halo-scifi:not\(\.dark\) :is\(\[data-teams-ui\] \.tm-btn-primary[^)]*\)::after$/
		);
		expect(scifiModesPrimaryAfter['content']).toBe('none');

		// .halo-send indigo rule must exclude [disabled]
		const enabledSendDecls = collectDecls(haloCss, 'html:not(.dark) .halo-send:not([disabled])');
		expect(enabledSendDecls['background-color']).toBe('var(--halo-action)');
		expect(enabledSendDecls['color']).toBe('#ffffff');

		const disabledSendDecls = collectDecls(haloCss, 'html:not(.dark) .halo-send[disabled]');
		expect(disabledSendDecls['background-color']).toBeDefined();
		expect(disabledSendDecls['background-color']).not.toContain('--halo-action');
		expect(disabledSendDecls['background-color']).not.toContain('4338ca');
	});

	it('removes idle rotating border on light composers, gives model trigger an inset 2px focus outline, and keeps dark chat rows untouched', () => {
		const idleComposerAfter = collectDecls(
			scifiCss,
			'html.halo-scifi:not(.dark) :is(.halo-composer, [data-scifi-conduit]):not([data-halo-live])::after'
		);
		expect(idleComposerAfter['content']).toBe('none');

		const triggerOutline = findDecl(
			haloCss,
			'html:not(.dark) .halo-model-trigger:focus-visible',
			'outline'
		);
		expect(triggerOutline).toEqual({ value: '2px solid var(--halo-focus)', important: false });
		const triggerOutlineOffset = findDecl(
			haloCss,
			'html:not(.dark) .halo-model-trigger:focus-visible',
			'outline-offset'
		);
		expect(triggerOutlineOffset).toEqual({ value: '-2px', important: true });
		expect(selectorSvelte).not.toContain('focus-visible:outline-hidden');
		expect(selectorSvelte).not.toContain('focus-visible:ring-0');

		// Light navbar bottom border lives in unlayered component CSS so it beats .glass { border: none }
		const navbarStyle = navbarSvelte.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
		const navbarLightDecls = collectDecls(navbarStyle, ':global(html:not(.dark)) .halo-navbar');
		expect(navbarLightDecls['border-bottom']).toBe('1px solid var(--surface-border)');
		expect(navbarSvelte).not.toContain('glass border-b');

		// Desktop active/selected chat items reserve room for always-visible ••• actions without shrinking touch padding
		const chatItemStyle = chatItemSvelte.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
		expect(chatItemStyle).toContain('@media not all and (hover: none) and (pointer: coarse)');
		expect(chatItemStyle).toContain(".chat-item-link[aria-current='page']");
		expect(chatItemStyle).toContain(".chat-item-link[data-halo-chat-selected='true']");
		expect(chatItemStyle).toContain('padding-inline-end: 2.75rem');
		expect(chatItemStyle).toContain('padding-inline-end: 3.5rem');

		// Light long-reply fade merges cleanly with --sc-surface
		const showMoreLight = collectDecls(
			scifiInstrumentsCss,
			'html.halo-scifi:not(.dark) [data-halo-show-more]'
		);
		expect(showMoreLight['background-image']).toContain('var(--sc-surface)');

		// Dark sci-fi sidebar rules exclude .chat-item-link so neither flat rows nor card .shadow-sm change
		const darkSidebarScifi = collectDecls(
			scifiCss,
			"html.halo-scifi.dark #sidebar a[aria-current='page']:not(.halo-mode-tile, .chat-item-link)"
		);
		expect(darkSidebarScifi['box-shadow']).toContain('--scifi-cyan');
		// ...and .halo-mode-tile: without it this row rule outranks the tile's own active style in scifi-cinema.css
		expect(scifiCss).not.toContain(
			"html.halo-scifi.dark #sidebar a[aria-current='page']:not(.chat-item-link)"
		);
		const darkActiveTile = collectDecls(
			scifiCinemaCss,
			'html.halo-scifi.dark #sidebar .halo-mode-tile.is-active'
		);
		expect(darkActiveTile['background']).toContain('to top');
		expect(darkActiveTile['box-shadow']).toContain('inset 0 -2px 0 var(--scifi-cyan)');
		expect(scifiCss).not.toContain(
			"html.halo-scifi.dark #sidebar a.chat-item-link[aria-current='page']"
		);

		const darkSidebarCinema = collectDecls(
			scifiCinemaCss,
			"html.halo-scifi.dark :is(#sidebar a[aria-current='page']:not(.halo-mode-tile, .chat-item-link), .halo-nav-row[aria-current='page'])"
		);
		expect(darkSidebarCinema['box-shadow']).toContain('--scifi-cyan');
		expect(scifiCinemaCss).not.toContain(
			"html.halo-scifi.dark #sidebar a.chat-item-link[aria-current='page']"
		);

		// Light sci-fi active row rule excludes mode tiles and inline teams button so their own styles stay intact
		const lightSidebarScifi = collectDecls(
			scifiCss,
			"html.halo-scifi:not(.dark) #sidebar a[aria-current='page']:not(.halo-mode-tile, .halo-teams-inline)"
		);
		expect(lightSidebarScifi['box-shadow']).toContain('inset 3px 0 0 var(--halo-action)');

		// High contrast rules still appear after the Starcore Light token block so hc can deepen borders
		const scIdx = haloCss.indexOf('--sc-border: #DFE4ED;');
		const hcIdx = haloCss.indexOf('html.halo-hc:not(.dark)');
		expect(scIdx).toBeGreaterThan(-1);
		expect(hcIdx).toBeGreaterThan(scIdx);
	});
});
