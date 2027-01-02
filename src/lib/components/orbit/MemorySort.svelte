<script lang="ts">
	// 记忆盘点: a hand of five of what it keeps about one, the longest untouched first. Still true, out of
	// date, or so important that it goes along every time; the wording can be put right on the card.
	// Nothing happens before the whole hand is confirmed, with what will go named once more.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { deleteMemoryById, setMemoryPinned, updateMemoryById } from '$lib/apis/memories';
	import { artUrl } from './art';
	import { launch } from './launch';
	import {
		agedMemories,
		agoText,
		claimMemoryClearBonus,
		countSorted,
		HAND,
		MAX_PINNED,
		memoryHealthOf,
		noteStill,
		type MemoryLike,
		type MemoryVerdict
	} from './memory-sort';
	import { offPlays } from './off';
	import { MEMORY_COINS, takePerk } from './perk';
	import PlayOff from './PlayOff.svelte';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let owner: string;
	export let memories: MemoryLike[] = [];
	/** something was changed or went: the list beside it is read again */
	export let onChanged: () => void = () => {};

	let ready = false;
	let hand: MemoryLike[] = [];
	let verdicts: Record<string, MemoryVerdict> = {};
	let words: Record<string, string> = {};
	let editing = '';
	let checking = false;
	let busy = false;
	let said = '';

	onMount(() => {
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});
	$: aged = ready && $save ? agedMemories(memories) : [];
	$: health = ready && $save ? memoryHealthOf(memories, aged.length, $save) : null;
	$: pinned = memories.filter((one) => one.pinned).length + Object.values(verdicts).filter((v) => v === 'pin').length;
	$: dropping = hand.filter((one) => verdicts[one.id] === 'old');
	$: judged = Object.keys(verdicts).length;
	$: unjudged = hand.length - judged;

	function keepRest() {
		const next = { ...verdicts };
		for (const one of hand) if (!next[one.id]) next[one.id] = 'keep';
		verdicts = next;
		checking = false;
		buzz(10);
	}

	function deal() {
		hand = aged.slice(0, HAND);
		verdicts = {};
		words = Object.fromEntries(hand.map((one) => [one.id, one.content]));
		editing = '';
		checking = false;
		said = '';
	}
	function judge(id: string, verdict: MemoryVerdict) {
		if (verdicts[id] === verdict) {
			delete verdicts[id];
			verdicts = verdicts;
		} else verdicts = { ...verdicts, [id]: verdict };
		checking = false;
		buzz(10);
	}
	/** reworded by hand: that says it is still true */
	const reworded = (one: MemoryLike) => !!words[one.id]?.trim() && words[one.id].trim() !== one.content.trim();

	async function confirm() {
		if (busy || !judged) return;
		if (dropping.length && !checking) return void (checking = true);
		busy = true;
		const token = localStorage.token;
		const kept: string[] = [];
		const failed: string[] = [];
		const done = { keep: 0, old: 0, pin: 0 };
		for (const one of hand) {
			const verdict = verdicts[one.id];
			if (!verdict) continue;
			try {
				if (verdict === 'old') await deleteMemoryById(token, one.id);
				else {
					if (reworded(one)) await updateMemoryById(token, one.id, words[one.id].trim());
					if (verdict === 'pin') await setMemoryPinned(token, one.id, true);
					kept.push(one.id);
				}
				done[verdict]++;
			} catch {
				failed.push(one.id);
			}
		}
		const sorted = done.keep + done.old + done.pin;
		let coins = 0;
		let clearBonus = 0;
		if (sorted) {
			noteStill(kept);
			const droppedSet = new Set(hand.filter((one) => verdicts[one.id] === 'old' && !failed.includes(one.id)).map((one) => one.id));
			const allCleared = failed.length === 0 && agedMemories(memories.filter((one) => !droppedSet.has(one.id))).length === 0;
			change((s) => {
				countSorted(s, done.keep, done.old, done.pin);
				coins = takePerk(s, 'memory', hand.map((one) => one.id).join(), MEMORY_COINS);
				if (allCleared) clearBonus = claimMemoryClearBonus(s);
			});
			setMuted($save.pref.mute === true);
			play(coins || clearBonus ? 'coin' : 'snap');
		}
		said = [
			done.keep && `${done.keep} 条还对`,
			done.pin && `${done.pin} 条置顶`,
			done.old && `${done.old} 条删掉了`,
			failed.length && `${failed.length} 条没办成，还留在手里`
		].filter(Boolean).join('，') + (coins ? `，+${coins} 星币` : '') + (clearBonus ? `，积压清零额外 +${clearBonus} 星币` : '');
		hand = hand.filter((one) => failed.includes(one.id));
		verdicts = Object.fromEntries(Object.entries(verdicts).filter(([id]) => failed.includes(id)));
		checking = false;
		busy = false;
		onChanged();
	}
</script>

{#if ready && !$offPlays.has('memory-sort') && (hand.length || aged.length || said)}
	<section class="plb not-prose halo-own-size" aria-label="记忆盘点" data-halo-memory-sort>
		<div class="plb-head">
			<img class="plb-icon" src={artUrl('icon-chest')} alt="" />
			<div class="plb-text">
				<div class="plb-line">
					<b>记忆盘点</b>
					{#if health}
						<span class="plb-tag" data-halo-ms-health={health.status}>
							{health.label} · 新鲜 {health.freshPct}% · 置顶 {health.pinned}/{health.maxPinned}
						</span>
					{/if}
				</div>
				<small role="status">{said || (hand.length ? '它记着的这几条，现在还对吗？' : `有 ${aged.length} 条很久没动过了，一次看 ${Math.min(HAND, aged.length)} 条`)}</small>
			</div>
			{#if !hand.length && aged.length}<button type="button" class="plb-btn is-gold" on:click={deal} data-halo-ms-deal>{said ? '再来一手' : '发一手'}</button>{/if}
			<button type="button" class="plb-btn" data-halo-ms-open-port title="去星港大厅和指挥台" on:click={() => void launch('port')}>星港 ›</button>
			<PlayOff id="memory-sort" />
		</div>
		{#each hand as one (one.id)}
			<div class="plb-item ms-card" data-verdict={verdicts[one.id] ?? ''}>
				<div class="plb-grow">
					{#if editing === one.id}
						<textarea rows="2" maxlength="500" aria-label="改这条记忆" bind:value={words[one.id]}></textarea>
					{:else}
						<span class="ms-words">{words[one.id]}</span>
					{/if}
					<small class="plb-note">{agoText(one)}{reworded(one) ? ' · 改过字' : ''}</small>
				</div>
				<div class="plb-row">
					<button type="button" class="plb-btn" aria-pressed={verdicts[one.id] === 'keep'} class:is-main={verdicts[one.id] === 'keep'} disabled={busy} on:click={() => judge(one.id, 'keep')}>还对</button>
					<button type="button" class="plb-btn" aria-pressed={verdicts[one.id] === 'old'} class:is-main={verdicts[one.id] === 'old'} disabled={busy} on:click={() => judge(one.id, 'old')}>过时了</button>
					<button type="button" class="plb-btn" aria-pressed={verdicts[one.id] === 'pin'} class:is-main={verdicts[one.id] === 'pin'} disabled={busy || (pinned >= MAX_PINNED && verdicts[one.id] !== 'pin')} title={`置顶的每次对话都会带上，最多 ${MAX_PINNED} 条`} on:click={() => judge(one.id, 'pin')}>很重要</button>
					<button type="button" class="plb-btn is-link" disabled={busy} on:click={() => { if (editing === one.id) { editing = ''; if (reworded(one) && !verdicts[one.id]) judge(one.id, 'keep'); } else editing = one.id; }}>{editing === one.id ? '改好了' : '改几个字'}</button>
				</div>
			</div>
		{/each}
		{#if checking}<p class="ms-sure" role="status">要删的 {dropping.length} 条删了就找不回来：{dropping.map((one) => `「${one.content.length > 24 ? `${one.content.slice(0, 24)}…` : one.content}」`).join('、')}</p>{/if}
		{#if hand.length}
			<div class="plb-row">
				<button type="button" class="plb-btn is-gold" disabled={!judged || busy} on:click={confirm} data-halo-ms-confirm>{busy ? '正在办…' : checking ? `确定，删掉 ${dropping.length} 条` : `这一手看完了（${judged}/${hand.length}）`}</button>
				{#if !checking && unjudged > 0}<button type="button" class="plb-btn" disabled={busy} on:click={keepRest} data-halo-ms-keep-rest>其余都还对</button>{/if}
				{#if checking}<button type="button" class="plb-btn" on:click={() => (checking = false)}>再看看</button>
				{:else}<button type="button" class="plb-btn is-link" disabled={busy} on:click={() => (hand = [])}>先放着</button>{/if}
			</div>
		{/if}
	</section>
{/if}

<style>
	.ms-card[data-verdict='old'] .ms-words {
		text-decoration: line-through;
		opacity: 0.6;
	}
	.ms-words {
		display: block;
		overflow-wrap: anywhere;
	}
	textarea {
		box-sizing: border-box;
		width: 100%;
		padding: 6px 9px;
		border: 1px solid currentColor;
		border-radius: 9px;
		background: transparent;
		color: inherit;
		font: inherit;
		font-size: 16px;
	}
	.ms-sure {
		margin: 6px 0 0;
		font-weight: 600;
		overflow-wrap: anywhere;
	}
</style>
