<script lang="ts">
	// 星际外卖订单条: shown inside 星海餐厅 (Diner.svelte). Turns running background tasks (or today's
	// duty crew when idle) into quick bento orders using existing fish larder or known dishes, with
	// optional cargo-route risk choice and planet specialty rewards.
	import { hermesBackgroundRuns } from '$lib/stores';
	import { artUrl } from './art';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import { dishOf } from './diner-data';
	import { pilotOf } from './orbit';
	import { PERK_DAYS } from './perk';
	import { dayKey } from './rand';
	import { change, num, save } from './save';
	import { buzz, play } from './sfx';
	import {
		buildTakeoutOrder,
		claimTakeoutMilestone,
		collectedSpecialties,
		getPackedTakeout,
		isTakeoutSettled,
		larderFishFor,
		listPackedTakeouts,
		packTakeoutOrder,
		settleTakeoutInSave,
		TAKEOUT_SPECIALTIES,
		takeoutMilestonesOf,
		takeoutRevision,
		takeoutStreakBoostOf,
		type PackedTakeout,
		type TakeoutMilestone,
		type TakeoutOrder,
		type TakeoutPrepMode,
		type TakeoutRoute,
		type TakeoutSettlement
	} from './takeout-data';
	import type { Place } from './ui';

	export let go: ((place: Place) => void) | null = null;
	export let onOpenAlbum: (() => void) | null = null;

	const day = dayKey();
	let route: TakeoutRoute = 'safe';
	let note = '';
	let settledView: TakeoutSettlement | null = null;
	let selectedOrderId = '';
	let tick = 0;
	/** just handed in: it stays until its thanks were read */
	let handed = '';

	$: liveRuns = $hermesBackgroundRuns.filter((r) => pilotOf(r.agent) >= 0);
	/** Packed for a task that is over and brought no crate (it failed, or its crate was opened on a
	 * page that did not know of it): the lunch is not lost, it is handed in here. */
	$: back = (void tick, void $takeoutRevision, listPackedTakeouts().filter(
		(p) =>
			p.runId &&
			(p.orderId === handed || (!p.settled && !isTakeoutSettled($save, p.orderId))) &&
			Date.now() - p.packedAt < PERK_DAYS * 86400_000 &&
			!$hermesBackgroundRuns.some((r) => r.run_id === p.runId)
	));
	$: home = new Set(back.map((p) => p.orderId));
	$: orders = (() => {
		void tick;
		const list: TakeoutOrder[] = [];
		for (const run of liveRuns.slice(0, 3)) {
			const o = buildTakeoutOrder($save, { runId: run.run_id, agent: run.agent, day });
			if (o) list.push(o);
		}
		for (const p of back.slice(0, 2)) {
			const o = buildTakeoutOrder($save, { runId: p.runId, who: p.who, day });
			if (o) list.push(o);
		}
		if (!list.length) {
			// Idle fallback: one standby crew bento order per day so the mechanic is always playable.
			const standbyWho = new Date().getDate() % 3;
			const o = buildTakeoutOrder($save, { who: standbyWho, day });
			if (o) list.push(o);
		}
		return list;
	})();

	$: orderStates = (void tick, void $takeoutRevision, orders.map((o) => {
		const done = isTakeoutSettled($save, o.id);
		const p = getPackedTakeout(o.id);
		return {
			id: o.id,
			pilotName: o.pilotName,
			state: done ? ('done' as const) : p && !p.settled ? ('packed' as const) : ('open' as const)
		};
	}));
	$: active =
		orders.find((o) => o.id === selectedOrderId) ??
		orders.find((o, i) => orderStates[i]?.state === 'open') ??
		orders[0] ??
		null;
	$: packed = active ? (void tick, void $takeoutRevision, getPackedTakeout(active.id)) : null;
	$: alreadyDone = active ? isTakeoutSettled($save, active.id) : false;
	$: freshFish = active ? larderFishFor($save, active) : null;
	$: specialties = collectedSpecialties($save);
	$: readyMilestone = takeoutMilestonesOf($save).find((m) => m.done && !m.claimed)?.milestone ?? null;
	$: streakBoost = takeoutStreakBoostOf($save);
	$: hasCargo = num($save, 'cargo.sent') > 0;

	function claimMilestone(m: TakeoutMilestone) {
		let ok = false;
		change((s) => {
			ok = claimTakeoutMilestone(s, m);
		});
		if (!ok) return;
		note = `达成特产图鉴「${m.name}」：+${m.coins} 星币 · +${m.candy} 星糖 · +${m.shards} 碎片`;
		play('win');
		buzz(35);
	}

	function selectOrder(id: string) {
		selectedOrderId = id;
		note = '';
		settledView = null;
		play('tap');
	}

	function pack(mode: TakeoutPrepMode) {
		if (!active) return;
		selectedOrderId = active.id;
		note = '';
		const res = packTakeoutOrder($save, active, route, mode, change);
		if (!res.ok) {
			note = res.reason ?? '暂时配不了餐';
			play('no');
			return;
		}
		tick += 1;
		play('snap');
		buzz(20);
		note = active.runId
			? `便当已装上 ${active.pilotName} 的飞船！任务完成开补给箱时自动带回特产`
			: '便当做好了！点击「立即送出」领取星港特产';
	}

	function deliverNow(p: PackedTakeout | null) {
		if (!p || !active) return;
		selectedOrderId = handed = p.orderId;
		let result: TakeoutSettlement | null = null;
		change((s) => {
			result = settleTakeoutInSave(s, p, { hasCargoLines: hasCargo });
		});
		tick += 1;
		if (result) {
			settledView = result;
			note = '';
			play('chest');
			buzz(35);
		}
	}
</script>

{#if active && !$offPlays.has('takeout')}
	<section class="g-card tk" aria-label="星际外卖" data-halo-takeout>
		{#if orders.length > 1}
			<div class="tk-tabs" role="tablist" aria-label="在途飞船外卖单" data-halo-takeout-tabs>
				{#each orderStates as st (st.id)}
					<button
						type="button"
						role="tab"
						aria-selected={active.id === st.id}
						class:is-on={active.id === st.id}
						data-halo-takeout-pick={st.id}
						on:click={() => selectOrder(st.id)}
					>
						<span>{st.pilotName}</span>
						<em>{st.state === 'done' ? '已送达' : st.state === 'packed' ? '已装船' : '待配餐'}</em>
					</button>
				{/each}
			</div>
		{/if}
		<div class="tk-head">
			<img class="tk-face" src={artUrl(`face-${active.who}`)} alt="" />
			<div class="tk-title">
				<b>
					{home.has(active.id) ? `${active.pilotName} 从${active.planet}回来了` : active.runId ? `${active.pilotName} 正在前往${active.planet}` : `${active.pilotName} 的今日便当单 · ${active.planet}`}
					{#if active.rare}<em class="tk-rare">稀有加急</em>{/if}
					{#if streakBoost.pct > 0}<em class="tk-boost" data-halo-takeout-boost>今日连送 +{streakBoost.pct}%</em>{/if}
				</b>
				<small>
					特产：{active.specialty.name} ·
					{#if onOpenAlbum}
						<button type="button" class="tk-col-btn" data-halo-takeout-collection on:click={onOpenAlbum}>已收集 {specialties.length}/{TAKEOUT_SPECIALTIES.length} ›</button>
					{:else}
						已收集 {specialties.length}/{TAKEOUT_SPECIALTIES.length}
					{/if}
					{#if hasCargo} · 物流航线加成生效{/if}
					{#if readyMilestone}
						<button type="button" class="tk-ms-btn" data-halo-takeout-milestone={readyMilestone.id} on:click={() => readyMilestone && claimMilestone(readyMilestone)}>
							领「{readyMilestone.name}」+{readyMilestone.coins}
						</button>
					{/if}
				</small>
			</div>
			<img class="tk-planet" src={artUrl(`planet-${active.planetIdx}`)} alt="" />
			<PlayOff id="takeout" />
		</div>

		<div class="tk-needs">
			{#each active.items as item (item.dishId)}
				<span class="tk-dish">
					<img src={artUrl(`dish-${dishOf(item.dishId).id}`)} alt="" />
					<b>{item.name}</b>
					<i>×{item.count}</i>
				</span>
			{/each}
			<span class="tk-pay">
				<img src={artUrl('icon-coin')} alt="" />
				约 +{active.baseReward}
			</span>
		</div>

		{#if settledView}
			<div class="tk-done" role="status" data-halo-takeout-settled>
				<img src={artUrl(settledView.specialty.icon)} alt="" />
				<div>
					<b>
						便当送达！带回「{settledView.specialty.name}」{#if settledView.newSpecialty}（新特产！）{/if}
					</b>
					<small>
						+{settledView.coins} 星币 · 好感 +{settledView.heart}
						{#if settledView.shrimp} · 蓝虾饵 +{settledView.shrimp}{/if}
						{#if settledView.candy} · 星糖 +{settledView.candy}{/if}
						{#if settledView.bonusDeco} · 附赠星港装饰{/if}
						{#if settledView.riskOutcome === 'boost'} · 冒险近路大获全胜！{:else if settledView.riskOutcome === 'bumpy'} · 途中绕过陨石带，保底送达{/if}
					</small>
				</div>
				<button type="button" class="g-btn is-small" on:click={() => { settledView = null; handed = ''; }}>收下</button>
			</div>
		{:else if alreadyDone}
			<p class="tk-status" data-halo-takeout-done>这一单便当已经送达并带回特产了。</p>
		{:else if packed && !packed.settled}
			<div class="tk-packed" data-halo-takeout-packed>
				<span>
					已装船（{packed.route === 'risky' ? '冒险近路' : '稳妥快线'} · {packed.prepMode === 'larder' ? '鲜鱼现配' : '厨房现做'}）
				</span>
				{#if home.has(active.id)}
					<small>任务已经结束，便当直接送出就行</small>
				{:else if active.runId}
					<small>等 {active.pilotName} 交报告开补给箱时自动结算，也可现在先交单</small>
				{/if}
				<button type="button" class="g-btn is-small is-gold" data-halo-takeout-deliver on:click={() => deliverNow(packed)}>
					{active.runId && !home.has(active.id) ? '提前领特产' : '送出并领特产'}
				</button>
			</div>
		{:else}
			<div class="tk-route" role="group" aria-label="物流配送路线">
				<button
					type="button"
					class:is-on={route === 'safe'}
					aria-pressed={route === 'safe'}
					data-halo-takeout-route="safe"
					on:click={() => (route = 'safe')}
				>
					稳妥快线 · 100% 标准送达
				</button>
				<button
					type="button"
					class:is-on={route === 'risky'}
					aria-pressed={route === 'risky'}
					data-halo-takeout-route="risky"
					on:click={() => (route = 'risky')}
				>
					冒险近路 · 奖励 +45%{hasCargo ? '（航线加持）' : ''}
				</button>
			</div>
			<div class="tk-acts">
				{#if freshFish}
					<button type="button" class="g-btn is-small is-gold" data-halo-takeout-pack="larder" on:click={() => pack('larder')}>
						用鱼篓鲜鱼配餐（免星币 +15%）
					</button>
				{/if}
				<button type="button" class="g-btn is-small" data-halo-takeout-pack="kitchen" on:click={() => pack('kitchen')}>
					厨房现做（{active.prepCoins} 星币）
				</button>
				{#if go && !freshFish}
					<button type="button" class="g-btn is-small" on:click={() => go?.('fishing')}>去钓鱼补鲜鱼</button>
				{/if}
			</div>
		{/if}

		{#if note}
			<p class="tk-note" role="status">{note}</p>
		{/if}
	</section>
{/if}

<style>
	.tk {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-bottom: 10px;
	}
	.tk-tabs {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.tk-tabs button {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-height: 30px;
		padding: 2px 9px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		color: var(--ink);
		font-size: 11.5px;
		font-weight: 800;
		cursor: pointer;
	}
	.tk-tabs button.is-on {
		background: var(--gold);
	}
	.tk-tabs em {
		font-style: normal;
		font-size: 10.5px;
		opacity: 0.78;
	}
	.tk-head {
		display: flex;
		align-items: center;
		gap: 9px;
	}
	.tk-face {
		width: 40px;
		height: 40px;
		flex: none;
		border: 2.5px solid var(--ink);
		border-radius: 50%;
		object-fit: cover;
	}
	.tk-planet {
		width: 34px;
		height: 34px;
		flex: none;
		object-fit: contain;
	}
	.tk-title {
		flex: 1;
		min-width: 0;
	}
	.tk-title b {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
		font-size: 13.5px;
		font-weight: 850;
	}
	.tk-title small {
		display: block;
		color: var(--soft);
		font-size: 11.5px;
	}
	.tk-col-btn {
		min-height: 28px;
		padding: 0 2px;
		border: 0;
		background: none;
		color: inherit;
		font: inherit;
		font-weight: 800;
		text-decoration: underline;
		cursor: pointer;
	}
	.tk-rare {
		padding: 0 6px;
		border-radius: 999px;
		background: #ff7d5c;
		color: #fff;
		font-size: 10.5px;
		font-style: normal;
		font-weight: 800;
	}
	.tk-boost {
		padding: 0 6px;
		border-radius: 999px;
		background: #46d39a;
		color: #103224;
		font-size: 10.5px;
		font-style: normal;
		font-weight: 800;
	}
	.tk-ms-btn {
		margin-left: 6px;
		padding: 1px 8px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		color: var(--ink);
		font-size: 11px;
		font-weight: 850;
		cursor: pointer;
	}
	.tk-needs {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.tk-dish,
	.tk-pay {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 3px 9px 3px 5px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		font-size: 12px;
	}
	.tk-dish img,
	.tk-pay img {
		width: 20px;
		height: 20px;
		object-fit: contain;
	}
	.tk-dish i {
		font-style: normal;
		font-weight: 800;
		color: #8f4700;
	}
	.tk-pay {
		margin-left: auto;
		background: #fff1b8;
		font-weight: 800;
	}
	.tk-route {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.tk-route button {
		flex: 1 1 150px;
		min-height: 36px;
		padding: 4px 10px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: var(--paper);
		font-size: 12px;
		font-weight: 700;
		text-align: center;
	}
	.tk-route button.is-on {
		background: #dceeff;
		box-shadow: inset 0 0 0 1.5px var(--ink);
	}
	.tk-acts {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.tk-packed,
	.tk-done {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding: 8px 10px;
		border: 2px dashed var(--ink);
		border-radius: 14px;
		background: #fff9e8;
		font-size: 12px;
	}
	.tk-done img {
		width: 34px;
		height: 34px;
		object-fit: contain;
	}
	.tk-done div {
		flex: 1;
		min-width: 160px;
	}
	.tk-done b,
	.tk-packed span {
		display: block;
		font-weight: 800;
	}
	.tk-done small,
	.tk-packed small {
		display: block;
		color: var(--soft);
		font-size: 11.5px;
	}
	.tk-status,
	.tk-note {
		margin: 0;
		color: var(--soft);
		font-size: 12px;
	}
</style>
