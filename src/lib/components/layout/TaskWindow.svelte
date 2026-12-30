<script lang="ts">
	import { onDestroy, onMount } from 'svelte';

	import {
		answerTaskInboxAsk,
		getTaskInbox,
		getTaskInboxAsk,
		type TaskInboxAsk,
		type TaskInboxItem
	} from '$lib/apis/hermes';
	import { getTeam, sendTeamMessage, type LiveTask } from '$lib/apis/teams';
	import RunQuestionCard from '$lib/components/chat/MessageInput/RunQuestionCard.svelte';
	import StatusChip from '$lib/components/teams/StatusChip.svelte';
	import { formatError } from '$lib/utils/format-error';
	import { refreshHermesActivitySoon } from '$lib/utils/hermes-activity';
	import { parseMemberQuestions, parseRunQuestions, type RunQuestion } from '$lib/utils/run-questions';
	import { inboxChipStatus } from '$lib/utils/status-chip-map';
	import { clearSuggestionDraft } from '$lib/utils/suggestion-drafts';
	import { taskKey, taskWindowRows, type TaskWindowRows } from '$lib/utils/task-window-rows';

	/** The window this is drawn in: its timers keep their pace while the page's tab is hidden. */
	export let host: Window = window;
	/** Bring the page forward on this address. */
	export let onOpen: (href: string) => void = () => {};

	const POLL_MS = 10_000;
	const FLASH_MS = 8_000;
	const SOURCE_LABEL: Record<string, string> = { telegram: 'Telegram', qqbot: 'QQ', cli: 'CLI' };

	type Ask = Exclude<TaskInboxAsk, { type: 'question' }> | {
		type: 'question';
		draft: string;
		runner: string;
		questions: RunQuestion[];
		send: (text: string) => Promise<unknown>;
		member: boolean;
	};

	const openedAt = Date.now();
	let rows: TaskWindowRows | null = null;
	let error = '';
	let partial = false;
	let dismissed = new Set<string>();
	let flashing = new Set<string>();
	/** What each waiting task asks, by its row as it stands (a new round asks again). */
	let asks: Record<string, Ask | null> = {};
	let sending = '';
	let failed: Record<string, string> = {};
	let sent = new Set<string>();
	let alive = true;
	let loading = false;

	const askKey = (item: TaskInboxItem) => `${item.id}@${Math.round(item.timestamp)}`;
	const hrefOf = (item: TaskInboxItem) =>
		item.href || (item.session_id ? `/c/${encodeURIComponent(item.session_id)}` : '');

	const teamAsk = async (item: TaskInboxItem): Promise<Ask> => {
		const teamId = item.id.slice('team:'.length);
		const { live } = await getTeam(localStorage.token, teamId);
		for (const task of (live?.tasks ?? []) as LiveTask[]) {
			if (task.sub_status !== 'waiting_user' || task.quota) continue;
			const questions = parseMemberQuestions(
				String(task.current_run?.question || task.block_reason || '')
			);
			if (!questions.length) continue;
			return {
				type: 'question',
				draft: `team:${teamId}:${task.id}:${task.attempts ?? 0}`,
				runner: task.member,
				questions,
				member: true,
				send: (text) => sendTeamMessage(localStorage.token, teamId, task.id, text)
			};
		}
		return { type: 'open' };
	};
	const readAsk = async (item: TaskInboxItem): Promise<Ask> => {
		if (/^team:(?!group:)/.test(item.id) && item.kind === 'team') return teamAsk(item);
		if (!/^(hermes|runner-stat|video):/.test(item.id)) return { type: 'open' };
		const found = await getTaskInboxAsk(localStorage.token, item.id);
		if (found.type !== 'question') return found;
		const questions = parseRunQuestions(found.question);
		if (!questions.length) return { type: 'open' };
		return {
			type: 'question',
			draft: found.run_id,
			runner: found.runner,
			questions,
			member: false,
			send: (text) => answerTaskInboxAsk(localStorage.token, item.id, { text })
		};
	};
	const loadAsks = async (items: TaskInboxItem[]) => {
		const wanted = new Set(items.map(askKey));
		asks = Object.fromEntries(Object.entries(asks).filter(([key]) => wanted.has(key)));
		sent = new Set([...sent].filter((key) => wanted.has(key)));
		for (const item of items) {
			const key = askKey(item);
			if (asks[key] !== undefined) continue;
			asks = { ...asks, [key]: null };
			const found = await readAsk(item).catch((): Ask => ({ type: 'open' }));
			if (!alive) return;
			asks = { ...asks, [key]: found };
		}
	};

	const flash = (keys: string[]) => {
		if (!keys.length) return;
		flashing = new Set([...flashing, ...keys]);
		host.setTimeout(() => {
			flashing = new Set([...flashing].filter((key) => !keys.includes(key)));
		}, FLASH_MS);
	};

	const load = async () => {
		if (loading) return;
		loading = true;
		try {
			const inbox = await getTaskInbox(localStorage.token, 7);
			if (!alive) return;
			rows = taskWindowRows(inbox, rows, openedAt, dismissed);
			partial = Object.values(inbox.source_status ?? {}).includes('unavailable');
			error = '';
			flash(rows.fresh);
			void loadAsks(rows.attention);
		} catch (e) {
			if (alive)
				error =
					(e as Error)?.name === 'HermesSessionExpiredError'
						? '登录已过期，请回网页重新登录'
						: '暂时读不到，正在重试';
		} finally {
			loading = false;
		}
	};

	const reply = async (item: TaskInboxItem, work: () => Promise<unknown>, draft = '') => {
		const key = askKey(item);
		if (sending || sent.has(key)) return;
		sending = key;
		failed = { ...failed, [key]: '' };
		try {
			await work();
			sent = new Set([...sent, key]);
			if (draft) clearSuggestionDraft(draft);
			refreshHermesActivitySoon();
			host.setTimeout(load, 1500);
		} catch (e) {
			failed = { ...failed, [key]: formatError(e) };
		} finally {
			sending = '';
		}
	};
	const dismiss = (item: TaskInboxItem) => {
		const key = taskKey(item);
		dismissed = new Set([...dismissed, key]);
		if (rows) rows = { ...rows, ended: rows.ended.filter((row) => taskKey(row) !== key) };
	};
	const open = (item: TaskInboxItem) => {
		if (item.bucket === 'ended') dismiss(item);
		onOpen(hrefOf(item) || '/');
	};
	const from = (item: TaskInboxItem) =>
		[item.agent, SOURCE_LABEL[item.source]].filter(Boolean).join(' · ');

	let timer = 0;
	onMount(() => {
		void load();
		timer = host.setInterval(load, POLL_MS);
	});
	onDestroy(() => {
		alive = false;
		host.clearInterval(timer);
	});
</script>

<main
	class="h-[100dvh] overflow-y-auto bg-[var(--surface-base)] p-2.5 text-sm text-gray-900 dark:text-gray-100"
	data-halo-task-window
>
	{#if !rows}
		<p class="p-3 text-gray-500" role="status">{error || '正在读取任务…'}</p>
	{:else}
		{#if error || partial}
			<p class="mb-2 px-1 text-xs text-amber-700 dark:text-amber-300" role="status">
				{error || '有的来源暂时读不到，下面可能不全'}
			</p>
		{/if}

		{#each rows.attention as item (item.id)}
			{@const key = askKey(item)}
			{@const ask = asks[key]}
			<section class="row need" class:flash={flashing.has(taskKey(item))} data-halo-task-row={item.id}>
				<div class="flex items-start gap-2">
					<button type="button" class="name" on:click={() => open(item)}>{item.title}</button>
					<StatusChip status={inboxChipStatus(item)} label={item.status_label} />
				</div>
				{#if from(item)}<p class="sub">{from(item)}</p>{/if}
				{#if sent.has(key) || ask?.type === 'answered'}
					<p class="mt-1.5 text-xs text-emerald-700 dark:text-emerald-300" role="status">
						✓ 已经回答，等它接着做
					</p>
				{:else if ask?.type === 'question'}
					<div class="mt-2">
						<RunQuestionCard
							embedded={ask.member}
							questions={ask.questions}
							runner={ask.runner}
							runId={ask.draft}
							sending={sending === key}
							onSend={(text) =>
								ask?.type === 'question' && void reply(item, () => ask.send(text), ask.draft)}
						/>
					</div>
				{:else if ask?.type === 'approval'}
					{#if ask.description}<p class="sub">{ask.description}</p>{/if}
					<pre class="command">{ask.command}{ask.cut ? '\n…（还有，打开对话看全）' : ''}</pre>
					<div class="mt-2 flex flex-wrap gap-1.5">
						{#each ask.choices as choice (choice.key)}
							<button
								type="button"
								class={choice.key === 'once'
									? 'workspace-primary-button !min-h-8 px-3 !py-1 text-xs'
									: 'workspace-chip !min-h-8 !py-1'}
								disabled={sending === key}
								on:click={() =>
									ask?.type === 'approval' &&
									void reply(item, () =>
										answerTaskInboxAsk(localStorage.token, item.id, {
											choice: choice.key,
											ref: ask.ref
										})
									)}>{choice.label}</button
							>
						{/each}
					</div>
				{:else}
					<p class="sub line-clamp-2">{ask === null ? '正在读取要你决定的内容…' : item.summary}</p>
					{#if ask}
						<button type="button" class="workspace-chip mt-2 !min-h-8 !py-1" on:click={() => open(item)}
							>去处理</button
						>
					{/if}
				{/if}
				{#if failed[key]}
					<p class="mt-1.5 text-xs text-red-600 dark:text-red-400" role="alert">{failed[key]}</p>
				{/if}
			</section>
		{/each}

		{#each rows.ended as item (taskKey(item))}
			<section
				class="row {item.status === 'failed' ? 'bad' : 'done'}"
				class:flash={flashing.has(taskKey(item))}
				data-halo-task-row={item.id}
			>
				<div class="flex items-start gap-2">
					<button type="button" class="name" on:click={() => open(item)}>{item.title}</button>
					<StatusChip
						status={item.status === 'done' ? 'done' : inboxChipStatus(item)}
						label={item.status_label}
					/>
				</div>
				<div class="mt-2 flex gap-1.5">
					<button type="button" class="workspace-chip !min-h-8 !py-1" on:click={() => open(item)}
						>看结果</button
					>
					<button type="button" class="workspace-chip !min-h-8 !py-1" on:click={() => dismiss(item)}
						>知道了</button
					>
				</div>
			</section>
		{/each}

		{#each rows.running as item (item.id)}
			<section class="row" data-halo-task-row={item.id}>
				<div class="flex items-start gap-2">
					<button type="button" class="name" on:click={() => open(item)}>{item.title}</button>
					<StatusChip status="running" label={item.status_label} />
				</div>
				{#if item.summary}<p class="sub">{item.summary}</p>{/if}
				{#if item.activity}<p class="sub line-clamp-2">在做：{item.activity}</p>{/if}
			</section>
		{/each}

		{#if !rows.attention.length && !rows.running.length && !rows.ended.length}
			<p class="p-6 text-center leading-6 text-gray-500 dark:text-gray-400">
				现在没有任务在跑。<br />有新任务会自动出现在这里。
			</p>
		{/if}
	{/if}
</main>

<style>
	.row {
		margin-bottom: 0.5rem;
		min-width: 0;
		border-radius: 0.75rem;
		border: 1px solid rgb(128 128 128 / 0.22);
		background: rgb(128 128 128 / 0.07);
		padding: 0.6rem 0.7rem;
	}
	.need {
		border-color: rgb(245 158 11 / 0.5);
		background: rgb(245 158 11 / 0.08);
	}
	.done {
		border-color: rgb(16 185 129 / 0.5);
		background: rgb(16 185 129 / 0.09);
	}
	.bad {
		border-color: rgb(239 68 68 / 0.5);
		background: rgb(239 68 68 / 0.08);
	}
	.name {
		min-width: 0;
		flex: 1;
		overflow-wrap: anywhere;
		text-align: start;
		font-weight: 600;
		line-height: 1.35;
	}
	.name:hover {
		text-decoration: underline;
	}
	.sub {
		margin-top: 0.2rem;
		overflow-wrap: anywhere;
		font-size: 0.75rem;
		line-height: 1.45;
		opacity: 0.75;
	}
	.command {
		margin-top: 0.4rem;
		max-height: 9rem;
		overflow: auto;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		border-radius: 0.5rem;
		background: rgb(128 128 128 / 0.14);
		padding: 0.45rem 0.55rem;
		font-size: 0.75rem;
	}
	/* a task that just ended, or just began to wait: noticed from the corner of the eye */
	.flash {
		box-shadow: 0 0 0 2px var(--flash);
		animation: flash 1s ease-in-out 6;
	}
	.need.flash {
		--flash: rgb(217 119 6);
	}
	.done.flash {
		--flash: rgb(5 150 105);
	}
	.bad.flash {
		--flash: rgb(220 38 38);
	}
	@keyframes flash {
		50% {
			box-shadow: 0 0 0 5px var(--flash);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.flash {
			animation: none;
		}
	}
</style>
