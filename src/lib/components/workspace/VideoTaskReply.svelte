<script lang="ts">
	/**
	 * Answering a video task from its card (backend utils/video_tasks.py reply): the 画面小样 it
	 * waits on (pictures here, or where they are on the home PC) with 就按这个做 / 按意见改小样, the
	 * question it asked with 回复, or 再改一版 for a finished one. The answer becomes the chat's next
	 * message — back to the runner's own session when a runner made the round — and the card
	 * follows the task to that round (`updated`).
	 * A runner that halted (out of quota, failed, stopped elsewhere) offers 继续 and 换 X 接手
	 * (`task.takeover`, the runners given by the server); left alone, a quota wait goes on by itself.
	 */
	import { createEventDispatcher, tick } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { v4 as uuid } from 'uuid';

	import {
		getVideoTask,
		replyVideoTask,
		type VideoReplyAction,
		type VideoTask
	} from '$lib/apis/video-studio';
	import { copyToClipboard } from '$lib/utils';
	import { findingLine, findingsRequest } from '$lib/utils/video-review-notes';
	import { huntable, huntId } from '$lib/utils/video-hunt';
	import { filmNote, joined, takeNote } from '$lib/utils/prefill';
	import { playOn } from '$lib/components/orbit/on';
	import { user } from '$lib/stores';
	import ImagePreview from '$lib/components/common/ImagePreview.svelte';

	export let task: VideoTask;

	const dispatch = createEventDispatcher<{ updated: VideoTask; hunt: VideoTask }>();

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
	// 自动审片: the findings of this round's video; the measured ones start ticked, a model's
	// impressions are the user's to pick
	const FINDINGS_SHOWN = 5;
	$: review = canAgain ? (task.review ?? null) : null;
	// 找茬审片 (orbit/HuntGate.svelte): with 游戏点缀 on, the list of a fresh version stays folded until
	// one has looked for oneself, or asked for it. What the save marks is kept for two weeks only.
	const HUNT_DAYS = 13;
	let Gate: typeof import('$lib/components/orbit/HuntGate.svelte').default | null = null;
	let gateBroken = false;
	let unfolded = '';
	$: gated =
		canAgain && $playOn && !!$user?.id && !gateBroken && huntable(task) &&
		(task.endedAt ?? 0) > Date.now() / 1000 - HUNT_DAYS * 86400 && unfolded !== huntId(task);
	const loadGate = () =>
		void import('$lib/components/orbit/HuntGate.svelte').then(
			(m) => (Gate = m.default),
			() => (gateBroken = true)
		);
	$: if (gated && !Gate) loadGate();
	$: findings = gated ? [] : (review?.findings ?? []);
	let picked: string[] = [];
	let findingsAll = false;
	let reviewed = '';
	$: if (`${task.messageId}|${findings.length}` !== reviewed) {
		reviewed = `${task.messageId}|${findings.length}`;
		picked = findings.filter((row) => row.sure).map(findingLine);
		findingsAll = false;
	}
	$: chosen = findings.filter((row) => picked.includes(findingLine(row)));
	const pick = (line: string, on: boolean) => {
		picked = on ? [...picked, line] : picked.filter((item) => item !== line);
	};
	// 继续 / 换 X 接手: only for a halted task, never next to the answers above
	$: takeover =
		!waiting && !canAgain && ['background', 'failed', 'stopped'].includes(task.state) ? (task.takeover ?? null) : null;
	$: targets = takeover?.targets ?? [];
	$: offer = !!takeover && (takeover.resume || targets.length > 0);
	$: takeoverNote = !takeover
		? ''
		: takeover.reason === 'quota'
			? `${task.pause?.resumeAt ? `约 ${task.pause.resumeAt} 额度重置后` : '额度重置后'}会自动接着做，不用管。${targets.length ? '等不及可以换人接手，已经做好的部分会带过去。' : ''}`
			: `已经做好的部分还在，${
					takeover.resume && targets.length ? '可以接着做，也可以换人接手' : takeover.resume ? '可以接着做' : '可以换人接手'
				}。`;
	/** The runner picked in 换 X 接手, waiting for 确认 (in place, no dialog). */
	let handoffTo: { key: string; label: string } | null = null;
	let handoffBox: HTMLTextAreaElement | null = null;
	// a new round or another state closes the confirmation; so does a runner no longer offered
	let halt = '';
	$: if (`${task.messageId}|${task.state}|${task.pause ? 1 : 0}` !== halt) {
		halt = `${task.messageId}|${task.state}|${task.pause ? 1 : 0}`;
		// what was written stays (as after a failed send); only the confirmation folds
		handoffTo = null;
	}
	$: if (handoffTo && !targets.some((t) => t.key === handoffTo?.key)) handoffTo = null;

	const openHandoff = async (target: { key: string; label: string }) => {
		if (sending) return;
		handoffTo = target;
		error = '';
		await tick();
		handoffBox?.focus();
	};
	let takeoverEl: HTMLElement | null = null;
	const closeHandoff = async () => {
		if (sending || !handoffTo) return;
		const key = handoffTo.key;
		handoffTo = null;
		text = '';
		error = '';
		// back to the button that opened it (keyboard users keep their place)
		await tick();
		Array.from(takeoverEl?.querySelectorAll<HTMLButtonElement>('[data-video-task-handoff]') ?? [])
			.find((button) => button.getAttribute('data-video-task-handoff') === key)
			?.focus();
	};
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

	$: if (canAgain && $filmNote?.id === task.chatId) {
		text = joined(text, takeNote(filmNote, task.chatId));
		revising = true;
	}

	const sendFindings = () => {
		if (!chosen.length) return;
		return send('again', undefined, findingsRequest(chosen, revising ? text : ''));
	};

	const send = async (
		action: VideoReplyAction,
		target?: { key: string; label: string },
		request?: string
	) => {
		if (sending) return;
		// 继续 goes as it is; 换 X 接手 takes what was written in its confirmation (optional)
		const said = action === 'resume' ? '' : (request ?? text).trim();
		if (said.length > 4000) {
			error = '内容太长了，请少选几条或缩短补充要求';
			return;
		}
		if (!['approve', 'resume', 'handoff'].includes(action) && !said) {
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
				clientKey: uuid().replace(/-/g, ''),
				...(action === 'handoff' && target ? { target: target.key } : {})
			});
			if (action !== 'resume') text = '';
			revising = false;
			handoffTo = null;
			toast.success(
				action === 'approve'
					? '已确认小样，开始批量制作'
					: action === 'handoff'
						? `已换 ${target?.label ?? ''} 接手`
						: action === 'resume'
							? '已让它接着做'
							: '已发给制作者'
			);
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

		{#if gated}
			{#if Gate}
				{#key huntId(task)}
					<svelte:component
						this={Gate}
						owner={$user?.id ?? ''}
						round={huntId(task)}
						count={review?.findings.length ?? 0}
						on:open={() => (unfolded = huntId(task))}
						on:hunt={() => dispatch('hunt', task)}
					/>
				{/key}
			{:else}<p>自动审片找出 {review?.findings.length} 处</p>{/if}
		{:else if review}
			<div class="flex flex-wrap items-baseline gap-x-2" data-video-task-review>
				<span class="font-medium text-gray-900 dark:text-gray-100">自动审片</span>
				<span class="text-2xs text-gray-500 dark:text-gray-400" title={review.checked}
					>{findings.length ? `${findings.length} 处可能要改，勾选要返工的` : '未发现需要返工的问题'}</span
				>
			</div>
			{#if findings.length}
				<ul class="space-y-0.5">
					{#each findingsAll ? findings : findings.slice(0, FINDINGS_SHOWN) as row, index (`${index}:${findingLine(row)}`)}
						<li>
							<label class="flex min-h-8 cursor-pointer items-start gap-2 rounded-lg px-1 py-1.5 leading-5 hover:bg-gray-500/10">
								<input
									type="checkbox"
									class="mt-0.5 size-4 shrink-0 rounded accent-sky-600"
									checked={picked.includes(findingLine(row))}
									disabled={!!sending}
									on:change={(event) => pick(findingLine(row), event.currentTarget.checked)}
									data-video-task-finding={row.sure ? 'sure' : 'maybe'}
								/>
								<span class="min-w-0 flex-1 break-words text-gray-800 dark:text-gray-100">
									{#if !row.sure}<span class="mr-1 text-gray-500 dark:text-gray-400" title="模型看关键帧得出的，可能看错，先自己看一眼">疑似</span>{/if}{findingLine(row)}
								</span>
							</label>
						</li>
					{/each}
				</ul>
				{#if findings.length > FINDINGS_SHOWN}
					<button
						type="button"
						class="tm-btn-ghost !px-2 !py-0.5 !text-2xs"
						on:click={() => (findingsAll = !findingsAll)}
						data-video-task-findings-more>{findingsAll ? '收起' : `展开全部 ${findings.length} 条`}</button
					>
				{/if}
			{/if}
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
				{#if findings.length}
					<button
						type="button"
						class="tm-btn-primary !px-3 !py-1.5 !text-xs"
						disabled={!!sending || !chosen.length}
						on:click={sendFindings}
						data-video-task-findings-send>{sending === 'again' ? '发送中…' : `返工选中的 ${chosen.length} 处${text.trim() ? '，加上补充' : ''}`}</button
					>
				{/if}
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
				{#if findings.length}
					<button
						type="button"
						class="tm-btn-primary !px-3 !py-1.5 !text-xs"
						disabled={!!sending || !chosen.length}
						title="只重做这些片段，做好交付新的一版（旧的一版保留）"
						on:click={sendFindings}
						data-video-task-findings-send>{sending === 'again' ? '发送中…' : `返工选中的 ${chosen.length} 处`}</button
					>
				{/if}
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

{#if offer && takeover}
	<div
		bind:this={takeoverEl}
		class="wb-shell-foot space-y-2 text-xs text-gray-600 dark:text-gray-300"
		data-video-task-takeover={takeover.reason}
	>
		<p class="leading-5" data-video-task-takeover-note>{takeoverNote}</p>
		{#if handoffTo}
			<!-- 换 X 接手, confirmed in place: what it means, and what to add (optional); Esc cancels -->
			<!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
			<div
				role="group"
				aria-labelledby="vtt-title-{task.chatId}"
				class="space-y-2"
				on:keydown={(event) => {
					if (event.key === 'Escape') {
						event.stopPropagation();
						closeHandoff();
					}
				}}
				data-video-task-handoff-confirm={handoffTo.key}
			>
				<p id="vtt-title-{task.chatId}" class="font-medium text-gray-900 dark:text-gray-100">换 {handoffTo.label} 接手</p>
				{#if takeover.reason === 'quota'}
					<p class="leading-5" data-video-task-handoff-hint>原来的执行器会停止等待，不再自动接着做。</p>
				{/if}
				<label class="sr-only" for="vtt-{task.chatId}">给 {handoffTo.label} 的补充要求（可不写）</label>
				<textarea
					id="vtt-{task.chatId}"
					bind:this={handoffBox}
					bind:value={text}
					rows="2"
					maxlength="4000"
					disabled={!!sending}
					placeholder="补充要求（可不写）"
					class="sc-well block w-full resize-y !rounded-lg px-2.5 py-2 text-sm leading-5 text-gray-900 outline-none placeholder:text-gray-400 disabled:opacity-60 dark:text-gray-100"
					data-video-task-handoff-text
				/>
				{#if error}
					<p role="alert" class="text-2xs text-red-600 dark:text-red-400" data-video-task-reply-error>{error}</p>
				{/if}
				<div class="flex flex-wrap items-center gap-2">
					<button
						type="button"
						class="tm-btn-primary !px-3 !py-1.5 !text-xs"
						disabled={!!sending}
						on:click={() => handoffTo && send('handoff', handoffTo)}
						data-video-task-handoff-send>{sending === 'handoff' ? '发送中…' : `确认换 ${handoffTo.label} 接手`}</button
					>
					<button
						type="button"
						class="tm-btn-ghost !px-3 !py-1.5 !text-xs"
						disabled={!!sending}
						on:click={closeHandoff}
						data-video-task-handoff-cancel>取消</button
					>
				</div>
			</div>
		{:else}
			{#if error}
				<p role="alert" class="text-2xs text-red-600 dark:text-red-400" data-video-task-reply-error>{error}</p>
			{/if}
			<div class="flex flex-wrap items-center gap-2">
				{#if takeover.resume}
					<button
						type="button"
						class="tm-btn-primary !px-3 !py-1.5 !text-xs"
						disabled={!!sending}
						on:click={() => send('resume')}
						data-video-task-resume>{sending === 'resume' ? '发送中…' : '继续'}</button
					>
				{/if}
				{#each targets as target (target.key)}
					<button
						type="button"
						class="tm-btn-ghost !px-3 !py-1.5 !text-xs"
						disabled={!!sending}
						on:click={() => openHandoff(target)}
						data-video-task-handoff={target.key}>换 {target.label} 接手</button
					>
				{/each}
			</div>
		{/if}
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
