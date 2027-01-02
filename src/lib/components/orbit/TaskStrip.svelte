<script lang="ts">
	// The games are what one does while anything runs (background runners, 精答, 讨论, 生图, 视频,
	// 协作, 普通对话, or a pending command approval): show what is running, pause clock games when
	// anything finishes or needs attention, and jump straight back with one tap.
	import { onDestroy } from 'svelte';
	import { hermesActiveRuns, hermesBackgroundRuns, workActivity } from '$lib/stores';
	import { artUrl } from './art';
	import { buzz, play } from './sfx';
	import {
		collectWatchItems,
		diffWatch,
		runningCaption,
		type WatchItem,
		type WatchNotice
	} from './task-watch';
	import { resting, taskNews } from './ui';

	/** Accepts either a bare chatId or an in-app href ("/answer/...", "/teams/...", "/c/..."). */
	export let onOpen: (target: string) => void;
	export let onFinished: () => void = () => {};
	/** in a game: only the news, not the running state */
	export let quiet = false;

	let notices: WatchNotice[] = [];
	let live: WatchItem[] = [];
	let initialized = false;
	let now = Date.now() / 1000;
	const clock = setInterval(() => (now = Date.now() / 1000), 15_000);

	let runners = $hermesBackgroundRuns ?? [];
	let work = $workActivity ?? [];
	let activeRuns = $hermesActiveRuns ?? [];

	function sync() {
		const next = collectWatchItems(runners, work, activeRuns);
		if (!initialized) {
			initialized = true;
			live = next;
			// If an approval is already waiting the moment 星港 opens, surface it immediately.
			const urgent = next
				.filter((item) => item.kind === 'approval')
				.map((item) => ({
					key: `wait:${item.key}`,
					kind: item.kind,
					urgent: true,
					text: item.title ? `命令等你审批：${item.title.slice(0, 26)}` : '有一条命令等你审批',
					action: '去审批',
					href: item.href,
					icon: item.icon
				}));
			if (urgent.length) {
				notices = urgent;
			}
			return;
		}
		const fresh = diffWatch(live, next);
		live = next;
		// Clear approval/waiting banners once the item is no longer waiting.
		const stillWaiting = new Set(next.filter((i) => i.state === 'waiting').map((i) => `wait:${i.key}`));
		notices = notices.filter((n) => !n.urgent || stillWaiting.has(n.key));
		if (!fresh.length) return;
		const existing = new Set(notices.map((n) => n.key));
		const added = fresh.filter((n) => !existing.has(n.key));
		if (!added.length) return;
		notices = [...notices, ...added];
		// put aside: the page one is on tells it itself
		if (!$resting) {
			play(added.some((n) => n.urgent) ? 'snap' : 'win');
			buzz(added.some((n) => n.urgent) ? [45, 35, 45] : [60, 60, 60]);
		}
		taskNews.update((n) => n + 1);
		if (added.some((n) => n.kind === 'runner')) onFinished();
	}

	const offRunners = hermesBackgroundRuns.subscribe((rows) => {
		runners = rows ?? [];
		sync();
	});
	const offWork = workActivity.subscribe((rows) => {
		work = rows ?? [];
		sync();
	});
	const offActive = hermesActiveRuns.subscribe((rows) => {
		activeRuns = rows ?? [];
		sync();
	});

	onDestroy(() => {
		clearInterval(clock);
		offRunners();
		offWork();
		offActive();
	});

	const dismiss = (key: string) => {
		notices = notices.filter((n) => n.key !== key);
	};
</script>

{#each notices as row (row.key)}
	<div class="news" class:is-urgent={row.urgent} role="status" data-halo-port-notice={row.kind}>
		<img src={artUrl(row.icon)} alt="" />
		<span>{row.text}</span>
		{#if row.href}
			<button type="button" class="g-btn is-small {row.urgent ? 'is-gold' : 'is-mint'}" on:click={() => onOpen(row.href)}>{row.action}</button>
		{/if}
		<button type="button" class="g-x" aria-label="知道了" on:click={() => dismiss(row.key)}>×</button>
	</div>
{/each}
{#if !quiet && live.length}
	<div class="now" data-halo-port-live>
		{#each live.slice(0, 4) as row (row.key)}
			<button type="button" class:is-wait={row.state === 'waiting'} on:click={() => row.href && onOpen(row.href)}>
				<img src={artUrl(row.icon)} alt="" />
				<span>{runningCaption(row, now)}</span>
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
		font-weight: 700;
	}
	.news.is-urgent {
		background: #ffe7b8;
	}
	.news span {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.now {
		flex-wrap: wrap;
		padding: 8px 14px 0;
	}
	.now button {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 34px;
		padding: 2px 12px 2px 3px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #fffdf8;
		color: var(--ink);
		font-size: 12.5px;
		font-weight: 700;
	}
	.now button.is-wait {
		background: #fff0cc;
	}
	img {
		width: 28px;
		height: 28px;
		border-radius: 50%;
		border: 2px solid var(--ink);
		object-fit: cover;
	}
</style>
