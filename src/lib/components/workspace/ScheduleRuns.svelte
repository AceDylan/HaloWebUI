<script lang="ts">
	// A Hermes cron job's recent runs, in the card's expanded panel: each run's time, result, how
	// long it took and whether the answer went out. Folded unless one of them failed. Read again
	// when `stamp` (the job's latest run) changes.
	import { getHermesJobExecutions, type HermesJobExecution } from '$lib/apis/hermes';
	import ChevronRight from 'lucide-svelte/icons/chevron-right';
	import { runDelivery, runDuration, runStatus, runsTally, runTime } from './schedule-runs';

	export let jobId: string;
	export let token: string | null = null;
	export let stamp = '';

	let runs: HermesJobExecution[] | null = null;
	let error = '';
	let request = 0;

	async function load(id: string, auth: string | null) {
		if (!auth) return;
		const mine = ++request;
		try {
			const next = await getHermesJobExecutions(auth, id);
			if (mine !== request) return;
			runs = next;
			error = '';
		} catch (e) {
			if (mine !== request) return;
			error = typeof e === 'string' && e ? e : '读取失败';
		}
	}

	// A new run (stamp) reads the list again.
	$: reloadKey = `${jobId}|${token}|${stamp}`;
	$: if (reloadKey) void load(jobId, token);
	$: tally = runs ? runsTally(runs) : null;

	const pad = (n: number) => String(n).padStart(2, '0');
	const when = (run: HermesJobExecution) => {
		const t = runTime(run);
		if (t === null) return '时间未报告';
		const d = new Date(t);
		return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
	};
	const toneClass: Record<string, string> = {
		ok: 'text-emerald-600 dark:text-emerald-400',
		failed: 'text-red-600 dark:text-red-400',
		running: 'text-sky-600 dark:text-sky-400',
		unknown: 'text-gray-500'
	};
</script>

<details class="sch-output" open={!!tally?.failed} data-schedule-runs>
	<summary class="sch-output-sum">
		<ChevronRight class="sch-output-chevron size-3.5" strokeWidth={2.25} />
		<span>执行记录</span>
		{#if tally}
			<span class="text-gray-400" class:text-red-600={tally.failed > 0} data-schedule-runs-tally
				>{runs?.length ? tally.text : '还没有记录'}</span
			>
		{:else if error}
			<span class="text-red-600 dark:text-red-400">没能读取</span>
		{/if}
	</summary>
	<div class="sch-output-body text-xs">
		{#if error}
			<div class="text-red-600 dark:text-red-400">没能读取执行记录：{error}</div>
		{:else if runs === null}
			<div class="text-gray-400">读取中…</div>
		{:else if !runs.length}
			<div class="text-gray-400">Hermes 还没有这个任务的执行记录（只保留最近约 1000 次，所有任务共用）。</div>
		{:else}
			<ol class="space-y-1.5" data-schedule-runs-list>
				{#each runs as run, i (i)}
					{@const status = runStatus(run.status)}
					{@const took = runDuration(run)}
					{@const delivery = runDelivery(run.delivery)}
					<li class="min-w-0" data-run-status={status.tone}>
						<div class="flex flex-wrap items-baseline gap-x-2">
							<span class="tabular-nums text-gray-500 dark:text-gray-400">{when(run)}</span>
							<span class="font-medium {toneClass[status.tone]}">{status.label}</span>
							{#if took}<span class="text-gray-400">{took}</span>{/if}
							{#if run.source === 'direct'}<span class="text-gray-400">手动运行</span>{/if}
							{#if delivery}<span class="text-gray-400">· {delivery}</span>{/if}
						</div>
						{#if run.error}
							<div
								class="line-clamp-2 break-words text-red-600 dark:text-red-400"
								title={run.error}
							>
								{run.error}
							</div>
						{/if}
					</li>
				{/each}
			</ol>
		{/if}
	</div>
</details>
