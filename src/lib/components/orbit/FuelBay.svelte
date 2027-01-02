<script lang="ts">
	// The quota panel as a fuel bay: a tank for every window of every official account, what is left
	// standing in it, and under way to it the supply ship that comes when the window resets.
	import { onMount } from 'svelte';
	import type { RunnerQuota } from '$lib/apis/hermes';
	import {
		computeWindowMetrics,
		formatQuotaShortTime,
		formatResetCountdown,
		getQuotaMeta,
		getVisibleQuotaWindows,
		type QuotaWindow
	} from '$lib/utils/runner-quotas';
	import { artUrl } from './art';
	import { fuelLine, fuelOf } from './fuel';
	import { launch } from './launch';
	import { crew } from './orbit';
	import { pilotOf } from './pilots';

	/** in the order they are shown */
	export let quotas: RunnerQuota[];
	/** already rendered inside 星港调度塔: omit the port-jump shortcut */
	export let inPort = false;

	const colors = ['#ffa24d', '#a992ff', '#4fd3f5'];
	let now = Date.now();
	onMount(() => {
		const clock = setInterval(() => (now = Date.now()), 30_000);
		return () => clearInterval(clock);
	});

	$: tanks = fuelOf(quotas, now);
	$: fullest = tanks.length > 1 ? tanks.reduce((best, one) => (one.left > best.left ? one : best)) : null;
	$: even = tanks.every((one) => one.left === fullest?.left);

	/** how much of the way the supply ship has come, 0–1; null when the window's length is unknown */
	function sailed(window: QuotaWindow, at: number): number | null {
		const hours = /five_hour/.test(window.key) ? 5 : /seven_day|weekly/.test(window.key) ? 168 : 0;
		const left = window.resets_at ? Date.parse(window.resets_at) - at : NaN;
		return hours && Number.isFinite(left) ? Math.min(1, Math.max(0, 1 - left / (hours * 3_600_000))) : null;
	}
</script>

<div class="bay">
	{#if fullest || !inPort}
		<p class="best" data-halo-fuel-best>
			{#if fullest}
				<img src={artUrl('icon-battery')} alt="" />
				<span>{even ? '三位的油一样多' : `现在油最多的是 ${crew[fullest.who].name}，还剩 ${fullest.left}%`}</span>
			{/if}
			{#if !inPort}
				<button type="button" class="to-crew" data-halo-fuel-open-crew on:click={() => void launch('crew')}>进调度塔 ›</button>
			{/if}
		</p>
	{/if}
	{#each quotas as quota, i (`${getQuotaMeta(quota).runner}-${i}`)}
		{@const meta = getQuotaMeta(quota)}
		{@const who = pilotOf(meta.runner)}
		{@const windows = quota.available ? getVisibleQuotaWindows(quota) : []}
		{@const tank = fuelOf([quota], now)[0]}
		<section class="dock" style:--c={colors[who] ?? '#9db4d8'} data-halo-official-quota-card={meta.runner}>
			<header>
				{#if who >= 0}<span class="bust"><img src={artUrl(`pilot-${who}`)} alt="" /></span>{/if}
				<div class="who">
					<h3>
						{meta.title}
						{#if quota.plan}<em>{quota.plan}</em>{/if}
						{#if quota.banked_resets && quota.banked_resets > 0}
							<em data-halo-quota-banked-resets>备用重置 {quota.banked_resets} 次</em>
						{/if}
					</h3>
					{#if tank}<p class="line">{fuelLine(tank.who, tank.level)}</p>{/if}
					<small class="from"><span>{meta.subtitle}</span><span>查询于 {formatQuotaShortTime(quota.checked_at, { withSeconds: true })}</span></small>
				</div>
			</header>
			{#if windows.length}
				<div class="tanks">
					{#each windows as window, w (`${window.key}-${w}`)}
						{@const metrics = computeWindowMetrics(window.utilization)}
						{@const way = sailed(window, now)}
						{@const countdown = formatResetCountdown(window.resets_at, new Date(now))}
						<div
							class="tank is-{metrics.level}"
							role={metrics.level === 'low' || metrics.level === 'empty' ? 'alert' : undefined}
							data-halo-quota-window={window.key}
						>
							<span class="glass" aria-hidden="true"><i style:height={`${metrics.remainingPct}%`}></i></span>
							<div class="read">
								<span class="label">{window.label}</span>
								<b>剩余 {metrics.remainingPct}%</b>
								<small>
									已用 {metrics.usedPct}%{#if metrics.level === 'empty'}<em>已用完</em>{:else if metrics.level === 'low'}<em>额度紧张</em>{/if}
								</small>
							</div>
							<div class="ship">
								{#if way !== null}
									<span class="route" aria-hidden="true">
										<span class="rail" style:transform={`translateX(${Math.round(way * 100)}%)`}><img src={artUrl('cargo-freighter')} alt="" /></span>
									</span>
								{/if}
								<span>
									{#if window.resets_at}补给船 {formatQuotaShortTime(window.resets_at, { now: new Date(now) })} 到{#if countdown}<small>（{countdown}）</small>{/if}
									{:else}补给船几点到还不知道{/if}
								</span>
							</div>
						</div>
					{/each}
				</div>
			{:else}
				<p class="none">{quota.notice || '暂时无法获取该账号的实时额度'}</p>
			{/if}
		</section>
	{/each}
</div>

<style>
	.bay {
		display: grid;
		gap: 10px;
	}
	.best {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		margin: 0;
		font-size: 13px;
		font-weight: 600;
	}
	.to-crew {
		margin-left: auto;
		min-height: 30px;
		padding: 0 10px;
		border: 1.5px solid currentColor;
		border-radius: 999px;
		background: transparent;
		color: inherit;
		font-size: 12px;
		font-weight: 700;
		cursor: pointer;
	}
	.best img {
		width: 24px;
		height: 24px;
		object-fit: contain;
	}
	.dock {
		padding: 0 12px 12px;
		overflow: hidden;
		border-radius: 16px;
		background:
			radial-gradient(1.2px 1.2px at 62% 9%, #fff, transparent 60%),
			radial-gradient(1px 1px at 78% 17%, #ffe9a8, transparent 60%),
			radial-gradient(1.3px 1.3px at 91% 8%, #cfe7ff, transparent 60%),
			radial-gradient(1px 1px at 46% 20%, #fff, transparent 60%),
			linear-gradient(150deg, #1a1140 0%, #33236d 55%, #1b3f6b 100%);
		color: #f4ecff;
	}
	header {
		display: flex;
		align-items: flex-end;
		gap: 10px;
	}
	.bust {
		position: relative;
		flex: none;
		align-self: flex-end;
		width: 74px;
		height: 82px;
		overflow: hidden;
	}
	.bust img {
		position: absolute;
		top: 6px;
		left: 50%;
		width: 92px;
		max-width: none;
		transform: translateX(-50%);
	}
	.who {
		flex: 1;
		min-width: 0;
		padding: 12px 0 8px;
	}
	h3 {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 6px;
		margin: 0;
		font-size: 14px;
		font-weight: 700;
		line-height: 1.3;
	}
	em {
		padding: 1px 7px;
		border-radius: 99px;
		background: rgba(255, 255, 255, 0.14);
		font-size: 10.5px;
		font-style: normal;
		font-weight: 600;
		line-height: 1.5;
	}
	.line {
		margin: 2px 0 1px;
		font-size: 12.5px;
		line-height: 1.45;
	}
	small {
		color: #c5b9e6;
		font-size: 11px;
		font-variant-numeric: tabular-nums;
	}
	.from {
		display: flex;
		flex-wrap: wrap;
		gap: 0 8px;
	}
	.tanks {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(118px, 1fr));
		gap: 8px;
	}
	.tank {
		display: grid;
		grid-template-columns: 34px 1fr;
		align-items: center;
		gap: 8px 9px;
		padding: 9px;
		border-radius: 13px;
		background: rgba(10, 5, 34, 0.42);
	}
	.tank.is-caution {
		--c: #ffd24a;
	}
	.tank.is-low,
	.tank.is-empty {
		--c: #ff6b6b;
		box-shadow: inset 0 0 0 1px rgba(255, 107, 107, 0.6);
	}
	.glass {
		position: relative;
		height: 66px;
		overflow: hidden;
		border: 2px solid rgba(244, 236, 255, 0.72);
		border-radius: 9px 9px 12px 12px;
		background: rgba(255, 255, 255, 0.07);
	}
	.glass i {
		position: absolute;
		inset: auto 0 0;
		background: linear-gradient(180deg, color-mix(in srgb, var(--c) 70%, #fff) 0 3px, var(--c) 3px);
		transition: height 0.5s ease-out;
	}
	/* the shine of the glass, and the marks at a quarter, a half and three quarters */
	.glass::after {
		position: absolute;
		inset: 0;
		background:
			linear-gradient(90deg, transparent 16%, rgba(255, 255, 255, 0.34) 16% 27%, transparent 27%),
			repeating-linear-gradient(0deg, transparent 0 calc(25% - 1px), rgba(255, 255, 255, 0.5) calc(25% - 1px) 25%) right / 8px 100% no-repeat;
		content: '';
	}
	.read {
		display: grid;
		min-width: 0;
		gap: 1px;
	}
	.label {
		font-size: 12px;
		font-weight: 600;
		line-height: 1.35;
	}
	.read b {
		color: color-mix(in srgb, var(--c) 62%, #fff);
		font-size: 14.5px;
		font-variant-numeric: tabular-nums;
		line-height: 1.3;
		white-space: nowrap;
	}
	.read em {
		margin-left: 5px;
		background: #ff6b6b;
		color: #2a0a14;
	}
	.ship {
		grid-column: 1 / -1;
		min-width: 0;
		font-size: 11.5px;
		font-variant-numeric: tabular-nums;
		line-height: 1.45;
	}
	.route {
		position: relative;
		display: block;
		height: 22px;
		margin-bottom: 2px;
	}
	.route::before {
		position: absolute;
		top: 12px;
		right: 0;
		left: 0;
		border-top: 2px dotted rgba(244, 236, 255, 0.34);
		content: '';
	}
	/* as wide as the way the ship has: moving the rail by a share of itself moves the ship by it */
	.rail {
		position: absolute;
		inset: 0 30px 0 0;
	}
	.rail img {
		width: 30px;
		height: 22px;
		object-fit: contain;
	}
	.none {
		margin: 0;
		padding: 10px 12px;
		border-radius: 12px;
		background: rgba(10, 5, 34, 0.42);
		font-size: 12px;
		line-height: 1.5;
	}
	@media (prefers-reduced-motion: reduce) {
		.glass i {
			transition: none;
		}
	}
</style>
