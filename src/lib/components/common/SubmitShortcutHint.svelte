<script lang="ts">
	import { onMount } from 'svelte';
	import {
		KEYBOARD_POINTER_QUERY,
		isMacPlatform,
		submitShortcutLabel
	} from '$lib/utils/shortcut-hint';

	/**
	 * 「⌘ ↵ / Ctrl ↵」 beside a submit button, only where there is a mouse or trackpad (and so a
	 * keyboard): touch screens never see it, however wide (a fold's inner screen).
	 */
	export let title = '快捷键提交';

	let show = false;
	let mac = false;

	onMount(() => {
		mac = isMacPlatform(navigator);
		const query = window.matchMedia?.(KEYBOARD_POINTER_QUERY);
		if (!query) return;
		const update = () => (show = query.matches);
		update();
		query.addEventListener?.('change', update);
		return () => query.removeEventListener?.('change', update);
	});
</script>

{#if show}
	<kbd
		class="rounded-md px-1.5 py-0.5 font-mono text-2xs text-gray-400"
		{title}
		data-submit-shortcut>{submitShortcutLabel(mac)}</kbd
	>
{/if}
