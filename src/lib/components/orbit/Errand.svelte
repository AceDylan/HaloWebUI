<script lang="ts">
	// 真事卡: one real thing that waits for a word, over the game that stands still for it. The game
	// says what it gives for it (`boon`) and hands it out on `done`; passing it over costs nothing.
	import { createEventDispatcher, onDestroy, onMount } from 'svelte';
	import { answerQuestionsText, recommendedPicks } from '$lib/utils/run-questions';
	import { formatError } from '$lib/utils/format-error';
	import { imageThumbUrl } from '$lib/utils/image-studio-storage';
	import { artUrl } from './art';
	import {
		askOnCard,
		claimErrandDailyBonus,
		countErrand,
		ERRAND_DAILY_BONUS_COINS,
		errandDailyProgress,
		errandsFor,
		errandsPay,
		restErrands,
		skipErrand,
		stock,
		type Errand,
		type ErrandDone,
		type ErrandOption
	} from './errands';
	import { change, save } from './save';
	import { buzz, play } from './sfx';
	import { portGo, sheetOpen } from './ui';

	/** what the game gives for it, as it is said on the card; empty: coins alone */
	export let boon = '';
	/** in the hall one may do another right away; in a round it is one, then back to it */
	export let more = false;
	export let back = '接着玩';

	const dispatch = createEventDispatcher<{ done: Errand; close: void }>();

	let one: Errand | null = null;
	let result: ErrandDone | null = null;
	let coins = 0;
	let bonusPaid = 0;
	let undone = false;
	let busy = false;
	let trouble = '';
	let sure: ErrandOption | null = null;
	/** the answer to what a partner asked: question by question, then once more as a whole */
	let at = 0;
	let picks: number[][] = [];
	let own: string[] = [];
	let sheet: HTMLElement;

	$: left = errandsFor($save, $stock).filter((other) => other.key !== one?.key).length;
	$: progress = errandDailyProgress($save);
	$: questions = one?.questions ?? [];

	function takeDailyBonus() {
		let got = 0;
		change((s) => {
			got = claimErrandDailyBonus(s);
		});
		if (!got) return;
		bonusPaid = got;
		play('win');
		buzz(24);
	}
	$: asked = questions[at];
	$: said = questions.length && at >= questions.length ? answerQuestionsText(questions, picks, { own }) : '';
	$: answered = !!asked && (picks[at]?.length > 0 || !!own[at]?.trim());

	function next() {
		one = errandsFor($save, $stock).find((other) => other.key !== one?.key) ?? null;
		result = null;
		sure = null;
		undone = false;
		trouble = '';
		at = 0;
		picks = recommendedPicks(one?.questions ?? []);
		own = (one?.questions ?? []).map(() => '');
		if (!one) dispatch('close');
	}
	onMount(() => {
		next();
		sheet?.focus?.();
		return sheetOpen(() => busy || dispatch('close'));
	});
	$: askOnCard.set(one?.kind === 'ask' ? one.key : '');
	onDestroy(() => askOnCard.set(''));

	async function press(option: ErrandOption | null) {
		if (!one || busy) return;
		if (option?.confirm && sure?.id !== option.id) {
			sure = option;
			return play('tap');
		}
		busy = true;
		trouble = '';
		const now = one;
		try {
			const done = await now.act(option?.id ?? '', said);
			coins = countErrand(now);
			play('win');
			buzz(30);
			dispatch('done', now);
			if (done.go) return leaveFor(done.go);
			result = done;
		} catch (error) {
			trouble = formatError(error, '没办成，请再点一次');
			play('no');
		} finally {
			busy = false;
		}
	}
	async function undo() {
		if (!result?.undo || busy) return;
		busy = true;
		try {
			await result.undo();
			undone = true;
			play('snap');
		} catch (error) {
			trouble = formatError(error, '没能撤销');
		} finally {
			busy = false;
		}
	}
	function pass() {
		if (one && !result) skipErrand(one);
		play('tap');
		if (more && left) next();
		else dispatch('close');
	}
	function rest() {
		restErrands();
		dispatch('close');
	}
	/** The game underneath hears no keys; Esc puts the card away, not the whole window. */
	function keyed(e: KeyboardEvent) {
		e.stopPropagation();
		if (e.key !== 'Escape' || busy) return;
		e.preventDefault();
		dispatch('close');
	}
	function leaveFor(href: string) {
		dispatch('close');
		$portGo?.(href);
	}
	function choose(index: number) {
		const held = picks[at] ?? [];
		picks[at] = asked.multi ? (held.includes(index) ? held.filter((n) => n !== index) : [...held, index]) : [index];
		play('tap');
	}
</script>

{#if one}
	<!-- svelte-ignore a11y-no-static-element-interactions -->
	<div class="g-veil errand" on:keydown={keyed} on:keyup|stopPropagation on:pointerdown|stopPropagation>
		<div class="g-sheet" role="group" aria-label="真事卡" tabindex="-1" bind:this={sheet} data-halo-errand={one.kind}>
			<div class="meter" data-halo-errand-meter>
				<span>今日顺手 {progress.doneToday}/{progress.goal}</span>
				<span>星币额剩 {progress.paidLeft}</span>
				{#if left > 0}<span>后续 {left} 件</span>{/if}
				{#if progress.bonusReady}
					<button
						type="button"
						class="bonus-btn"
						data-halo-errand-bonus
						on:click={takeDailyBonus}
					>
						领清场奖 +{ERRAND_DAILY_BONUS_COINS} 星币 · +1 星糖
					</button>
				{:else if bonusPaid || progress.bonusClaimed}
					<span class="bonus-done" data-halo-errand-bonus-done>✓ 清场奖已领</span>
				{/if}
			</div>
			{#if result}
				<img class="pic" src={artUrl(one.icon)} alt="" />
				<h3>{undone ? '撤回来了' : '办好了'}</h3>
				{#if !undone}<p role="status">{result.said}</p>{/if}
				{#if coins || boon}<p class="gain">{#if coins}<span><img src={artUrl('icon-coin')} alt="星币" />+{coins}</span>{/if}{#if boon}<span>{boon}</span>{/if}</p>{/if}
				<div class="g-acts">
					<button type="button" class="g-btn is-gold" on:click={() => dispatch('close')}>{back}</button>
					{#if more && left}<button type="button" class="g-btn" on:click={next}>再办一件（还有 {left}）</button>{/if}
					{#if result.undo && !undone}<button type="button" class="g-btn is-small" disabled={busy} on:click={undo} data-halo-errand-undo>撤销</button>{/if}
				</div>
			{:else}
				<div class="head"><img src={artUrl(one.icon)} alt="" /><div><small>{one.from}</small><b class="title" class:is-long={one.title.length > 60}>{one.title}</b></div></div>
				{#if one.detail}<p class="detail">{one.detail}</p>{/if}

				{#if one.pictures}
					<div class="pictures">{#each one.pictures as p (p.url)}<figure><img src={imageThumbUrl(p.url)} alt={p.label} /><figcaption>{p.label}</figcaption></figure>{/each}</div>
				{/if}

				{#if asked}
					<p class="ask">{#if questions.length > 1}<small>{at + 1} / {questions.length}</small>{/if}{asked.text}{#if asked.multi}<small>可多选</small>{/if}</p>
					<div class="answers">
						{#each asked.options as option, i}
							<button type="button" aria-pressed={picks[at]?.includes(i) ?? false} on:click={() => choose(i)}><b>{option.title}</b>{#if option.detail}<small>{option.detail}</small>{/if}</button>
						{/each}
					</div>
					<textarea rows="2" placeholder={asked.options.length ? '想说的都不在上面，就写在这里' : '写下你的回答'} bind:value={own[at]}></textarea>
				{:else if said}
					<p class="ask">就这样回它？</p>
					<pre>{said}</pre>
				{/if}

				{#if sure}<p class="sure" role="status">{sure.confirm}</p>{/if}
				{#if trouble}<p class="bad" role="alert">{trouble}</p>{/if}

				<div class="g-acts">
					{#if questions.length}
						{#if at > 0}<button type="button" class="g-btn" disabled={busy} on:click={() => at--}>上一步</button>{/if}
						{#if asked}<button type="button" class="g-btn is-gold" disabled={!answered} on:click={() => at++}>{at + 1 < questions.length ? '下一题' : '看一眼再发'}</button>
						{:else}<button type="button" class="g-btn is-gold" disabled={busy} on:click={() => press(null)} data-halo-errand-send>{busy ? '正在送…' : '发出去'}</button>{/if}
					{:else if sure}
						<button type="button" class="g-btn is-gold" disabled={busy} on:click={() => press(sure)} data-halo-errand-sure>{busy ? '正在办…' : '确定'}</button>
						<button type="button" class="g-btn" disabled={busy} on:click={() => (sure = null)}>再想想</button>
					{:else}
						{#each one.options as option (option.id)}
							<button type="button" class="g-btn" class:is-gold={option.tone === 'gold'} class:is-mint={option.tone === 'mint'} class:is-sky={option.tone === 'sky'} class:is-coral={option.tone === 'coral'} disabled={busy} on:click={() => press(option)} data-halo-errand-option={option.id}>{option.label}</button>
						{/each}
					{/if}
				</div>
				{#if one.options.length || questions.length}<p class="boon">办完给：{errandsPay($save) ? `${errandsPay($save)} 星币` : ''}{errandsPay($save) && boon ? '，' : ''}{boon || (errandsPay($save) ? '' : '今天的星币领满了，事照样能办')}</p>{/if}
				<div class="foot">
					{#if one.href}<button type="button" on:click={() => one?.href && leaveFor(one.href)} data-halo-errand-open>{one.hrefText ?? '打开看看'}</button>{/if}
					<button type="button" disabled={busy} on:click={pass} data-halo-errand-pass>跳过</button>
					<button type="button" disabled={busy} on:click={rest}>今天别再问</button>
				</div>
			{/if}
		</div>
	</div>
{/if}

<style>
	.errand {
		z-index: 24;
		user-select: text;
	}
	.errand .g-sheet {
		width: min(440px, 100%);
		text-align: left;
	}
	.errand .g-sheet:focus {
		outline: none;
	}
	.meter {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 8px;
		margin-bottom: 10px;
		padding: 5px 9px;
		border-radius: 10px;
		background: rgba(15, 23, 42, 0.06);
		color: var(--soft);
		font-size: 11.5px;
		font-weight: 700;
	}
	.bonus-btn {
		margin-left: auto;
		min-height: 26px;
		padding: 2px 9px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #ffe07d;
		color: var(--ink);
		font: inherit;
		font-size: 11.5px;
		font-weight: 800;
		cursor: pointer;
	}
	.bonus-done {
		margin-left: auto;
		color: #15803d;
		font-weight: 800;
	}
	.pic {
		display: block;
		width: 72px;
		margin: 0 auto;
	}
	.errand h3,
	.errand .pic ~ p {
		text-align: center;
	}
	.head {
		display: flex;
		align-items: flex-start;
		gap: 10px;
	}
	.head img {
		flex: none;
		width: 44px;
	}
	.head small {
		display: block;
		color: var(--soft);
		font-size: 12px;
		font-weight: 700;
	}
	.title {
		display: block;
		font-size: 16px;
		overflow-wrap: anywhere;
	}
	.title.is-long {
		font-size: 14px;
		font-weight: 650;
	}
	.errand .detail {
		margin: 8px 0 0;
		color: var(--soft);
		overflow-wrap: anywhere;
	}
	.pictures {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: 8px;
		margin-top: 10px;
	}
	figure {
		margin: 0;
	}
	figure img {
		width: 100%;
		aspect-ratio: 1;
		border: 3px solid var(--ink);
		border-radius: 12px;
		object-fit: cover;
	}
	figcaption {
		font-size: 12px;
		font-weight: 800;
		text-align: center;
	}
	.errand .ask {
		margin: 12px 0 8px;
		font-weight: 800;
		overflow-wrap: anywhere;
	}
	.ask small {
		margin: 0 6px 0 0;
		color: var(--soft);
	}
	.answers {
		display: grid;
		gap: 7px;
	}
	.answers button {
		padding: 8px 12px;
		border: 2px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.answers button[aria-pressed='true'] {
		background: #ffe9a8;
		box-shadow: inset 0 0 0 1px var(--ink);
	}
	.answers b,
	.answers small {
		display: block;
		overflow-wrap: anywhere;
	}
	.answers small {
		color: var(--soft);
	}
	textarea {
		box-sizing: border-box;
		width: 100%;
		margin-top: 8px;
		padding: 8px 10px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		font-size: 16px;
		resize: vertical;
	}
	pre {
		max-height: 32dvh;
		margin: 0;
		padding: 9px 11px;
		overflow: auto;
		border: 2px dashed var(--soft);
		border-radius: 12px;
		background: var(--paper);
		font: inherit;
		font-size: 13px;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.errand .sure {
		margin: 12px 0 0;
		padding: 8px 11px;
		border-radius: 12px;
		background: #ffe9a8;
		font-weight: 700;
		overflow-wrap: anywhere;
	}
	.errand .bad {
		margin: 10px 0 0;
		color: #b3261e;
		font-weight: 700;
		overflow-wrap: anywhere;
	}
	.g-acts {
		flex-wrap: wrap;
	}
	.errand .boon {
		margin: 9px 0 0;
		color: var(--soft);
		font-size: 12px;
		text-align: center;
	}
	.errand .gain {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 10px;
		font-weight: 800;
	}
	.gain span {
		display: inline-flex;
		align-items: center;
		gap: 4px;
	}
	.gain img {
		width: 22px;
	}
	.foot {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 2px 14px;
		margin-top: 8px;
	}
	.foot button {
		min-height: 36px;
		padding: 4px 6px;
		border: 0;
		background: none;
		color: var(--soft);
		font: inherit;
		font-size: 13px;
		font-weight: 700;
		text-decoration: underline;
		text-underline-offset: 3px;
		cursor: pointer;
	}
</style>
