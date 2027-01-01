<script lang="ts">
	/**
	 * 上次让它改的, over the notes of a new version: each place the last request named, one press to
	 * jump there and one to say whether it was fixed. What was not becomes a note to send back.
	 */
	import { createEventDispatcher } from 'svelte';
	import { askedTime, type AskedItem } from '$lib/utils/video-asked';

	export let items: AskedItem[];
	export let checked: Record<string, { ok: boolean }> = {};
	export let busy = false;

	const dispatch = createEventDispatcher<{ jump: number; judge: { item: AskedItem; ok: boolean } }>();
	$: left = items.filter((item) => !checked[item.key]).length;
	$: fixed = items.filter((item) => checked[item.key]?.ok).length;
	// folds once every place was looked at; what one opened stays open
	let open: boolean | null = null;
	$: shown = open ?? left > 0;
</script>

<section class="sc-well space-y-1 text-sm" aria-label="上次让它改的" data-video-asked={left ? 'open' : 'done'}>
	<button type="button" class="head" aria-expanded={shown} on:click={() => (open = !shown)} data-video-asked-head>
		<b>上次让它改的 {items.length} 处</b>
		<small aria-live="polite">{left ? `还有 ${left} 处没看` : `改好了 ${fixed} 处${fixed < items.length ? `，${items.length - fixed} 处已记进批注` : ''}`}</small>
		<span aria-hidden="true">{shown ? '收起' : '展开'}</span>
	</button>
	{#if shown}
		<ul>
			{#each items as item (item.key)}
				{@const ok = checked[item.key]?.ok}
				<li class:is-done={ok} data-video-asked-row={ok === undefined ? 'new' : ok ? 'ok' : 'bad'}>
					{#if item.at !== null}
						<button type="button" class="workspace-secondary-button tm-num text-xs" title="跳到这里" on:click={() => dispatch('jump', Math.max(0, (item.at ?? 0) - 1))}>{askedTime(item)}</button>
					{/if}
					<span class="what">{item.text}</span>
					<span class="say">
						<button type="button" class="sc-opt min-h-9" class:is-on={ok === true} aria-pressed={ok === true} disabled={busy} on:click={() => dispatch('judge', { item, ok: true })}>改好了</button>
						<button type="button" class="sc-opt min-h-9" class:is-on={ok === false} aria-pressed={ok === false} disabled={busy} on:click={() => dispatch('judge', { item, ok: false })}>还没好</button>
					</span>
				</li>
			{/each}
		</ul>
	{/if}
</section>

<style>
	.head {
		display: flex;
		width: 100%;
		min-height: 36px;
		align-items: baseline;
		gap: 10px;
		text-align: left;
	}
	.head b {
		font-weight: 600;
	}
	small,
	.head span {
		color: var(--color-gray-500);
		font-size: 12px;
	}
	.head span {
		margin-left: auto;
	}
	ul {
		display: grid;
		gap: 4px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 8px;
		padding: 5px 0;
		border-top: 1px solid var(--surface-border);
	}
	.what {
		flex: 1 1 10rem;
		min-width: 0;
		overflow-wrap: anywhere;
		white-space: pre-wrap;
		line-height: 1.45;
	}
	.is-done .what {
		color: var(--color-gray-500);
	}
	.say {
		display: flex;
		gap: 6px;
		margin-left: auto;
	}
	.say button {
		white-space: nowrap;
	}
</style>
