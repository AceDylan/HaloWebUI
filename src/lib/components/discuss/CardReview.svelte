<script lang="ts">
	// 举牌 looked back on: what one doubted, beside what its speaker said next, and whether what one
	// liked made it into the conclusion. The verdict is kept on
	// this device; with 游戏点缀 on, going through all of them brings a few coins once.
	import { onMount } from 'svelte';
	import type { DiscussAsk } from '$lib/apis/discussions';
	import { artUrl } from '$lib/components/orbit/art';
	import { playOn } from '$lib/components/orbit/on';
	import { CARD_COINS, marked, recent, takePerk } from '$lib/components/orbit/perk';
	import { change, closeSave, openSave, save } from '$lib/components/orbit/save';
	import { buildUnadoptedFollowup, countQuotes, evaluateCaughtQuotes, type CaughtQuote } from '$lib/components/orbit/quote-catch';
	import { buzz, play, setMuted } from '$lib/components/orbit/sfx';
	import ReportMarkdown from '$lib/components/teams/ReportMarkdown.svelte';
	import { CARDS, cardPairs, judge, verdictsOf, type Verdict } from './cards';
	import { linkCitations } from './model';

	export let ask: DiscussAsk;
	export let owner: string;
	/** 说得好: kept by the play layer, so none without it */
	export let quotes: CaughtQuote[] = [];
	export let onFollowup: (text: string) => void = () => {};

	let open = false;
	let paid = 0;
	$: pairs = cardPairs(ask);
	let verdicts: Record<string, Verdict> = {};
	$: verdicts = verdictsOf(ask.id);
	$: left = pairs.filter((pair) => !verdicts[pair.key]).length;
	$: found = evaluateCaughtQuotes(quotes, ask.conclusion?.content ?? '');
	$: kept = found.filter((one) => one.adopted).length;
	$: missed = buildUnadoptedFollowup(quotes, found);
	$: sources = ask.research?.status === 'done' ? ask.research.sources : [];

	const say = (key: string, verdict: Verdict) => {
		const settled = left === 0;
		judge(ask.id, key, verdict);
		verdicts = { ...verdicts, [key]: verdict };
		if (settled || pairs.some((pair) => !verdicts[pair.key])) return;
		settle();
	};
	/** Everything gone through: once for a question, and not for one of long ago. */
	const settle = () => {
		if (!$playOn || !owner || !recent((ask.endedAt ?? 0) / 1000)) return;
		void openSave(owner).finally(() => {
			change((s) => {
				if (marked(s, 'card', ask.id)) return;
				paid = takePerk(s, 'card', ask.id, CARD_COINS);
				countQuotes(s, found);
			});
			if (paid) {
				setMuted($save.pref.mute === true);
				play('coin');
				buzz(30);
			}
			closeSave(owner);
		});
	};
	const look = () => {
		open = !open;
		if (open && !pairs.length && quotes.length) settle();
	};
	const label = (card: string | undefined) => CARDS.find((one) => one.card === card)?.label ?? '';

	onMount(() => {
		verdicts = verdictsOf(ask.id);
	});
</script>

{#if pairs.length || quotes.length}
	<section class="cards" data-discuss-cards>
		<button type="button" class="head" aria-expanded={open} on:click={look}>
			{#if $playOn}<img src={artUrl('icon-hand')} alt="" />{/if}
			<b>你举了 {pairs.length + quotes.length} 次牌</b>
			<small>{left ? '看看后来怎么回应的' : [pairs.length ? `${pairs.filter((pair) => verdicts[pair.key] === 'yes').length} 次说服你了` : '', quotes.length ? `${kept} 条说得好的，结论里有相近的说法` : ''].filter(Boolean).join(' · ')}</small>
			{#if paid}<span class="coins"><img src={artUrl('icon-coin')} alt="星币" />+{paid}</span>{/if}
			<i aria-hidden="true">{open ? '▴' : '▾'}</i>
		</button>
		{#if open}
			{#each pairs as pair (pair.key)}
				<div class="pair" data-discuss-card-pair={pair.key}>
					<div class="two">
						<div class="side">
							<h4>{pair.who} 第 {pair.turn.round} 轮 · 你说「{label(pair.note.card)}」</h4>
							<div class="said"><ReportMarkdown id="dcq-{pair.turn.id}-{pair.note.card}" content={linkCitations(pair.turn.content, sources)} /></div>
						</div>
						<div class="side">
							{#if pair.reply}
								<h4>它在第 {pair.reply.round} 轮的回应</h4>
								<div class="said"><ReportMarkdown id="dcr-{pair.turn.id}-{pair.note.card}" content={linkCitations(pair.reply.content, sources)} /></div>
							{:else if pair.last}
								<h4>那是最后一轮</h4>
								<p>参与者没有机会再说，主持人在上面的结论里回应。</p>
							{:else}
								<h4>它后面没有再发言</h4>
								<p>可能中途出错或被停止了，可以在下面追问。</p>
							{/if}
						</div>
					</div>
					<div class="say">
						<button type="button" aria-pressed={verdicts[pair.key] === 'yes'} on:click={() => say(pair.key, 'yes')}>说服我了</button>
						<button type="button" aria-pressed={verdicts[pair.key] === 'no'} on:click={() => say(pair.key, 'no')}>还是没有</button>
					</div>
				</div>
			{/each}
			{#each quotes as quote (quote.turnId)}
				{@const match = found.find((one) => one.turnId === quote.turnId)}
				<div class="pair" data-discuss-quote={quote.turnId}>
					<h4>{quote.seatLabel} 第 {quote.round} 轮 · 你说「说得好」 · {match?.adopted ? '结论里有相近的说法' : '结论里没找到'}</h4>
					<p class="snip">「{quote.snippet}」</p>
					{#if match?.adopted && match.matchedTerms.length}<small>按这几个词对上的：{match.matchedTerms.join(' · ')}</small>{/if}
				</div>
			{/each}
			{#if missed}
				<div class="pair"><button type="button" class="ask" on:click={() => onFollowup(missed)}>拿没写进去的去追问</button></div>
			{/if}
		{/if}
	</section>
{/if}

<style>
	.cards {
		container-type: inline-size;
		border-radius: 16px;
		background: var(--surface-base);
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
	}
	:global(.dark) .cards {
		background: var(--surface-raised);
	}
	.head {
		display: flex;
		width: 100%;
		min-height: 48px;
		align-items: center;
		gap: 8px;
		padding: 6px 14px;
		text-align: left;
	}
	.head img {
		flex: none;
		width: 28px;
		height: 28px;
		object-fit: contain;
	}
	.head b {
		flex: none;
		font-size: 13.5px;
		font-weight: 650;
	}
	.head small {
		min-width: 0;
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.head i {
		color: var(--color-gray-500);
		font-style: normal;
	}
	small,
	p {
		color: var(--color-gray-500);
		font-size: 12px;
		line-height: 1.5;
	}
	.coins {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 2px;
		font-size: 13.5px;
		font-weight: 700;
	}
	.coins img {
		width: 22px;
		height: 22px;
	}
	.pair {
		padding: 12px 14px 14px;
		border-top: 1px solid var(--surface-border);
	}
	.two {
		display: grid;
		gap: 12px;
	}
	.side {
		min-width: 0;
	}
	h4 {
		margin: 0 0 4px;
		font-size: 12.5px;
		font-weight: 650;
		line-height: 1.45;
	}
	.said {
		max-height: 15rem;
		overflow-y: auto;
		padding-right: 4px;
		font-size: 13px;
	}
	.snip {
		margin: 0;
		font-size: 13px;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	.ask {
		min-height: 40px;
		padding: 0 14px;
		border-radius: 12px;
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
		font-size: 13px;
		font-weight: 600;
	}
	.say {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 8px;
		margin-top: 12px;
	}
	.say button {
		min-height: 44px;
		border-radius: 12px;
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
		font-size: 13.5px;
		font-weight: 650;
		touch-action: manipulation;
	}
	.say button[aria-pressed='true'] {
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
	}
	@container (min-width: 600px) {
		.two {
			grid-template-columns: 1fr 1fr;
		}
		.say {
			max-width: 22rem;
		}
	}
</style>
