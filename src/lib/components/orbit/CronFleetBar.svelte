<script lang="ts">
	// 定时任务 · 星际巡航仪表与故障巡检仪 (/workspace/schedules):
	// Fleet health gauge, per-route reliability medals, and for each line that did not go through what
	// 星际物流 has for it: once more, stopped for now, or looked into (copy or prefill chat, never sent).
	import { onMount, tick } from 'svelte';
	import './play-bar.css';
	import { toast } from 'svelte-sonner';
	import type { HermesJob } from '$lib/apis/hermes';
	import { copyToClipboard } from '$lib/utils';
	import { formatError } from '$lib/utils/format-error';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		analyzeCronFleet,
		buildCronTriagePrompt,
		cronTierCounts,
		nextCronLaunch,
		type CronJobLike
	} from './cron-fleet';
	import { countSettled, cronErrandKey, cronOptions, settleCron, type ErrandDone, type ErrandOption } from './errands';
	import { rescueText, rescuing, settleRescues } from './rescue';
	import { closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let jobs: CronJobLike[] = [];
	export let owner = '';
	export let onHandoff: ((prompt: string) => void) | undefined = undefined;
	/** a task was run or stopped here: the page reads them again */
	export let onChanged: (() => void) | undefined = undefined;

	let ready = false;
	let showAllAlerts = false;
	let busy = '';
	let sure = '';
	let sureText = '';
	let said = '';
	let undo: ErrandDone['undo'];

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: fleet = analyzeCronFleet(jobs);
	$: nextLaunch = nextCronLaunch(jobs);
	$: tiers = cronTierCounts(fleet);
	$: visibleAlerts = showAllAlerts ? fleet.alerts : fleet.alerts.slice(0, 3);
	$: triagePrompt = buildCronTriagePrompt(fleet.alerts);
	$: if (ready && owner) void hear(jobs);
	/** the ships sent off again: home, or not */
	async function hear(list: CronJobLike[]) {
		await tick();
		const news = settleRescues(list as HermesJob[]);
		if (!news.length) return;
		said = news.map(rescueText).join('；');
		undo = undefined;
		cheer(news.some((one) => one.coins > 0));
	}
	function cheer(paid: boolean) {
		setMuted($save.pref.mute === true);
		play(paid ? 'coin' : 'snap');
		buzz(20);
	}
	const jobOf = (id: string) => jobs.find((job) => job.id === id) as HermesJob;
	async function press(id: string, option: ErrandOption) {
		const key = `${id}:${option.id}`;
		if (busy) return;
		if (option.confirm && sure !== key) {
			sure = key;
			sureText = option.confirm;
			return;
		}
		busy = key;
		try {
			const job = jobOf(id);
			const mark = cronErrandKey(job);
			const done = await settleCron(job, option.id);
			const coins = countSettled('cron', mark);
			said = `${done.said}${coins ? ` +${coins} 星币` : ''}`;
			undo = done.undo;
			cheer(coins > 0);
			onChanged?.();
		} catch (error) {
			toast.error(formatError(error, '没办成，请再点一次'));
		} finally {
			busy = '';
			sure = '';
		}
	}
	async function takeBack() {
		const back = undo;
		undo = undefined;
		try {
			await back?.();
			said = '撤回来了';
			onChanged?.();
		} catch (error) {
			toast.error(formatError(error, '没能撤销'));
		}
	}

	async function copyTriage() {
		if (!triagePrompt) return;
		if (await copyToClipboard(triagePrompt)) toast.success('已复制故障排查单');
		else toast.error('复制失败，请手动选中');
	}
</script>

{#if ready && jobs.length > 0 && !$offPlays.has('cron-fleet')}
	<section
		class="plb not-prose halo-own-size"
		data-tone={fleet.statusTone}
		aria-label="星际巡航仪表"
		data-halo-cron-fleet
	>
		<div class="plb-head">
			<img class="plb-icon" src={artUrl('bld-cargo-0')} alt="" />
			<div class="plb-text">
				<div class="plb-line">
					<b>定时航线巡检</b>
					<span class="plb-tag {fleet.alerts.length ? 'is-bad' : 'is-good'}" data-halo-cron-score>
						上次跑成 {fleet.healthScore}%
					</span>
					<span class="plb-note">
						{fleet.statusText} · 一共跑过 {fleet.totalRuns} 次
					</span>
					{#if nextLaunch}
						<span class="plb-chip" data-halo-cron-next>
							下一班：{nextLaunch.label} · {nextLaunch.name}
						</span>
					{/if}
					{#if tiers.star > 0 || tiers.gold > 0 || fleet.paused > 0}
						<span class="plb-chip" data-halo-cron-tiers>
							{#if tiers.star > 0}星耀 {tiers.star}{/if}{#if tiers.star > 0 && tiers.gold > 0} · {/if}{#if tiers.gold > 0}黄金 {tiers.gold}{/if}{#if (tiers.star > 0 || tiers.gold > 0) && fleet.paused > 0} · {/if}{#if fleet.paused > 0}暂停 {fleet.paused}{/if}
						</span>
					{/if}
				</div>
				{#if said}<small role="status" data-halo-cron-said>{said}{#if undo}<button type="button" class="plb-btn is-link" on:click={takeBack}>撤销</button>{/if}</small>{/if}
			</div>
			<button type="button" class="plb-btn" data-halo-cron-open-cargo title="在星港里看星球航线图，也能发船、停航和收货" on:click={() => void launch('cargo')}>星际物流 ›</button>
			<PlayOff id="cron-fleet" />
		</div>

		{#if fleet.topRoutes.length > 0}
			<div class="plb-row" data-halo-cron-top>
				{#each fleet.topRoutes as r (r.id)}
					<span class="plb-chip cf-route" title={`${r.name}：${r.tierLabel}（已完成 ${r.completed} 次）`}>
						<img src={artUrl('icon-trophy')} alt="" /><span>{r.name}</span><em>{r.completed} 次</em>
					</span>
				{/each}
			</div>
		{/if}

		{#if fleet.alerts.length > 0}
			<div class="plb-item" role="status" data-halo-cron-alerts>
				<div class="plb-grow">
					<b>{fleet.alerts.length} 条航线没跑成：</b>
					{#each visibleAlerts as a (a.id)}
						<div class="cf-alert">
							<span>{a.name}{#if a.errorText}（{a.errorText.slice(0, 48)}{a.errorText.length > 48 ? '…' : ''}）{/if}</span>
							{#if rescuing(a.id)}<small>又发了一船，等它到港</small>{/if}
							{#if !a.paused}
								{#each cronOptions(jobOf(a.id)).filter((one) => one.id !== 'hand' && !(one.id === 'run' && rescuing(a.id))) as option (option.id)}
									<button type="button" class="plb-btn" class:is-gold={sure === `${a.id}:${option.id}`} disabled={!!busy} on:click={() => press(a.id, option)} data-halo-cron-do={`${a.id}:${option.id}`}>
										{busy === `${a.id}:${option.id}` ? '正在办…' : sure === `${a.id}:${option.id}` ? '确定' : option.label}
									</button>
								{/each}
							{/if}
							{#if sure.startsWith(`${a.id}:`)}<small class="cf-sure" role="status">{sureText}<button type="button" class="plb-btn is-link" on:click={() => (sure = '')}>再想想</button></small>{/if}
						</div>
					{/each}
					{#if fleet.alerts.length > 3}
						<button
							type="button"
							class="plb-btn is-link"
							data-halo-cron-more
							on:click={() => (showAllAlerts = !showAllAlerts)}
						>
							{showAllAlerts ? '收起到前 3 条' : `展开全部 ${fleet.alerts.length} 条报错`}
						</button>
					{/if}
				</div>
				<div class="plb-row">
					<button type="button" class="plb-btn" data-halo-cron-copy on:click={copyTriage}>
						复制排查单
					</button>
					{#if onHandoff}
						<button
							type="button"
							class="plb-btn is-main"
							data-halo-cron-handoff
							on:click={() => onHandoff?.(triagePrompt)}
						>
							带给 Hermes 体检 →
						</button>
					{/if}
				</div>
			</div>
		{/if}
	</section>
{/if}

<style>
	/* a job's name can be a whole sentence: one line of it is enough here */
	.cf-route span {
		max-width: 11em;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.cf-alert {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 8px;
		margin-top: 5px;
	}
	.cf-alert > span {
		flex: 1 1 14em;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.cf-sure {
		flex-basis: 100%;
	}
	.cf-route em {
		flex: none;
		font-style: normal;
		font-variant-numeric: tabular-nums;
		opacity: 0.75;
	}
</style>
