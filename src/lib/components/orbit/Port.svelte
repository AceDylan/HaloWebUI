<script lang="ts">
	import type { OrbitSave, RunnerVoyage } from '$lib/apis/hermes';
	import { onDestroy, onMount, tick } from 'svelte';
	import { getGalleryAlbums, type GalleryAlbum } from '$lib/apis/image-studio';
	import { cards, ownedOf } from './alchemy-data';
	import { artUrl } from './art';
	import { byDuty, crewBook, dutyNames, dutyWaiting, loadCrew, onDuty, roster, versionOf } from './crew-live';
	import { activeTidesOf } from './fishing-tide';
	import { heroDeeds } from './heroes';
	import { fixedNow } from './gate-repair';
	import { faultKey, ROUNDS, gateStars, STAGES, worlds } from './gate-data';
	import { TOWER_ALERT_COINS, towerLiveOf } from './live-boosts';
	import { incomeOf, noteRate, portLevel, portTitle, readLayout, buildingOf, takeIncome, waitingOf, type Item } from './base-data';
	import BaseView from './BaseView.svelte';
	import { cityRows, loadCity, recallCity } from './city-live';
	import {
		CRATES_KEPT,
		cratesOf,
		crew,
		MISSION_ALL_COINS,
		MISSION_COINS,
		missionDone,
		missionFar,
		missionMark,
		missionsNow,
		missionStreak,
		nameOfCrate,
		pilotLevel,
		ranks,
		takeCrates,
		takeMission,
		type Crate,
		type Fleet,
		type Loot,
		type Mission
	} from './orbit';
	import DayLog from './DayLog.svelte';
	import Errand from './Errand.svelte';
	import { errandsFor, errandsResting, loadErrands, nothingLeft, stock, stocked } from './errands';
	import { offPlays } from './off';
	import PilotFace from './PilotFace.svelte';
	import PlayOff from './PlayOff.svelte';
	import { dayKey } from './rand';
	import { change, num, save, today } from './save';
	import { buzz, play } from './sfx';
	import { featRows } from './feats';
	import { species } from './fishing-data';
	import { endings } from './bridge-data';
	import { endingsSeen } from './bridge-engine';
	import { captainLevel, captainNext, captainOf, handbookWaiting, standingOf, tracks } from './mastery';
	import { book, deeds, loadTotals, totals, weeks } from './records';
	import { maps } from './tower-data';
	import { chapters } from './voyage-data';
	import { loadToday, todayCounts } from './today';
	import { askErrand, calm, placeNames, type Place, yardCorner, yardLot } from './ui';
	import { loadVoyages } from './voyages';
	import Waits from './Waits.svelte';
	import { gainsOf, waitCount, waitsOf, waitsShown, type Gains } from './waits';
	import { wornOf } from './wear';
	import { hermesBackgroundRuns, user, workActivity } from '$lib/stores';
	import { pendingTakeoutCount, settleTakeoutsForCrates, takeoutRevision, type TakeoutSettlement } from './takeout-data';
	import { patPet, PET_PAT_COINS, PET_PAT_KEY, petGreetingOf, workPulsesOf } from './work-pulse';

	export let voyages: RunnerVoyage[];
	export let fleet: Fleet;
	export let go: (place: Place) => void;
	/** whether this account has background tasks */
	export let tasks = true;
	/** out of the port, to where a real mission is done */
	export let leaveTo: (mission: Mission) => void;
	/** open the in-port HaloWebUI workbench sheet (dispatch / quick note / quick memory) */
	export let onOpenOps: (() => void) | null = null;

	let pier: HTMLElement;
	let line = '';
	let talker = '';
	let lineLeft: ReturnType<typeof setTimeout>;
	let now = Date.now();
	const clock = setInterval(() => (now = Date.now()), 20_000);
	void loadToday();
	onDestroy(() => {
		clearInterval(clock);
		clearTimeout(lineLeft);
	});
	let opened: { crate: Crate; loot: Loot; takeouts: TakeoutSettlement[] } | null = null;
	let bulk: { count: number; loot: Loot; takeouts: TakeoutSettlement[] } | null = null;
	let all: { count: number; loot: Gains } | null = null;

	/** medals, stamps and weeks are told once what they are counted from was read: a partial answer
	 * would show too little, and a prize is taken by what is shown */
	let known = false;
	let albums: GalleryAlbum[] = [];
	let gone = false;
	onMount(() => {
		void Promise.all([loadTotals(30_000), tasks ? loadVoyages(30_000) : null, tasks ? loadCrew(30_000) : null]).finally(() => (known = true));
		if ($user?.id) void loadErrands($user.id, tasks);
		if (tasks) {
			recallCity();
			void loadCity();
		}
		getGalleryAlbums(localStorage.token).then(
			(found) => !gone && (albums = found.albums),
			() => undefined // the rest of the port does without it
		);
		return () => (gone = true);
	});
	$: duty = known ? dutyWaiting($save, $crewBook, voyages) : [];
	$: facts = {
		totals: known ? $totals : {},
		voyages,
		missions,
		counts: $todayCounts,
		albums,
		book: known ? $book : new Map<string, number>(),
		weeks: known ? $weeks : [],
		city: $cityRows,
		duty
	};
	$: waitsIn = (s: OrbitSave) =>
		waitsOf({
			...facts,
			save: s,
			rows: known ? featRows({ deeds: $deeds, totals: $totals, save: s, stamps: facts.book.size, portLevel: portLevel(s) }, tasks) : [],
			income: waitingOf(s, income.rate, now),
			now
		});
	$: waits = waitsIn($save);
	/** what lies behind 成就墙 alone */
	$: honors = waitCount(waits.filter((one) => one.id === 'feats' || one.id === 'stamps' || one.id === 'weeks'));
	$: supplies = waits.find((one) => one.id === 'hauls')?.count ?? 0;
	function takeAll() {
		const before = $save;
		let count = 0;
		now = Date.now();
		change((s) => {
			// what this brings can win a medal of its own: that one too
			for (let round = 0; round < 3; round++) {
				const list = waitsIn(s);
				count += waitCount(list);
				for (const one of list) one.take(s);
				if (!waitCount(list)) break;
			}
			noteRate(s, income.rate);
		});
		opened = bulk = null;
		all = { count, loot: gainsOf(before, $save) };
		play('chest');
		buzz(40);
	}

	/** 今天的航线: in the evening, once something was done today and it is not written down yet */
	const EVENING = 18;
	let charting = false;
	$: done4log = tasks && !$offPlays.has('daylog') && !today($save, 'daylog') && new Date(now).getHours() >= EVENING ? voyages.filter((one) => one.at * 1000 >= new Date(now).setHours(0, 0, 0, 0)).length : 0;
	let errand = false;
	/** the one of today's three that is an errand asks for it by name: then also with 真事卡 turned off */
	$: waitingErrands = errandsFor($save, $stock);
	$: errands = $offPlays.has('errand') ? [] : waitingErrands;
	$: if ($askErrand && $stocked) void deal();
	async function deal() {
		await tick();
		askErrand.set(false);
		if (waitingErrands.length) return void (errand = true);
		if (missions.some((m) => m.errand)) nothingLeft();
		say('港务台', errandsResting($save) ? '今天说好不再问了，真事卡明天再来。' : '这会儿没有一句话就能办完的事。');
	}

	const day = dayKey();
	$: missions = missionsNow($save, day, tasks);

	$: crates = cratesOf(voyages, $save);
	$: streak = missionStreak($save);
	$: claimed = missions.map((_, i) => today($save, missionMark(i)) > 0);
	$: allDone = claimed.every(Boolean);
	$: next = ranks[fleet.rank + 1];
	$: items = readLayout($save);
	$: income = incomeOf($save, items, fleet, $cityRows);
	$: waiting = waitingOf($save, income.rate, now);
	$: pendingTakeouts = ($takeoutRevision, $offPlays.has('takeout') ? 0 : pendingTakeoutCount($save, $hermesBackgroundRuns));
	$: liveTides = activeTidesOf({
		runningTasks: $hermesBackgroundRuns.length,
		runningWork: $workActivity.filter((w) => w.kind !== 'chat').length,
		today: $todayCounts,
		crewBook: $crewBook
	});
	$: liveTide = liveTides[0] ?? null;
	$: openFaults = ($crewBook?.calls?.faults ?? []).filter(
		(fault) => num($save, faultKey(fault.kind, fault.model)) < fault.at && !fixedNow(fault)
	).length;
	$: liveTowerAlert = towerLiveOf($roster, $crewBook, $save, Number($save.pref.pilot ?? 0), (fault) => fixedNow(fault)).alert;
	const count = (prefix: string) => Object.entries($save.n).filter(([k, v]) => k.startsWith(prefix) && v > 0).length;
	$: levels = Object.fromEntries(tracks.map((t) => [t.place, standingOf($save, t).level]));
	$: captain = captainLevel($save);
	$: toFetch = handbookWaiting($save, now);
	// who of the partners really works, by the gateway and by what HaloWebUI keeps
	$: up = byDuty($roster).filter(onDuty);
	$: asleep = $roster.filter((one) => one.duty === 'rest').length;
	$: deedsOfAll = heroDeeds($totals.models, fleet.tasks);
	$: pet = wornOf($save, 'pet');
	$: petGiftReady = Boolean(pet) && !today($save, PET_PAT_KEY);
	let petStep = 0;
	$: pulses = workPulsesOf({
		save: $save,
		todayCounts: $todayCounts,
		runningTasks: $hermesBackgroundRuns.length,
		runningWork: $workActivity.filter((w) => w.kind !== 'chat').length,
		crewBook: $crewBook,
		onDutyCount: up.length
	});
	/** The way into each game, and how far one has come in it. */
	$: doors = $save && ([
		{
			to: 'bridge',
			art: 'bend-cat',
			bg: 'bridge',
			far: num($save, 'br.n') ? `见过 ${endingsSeen($save)} / ${endings.length} 种结局` : '左右一划，当一班舰长'
		},
		{ to: 'voyage', art: 'ship-0', bg: 'space-2', far: count('star.') ? `已通 ${count('star.')} / ${chapters.length} 关` : '割草、升级、打首领' },
		{
			to: 'tower',
			art: 'tower-cannon',
			bg: 'space-1',
			far: liveTowerAlert && !liveTowerAlert.claimed
				? `网关警报待守 · +${TOWER_ALERT_COINS}`
				: count('td.star.')
					? `守住 ${count('td.star.')} / ${maps.length} 处`
					: '摆炮塔，挡虫群'
		},
		{
			to: 'gate',
			art: 'boss-fault-limit',
			bg: 'gateway',
			far: openFaults
				? `${openFaults} 只故障首领待讨伐`
				: gateStars($save)
					? `${gateStars($save)} / ${ROUNDS * worlds.length * STAGES * 3} 星`
					: '四人小队，回合制'
		},
		{ to: 'squad', art: 'squad-1', bg: 'space-3', far: num($save, 'sq.best') ? `最多赢 ${num($save, 'sq.best')} 轮` : '招人、升星、打擂台' },
		{ to: 'deck', art: 'bld-yard-1', bg: 'yard', far: num($save, 'dk.n') ? (num($save, 'dk.heat') ? `通关到危险 ${num($save, 'dk.heat')}` : `最深 ${num($save, 'dk.best')} 层`) : '爬塔组牌' },
		{
			to: 'fishing',
			art: 'fish-bluefin',
			bg: 'sea-0',
			far: `${liveTide ? `${liveTide.name}${liveTides.length > 1 ? `等 ${liveTides.length} 股` : ''} · ` : '图鉴 '}${species.filter((s) => num($save, `fish.${s.id}`) > 0).length} / ${species.length}`
		},
		{ to: 'diner', art: 'kit-chef', bg: 'diner', far: pendingTakeouts ? `${pendingTakeouts} 份随行便当待配` : num($save, 'dn.days') ? `开过 ${num($save, 'dn.days')} 晚` : '把鱼做成菜' },
		{ to: 'cargo', art: 'cargo-freighter', bg: 'space-0', far: num($save, 'cargo.sent') ? `送出 ${num($save, 'cargo.sent')} 船` : '定时任务来发船' },
		{ to: 'treasure', art: 'icon-chest-open', bg: 'cave', far: `叠叠乐第 ${num($save, 'stack.level') + 1} 关` },
		{
			to: 'alchemy',
			art: 'icon-cauldron',
			bg: 'lab',
			far: albums.some((a) => a.count > 0) && !today($save, 'alc.res')
				? '今日图库共鸣可领'
				: ownedOf($save).length
					? `卡册 ${ownedOf($save).length} / ${cards.length}`
					: '六类卡，配一张画'
		},
		{ to: 'crew', art: 'hero-index-1', bg: 'control', far: `${up.length} 位在岗${asleep ? `，${asleep} 位休眠` : ''}` },
		{ to: 'base', art: 'bld-dock-0', bg: 'space-3', far: `${portTitle(portLevel($save))} · ${portLevel($save)} 级` }
	] satisfies Array<{ to: Place; art: string; bg: string; far: string }>);

	function talk({ hero, who }: (typeof up)[number]) {
		say(hero.name, hero.lines[(hero.lines.indexOf(line) + 1) % hero.lines.length]);
		play('tap', 1 + (who % 6) * 0.1);
	}
	function greetPet() {
		if (!pet) return;
		let bonus = 0;
		change((s) => {
			bonus = patPet(s);
		});
		const msg = petGreetingOf(pet, $todayCounts, $hermesBackgroundRuns.length, up.length, petStep++);
		say(pet.name, bonus ? `${msg}（摸摸彩蛋 +${bonus} 星币）` : msg);
		play(bonus ? 'coin' : 'tap', 1.15);
		if (bonus) buzz(25);
	}
	function say(name: string, words: string) {
		talker = name;
		line = words;
		clearTimeout(lineLeft);
		lineLeft = setTimeout(() => (line = ''), 6000);
	}
	/** A building is the door to its game; the rest of the deck leads to 星港建设. */
	function knock(e: CustomEvent<{ item: Item | null; lot: string | null }>) {
		yardLot.set(e.detail.lot ?? '');
		if (e.detail.lot) yardCorner.set('city');
		go(buildingOf(e.detail.item?.kind ?? '')?.place ?? 'base');
	}
	function collect() {
		if (waiting < 1) return;
		change((s) => {
			takeIncome(s, waiting);
			noteRate(s, income.rate);
		});
		now = Date.now();
		play('coin');
		buzz(30);
	}

	function bring(list: Crate[]): { loot: Loot; takeouts: TakeoutSettlement[] } {
		let sum!: Loot;
		let takeouts: TakeoutSettlement[] = [];
		change((s) => {
			sum = takeCrates(s, list);
			takeouts = settleTakeoutsForCrates(s, list);
		});
		play('chest');
		buzz(40);
		return { loot: sum, takeouts };
	}
	function openOne() {
		const crate = crates[0];
		if (!crate) return;
		bulk = null;
		const got = bring([crate]);
		opened = { crate, loot: got.loot, takeouts: got.takeouts };
	}
	function openAll() {
		const list = crates;
		opened = null;
		const got = bring(list);
		bulk = { count: list.length, loot: got.loot, takeouts: got.takeouts };
	}

	function claim(i: number) {
		if (claimed[i] || !missionDone($save, missions[i], $todayCounts)) return;
		change((s) => void takeMission(s, i));
		play('coin');
		buzz(30);
	}
</script>

<div class="g-roll">
<section class="hero">
	<BaseView {items} fixed on:tap={knock} />
	{#if line}<div class="say" aria-live="polite"><b>{talker}</b>{line}</div>{/if}
	{#if pet}
		<button
			type="button"
			class="pet-dock"
			data-halo-port-pet={pet.id}
			title={petGiftReady ? `摸一摸${pet.name}（今日首次 +${PET_PAT_COINS} 星币）` : `和${pet.name}打招呼`}
			on:click={greetPet}
		>
			<img src={artUrl(pet.art)} alt={pet.name} />
			{#if petGiftReady}<i aria-label="今日互动星币"></i>{/if}
		</button>
	{/if}
	<div class="till">
		{#if crates.length}<button type="button" class="g-btn is-small" aria-label={`码头上有 ${crates.length} 个补给箱，去看看`} on:click={() => pier.scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' })}><img src={artUrl('icon-crate')} alt="" />{crates.length}</button>{/if}
		<button type="button" class="g-btn is-small is-gold" disabled={waiting < 1} on:click={collect}><img src={artUrl('icon-coin')} alt="星币" />{waiting < 1 ? '攒着呢' : `收 ${waiting}`}</button>
		<button type="button" class="g-btn is-small is-mint" on:click={() => go('base')}><img src={artUrl('icon-hammer')} alt="" />建设星港</button>
	</div>
	<span class="rank"><img src={artUrl('icon-cup')} alt="" />{ranks[fleet.rank][1]}</span>
</section>

<div class="wrap">
	{#if waitsShown(waits)}<Waits list={waits} {go} take={takeAll} />{/if}
	{#if pulses.length}
		<section class="g-card pulse" aria-label="今日真活联动" data-halo-port-pulse>
			<div class="pulse-head">
				<b>今日 HaloWebUI 真活已点亮 {pulses.length} 处星港联动</b>
				<small>点一下直达对应房间</small>
			</div>
			<div class="pulse-row">
				{#each pulses as item (item.id)}
					<button type="button" data-halo-port-pulse-item={item.id} title={item.detail} on:click={() => go(item.place)}>
						<img src={artUrl(item.art)} alt="" />
						<span><b>{item.label}</b><small>{item.detail}</small></span>
					</button>
				{/each}
			</div>
		</section>
	{/if}
	{#if errands.length}
		<section class="g-card errands" aria-label="真事卡" data-halo-port-errands>
			<img src={artUrl('icon-ticket')} alt="" />
			<div><b>有 {errands.length} 件真事等你一句话</b><small>{errands[0].from}：{errands[0].title.slice(0, 40)}</small></div>
			<button type="button" class="g-btn is-small is-sky" on:click={() => { errand = true; play('tap'); }}>顺手办了</button>
			<PlayOff id="errand" />
		</section>
	{/if}
	{#if done4log}
		<section class="g-card errands" aria-label="今天的航线" data-halo-port-daylog>
			<img src={artUrl('planet-6')} alt="" />
			<div><b>今天的航线</b><small>今天做完了 {done4log} 件，挑几件写进日志</small></div>
			<button type="button" class="g-btn is-small is-gold" on:click={() => { charting = true; play('tap'); }}>看看</button>
			<PlayOff id="daylog" />
		</section>
	{/if}
	<button type="button" class="g-card dress hand" on:click={() => go('mastery')} data-halo-port-mastery>
		<img src={artUrl('icon-hat')} alt="" />
		<span><b>舰长手册 · {captainOf(captain).name} {captain} 级</b><small>{captainNext(captain) ? `再升 ${(captainNext(captain)?.at ?? 0) - captain} 级是「${captainNext(captain)?.name}」。` : ''}每种玩法都有一百级，每周五张悬赏</small></span>
		{#if toFetch}<em class="num" aria-label={`有 ${toFetch} 份待领`}>{toFetch}</em>{/if}
	</button>
	{#if onOpenOps}
		<button type="button" class="g-card dress hand" on:click={onOpenOps} data-halo-port-hall-ops>
			<img src={artUrl('icon-blueprint')} alt="" />
			<span><b>指挥台</b><small>发指令、记笔记、查资料、看收件箱，都不用离开星港</small></span>
		</button>
	{/if}
	<nav class="games" aria-label="去哪玩">
		{#each doors as d (d.to)}
			<button type="button" style:--bg={`url(${artUrl(d.bg)})`} on:click={() => go(d.to)}>
				<img src={artUrl(d.art)} alt="" loading="lazy" />
				<span><b>{placeNames[d.to]}</b><small>{d.far}</small></span>
				{#if levels[d.to]}<em class="lvl" aria-label={`${levels[d.to]} 级`}>{levels[d.to]}</em>{/if}
			</button>
		{/each}
	</nav>

	<div class="two">
		<section class="g-card">
			<div class="head">
				<h3>今日三件事</h3>
				<span class="g-tag">{streak ? `连着 ${streak} 天` : '全做完再得一颗星糖'}</span>
			</div>
			{#each missions as m, i}
				{@const done = missionDone($save, m, $todayCounts)}
				<div class="mission" class:is-claimed={claimed[i]}>
					<img src={artUrl(m.icon)} alt="" />
					<div>
						<b>{m.text}</b>
						{#if !m.game}<small>{m.how}</small>{:else}<div class="g-bar"><i style:width={`${Math.min(100, (missionFar($save, m, $todayCounts) / m.need) * 100)}%`}></i></div>{/if}
					</div>
					{#if claimed[i]}
						<span class="got">领了</span>
					{:else if done}
						<button type="button" class="g-btn is-small is-gold" on:click={() => claim(i)}>
							<img src={artUrl('icon-coin')} alt="星币" />{MISSION_COINS}
						</button>
					{:else}
						<button type="button" class="g-btn is-small" on:click={() => (m.errand ? askErrand.set(true) : m.game ? go(m.game) : leaveTo(m))}>去做</button>
					{/if}
				</div>
			{/each}
			{#if allDone}<p class="fin">今天三件都做完了，多得 {MISSION_ALL_COINS} 星币和一颗星糖。</p>{/if}
		</section>

		<section class="g-card pier" bind:this={pier}>
			<div class="head">
				<h3>码头补给箱</h3>
				<span class="g-tag">{crates.length} / {CRATES_KEPT}</span>
			</div>
			{#if crates.length}
				<div class="stack" aria-hidden="true">
					{#each crates.slice(0, 5) as crate, i (crate.id)}
						<img src={artUrl('icon-crate')} alt="" style:--i={i} style:--s={0.8 + crate.size * 0.16} />
					{/each}
				</div>
				<p><b>{crew[crates[0].who].name}</b> 带回来的{nameOfCrate(crates[0])}<br /><small class="title">{crates[0].title}</small></p>
				<div class="acts">
					<button type="button" class="g-btn is-gold" on:click={openOne}>打开</button>
					{#if crates.length > 1}<button type="button" class="g-btn" on:click={openAll}>全部打开</button>{/if}
				</div>
			{:else}
				<img class="empty" src={artUrl('icon-chest')} alt="" />
				<p>码头空了。AI 每做完一件真任务，就会送来一个箱子，干得越久箱子越大。</p>
			{/if}
		</section>
	</div>

	<div class="two is-wide">
		<button type="button" class="g-card dress" on:click={() => go('feats')}>
			<img src={artUrl('icon-trophy')} alt="" />
			<span><b>{tasks ? '成就墙、集邮册、每周颁奖' : '成就墙'}</b><small>在 HaloWebUI 里真正做过的事，换成奖章{tasks ? '、邮票和奖杯' : ''}</small></span>
			{#if honors}<em class="num" aria-label={`有 ${honors} 样待领`}>{honors}</em>{/if}
		</button>
		<button type="button" class="g-card dress" on:click={() => go('dex')} data-halo-port-dex>
			<img src={artUrl('boss-quest-0')} alt="" />
			<span><b>战斗图鉴</b><small>给每个模块挑战场，看打倒过的怪，收各处的补给</small></span>
			{#if supplies}<em class="num" aria-label={`有 ${supplies} 份补给待领`}>{supplies}</em>{/if}
		</button>
		<button type="button" class="g-card dress" on:click={() => go('taste')}>
			<img src={artUrl('bld-scope-0')} alt="" />
			<span><b>我的眼光</b><small>出图、讨论、精答、审片时会碰到的玩法都在这里，还有你常挑谁</small></span>
		</button>
		<button type="button" class="g-card dress" on:click={() => go('wardrobe')}>
			<img src={artUrl('icon-mirror')} alt="" />
			<span><b>装扮间</b><small>给 HaloWebUI 里的任务条、头像、启动画面和完成音效换样子</small></span>
		</button>
	</div>
	<section class="crew" aria-label="在岗的伙伴">
		{#each up.slice(0, 6) as c (c.hero.id)}
			{@const n = deedsOfAll.get(c.hero.id) ?? num($save, `gt.duty.${c.hero.id}`)}
			{@const lv = pilotLevel(n)}
			{@const did = [c.tasks.today ? `${c.tasks.today} 件任务` : '', c.calls.today.n ? `${c.calls.today.n} 次调用` : '', !c.calls.today.n && c.said.today ? `${c.said.today} 次回答` : ''].filter(Boolean).join('、')}
			<button type="button" class="g-card" style:--tint={c.hero.tint} on:click={() => talk(c)} data-halo-port-hand={c.hero.id}>
				<span class="pic">{#if c.who < 3}<PilotFace who={c.who} frame={wornOf($save, 'frame', c.who)} size={68} />{:else}<img src={artUrl(`hface-${c.hero.id}`)} alt="" loading="lazy" />{/if}</span>
				<span class="who">
					<b>{c.hero.name}</b><small>{c.hero.role}</small><i class:is-busy={c.duty === 'busy'}>{dutyNames[c.duty]}</i>
				</span>
				<span class="lv">
					<span class="g-tag">{n ? `Lv.${lv}` : '新来的'}</span>
					<span class="g-bar"><i style:width={`${n ? ((n - (lv - 1) ** 2) / (lv ** 2 - (lv - 1) ** 2)) * 100 : 0}%`} style:background={c.hero.color}></i></span>
				</span>
				<small>今天 {did || '还没开工'}{c.last ? ` · ${versionOf(c.last)}` : ''}</small>
			</button>
		{/each}
		<button type="button" class="g-card all" on:click={() => go('crew')} data-halo-port-crew>
			<b>调度塔</b><small>{up.length} 位在岗{asleep ? `，${asleep} 位休眠` : ''}。谁接的哪个模型、哪条渠道，跑了多少次，都在这里</small>
		</button>
	</section>
	<p class="foot">
		共完成 {fleet.total} 件真任务{#if next} · 再 {next[0] - fleet.total} 件升为「{next[1]}」{/if}
	</p>
</div>
</div>

{#if charting && $user?.id}<DayLog owner={$user.id} on:close={() => (charting = false)} />{/if}
{#if errand}<Errand more back="回大厅" on:close={() => (errand = false)} />{/if}
{#if opened || bulk || all}
	{@const loot = opened ? opened.loot : (bulk?.loot ?? all?.loot)}
	{@const takeouts = opened ? opened.takeouts : (bulk?.takeouts ?? [])}
	<div class="g-veil">
		<div class="g-sheet" role="dialog" aria-label={all ? '收下的奖励' : '补给箱'}>
			<img class="prize" src={artUrl('icon-chest-open')} alt="" />
			{#if opened}
				<h3>{crew[opened.crate.who].name} 的{nameOfCrate(opened.crate)}</h3>
				<p class="title">{opened.crate.title}</p>
			{:else if bulk}
				<h3>打开了 {bulk.count} 个补给箱</h3>
			{:else}
				<h3>{all?.count} 样都收下了</h3>
			{/if}
			{#if loot}
				<div class="loot">
					<span><img src={artUrl('icon-coin')} alt="星币" />+{loot.coins}</span>
					{#if all?.loot.alloy}<span><img src={artUrl('icon-alloy')} alt="合金" />+{all.loot.alloy}</span>{/if}
					{#if loot.shrimp}<span><img src={artUrl('icon-shrimp')} alt="蓝虾饵" />+{loot.shrimp}</span>{/if}
					{#if loot.shards}<span><img src={artUrl('icon-star')} alt="" />星牌碎片 ×{loot.shards}</span>{/if}
					{#if loot.candy}<span><img src={artUrl('icon-candy')} alt="星糖" />+{loot.candy}</span>{/if}
				</div>
			{/if}
			{#if takeouts.length}
				<p class="takeout-note" data-halo-port-takeout-settled>
					便当送达：{takeouts.map((t) => `「${t.specialty.name}」+${t.coins} 星币`).join('；')}
				</p>
			{/if}
			<div class="g-acts">
				{#if opened && crates.length}
					<button type="button" class="g-btn is-gold" on:click={openOne}>再开一个（还有 {crates.length}）</button>
				{/if}
				<button type="button" class="g-btn" on:click={() => (opened = bulk = all = null)}>{all ? '好' : '收下'}</button>
			</div>
		</div>
	</div>
{/if}

<style>
	.errands {
		display: flex;
		align-items: center;
		gap: 10px;
		background: #dff2ff;
	}
	.errands > img {
		width: 40px;
	}
	.errands div {
		flex: 1;
		min-width: 0;
	}
	.errands b,
	.errands small {
		display: block;
	}
	.errands small {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.hero {
		position: relative;
		height: clamp(230px, 42dvh, 380px);
		border-bottom: 3px solid var(--ink);
	}
	.till {
		position: absolute;
		right: 12px;
		bottom: 14px;
		display: flex;
		gap: 9px;
	}
	.pet-dock {
		position: absolute;
		left: 12px;
		bottom: 12px;
		display: grid;
		place-items: center;
		width: 54px;
		height: 54px;
		padding: 4px;
		border: 3px solid var(--ink);
		border-radius: 50%;
		background: var(--paper);
		box-shadow: 0 4px 0 var(--ink);
		cursor: pointer;
	}
	.pet-dock img {
		width: 42px;
		height: 42px;
		object-fit: contain;
	}
	.pet-dock i {
		position: absolute;
		top: -3px;
		right: -3px;
		width: 14px;
		height: 14px;
		border: 2px solid var(--ink);
		border-radius: 50%;
		background: var(--gold);
	}
	.pulse {
		display: grid;
		gap: 8px;
		background: linear-gradient(120deg, #e7f6ff, #f3eaff);
	}
	.pulse-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 4px 10px;
	}
	.pulse-head b {
		font-size: 14.5px;
		font-weight: 900;
	}
	.pulse-row {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(185px, 100%), 1fr));
		gap: 7px;
	}
	.pulse-row button {
		display: flex;
		align-items: center;
		gap: 7px;
		padding: 5px 8px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.pulse-row img {
		width: 28px;
		height: 28px;
		flex: none;
		object-fit: contain;
	}
	.pulse-row span {
		min-width: 0;
	}
	.pulse-row b,
	.pulse-row small {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.pulse-row b {
		font-size: 13px;
		font-weight: 900;
	}
	/* a phone: the names side by side, so that the rooms below do not slip a whole screen down */
	@media (max-width: 599px) {
		.pulse-row {
			grid-template-columns: 1fr 1fr;
		}
		.pulse-row small {
			display: none;
		}
	}
	.say {
		position: absolute;
		top: 12px;
		left: 12px;
		max-width: min(320px, 62%);
		padding: 7px 12px;
		border: 3px solid var(--ink);
		border-radius: 16px 16px 16px 4px;
		background: var(--paper);
		font-weight: 650;
	}
	.say b {
		display: block;
		font-size: 12px;
	}
	.rank {
		position: absolute;
		top: 12px;
		right: 12px;
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 3px 12px 3px 5px;
		border: 3px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		font-weight: 900;
	}
	.rank img {
		width: 24px;
	}
	.wrap {
		display: grid;
		gap: 14px;
		padding: 14px;
	}
	.games {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 11px;
	}
	@media (min-width: 600px) {
		.games {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}
	@media (min-width: 900px) {
		.games {
			grid-template-columns: repeat(6, minmax(0, 1fr));
		}
	}
	.games .lvl {
		position: absolute;
		top: 6px;
		left: 6px;
		min-width: 26px;
		padding: 0 6px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		font-size: 12px;
		font-style: normal;
		font-weight: 900;
		text-align: center;
	}
	.hand {
		background: linear-gradient(120deg, #fff3c4, #ffe0c9);
	}
	.games button {
		position: relative;
		display: grid;
		justify-items: center;
		align-content: end;
		min-width: 0;
		padding: 8px 7px 7px;
		border: 3px solid var(--ink);
		border-radius: 20px;
		background: var(--bg) center / cover;
		box-shadow: 0 5px 0 var(--ink);
		color: var(--ink);
		cursor: pointer;
		transition: transform 0.06s, box-shadow 0.06s;
	}
	.games button:active {
		transform: translateY(4px);
		box-shadow: 0 1px 0 var(--ink);
	}
	.games img {
		width: 76px;
		height: 70px;
		object-fit: contain;
	}
	.games span {
		width: 100%;
		padding: 3px 4px;
		border: 3px solid var(--ink);
		border-radius: 13px;
		background: var(--paper);
		text-align: center;
	}
	.games b {
		display: block;
		font-size: 15.5px;
		font-weight: 900;
		line-height: 1.3;
	}
	.games small {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.two {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
		gap: 14px;
	}
	.two.is-wide {
		grid-template-columns: repeat(auto-fit, minmax(min(340px, 100%), 1fr));
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 8px;
	}
	h3 {
		margin: 0;
		font-size: 16px;
		font-weight: 900;
	}
	.mission {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 7px 0;
	}
	.mission > img {
		width: 38px;
		height: 38px;
		margin-right: -3px;
		object-fit: contain;
	}
	.mission > div {
		flex: 1;
		min-width: 0;
	}
	.mission b {
		display: block;
		margin-bottom: 3px;
	}
	.mission.is-claimed {
		opacity: 0.55;
	}
	.got,
	.fin {
		font-weight: 800;
	}
	.fin {
		margin: 6px 0 0;
	}
	.pier {
		text-align: center;
	}
	.pier p {
		margin: 4px 0 8px;
	}
	.stack {
		display: flex;
		justify-content: center;
		height: 74px;
	}
	.stack img {
		width: 74px;
		height: 74px;
		margin: 0 -9px;
		object-fit: contain;
		transform: rotate(calc((var(--i) - 2) * 5deg)) scale(var(--s));
	}
	.empty {
		display: block;
		width: 70px;
		margin: auto;
	}
	.title {
		display: -webkit-box;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
	}
	.acts {
		display: flex;
		justify-content: center;
		gap: 10px;
		padding-bottom: 4px;
	}
	.crew {
		display: grid;
		/* beside the face: the longest name, its role and 正在忙 in one line */
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 268px), 1fr));
		gap: 12px;
	}
	.crew button {
		display: grid;
		grid-template-columns: 68px 1fr;
		gap: 4px 10px;
		align-items: center;
		background: var(--tint);
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.pic {
		grid-row: span 2;
	}
	.pic > img {
		width: 68px;
		height: 68px;
		object-fit: cover;
	}
	.who b,
	.who i {
		flex: none;
		white-space: nowrap;
	}
	.who small {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.who i {
		margin-left: auto;
		padding: 0 7px;
		border: 2px solid var(--ink);
		border-radius: 99px;
		background: #bff0d6;
		font-size: 11px;
		font-style: normal;
		font-weight: 850;
	}
	.who i.is-busy {
		background: var(--gold);
	}
	.crew button.all {
		display: block;
		grid-column: 1 / -1;
		background: #e6ddff;
	}
	.all b {
		display: block;
		font-size: 16px;
		font-weight: 900;
	}
	.dress {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 8px 14px;
		background: #ffe3f1;
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.dress img {
		width: 54px;
	}
	.dress > span:nth-child(2) {
		flex: 1;
		min-width: 0;
	}
	.num {
		display: grid;
		flex: none;
		place-items: center;
		min-width: 30px;
		height: 30px;
		padding: 0 8px;
		border: 2.5px solid var(--ink);
		border-radius: 999px;
		background: var(--coral);
		color: #fff;
		font-size: 14px;
		font-style: normal;
		font-weight: 900;
	}
	.dress b {
		display: block;
		font-size: 16px;
		font-weight: 900;
	}
	.who {
		display: flex;
		align-items: baseline;
		gap: 6px;
	}
	.lv {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.lv .g-tag {
		background: var(--paper);
	}
	.lv .g-bar {
		flex: 1;
	}
	.who b {
		font-size: 15px;
		font-weight: 900;
	}
	.crew button > small {
		grid-column: 1 / -1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.foot {
		margin: 0;
		text-align: center;
		font-weight: 700;
	}
	.prize {
		width: 130px;
		margin: -50px auto 0;
		display: block;
	}
	.loot {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 12px;
		margin-top: 10px;
	}
	.loot span {
		display: grid;
		justify-items: center;
		min-width: 74px;
		padding: 6px 10px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
		font-weight: 900;
	}
	.loot img {
		width: 42px;
	}
	.takeout-note {
		margin: 10px 0 0;
		padding: 6px 10px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: #fff3cc;
		font-size: 12.5px;
		font-weight: 800;
	}
</style>
