<script lang="ts">
	/**
	 * One video the workbench started (backend utils/video_tasks.py), as its starcore console — the
	 * same steps, read-outs and controls as the 精答 / 讨论 / 协作 cards: what is happening right now
	 * and for how long, the way to stop it, and the video once it is made. The same card stands in
	 * the workbench's list (`where="studio"`: it leads to the chat, and plays the video) and on the
	 * chat's reply (`where="chat"`: it leads back to the workbench; the reply below shows the video).
	 * A task that waits for the user (its 画面小样, a question) or is finished takes the answer here
	 * (VideoTaskReply); `interactive` is off on a chat's older cards of the same task.
	 */
	import { user } from '$lib/stores';
	import { playOn } from '$lib/components/orbit/on';
	import VideoIdeaResult from './VideoIdeaResult.svelte';
	import VideoTaskReply from './VideoTaskReply.svelte';
	import { createEventDispatcher } from 'svelte';

	import '$lib/components/teams/teams.css';
	import { videoPoster, type VideoTask } from '$lib/apis/video-studio';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils';
	import StatusChip from '$lib/components/teams/StatusChip.svelte';
	import { elapsed, now } from '$lib/components/teams/clock';
	import RunConsole from '$lib/components/starcore/RunConsole.svelte';
	import { currentStep, shortId, type TelemetryItem } from '$lib/components/starcore/run-model';
	import { videoChip, videoLive, videoPaused, videoStateLabel, videoSteps, videoTone } from './video-task';

	export let task: VideoTask;
	export let where: 'studio' | 'chat' = 'studio';
	export let stopping = false;
	export let deleting = false;
	/** Opened from the chat's card: shown with a ring until the next look elsewhere. */
	export let highlight = false;
	/** Takes answers (画面小样, a question, 再改一版, 继续 / 换 X 接手); off on a chat's older cards of the same task. */
	export let interactive = true;

	const dispatch = createEventDispatcher<{ stop: VideoTask; delete: VideoTask; again: VideoTask; updated: VideoTask; hunt: VideoTask }>();

	// a failed or stopped task can start over from what was asked (no resume: a fresh task)
	$: canAgain = (task.state === 'failed' || task.state === 'stopped') && !!task.again?.idea?.trim();

	$: live = videoLive(task);
	// waiting for the quota: still followed and stoppable, but nothing moves on the card
	$: paused = videoPaused(task);
	$: moving = live && !paused;
	$: steps = videoSteps(task);
	$: tone = videoTone(task);
	$: runnerSince = task.runner?.startedAt ?? null;
	$: stateLabel = videoStateLabel(task);
	// the current round's own start and end are its time (an answer starts a round of its own)
	$: since = task.roundStartedAt || task.startedAt;
	$: spent = live && since ? $now - since : null;
	$: took = !live && since && task.endedAt && task.endedAt > since ? task.endedAt - since : null;
	$: facts = [
		'视频',
		task.maker,
		task.round ? `第 ${task.round + 1} 轮` : '',
		task.tookOverFrom ? `接手自 ${task.tookOverFrom}` : '',
		task.steps ? `${task.steps} 步` : '',
		task.state === 'background' && task.runner?.step ? `${task.maker} 第 ${task.runner.step} 步` : '',
		task.state === 'background' && runnerSince ? `后台已 ${elapsed($now - runnerSince)}` : ''
	].filter(Boolean);
	$: telemetry = [
		{
			key: 'stage',
			label: '阶段',
			value: live ? (currentStep(steps)?.label ?? stateLabel) : stateLabel,
			lamp: tone,
			tone: tone === 'attention' ? 'attention' : tone === 'paused' ? 'paused' : 'hue'
		},
		{
			key: 'now',
			label: moving ? '当前动作' : task.state === 'done' ? '完成' : task.state === 'failed' ? '原因' : '状态',
			value: task.now,
			wide: true,
			live: moving,
			...(tone === 'attention' || tone === 'paused' ? { tone } : {}),
			valueAttrs: { 'data-video-task-now': true }
		},
		...(spent !== null || took !== null
			? [
					{
						key: 'clock',
						label: spent !== null ? '已用' : '用时',
						value: elapsed(spent ?? took ?? 0),
						num: true,
						attrs: { 'data-video-task-clock': true }
					}
				]
			: [])
	] as TelemetryItem[];
	$: chatHref = `/c/${encodeURIComponent(task.chatId)}`;
	$: studioHref = `/workspace/videos?task=${encodeURIComponent(task.chatId)}`;
</script>

<div
	class="vt-card not-prose {where === 'chat' ? 'max-w-2xl' : ''} {highlight ? 'vt-highlight' : ''}"
	data-teams-ui
	data-video-task={task.chatId}
	data-video-task-state={task.state}
	data-video-task-where={where}
>
	<RunConsole
		kind="video"
		variant="card"
		code={shortId(task.chatId)}
		title={task.title}
		{steps}
		{tone}
		{telemetry}
		live={moving}
		cast={task.maker ? [{ model: task.maker, name: task.maker }] : []}
		railLabel="视频任务的进度"
		stageAttrs={{ 'aria-label': '视频任务的进度' }}
	>
		<span slot="status" class="inline-flex"><StatusChip status={videoChip(task)} label={stateLabel} size="sm" /></span>
		<div slot="facts" class="mt-0.5 truncate text-2xs text-gray-500 dark:text-gray-400" data-video-task-facts>
			{facts.join(' · ')}
		</div>
		<svelte:fragment slot="aside">
			{#if where === 'studio'}
				<a href={chatHref} class="tm-btn-ghost shrink-0 !text-xs" data-video-task-chat>打开对话 ↗</a>
			{:else}
				<a href={studioHref} class="tm-btn-ghost shrink-0 !text-xs" data-video-task-studio>在视频工作台看 ↗</a>
			{/if}
		</svelte:fragment>

		<svelte:fragment slot="actions">
			{#if live}
				<button
					type="button"
					class="tm-btn-ghost tm-btn-danger sc-stop !px-2.5 !py-1 !text-xs"
					disabled={stopping || !task.stopRef}
					title={!task.stopRef ? '尚未取得当前阶段的停止凭据，等待刷新或打开对话查看' : undefined}
					on:click={() => dispatch('stop', task)}
					data-video-task-stop>{stopping ? '停止中…' : '停止'}</button
				>
			{:else if where === 'studio'}
				{#if canAgain}
					<button
						type="button"
						class="tm-btn-ghost !px-2.5 !py-1 !text-xs"
						title="把这次的需求和附件放回左边，改一改再开始"
						on:click={() => dispatch('again', task)}
						data-video-task-again>用同样需求再做</button
					>
				{/if}
				<button
					type="button"
					class="rounded-lg px-1 text-2xs text-gray-500 transition hover:text-red-600 disabled:opacity-60 dark:hover:text-red-400"
					disabled={deleting}
					title="删除这个任务的对话和它做出的视频文件，释放空间"
					on:click={() => dispatch('delete', task)}
					data-video-task-delete>{deleting ? '删除中…' : '删除'}</button
				>
			{/if}
		</svelte:fragment>

		<svelte:fragment slot="foot">
			{#if task.ideaNote && $user?.role === 'admin'}
				{#key task.ideaNote}<VideoIdeaResult {task} />{/key}
			{/if}
			<!-- The library can receive one version while the runner is still working
			     on the others, or before a stop/error. Keep those copies playable. -->
			{#if task.videos.length}
				<div class="wb-shell-foot" data-video-task-videos>
					{#if where === 'studio'}
						{#if task.state !== 'done'}
							<p class="mb-1 text-xs text-gray-600 dark:text-gray-300">已入库 {task.videos.length} 个版本，可先播放</p>
						{/if}
						<div class="grid gap-2 {task.videos.length > 1 ? 'sm:grid-cols-2' : ''}">
							{#each task.videos as video (video.id)}
								<div class="min-w-0">
									<!-- svelte-ignore a11y-media-has-caption -->
									<!-- the cover (or the first frame the server cut) until play: nothing of the video is fetched before -->
									<video
										src={video.url}
										poster={videoPoster(video) || undefined}
										controls
										playsinline
										preload="none"
										class="aspect-video w-full rounded-lg bg-black"
										data-video-task-player={video.id}
									/>
									<div class="mt-1 flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
										<span class="min-w-0 flex-1 truncate" title={video.name}>{video.title || video.name}</span>
										{#if video.coverStatus === 'generating'}
											<span class="shrink-0 text-gray-400" data-video-task-cover-drawing>封面生成中…</span>
										{:else if video.cover}
											<a href={video.cover} download="{video.title || 'video'}-封面.jpg" class="shrink-0 hover:underline" data-video-task-cover
												>封面</a
											>
										{/if}
										<a href={video.url} download={video.name} class="shrink-0 hover:underline">下载</a>
									</div>
								</div>
							{/each}
						</div>
					{:else}
						<div class="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-gray-600 dark:text-gray-300">
							<span class="font-medium text-gray-900 dark:text-gray-100">成片已进视频库</span>
							<span class="min-w-0 flex-1 truncate" title={task.videos.map((v) => v.name).join('、')}
								>{task.videos.map((v) => v.name).join('、')}</span
							>
							{#if task.videos.length === 1 && task.videos[0].cover}
								<a
									href={task.videos[0].cover}
									download="{task.videos[0].title || 'video'}-封面.jpg"
									class="tm-btn-ghost shrink-0 !px-2 !py-0.5 !text-2xs"
									data-video-task-cover>封面</a
								>
							{/if}
							{#if task.videos.length === 1}
								<a href={task.videos[0].url} download={task.videos[0].name} class="tm-btn-ghost shrink-0 !px-2 !py-0.5 !text-2xs"
									>下载</a
								>
							{/if}
							<a href="/workspace/videos?tab=library" class="tm-btn-ghost vt-jump shrink-0 !px-2 !py-0.5 !text-2xs">视频库 ↗</a>
						</div>
					{/if}
				</div>
			{:else if task.state === 'done' && task.pcVideos?.length}
				<!-- made on the home PC and left there (pc-video deliver): where to find it -->
				<div class="wb-shell-foot space-y-1 text-xs text-gray-600 dark:text-gray-300" data-video-task-pc>
					<div class="font-medium text-gray-900 dark:text-gray-100">成片在家里电脑</div>
					{#each task.pcVideos as path (path)}
						<div class="flex items-center gap-2">
							<code class="sc-well min-w-0 flex-1 truncate !rounded-md !px-1.5 !py-0.5" title={path}>{path}</code>
							<button
								type="button"
								class="tm-btn-ghost shrink-0 !px-2 !py-0.5 !text-2xs"
								on:click={async () => {
									if (await copyToClipboard(path)) toast.success('已复制路径');
								}}
								data-video-task-pc-copy={path}>复制</button
							>
						</div>
					{/each}
				</div>
			{/if}
			{#if $playOn && $user?.id && (live || task.state === 'done')}
				{#await import('$lib/components/orbit/VideoClapper.svelte') then { default: VideoClapper }}
					<VideoClapper {task} {live} owner={$user.id} />
				{:catch}<!-- optional play layer -->{/await}
			{/if}
			{#if interactive}
				<VideoTaskReply {task} on:updated={(event) => dispatch('updated', event.detail)} on:hunt={(event) => dispatch('hunt', event.detail)} />
			{/if}
		</svelte:fragment>
	</RunConsole>
</div>

<style>
	/* opened from the chat's card: a ring until the next look elsewhere */
	.vt-highlight {
		border-radius: 1.2rem;
		box-shadow: 0 0 0 2px hsl(var(--tm-accent) / 0.55);
	}
	.vt-jump {
		color: hsl(var(--sc-hue, var(--tm-accent)));
	}
</style>
