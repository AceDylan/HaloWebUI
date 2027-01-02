<script lang="ts">
	// 设置 of 星港建设: how large, how lively, which sky. Somebody answers each change.
	import { change, prefer, save } from './save';
	import { play } from './sfx';
	import { type Choice, choices, chosenOf } from './yard-look';

	export let onChange: (say: string) => void;

	function choose(c: Choice, id: string) {
		if (chosenOf($save, c) === id) return;
		change((s) => prefer(s, c.key, id));
		play('tap');
		onChange(c.say);
	}
</script>

<div class="sets">
	{#each choices as c (c.key)}
		<fieldset>
			<legend>{c.name}</legend>
			{#each c.options as [id, name] (id)}
				<button type="button" aria-pressed={chosenOf($save, c) === id} on:click={() => choose(c, id)}>{name}</button>
			{/each}
		</fieldset>
	{/each}
</div>

<style>
	.sets {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 290px), 1fr));
		gap: 8px 18px;
		max-height: min(34dvh, 300px);
		padding: 10px 14px 2px;
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	fieldset {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		min-width: 0;
		margin: 0;
		padding: 0;
		border: 0;
	}
	legend {
		float: left;
		width: 62px;
		padding: 0;
		font-size: 13px;
		font-weight: 800;
	}
	button {
		min-height: 36px;
		padding: 0 9px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		font-size: 13px;
		font-weight: 750;
		cursor: pointer;
	}
	button[aria-pressed='true'] {
		background: var(--gold);
	}
</style>
