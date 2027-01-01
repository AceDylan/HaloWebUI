<script lang="ts">
	// 多模型讨论 · 金句捕手战况与验真卡 (DiscussRoom.svelte):
	// Shows the 1-3 arguments the user pinned while seats were speaking, checks which ones were
	// adopted once the moderator writes the conclusion, settles a daily-capped coin reward, and lets
	// the user load unadopted points straight into the follow-up input (never auto-sends).
	import { onMount } from 'svelte';
	import { artUrl } from './art';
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

{#if ready && quotes.length > 0}
	<section class="qc-card not-prose halo-own-size" aria-label="金句捕手" data-halo-quote-catch={askId}>
		<header class="qc-head">
			<img class="qc-icon" src={artUrl('icon-star')} alt="" />
			<div class="qc-title">
				<b>金句捕手</b>
				{#if concluded}
					<span class="qc-stat" data-halo-quote-result>
						押了 {quotes.length} 条，主持人采纳 <b>{hits}</b> 条
					</span>
				{:else}
					<span class="qc-stat">已押 {quotes.length}/{MAX_CAUGHT_QUOTES} 条观点，等结论出炉自动验真</span>
				{/if}
			</div>

			{#if concluded}
				{#if rewarded}
					<span class="qc-done" role="status" data-halo-quote-done>
						✓ 已验真{#if paid}<em>+{paid} 星币</em>{/if}
					</span>
				{:else if owner}
					<button type="button" class="qc-claim" data-halo-quote-claim on:click={settle}>
						验真领星币
					</button>
				{/if}
			{/if}
		</header>

		<ul class="qc-list">
			{#each quotes as q (q.turnId)}
				{@const match = results.find((r) => r.turnId === q.turnId)}
				<li class="qc-item" data-adopted={match ? (match.adopted ? 'yes' : 'no') : 'wait'} data-halo-quote-item={q.turnId}>
					<div class="qc-item-head">
						<span class="qc-seat">{q.seatLabel} · 第 {q.round} 轮</span>
						{#if match}
							<span class="qc-tag {match.adopted ? 'is-hit' : 'is-miss'}">
								{match.adopted ? '✅ 已采纳进结论' : '🫧 结论未提及'}
							</span>
						{:else if onRemove}
							<button
								type="button"
								class="qc-del"
								aria-label={`取消押 ${q.seatLabel} 的金句`}
								on:click={() => onRemove?.(q.turnId)}>取消</button
							>
						{/if}
					</div>
					<p class="qc-snip">「{q.snippet}」</p>
					{#if match?.adopted && match.matchedTerms.length}
						<small class="qc-terms">命中关键词：{match.matchedTerms.join(' · ')}</small>
					{/if}
				</li>
			{/each}
		</ul>

		{#if missedPrompt && onFollowup}
			<footer class="qc-foot">
				<button
					type="button"
					class="qc-follow"
					data-halo-quote-followup
					on:click={() => onFollowup?.(missedPrompt)}
				>
					把未采纳观点填入追问框 →
				</button>
			</footer>
		{/if}
	</section>
{/if}

<style>
	.qc-card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		border-radius: 14px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.85), rgba(245, 243, 255, 0.85));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 12px;
	}
	:global(.dark) .qc-card {
		background: linear-gradient(135deg, rgba(139, 92, 246, 0.14), rgba(250, 204, 21, 0.08));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.11);
	}
	.qc-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.qc-icon {
		width: 24px;
		height: 24px;
		flex: none;
		object-fit: contain;
	}
	.qc-title {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 6px;
		flex: 1;
		min-width: 160px;
	}
	.qc-title b {
		font-size: 13px;
		font-weight: 800;
	}
	.qc-stat {
		font-size: 11.5px;
		color: var(--color-gray-600, #4b5563);
	}
	:global(.dark) .qc-stat {
		color: var(--color-gray-300, #d1d5db);
	}
	.qc-claim {
		min-height: 30px;
		padding: 2px 11px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 800;
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	.qc-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 700;
		color: #0f766e;
	}
	:global(.dark) .qc-done {
		color: #5eead4;
	}
	.qc-done em {
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-style: normal;
		font-size: 11px;
		font-weight: 800;
	}
	.qc-list {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
		gap: 6px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.qc-item {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 7px 9px;
		border-radius: 10px;
		background: rgba(255, 255, 255, 0.72);
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.1);
	}
	:global(.dark) .qc-item {
		background: rgba(17, 24, 39, 0.45);
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
	}
	.qc-item-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
	}
	.qc-seat {
		font-size: 11px;
		font-weight: 750;
		color: #6d28d9;
	}
	:global(.dark) .qc-seat {
		color: #c4b5fd;
	}
	.qc-tag {
		padding: 1px 6px;
		border-radius: 999px;
		font-size: 10.5px;
		font-weight: 750;
	}
	.qc-tag.is-hit {
		background: rgba(16, 185, 129, 0.16);
		color: #047857;
	}
	:global(.dark) .qc-tag.is-hit {
		color: #6ee7b7;
	}
	.qc-tag.is-miss {
		background: rgba(120, 130, 160, 0.15);
		color: var(--color-gray-600, #4b5563);
	}
	:global(.dark) .qc-tag.is-miss {
		color: var(--color-gray-300, #d1d5db);
	}
	.qc-del {
		font-size: 11px;
		color: var(--color-gray-500, #6b7280);
	}
	.qc-snip {
		margin: 0;
		font-size: 11.5px;
		line-height: 1.45;
	}
	.qc-terms {
		font-size: 10.5px;
		color: var(--color-gray-500, #6b7280);
	}
	.qc-foot {
		display: flex;
		justify-content: flex-end;
	}
	.qc-follow {
		min-height: 30px;
		padding: 2px 11px;
		border-radius: 999px;
		background: rgba(124, 58, 237, 0.14);
		color: #5b21b6;
		font-size: 11.5px;
		font-weight: 750;
	}
	:global(.dark) .qc-follow {
		color: #ddd6fe;
	}
</style>
