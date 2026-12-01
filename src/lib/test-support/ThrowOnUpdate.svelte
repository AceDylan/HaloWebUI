<script lang="ts">
	// client-error-watch.mount-test.ts: a component whose `$:` statement throws at one value.
	export let value = 0;
	export let failAt = -1;
	$: if (value === failAt) throw new TypeError('update failed');
</script>

<span>{value}</span>
