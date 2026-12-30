<script lang="ts">
	/** Where a tool's files go in: tap, drop, or paste (Ctrl+V anywhere on the page). */
	import { createEventDispatcher } from 'svelte';
	import FilePlus from 'lucide-svelte/icons/file-plus';

	export let accept: string;
	export let multiple = false;
	export let label: string;
	export let hint = '';
	/** a small button, once there are files */
	export let compact = false;
	/** which files of a drop or a paste are taken */
	export let takes: (file: File) => boolean = () => true;

	const dispatch = createEventDispatcher<{ files: File[] }>();
	let input: HTMLInputElement;
	let over = false;

	const give = (list: FileList | null | undefined) => {
		const files = Array.from(list ?? []).filter(takes);
		if (!files.length) return false;
		dispatch('files', multiple ? files : files.slice(0, 1));
		return true;
	};
	const paste = (event: ClipboardEvent) => {
		if (give(event.clipboardData?.files)) event.preventDefault();
	};
</script>

<svelte:window on:paste={paste} />

<input
	bind:this={input}
	type="file"
	class="hidden"
	{accept}
	{multiple}
	aria-label={label}
	on:change={() => {
		give(input.files);
		input.value = '';
	}}
/>
{#if compact}
	<button type="button" class="workspace-chip" on:click={() => input.click()}>{label}</button>
{:else}
	<button
		type="button"
		class="tb-drop"
		class:is-over={over}
		on:click={() => input.click()}
		on:dragover|preventDefault={() => (over = true)}
		on:dragleave={() => (over = false)}
		on:drop|preventDefault={(event) => {
			over = false;
			give(event.dataTransfer?.files);
		}}
	>
		<FilePlus class="size-6" strokeWidth={1.75} aria-hidden="true" />
		<span class="font-medium">{label}</span>
		{#if hint}<span class="lk-note">{hint}</span>{/if}
	</button>
{/if}
