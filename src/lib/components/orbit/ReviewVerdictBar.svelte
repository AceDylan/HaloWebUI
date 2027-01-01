<script lang="ts">
	// 交叉复核船员挑刺战绩条: appears below a cross-review report when 游戏点缀 is on.
	// One-tap light rating (抓到硬伤 / 补充到位 / 过度挑刺) -> recorded in orbit_state -> Taste.svelte.
	import { onMount } from 'svelte';
	import { artUrl } from './art';
	import { crew } from './orbit';
	import {
		recordReviewVerdict,
		reviewRated,
		reviewStatsOf,
		type CrossReviewInfo,
		type ReviewVerdict
	} from './review-score';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let runId: string;
	export let info: CrossReviewInfo;
	export let owner = '';

	const OPTIONS: Array<{ key: ReviewVerdict; label: string; hint: string }> = [
		{ key: 'hit', label: '🎯 抓到硬伤', hint: '真的找出了遗漏或错误' },
		{ key: 'plus', label: '✨ 补充到位', hint: '补充了有价值的视角' },
		{ key: 'nit', label: '🤏 过度挑刺', hint: '偏吹毛求疵，不太关键' }
	];

	let ready = false;
	let picked: ReviewVerdict | null = null;
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: rated = reviewRated($save, runId);
	$: reviewerName = crew[info.reviewerWho]?.name ?? '船员';
	$: authorName = info.authorWho >= 0 ? crew[info.authorWho]?.name : '';
	$: stat = reviewStatsOf($save).find((r) => r.who === info.reviewerWho);

	function rate(verdict: ReviewVerdict) {
		if (rated || !ready || !owner) return;
		picked = verdict;
		change((s) => {
			paid = recordReviewVerdict(s, runId, info, verdict);
		});
		setMuted($save.pref.mute === true);
		play(paid ? 'coin' : 'snap');
		buzz(20);
	}
</script>

{#if ready}
	<div class="xrev not-prose halo-own-size" data-halo-review-verdict={runId}>
		<img class="face" src={artUrl(`face-${info.reviewerWho}`)} alt="" />
		{#if rated}
			<div class="done" role="status" data-halo-review-done>
				<b>
					{reviewerName} 复核战绩已记档{#if picked}（{OPTIONS.find((o) => o.key === picked)?.label}）{/if}
					{#if paid}<em>+{paid} 星币</em>{/if}
				</b>
				{#if stat}
					<small>累计复核 {stat.reviewed} 次 · 抓硬伤 {stat.hit} · 补充到位 {stat.plus} · 挑刺 {stat.nit}</small>
				{/if}
			</div>
		{:else}
			<div class="ask">
				<span>
					<b>{reviewerName}</b>{authorName ? ` 复核 ${authorName}` : ' 这次复核'}表现如何？
				</span>
				<div class="btns" role="group" aria-label="评价本次交叉复核">
					{#each OPTIONS as opt (opt.key)}
						<button
							type="button"
							title={opt.hint}
							data-halo-review-pick={opt.key}
							on:click={() => rate(opt.key)}
						>
							{opt.label}
						</button>
					{/each}
				</div>
			</div>
		{/if}
	</div>
{/if}

<style>
	.xrev {
		display: flex;
		align-items: center;
		gap: 8px;
		width: fit-content;
		max-width: 100%;
		margin: 6px 0 4px;
		padding: 6px 10px;
		border-radius: 14px;
		background: var(--surface-base);
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
		font-size: 12px;
	}
	:global(.dark) .xrev {
		background: var(--surface-raised);
	}
	.face {
		width: 30px;
		height: 30px;
		flex: none;
		border-radius: 50%;
		object-fit: cover;
	}
	.ask,
	.done {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
		min-width: 0;
	}
	.done {
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
	}
	.done b {
		font-weight: 700;
	}
	.done em {
		margin-left: 4px;
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 11px;
		font-style: normal;
		font-weight: 800;
	}
	.done small {
		color: var(--color-gray-500);
		font-size: 11px;
	}
	.btns {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}
	.btns button {
		min-height: 32px;
		padding: 2px 10px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.12);
		font-size: 11.5px;
		font-weight: 650;
		transition: background 0.15s ease;
	}
	.btns button:hover {
		background: rgba(255, 200, 61, 0.28);
	}
</style>
