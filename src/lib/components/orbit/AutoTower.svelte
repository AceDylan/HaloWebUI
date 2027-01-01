<script lang="ts">
	// 自动分流 · 塔台预判与分流准度卡: shown on AutoDispatchCard / AutoHome when 游戏点缀 is on.
	// Lets the user guess which workbench /auto will pick while routing, reveals accuracy on dispatch,
	// and collects 1-tap fit/miss feedback into orbit_state for 我的眼光 (Taste.svelte).
	import { onMount } from 'svelte';
	import { artUrl } from './art';
	import {
		evaluateTowerGuess,
		isTowerMode,
		loadTowerEntry,
		markTowerSettled,
		saveTowerGuess,
		saveTowerVerdict,
		settleTowerGuess,
		submitTowerFeedback,
		TOWER_MODES,
		towerModeLabel,
		towerProfileOf,
		type AutoTowerMode,
		type AutoTowerVerdict
	} from './auto-tower';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let routeId: string;
	export let status: string;
	export let mode: string | null | undefined = null;
	export let owner = '';
	export let compact = false;

	let ready = false;
	let guess: AutoTowerMode | null = null;
	let verdict: AutoTowerVerdict | null = null;
	let paid = 0;
	let settledHere = false;
	let loadedId = '';

	function hydrate(id: string) {
		if (!id || id === loadedId) return;
		loadedId = id;
		const entry = loadTowerEntry(id);
		guess = entry?.guess ?? null;
		verdict = entry?.verdict ?? null;
		settledHere = !!entry?.settled;
		paid = 0;
	}

	onMount(() => {
		hydrate(routeId);
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: hydrate(routeId);
	$: pending = status === 'queued' || status === 'routing';
	$: dispatched = status === 'dispatched' && isTowerMode(mode);
	$: actualMode = isTowerMode(mode) ? mode : null;
	$: result = dispatched && guess && actualMode ? evaluateTowerGuess(guess, actualMode) : null;
	$: profile = towerProfileOf($save);

	// Auto-settle a pre-dispatch guess as soon as dispatch arrives and save is ready
	$: if (ready && owner && dispatched && guess && actualMode && !settledHere) {
		settledHere = true;
		markTowerSettled(routeId);
		let earned = 0;
		change((s) => {
			earned = settleTowerGuess(s, routeId, guess!, actualMode);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(guess === actualMode ? 'coin' : 'snap');
	}

	function pickGuess(m: AutoTowerMode) {
		if (!pending || !routeId) return;
		guess = m;
		saveTowerGuess(routeId, m);
		setMuted($save.pref.mute === true);
		play('tap');
		buzz(14);
	}

	function rate(v: AutoTowerVerdict) {
		if (!dispatched || !actualMode || verdict || !routeId) return;
		verdict = v;
		saveTowerVerdict(routeId, v);
		if (owner && ready) {
			let earned = 0;
			change((s) => {
				earned = submitTowerFeedback(s, routeId, v, actualMode);
			});
			if (earned) paid = earned;
		}
		setMuted($save.pref.mute === true);
		play(paid ? 'coin' : 'snap');
		buzz(16);
	}
</script>

{#if ready && routeId && (pending || dispatched)}
	<div class="tw-bar not-prose halo-own-size {compact ? 'is-compact' : ''}" data-halo-auto-tower={routeId}>
		<img class="tw-icon" src={artUrl('icon-map')} alt="" />

		{#if pending}
			<div class="tw-body">
				<span class="tw-title">
					{#if guess}
						已押 <b>{towerModeLabel(guess)}</b>，等塔台亮牌…
					{:else}
						<b>塔台预判</b> · 猜这单会派给谁？
					{/if}
				</span>
				<div class="tw-pills" role="group" aria-label="预测自动分流目标">
					{#each TOWER_MODES as item (item.key)}
						<button
							type="button"
							class="tw-pill {guess === item.key ? 'is-picked' : ''}"
							aria-pressed={guess === item.key}
							title={item.hint}
							data-halo-tower-guess={item.key}
							on:click={() => pickGuess(item.key)}
						>
							<img src={artUrl(item.icon)} alt="" />
							<span>{item.short}</span>
						</button>
					{/each}
				</div>
			</div>
		{:else if dispatched && actualMode}
			<div class="tw-body">
				{#if result}
					<div class="tw-reveal {result.matched ? 'is-hit' : ''}" role="status" data-halo-tower-reveal={result.matched ? 'hit' : 'miss'}>
						<b>{result.matched ? '🎯 ' : '🛸 '}{result.headline}</b>
						{#if paid}<em class="tw-coin">+{paid} 星币</em>{/if}
					</div>
				{/if}

				<div class="tw-rate-row">
					{#if verdict}
						<span class="tw-done" role="status" data-halo-tower-rated={verdict}>
							{verdict === 'fit' ? '👍 已记：这次派得准' : '🔄 已记：下次可换方式'}
							{#if !result && paid}<em class="tw-coin">+{paid} 星币</em>{/if}
							{#if profile.guesses > 0}
								<small> · 塔台默契 {profile.hitRate}%</small>
							{/if}
						</span>
					{:else}
						<span class="tw-ask">这次分给 <b>{towerModeLabel(actualMode)}</b> 合拍吗？</span>
						<div class="tw-rate-btns" role="group" aria-label="评价本次自动分流">
							<button type="button" class="tw-btn" data-halo-tower-rate="fit" on:click={() => rate('fit')}>
								👍 派得准
							</button>
							<button type="button" class="tw-btn" data-halo-tower-rate="miss" on:click={() => rate('miss')}>
								🔄 该换方式
							</button>
						</div>
					{/if}
				</div>
			</div>
		{/if}
	</div>
{/if}

<style>
	.tw-bar {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		margin: 6px 0 2px;
		padding: 7px 10px;
		border-radius: 13px;
		background: linear-gradient(135deg, rgba(14, 165, 233, 0.08), rgba(255, 200, 61, 0.09));
		box-shadow: inset 0 0 0 1px var(--surface-border-strong, rgba(120, 130, 160, 0.24));
		font-size: 12px;
	}
	:global(.dark) .tw-bar {
		background: linear-gradient(135deg, rgba(56, 189, 248, 0.12), rgba(250, 204, 21, 0.1));
	}
	.tw-bar.is-compact {
		margin-top: 4px;
		padding: 5px 9px;
	}
	.tw-icon {
		width: 24px;
		height: 24px;
		flex: none;
		margin-top: 1px;
		object-fit: contain;
	}
	.tw-body {
		display: flex;
		flex-direction: column;
		gap: 5px;
		min-width: 0;
		flex: 1;
	}
	.tw-title {
		color: inherit;
		line-height: 1.4;
	}
	.tw-pills,
	.tw-rate-row,
	.tw-rate-btns {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.tw-pill {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-height: 30px;
		padding: 2px 9px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.12);
		font-size: 11.5px;
		font-weight: 650;
		transition: background 0.14s ease, transform 0.12s ease;
	}
	.tw-pill img {
		width: 15px;
		height: 15px;
		object-fit: contain;
	}
	.tw-pill:hover {
		background: rgba(255, 200, 61, 0.28);
	}
	.tw-pill.is-picked {
		background: #ffc83d;
		color: #2a1440;
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	.tw-reveal {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		line-height: 1.4;
	}
	.tw-reveal.is-hit b {
		color: #0f766e;
	}
	:global(.dark) .tw-reveal.is-hit b {
		color: #5eead4;
	}
	.tw-ask {
		color: var(--color-gray-600, #4b5563);
		font-size: 11.5px;
	}
	:global(.dark) .tw-ask {
		color: var(--color-gray-300, #d1d5db);
	}
	.tw-done {
		font-size: 11.5px;
		font-weight: 600;
	}
	.tw-done small {
		color: var(--color-gray-500, #6b7280);
		font-weight: 500;
	}
	.tw-btn {
		min-height: 28px;
		padding: 2px 9px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.12);
		font-size: 11.5px;
		font-weight: 650;
		transition: background 0.14s ease;
	}
	.tw-btn:hover {
		background: rgba(255, 200, 61, 0.28);
	}
	.tw-coin {
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 11px;
		font-style: normal;
		font-weight: 800;
	}
</style>
