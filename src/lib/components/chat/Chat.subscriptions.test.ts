import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// `/` ↔ `/c/<id>` destroys Chat and builds a new one. A store subscription it never undoes keeps
// the old instance — its whole history — reachable for as long as the tab is open, and the
// Bookmark Hub hides its frame instead of closing it. Every subscribe must be kept and undone
// when Chat is destroyed.
const source = readFileSync('src/lib/components/chat/Chat.svelte', 'utf8');
const script = source.slice(source.indexOf('<script'), source.indexOf('</script>'));
const onDestroyBody = (() => {
	const start = script.indexOf('onDestroy(() => {');
	let depth = 0;
	for (let i = script.indexOf('{', start); i < script.length; i += 1) {
		if (script[i] === '{') depth += 1;
		if (script[i] === '}' && --depth === 0) return script.slice(start, i);
	}
	return '';
})();

describe('Chat store subscriptions', () => {
	it('keeps every subscription and undoes it on destroy', () => {
		const calls = [...script.matchAll(/(^|\n)([^\n]*)\b[\w$]+\.subscribe\(/g)];
		expect(calls.length).toBeGreaterThan(0);
		for (const call of calls) {
			const kept = /([\w$]+)\s*=\s*$/.exec(call[2])?.[1];
			expect(kept, `not kept: ${call[2].trim()}`).toBeTruthy();
			expect(onDestroyBody, `${kept} is not undone in onDestroy`).toContain(`${kept}?.()`);
		}
	});

	it('undoes what the async mount sets up after the component is already gone', () => {
		expect(onDestroyBody).toContain('chatDestroyed = true');
		expect(script).toMatch(/if \(chatDestroyed\) \{[\s\S]*?showControlsUnsubscriber\?\.\(\);/);
	});
});
