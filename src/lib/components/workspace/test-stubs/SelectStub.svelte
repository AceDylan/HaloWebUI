<script lang="ts">
	// Stand-in for common/HaloSelect.svelte in DOM mount tests (bits-ui's Select needs pointer
	// events the test DOM lacks): a native <select> bound to the same value, sending the same
	// `change` event ({ value }) when an option is picked.
	import { createEventDispatcher } from 'svelte';

	export let value = '';
	export let options: { value: string; label: string; disabled?: boolean }[] = [];
	export let className = '';
	export let disabled = false;
	export let placeholder = '';

	const dispatch = createEventDispatcher<{ change: { value: string } }>();

	// Tests pick by setting option.selected (the test DOM does not reflect it through .value).
	const onChange = (event: Event) => {
		const select = event.currentTarget as HTMLSelectElement;
		const picked = Array.from(select.querySelectorAll('option')).find((option) => option.selected);
		value = picked ? picked.value : select.value;
		dispatch('change', { value });
	};
</script>

<select
	class={className}
	data-select-stub={options.map((o) => o.value).join(',')}
	data-placeholder={placeholder}
	{disabled}
	{value}
	on:change={onChange}
>
	{#each options as option}
		<option value={option.value} disabled={option.disabled}>{option.label}</option>
	{/each}
</select>
