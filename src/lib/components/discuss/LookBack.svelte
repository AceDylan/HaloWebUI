<script lang="ts">
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';

	import { getDiscussionLookBack, noteDiscussionOutcome, type DiscussLookBack, type DiscussOutcome } from '$lib/apis/discussions';
	import { OUTCOME_LABEL } from './model';

	/** 「后来怎么样」: one choice settled here some weeks ago, asked about once; a tap keeps the answer. */
	const CHOICES: Exclude<DiscussOutcome, 'skip'>[] = ['good', 'bad', 'no', 'later'];
	let item: DiscussLookBack | null = null;
	let said: DiscussOutcome | null = null;
	let busy = false;

	$: weeks = item ? Math.max(2, Math.round((Date.now() / 1000 - item.updated_at) / (7 * 86400))) : 0;

	onMount(async () => {
		try {
			item = (await getDiscussionLookBack(localStorage.token)).item;
		} catch {
			// only a question of ours: the page is whole without it
		}
	});
	const say = async (value: DiscussOutcome) => {
		if (!item || busy) return;
		busy = true;
		try {
			await noteDiscussionOutcome(localStorage.token, item.id, item.ask_id, value);
			if (value === 'skip') item = null;
			else said = value;
		} catch (e) {
			toast.error((e as Error)?.message || '没记上，请再点一次');
		} finally {
			busy = false;
		}
	};
</script>

{#if item}
	<section class="tm-card-quiet mt-4 flex flex-col gap-2 px-4 py-3 text-xsm" aria-label="后来怎么样" data-discuss-look-back={item.id}>
		{#if said && said !== 'skip'}
			<p class="text-gray-700 dark:text-gray-200" role="status">
				{said === 'later' ? '好，过一个月再问你。' : `记下了：${OUTCOME_LABEL[said]}。`}<a
					href="/discuss/{item.id}"
					class="ml-1 text-sky-700 underline-offset-2 hover:underline dark:text-sky-300">打开那次讨论</a
				>
			</p>
		{:else}
			<div class="flex items-start gap-2">
				<p class="min-w-0 flex-1 leading-relaxed text-gray-800 dark:text-gray-100">
					{weeks} 周前讨论过「<a href="/discuss/{item.id}" class="font-medium underline-offset-2 hover:underline">{item.question.length > 60 ? `${item.question.slice(0, 60)}…` : item.question}</a
					>」，后来怎么样？
				</p>
				<button
					type="button"
					class="halo-tap-target relative grid size-6 shrink-0 place-items-center rounded-full text-gray-400 hover:bg-gray-500/15 hover:text-gray-700 dark:hover:text-gray-200"
					aria-label="不用问这条"
					title="不用问这条"
					disabled={busy}
					on:click={() => say('skip')}
					data-look-back-skip>×</button
				>
			</div>
			<p class="line-clamp-2 text-xs text-gray-500 dark:text-gray-400">当时的结论：{item.preview}</p>
			<div class="flex flex-wrap gap-1.5">
				{#each CHOICES as value (value)}
					<button type="button" class="dc-chip max-md:min-h-10" disabled={busy} on:click={() => say(value)} data-look-back={value}>{OUTCOME_LABEL[value]}</button>
				{/each}
			</div>
		{/if}
	</section>
{/if}
