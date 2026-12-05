<script lang="ts">
	/**
	 * 参数舱: what only the user knows about the video — frame, length, voice, subtitles — and who
	 * makes it where, as one instrument table (a label column, the options beside it). Everything
	 * else (做法, pace, hook, choreography, JIZURA, MV form) is the maker's call (video-brief.ts).
	 */
	import type { PcState, PcStatus } from '$lib/apis/video-studio';
	import {
		VIDEO_FRAMES,
		VIDEO_LENGTHS,
		VIDEO_MAKERS,
		VIDEO_PLACES,
		VIDEO_SUBTITLE_STYLES,
		VIDEO_VOICES,
		clockLabel,
		type VideoSettings
	} from '$lib/utils/video-brief';

	export let settings: VideoSettings;
	export let mv = false;
	export let musicSeconds: number | null = null;
	export let hasMusic = false;
	export let followsMusic = false;
	export let musicTooLong = false;
	export let starting = false;
	export let pc: PcStatus | null = null;
	export let pcRefreshing = false;
	export let onFollowMusic: () => void;
	export let onLength: (seconds: number) => void;
	export let onRefreshPc: () => void;

	const chip = 'sc-opt';
	const chipOn = 'sc-opt is-on';
	const PC_LABEL: Record<PcState, string> = {
		ready: '在线',
		off: '已关机',
		'on-no-ssh': '开机了但连不上',
		'on-untrusted': '开机了但未信任',
		'on-wsl-hung': 'WSL 无响应',
		unknown: '状态未知'
	};
	const pcAgo = (ms: number | null) => {
		if (!ms) return '';
		const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
		return s < 60 ? `${s} 秒前检测` : `${Math.round(s / 60)} 分钟前检测`;
	};
	const set = (patch: Partial<VideoSettings>) => (settings = { ...settings, ...patch });
	$: subtitleStyle = settings.subtitleStyle ?? 'cinema';
	$: pcNote =
		settings.place !== 'pc' || !pc
			? ''
			: pc.state === 'on-wsl-hung'
				? '家里电脑已开机但 WSL 无响应：将自动改在服务器渲染（需在电脑上运行 wsl --shutdown 或重启恢复 WSL）。'
				: pc.state !== 'ready' && pc.state !== 'unknown'
					? '家里电脑现在不在线：会自动改在服务器渲染，成片回到这里（歌词 MV 要等电脑开机）。'
					: '';
</script>

<div class="vp" data-video-basics>
	<div class="vp-row">
		<span class="vp-label">画幅</span>
		<div class="vp-opts">
			{#each VIDEO_FRAMES as f (f.key)}
				<button type="button" class={settings.frame === f.key ? chipOn : chip} on:click={() => set({ frame: f.key })} title={f.size} data-video-frame={f.key}>
					{f.label} <span class="vp-num">{f.key}</span>{#if f.tag}<span class="opacity-70">· {f.tag}</span>{/if}
				</button>
			{/each}
		</div>
	</div>

	{#if !mv}
		<div class="vp-row">
			<span class="vp-label">时长</span>
			<div class="vp-opts">
				<button
					type="button"
					class={followsMusic ? chipOn : chip}
					disabled={musicTooLong}
					title={hasMusic ? '成片和背景音乐一样长' : '上传一首 MP3，成片和它一样长（适合把 MP3 做成 MP4）'}
					on:click={onFollowMusic}
					data-video-length="music"
				>
					跟随音乐{musicSeconds ? `（${clockLabel(musicSeconds)}）` : ''}
				</button>
				{#each VIDEO_LENGTHS as s}
					<button type="button" class={settings.seconds === s && !followsMusic ? chipOn : chip} on:click={() => onLength(s)} data-video-length={s}>
						{s >= 60 ? `${s / 60} 分钟` : `${s} 秒`}
					</button>
				{/each}
			</div>
		</div>
		<div class="vp-row">
			<span class="vp-label">配音</span>
			<div class="vp-opts">
				{#each VIDEO_VOICES as v (v.key)}
					<button type="button" class={settings.voice === v.key ? chipOn : chip} on:click={() => set({ voice: v.key })} data-video-voice={v.key || 'none'}>
						{v.label}
					</button>
				{/each}
			</div>
		</div>
		<div class="vp-row">
			<span class="vp-label">字幕</span>
			<div class="vp-opts">
				<button type="button" class={settings.subtitles ? chipOn : chip} on:click={() => set({ subtitles: true })} data-video-subtitles="on">烧录字幕</button>
				<button type="button" class={!settings.subtitles ? chipOn : chip} on:click={() => set({ subtitles: false })} data-video-subtitles="off">不要字幕</button>
				{#if settings.subtitles}
					<span class="vp-sep" aria-hidden="true" />
					<span class="contents" data-video-subtitle-styles>
						{#each VIDEO_SUBTITLE_STYLES as option (option.key)}
							<button
								type="button"
								class={subtitleStyle === option.key ? chipOn : chip}
								aria-pressed={subtitleStyle === option.key}
								title={option.key === 'box' ? '黑底条：半透明黑底字幕' : '影视描边：无底盒，细描边加轻阴影'}
								on:click={() => set({ subtitleStyle: option.key })}
								data-video-subtitle-style={option.key}>{option.label}</button
							>
						{/each}
					</span>
				{/if}
			</div>
		</div>
	{/if}

	<div class="vp-row">
		<span class="vp-label">制作</span>
		<div class="vp-opts">
			<select
				class="vp-select"
				value={settings.maker}
				on:change={(event) => set({ maker: VIDEO_MAKERS.find((m) => m.key === event.currentTarget.value)?.key ?? '' })}
				disabled={starting}
				title={settings.maker
					? `消息前加 /${settings.maker}，由它在后台独占制作，做完把成片和报告发回对话`
					: 'Hermes 自己用视频技能制作，过程和成片都在对话里'}
				aria-label="谁来做"
				data-video-maker-select
			>
				{#each VIDEO_MAKERS as m (m.key)}
					<option value={m.key}>{m.label} · {m.sub}</option>
				{/each}
			</select>
		</div>
	</div>

	<div class="vp-row">
		<span class="vp-label">渲染</span>
		<div class="vp-opts">
			{#each VIDEO_PLACES as p (p.key)}
				<button
					type="button"
					class={settings.place === p.key ? chipOn : chip}
					aria-pressed={settings.place === p.key}
					title={p.sub}
					on:click={() => set({ place: p.key })}
					data-video-place={p.key}>{p.label}</button
				>
			{/each}
			{#if pc}
				<button
					type="button"
					class="vp-pc"
					title={pc.checkedAt ? `${new Date(pc.checkedAt).toLocaleString()} 检测；点击刷新状态` : '点击刷新家里电脑状态'}
					disabled={pcRefreshing}
					on:click={onRefreshPc}
					data-pc-status={pc.state}
				>
					<span class="vp-lamp" data-state={pc.state === 'ready' ? 'ok' : pc.state === 'off' || pc.state === 'unknown' ? 'off' : 'warn'} aria-hidden="true" />
					<span class="truncate">家里电脑{PC_LABEL[pc.state]}{pcAgo(pc.checkedAt) ? ` · ${pcAgo(pc.checkedAt)}` : ''}</span>
				</button>
			{/if}
		</div>
	</div>
	{#if pcNote}
		<p class="vp-note" data-tone="warn" data-video-pc-note>{pcNote}</p>
	{/if}

	<p class="vp-note" data-video-auto-note>
		{mv
			? '分屏还是全屏动画、JIZURA 动效基调由制作者按歌曲情绪和画幅自动选。'
			: `做法、节奏、开场钩子和动画编排由制作者自动选${settings.frame === '9:16' ? '；竖屏自动按抖音爆款规格做（双钩子、快切、安全区）' : ''}。`}
	</p>
</div>

<style>
	.vp-row {
		display: grid;
		grid-template-columns: 2.75rem minmax(0, 1fr);
		align-items: baseline;
		gap: 0.6rem;
		padding: 0.55rem 0;
		border-top: 1px solid hsl(var(--tm-line));
	}
	.vp-row:first-child {
		border-top: 0;
		padding-top: 0.1rem;
	}
	.vp-label {
		font: 600 11px/1.9 var(--font-mono, ui-monospace, monospace);
		letter-spacing: 0.12em;
		color: hsl(var(--tm-muted));
	}
	.vp-opts {
		display: flex;
		min-width: 0;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.375rem;
	}
	.vp-num {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-variant-numeric: tabular-nums;
	}
	.vp-sep {
		width: 1px;
		height: 1rem;
		margin: 0 0.15rem;
		background: hsl(var(--tm-line-strong));
	}
	/* The app's global `select` rule (unlayered) outranks Tailwind's utilities: size it here. */
	.vp-select {
		min-width: 0;
		max-width: 100%;
		height: 2rem;
		padding: 0 2rem 0 0.75rem;
		border-radius: 9999px;
		border: 1px solid hsl(var(--tm-line-strong));
		background-color: hsl(var(--tm-surface-2));
		background-size: 1em 1em;
		font-size: 12.5px;
		font-weight: 500;
		color: hsl(var(--tm-ink));
		box-shadow: none;
	}
	.vp-select:focus-visible {
		outline: 2px solid hsl(var(--sc-hue));
		outline-offset: 2px;
	}
	.vp-pc {
		display: inline-flex;
		min-width: 0;
		align-items: center;
		gap: 0.4rem;
		margin-left: auto;
		padding: 0.2rem 0.5rem;
		border-radius: 9999px;
		font-size: 11px;
		color: hsl(var(--tm-muted));
		transition: background 0.15s ease;
	}
	.vp-pc:hover:not(:disabled) {
		background: hsl(var(--tm-line));
		color: hsl(var(--tm-ink));
	}
	.vp-pc:disabled {
		opacity: 0.6;
	}
	.vp-lamp {
		width: 6px;
		height: 6px;
		flex: none;
		border-radius: 9999px;
		background: hsl(var(--tm-muted) / 0.6);
	}
	.vp-lamp[data-state='ok'] {
		background: hsl(var(--tm-ok));
		box-shadow: 0 0 6px hsl(var(--tm-ok) / 0.6);
	}
	.vp-lamp[data-state='warn'] {
		background: hsl(var(--tm-warn));
	}
	.vp-note {
		margin: 0.15rem 0 0;
		padding-top: 0.55rem;
		border-top: 1px solid hsl(var(--tm-line));
		font-size: 11px;
		line-height: 1.6;
		color: hsl(var(--tm-muted));
	}
	.vp-note[data-tone='warn'] {
		color: hsl(var(--tm-warn));
	}
	.vp-note + .vp-note {
		border-top: 0;
		padding-top: 0.2rem;
	}
</style>
