<script lang="ts">
	/**
	 * 参数舱: what only the user knows about the video — frame, length, voice, subtitles — and who
	 * makes it where, as one instrument table (a label column, the options beside it). Everything
	 * else (做法, hook, choreography, JIZURA, MV form) is the maker's call (video-brief.ts).
	 */
	import './studio-deck.css';
	import type { PcState, PcStatus } from '$lib/apis/video-studio';
	import {
		VIDEO_FRAMES,
		VIDEO_LENGTHS,
		VIDEO_MAKERS,
		VIDEO_PLACES,
		VIDEO_RHYTHMS,
		VIDEO_SUBTITLE_STYLES,
		VIDEO_VOICES,
		clockLabel,
		type VideoSettings
	} from '$lib/utils/video-brief';

	export let settings: VideoSettings;
	export let mv = false;
	/** 诗词: the MV is a poem read aloud */
	export let poem = false;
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
					? `家里电脑现在不在线：会自动改在服务器渲染，成片回到这里${poem ? '' : '（歌词 MV 要等电脑开机）'}。`
					: '';
</script>

<div class="vp" data-video-basics>
	<div class="vp-row">
		<span class="vp-label">画幅</span>
		<div class="vp-opts">
			{#each VIDEO_FRAMES as f (f.key)}
				<button type="button" class={settings.frame === f.key ? chipOn : chip} on:click={() => set({ frame: f.key })} title={f.size} data-video-frame={f.key}>
					{f.label} <span class="vp-num">{f.key}</span>
				</button>
			{/each}
		</div>
	</div>

	{#if !mv}
		<div class="vp-row">
			<span class="vp-label">剪辑节奏</span>
			<div class="vp-opts" role="group" aria-label="剪辑节奏">
				{#each VIDEO_RHYTHMS as rhythm (rhythm.key)}
					<button type="button" class={(settings.rhythm ?? 'auto') === rhythm.key ? chipOn : chip}
						aria-pressed={(settings.rhythm ?? 'auto') === rhythm.key} title={rhythm.hint}
						on:click={() => set({ rhythm: rhythm.key })} data-video-rhythm={rhythm.key}>{rhythm.label}</button>
				{/each}
			</div>
		</div>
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
		<span class="vp-label">小样</span>
		<div class="vp-opts" role="group" aria-label="画面小样">
			<button
				type="button"
				class={settings.sample !== false ? chipOn : chip}
				aria-pressed={settings.sample !== false}
				title={mv && poem
					? '先出诗画对照、几张关键画面和一个约 3 秒的动作镜头给你看，你说可以再做全片'
					: mv
					? '先出角色图和几张带歌词的关键画面给你看，你说可以再做整首'
					: '先出角色图和几张关键画面给你看，你说可以再批量制作'}
				on:click={() => set({ sample: true })}
				data-video-sample="on">先给我看</button
			>
			<button
				type="button"
				class={settings.sample === false ? chipOn : chip}
				aria-pressed={settings.sample === false}
				title="不停下等你确认，直接做完整片"
				on:click={() => set({ sample: false })}
				data-video-sample="off">直接做完</button
			>
		</div>
	</div>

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
		{mv && poem
			? '画风由制作者按诗的时代、情绪和意象自动选；全屏动画，不分屏。'
			: mv
			? '画风、分屏还是全屏动画、JIZURA 动效基调由制作者按歌词和歌曲情绪自动选。'
			: settings.rhythm === 'calm' || settings.rhythm === 'brisk'
				? VIDEO_RHYTHMS.find((r) => r.key === settings.rhythm)?.hint
				: `做法、节奏、开场钩子、动画编排和画风由制作者按剧本自动选${settings.frame === '9:16' ? '；竖屏自动按抖音爆款规格做（双钩子、快切、安全区）' : ''}。`}
	</p>
</div>

<style>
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
</style>
