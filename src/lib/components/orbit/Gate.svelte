<script lang="ts">
	// 星门讨伐: four partners, turn by turn, through the star gates. How strong they are goes by
	// training and gear, and by how they really do in the model gateway; the gateway's own failures of
	// the week stand here as bosses.
	import { onDestroy, onMount, tick } from 'svelte';
	import type { FaultKind } from '$lib/apis/hermes';
	import { user } from '$lib/stores';
	import { artUrl } from './art';
	import { crewBook, crewOf, dutyWaiting, faultNames, liveOf, loadCrew, onDuty, roster } from './crew-live';
	import FaultRepair from './FaultRepair.svelte';
	import { beyondRepair, fixedNow, fixes, heldFixes, type Blame, type Mend } from './gate-repair';
	import { nearSynergyOf, synergiesOf } from './gate-synergy';
	import GateBag from './GateBag.svelte';
	import GateCrew from './GateCrew.svelte';
	import GateFight from './GateFight.svelte';
	import {
		bagOf, dustOf, elements, faultKey, faultSpoils, faultStage, fighterOf, fighters, gateSpoils, gateStage, gateStars, grownOf, MINE_FULL, type Mine, mines, mineSpoils, mineStage, openGate, openTier, parOf, planOf, powerFor, putPlan, rarities, riseReady, roundNames, ROUNDS, sets, type Sheet, sheetOf, slots, type Spoils, type Stage, stageId, STAGES, STARTERS, starsOf, stow, topLevel, towerSpoils, towerStage, twists, wornBy, worlds
	} from './gate-data';
	import type { Fight } from './gate-engine';
	import { heroFor, type HeroId, heroOf } from './heroes';
	import { loadTotals } from './records';
	import { masterBonus, weekOf } from './mastery';
	import { dayKey, hash } from './rand';
	import Errand from './Errand.svelte';
	import ErrandButton from './ErrandButton.svelte';
	import { add, addToday, atLeast, change, num, prefer, save, today } from './save';
	import { buzz, play } from './sfx';
	import { styleOf } from './styles';
	import { loadVoyages, voyages } from './voyages';
	import type { Place } from './ui';

	export let go: (place: Place) => void;

	const tabs = [
		{ id: 'road', name: '出征' },
		{ id: 'mine', name: '补给' },
		{ id: 'fault', name: '讨伐' },
		{ id: 'crew', name: '伙伴' },
		{ id: 'bag', name: '装备' }
	] as const;
	let tab: (typeof tabs)[number]['id'] = 'road';
	const admin = $user?.role === 'admin';
	const look = () => admin && document.visibilityState === 'visible' && void loadCrew(60_000);
	const clock = setInterval(look, 60_000);
	onMount(() => {
		look();
		void loadTotals(60_000);
		if (admin) void loadVoyages(60_000);
	});
	onDestroy(() => clearInterval(clock));

	// ---- who goes ----
	$: plan = planOf($save);
	$: bag = bagOf($save);
	$: awake = new Set(fighters.map((f) => f.id).filter((id) => STARTERS.includes(id) || crewOf(id, $roster)?.duty !== 'rest'));
	$: dutyIds = new Set(fighters.map((f) => f.id).filter((id) => {
		const one = crewOf(id, $roster);
		return Boolean(one && onDuty(one));
	}));
	$: liveMap = new Map(fighters.map((f) => [f.id, liveOf(crewOf(f.id, $roster))]));
	$: sheets = new Map<HeroId, Sheet>(fighters.map((f) => [f.id, sheetOf(f.id, grownOf($save, f.id), wornBy(plan, bag, f.id), liveMap.get(f.id))]));
	$: team = teamOf(plan.team, awake);
	$: synergies = synergiesOf(team, dutyIds);
	$: nearSynergy = nearSynergyOf(team);
	const teamOf = (kept: HeroId[], up: Set<HeroId>) => [...new Set([...kept.filter((id) => up.has(id)), ...STARTERS])].slice(0, 4);
	$: power = team.reduce((n, id) => n + sheets.get(id)!.power, 0);
	let picking = -1;
	function seat(id: HeroId) {
		const next = [...team];
		const had = next.indexOf(id);
		if (had >= 0) next[had] = next[picking];
		next[picking] = id;
		change((s) => putPlan(s, { ...planOf(s), team: next }));
		picking = -1;
		play('snap');
	}
	/** The strongest against this stage, one of them to keep the rest alive. */
	function best(stage: Stage) {
		const fears = new Set(stage.waves.flat().flatMap((f) => f.weak));
		const worth = (id: HeroId) => sheets.get(id)!.power * (fears.has(fighterOf(id).el) ? 1.25 : 1);
		const line = [...awake].sort((a, b) => worth(b) - worth(a));
		const keeper = line.find((id) => ['治疗', '护盾'].includes(fighterOf(id).job))!;
		const hit = line.filter((id) => id !== keeper && !['治疗', '护盾'].includes(fighterOf(id).job));
		change((s) => putPlan(s, { ...planOf(s), team: [...hit.slice(0, 3), keeper] }));
		play('snap');
	}

	// ---- where to ----
	type Trip = { stage: Stage } & (
		| { at: 'gate'; round: number; world: number; step: number }
		| { at: 'mine'; kind: Mine; tier: number; set: number }
		| { at: 'fault'; kind: FaultKind; model: string; seen: number }
		| { at: 'tower'; floor: number }
	);
	let trip: Trip | null = null;
	let fighting = false;
	let seed = 0;
	$: reached = Array.from({ length: ROUNDS }, (_, r) => r).filter((r) => openGate($save, r, 0, 0));
	let round = -1;
	let world = -1;
	$: if (round < 0 || world < 0) {
		round = reached.at(-1) ?? 0;
		world = worlds.map((_, w) => w).filter((w) => openGate($save, round, w, 0)).at(-1) ?? 0;
	}
	$: steps = Array.from({ length: STAGES }, (_, step) => ({ step, stage: gateStage(round, world, step), stars: starsOf($save, stageId(round, world, step)), open: openGate($save, round, world, step) }));
	$: worldStars = worlds.map((_, w) => Array.from({ length: STAGES }, (_, step) => starsOf($save, stageId(round, w, step))).reduce((a, b) => a + b, 0));

	const mineList = (Object.keys(mines) as Mine[]).map((kind) => ({ kind, ...mines[kind] }));
	$: most = openTier($save);
	$: tier = Math.min(most, Math.max(0, Number($save.pref['gt.tier'] ?? most)));
	$: coreSet = Math.min(7, Math.max(0, Number($save.pref['gt.set'] ?? 0)));
	$: mined = (kind: Mine) => $save && today($save, `gt.m.${kind}`);
	$: mineStars = (kind: Mine) => starsOf($save, mineStage(kind, tier, coreSet).id);

	$: level = Math.max(3, topLevel($save) + 2);
	$: faults = ($crewBook?.calls?.faults ?? [])
		.map((fault) => ({ ...fault, done: num($save, faultKey(fault.kind, fault.model)) >= fault.at, fixed: fixedNow(fault, mended) }))
		.sort((a, b) => Number(a.fixed) - Number(b.fixed) || Number(a.done) - Number(b.done) || b.at - a.at);
	$: open = faults.filter((fault) => !fault.done && !fault.fixed);
	/** what was put right, as the save has it */
	let mended = fixes();
	/** the fault one looks into, and the plan one fights with */
	let repairing: Blame | null = null;
	let repairPlan: Mend | null = null;
	let carried: { fault: Blame; mend: Mend } | null = null;
	let praised = '';
	$: if ($crewBook?.calls && !praised) void praise($crewBook.calls.faults);
	async function praise(list: Blame[]) {
		praised = ' ';
		await tick();
		const held = heldFixes(list);
		if (held.names.length) praised = `${held.names.join('、')} 修好以后一天没再犯${held.coins ? `，+${held.coins} 星币` : ''}`;
	}
	function repair(fault: Blame, plan: Mend | null = null) {
		repairing = fault;
		repairPlan = plan;
		play('tap');
	}
	function takeAlong(mend: Mend | null) {
		const fault = repairing;
		if (!fault) return;
		carried = mend ? { fault, mend } : null;
		repairing = null;
		plot(faultTrip(fault.kind, fault.model, fault.at));
	}
	const KINDS = Object.keys(faultNames) as FaultKind[];
	const drill = KINDS[hash(`drill.${dayKey()}`) % KINDS.length];
	$: drilled = today($save, 'gt.drill') > 0;
	$: floor = num($save, 'gt.tower') + 1;
	const week = weekOf();

	function plot(next: Trip) {
		trip = next;
		play('tap');
	}
	const faultTrip = (kind: FaultKind, model: string, seen: number): Trip => ({ at: 'fault', kind, model, seen, stage: faultStage(kind, level, faultNames[kind].name, `${kind}.${model}.${seen || dayKey()}`) });

	// ---- and back ----
	interface Result {
		won: boolean;
		stars: number;
		had: number;
		spoils: Spoils | null;
		ups: Array<{ id: HeroId; level: number }>;
		turns: number;
		lost: number;
		sweep?: true;
	}
	let result: Result | null = null;
	/** What a won trip brings; inside `change`. */
	function pay(s: typeof $save, t: Trip, stars: number): Spoils {
		const key = `gt.st.${t.stage.id}`;
		let got: Spoils;
		if (t.at === 'gate') got = gateSpoils(s, t.stage, t.world, !starsOf(s, t.stage.id));
		else if (t.at === 'mine') {
			got = mineSpoils(s, t.kind, t.tier, t.set, today(s, `gt.m.${t.kind}`) < MINE_FULL);
			addToday(s, `gt.m.${t.kind}`);
		} else if (t.at === 'fault') {
			got = faultSpoils(s, t.stage.level, !!t.model);
			if (t.model) atLeast(s, faultKey(t.kind, t.model), t.seen);
			else addToday(s, 'gt.drill');
			add(s, 'gt.faults');
			add(s, `gt.f.${t.kind}`);
			addToday(s, 'gatefault');
		} else {
			got = towerSpoils(s, t.floor);
			atLeast(s, 'gt.tower', t.floor);
		}
		got.coins = Math.round(got.coins * (1 + masterBonus(s, 'gate')));
		if (t.at === 'gate' || t.at === 'mine') atLeast(s, key, stars);
		add(s, 'gt.won');
		addToday(s, 'gate');
		stow(s, got, team);
		return got;
	}
	function settle(t: Trip, won: boolean, stars: number, extra: Pick<Result, 'turns' | 'lost' | 'sweep'>) {
		const before = new Map(team.map((id) => [id, grownOf($save, id).level]));
		const had = starsOf($save, t.stage.id);
		let spoils: Spoils | null = null;
		if (won) change((s) => (spoils = pay(s, t, stars)));
		const ups = team.flatMap((id) => (grownOf($save, id).level > before.get(id)! ? [{ id, level: grownOf($save, id).level }] : []));
		result = { won, stars, had, spoils, ups, ...extra };
		if (won) buzz(40);
	}
	function over(e: CustomEvent<Fight>) {
		const f = e.detail;
		if (!trip) return;
		fighting = false;
		change((s) => add(s, 'gt.n'));
		settle(trip, f.over === 'won', 1 + Number(f.lost === 0) + Number(f.turns <= parOf(trip.stage)), { turns: f.turns, lost: f.lost });
	}
	/** What was won with three stars need not be fought again, while it still pays double. */
	function sweep(kind: Mine) {
		const t: Trip = { at: 'mine', kind, tier, set: coreSet, stage: mineStage(kind, tier, coreSet) };
		trip = t;
		settle(t, true, 3, { turns: 0, lost: 0, sweep: true });
		play('chest');
	}
	function setOff() {
		seed = Math.floor(Math.random() * 4294967296);
		result = null;
		fighting = true;
		play('snap');
	}
	$: nextGate = nextOf(trip);
	function nextOf(t: Trip | null): Trip | null {
		if (t?.at === 'tower') return { at: 'tower', floor: t.floor + 1, stage: towerStage(t.floor + 1, week) };
		if (t?.at !== 'gate') return null;
		const [r, w, s] = t.step + 1 < STAGES ? [t.round, t.world, t.step + 1] : t.world + 1 < worlds.length ? [t.round, t.world + 1, 0] : [t.round + 1, 0, 0];
		return r < ROUNDS ? { at: 'gate', round: r, world: w, step: s, stage: gateStage(r, w, s) } : null;
	}
	function onward() {
		if (nextGate?.at === 'gate') [round, world] = [nextGate.round, nextGate.world];
		trip = nextGate;
		result = null;
	}
	const done = () => (trip = result = null);
	/** the real fault whose boss was just fought */
	$: beaten = trip?.at === 'fault' && trip.model ? faults.find((fault) => trip?.at === 'fault' && fault.kind === trip.kind && fault.model === trip.model && !fault.fixed) : undefined;
	/** a 真事卡 after a fight that was won: one for each */
	const THANKS = 30;
	let errand = false;
	let thanked = false;
	$: if (!result) thanked = false;
	function thank() {
		if (thanked) return;
		thanked = true;
		change((s) => add(s, 'gt.dust.in', THANKS));
	}

	$: waiting = dutyWaiting($save, $crewBook, admin ? $voyages : []).reduce((n, one) => n + one.points, 0);
	$: canRise = fighters.some((f) => awake.has(f.id) && riseReady($save, f.id));
	$: dots = { road: false, mine: false, fault: open.length > 0, crew: waiting > 0 || canRise, bag: false };
	const fearsOf = (stage: Stage) => [...new Set(stage.waves.flat().flatMap((f) => f.weak))];
	const ago = (at: number) => {
		const h = (Date.now() / 1000 - at) / 3600;
		return h < 1 ? '不到一小时前' : h < 24 ? `${Math.floor(h)} 小时前` : `${Math.floor(h / 24)} 天前`;
	};
	const n = (x: number) => Math.round(x).toLocaleString('en-US');
</script>

{#if fighting && trip}
	{#key seed}
		<GateFight stage={trip.stage} {seed} {dutyIds} team={team.map((id) => ({ sheet: sheets.get(id) ?? sheetOf(id, { level: 1, rise: 0 }, []), name: heroOf(id).name }))} on:over={over} on:quit={() => ((fighting = false), (trip = null))} />
	{/key}
{:else}
	<div class="g-tabs">
		{#each tabs as one (one.id)}
			<button type="button" aria-pressed={tab === one.id} data-halo-gate-tab={one.id} on:click={() => (tab = one.id)}>{one.name}{#if dots[one.id]}<i aria-label="有事可做"></i>{/if}</button>
		{/each}
	</div>
	<div class="g-roll" data-halo-gate={tab}>
		<div class="wrap">
			{#if tab === 'road'}
				<div class="sum"><span class="g-tag">{n(gateStars($save))} / {ROUNDS * worlds.length * STAGES * 3} 星</span><span class="g-tag">编队战力 {n(power)}</span>
					{#if reached.length > 1}<span class="rounds">{#each reached as r}<button type="button" class="pill" aria-pressed={round === r} on:click={() => ((round = r), (world = 0))}>{roundNames[r]}</button>{/each}</span>{/if}
				</div>
				{#if open.length}
					{@const leadFault = open[0]}
					<div class="g-card fault-banner" data-halo-gate-fault-banner={leadFault.kind}>
						<img src={artUrl(`boss-fault-${leadFault.kind}`)} alt="" />
						<div class="fault-banner-copy">
							<b>网关急报 · {faultNames[leadFault.kind].name}</b>
							<small>{leadFault.model} 近 7 天触发 {leadFault.n} 次{open.length > 1 ? `（共 ${open.length} 只待讨伐）` : ''}</small>
						</div>
						<div class="fault-banner-acts">
							<button type="button" class="g-btn is-small is-coral" data-halo-gate-fault-jump on:click={() => plot(faultTrip(leadFault.kind, leadFault.model, leadFault.at))}>直达讨伐</button>
							<button type="button" class="g-btn is-small" on:click={() => (tab = 'fault')}>全部 ({open.length})</button>
						</div>
					</div>
				{/if}
				<div class="worlds" role="group" aria-label="选一扇星门">
					{#each worlds as id, w (id)}
						{@const unlocked = openGate($save, round, w, 0)}
						<button type="button" class="world" aria-pressed={world === w} disabled={!unlocked} on:click={() => ((world = w), play('tap'))} data-halo-gate-world={w}>
							<img src={artUrl(id === 'space' ? 'gateway' : `bg-${id}`)} alt="" loading="lazy" />
							<b>{styleOf(id).name}</b><small>{unlocked ? `${worldStars[w]} / ${STAGES * 3} 星` : '还没开'}</small>
						</button>
					{/each}
				</div>
				<div class="steps">
					{#each steps as one (one.stage.id)}
						{@const boss = one.stage.waves.flat().find((f) => f.kind === 'boss')}
						{@const lead = boss ?? one.stage.waves.at(-1)?.at(-1)}
						<button type="button" class="g-card step" class:is-boss={!!boss} disabled={!one.open} on:click={() => plot({ at: 'gate', round, world, step: one.step, stage: one.stage })} data-halo-gate-step={one.step}>
							<img src={artUrl(lead?.art ?? '')} alt="" loading="lazy" class:is-dark={!one.open} />
							<span><b>{one.stage.name}</b><small>{one.open ? lead?.name : '先过前一关'}</small>
								<span class="stars" aria-label={`${one.stars} 颗星`}>{#each [1, 2, 3] as s}<img src={artUrl('icon-star')} alt="" class:is-off={one.stars < s} />{/each}</span>
							</span>
							<em class:is-hard={power < powerFor(one.stage.level) * 0.9}>{n(powerFor(one.stage.level))}</em>
						</button>
					{/each}
				</div>
				<p class="hint">右上角是建议战力。通一关得一颗星，没人倒下再一颗，在规定次数内打完再一颗。</p>
			{:else if tab === 'mine'}
				<div class="sum"><span class="g-tag"><img src={artUrl('icon-comet')} alt="" />星尘 {n(dustOf($save))}</span><span class="g-tag">编队战力 {n(power)}</span>
					<span class="rounds"><button type="button" class="pill" aria-label="降一级" disabled={tier < 1} on:click={() => change((s) => prefer(s, 'gt.tier', tier - 1))}>−</button><b>难度 {tier + 1} / {most + 1}</b><button type="button" class="pill" aria-label="升一级" disabled={tier >= most} on:click={() => change((s) => prefer(s, 'gt.tier', tier + 1))}>+</button></span>
				</div>
				<div class="mines">
					{#each mineList as { kind, ...mine } (kind)}
						{@const stage = mineStage(kind, tier, coreSet)}
						{@const times = mined(kind)}
						<section class="g-card mine" aria-label={mine.name}>
							<img src={artUrl(mine.art)} alt="" />
							<div>
								<b>{mine.name}</b><small>{mine.about}。今天前 {MINE_FULL} 次双倍，已打 {times} 次。建议战力 {n(powerFor(stage.level))}</small>
								{#if kind === 'core'}
									<select aria-label="要哪一套" value={coreSet} on:change={(e) => change((s) => prefer(s, 'gt.set', Number(e.currentTarget.value)))}>{#each sets as one, i}<option value={i}>{one.name}：{one.two}</option>{/each}</select>
								{/if}
							</div>
							<div class="acts">
								<button type="button" class="g-btn is-small is-gold" on:click={() => plot({ at: 'mine', kind, tier, set: coreSet, stage })} data-halo-gate-mine={kind}>出战</button>
								{#if mineStars(kind) >= 3 && times < MINE_FULL}<button type="button" class="g-btn is-small is-mint" on:click={() => sweep(kind)}>扫荡</button>{/if}
							</div>
						</section>
					{/each}
				</div>
				<p class="hint">三星通过的难度，双倍次数内可以直接扫荡。星门打得越深，补给难度开得越高。</p>
			{:else if tab === 'fault'}
				<section class="g-card">
					<div class="head"><h3>网关故障</h3><span class="g-tag">近 7 天</span></div>
					{#if praised.trim()}<p class="g-note" role="status">{praised}</p>{/if}
					{#if faults.length}
						<div class="faults">
							{#each faults as fault (`${fault.kind}.${fault.model}.${fault.channel}`)}
								{@const who = crewOf(heroFor(fault.model), $roster)}
								<div class="fault" class:is-done={fault.fixed || (fault.done && !!beyondRepair[fault.kind])}>
									<img src={artUrl(`boss-fault-${fault.kind}`)} alt="" loading="lazy" />
									<div class="fault-info"><b>{faultNames[fault.kind].name}</b><small>{who?.hero.name}（{fault.model}）{faultNames[fault.kind].what}，{fault.n} 次，{ago(fault.at)}</small><small class="do">{faultNames[fault.kind].do}</small></div>
									<div class="fault-acts">
										{#if fault.fixed}<span class="got">修好了</span>
										{:else if fault.done && beyondRepair[fault.kind]}<span class="got">打过了</span>
										{:else if fault.done}<span class="still"><small>打过了，故障还在</small><button type="button" class="g-btn is-small is-gold" on:click={() => repair(fault)} data-halo-gate-mend={fault.kind}>修线路</button></span>
										{:else if admin}<button type="button" class="g-btn is-small is-coral" on:click={() => repair(fault)} data-halo-gate-fault={fault.kind}>讨伐</button>
										{:else}<button type="button" class="g-btn is-small is-coral" on:click={() => plot(faultTrip(fault.kind, fault.model, fault.at))} data-halo-gate-fault={fault.kind}>讨伐</button>{/if}
										<button type="button" class="g-btn is-small" data-halo-gate-crew={fault.kind} on:click={() => go('crew')}>看调度塔 ›</button>
									</div>
								</div>
							{/each}
						</div>
					{:else}
						<p class="calmly">{$crewBook?.calls ? '近 7 天网关没有失败的调用，一只都没有。' : admin ? ($crewBook?.offline ?? '正在读网关的记录…') : '网关记录只有管理员看得到，可以打下面的演习。'}</p>
					{/if}
					<div class="fault is-drill">
						<img src={artUrl(`boss-fault-${drill}`)} alt="" loading="lazy" />
						<div><b>今日演习：{faultNames[drill].name}</b><small>不是真的故障，每天一只，奖励少一些</small></div>
						{#if drilled}<span class="got">明天再来</span>{:else}<button type="button" class="g-btn is-small" on:click={() => plot(faultTrip(drill, '', 0))} data-halo-gate-drill>演习</button>{/if}
					</div>
				</section>
				<section class="g-card tower">
					<img src={artUrl('bld-scope-1')} alt="" />
					<div><b>无尽回廊 · 第 {floor} 层</b><small>一层比一层难，每五层有首领和大奖。{num($save, 'gt.tower') ? `最高到过 ${num($save, 'gt.tower')} 层。` : ''}这周：{towerStage(floor, week).twists.map((t) => `${twists[t].name}（${twists[t].about}）`).join('、')}</small></div>
					<button type="button" class="g-btn is-small is-gold" on:click={() => plot({ at: 'tower', floor, stage: towerStage(floor, week) })} data-halo-gate-tower>进去</button>
				</section>
			{:else if tab === 'crew'}
				<GateCrew {sheets} {awake} {plan} {bag} {go} waiting={dutyWaiting($save, $crewBook, admin ? $voyages : [])} />
			{:else}
				<GateBag {plan} {bag} />
			{/if}
		</div>
	</div>

	{#if repairing}{#key `${repairing.kind}.${repairing.model}.${repairing.at}`}<FaultRepair fault={repairing} plan={repairPlan} beaten={num($save, faultKey(repairing.kind, repairing.model)) >= repairing.at} on:close={() => (repairing = null)} on:fight={(e) => takeAlong(e.detail)} on:fixed={() => (mended = fixes())} />{/key}{/if}
	{#if errand}<Errand boon={`${THANKS} 星尘`} back="回来" on:done={thank} on:close={() => (errand = false)} />{/if}
	{#if result && trip}
		<div class="g-veil"><div class="g-sheet" role="dialog" aria-label={result.won ? '打赢了' : '没打过'} data-halo-gate-result={result.won ? 'won' : 'lost'}>
			<img class="prize" src={artUrl(result.won ? 'icon-chest-open' : `hero-${team[0]}-0`)} alt="" />
			<h3>{result.sweep ? '扫荡好了' : result.won ? '打赢了' : '没打过'}</h3>
			{#if result.won && (trip.at === 'gate' || trip.at === 'mine') && !result.sweep}
				<p class="stars is-big">{#each [1, 2, 3] as s}<img src={artUrl('icon-star')} alt="" class:is-off={result.stars < s} />{/each}</p>
				<small class="row">{result.lost ? `倒下 ${result.lost} 位` : '没人倒下'} · 出手 {result.turns} 次（{parOf(trip.stage)} 次内得一颗星）</small>
			{/if}
			{#if result.spoils}
				<div class="loot">
					<span><img src={artUrl('icon-coin')} alt="星币" />+{n(result.spoils.coins)}</span>
					<span><img src={artUrl('icon-drill')} alt="经验" />+{n(result.spoils.xp)}</span>
					{#if result.spoils.dust}<span><img src={artUrl('icon-comet')} alt="星尘" />+{n(result.spoils.dust)}</span>{/if}
					{#if result.spoils.souls}<span><img src={artUrl('icon-soul')} alt="魂晶" />每人 {result.spoils.souls}</span>{/if}
					{#each result.spoils.gear as g (g.id)}<span style:background={`${rarities[g.rare].color}55`}><img src={artUrl(slots[g.slot].art)} alt="" /><small>{sets[g.set].name}</small></span>{/each}
				</div>
			{/if}
			{#if result.ups.length}<p><b>{result.ups.map((up) => `${heroOf(up.id).name} 升到 ${up.level} 级`).join('，')}</b></p>{/if}
			{#if !result.won}<p>建议战力 {n(powerFor(trip.stage.level))}，现在 {n(power)}。带上克制的属性（{fearsOf(trip.stage).map((el) => elements[el].name).join('、')}）先打失衡，或者去补给练一练。</p>{/if}
			<div class="g-acts">
				{#if result.won && trip.at === 'fault' && carried && carried.fault.kind === trip.kind && carried.fault.model === trip.model}<button type="button" class="g-btn is-gold" on:click={() => { const one = carried; done(); if (one) repair(one.fault, one.mend); carried = null; }} data-halo-gate-carry>照计划修线路</button>
				{:else if result.won && admin && beaten && !beyondRepair[beaten.kind]}<button type="button" class="g-btn is-gold" on:click={() => { const one = beaten; done(); if (one) repair(one); }} data-halo-gate-after>修线路</button>{/if}
				{#if result.won && nextGate}<button type="button" class="g-btn is-gold" on:click={onward}>下一关</button>{/if}
				{#if !result.won}<button type="button" class="g-btn is-gold" on:click={setOff}>再来一次</button>
				{:else if trip.at === 'mine' && !result.sweep}<button type="button" class="g-btn is-gold" on:click={setOff}>再打一次</button>{/if}
				{#if result.sweep && trip.at === 'mine' && mined(trip.kind) < MINE_FULL}<button type="button" class="g-btn is-gold" on:click={() => trip?.at === 'mine' && sweep(trip.kind)}>再扫一次（剩 {MINE_FULL - mined(trip.kind)}）</button>{/if}
				{#if trip.at === 'fault' && trip.model}<button type="button" class="g-btn is-sky" data-halo-gate-result-crew on:click={() => { done(); go('crew'); }}>去调度塔排查</button>{/if}
				<button type="button" class="g-btn" on:click={done}>好</button>
				{#if result.won && !thanked}<ErrandButton boon={`${THANKS} 星尘`} onOpen={() => (errand = true)} />{/if}
			</div>
		</div></div>
	{:else if trip}
		{@const need = powerFor(trip.stage.level)}
		<div class="g-veil"><div class="g-sheet brief" role="dialog" aria-label={`出战 ${trip.stage.name}`} data-halo-gate-brief>
			<h3>{trip.at === 'gate' ? `${styleOf(trip.stage.style).name} ${trip.stage.name}` : trip.stage.name}</h3>
			<p class:is-hard={power < need * 0.9}>建议战力 {n(need)}，编队 <b>{n(power)}</b></p>
			<div class="line">{#each trip.stage.waves as wave, i}<span class="g-tag">第 {i + 1} 波</span>{#each wave as f}<img src={artUrl(f.art)} alt={f.name} title={f.name} class:is-big={f.kind === 'boss'} />{/each}{/each}</div>
			<p class="fears">怕 {#each fearsOf(trip.stage) as el}<span class="g-tag"><img src={artUrl(`el-${el}`)} alt="" />{elements[el].name}</span>{/each}</p>
			{#if trip.stage.twists.length}<p><small>{trip.stage.twists.map((t) => `${twists[t].name}：${twists[t].about}`).join('；')}</small></p>{/if}
			<div class="seats">
				{#each team as id, i (id)}
					{@const fits = fearsOf(trip.stage).includes(fighterOf(id).el)}
					{@const lv = liveMap.get(id)}
					<button type="button" class="seat" aria-pressed={picking === i} aria-label={`第 ${i + 1} 位 ${heroOf(id).name}，换人`} on:click={() => (picking = picking === i ? -1 : i)} data-halo-gate-seat={i}>
						<img src={artUrl(`hface-${id}`)} alt="" />
						{#if lv && (lv.atk > 0 || lv.spd > 0)}<em class="live-dot" data-halo-gate-seat-live={id}>{lv.atk > 0 ? `攻+${lv.atk}%` : `速+${lv.spd}`}</em>{/if}
						<b>{heroOf(id).name}</b><small>{grownOf($save, id).level} 级</small><img class="el" class:is-fit={fits} src={artUrl(`el-${fighterOf(id).el}`)} alt={elements[fighterOf(id).el].name} />
					</button>
				{/each}
			</div>
			{#if synergies.length || nearSynergy}
				<div class="synergies" data-halo-gate-synergies>
					{#each synergies as syn (syn.id)}
						<span class="syn-chip" class:is-top={syn.tier === 2} title={syn.about} data-halo-gate-syn={syn.id}>
							<img src={artUrl(syn.icon)} alt="" />
							<b>{syn.name}</b>
							<small>{syn.about}</small>
						</span>
					{/each}
					{#if nearSynergy && synergies.length < 3}
						<small class="syn-hint">差 1 人凑「{nearSynergy.name}」：{nearSynergy.hint}</small>
					{/if}
				</div>
			{/if}
			{#if picking >= 0}
				<div class="bench" role="group" aria-label="换谁上">
					{#each fighters.filter((f) => awake.has(f.id)).sort((a, b) => (sheets.get(b.id)?.power ?? 0) - (sheets.get(a.id)?.power ?? 0)) as f (f.id)}
						{@const lv = liveMap.get(f.id)}
						<button type="button" class="seat is-small" aria-pressed={team.includes(f.id)} on:click={() => seat(f.id)}>
							<img src={artUrl(`hface-${f.id}`)} alt="" />
							{#if lv && (lv.atk > 0 || lv.spd > 0)}<em class="live-dot" data-halo-gate-bench-live={f.id}>{lv.atk > 0 ? `攻+${lv.atk}%` : `速+${lv.spd}`}</em>{/if}
							<b>{heroOf(f.id).name}</b><small>{f.job} {n(sheets.get(f.id)?.power ?? 0)}</small><img class="el" class:is-fit={fearsOf(trip.stage).includes(f.el)} src={artUrl(`el-${f.el}`)} alt={elements[f.el].name} />
						</button>
					{/each}
				</div>
			{/if}
			<div class="g-acts">
				<button type="button" class="g-btn is-coral" on:click={setOff} data-halo-gate-go>出战</button>
				<button type="button" class="g-btn is-mint" on:click={() => trip && best(trip.stage)}>推荐编队</button>
				<button type="button" class="g-btn" on:click={() => ((trip = null), (picking = -1))}>先不去</button>
			</div>
		</div></div>
	{/if}
{/if}

<style>
	.wrap {
		display: grid;
		gap: 12px;
		padding: 12px 12px 26px;
	}
	button {
		color: var(--ink);
	}
	.sum {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 7px;
	}
	.sum img,
	.fears img {
		width: 16px;
		height: 16px;
	}
	.rounds {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
		margin-left: auto;
		font-weight: 800;
	}
	.pill {
		min-width: 34px;
		min-height: 32px;
		padding: 0 10px;
		border: 2.5px solid var(--ink);
		border-radius: 99px;
		background: var(--paper);
		font-weight: 850;
		cursor: pointer;
	}
	.pill[aria-pressed='true'] {
		background: var(--gold);
	}
	.pill:disabled {
		opacity: 0.45;
	}
	.worlds {
		display: grid;
		grid-template-columns: repeat(8, minmax(0, 1fr));
		gap: 8px;
	}
	.world {
		min-width: 0;
		padding: 0 0 5px;
		overflow: hidden;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
		text-align: center;
		cursor: pointer;
	}
	.world[aria-pressed='true'] {
		background: var(--gold);
	}
	.world:disabled img {
		filter: grayscale(1) brightness(0.6);
	}
	.world img {
		width: 100%;
		height: 46px;
		border-bottom: 2.5px solid var(--ink);
		object-fit: cover;
	}
	.world b,
	.world small {
		display: block;
		overflow: hidden;
		padding: 0 3px;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.world b {
		font-size: 13px;
		font-weight: 900;
	}
	.world small {
		font-size: 11px;
	}
	@media (max-width: 899px) {
		.worlds {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}
	.steps {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 230px), 1fr));
		gap: 10px;
	}
	.step {
		position: relative;
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 84px;
		padding: 8px 12px;
		text-align: left;
		cursor: pointer;
	}
	.step.is-boss {
		background: #ffe9c9;
	}
	.step:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.step > img {
		width: 68px;
		height: 68px;
		object-fit: contain;
	}
	.step > img.is-dark {
		filter: brightness(0);
		opacity: 0.3;
	}
	.step > span {
		min-width: 0;
	}
	.step b {
		display: block;
		font-size: 17px;
		font-weight: 900;
	}
	.step small {
		display: block;
	}
	.step em {
		position: absolute;
		top: 7px;
		right: 10px;
		font-size: 12px;
		font-style: normal;
		font-weight: 850;
	}
	.is-hard {
		color: #c6352b;
	}
	.stars {
		display: inline-flex;
		gap: 2px;
		margin: 2px 0 0;
	}
	.stars img {
		width: 20px;
		height: 20px;
	}
	.stars .is-off {
		filter: grayscale(1) brightness(1.3);
		opacity: 0.4;
	}
	.stars.is-big img {
		width: 42px;
		height: 42px;
	}
	.hint,
	.calmly {
		margin: 0 3px;
		font-size: 12.5px;
		font-weight: 650;
		opacity: 0.85;
	}
	.mines {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 290px), 1fr));
		gap: 12px;
	}
	.mine {
		display: grid;
		grid-template-columns: 64px 1fr;
		align-items: center;
		gap: 8px 12px;
	}
	.mine > img {
		width: 64px;
		height: 64px;
		object-fit: contain;
	}
	.mine b {
		display: block;
		font-size: 16px;
		font-weight: 900;
	}
	.mine .acts {
		display: flex;
		grid-column: 1 / -1;
		gap: 9px;
	}
	.mine .acts .g-btn {
		flex: 1;
	}
	select {
		width: 100%;
		margin-top: 6px;
		padding: 5px 8px;
		border: 2.5px solid var(--ink);
		border-radius: 11px;
		background: #fff;
		color: var(--ink);
		font-size: 13px;
		font-weight: 750;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	h3 {
		margin: 0;
		font-size: 16px;
		font-weight: 900;
	}
	.faults {
		display: grid;
		gap: 4px;
	}
	.fault,
	.tower {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 11px;
		padding: 8px 0;
	}
	.fault-acts {
		display: flex;
		flex: none;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		margin-left: auto;
	}
	.fault + .fault,
	.fault.is-drill {
		border-top: 2px dashed rgba(42, 20, 64, 0.2);
	}
	.fault.is-done {
		opacity: 0.6;
	}
	.fault img,
	.tower > img {
		flex: none;
		width: 62px;
		height: 62px;
		object-fit: contain;
	}
	.fault > div:not(.fault-acts),
	.tower > div {
		flex: 1 1 160px;
		min-width: 0;
	}
	.fault b,
	.tower b {
		display: block;
		font-size: 15px;
		font-weight: 900;
	}
	.fault small {
		display: block;
		overflow-wrap: anywhere;
	}
	.fault .do {
		color: #7a4a14;
	}
	.fault .g-btn,
	.tower .g-btn,
	.got {
		flex: none;
	}
	.still {
		display: grid;
		flex: none;
		justify-items: end;
		gap: 3px;
	}
	.got {
		font-size: 12.5px;
		font-weight: 800;
		opacity: 0.75;
	}
	.tower {
		padding: 12px;
	}
	.prize {
		display: block;
		width: 112px;
		height: 112px;
		margin: -46px auto 0;
		object-fit: contain;
	}
	.row {
		display: block;
	}
	.loot {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 9px;
		margin-top: 11px;
	}
	.loot span {
		display: grid;
		justify-items: center;
		min-width: 70px;
		padding: 5px 9px;
		border: 3px solid var(--ink);
		border-radius: 15px;
		background: var(--paper);
		font-weight: 900;
	}
	.loot img {
		width: 38px;
		height: 38px;
		object-fit: contain;
	}
	.loot small {
		color: var(--ink);
	}
	.brief .line {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 5px;
	}
	.brief .line img {
		width: 44px;
		height: 44px;
		object-fit: contain;
	}
	.brief .line img.is-big {
		width: 76px;
		height: 76px;
	}
	.fears {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 5px;
		font-weight: 800;
	}
	.seats {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 7px;
		margin-top: 9px;
	}
	.bench {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(78px, 1fr));
		gap: 7px;
		max-height: 236px;
		margin-top: 9px;
		padding: 8px;
		overflow: auto;
		border: 2.5px solid var(--ink);
		border-radius: 16px;
		background: #efe6ff;
		overscroll-behavior: contain;
	}
	.seat {
		position: relative;
		display: grid;
		justify-items: center;
		min-width: 0;
		padding: 5px 3px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		cursor: pointer;
	}
	.seat[aria-pressed='true'] {
		background: var(--gold);
	}
	.seat > img:first-child {
		width: 50px;
		height: 50px;
		object-fit: cover;
	}
	.seat b {
		overflow: hidden;
		max-width: 100%;
		font-size: 12.5px;
		font-weight: 850;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.seat small {
		font-size: 11px;
	}
	.seat .el {
		position: absolute;
		top: 3px;
		right: 3px;
		width: 20px;
		height: 20px;
		opacity: 0.55;
	}
	.seat .el.is-fit {
		opacity: 1;
		transform: scale(1.2);
	}
	.seat .live-dot {
		position: absolute;
		top: 3px;
		left: 3px;
		padding: 0 4px;
		border: 1.5px solid var(--ink);
		border-radius: 999px;
		background: #ffe48a;
		color: var(--ink);
		font-size: 9px;
		font-style: normal;
		font-weight: 900;
		line-height: 1.35;
	}
	.fault-banner {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 10px;
		padding: 8px 12px;
		background: #fff2db;
	}
	.fault-banner img {
		width: 44px;
		height: 44px;
		object-fit: contain;
	}
	.fault-banner-copy {
		flex: 1 1 160px;
		min-width: 0;
	}
	.fault-banner-copy b {
		display: block;
		font-size: 14px;
		font-weight: 900;
	}
	.fault-banner-copy small {
		display: block;
		overflow-wrap: anywhere;
	}
	.fault-banner-acts {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-left: auto;
	}
	.synergies {
		display: grid;
		gap: 5px;
		margin-top: 8px;
		text-align: left;
	}
	.syn-chip {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 4px 8px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: #f2ebff;
		font-size: 11.5px;
	}
	.syn-chip.is-top {
		background: #fff2be;
	}
	.syn-chip img {
		flex: none;
		width: 18px;
		height: 18px;
		object-fit: contain;
	}
	.syn-chip b {
		flex: none;
		font-weight: 900;
		white-space: nowrap;
	}
	.syn-chip small {
		min-width: 0;
		color: var(--soft);
		font-size: 11px;
	}
	.syn-hint {
		display: block;
		text-align: center;
		font-size: 11px;
		color: var(--soft);
	}
</style>
