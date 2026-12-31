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
	<svg viewBox="0 0 520 198" role="img" aria-label="星海钓场">
		<defs>
			<linearGradient id="fsSky" x1="0" y1="0" x2="0" y2="1">
				<stop offset="0" stop-color="#070d1d" />
				<stop offset="1" stop-color="#152b4f" />
			</linearGradient>
			<linearGradient id="fsSea" x1="0" y1="0" x2="0" y2="1">
				<stop offset="0" stop-color="#134e6f" />
				<stop offset="0.45" stop-color="#0c2d4d" />
				<stop offset="1" stop-color="#061428" />
			</linearGradient>
			<radialGradient id="fsMoon">
				<stop offset="0" stop-color="#bae6fd" stop-opacity=".38" />
				<stop offset="1" stop-color="#bae6fd" stop-opacity="0" />
			</radialGradient>
			<radialGradient id="fsGlow">
				<stop offset="0" stop-color="#fde047" stop-opacity=".75" />
				<stop offset="1" stop-color="#fde047" stop-opacity="0" />
			</radialGradient>
		</defs>

		<!-- Sky + moon -->
		<rect width="520" height="72" fill="url(#fsSky)" />
		{#each Array.from(Array(30).keys()) as i}
			<circle
				cx={(i * 107 + 19) % 512}
				cy={(i * i * 13 + 7) % 62}
				r={i % 5 === 0 ? 1.25 : 0.65}
				fill="#e0f2fe"
				opacity={i % 3 === 0 ? 0.8 : 0.35}
			/>
		{/each}
		<circle cx="92" cy="36" r="34" fill="url(#fsMoon)" />
		<circle cx="92" cy="36" r="11" fill="#e0f2fe" opacity=".92" />

		<!-- Water body -->
		<path d="M0 72 Q130 66 260 72 T520 70 V198 H0 Z" fill="url(#fsSea)" />
		<path d="M0 72 Q130 66 260 72 T520 70" fill="none" stroke="#67e8f9" stroke-width="1.4" opacity=".45" />
		<path d="M44 96h64M188 112h82M354 98h56M116 148h90M310 164h72" stroke="#bae6fd" stroke-width="1" stroke-linecap="round" opacity=".15" />

		<!-- Star rod + line -->
		<path d="M520 120 Q442 64 360 32" fill="none" stroke="#94a3b8" stroke-width="3" stroke-linecap="round" />
		<path d="M520 120 Q442 64 360 32" fill="none" stroke="#38bdf8" stroke-width="1.1" opacity=".6" />
		<path
			d={phase === 'idle' ? 'M360 32 Q315 58 264 72' : 'M360 32 Q305 56 260 76'}
			fill="none"
			stroke="#cbd5e1"
			stroke-width="1"
			stroke-dasharray={phase === 'idle' ? '3 3' : 'none'}
			opacity=".65"
		/>

		<!-- Bobber + ripples -->
		<g transform={phase === 'bite' ? 'translate(260 80)' : phase === 'nibble' ? 'translate(260 76)' : 'translate(260 72)'}>
			{#if phase === 'bite'}
				<circle r="28" fill="url(#fsGlow)" />
				<ellipse cy="4" rx="28" ry="6.5" fill="none" stroke="#fde047" stroke-width="1.8" opacity=".9" />
				<ellipse cy="4" rx="42" ry="9.5" fill="none" stroke="#67e8f9" stroke-width="1.2" opacity=".55" />
			{:else if phase === 'nibble'}
				<ellipse cy="4" rx="20" ry="4.8" fill="none" stroke="#67e8f9" stroke-width="1.4" opacity=".75" />
			{:else}
				<ellipse cy="4" rx="14" ry="3.2" fill="none" stroke="#bae6fd" stroke-width="1" opacity=".35" />
			{/if}
			<circle r="6.2" fill={phase === 'bite' ? '#fde047' : '#f43f5e'} stroke="#fff" stroke-width="1.4" />
			<circle cx="-1.8" cy="-1.8" r="1.8" fill="#fff" opacity=".75" />
		</g>
	</svg>

	<!-- Discovered fish gently arranged in the underwater layer -->
	<div class="fish-swim" aria-hidden="true">
		{#each unlockedList.slice(0, 8) as sp, i}
			<span
				class="fish-swimmer"
				style:left={`${7 + ((i * 23 + (i % 2) * 9) % 78)}%`}
				style:top={`${46 + ((i * 19) % 40)}%`}
			>
				<OrbitArt kind="fish" id={sp.id} />
			</span>
		{/each}
	</div>

	<div class="fish-hud-top">
		<span class="orbit-pill">
			<strong>{rod.name}</strong>
			<em>Lv.{rod.tier}</em>
		</span>
		{#if streak >= 2}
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
	<div class="catch-card" style:--sp-c={lastCatch.sp.color}>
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
	<div class="catch-card is-compact" style:--sp-c={inspected.color}>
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
		overflow: hidden;
		border: 1px solid rgba(148, 163, 184, 0.18);
		border-radius: 18px;
		background: #071226;
		transition: border-color 0.2s ease, box-shadow 0.2s ease;
	}
	.fish-stage.is-nibble {
		border-color: rgba(103, 232, 249, 0.45);
	}
	.fish-stage.is-bite {
		border-color: rgba(253, 224, 71, 0.85);
		box-shadow: 0 0 0 1px rgba(253, 224, 71, 0.28), inset 0 0 42px rgba(253, 224, 71, 0.16);
	}
	.fish-stage svg {
		display: block;
		width: 100%;
		height: auto;
	}
	.fish-swim {
		position: absolute;
		inset: 0;
		pointer-events: none;
	}
	.fish-swimmer {
		position: absolute;
		width: 34px;
		height: 34px;
		opacity: 0.78;
		filter: drop-shadow(0 4px 8px rgba(3, 10, 26, 0.55));
	}
	.fish-hud-top {
		position: absolute;
		top: 10px;
		left: 10px;
		right: 10px;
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
		height: 5px;
		background: rgba(15, 23, 42, 0.65);
	}
	.bite-fill {
		height: 100%;
		background: linear-gradient(90deg, #38bdf8, #fde047);
		transition: width 45ms linear;
	}
	.fish-controls {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 12px;
		margin: 12px 0;
	}
	.fish-status {
		min-width: 0;
		flex: 1 1 200px;
		display: grid;
		gap: 2px;
	}
	.fish-status strong {
		font-size: 14px;
		color: #f8fafc;
	}
	.orbit-btn-primary {
		min-width: 112px;
		min-height: 44px;
		padding: 0 20px;
		border: 1px solid rgba(56, 189, 248, 0.45);
		border-radius: 14px;
		background: linear-gradient(135deg, #0284c7, #2563eb);
		color: #fff;
		font-weight: 650;
		font-size: 14px;
		cursor: pointer;
		transition: transform 0.12s ease, box-shadow 0.15s ease, opacity 0.15s ease;
	}
	.orbit-btn-primary.is-bite {
		border-color: #fef08a;
		background: linear-gradient(135deg, #f59e0b, #eab308);
		color: #0f172a;
		box-shadow: 0 0 22px rgba(250, 204, 21, 0.45);
	}
	.orbit-btn-primary:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.catch-card {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 13px 14px;
		margin: 10px 0 14px;
		border: 1px solid color-mix(in srgb, var(--sp-c, #38bdf8) 42%, rgba(148, 163, 184, 0.2));
		border-radius: 16px;
		background: linear-gradient(
			135deg,
			color-mix(in srgb, var(--sp-c, #38bdf8) 12%, rgba(15, 23, 42, 0.85)),
			rgba(15, 23, 42, 0.72)
		);
	}
	.catch-icon {
		flex: none;
		width: 54px;
		height: 54px;
		padding: 4px;
		border-radius: 14px;
		background: rgba(15, 23, 42, 0.65);
		border: 1px solid rgba(148, 163, 184, 0.16);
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
		color: #cbd5e1;
	}
	.catch-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.catch-head strong {
		font-size: 15px;
		color: #f8fafc;
	}
	.rarity-tag {
		padding: 1px 7px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 600;
		background: rgba(148, 163, 184, 0.16);
		color: #cbd5e1;
	}
	.rarity-tag.is-rare {
		background: rgba(56, 189, 248, 0.18);
		color: #7dd3fc;
	}
	.rarity-tag.is-epic {
		background: rgba(129, 140, 248, 0.22);
		color: #c7d2fe;
	}
	.rarity-tag.is-curio {
		background: rgba(52, 211, 153, 0.18);
		color: #6ee7b7;
	}
	.rarity-tag.is-legendary {
		background: rgba(251, 146, 60, 0.24);
		color: #fed7aa;
	}
	.rarity-tag.is-perfect {
		background: rgba(250, 204, 21, 0.22);
		color: #fef08a;
	}
	.rarity-tag.is-new {
		background: rgba(45, 212, 191, 0.22);
		color: #99f6e4;
	}
	.tank-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin: 14px 0 10px;
	}
	.tank-head h3 {
		margin: 0;
		font-size: 14.5px;
		font-weight: 650;
		color: #f1f5f9;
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
		display: flex;
		align-items: center;
		gap: 9px;
		min-width: 0;
		min-height: 54px;
		padding: 8px 10px;
		border: 1px solid rgba(148, 163, 184, 0.14);
		border-radius: 13px;
		background: rgba(30, 41, 59, 0.45);
		color: #e2e8f0;
		text-align: left;
		cursor: pointer;
		transition: border-color 0.15s ease, background-color 0.15s ease;
	}
	.tank-slot:not(:disabled):hover {
		border-color: color-mix(in srgb, var(--sp-c, #38bdf8) 55%, rgba(148, 163, 184, 0.3));
		background: rgba(30, 41, 59, 0.72);
	}
	.tank-slot.is-selected {
		border-color: var(--sp-c, #38bdf8);
		background: color-mix(in srgb, var(--sp-c, #38bdf8) 12%, rgba(30, 41, 59, 0.78));
	}
	.tank-slot:disabled {
		opacity: 0.56;
		cursor: default;
	}
	.tank-art {
		flex: none;
		width: 34px;
		height: 34px;
	}
	.tank-art.is-locked {
		filter: brightness(0) invert(0.32);
		opacity: 0.5;
	}
	.tank-info {
		min-width: 0;
		display: grid;
		gap: 1px;
	}
	.tank-info strong {
		font-size: 12.5px;
		font-weight: 600;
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
