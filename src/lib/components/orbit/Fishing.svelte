<script lang="ts">
	import { onDestroy } from 'svelte';
	import {
		species,
		rodFor,
		rollCatch,
		type AquariumMap,
		type Species
	} from './orbit';
	import OrbitArt from './OrbitArt.svelte';

	export let tank: AquariumMap = {};
	export let onSaveTank: (next: AquariumMap) => void = () => {};
	export let onBiteChange: (biting: boolean) => void = () => {};

	type Phase = 'idle' | 'waiting' | 'nibble' | 'bite';

	let phase: Phase = 'idle';
	let biteStart = 0;
	let biteLimit = 3000;
	let remainRatio = 1;
	let streak = 0;
	let statusText = '抛竿入海，浮标亮起金色光环时立即收竿';
	let lastCatch: {
		sp: Species;
		cm: number;
		perfect: boolean;
		isNew: boolean;
		isRecord: boolean;
	} | null = null;
	let inspectedId = '';
	let castButton: HTMLButtonElement;

	let mainTimer: ReturnType<typeof setTimeout> | undefined;
	let nibbleTimer: ReturnType<typeof setTimeout> | undefined;
	let tickTimer: ReturnType<typeof setInterval> | undefined;

	function clearAll() {
		clearTimeout(mainTimer);
		clearTimeout(nibbleTimer);
		clearInterval(tickTimer);
		onBiteChange(false);
	}

	onDestroy(clearAll);

	$: unlockedList = species.filter((s) => (tank[s.id]?.count || 0) > 0);
	$: unlockedCount = unlockedList.length;
	$: totalCaught = Object.values(tank).reduce((sum, row) => sum + row.count, 0);
	$: rod = rodFor(unlockedCount);
	$: inspected = species.find((s) => s.id === inspectedId && (tank[s.id]?.count || 0) > 0) || null;

	function startCast() {
		if (phase === 'waiting' || phase === 'nibble') return;
		if (phase === 'bite') {
			reelIn();
			return;
		}
		clearAll();
		phase = 'waiting';
		statusText = '浮标落入星海，静候水下动静…';
		const waitMs = 1100 + Math.random() * 2400;
		const warnAt = Math.max(450, waitMs - 550);
		nibbleTimer = setTimeout(() => {
			if (phase === 'waiting') {
				phase = 'nibble';
				statusText = '水面泛起涟漪，准备收竿…';
			}
		}, warnAt);
		mainTimer = setTimeout(() => {
			phase = 'bite';
			biteStart = Date.now();
			biteLimit = rod.windowMs;
			remainRatio = 1;
			onBiteChange(true);
			statusText = '咬钩了！立即收竿！';
			tickTimer = setInterval(() => {
				const elapsed = Date.now() - biteStart;
				remainRatio = Math.max(0, 1 - elapsed / biteLimit);
				if (elapsed >= biteLimit) {
					clearAll();
					phase = 'idle';
					streak = 0;
					statusText = '星海生物钻进了星云，再抛一竿试试';
				}
			}, 45);
			mainTimer = setTimeout(() => {
				if (phase === 'bite') {
					clearAll();
					phase = 'idle';
					streak = 0;
					statusText = '星海生物钻进了星云，再抛一竿试试';
				}
			}, biteLimit + 40);
		}, waitMs);
	}

	function reelIn() {
		if (phase !== 'bite') return;
		const elapsed = Date.now() - biteStart;
		clearAll();
		phase = 'idle';
		if (elapsed > biteLimit) {
			streak = 0;
			statusText = '慢了一拍，鱼脱钩了';
			return;
		}
		const perfect = elapsed <= rod.perfectMs;
		streak = perfect ? streak + 1 : 0;
		const { index, cm } = rollCatch(Math.random, perfect, rod.tier);
		const sp = species[index];
		const prev = tank[sp.id];
		const isNew = !prev;
		const isRecord = !!prev && cm > prev.bestCm;
		const next: AquariumMap = {
			...tank,
			[sp.id]: {
				count: (prev?.count || 0) + 1,
				bestCm: prev ? Math.max(prev.bestCm, cm) : cm,
				firstAt: prev?.firstAt || Math.floor(Date.now() / 1000)
			}
		};
		tank = next;
		onSaveTank(next);
		lastCatch = { sp, cm, perfect, isNew, isRecord };
		inspectedId = sp.id;
		statusText = `${perfect ? '完美起竿' : '收竿成功'} · 捕获「${sp.name}」${cm} cm`;
	}

	const CONTROLS = 'button, a, input, textarea, select';
	const controlOf = (e: Event) => (e.target as Element | null)?.closest?.(CONTROLS) ?? null;
	// The control clicked last keeps the focus, but Space after a click still means the rod. One
	// reached with Tab gets its Space.
	let clicked: Element | null = null;

	function handleKey(e: KeyboardEvent) {
		if (e.code === 'Tab') clicked = null;
		if (e.code === 'Space' && !e.repeat) {
			const control = controlOf(e);
			if (control && control !== castButton && control !== clicked) return;
			e.preventDefault();
			if (phase === 'idle') startCast();
			else if (phase === 'bite') reelIn();
		}
	}

	$: actionLabel =
		phase === 'idle'
			? '抛竿'
			: phase === 'bite'
				? '收竿'
				: phase === 'nibble'
					? '蓄力中…'
					: '静候咬钩…';
</script>

<svelte:window on:keydown={handleKey} on:pointerdown={(e) => (clicked = controlOf(e))} />

<div class="fish-stage" class:is-nibble={phase === 'nibble'} class:is-bite={phase === 'bite'}>
	<img
		class="fish-bg"
		src="/static/orbit/fishing-bg.webp"
		alt=""
		decoding="async"
		draggable="false"
	/>
	<div class="fish-vignette" aria-hidden="true"></div>

	<!-- Discovered cosmic creatures gliding translucently in the bioluminescent depths -->
	<div class="fish-swim" aria-hidden="true">
		{#each unlockedList.slice(0, 8) as sp, i}
			<span
				class="fish-swimmer"
				style:left={`${8 + ((i * 23 + (i % 2) * 9) % 76)}%`}
				style:top={`${50 + ((i * 15) % 34)}%`}
			>
				<OrbitArt kind="fish" id={sp.id} />
			</span>
		{/each}
	</div>

	<!-- Interactive holographic rod, starlight line & bobber aligned to the water horizon -->
	<svg class="fish-overlay" viewBox="0 0 520 260" role="img" aria-label="星海钓场">
		<defs>
			<radialGradient id="fsGlow">
				<stop offset="0" stop-color="#fde047" stop-opacity=".9" />
				<stop offset=".45" stop-color="#f59e0b" stop-opacity=".42" />
				<stop offset="1" stop-color="#fde047" stop-opacity="0" />
			</radialGradient>
			<radialGradient id="fsCyan">
				<stop offset="0" stop-color="#67e8f9" stop-opacity=".55" />
				<stop offset="1" stop-color="#38bdf8" stop-opacity="0" />
			</radialGradient>
			<linearGradient id="fsRod" x1="1" y1="1" x2="0" y2="0">
				<stop offset="0" stop-color="#334155" />
				<stop offset=".55" stop-color="#94a3b8" />
				<stop offset="1" stop-color="#67e8f9" />
			</linearGradient>
		</defs>

		<!-- Star rod + luminous energy core -->
		<path
			d="M524 168 Q442 94 356 54"
			fill="none"
			stroke="url(#fsRod)"
			stroke-width="3.6"
			stroke-linecap="round"
		/>
		<path
			d="M524 168 Q442 94 356 54"
			fill="none"
			stroke="#bae6fd"
			stroke-width="1.1"
			opacity=".75"
		/>
		<circle cx="356" cy="54" r="3" fill="#67e8f9" />

		<!-- Starlight line -->
		<path
			d={phase === 'idle'
				? 'M356 54 Q312 86 260 112'
				: phase === 'bite'
					? 'M356 54 L260 120'
					: 'M356 54 Q306 84 260 115'}
			fill="none"
			stroke={phase === 'bite' ? '#fef08a' : '#bae6fd'}
			stroke-width={phase === 'bite' ? '1.6' : '1.1'}
			stroke-dasharray={phase === 'idle' ? '4 4' : 'none'}
			opacity={phase === 'bite' ? '.95' : '.75'}
		/>

		<!-- Bobber + concentric holographic ripples on water horizon -->
		<g
			transform={phase === 'bite'
				? 'translate(260 120)'
				: phase === 'nibble'
					? 'translate(260 116)'
					: 'translate(260 112)'}
		>
			{#if phase === 'bite'}
				<circle r="44" fill="url(#fsGlow)" />
				<ellipse cy="4" rx="34" ry="8" fill="none" stroke="#fde047" stroke-width="2" opacity=".95" />
				<ellipse cy="4" rx="54" ry="13" fill="none" stroke="#67e8f9" stroke-width="1.4" opacity=".68" />
				<ellipse cy="4" rx="74" ry="18" fill="none" stroke="#fde047" stroke-width=".9" opacity=".36" />
			{:else if phase === 'nibble'}
				<circle r="24" fill="url(#fsCyan)" />
				<ellipse cy="4" rx="24" ry="6" fill="none" stroke="#67e8f9" stroke-width="1.6" opacity=".88" />
				<ellipse cy="4" rx="40" ry="10" fill="none" stroke="#bae6fd" stroke-width="1" opacity=".42" />
			{:else}
				<circle r="16" fill="url(#fsCyan)" opacity=".65" />
				<ellipse cy="4" rx="18" ry="4.5" fill="none" stroke="#bae6fd" stroke-width="1.1" opacity=".48" />
			{/if}
			<circle
				r="7"
				fill={phase === 'bite' ? '#fde047' : '#fb7185'}
				stroke="#ffffff"
				stroke-width="1.6"
			/>
			<circle cx="-2.1" cy="-2.1" r="2" fill="#ffffff" opacity=".85" />
		</g>
	</svg>

	<div class="fish-hud-top">
		<span class="orbit-pill">
			<strong>{rod.name}</strong>
			<em>Lv.{rod.tier}</em>
		</span>
		{#if phase === 'bite'}
			<span class="orbit-pill is-gold">⚡ 咬钩了！立即起竿</span>
		{:else if streak >= 2}
			<span class="orbit-pill is-gold">完美连击 ×{streak}</span>
		{/if}
	</div>

	{#if phase === 'bite'}
		<div class="bite-meter" aria-hidden="true">
			<div class="bite-fill" style:width={`${(remainRatio * 100).toFixed(1)}%`}></div>
		</div>
	{/if}
</div>

<div class="fish-controls">
	<!-- svelte-ignore a11y-autofocus -->
	<button
		bind:this={castButton}
		type="button"
		autofocus
		class="orbit-btn-primary"
		class:is-bite={phase === 'bite'}
		disabled={phase === 'waiting' || phase === 'nibble'}
		aria-pressed={phase === 'bite'}
		on:click={startCast}
	>
		{actionLabel}
	</button>
	<div class="fish-status">
		<strong aria-live="polite">{statusText}</strong>
		<small>
			{rod.nextUnlock
				? `再解锁 ${rod.nextUnlock - unlockedCount} 种升级钓竿 · 桌面可按空格操作`
				: '满级跃迁钓竿 · 稀有与尺寸加成生效中'}
		</small>
	</div>
</div>

{#if lastCatch}
	<div class="catch-card is-{lastCatch.sp.rarity}" style:--sp-c={lastCatch.sp.color}>
		<div class="catch-icon"><OrbitArt kind="fish" id={lastCatch.sp.id} /></div>
		<div class="catch-body">
			<div class="catch-head">
				<strong>{lastCatch.sp.name}</strong>
				<span class="rarity-tag is-{lastCatch.sp.rarity}">{lastCatch.sp.rarityLabel}</span>
				{#if lastCatch.perfect}<span class="rarity-tag is-perfect">完美起竿</span>{/if}
				{#if lastCatch.isNew}<span class="rarity-tag is-new">图鉴解锁</span>{/if}
				{#if lastCatch.isRecord}<span class="rarity-tag is-new">新纪录</span>{/if}
			</div>
			<p>{lastCatch.sp.note}</p>
			<small>本次测量 {lastCatch.cm} cm · 累计捕获 {tank[lastCatch.sp.id]?.count || 1} 次</small>
		</div>
	</div>
{/if}

<div class="tank-head">
	<div>
		<h3>舰内水族馆</h3>
		<small>保存在当前浏览器 · 任务结束后仍可随时垂钓</small>
	</div>
	<span class="orbit-pill">
		<strong>{unlockedCount}/{species.length}</strong> 种 · <em>{totalCaught} 件收藏</em>
	</span>
</div>

<div class="tank-grid">
	{#each species as sp}
		{@const rec = tank[sp.id]}
		<button
			type="button"
			class="tank-slot"
			class:is-found={!!rec}
			class:is-selected={inspected?.id === sp.id}
			disabled={!rec}
			style:--sp-c={sp.color}
			on:click={() => (inspectedId = sp.id)}
		>
			<span class="tank-art" class:is-locked={!rec}><OrbitArt kind="fish" id={sp.id} /></span>
			<span class="tank-info">
				<strong>{rec ? sp.name : '未发现物种'}</strong>
				<small>
					{#if rec}
						×{rec.count} · 最长 {rec.bestCm} cm
					{:else}
						{sp.rarityLabel} · 待垂钓
					{/if}
				</small>
			</span>
		</button>
	{/each}
</div>

{#if inspected && (!lastCatch || lastCatch.sp.id !== inspected.id)}
	<div class="catch-card is-compact is-{inspected.rarity}" style:--sp-c={inspected.color}>
		<div class="catch-icon"><OrbitArt kind="fish" id={inspected.id} /></div>
		<div class="catch-body">
			<div class="catch-head">
				<strong>{inspected.name}</strong>
				<span class="rarity-tag is-{inspected.rarity}">{inspected.rarityLabel}</span>
			</div>
			<p>{inspected.note}</p>
			<small>已捕获 {tank[inspected.id]?.count} 次 · 最高纪录 {tank[inspected.id]?.bestCm} cm</small>
		</div>
	</div>
{/if}

<style>
	.fish-stage {
		position: relative;
		aspect-ratio: 16 / 9;
		overflow: hidden;
		border: 1px solid rgba(103, 232, 249, 0.28);
		border-radius: 20px;
		background: #061024;
		box-shadow:
			0 18px 42px -18px rgba(2, 6, 23, 0.9),
			0 0 0 1px rgba(56, 189, 248, 0.08);
		transition: border-color 0.2s ease, box-shadow 0.2s ease;
	}
	@media (min-width: 600px) {
		.fish-stage {
			aspect-ratio: 16 / 8;
		}
	}
	.fish-stage.is-nibble {
		border-color: rgba(103, 232, 249, 0.72);
		box-shadow:
			0 0 0 1px rgba(103, 232, 249, 0.28),
			0 14px 36px -14px rgba(56, 189, 248, 0.45);
	}
	.fish-stage.is-bite {
		border-color: rgba(253, 224, 71, 0.92);
		box-shadow:
			0 0 0 2px rgba(253, 224, 71, 0.35),
			0 0 36px -4px rgba(250, 204, 21, 0.45);
	}
	.fish-bg {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}
	.fish-vignette {
		position: absolute;
		inset: 0;
		pointer-events: none;
		background: linear-gradient(
			180deg,
			rgba(5, 10, 24, 0.34) 0%,
			rgba(5, 10, 24, 0) 28%,
			rgba(5, 10, 24, 0.08) 72%,
			rgba(4, 10, 22, 0.65) 100%
		);
	}
	.fish-overlay {
		position: relative;
		z-index: 2;
		display: block;
		width: 100%;
		height: 100%;
	}
	.fish-swim {
		position: absolute;
		inset: 0;
		z-index: 1;
		pointer-events: none;
	}
	.fish-swimmer {
		position: absolute;
		width: 48px;
		height: 48px;
		opacity: 0.92;
		filter: drop-shadow(0 4px 10px rgba(3, 10, 26, 0.55));
	}
	.fish-hud-top {
		position: absolute;
		top: 11px;
		left: 12px;
		right: 12px;
		z-index: 3;
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 8px;
		pointer-events: none;
	}
	.bite-meter {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 4;
		height: 6px;
		background: rgba(8, 15, 32, 0.72);
	}
	.bite-fill {
		height: 100%;
		background: linear-gradient(90deg, #38bdf8, #fde047 65%, #fb923c);
		box-shadow: 0 0 14px rgba(253, 224, 71, 0.85);
		transition: width 45ms linear;
	}
	.fish-controls {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 13px;
		margin: 13px 0;
	}
	.fish-status {
		min-width: 0;
		flex: 1 1 200px;
		display: grid;
		gap: 2px;
	}
	.fish-status strong {
		font-size: 14.5px;
		color: #f8fafc;
	}
	.orbit-btn-primary {
		min-width: 118px;
		min-height: 44px;
		padding: 0 22px;
		border: 1px solid rgba(125, 211, 252, 0.55);
		border-radius: 14px;
		background: linear-gradient(135deg, #0284c7, #3b82f6 55%, #6366f1);
		color: #fff;
		font-weight: 680;
		font-size: 14px;
		letter-spacing: 0.02em;
		cursor: pointer;
		box-shadow:
			0 8px 24px -8px rgba(56, 189, 248, 0.65),
			inset 0 1px 0 rgba(255, 255, 255, 0.25);
		transition: transform 0.12s ease, box-shadow 0.15s ease, opacity 0.15s ease;
	}
	.orbit-btn-primary:hover:not(:disabled) {
		box-shadow:
			0 10px 28px -6px rgba(56, 189, 248, 0.8),
			inset 0 1px 0 rgba(255, 255, 255, 0.32);
	}
	.orbit-btn-primary.is-bite {
		border-color: #fef08a;
		background: linear-gradient(135deg, #f59e0b, #fde047);
		color: #090e1c;
		box-shadow: 0 0 28px rgba(250, 204, 21, 0.62);
	}
	.orbit-btn-primary:disabled {
		opacity: 0.58;
		cursor: default;
		box-shadow: none;
	}
	.catch-card {
		position: relative;
		overflow: hidden;
		display: flex;
		align-items: center;
		gap: 15px;
		padding: 14px 16px;
		margin: 12px 0 15px;
		border: 1px solid color-mix(in srgb, var(--sp-c, #38bdf8) 58%, rgba(255, 255, 255, 0.16));
		border-radius: 18px;
		background:
			radial-gradient(circle at 12% 50%, color-mix(in srgb, var(--sp-c, #38bdf8) 22%, transparent), transparent 52%),
			linear-gradient(155deg, rgba(18, 30, 56, 0.88), rgba(8, 14, 30, 0.94));
		box-shadow: 0 14px 32px -16px color-mix(in srgb, var(--sp-c, #38bdf8) 75%, transparent);
	}
	.catch-card::before {
		content: '';
		position: absolute;
		inset: 0 0 auto;
		height: 2px;
		background: linear-gradient(90deg, var(--sp-c, #38bdf8), transparent 78%);
	}
	.catch-icon {
		flex: none;
		width: 72px;
		height: 72px;
		border-radius: 16px;
		overflow: hidden;
		background: #071024;
		border: 1.5px solid color-mix(in srgb, var(--sp-c, #38bdf8) 72%, rgba(255, 255, 255, 0.25));
		box-shadow: 0 8px 22px -6px color-mix(in srgb, var(--sp-c, #38bdf8) 65%, transparent);
	}
	.catch-body {
		min-width: 0;
		flex: 1;
		display: grid;
		gap: 4px;
	}
	.catch-body p {
		margin: 0;
		font-size: 13px;
		color: #e2e8f0;
	}
	.catch-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.catch-head strong {
		font-size: 15.5px;
		font-weight: 700;
		color: #ffffff;
	}
	.rarity-tag {
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 640;
		background: rgba(148, 163, 184, 0.18);
		color: #cbd5e1;
	}
	.rarity-tag.is-rare {
		background: rgba(56, 189, 248, 0.22);
		border: 1px solid rgba(56, 189, 248, 0.35);
		color: #bae6fd;
	}
	.rarity-tag.is-epic {
		background: rgba(129, 140, 248, 0.26);
		border: 1px solid rgba(129, 140, 248, 0.42);
		color: #e0e7ff;
	}
	.rarity-tag.is-curio {
		background: rgba(52, 211, 153, 0.22);
		border: 1px solid rgba(52, 211, 153, 0.38);
		color: #a7f3d0;
	}
	.rarity-tag.is-legendary {
		background: linear-gradient(135deg, rgba(251, 146, 60, 0.34), rgba(250, 204, 21, 0.22));
		border: 1px solid rgba(251, 191, 36, 0.55);
		color: #fef08a;
	}
	.rarity-tag.is-perfect {
		background: rgba(250, 204, 21, 0.24);
		border: 1px solid rgba(250, 204, 21, 0.45);
		color: #fef08a;
	}
	.rarity-tag.is-new {
		background: rgba(45, 212, 191, 0.24);
		border: 1px solid rgba(45, 212, 191, 0.45);
		color: #99f6e4;
	}
	.tank-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin: 15px 0 10px;
	}
	.tank-head h3 {
		margin: 0;
		font-size: 14.5px;
		font-weight: 680;
		color: #f8fafc;
	}
	.tank-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 8px;
	}
	@media (min-width: 600px) {
		.tank-grid {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	.tank-slot {
		position: relative;
		overflow: hidden;
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
		min-height: 62px;
		padding: 8px 10px;
		border: 1px solid rgba(148, 163, 184, 0.14);
		border-radius: 14px;
		background: linear-gradient(155deg, rgba(19, 30, 54, 0.62), rgba(9, 15, 30, 0.78));
		color: #e2e8f0;
		text-align: left;
		cursor: pointer;
		transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
	}
	.tank-slot.is-found {
		border-color: color-mix(in srgb, var(--sp-c, #38bdf8) 32%, rgba(148, 163, 184, 0.18));
		background:
			radial-gradient(circle at 14% 50%, color-mix(in srgb, var(--sp-c, #38bdf8) 14%, transparent), transparent 56%),
			linear-gradient(155deg, rgba(20, 32, 58, 0.76), rgba(10, 16, 33, 0.86));
	}
	.tank-slot:not(:disabled):hover {
		border-color: color-mix(in srgb, var(--sp-c, #38bdf8) 68%, rgba(255, 255, 255, 0.2));
		box-shadow: 0 10px 24px -14px color-mix(in srgb, var(--sp-c, #38bdf8) 70%, transparent);
	}
	.tank-slot.is-selected {
		border-color: var(--sp-c, #38bdf8);
		box-shadow:
			0 0 0 1px color-mix(in srgb, var(--sp-c, #38bdf8) 38%, transparent),
			0 10px 26px -12px color-mix(in srgb, var(--sp-c, #38bdf8) 72%, transparent);
	}
	.tank-slot:disabled {
		opacity: 0.54;
		cursor: default;
	}
	.tank-art {
		flex: none;
		width: 44px;
		height: 44px;
		border-radius: 11px;
		overflow: hidden;
		background: #071024;
		border: 1px solid color-mix(in srgb, var(--sp-c, #38bdf8) 45%, rgba(148, 163, 184, 0.2));
	}
	.tank-art.is-locked {
		border-color: rgba(148, 163, 184, 0.16);
		background: radial-gradient(circle at 50% 50%, rgba(30, 41, 59, 0.55), rgba(7, 16, 36, 0.92));
	}
	.tank-art.is-locked :global(img) {
		filter: brightness(0) invert(0.45);
		opacity: 0.52;
	}
	.tank-info {
		min-width: 0;
		display: grid;
		gap: 2px;
	}
	.tank-info strong {
		font-size: 12.5px;
		font-weight: 640;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.tank-info small {
		font-size: 11px;
		color: #94a3b8;
		font-variant-numeric: tabular-nums;
	}
</style>
