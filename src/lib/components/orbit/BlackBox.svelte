<script lang="ts">
	// 黑匣子 of a ship that lies halfway: what the task said last, how the last runs went, and the three
	// ways to deal with it. Each is a real act on the task and is asked once more where it sends something.
	import { onMount } from 'svelte';
	import { getHermesJobExecutions, getHermesJobOutputs, type HermesJob } from '$lib/apis/hermes';
	import { scheduleOutcomes } from '$lib/components/workspace/schedule-outcomes';
	import { runsTally } from '$lib/components/workspace/schedule-runs';
	import { formatError } from '$lib/utils/format-error';
	import { cronErrandKey, cronOptions, settleCron, countSettled, type ErrandOption } from './errands';
	import { rescuing } from './rescue';
	import { play } from './sfx';
	import { portGo } from './ui';

	export let job: HermesJob;
	/** after something was done: the list is read again */
	export let onDone: (said: string) => void;

	let runs = '';
	let output = '';
	let sure: ErrandOption | null = null;
	let busy = false;
	let trouble = '';
	$: o = scheduleOutcomes(job);
	$: sent = rescuing(job.id);

	onMount(() => {
		let here = true;
		getHermesJobExecutions(localStorage.token, job.id).then(
			(list) => here && list.length && (runs = runsTally(list).text),
			() => undefined // the error alone is worth showing
		);
		getHermesJobOutputs(localStorage.token, job.id, 1).then(
			(list) => here && (output = (list[0]?.content ?? '').trim().slice(0, 500)),
			() => undefined
		);
		return () => (here = false);
	});

	async function press(option: ErrandOption) {
		if (busy) return;
		if (option.confirm && sure?.id !== option.id) {
			sure = option;
			return play('tap');
		}
		busy = true;
		trouble = '';
		try {
			const key = cronErrandKey(job);
			const done = await settleCron(job, option.id);
			const coins = countSettled('cron', key);
			play('win');
			if (done.go) return $portGo?.(done.go);
			onDone(`${done.said}${coins ? ` +${coins} 星币` : ''}`);
		} catch (error) {
			trouble = formatError(error, '没办成，请再点一次');
			play('no');
		} finally {
			busy = false;
			sure = null;
		}
	}
</script>

<section class="g-card box" aria-label="黑匣子" data-halo-cargo-box={job.id}>
	<h3>{sent ? '又发了一船，等它到港' : '船停在半路，这是黑匣子'}</h3>
	<dl>
		<dt>上次</dt><dd>{o.executionLabel}，{o.deliveryLabel}</dd>
		{#if o.executionError || o.deliveryError}<dt>报错</dt><dd class="err">{(o.executionError || o.deliveryError).slice(0, 300)}</dd>{/if}
		{#if runs}<dt>准点</dt><dd>{runs}</dd>{/if}
		{#if output}<dt>最后说的</dt><dd class="out">{output}</dd>{/if}
	</dl>
	{#if sure}<p class="sure" role="status">{sure.confirm}</p>{/if}
	{#if trouble}<p class="bad" role="alert">{trouble}</p>{/if}
	<div class="g-acts">
		{#if sure}
			<button type="button" class="g-btn is-small is-gold" disabled={busy} on:click={() => sure && press(sure)} data-halo-box-sure>{busy ? '正在办…' : '确定，再发一船'}</button>
			<button type="button" class="g-btn is-small" disabled={busy} on:click={() => (sure = null)}>再想想</button>
		{:else}
			{#each cronOptions(job) as option (option.id)}
				{#if !(sent && option.id === 'run')}<button type="button" class="g-btn is-small" class:is-gold={option.tone === 'gold'} class:is-sky={option.tone === 'sky'} disabled={busy} on:click={() => press(option)} data-halo-box={option.id}>{option.label}</button>{/if}
			{/each}
		{/if}
	</div>
</section>

<style>
	.box {
		background: #ffe5dc;
	}
	h3 {
		margin: 0 0 6px;
		font-size: 15px;
		font-weight: 900;
	}
	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 3px 10px;
		margin: 0;
		font-size: 12.5px;
	}
	dt {
		color: var(--soft);
		font-weight: 700;
	}
	dd {
		min-width: 0;
		margin: 0;
		overflow-wrap: anywhere;
	}
	.err {
		color: #a5351d;
		font-weight: 650;
	}
	.out {
		max-height: 7.5em;
		overflow: auto;
		white-space: pre-wrap;
	}
	.sure {
		margin: 9px 0 0;
		padding: 7px 10px;
		border-radius: 11px;
		background: #ffe9a8;
		font-weight: 700;
		overflow-wrap: anywhere;
	}
	.bad {
		margin: 8px 0 0;
		color: #b3261e;
		font-weight: 700;
	}
</style>
