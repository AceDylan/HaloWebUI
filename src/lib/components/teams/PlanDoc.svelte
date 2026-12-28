<script lang="ts">
	import Modal from '$lib/components/common/Modal.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';
	import { PLAN_DOC, teamFileText } from '$lib/apis/teams';
	import ReportMarkdown from './ReportMarkdown.svelte';

	/**
	 * 「看规划」: the plan the team works by (.halo/plan.md) — written after the go-ahead, by the
	 * planner and its reviewer, so it is not the plan that was approved. Read when it is opened: it
	 * changes while it is reviewed.
	 */
	export let teamId: string;
	/** Not final yet: the planner asks before going on. */
	export let draft = false;
	export let className = 'tm-btn-ghost';

	let show = false;
	let text = '';
	let error = '';
	let loading = false;

	const open = async () => {
		show = true;
		loading = !text;
		error = '';
		try {
			text = await teamFileText(localStorage.token, teamId, PLAN_DOC);
		} catch (e) {
			const status = (e as { status?: number })?.status;
			error = status === 404 ? '规划文件已经不在工作目录里了。' : `没读到规划：${(e as Error)?.message ?? e}`;
		} finally {
			loading = false;
		}
	};
</script>

<button type="button" class={className} title="这次协作按它来做：改哪些文件、怎么改、验收标准" on:click={open} data-team-plan-doc
	>看规划</button
>

<Modal bind:show size="lg" className="bg-[var(--surface-overlay)] rounded-2xl">
	<div class="flex max-h-[85dvh] flex-col" data-teams-ui data-team-plan-doc-view>
		<header class="flex items-center gap-2 border-b border-gray-100 px-5 py-3.5 dark:border-gray-800/70">
			<h2 class="min-w-0 flex-1 truncate text-sm font-semibold text-gray-900 dark:text-gray-50">
				{draft ? '规划（还没定稿）' : '规划'}
			</h2>
			<button
				type="button"
				class="grid size-9 place-items-center rounded-xl text-gray-500 hover:bg-gray-500/10"
				aria-label="关闭"
				on:click={() => (show = false)}><XMark className="size-4" /></button
			>
		</header>
		<div class="tm-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4">
			{#if text}
				<ReportMarkdown id="team-plan-{teamId}" content={text} />
			{:else if loading}
				<div class="flex flex-col gap-2 py-1" aria-busy="true">
					<div class="h-3 w-11/12 animate-pulse rounded bg-gray-500/10" />
					<div class="h-3 w-4/5 animate-pulse rounded bg-gray-500/10" />
				</div>
			{:else if error}
				<p class="py-4 text-sm text-gray-500 dark:text-gray-400" role="alert">{error}</p>
			{/if}
		</div>
	</div>
</Modal>
