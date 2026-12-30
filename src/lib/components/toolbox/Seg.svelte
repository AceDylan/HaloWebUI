<script lang="ts">
	/** One choice out of a few, as the segmented control the settings pages use. */
	import { createEventDispatcher } from 'svelte';

	// eslint-disable-next-line no-undef -- Svelte's own way to write a generic
	type Value = $$Generic<string | number | boolean>;
	export let value: Value;
	export let options: { value: Value; label: string }[];
	export let label: string;

	const dispatch = createEventDispatcher<{ change: Value }>();
</script>

<div class="tb-seg halo-seg halo-seg-tabs" role="group" aria-label={label}>
	{#each options as option (option.value)}
		<button
			type="button"
			data-active={option.value === value ? '' : undefined}
			aria-pressed={option.value === value}
			on:click={() => {
				value = option.value;
				dispatch('change', value);
			}}>{option.label}</button
		>
	{/each}
</div>
