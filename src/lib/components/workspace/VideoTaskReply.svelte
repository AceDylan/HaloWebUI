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
	import ImagePreview from '$lib/components/common/ImagePreview.svelte';

	export let task: VideoTask;

	const dispatch = createEventDispatcher<{ updated: VideoTask }>();

	let text = '';
	let sending: VideoReplyAction | null = null;
	let error = '';
	let revising = false;
	// 看大图: the preview on the page's body (a chat message's content-visibility clips anything fixed
	// inside it), stepping through the samples
	let previewOpen = false;
	let previewIndex = 0;

	$: waiting = task.state === 'replied' ? (task.waiting ?? null) : null;
	$: samples = task.samples ?? { paths: [], images: [] };
	$: clips = samples.videos ?? [];
	// a poem's 诗画对照 above the samples: the first lines, the rest on request (a long poem must
	// not stretch the card); plain text, never HTML
	const TABLE_SHOWN = 4;
	$: tableLines = (samples.table ?? '').split('\n').filter((line) => line.trim());
	let tableAll = false;
	$: canAgain = task.state === 'done';
	$: shown = samples.images[previewIndex] ?? null;
	$: if (previewOpen && !shown) previewOpen = false;
	// a new round (or a new task shown in this card) starts with an empty box
	let round = '';
	$: if (task.messageId !== round) {
		round = task.messageId;
		error = '';
		revising = false;
		tableAll = false;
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
</script>

{#if waiting || canAgain}
	<div class="wb-shell-foot space-y-2 text-xs text-gray-600 dark:text-gray-300" data-video-task-reply={waiting ?? 'again'}>
		{#if waiting === 'sample'}
			<div class="font-medium text-gray-900 dark:text-gray-100">画面小样</div>
			{#if tableLines.length}
				<details open class="vtr-table sc-well !rounded-lg px-2.5 py-2" data-video-task-poem-table>
					<summary class="cursor-pointer select-none font-medium text-gray-800 dark:text-gray-100">诗画对照 · {tableLines.length} 条</summary>
					<ol class="mt-1.5 space-y-1 {tableAll ? 'vtr-table-all' : ''}">
						{#each tableAll ? tableLines : tableLines.slice(0, TABLE_SHOWN) as line, index (index)}
							<li class="whitespace-pre-wrap break-words leading-5 text-gray-700 dark:text-gray-200" data-video-task-poem-line>{line}</li>
						{/each}
					</ol>
					{#if tableLines.length > TABLE_SHOWN}
						<button
							type="button"
							class="tm-btn-ghost mt-1 !px-2 !py-0.5 !text-2xs"
							on:click={() => (tableAll = !tableAll)}
							data-video-task-poem-more>{tableAll ? '收起' : `展开全部 ${tableLines.length} 条`}</button
						>
					{/if}
				</details>
			{/if}
			{#if samples.images.length}
				<div class="vtr-thumbs" data-video-task-samples>
					{#each samples.images as image, index (image.url)}
						<button
							type="button"
							class="vtr-thumb"
							title="看大图：{image.name}"
							on:click={() => {
								previewIndex = index;
								previewOpen = true;
							}}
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
			{#if clips.length}
				<div class="vtr-clips" data-video-task-sample-clips>
					{#each clips as clip (clip.url)}
						<figure class="min-w-0">
							<!-- svelte-ignore a11y-media-has-caption -->
							<video src={clip.url} controls preload="none" playsinline class="vtr-clip" title={clip.name} data-video-task-sample-clip={clip.url} />
							<figcaption class="truncate text-2xs text-gray-500 dark:text-gray-400" title={clip.name}>{clip.name}</figcaption>
						</figure>
					{/each}
				</div>
			{/if}
			{#if !samples.images.length && !samples.paths.length && !clips.length}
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

<ImagePreview
	bind:show={previewOpen}
	src={shown?.url ?? ''}
	alt={shown?.name ?? ''}
	caption={shown?.name ?? ''}
	onPrev={previewIndex > 0 ? () => (previewIndex -= 1) : null}
	onNext={previewIndex < samples.images.length - 1 ? () => (previewIndex += 1) : null}
/>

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
	.vtr-table {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.vtr-table-all {
		max-height: 16rem;
		overflow-y: auto;
	}
	.vtr-clips {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 10rem), 1fr));
		gap: 0.5rem;
	}
	.vtr-clip {
		display: block;
		width: 100%;
		max-height: 16rem;
		border-radius: 0.6rem;
		background: #000;
	}
	.vtr-thumb:focus-visible {
		outline: 2px solid hsl(var(--tm-accent, 210 90% 55%));
		outline-offset: 2px;
	}
</style>
