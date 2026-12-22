<script lang="ts">
	import type { TeamGroup } from '$lib/apis/team-groups';
	import { now, timeAgo } from '../clock';
	import StatusChip from '../StatusChip.svelte';
	import { groupChip, groupLabel, isOver, nowLine, tally } from './group';

	/** 跨项目协作 in 我的协作: the ones going on, and the last few that ended. */
	export let groups: TeamGroup[] = [];

	let all = false;
	const ENDED = 3;

	$: open = groups.filter((g) => !isOver(g.status));
	$: ended = groups.filter((g) => isOver(g.status));
	$: shown = [...open, ...(all ? ended : ended.slice(0, open.length ? 1 : ENDED))];
</script>

{#if groups.length}
	<section class="mt-8" aria-label="跨项目协作" data-group-list>
		<div class="mb-3 flex items-center gap-3">
			<h3 class="tm-display text-base font-semibold text-gray-900 dark:text-gray-100">跨项目协作</h3>
			<span class="tm-num text-xs text-gray-500">{groups.length}</span>
			{#if shown.length < groups.length || all}
				<button type="button" class="ml-auto text-xs text-sky-700 hover:underline dark:text-sky-300" on:click={() => (all = !all)} data-group-more
					>{all ? '收起' : `看全部 ${groups.length} 个`}</button
				>
			{/if}
		</div>
		<ul class="flex flex-col gap-2">
			{#each shown as g (g.id)}
				<li>
					<a href="/teams/group/{g.id}" class="tm-card tm-hover flex flex-col gap-1 px-4 py-3" data-group-row={g.id}>
						<span class="flex min-w-0 items-center gap-3">
							<span class="min-w-0 flex-1 truncate text-sm font-medium text-gray-900 dark:text-gray-50">{g.title}</span>
							<StatusChip status={groupChip(g)} label={groupLabel(g)} />
						</span>
						<span class="flex min-w-0 flex-wrap items-center gap-x-3 text-xs text-gray-500">
							{#if g.projects.length}<span>{tally(g.projects)}</span>{:else}<span class="min-w-0 truncate">{nowLine(g)}</span>{/if}
							<span class="ml-auto shrink-0">{timeAgo(g.updated_at, $now)}</span>
						</span>
					</a>
				</li>
			{/each}
		</ul>
	</section>
{/if}
