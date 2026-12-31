<script lang="ts">
	/** Stands in for paneforge's Pane: keeps the size it was last given. */
	export let pane: Record<string, unknown> | null = null;
	export let defaultSize = 0;

	let size = defaultSize;
	pane = {
		getSize: () => size,
		isExpanded: () => size > 0,
		collapse: () => (size = 0),
		resize: (next: number) => (size = next)
	};
</script>

<div data-pane-size={size}><slot /></div>
