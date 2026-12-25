<script lang="ts">
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { listGroups, type GroupBrief } from '$lib/apis/team-groups';
	import LoadMore from '$lib/components/common/LoadMore.svelte';
	import { appendPage, cursorAfter, mergeHead, type PageKey } from '$lib/utils/paged';
	import { now, timeAgo } from '../clock';
	import StatusChip from '../StatusChip.svelte';
	import { groupChip, groupLabel, isOver, nowLine, tally } from './group';

	/**
	 * 跨项目协作 in 我的协作: all the ones going on, and the last few that ended (the rest a page at a time).
	 * With `q`: the ones that match it, whatever became of them.
	 */
	export let q = '';
	/** Some are not over: the page keeps reading them. */
	export let going = false;

	let open: GroupBrief[] = [];
	let ended: GroupBrief[] = [];
	let total = 0;
	let more = false;
	let loadingMore = false;
	let all = false;
	let shownFor: string | null = null;
	const ENDED = 3;

	const idOf = (g: GroupBrief) => g.id;
	const keyOf = (g: GroupBrief): PageKey => [g.updated_at, g.id];
	/** One taken back after it was done is going on again: not in both lists. */
	const notOpen = (rows: GroupBrief[]) => rows.filter((g) => !open.some((o) => o.id === g.id));

	export const load = async () => {
		const wanted = q;
		try {
			const page = await listGroups(localStorage.token, { q: wanted });
			if (wanted !== q) return;
			const head = page.groups.filter((g) => isOver(g.status));
			open = page.groups.filter((g) => !isOver(g.status));
			if (shownFor !== wanted) {
				ended = head;
				more = !!page.next;
			} else {
				({ items: ended, more } = mergeHead(notOpen(ended), head, !!page.next, more, idOf, keyOf));
			}
			total = page.total ?? open.length + ended.length;
			shownFor = wanted;
		} catch {
			// their repositories are in the list below as well; what another search found is not this one's
			if (wanted === q && shownFor !== wanted) [open, ended, more] = [[], [], false];
		}
	};
	const loadMore = async () => {
		const wanted = q;
		const last = ended[ended.length - 1];
		if (loadingMore || !more || !last) return;
		loadingMore = true;
		try {
			const page = await listGroups(localStorage.token, { q: wanted, before: cursorAfter(keyOf(last)) });
			// another search, or a refresh that moved the end: this page does not follow what is shown
			if (wanted !== q || ended[ended.length - 1]?.id !== last.id) return;
			ended = appendPage(ended, notOpen(page.groups), idOf);
			more = !!page.next;
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			loadingMore = false;
		}
	};

	let mounted = false;
	onMount(() => {
		mounted = true;
	});
	let asked: string | null = null;
	$: if (mounted && q !== asked) {
		asked = q;
		void load();
	}

	$: going = open.length > 0;
	$: whole = all || !!q;
	$: shown = [...open, ...(whole ? ended : ended.slice(0, open.length ? 1 : ENDED))];
</script>

{#if shown.length}
	<section class={q ? 'mb-6' : 'mt-8'} aria-label={q ? '找到的跨项目协作' : '跨项目协作'} data-group-list={q ? 'found' : ''}>
		<div class="mb-3 flex items-center gap-3">
			<h3 class="tm-display text-base font-semibold text-gray-900 dark:text-gray-100">跨项目协作</h3>
			<span class="tm-num text-xs text-gray-500">{total}</span>
			{#if !q && (all || shown.length < total)}
				<button type="button" class="ml-auto text-xs text-sky-700 hover:underline dark:text-sky-300" on:click={() => (all = !all)} data-group-more
					>{all ? '收起' : `看全部 ${total} 个`}</button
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
		{#if whole}
			<LoadMore {more} loading={loadingMore} onMore={loadMore} {total} shown={shown.length} auto={false} />
		{/if}
	</section>
{/if}
