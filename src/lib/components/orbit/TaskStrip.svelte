<script lang="ts">
	// The games are what one does while a task runs: say how it is going, and when it is over.
	import { onDestroy } from 'svelte';
	import { hermesBackgroundRuns } from '$lib/stores';
	import { artUrl } from './art';
	import { crew, pilotOf } from './orbit';
	import { buzz, play } from './sfx';
	import { taskNews } from './ui';

	export let onOpen: (chatId: string) => void;
	export let onFinished: () => void = () => {};
	/** in a game: only the news, not the running state */
	export let quiet = false;

	type Row = { run_id: string; agent: string; chat_id: string; started_at?: number | null };
	let ended: Row[] = [];
	let before: Row[] = [];
	let now = Date.now() / 1000;
	const clock = setInterval(() => (now = Date.now() / 1000), 15_000);

	const off = hermesBackgroundRuns.subscribe((rows) => {
		const gone = before.filter((old) => !rows.some((r) => r.run_id === old.run_id));
		before = rows.map(({ run_id, agent, chat_id, started_at }) => ({ run_id, agent, chat_id, started_at }));
		if (!gone.length) return;
		ended = [...ended, ...gone];
		play('win');
		buzz([60, 60, 60]);
		taskNews.update((n) => n + 1);
		onFinished();
	});
	onDestroy(() => {
		clearInterval(clock);
		off();
	});

	const face = (agent: string) => artUrl(`face-${Math.max(0, pilotOf(agent))}`);
	const name = (agent: string) => crew[pilotOf(agent)]?.name ?? agent;
	const minutes = (row: Row) => (row.started_at ? Math.max(0, Math.round((now - row.started_at) / 60)) : 0);
</script>

{#each ended as row (row.run_id)}
	<div class="news" role="status">
		<img src={face(row.agent)} alt="" />
		<span><b>{name(row.agent)}</b> 的任务结束了</span>
		<button type="button" class="g-btn is-mint is-small" on:click={() => onOpen(row.chat_id)}>去看报告</button>
		<button type="button" class="g-x" aria-label="知道了" on:click={() => (ended = ended.filter((r) => r !== row))}>×</button>
	</div>
{/each}
{#if !quiet && before.length}
	<div class="now">
		{#each before.slice(0, 3) as row (row.run_id)}
			<button type="button" on:click={() => onOpen(row.chat_id)}>
				<img src={face(row.agent)} alt="" />
				<span>{name(row.agent)} 正在干活{minutes(row) ? ` · ${minutes(row)} 分钟` : ''}</span>
			</button>
		{/each}
	</div>
{/if}

<style>
	.news,
	.now {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 12px;
	}
	.news {
		background: #d5f7e4;
		border-bottom: 3px solid var(--ink);
	}
	.news span {
		flex: 1;
		min-width: 0;
	}
	.now {
		flex-wrap: wrap;
		padding: 8px 14px 0;
	}
	.now button {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 32px;
		padding: 2px 12px 2px 3px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #fffdf8;
		color: var(--ink);
		font-size: 12.5px;
		font-weight: 700;
	}
	img {
		width: 28px;
		height: 28px;
		border-radius: 50%;
		border: 2px solid var(--ink);
		object-fit: cover;
	}
</style>
