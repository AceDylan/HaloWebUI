<script lang="ts">
	/** 送去下一站: what was just made goes on into another tool, in memory, with no download between. */
	import ArrowRight from 'lucide-svelte/icons/arrow-right';
	import { toast } from 'svelte-sonner';
	import { goto } from '$app/navigation';
	import { toolHref } from '$lib/utils/toolbox/tools';
	import { handFiles, madeResult, plan, plannedStop, STOP_TEXT, STOPS, trail } from './shared';

	export let from: string;
	/** the finished files; none: it did not work, and the tool has said so */
	export let make: () => Promise<File[]> | File[];
	export let disabled = false;

	let busy = false;
	$: planned = plannedStop($plan, $trail, from);

	const send = async (to: string) => {
		if (busy) return;
		busy = true;
		try {
			const files = await make();
			if (!files.length) return;
			madeResult();
			handFiles(from, to, files);
			await goto(toolHref(to));
		} catch (error) {
			toast.error((error as Error).message);
		} finally {
			busy = false;
		}
	};
</script>

<div class="tb-chips" role="group" aria-label="送去下一站" data-tool-next>
	{#each STOPS[from] ?? [] as to (to)}
		<button
			type="button"
			class="workspace-chip"
			aria-pressed={planned === to}
			disabled={disabled || busy}
			on:click={() => send(to)}
			>{STOP_TEXT[to]}{#if planned === to}（流水线下一站）{/if}<ArrowRight
				class="size-3.5"
				aria-hidden="true"
			/></button
		>
	{/each}
</div>
