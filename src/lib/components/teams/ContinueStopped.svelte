<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { controlTeam, type LiveTask } from '$lib/apis/teams';
	import { continuedSaid } from './stop-receipt';

	/**
	 * A team the user stopped: what is kept, what is left, and 「接着做」 — the tasks the stop cut short go
	 * on where they were, what is done stays done. 「重新发起」 stays beside it for a goal to write anew.
	 */
	export let teamId: string;
	export let tasks: Pick<LiveTask, 'status'>[] = [];

	const dispatch = createEventDispatcher<{ changed: void }>();
	let busy = false;

	$: done = tasks.filter((t) => ['done', 'archived'].includes(t.status)).length;
	$: left = tasks.length - done;

	const goOn = async () => {
		if (busy) return;
		busy = true;
		try {
			toast.success(continuedSaid(await controlTeam(localStorage.token, teamId, 'continue')));
			dispatch('changed');
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			busy = false;
		}
	};
</script>

<div
	class="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-gray-600 dark:text-gray-300"
	data-team-stopped
>
	<p class="min-w-0 flex-1 basis-56">
		{left
			? `你停下了这个协作。做完的 ${done} 个任务保留，还有 ${left} 个没做完。`
			: '你停下了这个协作，任务已经都做完了；接着做会由负责人写结论并验收。'}
	</p>
	<span class="ml-auto flex shrink-0 items-center gap-1.5">
		<a
			href="/teams?again={teamId}"
			class="tm-btn-ghost !text-xs"
			title="把原来的目标带到协作台，改好再发">重新发起</a
		>
		<button
			type="button"
			class="tm-btn-primary !py-1.5 !text-xs"
			disabled={busy}
			title="从没做完的任务接着跑，做完的不重做"
			on:click={goOn}
			data-team-continue>{busy ? '处理中…' : '接着做'}</button
		>
	</span>
</div>
