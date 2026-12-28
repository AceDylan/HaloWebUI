<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { toast } from 'svelte-sonner';

	import { deployTeamChanges, fillGapsSaid, fillTeamGaps, type TeamRelease } from '$lib/apis/teams';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';

	/**
	 * 发布被扣下: a finished team whose automatic release did not start because something did not pass.
	 * What did not pass, and the two ways on: the team makes it good, or it ships anyway (asked once more).
	 */
	export let teamId: string;
	export let release: TeamRelease;
	/** The lead can be asked right now (it is not already on something). */
	export let canFill = true;

	const dispatch = createEventDispatcher<{ changed: void }>();
	$: gaps = release.gaps ?? [];
	$: more = Math.max(0, (release.gaps_total ?? gaps.length) - gaps.length);
	$: names = gaps.map((g) => `「${g.title}」`).join('、') + (more ? ` 等 ${release.gaps_total} 条` : '');
	let busy: '' | 'fill' | 'ship' = '';
	let asking = false;

	const run = async (what: 'fill' | 'ship', work: () => Promise<string>) => {
		if (busy) return;
		busy = what;
		try {
			toast.success(await work());
			dispatch('changed');
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			busy = '';
		}
	};
	const fill = () => run('fill', async () => fillGapsSaid(await fillTeamGaps(localStorage.token, teamId)));
	const ship = () =>
		run('ship', async () => {
			await deployTeamChanges(localStorage.token, teamId, true);
			return '已开始合并、推送和部署';
		});
</script>

<section class="rd" aria-label="发布等你决定" data-release-decision={release.state}>
	{#if gaps.length}
		<p class="rd-head"><b>发布被扣下了</b>，这 {release.gaps_total ?? gaps.length} 条没过：</p>
		<ul class="rd-list">
			{#each gaps as gap}
				<li data-result={gap.result}>
					<i aria-hidden="true">{gap.result === 'fail' ? '✕' : '–'}</i>
					<span><b>{gap.title}</b><em>{gap.result === 'fail' ? '没做到' : '没验证'}</em>{#if gap.detail}<span class="rd-detail">{gap.detail}</span>{/if}</span>
				</li>
			{/each}
			{#if more}<li class="rd-more">还有 {more} 条，在协作台的验收里看</li>{/if}
		</ul>
	{:else}
		<p class="rd-head"><b>{release.state === 'held' ? '发布被扣下了' : '没有自动发布'}</b>{#if release.reason}：{release.reason}{/if}</p>
	{/if}
	<div class="rd-acts">
		{#if gaps.length}
			<button
				type="button"
				class="tm-btn-primary !py-1.5 !text-xs"
				disabled={!!busy || !canFill}
				on:click={fill}
				data-release-fill>{busy === 'fill' ? '正在加任务…' : '让团队补上'}</button
			>
		{/if}
		<button
			type="button"
			class="tm-btn-ghost !py-1.5 !text-xs"
			disabled={!!busy}
			on:click={() => (asking = true)}
			data-release-ship>{busy === 'ship' ? '启动中…' : '仍然发布'}</button
		>
	</div>
	{#if gaps.length}
		<p class="rd-hint" data-release-fill-hint>
			补上：点一下就加任务开做，只补上面{(release.gaps_total ?? gaps.length) > 1 ? `这 ${release.gaps_total ?? gaps.length} 条` : '这一条'}，做完重新验收。
		</p>
	{/if}
</section>

<ConfirmDialog
	bind:show={asking}
	title="没过验收，仍然发布？"
	cancelLabel="先不发布"
	confirmLabel="仍然发布"
	on:confirm={ship}
>
	<p class="text-sm text-gray-600 dark:text-gray-300" data-release-ask>
		{gaps.length ? `${names}还没有做到或没有验证，发布后不会自动补上。` : release.reason ? `${release.reason}。` : ''}会合并、推送并部署到线上。
	</p>
</ConfirmDialog>

<style>
	.rd {
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 0.5rem;
		font-size: 12.5px;
		line-height: 1.6;
		color: hsl(var(--tm-ink) / 0.86);
		overflow-wrap: anywhere;
	}
	.rd p {
		margin: 0;
	}
	.rd b {
		font-weight: 600;
		color: hsl(var(--tm-ink));
	}
	.rd-hint {
		font-size: 11.5px;
		color: hsl(var(--tm-muted));
	}
	.rd-list {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.rd-list > li {
		--rd-tone: var(--tm-warn);
		display: flex;
		min-width: 0;
		gap: 0.45rem;
	}
	.rd-list > li[data-result='fail'] {
		--rd-tone: var(--tm-bad);
	}
	.rd-list i {
		flex: none;
		width: 1rem;
		text-align: center;
		font-style: normal;
		font-weight: 700;
		color: hsl(var(--rd-tone));
	}
	.rd-list em {
		margin-left: 0.4rem;
		font-size: 11.5px;
		font-style: normal;
		color: hsl(var(--rd-tone));
	}
	.rd-detail {
		display: -webkit-box;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		color: hsl(var(--tm-muted));
	}
	.rd-more {
		padding-left: 1.45rem;
		color: hsl(var(--tm-muted));
	}
	.rd-acts {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
</style>
