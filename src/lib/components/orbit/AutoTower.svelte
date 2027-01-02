<script lang="ts">
	// 自动分流 · 塔台预判与分流准度卡: shown on AutoDispatchCard / AutoHome when 游戏点缀 is on.
	// Lets the user guess which workbench /auto will pick while routing, reveals accuracy on dispatch,
	// collects 1-tap fit/miss feedback into orbit_state for 我的眼光 (Taste.svelte), and offers 1-tap
	// non-auto-sending handoff to another workbench when the user marks 该换方式.
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import './play-bar.css';
	import { toast } from 'svelte-sonner';
	import { correctAutoRoute, type AutoRoute } from '$lib/apis/auto';
	import { handOff, HANDOFF_PATH, type HandoffTarget } from '$lib/utils/handoff';
	import { formatError } from '$lib/utils/format-error';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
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
		TOWER_STREAK_TARGET,
		towerModeLabel,
		towerProfileOf,
		towerStreakOf,
		type AutoTowerMode,
		type AutoTowerVerdict
	} from './auto-tower';
	import { add, change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let routeId: string;
	export let status: string;
	export let mode: string | null | undefined = null;
	export let owner = '';
	export let compact = false;
	/** moved already, here or on another device */
	export let corrected: AutoRoute['corrected'] = null;
	/** What was asked: 该换方式 can also take it to another workbench, filled in and not sent. */
	export let question = '';

	const HANDOFF_FOR_MODE: Record<AutoTowerMode, HandoffTarget> = {
		hermes: 'chat',
		answer: 'answer',
		discuss: 'discuss',
		team: 'teams'
	};

	let ready = false;
	let guess: AutoTowerMode | null = null;
	let verdict: AutoTowerVerdict | null = null;
	let paid = 0;
	let settledHere = false;
	let loadedId = '';

	// once more when the save is there: what was guessed on another device comes with it
	function hydrate(id: string, all = ready) {
		if (!id || `${id}|${all}` === loadedId) return;
		loadedId = `${id}|${all}`;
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

	$: hydrate(routeId, ready);
	$: pending = status === 'queued' || status === 'routing';
	$: dispatched = status === 'dispatched' && isTowerMode(mode);
	$: actualMode = isTowerMode(mode) ? mode : null;
	$: result = dispatched && guess && actualMode ? evaluateTowerGuess(guess, actualMode) : null;
	$: profile = towerProfileOf($save);
	$: streak = towerStreakOf($save);
	$: altModes = actualMode ? TOWER_MODES.filter((m) => m.key !== actualMode) : [];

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

	/** 该换方式: which one it should have been */
	let choosing = false;
	let moving = '';
	let moved: AutoRoute['corrected'] = null;
	$: to = moved ?? corrected;
	async function move(m: AutoTowerMode) {
		if (moving || !actualMode) return;
		moving = m;
		try {
			const made = await correctAutoRoute(localStorage.token, routeId, m);
			moved = { mode: m, at: Date.now() / 1000, as: made.id };
			// rated first: what was judged before the first lesson counts as before it
			rate('miss');
			if (owner && ready) change((s) => add(s, 'tower.taught'));
			choosing = false;
		} catch (error) {
			toast.error(formatError(error, '没换成，请再试一次'));
		} finally {
			moving = '';
		}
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

	function switchMode(targetMode: AutoTowerMode) {
		const text = question.trim();
		if (!text || moving) return;
		if (choosing) {
			choosing = false;
			rate('miss');
		}
		const to = HANDOFF_FOR_MODE[targetMode];
		let ok = false;
		try {
			ok = handOff(sessionStorage, { to, text, ownerId: owner || undefined });
		} catch {
			ok = false;
		}
		if (ok) {
			setMuted($save.pref.mute === true);
			play('tap');
			void goto(HANDOFF_PATH[to]);
		}
	}
</script>

{#if ready && routeId && (pending || dispatched) && !$offPlays.has('auto-tower')}
	<div class="plb is-row not-prose halo-own-size {compact ? 'is-compact' : ''}" data-halo-auto-tower={routeId}>
		<img class="plb-icon" src={artUrl('icon-map')} alt="" />

		{#if pending}
			<div class="plb-grow">
				<span class="tw-title">
					{#if guess}
						已押 <b>{towerModeLabel(guess)}</b>，等塔台亮牌…
					{:else}
						<b>塔台预判</b> · 猜这单会派给谁？
					{/if}
					{#if profile.guesses > 0}
						<span class="plb-tag" data-halo-tower-profile>默契 {profile.hitRate}%（{profile.hits}/{profile.guesses}）</span>
					{/if}
					{#if streak.current > 0}
						<span class="plb-tag is-good" data-halo-tower-streak={streak.current}>
							连中 ×{streak.current}{#if !streak.bonusDone && streak.current < TOWER_STREAK_TARGET}（冲 {TOWER_STREAK_TARGET} 连）{/if}
						</span>
					{/if}
				</span>
				<div class="plb-row" role="group" aria-label="预测自动分流目标">
					{#each TOWER_MODES as item (item.key)}
						<button
							type="button"
							class="plb-pick {guess === item.key ? 'is-on' : ''}"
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
			<div class="plb-grow">
				{#if result}
					<div class="tw-reveal {result.matched ? 'is-good' : ''}" role="status" data-halo-tower-reveal={result.matched ? 'hit' : 'miss'}>
						<b>{result.headline}</b>
						{#if result.matched && streak.current >= 2}
							<span class="plb-tag is-good" data-halo-tower-streak={streak.current}>连中 ×{streak.current}</span>
						{/if}
						{#if paid}<em class="plb-coin">+{paid} 星币</em>{/if}
					</div>
				{/if}

				<div class="plb-row">
					{#if to}
						<span class="plb-done" role="status" data-halo-tower-moved={to.mode}>记住了，这题该交给{towerModeLabel(to.mode)}{#if paid}<em class="plb-coin">+{paid} 星币</em>{/if}</span>
						{#if to.as}<a class="plb-btn" href={`/auto?request=${encodeURIComponent(to.as)}`}>看它做的 →</a>{/if}
					{:else if choosing}
						<span class="plb-note">该交给谁？它会马上再做一遍，原来那份不动。</span>
						<div class="plb-row" role="group" aria-label="该交给谁">
							{#each TOWER_MODES.filter((item) => item.key !== actualMode) as item (item.key)}
								<button type="button" class="plb-pick" title={item.hint} disabled={!!moving} data-halo-tower-move={item.key} on:click={() => move(item.key)}><img src={artUrl(item.icon)} alt="" /><span>{moving === item.key ? '正在交给它…' : item.short}</span></button>
							{/each}
							<button type="button" class="plb-btn is-link" disabled={!!moving} on:click={() => { choosing = false; rate('miss'); }}>只记一笔</button>
						</div>
					{:else if verdict}
						<span class="plb-done" role="status" data-halo-tower-rated={verdict}>
							{verdict === 'fit' ? '已记：这次派得准' : '已记：这次派得不准'}
							{#if !result && paid}<em class="plb-coin">+{paid} 星币</em>{/if}
							{#if profile.guesses > 0}
								<small> · 塔台默契 {profile.hitRate}%</small>
							{/if}
						</span>
					{:else}
						<span class="plb-note">这次分给 <b>{towerModeLabel(actualMode)}</b> 合拍吗？</span>
						<div class="plb-row" role="group" aria-label="评价本次自动分流">
							<button type="button" class="plb-pick" data-halo-tower-rate="fit" on:click={() => rate('fit')}>
								派得准
							</button>
							<button type="button" class="plb-pick" data-halo-tower-rate="miss" on:click={() => (choosing = true)}>
								该换方式
							</button>
						</div>
					{/if}
				</div>

				{#if (choosing || verdict === 'miss') && !to && question.trim() && altModes.length}
					<div class="plb-row tw-switch" role="group" aria-label="带原题改去其他工作台">
						<span class="plb-note">想先改几个字再发，带原题过去：</span>
						{#each altModes as item (item.key)}
							<button
								type="button"
								class="plb-btn"
								disabled={!!moving}
								data-halo-tower-switch={item.key}
								on:click={() => switchMode(item.key)}
							>
								{item.short} ›
							</button>
						{/each}
					</div>
				{/if}
			</div>
		{/if}
		<button
			type="button"
			class="plb-btn tw-port"
			data-halo-tower-open-crew
			title="进星港调度塔看各伙伴最近表现和分流战绩"
			on:click={() => void launch('crew')}
		>
			调度塔 ›
		</button>
		<PlayOff id="auto-tower" />
	</div>
{/if}

<style>
	.tw-title,
	.tw-reveal {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.plb-grow {
		gap: 6px;
	}
	.tw-switch .plb-btn,
	.tw-port {
		min-height: 30px;
		padding: 0 9px;
		font-size: 11.5px;
	}
</style>
