<script lang="ts">
	/**
	 * Answering a video task from its card (backend utils/video_tasks.py reply): the 画面小样 it
	 * waits on (pictures here, or where they are on the home PC) with 就按这个做 / 按意见改小样, the
	 * question it asked with 回复, or 再改一版 for a finished one. The answer becomes the chat's next
	 * message — back to the runner's own session when a runner made the round — and the card
	 * follows the task to that round (`updated`).
	 */
	import { createEventDispatcher } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { v4 as uuid } from 'uuid';

	import {
		getVideoTask,
		replyVideoTask,
		type VideoReplyAction,
		type VideoTask
	} from '$lib/apis/video-studio';
	import { copyToClipboard } from '$lib/utils';

	export let task: VideoTask;

	const dispatch = createEventDispatcher<{ updated: VideoTask }>();

	let text = '';
	let sending: VideoReplyAction | null = null;
	let error = '';
	let revising = false;
	let preview: { url: string; name: string } | null = null;

	$: waiting = task.state === 'replied' ? (task.waiting ?? null) : null;
	$: samples = task.samples ?? { paths: [], images: [] };
	$: canAgain = task.state === 'done';
	// a new round (or a new task shown in this card) starts with an empty box
	let round = '';
	$: if (task.messageId !== round) {
		round = task.messageId;
		error = '';
		revising = false;
	}

	const send = async (action: VideoReplyAction) => {
		if (sending) return;
		const said = text.trim();
		if (action !== 'approve' && !said) {
			error = action === 'revise' ? '写下小样要怎么改' : action === 'again' ? '写下这一版要怎么改' : '写下你的回复';
			return;
		}
		sending = action;
		error = '';
		try {
			const next = await replyVideoTask(localStorage.token, task.chatId, {
				action,
				text: said,
				expectedRef: task.messageId,
				clientKey: uuid().replace(/-/g, '')
			});
			text = '';
			revising = false;
			toast.success(action === 'approve' ? '已确认小样，开始批量制作' : '已发给制作者');
			dispatch('updated', next);
		} catch (err) {
			const detail = err && typeof err === 'object' && 'detail' in err ? (err as { detail: unknown }).detail : err;
			error = typeof detail === 'string' && detail.trim() ? detail : '没能发出去，文字还在，稍后再试';
			toast.error(error);
			if ((err as { status?: number })?.status === 409) {
				// the task moved on (or is still being made): show it as it is now
				try {
					dispatch('updated', await getVideoTask(localStorage.token, task.chatId));
				} catch {
					/* the card refreshes on its own */
				}
			}
		} finally {
			sending = null;
		}
	};

	const copy = async (path: string) => {
		if (await copyToClipboard(path)) toast.success('已复制路径');
		else toast.error('没能复制，请手动选中路径');
	};

	const onKey = (event: KeyboardEvent) => {
		if (event.key === 'Escape' && preview) preview = null;
	};
</script>

<svelte:window on:keydown={onKey} />

{#if waiting || canAgain}
	<div class="wb-shell-foot space-y-2 text-xs text-gray-600 dark:text-gray-300" data-video-task-reply={waiting ?? 'again'}>
		{#if waiting === 'sample'}
			<div class="font-medium text-gray-900 dark:text-gray-100">画面小样</div>
			{#if samples.images.length}
				<div class="vtr-thumbs" data-video-task-samples>
					{#each samples.images as image (image.url)}
						<button
							type="button"
							class="vtr-thumb"
							title="看大图：{image.name}"
							on:click={() => (preview = image)}
							data-video-task-sample={image.url}
						>
							<img src={image.url} alt={image.name} loading="lazy" />
						</button>
					{/each}
				</div>
			{/if}
			{#if samples.paths.length}
				<p class="text-2xs text-gray-500 dark:text-gray-400">在家里电脑上打开看：</p>
				{#each samples.paths as path (path)}
					<div class="flex min-w-0 items-center gap-2">
						<code class="sc-well min-w-0 flex-1 truncate !rounded-md !px-1.5 !py-0.5" title={path}>{path}</code>
						<button
							type="button"
							class="tm-btn-ghost shrink-0 !px-2 !py-0.5 !text-2xs"
							on:click={() => copy(path)}
							data-video-task-sample-copy={path}>复制</button
						>
					</div>
				{/each}
			{/if}
			{#if !samples.images.length && !samples.paths.length}
				<p class="text-2xs text-gray-500 dark:text-gray-400">小样在对话里，打开对话看。</p>
			{/if}
		{/if}
		{#if waiting && task.question}
			<p class="sc-well whitespace-pre-wrap break-words !rounded-lg px-2.5 py-2 leading-5 text-gray-800 dark:text-gray-100" data-video-task-question>
				{task.question}
			</p>
		{/if}

		{#if waiting || revising}
			<label class="sr-only" for="vtr-{task.chatId}">
				{waiting === 'sample' ? '对小样的意见（可不写）' : waiting === 'question' ? '你的回复' : '这一版要怎么改'}
			</label>
			<textarea
				id="vtr-{task.chatId}"
				bind:value={text}
				rows="2"
				maxlength="4000"
				disabled={!!sending}
				placeholder={waiting === 'sample'
					? '满意直接点「就按这个做」（也可以补充要求）；要改就写下意见'
					: waiting === 'question'
						? '写下你的回复'
						: '这一版要怎么改：哪一段、改成什么样'}
				class="sc-well block w-full resize-y !rounded-lg px-2.5 py-2 text-sm leading-5 text-gray-900 outline-none placeholder:text-gray-400 disabled:opacity-60 dark:text-gray-100"
				data-video-task-reply-text
			/>
		{/if}
		{#if error}
			<p role="alert" class="text-2xs text-red-600 dark:text-red-400" data-video-task-reply-error>{error}</p>
		{/if}
		<div class="flex flex-wrap items-center gap-2">
			{#if waiting === 'sample'}
				<button
					type="button"
					class="tm-btn-primary !px-3 !py-1.5 !text-xs"
					disabled={!!sending}
					on:click={() => send('approve')}
					data-video-task-approve>{sending === 'approve' ? '发送中…' : '就按这个做'}</button
				>
				<button
					type="button"
					class="tm-btn-ghost !px-3 !py-1.5 !text-xs"
					disabled={!!sending || !text.trim()}
					title={text.trim() ? undefined : '先写下要怎么改'}
					on:click={() => send('revise')}
					data-video-task-revise>{sending === 'revise' ? '发送中…' : '按意见改小样'}</button
				>
			{:else if waiting === 'question'}
				<button
					type="button"
					class="tm-btn-primary !px-3 !py-1.5 !text-xs"
					disabled={!!sending || !text.trim()}
					on:click={() => send('answer')}
					data-video-task-answer>{sending === 'answer' ? '发送中…' : '回复'}</button
				>
			{:else if revising}
				<button
					type="button"
					class="tm-btn-primary !px-3 !py-1.5 !text-xs"
					disabled={!!sending || !text.trim()}
					on:click={() => send('again')}
					data-video-task-again-send>{sending === 'again' ? '发送中…' : '按意见再改一版'}</button
				>
				<button
					type="button"
					class="tm-btn-ghost !px-3 !py-1.5 !text-xs"
					disabled={!!sending}
					on:click={() => {
						revising = false;
						error = '';
					}}>取消</button
				>
			{:else}
				<button
					type="button"
					class="tm-btn-ghost !px-3 !py-1.5 !text-xs"
					title="在原来的工程上改，做好交付新的一版（旧的一版保留）"
					on:click={() => (revising = true)}
					data-video-task-revise-open>再改一版</button
				>
			{/if}
		</div>
	</div>
{/if}

{#if preview}
	<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-noninteractive-element-interactions -->
	<div
		class="vtr-preview"
		role="dialog"
		aria-modal="true"
		aria-label="小样大图：{preview.name}"
		on:click={() => (preview = null)}
		data-video-task-sample-preview
	>
		<img src={preview.url} alt={preview.name} />
		<button type="button" class="vtr-close" aria-label="关闭" on:click|stopPropagation={() => (preview = null)}>×</button>
	</div>
{/if}

<style>
	.vtr-thumbs {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(5.5rem, 1fr));
		gap: 0.5rem;
	}
	@media (min-width: 600px) {
		.vtr-thumbs {
			grid-template-columns: repeat(auto-fill, minmax(7.5rem, 1fr));
		}
	}
	.vtr-thumb {
		display: block;
		aspect-ratio: 1;
		overflow: hidden;
		border-radius: 0.6rem;
		background: hsl(var(--tm-line, 220 14% 90%));
	}
	.vtr-thumb img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.vtr-thumb:focus-visible {
		outline: 2px solid hsl(var(--tm-accent, 210 90% 55%));
		outline-offset: 2px;
	}
	.vtr-preview {
		position: fixed;
		inset: 0;
		z-index: 9999;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 1rem;
		background: rgb(0 0 0 / 0.82);
	}
	.vtr-preview img {
		max-width: 100%;
		max-height: calc(100dvh - 2rem);
		object-fit: contain;
		border-radius: 0.5rem;
	}
	.vtr-close {
		position: absolute;
		top: 0.75rem;
		right: 0.75rem;
		width: 2.5rem;
		height: 2.5rem;
		border-radius: 9999px;
		font-size: 1.5rem;
		line-height: 1;
		color: white;
		background: rgb(255 255 255 / 0.15);
	}
</style>
