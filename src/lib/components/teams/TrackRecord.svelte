<script lang="ts">
	// One line of 战绩 beside where an executor is picked; a press lists which runs it counts.
	import Modal from '$lib/components/common/Modal.svelte';
	import type { TeamRecord } from '$lib/apis/teams';
	import { runnerLabel } from './model';
	import { timeAgo } from './clock';
	import { recordLine, recordOf, spentText, teamRecords } from './track-record';

	export let executor: string;
	/** `step:<role>` or `kind:<kind>` */
	export let group: string;
	/** the kind in words, for one it never did (the plugin names the others) */
	export let label = '';

	const records = teamRecords();
	let open = false;

	$: record = recordOf($records, executor, group);
	$: what = record?.label || label;
	const how = (item: TeamRecord['items'][number]) =>
		!item.done ? '没做完' : item.passed === true ? '一次过审' : item.passed === false ? '被打回' : item.failed ? `重来 ${item.failed} 次` : '做完';
</script>

{#if $records && group}
	{#if record}
		<button type="button" class="line" on:click={() => (open = true)} data-track-record={group}
			><span>{what ? `${what} · ` : ''}{recordLine(record, $records.min)}</span><i aria-hidden="true">看是哪几次</i></button
		>
	{:else}
		<p class="line" data-track-record={group}>{what ? `${what} · ` : ''}{recordLine(null, $records.min)}</p>
	{/if}
{/if}

{#if record && open}
	<Modal bind:show={open} size="sm">
		<div class="list" data-track-record-list>
			<header>
				<b>{runnerLabel(executor)} · {what}</b>
				<button type="button" aria-label="关闭" on:click={() => (open = false)}>✕</button>
			</header>
			<p>
				只算你自己的协作里同类的活，最近 {$records?.recent} 次。停下来问你、等额度、没能启动都不算失败。难的活常派给同一个，数字不宜直接比高低。
			</p>
			<ol>
				{#each record.items as item (`${item.team_id}${item.key}`)}
					<li data-how={how(item)}>
						<svelte:element this={item.open === false ? 'span' : 'a'} class="go" href={item.open === false ? undefined : `/teams/${item.team_id}`}>
							<b>{item.title || item.key}</b>
							<small>{[item.team, timeAgo(item.at), item.seconds ? spentText(item.seconds) : ''].filter(Boolean).join(' · ')}</small>
						</svelte:element>
						<span class="how">{how(item)}</span>
					</li>
				{/each}
			</ol>
		</div>
	</Modal>
{/if}

<style>
	.line {
		display: flex;
		width: 100%;
		min-width: 0;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0 8px;
		margin: 6px 0 0;
		color: var(--color-gray-500);
		font-size: 11.5px;
		font-variant-numeric: tabular-nums;
		line-height: 1.5;
		text-align: left;
	}
	button.line {
		padding: 4px 0;
		margin: 2px 0 -4px;
	}
	.line i {
		flex: none;
		font-style: normal;
		text-decoration: underline;
		text-decoration-color: rgb(107 114 128 / 0.5);
		text-underline-offset: 3px;
	}
	.list {
		display: flex;
		max-height: calc(100dvh - 48px);
		flex-direction: column;
		gap: 8px;
		padding: 14px 16px 16px;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	header b {
		font-size: 15px;
		font-weight: 680;
	}
	header button {
		width: 40px;
		height: 40px;
		margin: -6px -8px -6px 0;
		border-radius: 12px;
		color: var(--color-gray-500);
	}
	p {
		margin: 0;
		color: var(--color-gray-500);
		font-size: 12.5px;
		line-height: 1.6;
	}
	ol {
		margin: 0;
		padding: 0;
		overflow-y: auto;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: 12px;
		border-top: 1px solid rgb(107 114 128 / 0.16);
	}
	.go {
		min-width: 0;
		flex: 1;
		padding: 9px 0;
	}
	.go b,
	.go small {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.go b {
		font-size: 13.5px;
		font-weight: 560;
	}
	a.go:hover b {
		text-decoration: underline;
	}
	.go small {
		color: var(--color-gray-500);
		font-size: 12px;
	}
	.how {
		flex: none;
		color: var(--color-gray-500);
		font-size: 12.5px;
	}
	@media (pointer: coarse) {
		button.line {
			min-height: 40px;
			align-items: center;
		}
	}
</style>
