<script lang="ts">
	import {
		VIDEO_STYLES,
		VIDEO_STYLE_CUSTOM_MAX,
		VIDEO_APPEARANCE_MAX,
		VIDEO_MEDIUMS,
		videoMedium,
		videoSamplePath,
		type VideoStyleKey,
		type VideoStylePick
	} from '$lib/utils/video-styles';

	export let value: VideoStyleKey = 'auto';
	export let custom = '';
	export let appearance = '';
	export let recipe = '';
	export let disabled = false;
	export let hasReference = false;
	export let title = '动画画风';
	export let mvMode = false;
	/** what 自动选择 picked from the request (shown while value is 'auto') */
	export let pick: VideoStylePick | null = null;
	export let onChange: (value: VideoStyleKey, custom: string) => void;
	export let onAppearance: (value: string) => void = () => {};

	type Category = 'all' | 'anime' | 'mg';
	let category: Category = 'all';

	$: autoKey = value === 'auto' ? pick?.key : undefined;
	/** how the shown style is made (插画分镜 / 图形动效); 动态图解 and 绘本动画 decide it themselves */
	$: shownMedium = shown ? videoMedium(shown.key, recipe) : null;
	$: shown = VIDEO_STYLES.find((s) => s.key === (value === 'auto' ? autoKey : value));
	$: animeCount = VIDEO_STYLES.filter((s) => 'douyin' in s && s.douyin).length;
	$: mgCount = VIDEO_STYLES.filter((s) => s.source === 'mg-styles-15').length;
	$: visibleStyles =
		category === 'anime'
			? VIDEO_STYLES.filter((s) => 'douyin' in s && s.douyin)
			: category === 'mg'
				? VIDEO_STYLES.filter((s) => s.source === 'mg-styles-15')
				: VIDEO_STYLES;

	const modes = [
		{ key: 'auto', label: '自动选择' },
		{ key: 'reference', label: '跟随参考' },
		{ key: 'custom', label: '自定义' }
	] as const;
</script>

<fieldset {disabled} class="min-w-0 space-y-3" title={mvMode ? '决定 MV 卡通/动画画面的美术风格（绝不做纯文字）' : '每幕做贴合字幕的动画场景，不做纯文字黑屏'} data-video-styles>
	<legend class="sr-only">{title}</legend>
	<div class="flex flex-wrap items-center justify-between gap-2">
		<div class="flex flex-wrap items-center gap-1.5">
			{#each modes as mode}
				<button
					type="button"
					aria-pressed={value === mode.key}
					data-video-style={mode.key}
					on:click={() => onChange(mode.key, custom)}
					class="sc-opt {value === mode.key ? 'is-on' : ''}">{mode.label}</button
				>
			{/each}
		</div>
		<div class="vsp-seg" role="group" aria-label="风格分类" data-video-style-filter>
			<button type="button" aria-pressed={category === 'all'} on:click={() => (category = 'all')} data-video-style-cat="all"
				>全部 <b>{VIDEO_STYLES.length}</b></button
			>
			<button type="button" aria-pressed={category === 'anime'} on:click={() => (category = 'anime')} data-video-style-cat="anime"
				>动画精选 <b>{animeCount}</b></button
			>
			<button type="button" aria-pressed={category === 'mg'} on:click={() => (category = 'mg')} data-video-style-cat="mg"
				>通用 MG <b>{mgCount}</b></button
			>
		</div>
	</div>

	{#if value === 'custom'}
		<div class="space-y-1.5">
			<label class="block text-xs text-gray-600 dark:text-gray-300" for="video-custom-style"
				>描述想要的动画画风、角色造型、场景光影与节奏</label
			>
			<textarea
				id="video-custom-style"
				data-video-custom-style
				value={custom}
				maxlength={VIDEO_STYLE_CUSTOM_MAX}
				rows="3"
				on:input={(event) => onChange('custom', event.currentTarget.value)}
				placeholder="例如：吉卜力暖色手绘动画，主角背着书包走过夏日海边铁道，镜头温柔推近，风吹衣角与海浪微动"
				class="vsp-input w-full p-2.5 text-sm"
			/>
		</div>
	{:else if value === 'reference'}
		<p class="vsp-hint">
			{hasReference ? '跟随参考的场景、动作、镜头和外观。' : '请添加参考图片或视频后再增强或制作。'}
			合集请在需求里写明类别或时间段；参考不等于剪入原片。
		</p>
	{:else if value === 'auto'}
		<p class="vsp-hint" data-video-auto-pick>
			{#if pick?.key === 'reference'}
				附件里有参考视频：跟随参考的风格制作。
			{:else if shown}
				将用<b class="vsp-hue">「{shown.label}」</b>{pick?.words.length
					? `：需求提到「${pick.words.join('」「')}」`
					: '：按当前模式默认推荐'}。点卡片可改选。
			{/if}
		</p>
	{/if}

	<div class="vsp-grid" data-video-style-grid>
		{#each visibleStyles as preset (preset.key)}
			{@const isAnime = 'douyin' in preset && preset.douyin}
			{@const isVertical = 'vertical' in preset && preset.vertical}
			<button
				type="button"
				aria-pressed={value === preset.key}
				data-video-style={preset.key}
				data-video-style-auto={autoKey === preset.key ? '' : undefined}
				on:click={() => onChange(preset.key, custom)}
				class="vsp-card {value === preset.key ? 'sc-lit' : ''}"
				data-auto={autoKey === preset.key || undefined}
			>
				<span class="vsp-thumb">
					<img
						src={videoSamplePath(preset.key, 'jpg')}
						alt=""
						loading="lazy"
						width="640"
						height="360"
						class="aspect-video w-full object-cover"
					/>
					{#if autoKey === preset.key}
						<span class="vsp-tag" data-tone="hue">自动</span>
					{:else if isAnime}
						<span class="vsp-tag">动画</span>
					{/if}
					{#if isVertical}
						<span class="vsp-tag vsp-tag-r">9:16</span>
					{/if}
				</span>
				<span class="vsp-name">{preset.label}</span>
				<span class="vsp-sub">{preset.sub}</span>
			</button>
		{/each}
	</div>

	{#if shown}
		{@const isVertical = 'vertical' in shown && shown.vertical}
		<details class="vsp-detail" data-video-presentation>
			<summary class="vsp-summary">
				<span class="vsp-caret" aria-hidden="true" />
				<span class="shrink-0 text-xs font-semibold text-gray-900 dark:text-gray-100">{shown.label}</span>
				<span class="shrink-0 text-2xs text-gray-500 dark:text-gray-400 max-sm:hidden">{shown.en}</span>
				{#if shownMedium}
					<span class="dk-chip shrink-0" title={VIDEO_MEDIUMS[shownMedium].short} data-video-style-medium={shownMedium}
						>{VIDEO_MEDIUMS[shownMedium].label}</span
					>
				{/if}
				<span class="min-w-0 flex-1 truncate text-2xs text-gray-500 dark:text-gray-400">适合：{shown.fits}</span>
				<span class="shrink-0 text-2xs text-gray-500 dark:text-gray-400">样片与技法</span>
			</summary>
			<div class="flex flex-col gap-3 pt-3 sm:flex-row sm:items-start">
				{#key shown.key}
					<!-- Only the shown sample can load; no autoplay or simultaneous video decoders. -->
					<video
						controls
						muted
						playsinline
						preload="none"
						poster={videoSamplePath(shown.key, 'jpg')}
						src={videoSamplePath(shown.key, 'mp4')}
						aria-label={`${shown.label}样片`}
						class="shrink-0 rounded-lg bg-black {isVertical
							? 'mx-auto aspect-[9/16] w-32 sm:mx-0 sm:w-28 object-contain'
							: 'w-full aspect-video sm:w-52'}"
						data-video-style-sample
					/>
				{/key}
				<div class="min-w-0 flex-1 space-y-1.5">
					<dl class="space-y-1 text-xs leading-relaxed text-gray-600 dark:text-gray-300">
						<div>
							<dt class="inline font-medium text-gray-800 dark:text-gray-200">适合：</dt>
							<dd class="inline">{shown.fits}</dd>
						</div>
						<div>
							<dt class="inline font-medium text-gray-800 dark:text-gray-200">特征：</dt>
							<dd class="inline">{shown.look}</dd>
						</div>
						{#if recipe !== 'footage' && recipe !== 'story'}
							<div>
								<dt class="inline font-medium text-gray-800 dark:text-gray-200">技法：</dt>
								<dd class="inline">{shown.motion}</dd>
							</div>
						{/if}
					</dl>
					{#if !mvMode && recipe === 'footage'}
						<p class="text-2xs text-gray-500">
							素材精剪保留原素材主体，只把该风格用在卡通贴纸、动态转场与包装上。
						</p>
					{:else if !mvMode && recipe === 'story'}
						<p class="text-2xs text-amber-700 dark:text-amber-300">
							绘本动画用统一画风分镜叠动态光影、天气与视差；要角色关节连续动画可选「剧情动画」。
						</p>
					{/if}
					<p class="text-2xs leading-relaxed text-gray-500 dark:text-gray-400">
						{#if shown.source === 'mg-styles-15'}
							样片来自 <a
								class="underline"
								href="https://github.com/Vincentwei1021/mg-styles-15"
								target="_blank"
								rel="noopener noreferrer">mg-styles-15</a
							>（MIT），无声预览，只示范风格质感；成片按你的主题和设置制作。
						{:else}
							原创动画风动态样片，无声预览，示范角色与场景氛围；成片按你的字幕或歌词量身制作。
						{/if}
					</p>
				</div>
			</div>
		</details>
	{/if}

	<label class="vsp-appearance">
		<span class="shrink-0 text-xs text-gray-500 dark:text-gray-400">配色偏好</span>
		<input
			id="video-appearance"
			data-video-appearance
			value={appearance}
			maxlength={VIDEO_APPEARANCE_MAX}
			on:input={(event) => onAppearance(event.currentTarget.value)}
			placeholder="可选 · 例如：夏日薄荷蓝与暖橙光影，主角戴眼镜（不改变技法、时长或配音）"
			class="vsp-input min-w-0 flex-1 px-3 py-1.5 text-xs"
		/>
	</label>
</fieldset>

<style>
	.vsp-hint {
		font-size: 12px;
		line-height: 1.6;
		color: hsl(var(--tm-muted));
	}
	.vsp-hue {
		font-weight: 600;
		color: hsl(var(--sc-hue));
	}
	.vsp-seg {
		display: inline-flex;
		gap: 2px;
		padding: 2px;
		border-radius: 9999px;
		border: 1px solid hsl(var(--tm-line-strong));
		background: hsl(var(--tm-surface-2));
		font-size: 11px;
	}
	.vsp-seg > button {
		padding: 0.15rem 0.6rem;
		border-radius: 9999px;
		color: hsl(var(--tm-muted));
		transition:
			color 0.15s ease,
			background 0.15s ease;
	}
	.vsp-seg > button > b {
		font: 600 10.5px var(--font-mono, ui-monospace, monospace);
		opacity: 0.8;
	}
	.vsp-seg > button:hover {
		color: hsl(var(--tm-ink));
	}
	.vsp-seg > button[aria-pressed='true'] {
		color: hsl(var(--sc-hue));
		background: hsl(var(--sc-hue) / 0.12);
		box-shadow: inset 0 0 0 1px hsl(var(--sc-hue) / 0.3);
	}
	/* narrow: one swiped row; wide (≥1200): two rows of six, no scrolling */
	.vsp-grid {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: 9.5rem;
		gap: 0.5rem;
		overflow-x: auto;
		scroll-snap-type: x proximity;
		padding-bottom: 0.25rem;
		scrollbar-width: thin;
	}
	@media (min-width: 75rem) {
		.vsp-grid {
			grid-auto-flow: row;
			grid-template-columns: repeat(6, minmax(0, 1fr));
			grid-auto-columns: auto;
			overflow: visible;
		}
	}
	.vsp-card {
		position: relative;
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 0.1rem;
		padding: 0.3rem 0.3rem 0.4rem;
		border-radius: 0.75rem;
		border: 1px solid hsl(var(--tm-line-strong));
		background: hsl(var(--tm-surface-2));
		text-align: left;
		scroll-snap-align: start;
		transition:
			border-color 0.15s ease,
			transform 0.2s ease;
	}
	.vsp-card:hover {
		border-color: hsl(var(--sc-hue) / 0.45);
	}
	.vsp-card[data-auto]:not(.sc-lit) {
		border-style: dashed;
		border-color: hsl(var(--sc-hue) / 0.6);
	}
	.vsp-card:focus-visible {
		outline: 2px solid hsl(var(--sc-hue));
		outline-offset: 2px;
	}
	.vsp-thumb {
		position: relative;
		display: block;
		overflow: hidden;
		border-radius: 0.5rem;
		background: #0b0d14;
	}
	.vsp-tag {
		position: absolute;
		left: 0.3rem;
		top: 0.3rem;
		padding: 0.05rem 0.35rem;
		border-radius: 0.3rem;
		font: 600 10px/1.4 var(--font-mono, ui-monospace, monospace);
		color: #fff;
		background: rgb(0 0 0 / 0.6);
	}
	.vsp-tag[data-tone='hue'] {
		background: hsl(var(--sc-hue));
		color: hsl(var(--sc-on-hue, 0 0% 100%));
	}
	.vsp-tag-r {
		left: auto;
		right: 0.3rem;
	}
	.vsp-name {
		margin-top: 0.3rem;
		padding: 0 0.15rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
		font-weight: 600;
		color: hsl(var(--tm-ink));
	}
	.vsp-sub {
		padding: 0 0.15rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 11px;
		color: hsl(var(--tm-muted));
	}
	.vsp-detail {
		border-radius: 0.75rem;
		border: 1px solid hsl(var(--tm-line));
		background: hsl(var(--tm-surface-2));
		padding: 0.5rem 0.75rem;
	}
	.vsp-summary {
		display: flex;
		min-width: 0;
		cursor: pointer;
		align-items: center;
		gap: 0.5rem;
		list-style: none;
	}
	.vsp-summary::-webkit-details-marker {
		display: none;
	}
	.vsp-caret {
		width: 0.4rem;
		height: 0.4rem;
		flex: none;
		border-right: 1.5px solid hsl(var(--sc-hue));
		border-bottom: 1.5px solid hsl(var(--sc-hue));
		transform: rotate(-45deg);
		transition: transform 0.2s ease;
	}
	.vsp-detail[open] .vsp-caret {
		transform: rotate(45deg);
	}
	.vsp-appearance {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 0.6rem;
	}
	.vsp-input {
		border-radius: 0.6rem;
		border: 1px solid hsl(var(--tm-line-strong));
		background: transparent;
		color: hsl(var(--tm-ink));
		outline: none;
	}
	.vsp-input:focus {
		border-color: hsl(var(--sc-hue) / 0.55);
	}
</style>
