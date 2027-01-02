<script lang="ts">
	// A background task as a flight: each report of its progress carries the ship a stretch on, from
	// planet to planet. Passed planets keep a real station log (step + last_activity), and when the
	// ship lies at anchor (quiet > 0) a rescue bar surfaces quick actions without bypassing safety.
	// `big`: the same flight as a fight (Battle.svelte), every step a blow; its buttons come by the slot.
	import { onMount } from 'svelte';
	import { fade } from 'svelte/transition';
	import type { HermesBackgroundRun, RunBeat } from '$lib/apis/hermes';
	import { runsLong, usualText } from '$lib/utils/run-activity';
	import { backgroundRunnerLabel } from '$lib/utils/runner-stop';
	import { artUrl } from './art';
	import { clockOf, remember, runBlows, runView } from './battle';
	import Battle from './Battle.svelte';
	import {
		FLIGHT_PLANETS,
		planetAt,
		recordFlightProgress,
		type FlightStop
	} from './flight-log';
	import { pilotArt } from './heroes';
	import { launch } from './launch';
	import { crew, LEG_STEPS, pilotOf } from './orbit';
	import { offPlays } from './off';
	import { mark, marked } from './perk';
	import PilotFace from './PilotFace.svelte';
	import { add, change, closeSave, openSave, save } from './save';
	import { play, setMuted } from './sfx';
	import { calm } from './ui';
	import { wornOf } from './wear';
	import { expeditionNodesOf, isNodeResolved } from './expedition';
	import FlightExpedition from './FlightExpedition.svelte';
	import {
		getPackedTakeout,
		isTakeoutSettled,
		TAKEOUT_SPECIALTIES,
		takeoutRevision
	} from './takeout-data';

	export let runId: string;
	export let agent: string;
	export let step: number | null = null;
	/** minutes without news, once they are too many */
	export let quiet = 0;
	export let owner: string;
	export let lastActivity: string | null = null;
	export let onAsk: (() => void) | null = null;
	export let onNudge: (() => void) | null = null;
	export let handoffRunners: string[] = [];
	export let onHandoff: ((runner: string) => void) | null = null;
	export let big = false;
	export let beats: RunBeat[] | undefined = undefined;
	export let startedAt: number | null = null;
	export let usual: HermesBackgroundRun['usual'] = undefined;
	/** model and effort, as the strip words them */
	export let model = '';
	/** big: back to the strip */
	export let onFold: (() => void) | null = null;

	let ready = false;
	let showStops = false;
	let showExpedition = false;
	let selectedLeg: number | null = null;
	let rescuedBanner = false;
	let stops: FlightStop[] = [];

	let now = Date.now() / 1000;
	onMount(() => {
		void openSave(owner).finally(() => (ready = true));
		const clock = setInterval(() => big && (now = Date.now() / 1000), 1000);
		return () => {
			clearInterval(clock);
			closeSave(owner);
		};
	});

	$: who = pilotOf(agent);
	$: steps = Math.max(0, Math.floor(Number(step) || 0));
	$: passed = Math.floor(steps / LEG_STEPS);
	$: far = (steps % LEG_STEPS) / LEG_STEPS;
	$: next = FLIGHT_PLANETS[planetAt(runId, passed + 1)];
	$: ship = wornOf($save, 'ship', who);
	$: pet = wornOf($save, 'pet');
	$: words = quiet ? `抛锚了，${quiet} 分钟没有消息` : steps ? `${passed ? `飞过 ${passed} 颗 · ` : ''}去${next}` : '刚起飞';

	$: {
		const snap = recordFlightProgress(runId, steps, lastActivity, quiet);
		stops = snap.stops;
		if (snap.justRescued) {
			rescuedBanner = true;
			if (ready && owner) {
				change((s) => {
					if (!marked(s, 'rescue', runId)) {
						mark(s, 'rescue', runId);
						add(s, 'flight.rescue');
					}
				});
				setMuted($save.pref.mute === true);
				play('win');
			}
		} else if (quiet > 0) {
			rescuedBanner = false;
		}
	}

	$: activeStop =
		(selectedLeg !== null ? stops.find((s) => s.leg === selectedLeg) : null) ??
		stops[stops.length - 1] ??
		null;
	$: expNodes = expeditionNodesOf(runId, steps, lastActivity ?? '');
	$: expPending = expNodes.filter((n) => !isNodeResolved($save, n.id)).length;
	$: packedTakeout = ($takeoutRevision, runId ? getPackedTakeout(runId) : null);
	$: takeoutDone = runId ? isTakeoutSettled($save, runId) : false;
	$: lunch = !takeoutDone && !$offPlays.has('takeout');
	$: takeoutSpec = packedTakeout
		? TAKEOUT_SPECIALTIES[packedTakeout.planetIdx % TAKEOUT_SPECIALTIES.length]
		: null;

	// --- as a fight ---
	let stage: Battle;
	let at = -1;
	const planetOf = (level: number) => planetAt(runId, level);
	let view = runView(runId, 0, planetOf);
	$: {
		remember(runId, beats);
		view = runView(runId, steps, planetOf);
	}
	$: advance(steps);
	function advance(to: number) {
		if (big && at >= 0 && to > at) void stage?.strike(runBlows(runId, at, to, planetOf));
		at = to;
	}
	// what it says it is doing; a bare command is no sentence
	const COMMAND = /^[A-Za-z][\w.-]*(?:#\d+)?:\s/;
	$: doing = String(lastActivity ?? '').replace(/[`*]{1,3}/g, '').trim();
	$: saying = quiet
		? `已经 ${quiet} 分钟没有新进度，可能卡住了`
		: doing
			? COMMAND.test(doing) ? `最近：${doing}` : doing
			: '刚出发，还没有消息';
	// what is still to be decided on the way flies by as something to tap
	$: pending = showExpedition ? undefined : expNodes.find((n) => !isNodeResolved($save, n.id));
	$: met = pending ? { art: pending.icon ?? 'icon-comet', label: `路上遇到「${pending.title}」，点开看`, onOpen: toggleExpedition } : null;
	$: long = runsLong({ started_at: startedAt, usual }, now);

	function toggleStops() {
		showStops = !showStops;
		if (showStops) showExpedition = false;
		if (showStops && selectedLeg === null && stops.length) {
			selectedLeg = stops[stops.length - 1].leg;
		}
	}
	function toggleExpedition() {
		showExpedition = !showExpedition;
		if (showExpedition) showStops = false;
	}
</script>

{#if who >= 0}
	<div class="flight-wrap" data-halo-flight={runId}>
		{#if big}
			<Battle
				bind:this={stage}
				module="task"
				{view}
				hero={{ pilot: pilotArt(who), craft: ship?.art ?? `craft-${who}`, pet: pet?.art }}
				say={saying}
				mood={quiet ? 'quiet' : 'fight'}
				label={`${backgroundRunnerLabel(agent)} 的任务：${view.title}，${view.left}`}
				{met}
			>
				<button slot="who" type="button" class="b-plate" title="换装扮" aria-label={`${backgroundRunnerLabel(agent)}，${model}。换装扮`} on:click={() => launch('wardrobe')}>
					<PilotFace {who} frame={wornOf($save, 'frame', who)} size={36} />
					<span>{backgroundRunnerLabel(agent)}{#if model}<small data-runner-model>{model}</small>{/if}</span>
				</button>
				<svelte:fragment slot="clock">
					{#if startedAt}
						<span class="b-time" class:is-long={long} data-halo-background-runner-time>{clockOf(now - startedAt)}{#if usualText(usual)}<small>{long ? '比平时久 · ' : ''}{usualText(usual)}</small>{/if}</span>
					{/if}
				</svelte:fragment>
				<svelte:fragment slot="side">
					{#if lunch}
						<button
							type="button"
							class="b-chip"
							data-halo-flight-takeout={runId}
							title={packedTakeout
								? `随行便当已装船，完工开箱带回「${takeoutSpec?.name ?? '星港特产'}」`
								: '给这趟飞船配一份随行便当，完工带回星球特产'}
							on:click={() => launch('diner')}
						>
							{packedTakeout ? '便当在途' : '配便当'}
						</button>
					{/if}
					{#if showExpedition && expNodes.length}
						<button type="button" class="b-chip" aria-expanded={showExpedition} data-halo-flight-exp-toggle={runId} title="随船探险：沿途随机奇遇与路线抉择" on:click={toggleExpedition}>探险 {expPending || expNodes.length}</button>
					{/if}
					<button type="button" class="b-chip" title="边等边去星港玩一会儿" data-halo-background-runner-port={runId} on:click={() => launch('port')}>星港 ›</button>
					{#if onFold}<button type="button" class="b-chip" aria-label="收成窄条" title="收成窄条" data-halo-battle-fold on:click={onFold}>收起</button>{/if}
				</svelte:fragment>
				<svelte:fragment slot="bar"><slot name="bar" /></svelte:fragment>
			</Battle>
		{:else}
		<div class="flight" class:is-quiet={quiet > 0} class:is-full={lunch && expNodes.length > 0 && stops.length > 0}>
			<button type="button" class="face" title="换装扮" aria-label={`给 ${crew[who].name} 换装扮`} on:click={() => launch('wardrobe')}>
				<PilotFace {who} frame={wornOf($save, 'frame', who)} size={46} />
			</button>
			<button
				type="button"
				class="lane"
				title="每报一次进展，飞船往前飞一段；点开去星港玩"
				aria-label={`${words}。去星港`}
				data-halo-background-runner-port={runId}
				on:click={() => launch('port')}
			>
				{#key passed}
					<span class="leg" in:fade={{ duration: calm() ? 0 : 500 }}>
						<img class="planet" src={artUrl(`planet-${planetAt(runId, passed)}`)} alt="" />
						<img class="planet is-next" src={artUrl(`planet-${planetAt(runId, passed + 1)}`)} alt="" />
						<i class="way"></i>
						<span class="rail" style:transform={`translateX(${Math.round(far * 1000) / 10}%)`}>
							<span class="ship">
								{#if pet}<img class="pet" src={artUrl(pet.art)} alt="" />{/if}
								<img class="hull" src={artUrl(ship?.art ?? `craft-${who}`)} alt="" />
								{#if quiet}<img class="anchor" src={artUrl('icon-anchor')} alt="" />{/if}
							</span>
						</span>
					</span>
				{/key}
				<span class="words">{words}</span>
				<span class="port">星港 ›</span>
			</button>
			{#if lunch}
				<button
					type="button"
					class="stops-btn"
					class:has-new={Boolean(packedTakeout)}
					data-halo-flight-takeout={runId}
					title={packedTakeout
						? `随行便当已装船，完工开箱带回「${takeoutSpec?.name ?? '星港特产'}」`
						: '给这趟飞船配一份随行便当，完工带回星球特产'}
					on:click={() => launch('diner')}
				>
					<span>{packedTakeout ? '便当在途' : '配便当'}</span>
				</button>
			{/if}
			{#if expNodes.length}
				<button
					type="button"
					class="stops-btn is-exp"
					class:has-new={expPending > 0}
					aria-expanded={showExpedition}
					data-halo-flight-exp-toggle={runId}
					title="随船探险：沿途随机奇遇与路线抉择"
					on:click={toggleExpedition}
				>
					<span>探险 {expPending ? expPending : `${expNodes.length}`}</span>
				</button>
			{/if}
			{#if stops.length}
				<button
					type="button"
					class="stops-btn"
					aria-expanded={showStops}
					data-halo-flight-stops-toggle={runId}
					title="查看途经星球的站点日志"
					on:click={toggleStops}
				>
					<span>站点 {stops.length}</span>
				</button>
			{/if}
		</div>
		{/if}

		{#if rescuedBanner && !quiet}
			<div class="rescue-ok" role="status" data-halo-flight-rescued={runId}>
				<img src={artUrl('icon-rocket')} alt="" />
				<span>已恢复航行，继续往前飞！</span>
				<button type="button" on:click={() => (rescuedBanner = false)} aria-label="知道了">×</button>
			</div>
		{/if}

		{#if showStops && stops.length && !big}
			<div class="stops-panel" data-halo-flight-stops={runId}>
				<ol class="stop-chips" aria-label="途经站点">
					{#each stops as stop (stop.leg)}
						<li>
							<button
								type="button"
								class:is-on={activeStop?.leg === stop.leg}
								data-halo-flight-stop={stop.leg}
								on:click={() => (selectedLeg = stop.leg)}
							>
								<img src={artUrl(`planet-${stop.planetIdx}`)} alt="" />
								<span>{stop.planet}</span>
							</button>
						</li>
					{/each}
				</ol>
				{#if activeStop}
					<div class="stop-detail" data-halo-flight-stop-detail>
						<b>第 {activeStop.leg + 1} 站 · {activeStop.planet}</b>
						<small>第 {activeStop.step} 步</small>
						<p>{activeStop.note || (activeStop.leg === 0 && !steps ? '刚起飞，正在准备第一批动作' : '已路过这一站，继续向前探索')}</p>
					</div>
				{/if}
			</div>
		{/if}

		{#if showExpedition && expNodes.length}
			<FlightExpedition {runId} {agent} step={steps} lastActivity={lastActivity ?? ''} open={showExpedition} />
		{/if}

		{#if quiet > 0 && (onAsk || onNudge || (onHandoff && handoffRunners.length))}
			<div class="rescue" data-halo-flight-rescue={runId}>
				<div class="rescue-head">
					<img src={artUrl('icon-anchor')} alt="" />
					<span>星海救援 · 已静默 {quiet} 分钟{activeStop?.note ? `（末步：${activeStop.note}）` : ''}</span>
				</div>
				<div class="rescue-actions">
					{#if onAsk}
						<button type="button" data-halo-flight-rescue-ask on:click={onAsk}>旁聊问进度</button>
					{/if}
					{#if onNudge}
						<button type="button" data-halo-flight-rescue-nudge on:click={onNudge}>催它一把</button>
					{/if}
					{#if onHandoff}
						{#each handoffRunners as runner (runner)}
							<button type="button" class="is-handoff" data-halo-flight-rescue-handoff={runner} on:click={() => onHandoff?.(runner)}>
								换 {backgroundRunnerLabel(runner)} 接手
							</button>
						{/each}
					{/if}
				</div>
			</div>
		{/if}
	</div>
{/if}

<style>
	.flight-wrap {
		container-type: inline-size;
		display: flex;
		flex: 1 0 100%;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
	}
	.flight {
		display: flex;
		align-items: center;
		gap: 4px;
		min-width: 0;
		height: 66px;
		padding: 0 8px 0 5px;
		overflow: hidden;
		border-radius: 13px;
		background:
			radial-gradient(1.2px 1.2px at 12% 30%, #fff, transparent 60%),
			radial-gradient(1px 1px at 27% 72%, #ffe9a8, transparent 60%),
			radial-gradient(1.3px 1.3px at 41% 22%, #cfe7ff, transparent 60%),
			radial-gradient(1px 1px at 58% 64%, #fff, transparent 60%),
			radial-gradient(1.4px 1.4px at 73% 28%, #ffd7ef, transparent 60%),
			radial-gradient(1px 1px at 88% 76%, #fff, transparent 60%),
			linear-gradient(100deg, #1a1140 0%, #33236d 52%, #17466b 100%);
		color: #f4ecff;
		text-align: left;
	}
	.face {
		flex: none;
		border-radius: 50%;
	}
	button:focus-visible {
		outline: 2px solid var(--halo-ion, #55bdff);
		outline-offset: -2px;
	}
	.lane {
		position: relative;
		flex: 1;
		align-self: stretch;
		min-width: 0;
		text-align: left;
	}
	.stops-btn {
		flex: none;
		min-height: 34px;
		padding: 0 10px;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.14);
		color: #f4ecff;
		font-size: 11px;
		font-weight: 700;
		white-space: nowrap;
	}
	.stops-btn:hover {
		background: rgba(255, 255, 255, 0.24);
	}
	.stops-btn.is-exp.has-new {
		background: #ffc83d;
		color: #2a1440;
	}
	.leg {
		position: absolute;
		inset: 0;
	}
	.planet {
		position: absolute;
		top: 17px;
		left: 0;
		width: 26px;
		height: 26px;
		opacity: 0.75;
	}
	.planet.is-next {
		top: 9px;
		right: 0;
		left: auto;
		width: 36px;
		height: 36px;
		opacity: 1;
	}
	.way {
		position: absolute;
		top: 36px;
		right: 42px;
		left: 32px;
		border-top: 2px dotted rgba(244, 236, 255, 0.34);
	}
	.rail {
		position: absolute;
		top: 10px;
		right: 88px;
		left: 14px;
		height: 40px;
		transition: transform 1.6s cubic-bezier(0.3, 0.1, 0.2, 1);
	}
	.ship {
		position: absolute;
		top: 0;
		left: 0;
		width: 50px;
		height: 38px;
		animation: flight-bob 3.4s ease-in-out infinite;
	}
	.hull {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
	.pet {
		position: absolute;
		top: -9px;
		left: 5px;
		width: 22px;
		height: 22px;
		object-fit: contain;
	}
	.anchor {
		position: absolute;
		right: -13px;
		bottom: -2px;
		width: 22px;
		height: 22px;
	}
	.is-quiet .ship {
		animation: none;
	}
	.is-quiet .hull,
	.is-quiet .pet {
		opacity: 0.72;
	}
	.words {
		position: absolute;
		bottom: 2px;
		left: 4px;
		right: 48px;
		overflow: hidden;
		font-size: 10.5px;
		font-weight: 600;
		line-height: 14px;
		text-overflow: ellipsis;
		text-shadow: 0 1px 2px rgba(20, 8, 50, 0.9);
		white-space: nowrap;
	}
	.port {
		position: absolute;
		bottom: 2px;
		right: 0;
		color: #cdbfea;
		font-size: 10.5px;
		font-weight: 600;
		line-height: 14px;
	}
	.lane:hover .port {
		color: #fff;
	}
	.is-quiet .words {
		color: #ffd58a;
	}
	/* on a phone three buttons beside the sky leave nothing of it: they go below */
	@container (max-width: 460px) {
		.flight.is-full {
			height: auto;
			flex-wrap: wrap;
			padding-bottom: 7px;
		}
		.is-full .lane {
			flex: 1 1 calc(100% - 50px);
			align-self: auto;
			height: 62px;
		}
		.is-full .stops-btn {
			flex: 1 1 0;
			padding: 0 4px;
		}
	}
	.stops-panel {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px 10px;
		border-radius: 12px;
		background: rgba(26, 17, 64, 0.92);
		color: #f4ecff;
	}
	.stop-chips {
		display: flex;
		gap: 6px;
		margin: 0;
		padding: 0;
		overflow-x: auto;
		list-style: none;
		scrollbar-width: none;
	}
	.stop-chips::-webkit-scrollbar {
		display: none;
	}
	.stop-chips button {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-height: 32px;
		padding: 2px 9px 2px 4px;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.1);
		color: #e4dcfa;
		font-size: 11px;
		font-weight: 600;
		white-space: nowrap;
	}
	.stop-chips button.is-on {
		background: #ffc83d;
		color: #2a1440;
	}
	.stop-chips img {
		width: 18px;
		height: 18px;
		object-fit: contain;
	}
	.stop-detail {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 2px 8px;
		font-size: 11.5px;
		line-height: 1.45;
	}
	.stop-detail small {
		color: #cdbfea;
		font-variant-numeric: tabular-nums;
	}
	.stop-detail p {
		flex: 1 0 100%;
		margin: 0;
		color: #ece6ff;
		overflow-wrap: anywhere;
	}
	.rescue {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px 10px;
		border-radius: 12px;
		background: #fff3d6;
		box-shadow: inset 0 0 0 1.5px #d98d1a;
		color: #4a2a05;
	}
	:global(.dark) .rescue {
		background: rgba(217, 141, 26, 0.16);
		box-shadow: inset 0 0 0 1px rgba(255, 200, 61, 0.45);
		color: #ffe2a8;
	}
	.rescue-head {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 11.5px;
		font-weight: 700;
	}
	.rescue-head img {
		width: 18px;
		height: 18px;
		flex: none;
	}
	.rescue-head span {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.rescue-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.rescue-actions button {
		min-height: 36px;
		padding: 0 11px;
		border-radius: 10px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 1.5px #2a1440;
		color: #2a1440;
		font-size: 12px;
		font-weight: 700;
	}
	.rescue-actions button.is-handoff {
		background: #fffdf8;
	}
	.rescue-ok {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 5px 10px;
		border-radius: 10px;
		background: #d5f7e4;
		color: #164935;
		font-size: 11.5px;
		font-weight: 700;
	}
	.rescue-ok img {
		width: 18px;
		height: 18px;
	}
	.rescue-ok span {
		flex: 1;
	}
	.rescue-ok button {
		min-width: 28px;
		min-height: 28px;
		border-radius: 999px;
	}
	@keyframes flight-bob {
		50% {
			transform: translateY(-2.5px) rotate(-1.5deg);
		}
	}
	@media (prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse) {
		.ship {
			animation: none;
		}
		.rail {
			transition: none;
		}
	}
</style>
