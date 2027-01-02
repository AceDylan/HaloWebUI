<script lang="ts">
	// 从做过的事起草: what was really done today or this week, to be ticked; the ticked ones go into the
	// draft as lines one goes on writing at. Nothing is saved to the vault from here.
	import { onMount } from 'svelte';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import { formatError } from '$lib/utils/format-error';
	import { doneText, doneThings, startOfDay, startOfWeek, type DoneThing } from '$lib/utils/day-done';

	export let onAdd: (text: string) => void;
	export let onClose: () => void;

	let week = false;
	let things: DoneThing[] | null = null;
	let chosen = new Set<string>();
	let error = '';
	let run = 0;

	async function load(whole: boolean) {
		const mine = ++run;
		week = whole;
		things = null;
		error = '';
		try {
			const found = await doneThings(localStorage.token, whole ? startOfWeek() : startOfDay());
			if (mine !== run) return;
			things = found;
			chosen = new Set(found.map((one) => one.id));
		} catch (e) {
			if (mine === run) error = formatError(e) || '没读到今天做过的事';
		}
	}
	onMount(() => {
		void load(false);
		return () => run++;
	});
	function toggle(id: string) {
		if (!chosen.delete(id)) chosen.add(id);
		chosen = chosen;
	}
	const clock = (at: number) => new Date(at * 1000).toLocaleString('zh-CN', { ...(week ? { month: 'numeric', day: 'numeric' } : {}), hour: '2-digit', minute: '2-digit' });
</script>

<section class="space-y-2 rounded-xl border border-gray-200/70 px-3 py-2.5 dark:border-white/10" aria-label="从做过的事起草" data-journal-done>
	<div class="flex flex-wrap items-center gap-2">
		<div class="halo-seg halo-seg-tabs inline-flex" role="group" aria-label="哪些天">
			<button type="button" data-active={!week ? '' : undefined} aria-pressed={!week} on:click={() => load(false)}>今天</button>
			<button type="button" data-active={week ? '' : undefined} aria-pressed={week} on:click={() => load(true)}>这周</button>
		</div>
		<span class="grow text-xs text-gray-500 dark:text-gray-400">勾上值得记的，放进草稿再接着写</span>
		<button type="button" class="workspace-chip" on:click={onClose}>收起</button>
	</div>
	{#if error}
		<p class="text-xs text-red-600 dark:text-red-400" role="alert">{error}</p>
	{:else if !things}
		<div class="flex items-center gap-2 py-2 text-xs text-gray-500"><Spinner className="size-4" />正在看都做了什么…</div>
	{:else if !things.length}
		<p class="py-1 text-xs text-gray-500 dark:text-gray-400">{week ? '这周' : '今天'}还没有做完的事。</p>
	{:else}
		<ul class="max-h-64 space-y-1 overflow-auto">
			{#each things as one (one.id)}
				<li>
					<label class="flex min-h-9 cursor-pointer items-start gap-2 rounded-lg px-1.5 py-1 hover:bg-gray-500/10">
						<input type="checkbox" class="mt-1" checked={chosen.has(one.id)} on:change={() => toggle(one.id)} />
						<span class="min-w-0 flex-1 break-words">{one.title}<small class="ml-1.5 text-xs text-gray-500 dark:text-gray-400">{one.by}{one.minutes ? ` · ${one.minutes} 分钟` : ''} · {clock(one.at)}</small></span>
					</label>
				</li>
			{/each}
		</ul>
		<button type="button" class="workspace-primary-button !min-h-9 px-4 text-xs" disabled={!chosen.size} on:click={() => things && onAdd(doneText(things.filter((one) => chosen.has(one.id)), {}, week))} data-journal-done-add>放进草稿（{chosen.size}）</button>
	{/if}
</section>
