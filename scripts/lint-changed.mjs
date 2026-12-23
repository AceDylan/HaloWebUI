#!/usr/bin/env node
/**
 * ESLint for what a change touches, failing only on problems the change adds.
 *
 * The code base carries many old ESLint problems, so `eslint .` cannot gate anything. This lints
 * each changed front-end file (.ts/.js/.svelte/.cjs/.mjs, committed since the base and in the
 * working tree, new files included) twice: as it is now and as it was at the base, and fails when
 * a file has more problems of a kind (rule + message) than before. Old problems pass; each kind is
 * counted on its own, so fixing one kind does not pay for adding another.
 *
 *   npm run lint:changed                    # against origin/main
 *   npm run lint:changed -- --base HEAD~3   # or any ref (CI: the push's `before` commit)
 *   npm run lint:changed -- --base <sha> --head <sha>   # a commit as it is, not the working tree
 *   LINT_BASE=<sha> npm run lint:changed
 *
 * Exit 0: nothing new. Exit 1: new problems (listed). Exit 2: could not run.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { ESLint } from 'eslint';

const args = process.argv.slice(2);
const baseArg = args.includes('--base') ? args[args.indexOf('--base') + 1] : null;
const base = baseArg || process.env.LINT_BASE || 'origin/main';
// .githooks/pre-push lints the commit being pushed: unfinished edits next to it do not count.
const head = args.includes('--head') ? args[args.indexOf('--head') + 1] : null;
const EXT = /\.(ts|js|svelte|cjs|mjs)$/;

const git = (...gitArgs) =>
	execFileSync('git', gitArgs, {
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
		stdio: ['ignore', 'pipe', 'ignore']
	});

let mergeBase;
try {
	mergeBase = git('merge-base', head ?? 'HEAD', base).trim();
} catch {
	console.error(`lint:changed: cannot find the base "${base}" (fetch it, or pass --base <ref>)`);
	process.exit(2);
}

const changed = new Set(
	[
		...git('diff', '--name-only', '--diff-filter=ACMR', mergeBase, ...(head ? [head] : [])).split(
			'\n'
		),
		...(head ? [] : git('ls-files', '--others', '--exclude-standard').split('\n'))
	]
		.map((file) => file.trim())
		.filter((file) => EXT.test(file) && (head || existsSync(file)))
);

const eslint = new ESLint();
const files = [];
for (const file of changed) {
	if (!(await eslint.isPathIgnored(file))) files.push(file);
}
if (files.length === 0) {
	console.log(`lint:changed: no front-end file changed since ${base} (${mergeBase.slice(0, 8)}).`);
	process.exit(0);
}

const kinds = (messages) => {
	const counts = new Map();
	for (const m of messages) {
		const key = `${m.ruleId ?? 'parse'}|${m.message}`;
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return counts;
};

const textAt = (ref, file) => {
	try {
		return git('show', `${ref}:${file}`);
	} catch {
		return null; // new file
	}
};

let added = 0;
for (const file of files) {
	const [now] = head
		? await eslint.lintText(textAt(head, file), { filePath: file })
		: await eslint.lintFiles([file]);
	const before = textAt(mergeBase, file);
	const was =
		before === null
			? new Map()
			: kinds((await eslint.lintText(before, { filePath: file }))[0].messages);
	const left = new Map(was);
	const fresh = [];
	for (const m of now.messages) {
		const key = `${m.ruleId ?? 'parse'}|${m.message}`;
		const remaining = left.get(key) ?? 0;
		if (remaining > 0) left.set(key, remaining - 1);
		else fresh.push(m);
	}
	for (const m of fresh) {
		const level = m.severity === 2 ? 'error' : 'warning';
		console.log(`${file}:${m.line}:${m.column}  ${level}  ${m.message}  (${m.ruleId ?? 'parse'})`);
	}
	added += fresh.length;
}

if (added > 0) {
	console.log(
		`\nlint:changed: ${added} new problem(s) in ${files.length} changed file(s) since ${base}.`
	);
	process.exit(1);
}
console.log(`lint:changed: ${files.length} changed file(s), no new ESLint problems since ${base}.`);
