<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { toast } from 'svelte-sonner';

	import { controlTeam, type QuotaHold } from '$lib/apis/teams';
	import QuotaCard from './QuotaCard.svelte';
	import { groupHolds, holdKey } from './quota';

	/**
	 * 额度受限，等你决定: every quota pause of a team (or, without `teamId`, of all teams), one card
	 * per spent account. What one account stopped is one decision: all of it waits, or 「逐个决定」 gives
	 * each task a card of its own. 「暂停整个团队」 is here because it is the other thing to decide
	 * while part of the team cannot go on.
	 */
	export let holds: QuotaHold[] = [];
	export let teamId = '';
	export let project = '';
	/** the team's dispatching: 'running' offers 暂停整个团队, 'paused' says it is on */
	export let teamState = '';
	/** how many other tasks cannot start before these are done */
	export let waiting = 0;
	export let compact = false;

	const dispatch = createEventDispatcher<{ changed: void }>();
	let apart: Record<string, boolean> = {};
	let pausing = false;

	$: groups = groupHolds(holds);
	$: cards = groups.flatMap((g) =>
		g.holds.length > 1 && apart[g.key]
			? g.holds.map((h, i) => ({ key: holdKey(h), holds: [h], group: g, head: i === 0 }))
			: [{ key: g.key, holds: g.holds, group: g, head: true }]
	);
	$: asking = holds.some((h) => h.state !== 'waiting');

	const pause = async (action: 'pause' | 'resume') => {
		if (pausing || !teamId) return;
		pausing = true;
		try {
			await controlTeam(localStorage.token, teamId, action);
			toast.success(action === 'pause' ? '整个团队已暂停派发，在跑的任务会做完手上这一步' : '团队已恢复派发');
			dispatch('changed');
		} catch (error) {
			toast.error(`${(error as Error)?.message ?? error}`);
		} finally {
			pausing = false;
		}
	};
</script>

{#if cards.length}
	<div class="qd" data-quota-decision>
		{#each cards as card (card.key)}
			<QuotaCard holds={card.holds} {teamId} {project} {compact} on:changed>
				<svelte:fragment slot="aside">
					{#if card.head && card.group.holds.length > 1}
						<button
							type="button"
							class="tm-btn-ghost ml-auto !px-2 !py-1 !text-2xs"
							on:click={() => (apart = { ...apart, [card.group.key]: !apart[card.group.key] })}
							data-quota-split
							>{apart[card.group.key] ? `${card.group.holds.length} 个一起决定` : '逐个决定'}</button
						>
					{/if}
				</svelte:fragment>
			</QuotaCard>
		{/each}
		{#if teamId && (waiting || (asking && ['running', 'paused'].includes(teamState)))}
			<div class="qd-foot">
				<span>
					{teamState === 'paused'
						? '整个团队已暂停派发。'
						: waiting
							? `有 ${waiting} 个后续任务等着它，会先停住；不依赖它的照常继续。`
							: '不依赖它的任务照常继续。'}
				</span>
				{#if teamState === 'running' && asking}
					<button type="button" class="tm-btn-ghost !text-xs" disabled={pausing} on:click={() => pause('pause')} data-quota-pause-team
						>{pausing ? '处理中…' : '暂停整个团队'}</button
					>
				{:else if teamState === 'paused'}
					<button type="button" class="tm-btn-ghost !text-xs" disabled={pausing} on:click={() => pause('resume')} data-quota-resume-team
						>{pausing ? '处理中…' : '恢复派发其他任务'}</button
					>
				{/if}
			</div>
		{/if}
	</div>
{/if}

<style>
	.qd {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		min-width: 0;
	}
	.qd-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.4rem 0.75rem;
		padding: 0 0.25rem;
		font-size: 0.75rem;
		color: hsl(var(--tm-muted));
	}
</style>
