<script lang="ts">
	// 随船探险面板: unfolds below Flight.svelte only when tapped so the 66px flight strip stays
	// compact on phones and Fold6. Shows a mini branch route, the hangar's stats, and two-choice
	// encounters per passed planet.
	import { artUrl } from './art';
	import {
		boldChanceOf,
		claimExpeditionFullClear,
		EXP_FULL_CLEAR_COINS,
		EXP_FULL_CLEAR_SHARDS,
		expeditionFullCleared,
		expeditionRunSummaryOf,
		isNodeResolved,
		loadExpeditionOutcomes,
		nodesSeen,
		playerShipReport,
		resolveExpeditionInSave,
		sweepSafeExpedition,
		type ExpeditionBranch,
		type ExpeditionNode,
		type ExpeditionOutcome
	} from './expedition';
	import { pilotOf } from './orbit';
	import { change, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let runId: string;
	export let agent: string;
	export let step: number | null = null;
	export let lastActivity = '';
	export let open = false;

	let selectedLeg: number | null = null;
	let localOutcomes: Record<string, ExpeditionOutcome> = {};

	$: who = pilotOf(agent);
	$: nodes = nodesSeen($save, runId, step, lastActivity, localOutcomes);
	$: shipStats = playerShipReport($save);
	// read again whenever the save changes: what happened on another device comes with it
	$: if (runId) localOutcomes = (void $save, loadExpeditionOutcomes(runId));

	$: unresolved = nodes.filter((n) => !isNodeResolved($save, n.id));
	$: runSummary = expeditionRunSummaryOf(nodes, localOutcomes);
	$: fullCleared = expeditionFullCleared($save, runId);
	$: canClaimFullClear = nodes.length >= 2 && unresolved.length === 0 && !fullCleared;
	$: activeNode = (() => {
		if (!nodes.length) return null;
		if (selectedLeg !== null) {
			const hit = nodes.find((n) => n.leg === selectedLeg);
			if (hit) return hit;
		}
		return unresolved.find((n) => n.workFlavor) ?? unresolved[0] ?? nodes[nodes.length - 1];
	})();
	$: activeOutcome = activeNode ? localOutcomes[activeNode.id] ?? null : null;
	$: activeResolved = activeNode ? isNodeResolved($save, activeNode.id) : false;
	$: boldPct = activeNode ? Math.round(boldChanceOf(activeNode, shipStats) * 100) : 55;

	function decide(node: ExpeditionNode, branch: ExpeditionBranch) {
		if (isNodeResolved($save, node.id)) return;
		selectedLeg = node.leg;
		let out: ExpeditionOutcome | null = null;
		change((s) => {
			out = resolveExpeditionInSave(s, runId, node, branch, who);
		});
		if (out) {
			localOutcomes = { ...localOutcomes, [node.id]: out };
			setMuted($save.pref.mute === true);
			play((out as ExpeditionOutcome).success ? 'coin' : 'tap');
			buzz(20);
		}
	}

	function sweepAllSafe() {
		if (unresolved.length < 2) return;
		const todo = [...unresolved];
		let added: ExpeditionOutcome[] = [];
		change((s) => {
			added = sweepSafeExpedition(s, runId, todo, who);
		});
		if (!added.length) return;
		localOutcomes = { ...localOutcomes, ...Object.fromEntries(added.map((o) => [o.nodeId, o])) };
		setMuted($save.pref.mute === true);
		play('coin');
		buzz(24);
	}

	function claimFullClear() {
		if (!canClaimFullClear) return;
		let ok = false;
		change((s) => {
			ok = claimExpeditionFullClear(s, runId, nodes.length);
		});
		if (!ok) return;
		setMuted($save.pref.mute === true);
		play('win');
		buzz(35);
	}
</script>

{#if open && nodes.length}
	<section class="exp" aria-label="随船探险" data-halo-flight-expedition={runId}>
		<header class="exp-head">
			<span class="exp-title">
				<img src={artUrl('icon-map')} alt="" />
				<b>随船探险</b>
				<small>待探索 {unresolved.length} / {nodes.length} 站 · 不操作自动安全掠过</small>
			</span>
			<span class="exp-ship" title="来自星际远征的机库，满级是 100">
				火力 {shipStats.dps} · 舰体 {shipStats.shield} · 引擎 {shipStats.dodge}
			</span>
		</header>

		{#if runSummary.resolved > 0 || unresolved.length >= 2 || canClaimFullClear || fullCleared}
			<div class="exp-loot" data-halo-exp-loot>
				<span>
					{#if runSummary.resolved > 0}
						本趟已收：{runSummary.coins} 星币{#if runSummary.shards} · {runSummary.shards} 碎片{/if}{#if runSummary.alloy} · {runSummary.alloy} 合金{/if}{#if runSummary.candy} · {runSummary.candy} 星糖{/if}
					{:else}
						共 {nodes.length} 站待探索
					{/if}
				</span>
				{#if unresolved.length >= 2}
					<button type="button" class="exp-mini" data-halo-exp-sweep on:click={sweepAllSafe}>
						其余稳妥掠过（{unresolved.length}）
					</button>
				{:else if canClaimFullClear}
					<button type="button" class="exp-mini is-gold" data-halo-exp-clear-btn on:click={claimFullClear}>
						全线踏勘奖 +{EXP_FULL_CLEAR_COINS} 星币 · +{EXP_FULL_CLEAR_SHARDS} 碎片
					</button>
				{:else if fullCleared}
					<em class="exp-cleared" data-halo-exp-clear>✓ 全线踏勘奖已领</em>
				{/if}
			</div>
		{/if}

		<ol class="exp-route" aria-label="航线节点">
			{#each nodes as node (node.id)}
				{@const done = isNodeResolved($save, node.id)}
				<li>
					<button
						type="button"
						class:is-on={activeNode?.id === node.id}
						class:is-done={done}
						data-halo-exp-node={node.leg}
						on:click={() => (selectedLeg = node.leg)}
					>
						<img src={artUrl(node.icon)} alt="" />
						<span>{node.title}</span>
						{#if done}<i>✓</i>{:else}<em aria-label="待探索">!</em>{/if}
					</button>
				</li>
			{/each}
		</ol>

		{#if activeNode}
			<div class="exp-card" data-halo-exp-card={activeNode.kind}>
				<div class="exp-card-head">
					<img src={artUrl(activeNode.icon)} alt="" />
					<div>
						<b>
							第 {activeNode.leg + 1} 站 · {activeNode.planet} · {activeNode.title}
							{#if activeNode.workFlavor}<span class="exp-work" data-halo-exp-work>{activeNode.workFlavor}</span>{/if}
						</b>
						{#if activeNode.prompt}<p>{activeNode.prompt}</p>{/if}
					</div>
				</div>

				{#if activeOutcome}
					<div class="exp-result" role="status" data-halo-exp-result>
						<span>{activeOutcome.summary}</span>
					</div>
				{:else if activeResolved}
					<div class="exp-result" role="status" data-halo-exp-result>
						<span>这一站已经探索过，战利品已入账。</span>
					</div>
				{:else}
					<div class="exp-choices">
						<button
							type="button"
							class="exp-btn is-bold"
							data-halo-exp-choose="bold"
							on:click={() => activeNode && decide(activeNode, 'bold')}
						>
							<b>{activeNode.choices[0].label}</b>
							<small>{activeNode.choices[0].hint} · 成功率约 {boldPct}%</small>
						</button>
						<button
							type="button"
							class="exp-btn is-safe"
							data-halo-exp-choose="safe"
							on:click={() => activeNode && decide(activeNode, 'safe')}
						>
							<b>{activeNode.choices[1].label}</b>
							<small>{activeNode.choices[1].hint}</small>
						</button>
					</div>
				{/if}
			</div>
		{/if}
	</section>
{/if}

<style>
	.exp {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 9px 10px;
		border-radius: 12px;
		background: linear-gradient(155deg, rgba(35, 22, 78, 0.96), rgba(20, 48, 76, 0.96));
		color: #f4ecff;
	}
	.exp-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 4px 10px;
	}
	.exp-title {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
		font-size: 12px;
	}
	.exp-title img {
		width: 18px;
		height: 18px;
		object-fit: contain;
	}
	.exp-title small {
		color: #c5b9e6;
		font-size: 11px;
	}
	.exp-ship {
		padding: 2px 8px;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.12);
		color: #ffe394;
		font-size: 11px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.exp-loot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px 10px;
		padding: 5px 9px;
		border-radius: 10px;
		background: rgba(255, 255, 255, 0.08);
		font-size: 11.5px;
		color: #e6f5ff;
	}
	.exp-mini {
		min-height: 28px;
		padding: 0 10px;
		border-radius: 999px;
		background: rgba(85, 189, 255, 0.24);
		color: #e6f5ff;
		font-size: 11px;
		font-weight: 750;
		cursor: pointer;
	}
	.exp-mini.is-gold {
		background: #ffc83d;
		color: #2a1440;
	}
	.exp-cleared {
		font-style: normal;
		font-weight: 750;
		color: #6ee7b7;
	}
	.exp-route {
		display: flex;
		gap: 6px;
		margin: 0;
		padding: 0;
		overflow-x: auto;
		list-style: none;
		scrollbar-width: none;
	}
	.exp-route::-webkit-scrollbar {
		display: none;
	}
	.exp-route button {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-height: 34px;
		padding: 2px 9px 2px 5px;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.1);
		color: #e9e2ff;
		font-size: 11.5px;
		font-weight: 650;
		white-space: nowrap;
	}
	.exp-route button.is-on {
		background: #ffc83d;
		color: #2a1440;
	}
	.exp-route button.is-done:not(.is-on) {
		opacity: 0.72;
	}
	.exp-route img {
		width: 18px;
		height: 18px;
		object-fit: contain;
	}
	.exp-route em {
		display: inline-grid;
		place-items: center;
		width: 15px;
		height: 15px;
		border-radius: 50%;
		background: #ff7d5c;
		color: #fff;
		font-size: 10px;
		font-style: normal;
		font-weight: 900;
	}
	.exp-route i {
		font-style: normal;
		font-weight: 900;
	}
	.exp-card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 8px 10px;
		border-radius: 10px;
		background: rgba(255, 255, 255, 0.08);
	}
	.exp-card-head {
		display: flex;
		align-items: flex-start;
		gap: 8px;
	}
	.exp-card-head img {
		width: 30px;
		height: 30px;
		flex: none;
		object-fit: contain;
	}
	.exp-card-head b {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
		font-size: 12px;
		color: #ffe394;
	}
	.exp-work {
		padding: 0 6px;
		border-radius: 999px;
		background: rgba(255, 200, 61, 0.25);
		border: 1px solid rgba(255, 200, 61, 0.55);
		color: #fff3c4;
		font-size: 10.5px;
		font-weight: 700;
	}
	.exp-card-head p {
		margin: 2px 0 0;
		font-size: 12px;
		line-height: 1.45;
		color: #eef0ff;
	}
	.exp-choices {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
		gap: 7px;
	}
	.exp-btn {
		display: flex;
		min-height: 44px;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		padding: 7px 10px;
		border-radius: 10px;
		text-align: left;
		transition: background 0.15s ease;
	}
	.exp-btn.is-bold {
		background: rgba(255, 200, 61, 0.22);
		box-shadow: inset 0 0 0 1.5px rgba(255, 200, 61, 0.72);
		color: #fff6d6;
	}
	.exp-btn.is-bold:hover {
		background: rgba(255, 200, 61, 0.34);
	}
	.exp-btn.is-safe {
		background: rgba(85, 189, 255, 0.16);
		box-shadow: inset 0 0 0 1.5px rgba(85, 189, 255, 0.52);
		color: #e6f5ff;
	}
	.exp-btn.is-safe:hover {
		background: rgba(85, 189, 255, 0.26);
	}
	.exp-btn b {
		font-size: 12px;
		font-weight: 750;
	}
	.exp-btn small {
		font-size: 11px;
		opacity: 0.86;
	}
	.exp-result {
		padding: 7px 10px;
		border-radius: 9px;
		background: rgba(70, 211, 154, 0.18);
		color: #d6ffea;
		font-size: 12px;
		font-weight: 600;
	}
</style>
