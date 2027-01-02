<script lang="ts">
	// 图词连连看: 15-second gallery mini-game with three modes (图词配对 / 遮词猜关键 / 局部找作品).
	// Works both embedded below RenderBay while waiting for new images (auto-yields when ready) and
	// inside 图库寻宝 (Treasure.svelte). Zero model calls.
	import { onMount } from 'svelte';
	import { fallbackToOriginal, imageThumbUrl, type GalleryImage } from '$lib/utils/image-studio-storage';
	import { artUrl } from './art';
	import {
		bestStreakOf,
		claimPromptMatchReward,
		dealMatchRound,
		PMATCH_STREAK_TARGET,
		recordMatchStreak,
		streakChallengeDone,
		usableMatchImages,
		type MatchMode,
		type MatchRound
	} from './prompt-match';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let images: GalleryImage[] = [];
	export let owner = '';
	/** Callback to send a liked image's prompt back to the workbench. */
	export let onUse: ((image: GalleryImage) => void) | null = null;
	/** A picture one could not even recognise may go to 待清 (图库寻宝 only). */
	export let onOut: ((image: GalleryImage) => void) | null = null;
	/** Optional callback to open 灵感炼金 pre-seeded with a round's artwork. */
	export let onAlchemy: ((image: GalleryImage) => void) | null = null;
	/** Compact mode when embedded inside the darkroom waiting area. */
	export let compact = false;
	/** When used during image rendering, flip to false once the fresh image arrives. */
	export let waiting = false;
	export let onClose: (() => void) | null = null;

	const MODES: Array<{ key: MatchMode; label: string }> = [
		{ key: 'pair', label: '图词配对' },
		{ key: 'cloze', label: '遮词猜关键' },
		{ key: 'crop', label: '局部找作品' }
	];

	let mode: MatchMode = 'pair';
	let round: MatchRound | null = null;
	let pickedImg: number | null = null;
	let matched: Record<number, boolean> = {};
	let mistakes = 0;
	let wrongFlash = '';
	let missed = new Set<number>();
	let out = new Set<string>();
	let finished = false;
	let won = false;
	let streak = 0;
	let paid = 0;
	let streakBonus = { newBest: false, bonusCoins: 0, bonusShards: 0 };
	let ready = false;
	let arrivedNotice = false;
	let wasWaiting = waiting;

	$: usable = usableMatchImages(images);
	$: canPlay = usable.length >= 3;
	$: bestStreak = Math.max(streak, bestStreakOf($save));
	$: goalDone = streakChallengeDone($save);
	$: {
		if (wasWaiting && !waiting) arrivedNotice = true;
		wasWaiting = waiting;
	}

	onMount(() => {
		if (owner) {
			void openSave(owner).finally(() => (ready = true));
		} else {
			ready = true;
		}
		if (canPlay) start(mode);
		return () => {
			if (owner) closeSave(owner);
		};
	});

	$: if (canPlay && !round) {
		start(mode);
	}

	function start(nextMode: MatchMode = mode) {
		mode = nextMode;
		round = dealMatchRound(images, mode, Date.now() + Math.floor(Math.random() * 10000));
		pickedImg = null;
		matched = {};
		mistakes = 0;
		wrongFlash = '';
		missed = new Set();
		finished = false;
		won = false;
		paid = 0;
		streakBonus = { newBest: false, bonusCoins: 0, bonusShards: 0 };
	}

	function finish(isWin: boolean) {
		finished = true;
		won = isWin;
		streak = isWin && mistakes === 0 ? streak + 1 : 0;
		streakBonus = { newBest: false, bonusCoins: 0, bonusShards: 0 };
		if (round && ready && owner) {
			const rid = round.id;
			change((s) => {
				paid = claimPromptMatchReward(s, rid, isWin);
				if (isWin && streak > 0) streakBonus = recordMatchStreak(s, streak);
			});
		}
		setMuted($save.pref.mute === true);
		play(isWin ? 'coin' : 'no');
		if (isWin) buzz(25);
	}

	function pickClue(cardIdx: number) {
		if (!round || finished || pickedImg === null || matched[cardIdx]) return;
		if (pickedImg === cardIdx) {
			matched = { ...matched, [cardIdx]: true };
			pickedImg = null;
			wrongFlash = '';
			setMuted($save.pref.mute === true);
			play('snap');
			if (Object.keys(matched).length >= round.cards.length) {
				finish(true);
			}
		} else {
			mistakes += 1;
			missed.add(pickedImg);
			wrongFlash = '没对上，换一张再试试';
			setMuted($save.pref.mute === true);
			play('no');
		}
	}

	function answerCloze(opt: string) {
		if (!round || finished) return;
		const target = round.cards[round.targetIdx];
		if (opt === target.keyword) {
			finish(true);
		} else {
			mistakes += 1;
			missed.add(round.targetIdx);
			wrongFlash = `不是「${opt}」，再看一眼画面细节`;
			setMuted($save.pref.mute === true);
			play('no');
		}
	}

	function answerCrop(idx: number) {
		if (!round || finished) return;
		if (idx === round.targetIdx) {
			finish(true);
		} else {
			mistakes += 1;
			missed.add(round.targetIdx);
			wrongFlash = '这张不是局部原图，再比对一下色彩与构图';
			setMuted($save.pref.mute === true);
			play('no');
		}
	}
</script>

{#if canPlay && round}
	<section class="pm" class:is-compact={compact} aria-label="图词连连看" data-halo-prompt-match={mode}>
		{#if arrivedNotice}
			<div class="pm-arrived" role="status" data-halo-prompt-match-arrived>
				<span>新图画好了，随时切回去看</span>
				{#if onClose}
					<button type="button" on:click={onClose}>去看新图</button>
				{/if}
			</div>
		{/if}

		<header class="pm-head">
			<div class="pm-title">
				<img src={artUrl('icon-album')} alt="" />
				<b>图词连连看</b>
				{#if streak > 0}<span class="pm-streak" data-halo-pm-streak={streak}>连胜 ×{streak}</span>{/if}
				{#if bestStreak > 0}<span class="pm-best" data-halo-pm-best={bestStreak}>最高 ×{bestStreak}</span>{/if}
				<span class="pm-goal" class:is-done={goalDone} data-halo-pm-challenge>
					{goalDone ? '今日3连达成 ✓' : `今日3连 ${Math.min(streak, PMATCH_STREAK_TARGET)}/${PMATCH_STREAK_TARGET}`}
				</span>
				<small>用你的历史图库玩一局 · 零额度消耗</small>
			</div>
			<div class="pm-modes" role="tablist" aria-label="玩法模式">
				{#each MODES as m (m.key)}
					<button
						type="button"
						role="tab"
						aria-selected={mode === m.key}
						class:is-on={mode === m.key}
						data-halo-pm-mode={m.key}
						on:click={() => start(m.key)}
					>
						{m.label}
					</button>
				{/each}
				{#if onClose}
					<button type="button" class="pm-close" aria-label="收起小游戏" on:click={onClose}>×</button>
				{/if}
			</div>
		</header>

		{#if mode === 'pair'}
			<p class="pm-hint">先点一张图片，再点下面对应的提示词（共 3 组）。</p>
			<div class="pm-imgs">
				{#each round.cards as card, idx (card.id)}
					<button
						type="button"
						class="pm-img-btn"
						class:is-picked={pickedImg === idx}
						class:is-done={Boolean(matched[idx])}
						disabled={Boolean(matched[idx]) || finished}
						data-halo-pm-img={idx}
						on:click={() => (pickedImg = pickedImg === idx ? null : idx)}
					>
						<img src={imageThumbUrl(card.image.url)} alt={`作品 ${idx + 1}`} on:error={(e) => fallbackToOriginal(e, card.image.url)} />
						<span class="pm-badge">{'ABC'[idx]}{matched[idx] ? ' ✓' : ''}</span>
					</button>
				{/each}
			</div>
			<div class="pm-clues">
				{#each round.clueOrder as cardIdx, pos (cardIdx)}
					{@const card = round.cards[cardIdx]}
					<button
						type="button"
						class="pm-clue-btn"
						class:is-done={Boolean(matched[cardIdx])}
						disabled={Boolean(matched[cardIdx]) || finished || pickedImg === null}
						data-halo-pm-clue={cardIdx}
						on:click={() => pickClue(cardIdx)}
					>
						<i>{pos + 1}</i>
						<span>{card.clue}</span>
					</button>
				{/each}
			</div>
		{:else if mode === 'cloze'}
			{@const target = round.cards[round.targetIdx]}
			<div class="pm-single">
				<img class="pm-hero" src={imageThumbUrl(target.image.url)} alt="待猜作品" on:error={(e) => fallbackToOriginal(e, target.image.url)} />
				<div class="pm-cloze-box">
					<p class="pm-cloze-text" data-halo-pm-cloze>{finished ? target.clue : target.maskedClue}</p>
					<div class="pm-opts">
						{#each round.clozeOptions as opt (opt)}
							<button
								type="button"
								disabled={finished}
								data-halo-pm-opt={opt}
								on:click={() => answerCloze(opt)}
							>
								{opt}
							</button>
						{/each}
					</div>
				</div>
			</div>
		{:else}
			{@const target = round.cards[round.targetIdx]}
			<div class="pm-crop-wrap">
				<div class="pm-crop-box">
					<img
						src={imageThumbUrl(target.image.url)}
						alt="局部画面"
						style:object-position={`${target.cropPos.x}% ${target.cropPos.y}%`}
						on:error={(e) => fallbackToOriginal(e, target.image.url)}
					/>
				</div>
				<div class="pm-crop-meta">
					<b>这是哪一幅作品的局部？</b>
					<small>线索：{target.clue}</small>
				</div>
			</div>
			<div class="pm-imgs">
				{#each round.cards as card, idx (card.id)}
					<button
						type="button"
						class="pm-img-btn"
						class:is-done={finished && idx === round.targetIdx}
						disabled={finished}
						data-halo-pm-crop-choice={idx}
						on:click={() => answerCrop(idx)}
					>
						<img src={imageThumbUrl(card.image.url)} alt={`候选作品 ${idx + 1}`} on:error={(e) => fallbackToOriginal(e, card.image.url)} />
						<span class="pm-badge">{'ABC'[idx]}</span>
					</button>
				{/each}
			</div>
		{/if}

		{#if wrongFlash && !finished}
			<p class="pm-warn" role="status">{wrongFlash}</p>
		{/if}

		{#if finished}
			{@const focusIdx = mode === 'pair' ? 0 : round.targetIdx}
			{@const focusCard = round.cards[focusIdx] ?? round.cards[0]}
			<div class="pm-end" role="status" data-halo-pm-result>
				<div>
					<b>
						{won ? (mistakes === 0 ? '全中！眼力真好' : `配对成功（尝试多点了 ${mistakes} 次）`) : '本局结束'}
						{#if paid}<em>+{paid} 星币</em>{/if}
						{#if streakBonus.bonusCoins}<em class="is-bonus">3连挑战 +{streakBonus.bonusCoins} 星币 · +{streakBonus.bonusShards} 碎片</em>{/if}
						{#if streakBonus.newBest && streak >= 2 && !streakBonus.bonusCoins}<em class="is-best">新纪录 ×{streak}</em>{/if}
					</b>
					<small>
						{#if onUse && onAlchemy}可直接复用提示词回工作台，或把作品送进灵感炼金拆卡混搭
						{:else if onUse}点下面可直接把某张图的提示词带回工作台
						{:else if onAlchemy}点下面可直接把作品送进灵感炼金拆卡混搭
						{:else}换个模式或再来一局，零额度消耗{/if}
					</small>
				</div>
				<div class="pm-end-acts">
					{#if onUse}
						{#each round.cards as card, i (card.id)}
							<button
								type="button"
								class="pm-use"
								data-halo-pm-reuse={i}
								on:click={() => onUse?.(card.image)}
							>
								复用 {'ABC'[i]} 提示词
							</button>
						{/each}
					{/if}
					{#if onOut}
						{#each round.cards as card, i (card.id)}
							{#if missed.has(i) && !card.image.favorite}
								<button
									type="button"
									class="pm-use"
									data-halo-pm-out={i}
									disabled={out.has(card.image.id)}
									on:click={() => {
										onOut?.(card.image);
										out = out.add(card.image.id);
									}}
								>
									{out.has(card.image.id) ? `${'ABC'[i]} 已放进待清` : `${'ABC'[i]} 认不出来，放进待清`}
								</button>
							{/if}
						{/each}
					{/if}
					{#if onAlchemy && focusCard}
						<button
							type="button"
							class="pm-alchemy"
							data-halo-pm-alchemy
							on:click={() => onAlchemy?.(focusCard.image)}
						>
							拆「{'ABC'[focusIdx]}」去炼金
						</button>
					{/if}
					<button type="button" class="pm-again" data-halo-pm-again on:click={() => start(mode)}>再来一局</button>
				</div>
			</div>
		{/if}
	</section>
{:else if !compact}
	<p class="pm-empty">图库里至少需要 3 张带不同提示词的作品，先去画几张再来玩吧。</p>
{/if}

<style>
	.pm {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px 14px;
		border-radius: 16px;
		background: var(--paper, var(--surface-base));
		box-shadow: inset 0 0 0 1px var(--surface-border-strong, rgba(42, 20, 64, 0.2));
	}
	.pm.is-compact {
		margin-top: 10px;
		padding: 10px 12px;
	}
	.pm-arrived {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 6px 10px;
		border-radius: 10px;
		background: rgba(70, 211, 154, 0.2);
		font-size: 12px;
		font-weight: 700;
	}
	.pm-arrived button {
		min-height: 30px;
		padding: 0 10px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 800;
	}
	.pm-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}
	.pm-title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.pm-title img {
		width: 22px;
		height: 22px;
		object-fit: contain;
	}
	.pm-title b {
		font-size: 14px;
		font-weight: 850;
	}
	.pm-title small {
		font-size: 11.5px;
		opacity: 0.72;
	}
	.pm-streak {
		padding: 1px 7px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 11px;
		font-weight: 850;
	}
	.pm-best,
	.pm-goal {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.16);
		font-size: 11px;
		font-weight: 750;
	}
	.pm-goal.is-done {
		background: rgba(70, 211, 154, 0.24);
		color: #0f766e;
	}
	.pm-end b em.is-bonus {
		background: #46d39a;
		color: #103224;
	}
	.pm-end b em.is-best {
		background: #93c5fd;
		color: #1e293b;
	}
	.pm-modes {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
	}
	.pm-modes button {
		min-height: 32px;
		padding: 2px 10px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.12);
		font-size: 11.5px;
		font-weight: 650;
	}
	.pm-modes button.is-on {
		background: #ffc83d;
		box-shadow: inset 0 0 0 1.5px #2a1440;
		color: #2a1440;
	}
	.pm-close {
		width: 32px;
		padding: 0 !important;
		font-size: 15px !important;
	}
	.pm-hint {
		margin: 0;
		font-size: 12px;
		opacity: 0.78;
	}
	.pm-imgs {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;
	}
	.pm-img-btn {
		position: relative;
		aspect-ratio: 1;
		overflow: hidden;
		border-radius: 12px;
		border: 2.5px solid transparent;
		background: rgba(120, 130, 160, 0.12);
	}
	.pm-img-btn.is-picked {
		border-color: #ffc83d;
		box-shadow: 0 0 0 2px #2a1440;
	}
	.pm-img-btn.is-done {
		border-color: #46d39a;
		opacity: 0.72;
	}
	.pm-img-btn img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.pm-badge {
		position: absolute;
		top: 5px;
		left: 5px;
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(26, 17, 64, 0.85);
		color: #fff;
		font-size: 11px;
		font-weight: 800;
	}
	.pm-clues {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.pm-clue-btn {
		display: flex;
		min-height: 38px;
		align-items: center;
		gap: 8px;
		padding: 6px 10px;
		border-radius: 10px;
		background: rgba(120, 130, 160, 0.1);
		font-size: 12.5px;
		text-align: left;
	}
	.pm-clue-btn:not(:disabled):hover {
		background: rgba(255, 200, 61, 0.22);
	}
	.pm-clue-btn.is-done {
		background: rgba(70, 211, 154, 0.18);
		text-decoration: line-through;
		opacity: 0.72;
	}
	.pm-clue-btn i {
		display: inline-grid;
		flex: none;
		width: 20px;
		height: 20px;
		place-items: center;
		border-radius: 50%;
		background: #2a1440;
		color: #fff;
		font-size: 11px;
		font-style: normal;
		font-weight: 800;
	}
	.pm-single {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 12px;
	}
	.pm-hero {
		width: 112px;
		height: 112px;
		flex: none;
		border-radius: 14px;
		object-fit: cover;
	}
	.pm-cloze-box {
		flex: 1 1 200px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.pm-cloze-text {
		margin: 0;
		font-size: 13.5px;
		font-weight: 650;
		line-height: 1.5;
	}
	.pm-opts {
		display: flex;
		flex-wrap: wrap;
		gap: 7px;
	}
	.pm-opts button {
		min-height: 36px;
		padding: 4px 12px;
		border-radius: 10px;
		background: rgba(120, 130, 160, 0.14);
		font-size: 12.5px;
		font-weight: 700;
	}
	.pm-opts button:hover {
		background: rgba(255, 200, 61, 0.3);
	}
	.pm-crop-wrap {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.pm-crop-box {
		width: 84px;
		height: 84px;
		flex: none;
		overflow: hidden;
		border: 2.5px solid #2a1440;
		border-radius: 12px;
	}
	.pm-crop-box img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		transform: scale(2.2);
	}
	.pm-crop-meta b {
		display: block;
		font-size: 13px;
	}
	.pm-crop-meta small {
		display: block;
		margin-top: 2px;
		font-size: 12px;
		opacity: 0.78;
	}
	.pm-warn {
		margin: 0;
		color: #d97706;
		font-size: 12px;
		font-weight: 600;
	}
	.pm-end {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 9px 11px;
		border-radius: 12px;
		background: rgba(70, 211, 154, 0.16);
		font-size: 12.5px;
	}
	.pm-end b em {
		margin-left: 6px;
		padding: 1px 7px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 11px;
		font-style: normal;
		font-weight: 800;
	}
	.pm-end small {
		display: block;
		margin-top: 2px;
		font-size: 11.5px;
		opacity: 0.78;
	}
	.pm-end-acts {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.pm-use,
	.pm-alchemy,
	.pm-again {
		min-height: 34px;
		padding: 0 11px;
		border-radius: 999px;
		font-size: 12px;
		font-weight: 700;
	}
	.pm-use {
		background: rgba(120, 130, 160, 0.16);
	}
	.pm-alchemy {
		background: #c9f5df;
		box-shadow: inset 0 0 0 1.5px #2a1440;
		color: #2a1440;
	}
	.pm-again {
		background: #ffc83d;
		box-shadow: inset 0 0 0 1.5px #2a1440;
		color: #2a1440;
	}
	.pm-empty {
		margin: 0;
		font-size: 12.5px;
		opacity: 0.72;
	}
</style>
