<script lang="ts">
	// 先选边, under a 正反辩论: one says where one stands while it goes on, and once more when the
	// conclusion is there; who changed one's mind is remembered with it.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { keepDiscussionSide, type DiscussAsk, type DiscussSideNote } from '$lib/apis/discussions';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { WINNER } from '$lib/components/discuss/model';
	import { agreeWithJudgeOf, debateStanceStatsOf, SIDES, sideStep, sideWords, type Side } from './debate';
	import { marked, recent, SIDE_COINS, takePerk } from './perk';
	import { add, change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let ask: DiscussAsk;
	export let chatId: string;
	export let owner: string;
	export let note: DiscussSideNote | undefined = undefined;
	export let onNote: (note: DiscussSideNote) => void = () => {};

	let ready = false;
	let sending = false;
	let paid = 0;
	$: step = sideStep(ask, note);
	$: judge = ask.conclusion?.winner ? `主持人判${WINNER[ask.conclusion.winner]}` : '';
	$: agree = agreeWithJudgeOf(ask, note);
	$: stanceStats = debateStanceStatsOf($save);

	onMount(() => {
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	async function say(when: 'before' | 'after', side: Side, by?: string) {
		if (sending) return;
		sending = true;
		try {
			onNote(await keepDiscussionSide(localStorage.token, chatId, ask.id, when, side, by));
			if (when === 'after' && (by || side === note?.before)) settle(!!by);
		} catch (error) {
			const status = (error as { status?: number } | null)?.status;
			if (status === 409 && when === 'before') toast.info('结论已经出来了，这次就不选边了');
			else toast.error('没存上，再点一次');
		} finally {
			sending = false;
		}
	}
	/** once for each debate, whichever device it ends on */
	function settle(moved: boolean) {
		if (!recent((ask.endedAt ?? Date.now()) / 1000)) return;
		change((s) => {
			if (marked(s, 'side', ask.id)) return;
			add(s, 'side.n');
			if (moved) add(s, 'side.moved');
			paid = takePerk(s, 'side', ask.id, SIDE_COINS);
		});
		if (!paid) return;
		setMuted($save.pref.mute === true);
		play('coin');
		buzz(30);
	}
</script>

{#if step && ready}
	<section class="side" aria-label="你站哪边" aria-live="polite" data-halo-side={step}>
		<img class="art" src={artUrl(step === 'done' ? 'icon-cup' : 'icon-hand')} alt="" />
		<div class="what">
			{#if step === 'before'}
				<b>你先站哪边？</b><small>听完再选一次，看谁说动了你。不影响他们辩论</small>
			{:else if step === 'wait'}
				<b>听完再选一次</b><small>结论出来以前还能改</small>
			{:else if step === 'after'}
				<b>听完了，现在呢？</b><small>你开始时选的是{SIDES.find((one) => one.id === note?.before)?.label}</small>
			{:else if step === 'who'}
				<b>是谁说动了你？</b><small>你从{SIDES.find((one) => one.id === note?.before)?.label}变成了{SIDES.find((one) => one.id === note?.after)?.label}</small>
			{:else if note}
				<b>{sideWords(ask, note)}</b>
				{#if judge || agree}
					<small>
						{judge}{#if judge && agree} · {/if}{#if agree}<span data-halo-side-match>{agree}</span>{/if}
					</small>
				{/if}
				{#if stanceStats.total > 0}
					<small data-halo-side-persona>
						你的辩论风格：{stanceStats.persona}（累计 {stanceStats.total} 场 · 被说动 {stanceStats.moved} 次）
					</small>
				{/if}
			{/if}
		</div>
		{#if step === 'before' || step === 'wait' || step === 'after'}
			<div class="go">
				{#each SIDES as one (one.id)}
					<button
						type="button"
						disabled={sending}
						aria-pressed={step === 'wait' ? note?.before === one.id : undefined}
						on:click={() => say(step === 'after' ? 'after' : 'before', one.id)}
						data-halo-side-pick={one.id}>{one.label}</button
					>
				{/each}
			</div>
		{:else if step === 'who' && note?.after}
			{@const after = note.after}
			<div class="go">
				{#each ask.seats as seat (seat.id)}
					<button type="button" disabled={sending} on:click={() => say('after', after, seat.id)} data-halo-side-by={seat.id}>{seat.label}{seat.role && !seat.label.includes(seat.role) ? ` · ${seat.role}` : ''}</button>
				{/each}
				<button type="button" disabled={sending} on:click={() => say('after', after, 'none')} data-halo-side-by="none">都不是</button>
			</div>
		{/if}
		{#if paid}<span class="coins"><img src={artUrl('icon-coin')} alt="星币" />+{paid}</span>{/if}
		{#if step === 'done'}
			<button
				type="button"
				class="taste-btn"
				data-halo-side-open-taste
				title="进星港我的眼光看你的辩论风格与判断档案"
				on:click={() => void launch('taste')}
			>
				我的眼光 ›
			</button>
		{/if}
	</section>
{/if}

<style>
	.side {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 10px;
		padding: 9px 14px 10px 10px;
		border-radius: 16px;
		background: var(--surface-base);
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
	}
	:global(.dark) .side {
		background: var(--surface-raised);
	}
	.art {
		flex: none;
		width: 40px;
		height: 40px;
		object-fit: contain;
	}
	.what {
		flex: 1 1 12rem;
		min-width: 0;
	}
	b,
	small {
		display: block;
		overflow-wrap: anywhere;
		line-height: 1.45;
	}
	b {
		font-size: 13.5px;
		font-weight: 650;
	}
	small {
		color: var(--color-gray-500);
		font-size: 12px;
	}
	.go {
		display: flex;
		flex: 0 1 auto;
		flex-wrap: wrap;
		gap: 7px;
	}
	.go button {
		min-height: 40px;
		padding: 0 14px;
		border-radius: 12px;
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
		font-size: 13px;
		font-weight: 650;
		touch-action: manipulation;
	}
	.taste-btn {
		flex: none;
		min-height: 34px;
		padding: 0 10px;
		border-radius: 10px;
		background: rgba(120, 110, 150, 0.14);
		color: inherit;
		font-size: 12px;
		font-weight: 700;
		cursor: pointer;
	}
	.taste-btn:hover {
		background: rgba(120, 110, 150, 0.24);
	}
	.go button[aria-pressed='true'] {
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
	}
	.go button:disabled {
		opacity: 0.6;
	}
	@media (max-width: 560px) {
		.go {
			flex: 1 1 100%;
		}
		.go button {
			flex: 1 1 auto;
		}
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
</style>
