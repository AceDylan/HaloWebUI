import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The chat page's per-chat state (composer toggles, drafts) goes through lib/utils/storage.ts:
// writes that never throw inside `$:` statements, kept to the most recent chats, the draft
// written after a pause in typing and flushed whenever the page is hidden or Chat goes.
const source = readFileSync('src/lib/components/chat/Chat.svelte', 'utf8');
const script = source.slice(source.indexOf('<script'), source.indexOf('</script>'));

describe('Chat storage', () => {
	it('writes per-chat state only through storage.ts', () => {
		for (const raw of script.matchAll(/localStorage\.(setItem|removeItem)\(([^,)]*)/g)) {
			// the one direct write left is the image memory, inside its own try
			expect(raw[2].trim()).toBe('CHAT_IMAGE_MEMORY_KEY');
		}
		expect(script).not.toMatch(/storage\.(setItem|removeItem)\(/);
	});

	it('flushes the pending draft when the page is hidden or closes, and when Chat goes', () => {
		expect(script).toContain("window.addEventListener('pagehide', flushStoredComposerOnPageHide)");
		expect(script).toMatch(
			/const flushStoredComposerOnPageHide = \(\) => flushStoredComposer\(\{\s*keepalive:\s*true\s*\}\);/
		);
		expect(script).toContain("document.addEventListener('visibilitychange', flushStoredComposerWhenHidden)");
		const destroy = script.slice(script.indexOf('onDestroy(() => {'));
		expect(destroy.slice(0, 1500)).toContain('flushStoredComposer();');
		// a draft is flushed before it is read back
		expect(script).toMatch(/const readChatInputState = [^]*?chatInputStore\.flush\(\);/);
	});
});
