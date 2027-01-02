<script lang="ts">
	// 任务验收宾果: compact card grid below a finished runner report (or lightweight preview while
	// running). Turns picked suggestion items or multi-point requests into clickable check cards,
	// auto-flips cards with report evidence, jumps to matched lines, and sends failed items back
	// to the chat input (never auto-submits).
	import { onMount } from 'svelte';
	import { fillChat } from '$lib/utils/prefill';
	import { artUrl } from './art';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		bingoInspectorStatsOf,
		buildBingoCards,
		buildBingoFollowup,
		claimBingoReward,
		getPickedSuggestions,
		keywordsOf,
		markEvidencePass,
		saveBingoState,
		summarizeBingo,
		type BingoCard,
		type BingoVerdict
	} from './bingo';
	import { crew, pilotOf } from './orbit';
	import { marked } from './perk';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let runId: string;
	export let agent: string;
	export let chatId = '';
	export let owner = '';
	export let prompt = '';
	export let reportText = '';
	export let liveActivity = '';
	/** when it began, in seconds: by it a running task is matched with the suggestions it was sent with */
	export let startedAt: number | null = null;
	/** True while the task is still running (read-only evidence preview). */
	export let live = false;
	/** Optional message container element id for highlighting matched report paragraphs. */
	export let messageElementId = '';

	const VERDICTS: Array<{ key: Exclude<BingoVerdict, 'pending'>; label: string }> = [
		{ key: 'pass', label: '做好了' },
		{ key: 'check', label: '要看效果' },
		{ key: 'fail', label: '没做到' },
		{ key: 'unclear', label: '没说清' }
	];

	/** unfolded from the start: where it was opened as part of 验收 (ReportCheck.svelte) */
	export let open = false;

	let ready = false;
	let cards: BingoCard[] = [];
	let focusedId: string | null = null;
	let newTitle = '';
	let paid = 0;
	let syncedFor = '';

	$: who = pilotOf(agent);
	$: {
		// `ready`: what was ticked on another device comes with the save
		const sig = `${runId}:${reportText.length}:${liveActivity.length}:${ready}`;
		if (runId && sig !== syncedFor) {
			syncedFor = sig;
			const draft = getPickedSuggestions(chatId, live ? { startedAt } : { prompt });
			cards = buildBingoCards({
				runId,
				prompt,
				pickedTitles: draft?.titles,
				release: draft?.release,
				reportText,
				liveActivity
			});
		}
	}

	$: summary = summarizeBingo(cards);
	$: readyPending = cards.filter((c) => c.autoReady && c.verdict === 'pending').length;
	$: inspector = bingoInspectorStatsOf($save);
	$: focused = focusedId ? cards.find((c) => c.id === focusedId) ?? null : null;
	$: alreadyClaimed = marked($save, 'bingo', runId);

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	function setVerdict(id: string, verdict: BingoVerdict) {
		cards = cards.map((c) => (c.id === id ? { ...c, verdict: c.verdict === verdict ? 'pending' : verdict } : c));
		saveBingoState(runId, cards);
		const nextSum = summarizeBingo(cards);
		if (nextSum.allChecked && ready && owner && !marked($save, 'bingo', runId)) {
			change((s) => {
				paid = claimBingoReward(s, runId, cards);
			});
			setMuted($save.pref.mute === true);
			play(paid ? 'win' : 'snap');
			buzz(paid ? 35 : 15);
		} else {
			setMuted($save.pref.mute === true);
			play('tap');
		}
	}

	function passReadyCards() {
		if (live || !readyPending) return;
		cards = markEvidencePass(cards);
		saveBingoState(runId, cards);
		const nextSum = summarizeBingo(cards);
		if (nextSum.allChecked && ready && owner && !marked($save, 'bingo', runId)) {
			change((s) => {
				paid = claimBingoReward(s, runId, cards);
			});
			setMuted($save.pref.mute === true);
			play(paid ? 'win' : 'snap');
			buzz(paid ? 35 : 15);
		} else {
			setMuted($save.pref.mute === true);
			play('snap');
		}
	}

	function addCustomCard() {
		const clean = newTitle.trim().slice(0, 24);
		if (!clean || cards.length >= 6) return;
		const card: BingoCard = {
			id: `c-${Date.now().toString(36)}`,
			title: clean,
			keywords: keywordsOf(clean),
			autoReady: false,
			evidence: '',
			verdict: 'pending',
			source: 'custom'
		};
		cards = [...cards, card];
		saveBingoState(runId, cards);
		newTitle = '';
		focusedId = card.id;
	}

	function removeCard(id: string) {
		cards = cards.filter((c) => c.id !== id);
		if (focusedId === id) focusedId = null;
		saveBingoState(runId, cards);
	}

	function jumpToEvidence(card: BingoCard) {
		focusedId = focusedId === card.id ? null : card.id;
		if (!card.evidence || !messageElementId) return;
		const host = document.getElementById(messageElementId);
		if (!host) return;
		const needle = (card.keywords[0] || card.title.slice(0, 4)).toLowerCase();
		const target = Array.from(host.querySelectorAll('p, li, h1, h2, h3, h4, td')).find((el) =>
			(el.textContent ?? '').toLowerCase().includes(needle)
		);
		if (target) {
			target.scrollIntoView({ behavior: 'smooth', block: 'center' });
		}
	}

	function sendFollowup() {
		const text = buildBingoFollowup(cards);
		if (!text) return;
		fillChat(text);
		setMuted($save.pref.mute === true);
		play('snap');
	}
</script>

{#if cards.length >= 2 && !$offPlays.has('bingo')}
	<section class="bingo not-prose halo-own-size" data-halo-task-bingo={runId}>
		<button
			type="button"
			class="bingo-bar"
			aria-expanded={open}
			data-halo-bingo-toggle={runId}
			on:click={() => (open = !open)}
		>
			<img src={artUrl(summary.allChecked ? 'icon-trophy' : 'icon-blueprint')} alt="" />
			<b>验收宾果 · {cards.length} 张卡</b>
			<small>
				{#if live}
					{summary.ready} 项有动静
				{:else if summary.allChecked}
					核对完成 · 做好 {summary.pass}{#if summary.issues.length} · 待补 {summary.issues.length}{/if}
				{:else}
					报告提到 {summary.ready} 项 · 已核 {summary.checked}/{summary.total}
				{/if}
			</small>
			<span class="chev">{open ? '收起' : '核对'}</span>
		</button>

		{#if open}
			<div class="bingo-body" data-halo-bingo-grid={runId}>
				<!-- only once one was looked at by hand: pressing one button is no checking -->
				{#if !live && readyPending > 0 && summary.checked > 0}
					<div class="quick-row">
						<button type="button" class="quick-pass" data-halo-bingo-pass-ready on:click={passReadyCards}>
							其余有证据的一键标为做好了（{readyPending}）
						</button>
					</div>
				{/if}
				<div class="cards">
					{#each cards as card (card.id)}
						<div
							class="card is-{card.verdict}"
							class:is-ready={card.autoReady && card.verdict === 'pending'}
							class:is-focus={focused?.id === card.id}
							data-halo-bingo-card={card.id}
							data-verdict={card.verdict}
						>
							<button type="button" class="card-top" on:click={() => jumpToEvidence(card)}>
								<span class="card-title">{card.title}</span>
								<span class="card-state">
									{#if card.verdict === 'pending'}{card.autoReady ? '报告提到' : '没提到'}{/if}
								</span>
							</button>
							{#if !live}
								<div class="verdicts" role="group" aria-label={`核对 ${card.title}`}>
									{#each VERDICTS as v (v.key)}
										<button
											type="button"
											class:is-on={card.verdict === v.key}
											aria-label={`${card.title}：${v.label}`}
											aria-pressed={card.verdict === v.key}
											data-halo-bingo-mark={`${card.id}:${v.key}`}
											on:click={() => setVerdict(card.id, v.key)}
										>
											{v.label}
										</button>
									{/each}
								</div>
							{/if}
						</div>
					{/each}
				</div>

				{#if focused}
					<div class="evidence" data-halo-bingo-evidence>
						<div class="ev-head">
							<b>{focused.title}</b>
							{#if !live && cards.length > 2}
								<button type="button" class="ev-del" on:click={() => focused && removeCard(focused.id)}>删卡</button>
							{/if}
						</div>
						<p>{focused.evidence ? `报告提及：${focused.evidence}` : '报告里暂未直接匹配到这段关键词，可手动核对后标态。'}</p>
					</div>
				{/if}

				{#if !live && cards.length < 6}
					<form class="add-row" on:submit|preventDefault={addCustomCard}>
						<input
							type="text"
							maxlength="24"
							placeholder="补一张验收卡（如：夜间模式）"
							bind:value={newTitle}
							data-halo-bingo-add-input
						/>
						<button type="submit" disabled={!newTitle.trim()}>加卡</button>
					</form>
				{/if}

				{#if !live && summary.allChecked}
					<div class="memorial" role="status" data-halo-bingo-memorial>
						{#if who >= 0}<img src={artUrl(`face-${who}`)} alt="" />{/if}
						<div>
							<b>任务验收纪念卡 · {who >= 0 ? crew[who].name : '后台任务'}</b>
							<small>
								共核对 {summary.total} 项：{summary.pass} 项做好了{#if summary.failed} · 揪出 {summary.failed} 项遗漏{/if}
								{#if paid} · 认真核对 +{paid} 星币{:else if alreadyClaimed} · 核对奖励已领{/if}
							</small>
							{#if inspector.cards > 0}
								<small class="insp-tag" data-halo-bingo-inspector>{inspector.rank} · 累计核对 {inspector.cards} 项{#if inspector.caught} · 揪错 {inspector.caught} 处{/if}</small>
							{/if}
						</div>
					</div>
				{/if}

				{#if !live && summary.issues.length}
					<div class="foot-act">
						<button type="button" class="followup-btn" data-halo-bingo-followup on:click={sendFollowup}>
							把 {summary.issues.length} 项待补要求填入输入框
						</button>
						<small>只填进输入框，由你确认后再发送</small>
					</div>
				{/if}
				<div class="away"><small>以后不用这张卡</small><PlayOff id="bingo" /></div>
			</div>
		{/if}
	</section>
{/if}

<style>
	.away {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 4px;
		opacity: 0.7;
	}
	.bingo {
		margin: 8px 0 4px;
		max-width: 100%;
	}
	.bingo-bar {
		display: inline-flex;
		max-width: 100%;
		min-height: 36px;
		align-items: center;
		gap: 7px;
		padding: 4px 12px 4px 8px;
		border-radius: 999px;
		background: var(--surface-base);
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
		font-size: 12px;
		text-align: left;
	}
	:global(.dark) .bingo-bar {
		background: var(--surface-raised);
	}
	.bingo-bar img {
		width: 20px;
		height: 20px;
		flex: none;
		object-fit: contain;
	}
	.bingo-bar b {
		font-weight: 700;
		white-space: nowrap;
	}
	.bingo-bar small {
		color: var(--color-gray-500);
		font-size: 11.5px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.chev {
		margin-left: 2px;
		color: var(--color-primary-600, #2563eb);
		font-weight: 700;
		white-space: nowrap;
	}
	:global(.dark) .chev {
		color: #93c5fd;
	}
	.bingo-body {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-top: 6px;
		padding: 10px 12px;
		border-radius: 14px;
		background: var(--surface-base);
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
	}
	:global(.dark) .bingo-body {
		background: var(--surface-raised);
	}
	.quick-row {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.quick-pass {
		min-height: 32px;
		padding: 0 11px;
		border-radius: 999px;
		background: rgba(85, 189, 255, 0.16);
		box-shadow: inset 0 0 0 1px rgba(85, 189, 255, 0.5);
		font-size: 11.5px;
		font-weight: 700;
	}
	.insp-tag {
		display: block;
		margin-top: 2px;
		font-weight: 650;
	}
	.cards {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(152px, 1fr));
		gap: 7px;
	}
	.card {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 7px 8px;
		border-radius: 11px;
		background: rgba(120, 130, 160, 0.08);
		box-shadow: inset 0 0 0 1px rgba(120, 130, 160, 0.18);
	}
	.card.is-ready {
		background: rgba(85, 189, 255, 0.1);
		box-shadow: inset 0 0 0 1.5px rgba(85, 189, 255, 0.45);
	}
	.card.is-pass {
		background: rgba(34, 197, 94, 0.12);
		box-shadow: inset 0 0 0 1.5px rgba(34, 197, 94, 0.5);
	}
	.card.is-fail {
		background: rgba(239, 68, 68, 0.12);
		box-shadow: inset 0 0 0 1.5px rgba(239, 68, 68, 0.5);
	}
	.card.is-check,
	.card.is-unclear {
		background: rgba(245, 158, 11, 0.12);
		box-shadow: inset 0 0 0 1.5px rgba(245, 158, 11, 0.5);
	}
	.card-top {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 5px;
		text-align: left;
		font-size: 12px;
	}
	.card-title {
		font-weight: 650;
		line-height: 1.35;
		overflow-wrap: anywhere;
	}
	.card-state {
		flex: none;
		font-size: 11px;
		color: var(--color-gray-500);
	}
	.verdicts {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: 4px;
	}
	.verdicts button {
		min-height: 32px;
		border-radius: 8px;
		background: rgba(255, 255, 255, 0.6);
		font-size: 11.5px;
		font-weight: 600;
	}
	:global(.dark) .verdicts button {
		background: rgba(255, 255, 255, 0.06);
	}
	.verdicts button.is-on,
	:global(.dark) .verdicts button.is-on {
		background: #ffe7a6;
		color: #2a1440;
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	.evidence {
		padding: 7px 10px;
		border-radius: 10px;
		background: rgba(120, 130, 160, 0.08);
		font-size: 12px;
	}
	.ev-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}
	.ev-del {
		font-size: 11px;
		color: var(--color-gray-500);
		text-decoration: underline;
	}
	.evidence p {
		margin: 3px 0 0;
		color: var(--color-gray-600);
		line-height: 1.45;
	}
	:global(.dark) .evidence p {
		color: var(--color-gray-300);
	}
	.add-row {
		display: flex;
		gap: 6px;
	}
	.add-row input {
		flex: 1;
		min-width: 0;
		min-height: 34px;
		padding: 4px 10px;
		border-radius: 9px;
		background: rgba(120, 130, 160, 0.08);
		font-size: 12px;
	}
	.add-row button {
		min-height: 34px;
		padding: 0 12px;
		border-radius: 9px;
		background: rgba(120, 130, 160, 0.16);
		font-size: 12px;
		font-weight: 650;
	}
	.memorial {
		display: flex;
		align-items: center;
		gap: 9px;
		padding: 8px 10px;
		border-radius: 11px;
		background: linear-gradient(120deg, rgba(255, 200, 61, 0.2), rgba(70, 211, 154, 0.16));
		font-size: 12px;
	}
	.memorial img {
		width: 34px;
		height: 34px;
		border-radius: 50%;
		object-fit: cover;
	}
	.memorial b {
		display: block;
		font-weight: 750;
	}
	.memorial small {
		color: var(--color-gray-600);
	}
	:global(.dark) .memorial small {
		color: var(--color-gray-300);
	}
	.foot-act {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.followup-btn {
		min-height: 36px;
		padding: 0 13px;
		border-radius: 999px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 1.5px #2a1440;
		color: #2a1440;
		font-size: 12px;
		font-weight: 750;
	}
	.foot-act small {
		color: var(--color-gray-500);
		font-size: 11.5px;
	}
</style>
