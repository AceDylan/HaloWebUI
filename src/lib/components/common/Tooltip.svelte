<script lang="ts">
	import DOMPurify from 'dompurify';

	import { onDestroy } from 'svelte';

	import tippy from 'tippy.js';

	export let placement = 'top';
	export let content = `I'm a tooltip!`;
	export let touch = true;
	export let className = 'flex';
	export let theme = '';
	export let offset = [0, 4];
	export let allowHTML = true;
	export let tippyOptions = {};

	let tooltipElement;
	let tooltipInstance;

	// Lazy: only create tippy on first hover, not on mount.
	// A finger's tap also fires pointerenter: shown at once, the tip would then stay on screen until
	// the next tap elsewhere (the 发送 key's tip covering the box). On touch it shows on a long press
	// instead, and goes when the finger lifts.
	function initTooltip(event?: PointerEvent | FocusEvent) {
		if (tooltipInstance || !tooltipElement || !content) return;
		const byTouch =
			(event as PointerEvent | undefined)?.pointerType === 'touch' ||
			(typeof window !== 'undefined' && !!window.matchMedia?.('(hover: none)').matches);
		tooltipInstance = tippy(tooltipElement, {
			content: DOMPurify.sanitize(content),
			placement,
			allowHTML,
			touch: touch && byTouch ? ['hold', 500] : touch,
			...(theme !== '' ? { theme } : { theme: 'dark' }),
			arrow: false,
			offset,
			appendTo: () => document.body,
			zIndex: 11001,
			showOnCreate: !byTouch,
			...tippyOptions
		});
	}

	// Only update content if instance already exists (created by hover)
	$: if (tooltipInstance) {
		if (content) {
			tooltipInstance.setContent(DOMPurify.sanitize(content));
		} else {
			tooltipInstance.destroy();
			tooltipInstance = null;
		}
	}

	onDestroy(() => {
		if (tooltipInstance) {
			tooltipInstance.destroy();
		}
	});
</script>

<div
	bind:this={tooltipElement}
	on:pointerenter={initTooltip}
	on:focusin={initTooltip}
	aria-label={content}
	class={className}
>
	<slot />
</div>
