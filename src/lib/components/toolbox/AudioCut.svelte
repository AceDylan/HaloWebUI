<script lang="ts">
	/** 音频剪辑: a stretch of a song, or the sound of a video, saved as MP3 or WAV. */
	import { onDestroy } from 'svelte';
	import Pause from 'lucide-svelte/icons/pause';
	import Play from 'lucide-svelte/icons/play';
	import { toast } from 'svelte-sonner';
	import { formatFileSize } from '$lib/utils';
	import { downloadBlob } from '$lib/utils/html-preview-export';
	import { createReloadHold } from '$lib/utils/reload-hold';
	import {
		cutChannels,
		parseTime,
		peaks,
		timeText,
		writeMp3,
		writeWav
	} from '$lib/utils/toolbox/audio';
	import { baseName } from '$lib/utils/toolbox/media';
	import FileDrop from './FileDrop.svelte';
	import NextStop from './NextStop.svelte';
	import Seg from './Seg.svelte';
	import { madeResult } from './shared';

	const RATE = 44100;
	// decoded sound takes about 20 MB a minute: a phone runs out before half an hour
	const MAX_MINUTES = 20;
	const MAX_BYTES = 500 * 1024 * 1024;
	const BARS = 240;

	let file: File | null = null;
	let loading = '';
	let error = '';
	let channels: Float32Array[] = [];
	let duration = 0;
	let bars: number[] = [];
	let start = 0;
	let end = 0;
	let fadeIn = 0;
	let fadeOut = 0;
	let normalize = false;
	let format: 'mp3' | 'wav' = 'mp3';
	let progress = -1;
	let playing = false;
	let head = 0;
	let wave: HTMLDivElement;

	let context: AudioContext | null = null;
	let source: AudioBufferSourceNode | null = null;
	let frame = 0;
	let gone = false;
	let opening = 0;

	const stop = () => {
		cancelAnimationFrame(frame);
		if (source) {
			source.onended = null;
			source.stop();
			source = null;
		}
		playing = false;
	};
	const options = () => ({ start, end, fadeIn, fadeOut, normalize });

	const play = async () => {
		if (playing) return stop();
		// what is heard is what will be saved: fades and level included
		const cut = cutChannels(channels, RATE, options());
		context ??= new AudioContext();
		await context.resume();
		const buffer = context.createBuffer(cut.length, cut[0].length, RATE);
		cut.forEach((channel, i) => buffer.getChannelData(i).set(channel));
		source = context.createBufferSource();
		source.buffer = buffer;
		source.connect(context.destination);
		source.onended = stop;
		const began = context.currentTime;
		const from = start;
		source.start();
		playing = true;
		const follow = () => {
			head = Math.min(end, from + context!.currentTime - began);
			frame = requestAnimationFrame(follow);
		};
		follow();
	};

	/** Its length, read without decoding it; null when the browser cannot tell. */
	const lengthOf = (one: File) =>
		new Promise<number | null>((resolve) => {
			const url = URL.createObjectURL(one);
			const media = document.createElement(one.type.startsWith('video/') ? 'video' : 'audio');
			const done = (value: number | null) => {
				clearTimeout(limit);
				media.removeAttribute('src');
				URL.revokeObjectURL(url);
				resolve(value);
			};
			const limit = setTimeout(() => done(null), 8000);
			media.preload = 'metadata';
			media.onloadedmetadata = () => done(Number.isFinite(media.duration) ? media.duration : null);
			media.onerror = () => done(null);
			media.src = url;
		});

	const open = async (event: CustomEvent<File[]>) => {
		const one = event.detail[0];
		const mine = ++opening;
		reset();
		file = one;
		loading = '正在读取…';
		try {
			if (one.size > MAX_BYTES) throw new Error('文件超过 500 MB，请先裁短');
			const length = await lengthOf(one);
			if (length && length > MAX_MINUTES * 60) {
				throw new Error(`最长支持 ${MAX_MINUTES} 分钟，这个有 ${Math.round(length / 60)} 分钟`);
			}
			const decoder = new OfflineAudioContext(2, 1, RATE);
			const decoded = await decoder.decodeAudioData(await one.arrayBuffer()).catch(() => {
				throw new Error('读不出声音：可能没有声音，或浏览器不支持这种格式');
			});
			if (gone || mine !== opening) return;
			channels = Array.from({ length: Math.min(2, decoded.numberOfChannels) }, (_, i) =>
				decoded.getChannelData(i)
			);
			duration = decoded.duration;
			start = head = 0;
			end = duration;
			bars = peaks(channels[0], BARS);
		} catch (e) {
			if (mine === opening) error = (e as Error).message;
		} finally {
			if (mine === opening) loading = '';
		}
	};
	const reset = () => {
		stop();
		file = null;
		error = '';
		loading = '';
		channels = [];
		bars = [];
		duration = start = end = head = 0;
	};

	const MIN = 0.1;
	const setStart = (at: number) => {
		stop();
		start = head = Math.max(0, Math.min(at, end - MIN));
	};
	const setEnd = (at: number) => {
		stop();
		end = Math.min(duration, Math.max(at, start + MIN));
		head = start;
	};
	const typed = (
		text: string,
		set: (at: number) => void,
		input: HTMLInputElement,
		now: () => number
	) => {
		const at = parseTime(text);
		if (at === null) toast.error('时间写成 分:秒，例如 1:23.5');
		else set(at);
		input.value = timeText(now());
	};

	// Drag anywhere on the wave: the nearer handle follows.
	let handle: 'start' | 'end' | null = null;
	const timeAt = (event: PointerEvent) => {
		const box = wave.getBoundingClientRect();
		return (Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) || 0) * duration;
	};
	const grab = (event: PointerEvent) => {
		const at = timeAt(event);
		handle = Math.abs(at - start) <= Math.abs(at - end) ? 'start' : 'end';
		wave.setPointerCapture(event.pointerId);
		drag(event);
	};
	const drag = (event: PointerEvent) => {
		if (handle === 'start') setStart(timeAt(event));
		else if (handle === 'end') setEnd(timeAt(event));
	};
	const nudge = (event: KeyboardEvent, which: 'start' | 'end') => {
		const by = { ArrowLeft: -0.1, ArrowRight: 0.1, PageDown: -5, PageUp: 5 }[event.key];
		if (!by) return;
		event.preventDefault();
		if (which === 'start') setStart(start + by);
		else setEnd(end + by);
	};

	const made = async (): Promise<File[]> => {
		if (!file || progress >= 0) return [];
		stop();
		progress = 0;
		try {
			const cut = cutChannels(channels, RATE, options());
			const blob =
				format === 'wav'
					? writeWav(cut, RATE)
					: await writeMp3(
							cut,
							RATE,
							(part) => (progress = part),
							() => gone
						);
			if (!blob) return [];
			return [
				new File([blob], `${baseName(file.name)}-剪辑.${format}`, {
					type: format === 'wav' ? 'audio/wav' : 'audio/mpeg'
				})
			];
		} catch (e) {
			toast.error(`没有存成：${(e as Error).message}`);
			return [];
		} finally {
			progress = -1;
		}
	};
	const save = async () => {
		const [one] = await made();
		if (!one) return;
		downloadBlob(one, one.name);
		madeResult();
	};

	const hold = createReloadHold();
	$: hold.set(!!file && !error);
	onDestroy(() => {
		gone = true;
		stop();
		void context?.close();
		hold.set(false);
	});

	$: percent = (at: number) => (duration ? (at / duration) * 100 : 0);
	$: estimate = (end - start) * (format === 'mp3' ? 24000 : RATE * 2 * (channels.length || 1));
</script>

<div class="lk-page">
	<section class="workspace-section lk-sheet" aria-label="音频剪辑" data-tool-audio>
		{#if !bars.length}
			<FileDrop
				accept="audio/*,video/*,.mp3,.m4a,.wav,.flac,.ogg,.mp4,.mov,.mkv,.webm"
				label={loading || '选择音频或视频'}
				hint={file ? file.name : `最长 ${MAX_MINUTES} 分钟，文件不会上传`}
				on:files={open}
			/>
			{#if error}<p class="tb-error" role="alert">{error}</p>{/if}
		{:else}
			<p class="truncate font-medium" title={file?.name}>{file?.name}</p>
			<!-- the two handles are the controls; dragging the wave is the same thing by hand -->
			<div
				class="wave"
				bind:this={wave}
				on:pointerdown={grab}
				on:pointermove={(event) => handle && drag(event)}
				on:pointerup={() => (handle = null)}
				on:pointercancel={() => (handle = null)}
			>
				<svg viewBox="0 0 {BARS} 100" preserveAspectRatio="none" aria-hidden="true">
					{#each bars as bar, i}
						{@const size = Math.max(2, bar * 96)}
						{@const at = ((i + 0.5) / BARS) * duration}
						<rect
							x={i + 0.15}
							y={50 - size / 2}
							width="0.7"
							height={size}
							class:is-in={at >= start && at <= end}
						/>
					{/each}
				</svg>
				<span class="cut is-left" style="width: {percent(start)}%"></span>
				<span class="cut is-right" style="width: {100 - percent(end)}%"></span>
				{#if playing}<span class="head" style="left: {percent(head)}%"></span>{/if}
				{#each [{ which: 'start', at: start, label: '开始' }, { which: 'end', at: end, label: '结束' }] as one}
					<span
						class="handle"
						style="left: {percent(one.at)}%"
						role="slider"
						tabindex="0"
						aria-label={one.label}
						aria-valuemin={0}
						aria-valuemax={Math.round(duration)}
						aria-valuenow={Math.round(one.at)}
						aria-valuetext={timeText(one.at)}
						on:keydown={(event) => nudge(event, one.which === 'start' ? 'start' : 'end')}
					></span>
				{/each}
			</div>

			<div class="tb-options">
				<div class="tb-option">
					<label for="tb-from">从</label>
					<input
						id="tb-from"
						class="workspace-field tb-num"
						inputmode="decimal"
						value={timeText(start)}
						on:change={(event) =>
							typed(event.currentTarget.value, setStart, event.currentTarget, () => start)}
					/>
				</div>
				<div class="tb-option">
					<label for="tb-to">到</label>
					<input
						id="tb-to"
						class="workspace-field tb-num"
						inputmode="decimal"
						value={timeText(end)}
						on:change={(event) =>
							typed(event.currentTarget.value, setEnd, event.currentTarget, () => end)}
					/>
				</div>
				<div class="tb-option">
					<span>淡入</span>
					<Seg
						label="淡入"
						bind:value={fadeIn}
						options={[0, 1, 3].map((n) => ({ value: n, label: n ? `${n} 秒` : '无' }))}
						on:change={stop}
					/>
				</div>
				<div class="tb-option">
					<span>淡出</span>
					<Seg
						label="淡出"
						bind:value={fadeOut}
						options={[0, 1, 3].map((n) => ({ value: n, label: n ? `${n} 秒` : '无' }))}
						on:change={stop}
					/>
				</div>
				<div class="tb-option">
					<span>音量</span>
					<Seg
						label="音量"
						bind:value={normalize}
						options={[
							{ value: false, label: '不变' },
							{ value: true, label: '调到最响' }
						]}
						on:change={stop}
					/>
				</div>
				<div class="tb-option">
					<span>存成</span>
					<Seg
						label="存成"
						bind:value={format}
						options={[
							{ value: 'mp3', label: 'MP3' },
							{ value: 'wav', label: 'WAV' }
						]}
					/>
				</div>
			</div>

			<div class="lk-foot">
				<div class="tb-chips is-start">
					<button type="button" class="workspace-chip" on:click={reset}>换一个</button>
				</div>
				<span class="lk-note" role="status"
					>{timeText(end - start)}，约 {formatFileSize(estimate)}</span
				>
				<button type="button" class="workspace-secondary-button" on:click={play}>
					{#if playing}<Pause class="size-4" aria-hidden="true" />停止{:else}<Play
							class="size-4"
							aria-hidden="true"
						/>试听{/if}
				</button>
				<button
					type="button"
					class="workspace-primary-button"
					disabled={progress >= 0}
					on:click={save}
					>{progress >= 0 ? `正在保存 ${Math.round(progress * 100)}%` : '下载'}</button
				>
			</div>
			<NextStop from="audio" make={made} disabled={progress >= 0} />
		{/if}
	</section>
</div>

<style>
	.wave {
		position: relative;
		height: 7.5rem;
		margin: 0 0.5rem;
		border-radius: 0.875rem;
		background: rgb(127 127 127 / 0.08);
		cursor: ew-resize;
		/* sideways drags move a handle, up and down still scrolls the page */
		touch-action: pan-y;
		user-select: none;
	}
	.wave svg {
		width: 100%;
		height: 100%;
	}
	.wave rect {
		fill: rgb(127 127 127 / 0.4);
	}
	.wave rect.is-in {
		fill: var(--lk-accent);
	}
	.cut {
		position: absolute;
		top: 0;
		bottom: 0;
		background: rgb(127 127 127 / 0.12);
	}
	.cut.is-left {
		left: 0;
		border-radius: 0.875rem 0 0 0.875rem;
	}
	.cut.is-right {
		right: 0;
		border-radius: 0 0.875rem 0.875rem 0;
	}
	.head {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 2px;
		margin-left: -1px;
		background: var(--color-gray-900);
	}
	:global(.dark) .head {
		background: #fff;
	}
	.handle {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 3px;
		margin-left: -1.5px;
		border-radius: 2px;
		background: var(--lk-accent);
	}
	/* a grip wide enough for a finger */
	.handle::before {
		content: '';
		position: absolute;
		inset: 0 -14px;
	}
	.handle::after {
		content: '';
		position: absolute;
		top: 50%;
		left: 50%;
		width: 14px;
		height: 30px;
		border: 2px solid var(--surface-overlay);
		border-radius: 8px;
		background: var(--lk-accent);
		transform: translate(-50%, -50%);
	}
	.handle:focus-visible {
		outline: none;
	}
	.handle:focus-visible::after {
		box-shadow: 0 0 0 3px color-mix(in oklab, var(--lk-accent) 45%, transparent);
	}
</style>
