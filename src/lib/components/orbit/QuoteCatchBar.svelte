<script lang="ts">
	// 多模型讨论 · 金句捕手战况与验真卡 (DiscussRoom.svelte):
	// Shows the 1-3 arguments the user pinned while seats were speaking, checks which ones were
	// adopted once the moderator writes the conclusion, settles a daily-capped coin reward, and lets
	// the user load unadopted points straight into the follow-up input (never auto-sends).
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { artUrl } from './art';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		buildUnadoptedFollowup,
		claimQuoteReward,
		evaluateCaughtQuotes,
		MAX_CAUGHT_QUOTES,
		quoteRewarded,
		type CaughtQuote
	} from './quote-catch';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let askId: string;
	export let quotes: CaughtQuote[] = [];
	export let concluded = false;
	export let conclusionText = '';
	export let owner = '';
	export let onRemove: ((turnId: string) => void) | undefined = undefined;
	export let onFollowup: ((prompt: string) => void) | undefined = undefined;

	let ready = false;
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: results = concluded ? evaluateCaughtQuotes(quotes, conclusionText) : [];
	$: hits = results.filter((r) => r.adopted).length;
	$: missedPrompt = concluded ? buildUnadoptedFollowup(quotes, results) : '';
	$: rewarded = quoteRewarded($save, askId);

	function settle() {
		if (!concluded || !quotes.length || rewarded || !owner) return;
		let earned = 0;
		change((s) => {
			earned = claimQuoteReward(s, askId, quotes, results);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'snap');
		buzz(20);
	}
</script>

{#if ready && quotes.length > 0 && !$offPlays.has('quote-catch')}
	<section class="plb not-prose halo-own-size" aria-label="金句捕手" data-halo-quote-catch={askId}>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('icon-star')} alt="" />
			<div class="plb-text">
				<b>金句捕手</b>
				{#if concluded}
					<span class="plb-note" data-halo-quote-result>
						押了 {quotes.length} 条，<b>{hits}</b> 条在结论里有相近的说法
					</span>
				{:else}
					<span class="plb-note">已押 {quotes.length}/{MAX_CAUGHT_QUOTES} 条观点，等结论出炉自动验真</span>
				{/if}
			</div>

			{#if concluded}
				{#if rewarded}
					<span class="plb-done" role="status" data-halo-quote-done>
						✓ 已验真{#if paid}<em>+{paid} 星币</em>{/if}
					</span>
				{:else if owner}
					<button type="button" class="plb-btn is-gold" data-halo-quote-claim on:click={settle}>
						验真领星币
					</button>
				{/if}
			{/if}
			<PlayOff id="quote-catch" />
		</header>

		<ul class="plb-list">
			{#each quotes as q (q.turnId)}
				{@const match = results.find((r) => r.turnId === q.turnId)}
				<li class="plb-item qc" data-adopted={match ? (match.adopted ? 'yes' : 'no') : 'wait'} data-halo-quote-item={q.turnId}>
					<div class="plb-line">
						<span class="plb-grow">{q.seatLabel} · 第 {q.round} 轮</span>
						{#if match}
							<span class="plb-tag {match.adopted ? 'is-good' : 'is-miss'}">
								{match.adopted ? '结论里有相近的说法' : '结论里没找到'}
							</span>
						{:else if onRemove}
							<button
								type="button"
								class="plb-btn is-link"
								aria-label={`取消押 ${q.seatLabel} 的金句`}
								on:click={() => onRemove?.(q.turnId)}>取消</button
							>
						{/if}
					</div>
					<p class="qc-snip">「{q.snippet}」</p>
					{#if match?.adopted && match.matchedTerms.length}
						<small class="plb-note">按这几个词对上的：{match.matchedTerms.join(' · ')}</small>
					{/if}
				</li>
			{/each}
		</ul>

		{#if missedPrompt && onFollowup}
			<footer class="plb-row">
				<button
					type="button"
					class="plb-btn"
					data-halo-quote-followup
					on:click={() => onFollowup?.(missedPrompt)}
				>
					拿没找到的去追问 →
				</button>
			</footer>
		{/if}
	</section>
{/if}

<style>
	.plb-line {
		flex: 1 0 100%;
	}
	.qc-snip {
		flex: 1 0 100%;
		margin: 0;
	}
</style>
