<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';

	import Tooltip from '$lib/components/common/Tooltip.svelte';

	export let content = '';
	export let className = '';
	export let textClassName = '';
	export let placement = 'top-start';
	export let theme = '';
	export let touch = true;
	export let allowHTML = false;
	export let tippyOptions = {
		delay: [180, 0],
		duration: [140, 90],
		maxWidth: 360
	};

	let textEl: HTMLElement | null = null;
	let resizeObserver: ResizeObserver | null = null;
	let isOverflowing = false;

	const measureOverflow = () => {
		if (!textEl) {
			isOverflowing = false;
			return;
		}

		isOverflowing =
			textEl.scrollWidth - textEl.clientWidth > 1 || textEl.scrollHeight - textEl.clientHeight > 1;
	};

	// Watching an element reports it once it has been laid out, so with an observer that report
	// is the measurement: reading the sizes straight after mounting forced a layout of the page
	// mid-mount (one per tooltip in a list).
	const observeTextEl = () => {
		if (!resizeObserver || !textEl) return;
		resizeObserver.disconnect();
		resizeObserver.observe(textEl);
	};

	onMount(async () => {
		if (typeof ResizeObserver !== 'undefined') {
			resizeObserver = new ResizeObserver(() => {
				measureOverflow();
			});
			observeTextEl();
		}

		await tick();
		if (!resizeObserver) measureOverflow();
	});

	onDestroy(() => {
		resizeObserver?.disconnect();
	});

	$: if (textEl) {
		content;
		textClassName;
		className;
		tick().then(() => {
			observeTextEl();
			if (!resizeObserver) measureOverflow();
		});
	}

	$: tooltipContent = isOverflowing ? content : '';
</script>

<Tooltip
	content={tooltipContent}
	{placement}
	{theme}
	{touch}
	{allowHTML}
	{tippyOptions}
	{className}
>
	<span bind:this={textEl} class={textClassName} title={isOverflowing ? content : undefined}>
		<slot>{content}</slot>
	</span>
</Tooltip>
