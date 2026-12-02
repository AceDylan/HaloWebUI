<script lang="ts">
	import {
		describeHermesInternalNotice,
		describeHermesRunNotice,
		describeModeNotice,
		describeTeamNotice,
		reportDurationSeconds,
		splitRunReport,
		describeReportFigures,
		type HermesRunNotice
	} from '$lib/utils/hermes';
	import { formatRunDuration } from '$lib/utils/run-activity';

	// A background runner's completion notice. It stays a user message (hermes
	// reads the run id and session from it on the next turn), but nobody typed
	// it: it shows as a system line, not a bubble signed "你", with the ids one
	// click away instead of a full UUID in the transcript.
	export let notice: HermesRunNotice;
	export let content = '';
	// The report right under the notice, for the run's headline and duration.
	export let report = '';

	let open = false;

	$: duration = formatRunDuration(reportDurationSeconds(report));
	// The report's own second line (model · cost · turns · time): the page hides the
	// runner's header under this line, so it lives in 详情.
	$: reportDetails = describeReportFigures(splitRunReport(report, notice.runId)?.details ?? '');
	// A 协作台 team's conclusion: posted by the team, not a runner.
	$: team = describeTeamNotice(notice, content);
	// A 精答 answer / a discussion's conclusion sent back to the chat it was dispatched from.
	$: mode = team ? null : describeModeNotice(notice, content);
	// Hermes' own notice in an imported Telegram / QQ session; the reply under it is Hermes'.
	$: internal = describeHermesInternalNotice(notice);
	$: headline = team
		? team.headline
		: mode
			? `${mode.headline} · 已送达`
			: internal
				? internal
				: [describeHermesRunNotice(notice, report), duration].filter(Boolean).join(' · ');
</script>

<div class="flex w-full flex-col items-center py-1" data-halo-hermes-run-notice>
	<button
		type="button"
		class="flex max-w-full items-center gap-1.5 rounded-full bg-gray-100 px-3 py-1 text-xs text-gray-600 transition hover:bg-gray-200 dark:bg-gray-850 dark:text-gray-300 dark:hover:bg-gray-800"
		aria-expanded={open}
		title={team
			? '协作任务的结论（由协作台发来，不是你发的消息）'
			: mode
				? `${mode.label}的结果（发回这个对话，不是你发的消息）`
				: internal
					? 'Hermes 自己的通知（不是你发的消息）'
					: '后台任务完成通知（由 runner 发送，不是你发的消息）'}
		on:click={() => {
			open = !open;
		}}
	>
		<span class="truncate">{headline}</span>
		<span class="shrink-0 text-gray-400 dark:text-gray-500">{open ? '收起' : '详情'}</span>
	</button>
	{#if open}
		<div
			class="mt-1.5 max-w-full rounded-xl border border-gray-100 bg-gray-50 px-3 py-2 text-2xs text-gray-500 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-400"
			data-halo-hermes-run-notice-details
		>
			{#if mode}
				<div class="whitespace-pre-wrap break-all">{content}</div>
				{#if mode.href}
					<a
						class="mt-1 inline-block text-sky-700 underline underline-offset-2 dark:text-sky-300"
						href={mode.href}
						data-halo-mode-notice-link>在{mode.label}打开 →</a
					>
				{/if}
			{:else if internal}
				<div class="whitespace-pre-wrap break-all" data-halo-hermes-internal-notice>{content}</div>
			{:else if team}
				<div class="whitespace-pre-wrap break-all">{content}</div>
				{#if team.teamId}
					<a
						class="mt-1 inline-block text-sky-700 underline underline-offset-2 dark:text-sky-300"
						href="/teams/{team.teamId}/conclusion"
						data-halo-team-notice-link>在协作台打开结论 →</a
					>
				{/if}
			{:else}
				{#if reportDetails}
					<div class="break-words" data-halo-hermes-run-notice-figures>{reportDetails}</div>
				{/if}
				{#if notice.runId}
					<div class="break-all">运行编号：<span class="font-mono">{notice.runId}</span></div>
				{/if}
			{/if}
			{#if !team && !mode && !internal && notice.sessionId}
				<div class="break-all">
					{notice.sessionLabel || '会话'}：<span class="font-mono">{notice.sessionId}</span>
				</div>
			{/if}
			{#if !team && !mode && !internal && !notice.runId && !notice.sessionId}
				<div class="whitespace-pre-wrap break-all">{content}</div>
			{/if}
		</div>
	{/if}
</div>
