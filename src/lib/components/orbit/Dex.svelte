<script lang="ts">
	// 战斗图鉴: which world each part of HaloWebUI fights in, with a scene to try it by who really
	// works there; whom they have met. And what real work has brought, by part.
	import { onMount } from 'svelte';
	import { settings, user } from '$lib/stores';
	import { formatError } from '$lib/utils/format-error';
	import { saveUserSettingsPatch } from '$lib/utils/user-settings';
	import { artUrl } from './art';
	import Battle from './Battle.svelte';
	import { BLOWS, type BeatKind } from './battle';
	import { countVoyages, dexPage, SET_COINS, takeSet } from './dex';
	import { dailyDexQuiz, DEX_QUIZ_COINS, dexQuizDone, submitDexQuiz } from './dex-quiz';
	import { chatFolded, fightFolded } from './fight-fold';
	import { haulOf, haulWaiting, takeHauls } from './haul';
	import { crewOf, onDuty, roster, workersOf } from './crew-live';
	import { castArt, heroOf } from './heroes';
	import { playOn, rememberPlay } from './on';
	import { loadTotals, totals } from './records';
	import { colorOf, rallyBlows, rallyView } from './reply-fight';
	import { change, prefer, save } from './save';
	import { buzz, play } from './sfx';
	import { dexOf, modules, styleFor, styleKey, styles, type BattleStyle, type Module } from './styles';
	import { loadVoyages, voyages } from './voyages';
	import type { Place } from './ui';
	import { wornOf } from './wear';

	export let go: (place: Place) => void;

	const tabs = [
		{ id: 'field', name: '战场' },
		{ id: 'foes', name: '怪物' }
	] as const;
	let tab: (typeof tabs)[number]['id'] = 'field';
	let known = false;
	onMount(() => {
		const admin = $user?.role === 'admin';
		void Promise.all([loadTotals(30_000), admin ? loadVoyages(30_000) : null]).finally(() => {
			known = true;
			if (admin) countVoyages($voyages);
		});
	});

	// ---- 战场 ----
	let picked: Module = 'chat';
	let enablingPlay = false;
	let enableError = '';
	async function turnPlayOn() {
		if (enablingPlay) return;
		enablingPlay = true;
		enableError = '';
		const before = $settings;
		try {
			await saveUserSettingsPatch(localStorage.token, { playLayer: true });
			settings.set({ ...before, playLayer: true });
			rememberPlay(true);
			play('snap');
		} catch (error) {
			enableError = formatError(error, '没打开成功，请去设置里试');
			play('no');
		} finally {
			enablingPlay = false;
		}
	}
	$: part = modules.find((one) => one.id === picked) ?? modules[0];
	$: world = styleFor($save, picked);
	$: haul = haulOf(picked);
	$: waiting = known && haul ? haulWaiting($save, $totals, haul) : 0;
	$: owed = Object.fromEntries(modules.map((one) => [one.id, known && haulOf(one.id) ? haulWaiting($save, $totals, haulOf(one.id)!) : 0]));
	function wear(style: BattleStyle, everywhere = false) {
		change((s) => (everywhere ? modules.map((one) => one.id) : [picked]).forEach((id) => prefer(s, styleKey(id), style.id)));
		play('snap');
	}
	function fetch() {
		if (!haul) return;
		const only = [haul];
		change((s) => takeHauls(s, $totals, only));
		play('coin');
		buzz(30);
	}
	// who stands in the trial scene: whoever really works there, by the books of the last thirty days
	$: cast = workersOf(picked, $roster);
	let stage: Battle;
	// a round of it: never the blow that fells, so nothing here is counted as met
	const ROUND: BeatKind[] = ['scout', 'web', 'forge', 'test', 'ship', 'other'];
	let colors: string[] = [];
	$: view = rallyView(`trial:${picked}`, colors, '试打，不计数');
	function trial() {
		const kind = ROUND[colors.length % ROUND.length];
		const hit = { tag: BLOWS[kind].verb || '发布', kind };
		const from = colors.length >= ROUND.length ? [] : colors;
		colors = [...from, colorOf(hit)];
		void stage.strike(rallyBlows(`trial:${picked}`, from, [hit], '试打，不计数'));
		play('hit');
	}
	function pick(id: Module) {
		picked = id;
		colors = [];
		play('tap');
	}

	// ---- 怪物 ----
	const quiz = dailyDexQuiz();
	let quizWrong = '';
	let quizWonCoins = 0;
	$: quizDone = dexQuizDone($save);
	$: pages = styles.map((style) => dexPage($save, style));
	$: met = pages.reduce((n, page) => n + page.met, 0);
	$: all = pages.reduce((n, page) => n + page.foes.length, 0);
	function guessFoe(name: string) {
		if (quizDone) return;
		let res = { correct: false, coins: 0 };
		change((s) => {
			res = submitDexQuiz(s, quiz, name);
		});
		if (res.correct) {
			quizWrong = '';
			quizWonCoins = res.coins;
			play('win');
			buzz(30);
		} else {
			quizWrong = `不是「${name}」，再看看它是「${quiz.target.styleName}」里的${quiz.target.boss ? '首领' : '小怪'}喔`;
			play('no');
		}
	}
	function claim(style: BattleStyle) {
		change((s) => takeSet(s, style));
		play('win');
		buzz(40);
	}
	$: dots = { field: Object.values(owed).some((n) => n > 0), foes: pages.some((page) => page.due) || !quizDone };
</script>

<div class="g-tabs">
	{#each tabs as one (one.id)}
		<button type="button" aria-pressed={tab === one.id} data-halo-dex-tab={one.id} on:click={() => (tab = one.id)}>{one.name}{#if dots[one.id]}<i aria-label="有奖可领"></i>{/if}</button>
	{/each}
</div>
<div class="g-roll" data-halo-dex={tab}>
	<div class="wrap">
		{#if tab === 'field'}
			{#if !$playOn || $fightFolded || $chatFolded}
				<section class="g-card off">
					{#if !$playOn}
						<p>
							<span>「游戏点缀」关着，任务执行时不会出现战斗画面。</span>
							<button
								type="button"
								class="g-btn is-small is-gold"
								disabled={enablingPlay}
								data-halo-dex-enable-play
								on:click={() => void turnPlayOn()}
							>
								{enablingPlay ? '打开中…' : '立即打开游戏点缀'}
							</button>
						</p>
						{#if enableError}<small role="alert">{enableError}</small>{/if}
					{:else}
						{#if $fightFolded}<p><span>后台任务和各工作台的战斗画面收起来了</span><button type="button" class="g-btn is-small is-gold" data-halo-dex-unfold on:click={() => fightFolded.set(false)}>重新打开</button></p>{/if}
						{#if $chatFolded}<p><span>聊天回答下面的战斗画面收起来了</span><button type="button" class="g-btn is-small is-gold" data-halo-dex-unfold-chat on:click={() => chatFolded.set(false)}>重新打开</button></p>{/if}
					{/if}
				</section>
			{/if}
			<div class="parts" role="group" aria-label="选一个模块">
				{#each modules as one (one.id)}
					{@const own = styleFor($save, one.id)}
					<button type="button" aria-pressed={picked === one.id} data-halo-dex-module={one.id} on:click={() => pick(one.id)}>
						<img src={artUrl(own.id === 'space' ? 'space-2' : `bg-${own.id}`)} alt="" loading="lazy" />
						<b>{one.name}</b><small>{own.name}</small>
						{#if owed[one.id]}<em aria-label={`${owed[one.id]} 份补给待领`}>{owed[one.id]}</em>{/if}
					</button>
				{/each}
			</div>
			<section class="g-card trial" aria-label={`${part.name}的战场`}>
				<Battle
					bind:this={stage}
					mini
					module={picked}
					{view}
					hero={cast.length === 1 ? { pilot: castArt(cast[0]), craft: 'craft-0', pet: wornOf($save, 'pet')?.art } : null}
					party={cast.length > 1 ? cast.map((id, i) => ({ art: castArt(id), name: heroOf(id).name, state: i ? 'ok' : 'on' })) : []}
					say={world.about}
					label={`${part.name}的战场：${world.name}`}
				/>
				<div class="acts">
					<button type="button" class="g-btn is-gold" data-halo-dex-trial on:click={trial}>打一下试试</button>
					<button type="button" class="g-btn" on:click={() => wear(world, true)}>全部模块都用「{world.name}」</button>
				</div>
				<p class="hands">{part.name}最近主要是 {#each cast as id, i}{i ? '、' : ''}<b>{heroOf(id).name}</b>{/each} 在做{#if !cast.some((id) => onDuty(crewOf(id, $roster)))}（近七天没动静）{/if}。<button type="button" class="link" data-halo-dex-crew on:click={() => go('crew')}>去调度塔看谁在岗</button></p>
				<p class="brought">
					{#if haul}
						{#if known}{part.name}已经有 <b>{haul.done($totals)}</b> {haul.unit}，{/if}每{haul.unit.slice(0, 1)}带回 {haul.gives}。
						{#if waiting}<button type="button" class="g-btn is-small is-mint" data-halo-dex-haul={picked} on:click={fetch}><img src={artUrl(haul.icon)} alt="" />收 {waiting} 份</button>{/if}
					{:else if picked === 'task'}
						后台任务每做完一件，会送一个补给箱到码头，再给 3 块合金。
					{:else}
						{part.name}只记打倒的怪，不送补给。
					{/if}
				</p>
			</section>
			<div class="worlds" role="group" aria-label={`给${part.name}挑战场`}>
				{#each styles as one (one.id)}
					<button type="button" aria-pressed={world.id === one.id} data-halo-dex-style={one.id} on:click={() => wear(one)}>
						<span class="pic"><img class="bg" src={artUrl(one.id === 'space' ? 'space-2' : `bg-${one.id}`)} alt="" loading="lazy" /><img class="foe" src={artUrl(dexOf(one).find((foe) => foe.boss)?.art ?? '')} alt="" loading="lazy" /></span>
						<b>{one.name}</b><small>{one.about}</small>
					</button>
				{/each}
			</div>
		{:else}
			<section class="g-card quiz" aria-label="每日认怪挑战" data-halo-dex-quiz>
				<div class="quiz-body">
					<img class:is-mystery={!quizDone} src={artUrl(quiz.target.art)} alt={quizDone ? quiz.target.name : '今日待认怪物'} />
					<div class="quiz-text">
						<b>每日认怪挑战 · 来自「{quiz.target.styleName}」{quiz.target.boss ? '（首领）' : ''}</b>
						<small>
							{#if quizDone}
								今日答对啦！它是「{quiz.target.name}」{quizWonCoins ? `，+${quizWonCoins} 星币并已点亮图鉴` : '（今日已领赏，明天换新题）'}
							{:else}
								{quiz.target.styleAbout}。认出它是谁，立领 +{DEX_QUIZ_COINS} 星币并点亮图鉴见闻！
							{/if}
						</small>
						{#if quizWrong && !quizDone}<small class="quiz-warn" role="status">{quizWrong}</small>{/if}
					</div>
				</div>
				{#if !quizDone}
					<div class="quiz-opts">
						{#each quiz.options as opt (opt)}
							<button type="button" class="g-btn is-small" data-halo-dex-quiz-opt={opt} on:click={() => guessFoe(opt)}>{opt}</button>
						{/each}
					</div>
				{/if}
			</section>
			<p class="intro">打倒过 <b>{met}</b> / {all} 种。集齐一个世界的全部怪物，给 {SET_COINS} 星币。后台任务的怪按任务记录补记，别的在画面里打倒、或在每日认怪里认出来才算。</p>
			{#each pages as page (page.style.id)}
				<section class="g-card book" aria-label={page.style.name} data-halo-dex-book={page.style.id}>
					<div class="head">
						<h3>{page.style.name}</h3>
						<span class="g-tag">{page.met} / {page.foes.length}</span>
						{#if page.due}<button type="button" class="g-btn is-small is-gold" on:click={() => claim(page.style)}><img src={artUrl('icon-coin')} alt="" />领 {SET_COINS}</button>
						{:else if page.full}<span class="got">已集齐</span>{/if}
					</div>
					<ul>
						{#each page.foes as foe (foe.art)}
							<li class:is-boss={foe.boss} class:is-dark={!foe.times}>
								<img src={artUrl(foe.art)} alt="" loading="lazy" />
								<b>{foe.times ? foe.name : '？？？'}</b>
								<small>{foe.times ? `${foe.times} 次` : foe.boss ? '首领' : '没遇到'}</small>
							</li>
						{/each}
					</ul>
				</section>
			{/each}
		{/if}
	</div>
</div>

<style>
	.wrap {
		display: grid;
		gap: 12px;
		max-width: 1120px;
		margin: 0 auto;
		padding: 12px 12px 26px;
	}
	button {
		color: var(--ink);
	}
	.off p {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin: 0;
		font-size: 13.5px;
		font-weight: 700;
	}
	.off p + p {
		margin-top: 8px;
	}
	.parts {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(98px, 1fr));
		gap: 8px;
	}
	.parts button {
		position: relative;
		min-width: 0;
		padding: 0 0 6px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		text-align: center;
	}
	.parts button[aria-pressed='true'],
	.worlds button[aria-pressed='true'] {
		background: var(--gold);
	}
	.parts img {
		width: 100%;
		height: 34px;
		border-bottom: 2px solid var(--ink);
		border-radius: 11px 11px 0 0;
		object-fit: cover;
	}
	.parts b,
	.parts small {
		display: block;
		overflow: hidden;
		padding: 0 4px;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.parts b {
		margin-top: 3px;
		font-size: 13.5px;
		font-weight: 900;
	}
	.parts small {
		font-size: 11px;
		font-weight: 700;
		opacity: 0.75;
	}
	.parts em {
		position: absolute;
		top: -8px;
		right: -6px;
		min-width: 22px;
		padding: 0 5px;
		border: 2px solid var(--ink);
		border-radius: 99px;
		background: var(--coral);
		font-size: 11.5px;
		font-style: normal;
		font-weight: 900;
		line-height: 18px;
	}
	@media (min-width: 900px) {
		.parts {
			grid-template-columns: repeat(6, 1fr);
		}
	}
	/* one row to be pushed aside: the scene is what one came for */
	@media (max-width: 599px) {
		.parts {
			display: flex;
			margin: 0 -12px;
			padding: 9px 12px 2px;
			overflow-x: auto;
			overscroll-behavior-x: contain;
			scrollbar-width: none;
		}
		.parts button {
			flex: none;
			width: 92px;
		}
	}
	.trial {
		display: grid;
		gap: 12px;
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: 9px;
	}
	.acts .g-btn {
		flex: 1 1 180px;
		font-size: 14.5px;
	}
	.brought {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 8px;
		min-height: 36px;
		margin: 0;
		font-size: 13.5px;
		font-weight: 650;
	}
	.worlds {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
		gap: 10px;
	}
	.worlds button {
		display: grid;
		min-width: 0;
		align-content: start;
		padding: 0 0 9px;
		overflow: hidden;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: var(--paper);
		text-align: left;
	}
	.worlds .pic {
		position: relative;
		height: 92px;
		overflow: hidden;
		border-bottom: 2.5px solid var(--ink);
	}
	.worlds .bg {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.worlds .foe {
		position: absolute;
		right: 4px;
		bottom: 2px;
		width: 74px;
		height: 74px;
		object-fit: contain;
		object-position: 50% 100%;
	}
	.worlds b,
	.worlds small {
		display: block;
		padding: 0 11px;
	}
	.worlds b {
		margin-top: 7px;
		font-size: 15.5px;
		font-weight: 900;
	}
	.worlds small {
		font-size: 12px;
		font-weight: 650;
		line-height: 1.45;
		opacity: 0.8;
	}
	.intro {
		margin: 0 2px;
		font-size: 13.5px;
		font-weight: 650;
		line-height: 1.55;
	}
	.hands {
		margin: 0;
		font-size: 13.5px;
		font-weight: 650;
	}
	.link {
		min-height: 32px;
		padding: 2px;
		border: 0;
		background: none;
		font-weight: 850;
		text-decoration: underline;
		cursor: pointer;
	}
	.book .head {
		display: flex;
		align-items: center;
		gap: 9px;
		min-height: 38px;
	}
	.book h3 {
		margin: 0;
		font-size: 17px;
		font-weight: 900;
	}
	.book .g-btn,
	.got {
		margin-left: auto;
	}
	.got {
		font-size: 12.5px;
		font-weight: 800;
		opacity: 0.7;
	}
	.book ul {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
		gap: 8px;
		margin: 6px 0 0;
		padding: 0;
		list-style: none;
	}
	.book li {
		min-width: 0;
		padding: 7px 4px 6px;
		border-radius: 14px;
		background: #efe6ff;
		text-align: center;
	}
	.book li.is-boss {
		background: #ffe3b0;
	}
	.book li img {
		width: 62px;
		height: 62px;
		margin: 0 auto;
		object-fit: contain;
	}
	.book .is-dark img {
		filter: brightness(0);
		opacity: 0.22;
	}
	.book li b,
	.book li small {
		display: block;
		font-size: 11.5px;
		font-weight: 800;
		line-height: 1.35;
	}
	.book li small {
		font-weight: 650;
		opacity: 0.75;
	}
	.quiz {
		display: grid;
		gap: 10px;
		background: linear-gradient(120deg, #fff5d6, #efe7ff);
	}
	.quiz-body {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	.quiz-body img {
		width: 66px;
		height: 66px;
		flex: none;
		object-fit: contain;
	}
	.quiz-body img.is-mystery {
		filter: contrast(1.25) drop-shadow(0 3px 0 rgba(42, 20, 64, 0.35));
	}
	.quiz-text {
		flex: 1;
		min-width: 0;
	}
	.quiz-text b,
	.quiz-text small {
		display: block;
	}
	.quiz-warn {
		margin-top: 3px;
		color: #b45309;
		font-weight: 800;
	}
	.quiz-opts {
		display: flex;
		flex-wrap: wrap;
		gap: 7px;
	}
</style>
