<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { toast } from 'svelte-sonner';
	import Modal from '$lib/components/common/Modal.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';
	import {
		trimLibraryVideo,
		videoPoster,
		type LibraryVideo
	} from '$lib/apis/video-studio';
	import {
		MIN_TRIM_SEGMENT,
		applyHeadTail,
		cutOutRange,
		formatTimecode,
		initialSegments,
		parseTimecode,
		totalSegmentsDuration,
		type TrimSegment
	} from '$lib/utils/video-trim';

	export let show = false;
	export let video: LibraryVideo | null = null;

	const dispatch = createEventDispatcher<{
		trimmed: LibraryVideo;
	}>();

	let player: HTMLVideoElement | null = null;
	let duration = 0;
	let currentTime = 0;
	let head = 0;
	let tail = 0;
	let cutStart = 0;
	let cutEnd = 0;
	let segments: TrimSegment[] = [];
	let titleInput = '';
	let submitting = false;
	let loadError = false;
	let lastVideoId = '';

	$: if (show && video && video.id !== lastVideoId) {
		lastVideoId = video.id;
		duration = 0;
		currentTime = 0;
		head = 0;
		tail = 0;
		cutStart = 0;
		cutEnd = 0;
		segments = [];
		loadError = false;
		titleInput = `${video.title || video.name.replace(/\.[^.]+$/, '')}（裁切）`;
	}
	$: if (!show) {
		lastVideoId = '';
		loadError = false;
	}

	const syncOuterBounds = (list: TrimSegment[]) => {
		if (!list.length) return;
		head = list[0].start;
		tail = list[list.length - 1].end;
	};

	const onMetadata = () => {
		if (!player) return;
		const d = Number(player.duration);
		if (!Number.isFinite(d) || d <= 0) {
			loadError = true;
			return;
		}
		loadError = false;
		duration = Math.round(d * 1000) / 1000;
		head = 0;
		tail = duration;
		cutStart = Math.round(Math.min(duration * 0.3, Math.max(0, duration - 1)) * 10) / 10;
		cutEnd = Math.round(Math.min(duration * 0.6, duration) * 10) / 10;
		segments = initialSegments(duration);
	};

	const onTimeUpdate = () => {
		if (player) currentTime = player.currentTime || 0;
	};

	const seekTo = (t: number) => {
		if (!player || !Number.isFinite(t)) return;
		player.currentTime = Math.max(0, Math.min(duration || 0, t));
		currentTime = player.currentTime;
	};

	const setHeadNow = () => {
		const next = Math.min(currentTime, Math.max(0, tail - MIN_TRIM_SEGMENT));
		head = Math.round(next * 10) / 10;
		segments = applyHeadTail(segments, head, tail, duration);
	};

	const setTailNow = () => {
		const next = Math.max(currentTime, Math.min(duration, head + MIN_TRIM_SEGMENT));
		tail = Math.round(next * 10) / 10;
		segments = applyHeadTail(segments, head, tail, duration);
	};

	const onHeadChange = (input: HTMLInputElement) => {
		const parsed = parseTimecode(input.value);
		if (parsed === null || parsed >= tail - MIN_TRIM_SEGMENT) {
			toast.info('入点格式无效，或不能晚于出点（需至少保留 0.2 秒）');
			input.value = formatTimecode(head);
			return;
		}
		head = parsed;
		segments = applyHeadTail(segments, head, tail, duration);
		syncOuterBounds(segments);
		input.value = formatTimecode(head);
	};

	const onTailChange = (input: HTMLInputElement) => {
		const parsed = parseTimecode(input.value);
		if (parsed === null || parsed <= head + MIN_TRIM_SEGMENT || parsed > duration) {
			toast.info('出点格式无效，或超出视频范围（需晚于入点至少 0.2 秒）');
			input.value = formatTimecode(tail);
			return;
		}
		tail = parsed;
		segments = applyHeadTail(segments, head, tail, duration);
		syncOuterBounds(segments);
		input.value = formatTimecode(tail);
	};

	const punchMiddleCut = () => {
		if (cutEnd - cutStart < 0.1) {
			toast.info('删段结束时间要大于开始时间');
			return;
		}
		const next = cutOutRange(segments, cutStart, cutEnd);
		if (!next.length) {
			toast.error('至少需要保留一段视频（≥0.2 秒）');
			return;
		}
		segments = next;
		syncOuterBounds(segments);
	};

	const toggleMute = (id: string) => {
		segments = segments.map((s) => (s.id === id ? { ...s, mute: !s.mute } : s));
	};

	const removeSegment = (id: string) => {
		if (segments.length <= 1) {
			toast.info('至少保留一段视频');
			return;
		}
		segments = segments.filter((s) => s.id !== id);
		syncOuterBounds(segments);
	};

	const resetAll = () => {
		head = 0;
		tail = duration;
		segments = initialSegments(duration);
	};

	$: keptDuration = totalSegmentsDuration(segments);

	const submitTrim = async () => {
		if (!video || !segments.length || submitting) return;
		submitting = true;
		try {
			const created = await trimLibraryVideo(localStorage.token, video.id, {
				segments: segments.map((s) => ({ start: s.start, end: s.end, mute: s.mute })),
				title: titleInput.trim() || undefined
			});
			toast.success('裁切完成，已作为新视频存入视频库（原视频保留）');
			dispatch('trimmed', created);
			show = false;
		} catch (error) {
			const detail =
				error && typeof error === 'object' && 'detail' in error
					? String((error as { detail: unknown }).detail)
					: error instanceof Error
						? error.message
						: '裁切失败';
			toast.error(detail);
		} finally {
			submitting = false;
		}
	};
</script>

<Modal bind:show size="3xl">
	{#if video}
		<div
			class="flex max-h-[90dvh] flex-col gap-3 overflow-y-auto px-4 pb-4 pt-3.5 text-gray-800 sm:px-5 dark:text-gray-100"
			data-video-trim-modal
		>
			<div class="flex items-center justify-between gap-2">
				<div class="min-w-0">
					<div class="text-base font-semibold">头尾裁切 / 删段</div>
					<div class="text-xs text-gray-500 dark:text-gray-400">
						后端 ffmpeg 秒级重封装出新版，原视频保留不覆盖
					</div>
				</div>
				<button
					type="button"
					class="rounded-full p-1 text-gray-400 transition hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800 dark:hover:text-gray-200"
					aria-label="关闭"
					disabled={submitting}
					on:click={() => (show = false)}
				>
					<XMark className="size-4" />
				</button>
			</div>

			<!-- Preview player -->
			<!-- svelte-ignore a11y-media-has-caption -->
			<video
				bind:this={player}
				src={video.url}
				poster={videoPoster(video) || undefined}
				controls
				playsinline
				class="max-h-[42dvh] w-full rounded-xl bg-black"
				on:loadedmetadata={onMetadata}
				on:timeupdate={onTimeUpdate}
				on:error={() => (loadError = true)}
			/>

			<!-- Visual timeline bar showing kept segments -->
			{#if duration > 0}
				<div class="space-y-1.5">
					<div class="relative h-5 w-full overflow-hidden rounded-lg bg-gray-200 dark:bg-gray-800">
						{#each segments as seg (seg.id)}
							<div
								class="absolute bottom-0 top-0 rounded {seg.mute ? 'bg-amber-500/80' : 'bg-emerald-500/85'}"
								style="left:{(seg.start / duration) * 100}%;width:{((seg.end - seg.start) / duration) * 100}%"
								title="保留 {formatTimecode(seg.start)} - {formatTimecode(seg.end)}{seg.mute ? '（静音）' : ''}"
							/>
						{/each}
						<div
							class="pointer-events-none absolute bottom-0 top-0 w-0.5 bg-white shadow"
							style="left:{(currentTime / duration) * 100}%"
						/>
					</div>
					<div class="flex flex-wrap items-center justify-between gap-2 text-2xs text-gray-500 dark:text-gray-400">
						<span>当前：{formatTimecode(currentTime)} / 原长：{formatTimecode(duration)}</span>
						<span>保留 {segments.length} 段 · 预计成片 {formatTimecode(keptDuration)}</span>
					</div>
				</div>

				<!-- Head / tail controls -->
				<div class="grid gap-2.5 rounded-xl border border-gray-200 p-3 text-xs sm:grid-cols-2 dark:border-gray-800">
					<div class="space-y-1.5">
						<div class="font-medium text-gray-700 dark:text-gray-200">1. 头尾裁切</div>
						<div class="flex flex-wrap items-center gap-1.5">
							<label class="flex items-center gap-1">
								<span class="text-gray-500">入点</span>
								<input
									type="text"
									value={formatTimecode(head)}
									class="w-20 rounded-lg border border-gray-300 bg-transparent px-2 py-1 font-mono text-xs dark:border-gray-700"
									data-trim-head-input
									on:change={(e) => onHeadChange(e.currentTarget)}
								/>
							</label>
							<button type="button" class="sc-opt !min-h-7 !px-2 !py-0.5" on:click={setHeadNow}>
								取当前时刻
							</button>
						</div>
						<div class="flex flex-wrap items-center gap-1.5">
							<label class="flex items-center gap-1">
								<span class="text-gray-500">出点</span>
								<input
									type="text"
									value={formatTimecode(tail)}
									class="w-20 rounded-lg border border-gray-300 bg-transparent px-2 py-1 font-mono text-xs dark:border-gray-700"
									data-trim-tail-input
									on:change={(e) => onTailChange(e.currentTarget)}
								/>
							</label>
							<button type="button" class="sc-opt !min-h-7 !px-2 !py-0.5" on:click={setTailNow}>
								取当前时刻
							</button>
						</div>
					</div>

					<div class="space-y-1.5">
						<div class="font-medium text-gray-700 dark:text-gray-200">2. 删掉中间某段（可选）</div>
						<div class="flex flex-wrap items-center gap-1.5">
							<button
								type="button"
								class="sc-opt !min-h-7 !px-2 !py-0.5"
								on:click={() => (cutStart = Math.round(currentTime * 10) / 10)}
							>
								删段起：{formatTimecode(cutStart)}
							</button>
							<button
								type="button"
								class="sc-opt !min-h-7 !px-2 !py-0.5"
								on:click={() => (cutEnd = Math.round(currentTime * 10) / 10)}
							>
								删段止：{formatTimecode(cutEnd)}
							</button>
							<button
								type="button"
								class="sc-opt !min-h-7 !px-2.5 !py-0.5 text-rose-600 dark:text-rose-400"
								data-trim-punch-cut
								on:click={punchMiddleCut}
							>
								删掉此段
							</button>
						</div>
						<p class="text-[11px] text-gray-500 dark:text-gray-400">
							播放到想删的起点和终点分别点上面两个按钮，再点「删掉此段」即可挖掉中间片段。
						</p>
					</div>
				</div>

				<!-- Kept segments list -->
				<div class="space-y-1.5 text-xs">
					<div class="flex items-center justify-between">
						<span class="font-medium text-gray-700 dark:text-gray-200">保留片段列表</span>
						<button type="button" class="text-xs text-gray-500 underline hover:text-gray-800 dark:hover:text-gray-200" on:click={resetAll}>
							恢复整段
						</button>
					</div>
					<div class="flex flex-wrap gap-1.5">
						{#each segments as seg, idx (seg.id)}
							<div class="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1 dark:border-gray-800 dark:bg-gray-900">
								<button
									type="button"
									class="font-mono hover:underline"
									title="跳到此段开头"
									on:click={() => seekTo(seg.start)}
								>
									#{idx + 1} {formatTimecode(seg.start)}–{formatTimecode(seg.end)}
								</button>
								<button
									type="button"
									class="rounded px-1.5 py-0.5 text-[10px] {seg.mute
										? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
										: 'bg-gray-200 text-gray-600 dark:bg-gray-800 dark:text-gray-300'}"
									on:click={() => toggleMute(seg.id)}
								>
									{seg.mute ? '已静音' : '有声'}
								</button>
								{#if segments.length > 1}
									<button
										type="button"
										class="text-gray-400 hover:text-rose-500"
										aria-label="删除该段"
										on:click={() => removeSegment(seg.id)}
									>
										<XMark className="size-3" />
									</button>
								{/if}
							</div>
						{/each}
					</div>
				</div>

				<label class="block space-y-1 text-xs">
					<span class="text-gray-600 dark:text-gray-300">新版视频标题</span>
					<input
						type="text"
						bind:value={titleInput}
						maxlength="160"
						class="vs-well w-full px-3 py-1.5 text-sm"
						data-trim-title-input
					/>
				</label>
			{:else if loadError}
				<div class="rounded-xl border border-rose-500/30 bg-rose-50/70 px-3 py-4 text-center text-xs text-rose-700 dark:bg-rose-950/30 dark:text-rose-300" role="alert">
					无法读取该视频，可能原文件已丢失或格式不被浏览器支持。
				</div>
			{:else}
				<div class="py-4 text-center text-xs text-gray-500">正在读取视频时长…</div>
			{/if}

			<div class="flex items-center justify-end gap-2 pt-1">
				<button
					type="button"
					class="workspace-secondary-button text-xs"
					disabled={submitting}
					on:click={() => (show = false)}
				>
					取消
				</button>
				<button
					type="button"
					class="workspace-primary-button text-xs"
					disabled={submitting || !segments.length || !duration}
					data-trim-submit
					on:click={submitTrim}
				>
					{submitting ? '正在裁切生成…' : '生成裁切版'}
				</button>
			</div>
		</div>
	{/if}
</Modal>
