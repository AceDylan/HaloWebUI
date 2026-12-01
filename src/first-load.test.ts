/**
 * What a page load of the chat must not carry (2026-12 audit: 6.8 MB of JS, 2 MB gzipped, on the
 * home page). Follows the static imports — not `import()` — from the root layout, the (app)
 * layout and the chat pages, the way the bundler decides what loads with the page, and fails
 * when one of the heavy parts is back in that set. They load when needed instead
 * (lib/utils/lazy-load.ts, katex-loader.ts, chat-assistants.ts).
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('.', import.meta.url));

const PAGES = {
	root: ['routes/+layout.svelte', 'hooks.client.ts'],
	app: ['routes/(app)/+layout.svelte'],
	chat: ['routes/(app)/+page.svelte', 'routes/(app)/c/[id]/+page.svelte']
};

/** Source files (relative to src/) and packages that load on demand only. */
const HEAVY_FILES = [
	'lib/data/agents-zh.json',
	'lib/emoji-shortcodes.json',
	'lib/utils/onedrive-file-picker.ts',
	'lib/utils/google-drive-picker.ts',
	'lib/components/common/CodeEditor.svelte',
	'lib/components/chat/AssistantPickerModal.svelte',
	'lib/components/chat/Overview.svelte',
	'lib/components/ChangelogModal.svelte',
	'lib/components/layout/Sidebar/ArchivedChatsModal.svelte',
	'lib/components/layout/Sidebar/HermesSessionsModal.svelte',
	'lib/components/layout/Sidebar/TaskInboxModal.svelte',
	'lib/components/layout/Sidebar/OfficialQuotasModal.svelte',
	'lib/components/layout/Sidebar/ChatHistoryModal.svelte',
	'lib/components/layout/Sidebar/BookmarksModal.svelte',
	'lib/components/layout/Sidebar/ChannelModal.svelte'
];
const HEAVY_PACKAGES = [
	/^@azure\/msal-browser/,
	/^katex(\/|$)/,
	/^codemirror(\/|$)/,
	/^@codemirror\//,
	/^@lezer\//,
	/^@xyflow\/svelte/,
	/^svelte-confetti/,
	/^yaml$/
];

const scriptOf = (file: string, text: string) =>
	file.endsWith('.svelte')
		? [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')
		: text;
const withoutComments = (code: string) =>
	code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

/** The specifiers a module imports statically (type-only imports and `import()` excluded). */
export const staticImports = (file: string, text: string): string[] => {
	const code = withoutComments(scriptOf(file, text));
	const out: string[] = [];
	for (const m of code.matchAll(/\bimport\s+(type\s+)?[\w*{}\s,$]+?\s+from\s*['"]([^'"]+)['"]/g)) {
		if (!m[1]) out.push(m[2]);
	}
	for (const m of code.matchAll(/\bimport\s*['"]([^'"]+)['"]/g)) out.push(m[1]);
	for (const m of code.matchAll(/\bexport\s+(type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g)) {
		if (!m[1]) out.push(m[2]);
	}
	return out;
};

const fileAt = (path: string) => {
	for (const candidate of [path, `${path}.ts`, `${path}.js`, `${path}.svelte`, join(path, 'index.ts'), join(path, 'index.js')]) {
		if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
	}
	return null;
};
const resolveImport = (from: string, specifier: string): string | null => {
	const spec = specifier.replace(/\?.*$/, '');
	if (spec.startsWith('$lib')) return fileAt(join(SRC, 'lib', spec.slice(4)));
	if (spec.startsWith('.')) return fileAt(resolve(dirname(from), spec));
	return `pkg:${spec}`;
};

/** Everything that loads with these entries, each with the chain that brings it in. */
const closure = (entries: string[]) => {
	const via = new Map<string, string | null>();
	const queue = entries.map((entry) => join(SRC, entry));
	queue.forEach((entry) => via.set(entry, null));
	while (queue.length) {
		const file = queue.shift()!;
		if (file.startsWith('pkg:') || !/\.(ts|js|svelte)$/.test(file)) continue;
		for (const specifier of staticImports(file, readFileSync(file, 'utf8'))) {
			const target = resolveImport(file, specifier);
			if (!target || via.has(target)) continue;
			via.set(target, file);
			queue.push(target);
		}
	}
	const name = (node: string) => (node.startsWith('pkg:') ? node : relative(SRC, node));
	const chain = (node: string) => {
		const steps: string[] = [];
		for (let at: string | null = node; at; at = via.get(at) ?? null) steps.unshift(name(at));
		return steps.join(' → ');
	};
	return { has: (node: string) => via.has(node), nodes: [...via.keys()].map(name), chain };
};

const heavyIn = (entries: string[]) => {
	const set = closure(entries);
	const files = HEAVY_FILES.filter((file) => set.has(join(SRC, file))).map((file) => set.chain(join(SRC, file)));
	const packages = set.nodes
		.filter((node) => node.startsWith('pkg:') && HEAVY_PACKAGES.some((re) => re.test(node.slice(4))))
		.map((node) => set.chain(node));
	return { set, heavy: [...files, ...packages] };
};

describe('first load of the chat', () => {
	it('reads static imports, not import() or type-only ones', () => {
		const code = `<script lang="ts">
			import A from './A.svelte';
			import type { B } from './B';
			import {
				c,
				type D
			} from '$lib/c';
			import './side-effect.css';
			export * from './re-export';
			// import Hidden from './commented.svelte';
			const later = () => import('./Lazy.svelte');
		</script>`;
		expect(staticImports('X.svelte', code)).toEqual(['./A.svelte', '$lib/c', './side-effect.css', './re-export']);
	});

	it('does not carry the heavy parts in the root or (app) layout or the chat page', () => {
		for (const [page, entries] of Object.entries(PAGES)) {
			const { heavy } = heavyIn([...PAGES.root, ...(page === 'root' ? [] : PAGES.app), ...(page === 'chat' ? entries : [])]);
			expect(heavy, `${page}: load these on demand (lib/utils/lazy-load.ts)`).toEqual([]);
		}
	});

	it('keeps the reply renderer out of the (app) layout (the sidebar folders only need Collapsible)', () => {
		const { set } = heavyIn([...PAGES.root, ...PAGES.app]);
		expect(set.has(join(SRC, 'lib/components/chat/Messages/Markdown.svelte'))).toBe(false);
	});

	it('does see the pages it checks (the walk is not empty)', () => {
		const { set } = heavyIn([...PAGES.root, ...PAGES.app, ...PAGES.chat]);
		for (const file of ['lib/components/chat/Chat.svelte', 'lib/components/layout/Sidebar.svelte', 'lib/components/chat/Messages/Markdown.svelte']) {
			expect(set.has(join(SRC, file)), file).toBe(true);
		}
		// and it would notice a heavy part: the tool editor page still imports CodeMirror itself
		const editor = closure(['lib/components/workspace/Tools/ToolkitEditor.svelte']);
		expect(editor.has(join(SRC, 'lib/components/common/CodeEditor.svelte'))).toBe(true);
		expect(editor.nodes).toContain('pkg:codemirror');
	});
});
