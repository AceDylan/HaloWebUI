import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const sourceRoot = resolve('static');
const targetRoot = resolve('backend/open_webui/static');
const enablePyodide = process.env.ENABLE_PYODIDE === 'true';

const shouldCopyFile = async (sourcePath, targetPath) => {
	try {
		const [sourceStat, targetStat] = await Promise.all([stat(sourcePath), stat(targetPath)]);

		if (!targetStat.isFile()) {
			return true;
		}

		if (sourceStat.size !== targetStat.size) {
			return true;
		}

		const [source, target] = await Promise.all([readFile(sourcePath), readFile(targetPath)]);
		return !source.equals(target);
	} catch {
		return true;
	}
};

const syncFile = async (sourcePath, targetPath) => {
	if (await shouldCopyFile(sourcePath, targetPath)) {
		await cp(sourcePath, targetPath, { force: true });
	}
};

const syncDir = async (sourceDir, targetDir, options = {}) => {
	const { isRoot = false, skip = new Set(), mirror = false } = options;
	await mkdir(targetDir, { recursive: true });

	const entries = await readdir(sourceDir, { withFileTypes: true });
	for (const entry of entries) {
		if (isRoot && skip.has(entry.name)) {
			continue;
		}

		const sourcePath = resolve(sourceDir, entry.name);
		const targetPath = resolve(targetDir, entry.name);

		if (entry.isDirectory()) {
			await syncDir(sourcePath, targetPath, { mirror });
			continue;
		}

		if (entry.isFile()) {
			await syncFile(sourcePath, targetPath);
		}
	}
	if (mirror) {
		const names = new Set(entries.map((entry) => entry.name));
		for (const name of await readdir(targetDir)) {
			if (!names.has(name)) await rm(resolve(targetDir, name), { recursive: true, force: true });
		}
	}
};

const syncStatic = async () => {
	// The backend serves its tracked emoji and font collection standalone.
	await syncDir(resolve(targetRoot, 'assets'), resolve(sourceRoot, 'assets'), { mirror: true });
	await syncDir(sourceRoot, targetRoot, { isRoot: true, skip: new Set(['static', 'assets']) });
	await syncDir(resolve(sourceRoot, 'static'), targetRoot);
	if (!enablePyodide) {
		await rm(resolve(targetRoot, 'pyodide'), { recursive: true, force: true });
	}
};

// ── SVG color analysis helpers (shared by model-icons & connection-avatars) ──

const isHexMono = (hex) => {
	const h = hex.replace(/^#/, '');
	const expand = (ch) => ch + ch;
	let r, g, b;
	if (h.length === 3 || h.length === 4) {
		r = parseInt(expand(h[0]), 16);
		g = parseInt(expand(h[1]), 16);
		b = parseInt(expand(h[2]), 16);
	} else if (h.length === 6 || h.length === 8) {
		r = parseInt(h.slice(0, 2), 16);
		g = parseInt(h.slice(2, 4), 16);
		b = parseInt(h.slice(4, 6), 16);
	} else {
		return false;
	}
	return Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && r === g && g === b;
};

const isRgbMono = (value) => {
	const m = value.replace(/\s+/g, '').match(/^(rgba?|hsla?)\(([^)]+)\)$/);
	if (!m) return false;
	if (m[1].startsWith('hsl')) return false;
	const parts = m[2].split(',').slice(0, 3);
	if (parts.length !== 3) return false;
	const nums = parts.map((p) => (p.endsWith('%') ? NaN : Number(p)));
	if (nums.some((n) => !Number.isFinite(n))) return false;
	const [r, g, b] = nums;
	return r === g && g === b;
};

const ALLOWED_NAMED = new Set(['black', 'white', 'currentcolor', 'none', 'transparent']);

/** Returns true if the SVG content has explicit non-monochrome colors. */
const svgHasExplicitColor = (lower) => {
	// Gradients / url fills → multi-color
	if (
		lower.includes('lineargradient') ||
		lower.includes('radialgradient') ||
		lower.includes('stop-color') ||
		lower.includes('fill="url(') ||
		lower.includes("fill='url(") ||
		lower.includes('stroke="url(') ||
		lower.includes("stroke='url(")
	)
		return true;

	for (const m of lower.matchAll(/#([0-9a-f]{3,8})/g)) {
		if (!isHexMono(`#${m[1]}`)) return true;
	}
	for (const m of lower.matchAll(/\b(?:rgba?|hsla?)\([^)]+\)/g)) {
		if (!isRgbMono(m[0])) return true;
	}

	const extractValues = (re) => [...lower.matchAll(re)].map((m) => (m[1] ?? '').trim());
	const attrValues = extractValues(/\b(?:fill|stroke)=['"]([^'"]+)['"]/g);
	const styleValues = extractValues(/\b(?:fill|stroke)\s*:\s*([^;]+);/g);

	for (const raw of [...attrValues, ...styleValues]) {
		if (!raw) continue;
		if (raw.startsWith('url(')) return true;
		if (raw.startsWith('#')) {
			if (!isHexMono(raw)) return true;
			continue;
		}
		if (raw.startsWith('rgb') || raw.startsWith('hsl')) {
			if (!isRgbMono(raw)) return true;
			continue;
		}
		if (/^[a-z]+$/.test(raw) && !ALLOWED_NAMED.has(raw)) return true;
	}
	return false;
};

/** Scan a directory for monochrome SVGs that should be inverted in dark mode. */
const findInvertCandidates = async (dir, files) => {
	const candidates = [];
	for (const filename of files) {
		if (!filename.toLowerCase().endsWith('.svg')) continue;
		if (/-color\.svg$/i.test(filename)) continue;
		const content = await readFile(resolve(dir, filename), 'utf8').catch(() => '');
		if (!content) continue;
		if (svgHasExplicitColor(content.toLowerCase())) continue;
		candidates.push(filename);
	}
	return candidates;
};

try {
	await syncStatic();

	// Keep the model icon list in sync with the on-disk folder, so new icons work without manual TS edits.
	// This runs as part of `npm run dev/build` via `npm run sync:static`.
	const modelIconsDir = resolve(sourceRoot, 'static/model-icons');
	const manifestPath = resolve('src/lib/utils/model-icons.manifest.ts');
	try {
		const entries = await readdir(modelIconsDir, { withFileTypes: true });
		const files = entries
			.filter((e) => e.isFile() && !e.name.includes(':'))
			.map((e) => e.name)
			.sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));

		const invertCandidates = await findInvertCandidates(modelIconsDir, files);

		// Content hash per icon, appended as ?v= to its URL: the files are served with a one-day
		// max-age under a fixed name, so a redrawn icon would otherwise stay cached (and the PWA
		// worker re-caches it through the same HTTP cache). Unchanged icons keep their URL.
		const versions = {};
		for (const filename of files) {
			const content = await readFile(resolve(modelIconsDir, filename));
			versions[filename] = createHash('sha256').update(content).digest('hex').slice(0, 10);
		}

		const next =
			`export const MODEL_ICON_FILES = ${JSON.stringify(files, null, '\t')} as const;\n` +
			`\n` +
			`export const DARK_MODE_INVERT_ICONS = new Set(${JSON.stringify(
				invertCandidates,
				null,
				'\t'
			)}) as ReadonlySet<string>;\n` +
			`\n` +
			`export const MODEL_ICON_VERSIONS: Readonly<Record<string, string>> = ${JSON.stringify(
				versions,
				null,
				'\t'
			)};\n`;
		const prev = await readFile(manifestPath, 'utf8').catch(() => null);

		if (prev !== next) {
			await writeFile(manifestPath, next, 'utf8');
		}
	} catch (error) {
		// If the folder doesn't exist yet, skip manifest generation.
	}

	// Generate connection-avatars manifest (same pattern as model-icons, with dark-mode invert set).
	const connAvatarsDir = resolve(sourceRoot, 'static/connection-avatars');
	const connManifestPath = resolve('src/lib/utils/connection-avatars.manifest.ts');
	try {
		const entries = await readdir(connAvatarsDir, { withFileTypes: true });
		const files = entries
			.filter((e) => e.isFile() && !e.name.includes(':'))
			.map((e) => e.name)
			.sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));

		const invertCandidates = await findInvertCandidates(connAvatarsDir, files);

		const next =
			`export const CONNECTION_AVATAR_FILES = ${JSON.stringify(files, null, '\t')} as const;\n` +
			`\n` +
			`export const DARK_MODE_INVERT_CONN_AVATARS = new Set(${JSON.stringify(
				invertCandidates,
				null,
				'\t'
			)}) as ReadonlySet<string>;\n`;
		const prev = await readFile(connManifestPath, 'utf8').catch(() => null);

		if (prev !== next) {
			await writeFile(connManifestPath, next, 'utf8');
		}
	} catch (error) {
		// If the folder doesn't exist yet, skip manifest generation.
	}
} catch (error) {
	console.error('[sync-static] Failed to sync static assets.', error);
	process.exit(1);
}
