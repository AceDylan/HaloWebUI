<script lang="ts">
	// 交叉复核船员挑刺战绩条: appears below a cross-review report when 游戏点缀 is on.
	// One-tap light rating (抓到硬伤 / 补充到位 / 过度挑刺) -> recorded in orbit_state -> Taste.svelte.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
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
		{ key: 'hit', label: '抓到硬伤', hint: '真的找出了遗漏或错误' },
		{ key: 'plus', label: '补充到位', hint: '补充了有价值的视角' },
		{ key: 'nit', label: '过度挑刺', hint: '偏吹毛求疵，不太关键' }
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

{#if ready && !$offPlays.has('xrev')}
	<div class="plb is-row not-prose halo-own-size" data-halo-review-verdict={runId}>
		<img class="plb-icon" src={artUrl(`face-${info.reviewerWho}`)} alt="" />
		{#if rated}
			<div class="plb-grow" role="status" data-halo-review-done>
				<b>
					{reviewerName} 复核战绩已记档{#if picked}（{OPTIONS.find((o) => o.key === picked)?.label}）{/if}
					{#if paid}<em class="plb-coin">+{paid} 星币</em>{/if}
				</b>
				{#if stat}
					<small>累计复核 {stat.reviewed} 次 · 抓硬伤 {stat.hit} · 补充到位 {stat.plus} · 挑刺 {stat.nit}</small>
				{/if}
			</div>
			<button type="button" class="plb-btn" data-halo-review-taste on:click={() => void launch('taste')}>
				看战绩榜 ›
			</button>
		{:else}
			<div class="plb-row ask">
				<span>
					<b>{reviewerName}</b>{authorName ? ` 复核 ${authorName}` : ' 这次复核'}表现如何？
				</span>
				<div class="plb-row" role="group" aria-label="评价本次交叉复核">
					{#each OPTIONS as opt (opt.key)}
						<button
							type="button"
							class="plb-pick"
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
		<PlayOff id="xrev" />
	</div>
{/if}

<style>
	.ask {
		flex: 1;
		justify-content: space-between;
	}
</style>
