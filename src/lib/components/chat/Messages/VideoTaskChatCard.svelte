<script lang="ts">
	/**
	 * 视频工作台 task on its chat's reply (``video_task``): the workbench's card for this chat,
	 * read again while the video is being made. The reply under it streams Hermes' own work.
	 * Answers from the card (画面小样, a question, 再改一版, 继续 / 换 X 接手) are taken on the card that stands for
	 * the task's current round (`cardMessageId`); earlier rounds' cards only show it.
	 */
	import { onDestroy, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';

	import { getVideoTask, stopVideoTask, videoTaskLive, type VideoTask } from '$lib/apis/video-studio';
	import VideoTaskCard from '$lib/components/workspace/VideoTaskCard.svelte';

	export let chatId: string;
	/** The reply this card is on ('' when not known: the card takes answers). */
	export let messageId = '';
	/**
	 * Changes when the chat moves on (a new message, this reply done): the task may have been
	 * answered in the chat or on Telegram, so it is read again once, shortly after. No polling.
	 */
	export let refreshKey = '';

	const POLL_MS = { running: 3000, background: 10000 };
	const POLL_HIDDEN_MS = 30000;
	const REFRESH_DELAY_MS = 1000;

	let task: VideoTask | null = null;
	let stopping = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let destroyed = false;
	let refreshTimer: ReturnType<typeof setTimeout> | null = null;
	let seenKey: string | null = null;

	const schedule = () => {
		if (timer) clearTimeout(timer);
		if (destroyed || !videoTaskLive(task)) return;
		const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
		timer = setTimeout(load, hidden ? POLL_HIDDEN_MS : POLL_MS[task!.state as 'running' | 'background']);
	};

	const load = async () => {
		try {
			task = await getVideoTask(localStorage.token, chatId);
		} catch (error) {
			if ((error as any)?.status === 404) return; // not a task (any more): no card
			console.warn('video task unavailable', error);
		}
		schedule();
	};

	const stop = async (event: CustomEvent<VideoTask>) => {
		const seen = event.detail;
		if (stopping || !seen.stopRef || seen.chatId !== chatId) return;
		stopping = true;
		try {
			task = await stopVideoTask(localStorage.token, seen.chatId, seen.stopRef);
		} catch (error) {
			const detail = error && typeof error === 'object' && 'detail' in error ? error.detail : error;
			toast.error(String(detail));
			void load();
		} finally {
			stopping = false;
		}
		schedule();
	};

	const updated = (event: CustomEvent<VideoTask>) => {
		if (event.detail.chatId !== chatId) return;
		task = event.detail;
		schedule();
	};

	// 找茬 is played in the video workbench's player
	const hunt = async (event: CustomEvent<VideoTask>) => {
		const { goto } = await import('$app/navigation');
		void goto(`/workspace/videos?task=${encodeURIComponent(event.detail.chatId)}&hunt=1`);
	};

	$: interactive = !messageId || !task?.cardMessageId || task.cardMessageId === messageId;

	// the first key is the one the card opened with; changes close together are read once
	const refreshSoon = (key: string) => {
		if (seenKey === null || key === seenKey) {
			seenKey = key;
			return;
		}
		seenKey = key;
		if (refreshTimer) clearTimeout(refreshTimer);
		refreshTimer = setTimeout(() => {
			refreshTimer = null;
			if (!destroyed) void load();
		}, REFRESH_DELAY_MS);
	};
	$: refreshSoon(refreshKey);

	// back in the foreground: a task being made, one waiting for an answer given elsewhere, or one
	// that halted (it may have been taken over or resumed on Telegram meanwhile)
	const onVisibility = () => {
		if (
			document.visibilityState === 'visible' &&
			(videoTaskLive(task) || task?.state === 'replied' || task?.state === 'failed' || task?.state === 'stopped')
		)
			load();
	};

	onMount(() => {
		load();
		document.addEventListener('visibilitychange', onVisibility);
	});
	onDestroy(() => {
		destroyed = true;
		if (timer) clearTimeout(timer);
		if (refreshTimer) clearTimeout(refreshTimer);
		if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
	});
</script>

{#if task}
	<div class="my-2">
		<VideoTaskCard {task} where="chat" {stopping} {interactive} on:stop={stop} on:updated={updated} on:hunt={hunt} />
	</div>
{/if}
