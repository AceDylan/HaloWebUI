<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { hermesBackgroundRuns, workActivity } from '$lib/stores';
	import { artUrl, fitCanvas } from './art';
	import { crewBook } from './crew-live';
	import Errand from './Errand.svelte';
	import { errandsFor, stock as errandStock } from './errands';
	import FishTank from './FishTank.svelte';
	import { activeTidesOf, tideRadarOf } from './fishing-tide';
	import { offPlays } from './off';
	import { loadToday, todayCounts } from './today';
	import { covered } from './ui';
	import {
		baits,
		caughtOf,
		fishStars,
		gradeOf,
		hourNames,
		hourOf,
		KNOWN,
		knownOf,
		openZones,
		orderDone,
		ordersOf,
		payOf,
		rarities,
		species,
		starPay,
		tackle,
		tackleCost,
		tackleIds,
		TACKLE_MAX,
		weatherOf,
		weathers,
		ZONE_COINS,
		zones,
		type Bait,
		type Order,
		type Species,
		type Swimmer,
		type TackleId
	} from './fishing-data';
	import { aimCamera, cameraFor, drawFishing, loadFishing, type Camera, type FishingArt } from './fishing-draw';
	import { back, FEVER_COMBO, jiggle, openPond, press, release, tick, type Phase, type Pond } from './fishing-engine';
	import { masterBonus } from './mastery';
	import { crew } from './orbit';
	import { dayKey } from './rand';
	import { add, addToday, atLeast, buy, change, coinsOf, earn, num, own, prefer, save, stockOf, today } from './save';
	import { buzz, play } from './sfx';


	type Sheet = '' | 'zone' | 'order' | 'shop' | 'tank' | 'album';
	interface Catch {
		one: Swimmer;
		coins: number;
		stars: number;
		fresh: boolean;
		record: boolean;
		perfect: boolean;
		chest: { coins: number; candy: number } | null;
		/** the star its kind has reached with this one */
		star: number;
	}

	const pilot = Math.max(0, Math.min(2, Number($save.pref.pilot ?? 2)));
	const day = dayKey();

	let canvas: HTMLCanvasElement;
	let sheet: Sheet = '';
	let pond: Pond | null = null;
	let art: FishingArt | null = null;
	let phase: Phase = 'idle';
	let held = false;
	let combo = 0;
	let jiggleCooling = false;
	let big: Catch | null = null;
	let small: Catch | null = null;
	let smallLeft = 0;
	let tip = '';
	let tipLeft = 0;
	/** 漂流瓶: a 真事卡 that came up with the catch. Not before a few fish, then now and then. */
	const BOTTLE_AFTER = 4;
	let bottle: '' | 'found' | 'open' = '';
	let sinceBottle = 0;
	function bob() {
		if (++sinceBottle < BOTTLE_AFTER || Math.random() > 0.4 || $offPlays.has('errand') || !errandsFor($save, $errandStock).length) return;
		sinceBottle = 0;
		bottle = 'found';
	}
	let looked: Species | null = null;
	let now = new Date();
	let frame = 0;

	$: open = openZones($save);
	$: zone = open[Number($save.pref.zone ?? 0)] ? Number($save.pref.zone ?? 0) : 0;
	$: hour = hourOf(now);
	$: weather = weatherOf(now);
	$: tides = activeTidesOf({
		runningTasks: $hermesBackgroundRuns.length,
		runningWork: $workActivity.filter((w) => w.kind !== 'chat').length,
		today: $todayCounts,
		crewBook: $crewBook
	});
	let tidePick = '';
	$: tide = tides.find((t) => t.weather === tidePick) ?? tides[0] ?? null;
	function cycleTide() {
		if (tides.length < 2) return;
		const i = Math.max(0, tides.findIndex((t) => t.weather === tide?.weather));
		const next = tides[(i + 1) % tides.length];
		tidePick = next.weather;
		play('tap', 1.1);
		say(`已切换至${next.name}（${next.reason}）：${next.bonus}`);
	}
	$: tideRadar = tideRadarOf(tide, zone, $save, open);
	$: tideSub = (() => {
		if (!tide) return '';
		const top = tideRadar.here[0];
		if (tideRadar.hasExclusiveHere && top) {
			return `稀客：${top.species.name}${top.caught ? '（已入图鉴）' : '（未解锁！）'}`;
		}
		return tide.reason;
	})();
	$: bait = baitNow($save.pref.bait as Bait);
	$: gear = { rod: num($save, 'rod'), reel: num($save, 'reel') };
	$: found = caughtOf($save).length;
	$: orders = ordersOf(day, open.filter(Boolean).length);
	$: delivered = orders.map((_, i) => today($save, `order.${i}`) > 0);
	$: ordersReady = orders.some((o, i) => orderDone($save, o) && !delivered[i]);
	$: coins = coinsOf($save);
	$: void setScene(zone);
	$: if (pond) {
		pond.scene.hour = hour;
		pond.scene.weather = weather;
		pond.scene.tide = tide?.weather ?? null;
		pond.scene.bait = bait;
		pond.scene.lure = num($save, 'lure');
		pond.scene.charm = num($save, 'charm');
		pond.gear = gear;
		pond.fever = combo >= FEVER_COMBO;
	}

	function baitNow(wanted: Bait): Bait {
		return wanted !== 'worm' && baits[wanted] && stockOf($save, wanted) > 0 ? wanted : 'worm';
	}
	const useBait = (id: Bait) => {
		if (id !== 'worm' && stockOf($save, id) < 1) {
			sheet = 'shop';
			return;
		}
		change((s) => prefer(s, 'bait', id));
		play('tap');
	};

	async function setScene(to: number) {
		pond = null;
		art = null;
		const got = await loadFishing(to, pilot);
		if (to !== zone) return;
		art = got;
		pond = openPond({ zone: to, hour, weather, tide: tide?.weather ?? null, bait }, gear);
	}

	function say(text: string) {
		tip = text;
		tipLeft = 1.9;
	}

	function land(one: Swimmer, perfect: boolean, chest: boolean) {
		const id = one.species.id;
		const fresh = !num($save, `fish.${id}`);
		const record = !fresh && one.cm > num($save, `cm.${id}`);
		const stars = gradeOf(one.size);
		combo++;
		const nth = num($save, `fish.${id}`) + 1;
		const star = starPay(one.species, nth);
		const dear = 1 + num($save, 'chill') * 0.02 + masterBonus($save, 'fishing');
		const coins = Math.round(payOf(one, perfect, combo) * dear) + (fresh ? rarities[one.species.rarity].pay * 2 : 0) + star;
		const box = chest ? { coins: 60 + Math.round(Math.random() * 90) + one.species.zone * 30, candy: Math.random() < 0.25 ? 1 : 0 } : null;
		change((s) => {
			add(s, `fish.${id}`);
			atLeast(s, `cm.${id}`, one.cm);
			if (one.shiny) add(s, `shiny.${id}`);
			atLeast(s, 'fish.combo', combo);
			addToday(s, 'fish');
			addToday(s, `f.${id}`);
			addToday(s, `z.${one.species.zone}`);
			if (one.species.rarity > 0) addToday(s, 'rare');
			if (stars >= 3) addToday(s, 'gold');
			if (!num(s, 'tank.at')) atLeast(s, 'tank.at', Math.floor(Date.now() / 1000));
			earn(s, coins + (box?.coins ?? 0));
			if (box) add(s, 'candy.in', box.candy);
		});
		const got: Catch = { one, coins, stars, fresh, record, perfect, chest: box, star: star ? knownOf(nth) : 0 };
		if (fresh || star || one.shiny || one.species.rarity > 1 || stars === 4 || box) {
			big = got;
			play('win');
			buzz([40, 40, 80]);
		} else {
			small = got;
			smallLeft = 2.6;
			play('coin');
			buzz(30);
		}
		bob();
	}

	function down(e: PointerEvent) {
		if (!pond || big || sheet || bottle === 'open' || $covered) return;
		canvas.setPointerCapture?.(e.pointerId);
		push();
	}
	function push() {
		if (!pond || held) return;
		held = true;
		const was = pond.phase;
		press(pond);
		if (was === 'idle') play('tap');
	}
	function up() {
		if (!held) return;
		held = false;
		if (!pond) return;
		if (pond.phase === 'charge' && bait !== 'worm') change((s) => add(s, `${bait}.out`));
		release(pond);
	}
	function onKey(e: KeyboardEvent) {
		if (sheet || bottle === 'open' || $covered || e.target instanceof HTMLButtonElement) return;
		if ((e.code === 'KeyJ' || e.code === 'ArrowUp') && phase === 'wait') {
			e.preventDefault();
			if (!e.repeat) jiggleRod();
			return;
		}
		if (e.code !== 'Space') return;
		e.preventDefault();
		if (e.repeat) return;
		if (big) big = null;
		else push();
	}
	function jiggleRod() {
		if (!pond) return;
		const res = jiggle(pond);
		if (res === 'lured') {
			jiggleCooling = true;
			buzz(14);
			say('轻抖浮漂，吸引附近的鱼游过来了');
		} else if (res === 'nibbling') {
			say('鱼正在试探啄钩，稳住等沉漂');
		} else if (res === 'cooling') {
			play('no');
		}
	}

	function hear() {
		if (!pond) return;
		for (const sound of pond.sounds) {
			play(sound);
			if (sound === 'bite') buzz([50, 30, 70]);
			else if (sound === 'nibble') buzz(12);
		}
		pond.sounds.length = 0;
		const out = pond.out;
		if (!out) return;
		pond.out = null;
		if (out.kind === 'caught') return land(out.one, out.perfect, out.chest);
		if (out.kind === 'empty') return;
		if (out.kind === 'lost') {
			combo = 0;
			say(`${out.one.species.rarity > 1 ? '好可惜，是条大的' : '脱钩了'}，再来`);
			play('lose');
		} else say(out.kind === 'early' ? '太早了，等它把浮漂拖下去' : '慢了一点，它跑了');
	}

	onMount(() => {
		void loadToday(30_000);
		const ctx = canvas.getContext('2d', { alpha: false });
		const cam: Camera = { x: 0, k: 1 };
		let last = performance.now();
		let reelAt = 0;
		const loop = (t: number) => {
			frame = requestAnimationFrame(loop);
			const dt = Math.min(0.05, (t - last) / 1000);
			last = t;
			tipLeft = Math.max(0, tipLeft - dt);
			smallLeft = Math.max(0, smallLeft - dt);
			if (!ctx || !pond || !art) return;
			if (!sheet && !big && bottle !== 'open' && !$covered) tick(pond, dt, held);
			hear();
			if (pond.phase !== phase) phase = pond.phase;
			const cooling = pond.jiggleCd > 0;
			if (cooling !== jiggleCooling) jiggleCooling = cooling;
			if (phase === 'fight' && held && t - reelAt > 130) {
				reelAt = t;
				play('reel');
			}
			const size = fitCanvas(canvas, 1.75);
			if (cam.k === 1) cam.k = cameraFor(size.w, size.h);
			aimCamera(cam, pond, size.w, size.h, dt);
			drawFishing(ctx, pond, art, cam, size.w, size.h, size.dpr, t / 1000);
		};
		frame = requestAnimationFrame(loop);
		const clock = setInterval(() => (now = new Date()), 30_000);
		return () => clearInterval(clock);
	});
	onDestroy(() => cancelAnimationFrame(frame));

	function show(next: Sheet) {
		if (pond && pond.phase !== 'fight') back(pond);
		held = false;
		looked = null;
		sheet = next;
		play('tap');
	}
	function goZone(i: number) {
		if (!open[i]) return play('no');
		change((s) => prefer(s, 'zone', i));
		play('snap');
		sheet = '';
	}
	function deliver(o: Order, i: number) {
		if (delivered[i] || !orderDone($save, o)) return;
		change((s) => {
			addToday(s, `order.${i}`);
			addToday(s, 'order');
			earn(s, o.coins);
			if (o.extra) add(s, `${o.extra}.in`);
		});
		play('coin');
		buzz(30);
	}
	function upgrade(id: TackleId) {
		const lv = num($save, id);
		if (lv >= TACKLE_MAX) return;
		play(buy(tackleCost(id, lv), (s) => atLeast(s, id, lv + 1)) ? 'level' : 'no');
	}
	function stock(id: 'shrimp' | 'candy') {
		play(buy(baits[id].price, (s) => add(s, `${id}.in`)) ? 'coin' : 'no');
	}
	const zoneFull = (i: number) => species.every((s) => s.zone !== i || num($save, `fish.${s.id}`) > 0);
	function claimZone(i: number) {
		if (!zoneFull(i) || $save.own.includes(`zone.${i}`)) return;
		change((s) => {
			own(s, `zone.${i}`);
			earn(s, ZONE_COINS[i]);
			add(s, 'candy.in', 3);
		});
		play('win');
	}
	const whenText = (s: Species) =>
		[s.hour && hourNames[s.hour], s.weather && weathers[s.weather].name].filter(Boolean).join('、') || '随时';
	const labels: Record<Phase, string> = { idle: '抛竿', charge: '松手', fly: '抛竿', wait: '收回', bite: '提竿！', fight: '按住收线' };
	const hints: Partial<Record<Phase, string>> = {
		idle: '按住蓄力，松手抛竿',
		charge: '蓄得越满，抛得越远',
		wait: '点「抖竿诱鱼」可加快聚鱼，浮漂沉下去立刻提竿',
		bite: '就是现在，点！',
		fight: '按住上升，松开下降，让绿框罩住鱼'
	};
</script>

<svelte:window on:keydown={onKey} on:keyup={(e) => e.code === 'Space' && up()} on:blur={up} />

<div class="pond">
	<canvas bind:this={canvas} on:pointerdown={down} on:pointerup={up} on:pointercancel={up}></canvas>
	{#if !pond}<div class="g-wait load"><img src={artUrl('icon-rod')} alt="" /><span>整理鱼线…</span></div>{/if}

	<div class="top">
		<button type="button" class="chip" on:click={() => show('zone')}>
			<b>{zones[zone].name}</b><small>{hourNames[hour]} · {weathers[weather].name}</small>
		</button>
		{#if tide}
			<button
				type="button"
				class="chip is-tide"
				data-halo-fishing-tide={tide.weather}
				title={`${tide.reason}：${tide.bonus}`}
				on:click={() => {
					if (tides.length > 1) return cycleTide();
					const names = tideRadar.here.map((t) => `${t.species.name}${t.caught ? '' : '（未解锁）'}`).join('、');
					say(`${tide.name}（${tide.reason}）：${tide.bonus}${names ? `。本海域重点：${names}` : ''}`);
				}}
			>
				<b>{tide.name}{#if tides.length > 1}<em class="tide-idx" data-halo-fishing-tide-switch>{tides.findIndex((t) => t.weather === tide?.weather) + 1}/{tides.length} 换</em>{/if}</b>
				<small>{tideSub}</small>
			</button>
			{#if tideRadar.moveTo}
				<button
					type="button"
					class="chip is-tide-jump"
					data-halo-fishing-tide-jump={tideRadar.moveTo.species.zone}
					on:click={() => tideRadar.moveTo && goZone(tideRadar.moveTo.species.zone)}
				>
					<b>追「{tideRadar.moveTo.species.name}」</b>
					<small>去{tideRadar.moveTo.zoneName}{tideRadar.moveTo.caught ? '' : ' · 未解锁'} ›</small>
				</button>
			{/if}
		{/if}
		{#if combo >= FEVER_COMBO}
			<span class="chip is-combo is-fever" data-halo-fishing-fever title="连钓 3 条起：开局收线进度更高、水下宝箱概率提升">手气正旺 · 连钓 {combo}</span>
		{:else if combo > 1}
			<span class="chip is-combo">连钓 {combo}</span>
		{/if}
	</div>

	{#if bottle === 'found' && !big && phase !== 'fight' && phase !== 'bite'}
		<button type="button" class="bottle" on:click={() => { held = false; bottle = 'open'; play('tap'); }} data-halo-fishing-bottle><img src={artUrl('icon-paper')} alt="" />漂来一只瓶子，里面有张字条</button>
	{/if}
	{#if bottle === 'open'}<Errand boon="一份蓝虾饵" back="接着钓" on:done={() => change((s) => add(s, 'shrimp.in'))} on:close={() => (bottle = '')} />{/if}

	{#if small && smallLeft > 0 && !big}
		<div class="toast" role="status">
			<img src={artUrl(`fish-${small.one.species.id}`)} alt="" />
			<span>
				<b>{small.one.species.name}</b>
				<small>{small.one.cm} 厘米 {'★'.repeat(small.stars)}{small.record ? ' · 新纪录' : ''}{small.perfect ? ' · 完美收线' : ''}</small>
			</span>
			<b class="pay">+{small.coins}</b>
		</div>
	{:else if tipLeft > 0}
		<div class="toast is-tip" role="status">{tip}</div>
	{/if}

	{#if hints[phase] && !sheet && !big}<p class="hint" class:is-bite={phase === 'bite'}>{hints[phase]}</p>{/if}

	<div class="tools" class:is-busy={phase === 'fight' || phase === 'bite'}>
		<div class="baits" role="group" aria-label="鱼饵">
			{#each Object.entries(baits) as [id, b]}
				{@const n = id === 'worm' ? 0 : stockOf($save, id)}
				<button type="button" aria-pressed={bait === id} title={`${b.name}：${b.note}`} on:click={() => useBait(id === 'shrimp' ? 'shrimp' : id === 'candy' ? 'candy' : 'worm')}>
					<img src={artUrl(`icon-${id}`)} alt={b.name} /><i>{id === 'worm' ? '∞' : n}</i>
				</button>
			{/each}
		</div>
		<div class="cast-group">
			<button
				type="button"
				class="g-btn cast is-{phase}"
				disabled={!pond}
				on:pointerdown={(e) => {
					e.currentTarget.setPointerCapture?.(e.pointerId);
					push();
				}}
				on:pointerup={up}
				on:pointercancel={up}
				on:contextmenu|preventDefault
			>
				{labels[phase]}
			</button>
			{#if phase === 'wait'}
				<button
					type="button"
					class="g-btn is-small is-sky lure-btn"
					data-halo-fishing-jiggle
					disabled={!pond || jiggleCooling}
					on:click={jiggleRod}
				>
					{jiggleCooling ? '晃漂中…' : '抖竿诱鱼'}
				</button>
			{/if}
		</div>
		<nav aria-label="钓鱼的其他地方">
			<button type="button" on:click={() => show('order')}>委托{#if ordersReady}<i></i>{/if}</button>
			<button type="button" on:click={() => show('shop')}>渔具</button>
			<button type="button" on:click={() => show('tank')}>水族馆</button>
			<button type="button" on:click={() => show('album')}>图鉴 {found}</button>
		</nav>
	</div>

	{#if big}
		{@const r = rarities[big.one.species.rarity]}
		<div class="g-veil">
			<div class="g-sheet card" role="dialog" aria-label="钓到了" style:--rare={r.color}>
				<div class="stage">
					<img class:is-shiny={big.one.shiny} src={artUrl(`fish-${big.one.species.id}`)} alt="" />
					{#if big.star}<span class="stamp">{big.star} 星了</span>{:else if big.fresh}<span class="stamp">新发现</span>{:else if big.record}<span class="stamp">新纪录</span>{/if}
				</div>
				<h3>{big.one.shiny ? '异色 · ' : ''}{big.one.species.name}</h3>
				<p>
					<span class="g-tag" style:background={r.color}>{r.name}</span>
					<b>{big.one.cm}</b> 厘米
					<span class="stars">{big.stars === 4 ? '皇冠' : '★'.repeat(big.stars)}</span>
				</p>
				<p class="note">{big.one.species.note}</p>
				<p class="pays">
					<span class="g-money"><img src={artUrl('icon-coin')} alt="星币" />+{big.coins}</span>
					{#if big.chest}
						<span class="g-money"><img src={artUrl('icon-chest-open')} alt="宝箱" />+{big.chest.coins}</span>
						{#if big.chest.candy}<span class="g-money"><img src={artUrl('icon-candy')} alt="星糖" />+1</span>{/if}
					{/if}
				</p>
				<div class="g-acts"><button type="button" class="g-btn is-gold" on:click={() => (big = null)}>再来一竿</button></div>
			</div>
		</div>
	{/if}

	{#if sheet === 'tank'}
		<FishTank {zone} onClose={() => (sheet = '')} />
	{:else if sheet}
		<div class="g-veil">
			<div class="g-sheet list" role="dialog" aria-label={sheet}>
				<button type="button" class="g-x close" aria-label="关闭" on:click={() => (sheet = '')}>×</button>
				{#if sheet === 'zone'}
					<h3>去哪片海</h3>
					<p>
						<small>
							{weathers[weather].name}：{weathers[weather].note}。天气每 6 小时换一次。
							{#if tide}当前叠加「{tide.name}」（{tide.reason}）：{tide.bonus}。{/if}
						</small>
					</p>
					<div class="seas">
						{#each zones as z, i}
							<button type="button" aria-pressed={zone === i} disabled={!open[i]} style:--bg={`url(${artUrl(`sea-${i}`)})`} on:click={() => goZone(i)}>
								<span><b>{z.name}</b><small>{open[i] ? z.note : `图鉴到 ${z.need} 种开放`}</small></span>
							</button>
						{/each}
					</div>
				{:else if sheet === 'order'}
					<h3>今日委托</h3>
					<p><small>{crew[1].name} 贴在码头上的单子，零点换新。</small></p>
					{#each orders as o, i}
						<div class="row">
							<img src={artUrl(o.icon)} alt="" />
							<div>
								<b>{o.text}</b>
								<small>{Math.min(o.need, today($save, o.key))} / {o.need} · 得 {o.coins} 星币{o.extra ? ` 和一份${baits[o.extra].name}` : ''}</small>
							</div>
							{#if delivered[i]}<b>交了</b>{:else}<button type="button" class="g-btn is-small is-gold" disabled={!orderDone($save, o)} on:click={() => deliver(o, i)}>交货</button>{/if}
						</div>
					{/each}
				{:else if sheet === 'shop'}
					<h3>渔具</h3>
					{#each tackleIds as id (id)}
						{@const lv = num($save, id)}
						<div class="row">
							<img src={artUrl(`icon-${tackle[id].icon}`)} alt="" />
							<div><b>{tackle[id].name} {lv} / {TACKLE_MAX}</b><small>{tackle[id].note(Math.max(1, lv))}</small></div>
							{#if lv < TACKLE_MAX}
								<button type="button" class="g-btn is-small is-mint" disabled={coins < tackleCost(id, lv)} on:click={() => upgrade(id)}>
									<img src={artUrl('icon-coin')} alt="星币" />{tackleCost(id, lv)}
								</button>
							{:else}<b>满级</b>{/if}
						</div>
					{/each}
					{#each ['shrimp', 'candy'] as id}
						{@const kind = id === 'shrimp' ? 'shrimp' : 'candy'}
						<div class="row">
							<img src={artUrl(`icon-${id}`)} alt="" />
							<div><b>{baits[kind].name} × {stockOf($save, kind)}</b><small>{baits[kind].note}</small></div>
							<button type="button" class="g-btn is-small is-mint" disabled={coins < baits[kind].price} on:click={() => stock(kind)}>
								<img src={artUrl('icon-coin')} alt="星币" />{baits[kind].price}
							</button>
						</div>
					{/each}
					<p><small>鱼饵也会从补给箱、委托和水下宝箱里来。</small></p>
				{:else}
					<h3>图鉴 {found} / {species.length}</h3>
					<p><small>同一种鱼钓到 {KNOWN.slice(1).join('、')} 条各涨一颗星，有奖，水族馆的收入也更高。现在 {fishStars($save)} / {species.length * KNOWN.length} 颗。</small></p>
					{#each zones as z, i}
						<div class="sea-head">
							<b>{z.name}</b>
							{#if $save.own.includes(`zone.${i}`)}<span class="g-tag">集齐了</span>
							{:else if zoneFull(i)}<button type="button" class="g-btn is-small is-gold" on:click={() => claimZone(i)}>集齐，领 {ZONE_COINS[i]}</button>
							{:else}<small>集齐得 {ZONE_COINS[i]} 星币</small>{/if}
						</div>
						<div class="album">
							{#each species.filter((s) => s.zone === i) as s (s.id)}
								{@const n = num($save, `fish.${s.id}`)}
								<button type="button" class:is-unseen={!n} aria-pressed={looked === s} style:--rare={rarities[s.rarity].color} on:click={() => (looked = looked === s ? null : s)}>
									<img src={artUrl(`fish-${s.id}`)} alt={n ? s.name : '还没见过'} loading="lazy" />
									{#if num($save, `shiny.${s.id}`)}<i>异</i>{/if}
									{#if n}<em aria-label={`${knownOf(n)} 颗星`}>{'★'.repeat(knownOf(n))}</em>{/if}
								</button>
							{/each}
						</div>
						{#if looked && looked.zone === i}
							{@const n = num($save, `fish.${looked.id}`)}
							<div class="about">
								<b>{n ? looked.name : '？？？'}</b>
								<span class="g-tag" style:background={rarities[looked.rarity].color}>{rarities[looked.rarity].name}</span>
								<small>{n ? `钓到 ${n} 条 · 最大 ${num($save, `cm.${looked.id}`)} 厘米${knownOf(n) < KNOWN.length ? ` · 再钓 ${KNOWN[knownOf(n)] - n} 条涨一颗星` : ''}` : '还没见过'} · 出没：{whenText(looked)}</small>
								{#if n}<p>{looked.note}</p>{/if}
							</div>
						{/if}
					{/each}
				{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	.bottle {
		position: absolute;
		top: 10px;
		left: 10px;
		z-index: 3;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 42px;
		padding: 4px 14px 4px 8px;
		border: 3px solid var(--ink);
		border-radius: 999px;
		background: #dff2ff;
		color: var(--ink);
		font: inherit;
		font-size: 13px;
		font-weight: 800;
		cursor: pointer;
	}
	.bottle img {
		width: 26px;
	}
	.pond {
		position: relative;
		flex: 1;
		min-height: 0;
		overflow: hidden;
	}
	canvas {
		display: block;
		width: 100%;
		height: 100%;
		touch-action: none;
		cursor: pointer;
	}
	.cast {
		min-width: 128px;
		background: var(--gold);
		touch-action: none;
	}
	.cast-group {
		display: inline-flex;
		align-items: center;
		gap: 8px;
	}
	.lure-btn {
		white-space: nowrap;
	}
	.cast.is-bite,
	.cast.is-fight {
		background: var(--coral);
	}
	/* they keep their place: the button must not move away from the thumb */
	.tools.is-busy .baits,
	.tools.is-busy nav {
		visibility: hidden;
	}
	.load {
		position: absolute;
		inset: 0;
		background: #a9def5;
	}
	.top {
		position: absolute;
		top: 10px;
		right: 10px;
		display: flex;
		flex-direction: row-reverse;
		flex-wrap: wrap;
		gap: 8px;
		align-items: flex-start;
		max-width: calc(100% - 20px);
	}
	.chip {
		padding: 4px 14px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		box-shadow: 0 3px 0 var(--ink);
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.chip b {
		display: block;
		font-size: 15px;
		font-weight: 900;
		line-height: 1.25;
	}
	.tide-idx {
		display: inline-block;
		margin-left: 5px;
		padding: 0 5px;
		border: 1.5px solid var(--ink);
		border-radius: 999px;
		background: #fffdf8;
		font-size: 10.5px;
		font-style: normal;
		font-weight: 850;
		vertical-align: 1px;
	}
	.chip.is-tide {
		background: #e6ddff;
	}
	.chip.is-tide-jump {
		background: #fff2b2;
	}
	.chip.is-combo {
		background: var(--gold);
		font-weight: 900;
	}
	.chip.is-fever {
		background: linear-gradient(110deg, #ff9966, #ffd25e);
	}
	.toast {
		position: absolute;
		top: 74px;
		left: 50%;
		display: flex;
		align-items: center;
		gap: 10px;
		width: max-content;
		max-width: 92%;
		padding: 6px 16px 6px 8px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: var(--paper);
		box-shadow: 0 4px 0 var(--ink);
		transform: translateX(-50%);
		pointer-events: none;
	}
	.toast.is-tip {
		padding: 8px 18px;
		font-weight: 800;
	}
	.toast img {
		width: 56px;
		height: 44px;
		object-fit: contain;
	}
	.toast b,
	.toast small {
		display: block;
	}
	.pay {
		color: #b36b00;
		font-size: 17px;
	}
	.hint {
		position: absolute;
		bottom: 122px;
		left: 50%;
		width: max-content;
		max-width: 90%;
		margin: 0;
		padding: 5px 16px;
		border-radius: 999px;
		background: rgba(36, 16, 62, 0.72);
		color: #fff;
		font-weight: 800;
		transform: translateX(-50%);
		pointer-events: none;
	}
	.hint.is-bite {
		background: var(--coral);
		color: var(--ink);
		font-size: 17px;
	}
	.tools {
		position: absolute;
		right: 10px;
		bottom: 10px;
		left: 10px;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		pointer-events: none;
	}
	.tools > * {
		pointer-events: auto;
	}
	.baits {
		display: flex;
		gap: 6px;
	}
	.baits button {
		position: relative;
		width: 48px;
		height: 48px;
		padding: 0;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		cursor: pointer;
	}
	.baits button[aria-pressed='true'] {
		background: var(--gold);
		box-shadow: 0 3px 0 var(--ink);
	}
	.baits img {
		width: 34px;
		height: 34px;
		margin: auto;
	}
	.baits i {
		position: absolute;
		right: -4px;
		bottom: -5px;
		min-width: 20px;
		padding: 0 4px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--cream);
		font-size: 11px;
		font-style: normal;
		font-weight: 900;
		line-height: 1.4;
	}
	nav {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	nav button {
		position: relative;
		min-height: 42px;
		padding: 0 13px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		box-shadow: 0 3px 0 var(--ink);
		color: var(--ink);
		font-size: 14px;
		font-weight: 900;
		cursor: pointer;
	}
	nav i {
		position: absolute;
		top: -6px;
		right: -5px;
		width: 15px;
		height: 15px;
		border: 2px solid var(--ink);
		border-radius: 50%;
		background: var(--coral);
	}
	.stage {
		position: relative;
		height: 170px;
		margin: -6px -4px 10px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: repeating-conic-gradient(from 0deg at 50% 60%, var(--rare) 0 15deg, color-mix(in srgb, var(--rare) 55%, #fff) 15deg 30deg);
	}
	.stage img {
		width: 100%;
		height: 100%;
		padding: 12px;
		object-fit: contain;
		animation: g-pop 0.4s cubic-bezier(0.2, 1.6, 0.4, 1);
	}
	.is-shiny {
		filter: hue-rotate(150deg) saturate(1.25);
	}
	.stamp {
		position: absolute;
		top: 8px;
		right: 8px;
		padding: 2px 12px;
		border: 3px solid var(--ink);
		border-radius: 10px;
		background: var(--coral);
		font-weight: 900;
		transform: rotate(6deg);
	}
	.stars {
		color: #c67a00;
		font-weight: 900;
	}
	.note {
		color: var(--soft);
		font-weight: 600;
	}
	.pays {
		display: flex;
		justify-content: center;
		gap: 8px;
	}
	.list {
		position: relative;
		width: min(560px, 100%);
	}
	.close {
		position: absolute;
		top: 10px;
		right: 10px;
	}
	.seas {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
		gap: 10px;
		margin-top: 8px;
	}
	.seas button {
		display: flex;
		align-items: flex-end;
		height: 104px;
		padding: 8px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: var(--bg) center / cover;
		cursor: pointer;
	}
	.seas button[aria-pressed='true'] {
		outline: 4px solid var(--gold);
	}
	.seas button:disabled {
		filter: grayscale(0.85);
		cursor: not-allowed;
	}
	.seas span {
		padding: 2px 12px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: var(--paper);
		color: var(--ink);
		text-align: left;
	}
	.seas b,
	.seas small {
		display: block;
		line-height: 1.35;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 12px;
		margin-top: 8px;
		padding: 8px 12px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
		text-align: left;
	}
	.row > img {
		width: 46px;
		height: 46px;
		object-fit: contain;
	}
	.row > div {
		flex: 1;
		min-width: 0;
	}
	.row b,
	.row small {
		display: block;
	}
	.sea-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin: 12px 0 6px;
	}
	.album {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(72px, 1fr));
		gap: 8px;
	}
	.album button {
		position: relative;
		height: 68px;
		padding: 5px;
		border: 3px solid var(--rare);
		border-radius: 14px;
		background: var(--paper);
		cursor: pointer;
	}
	.album button[aria-pressed='true'] {
		border-color: var(--ink);
	}
	.album img {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
	.is-unseen img {
		filter: brightness(0) opacity(0.32);
	}
	.album em {
		position: absolute;
		right: 0;
		bottom: -2px;
		left: 0;
		color: #ffb52e;
		font-size: 9px;
		font-style: normal;
		line-height: 1;
		letter-spacing: -1px;
		-webkit-text-stroke: 2.5px var(--ink);
		paint-order: stroke fill;
		text-align: center;
	}
	.album i {
		position: absolute;
		top: -6px;
		right: -6px;
		padding: 0 5px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #ffb7f0;
		font-size: 11px;
		font-style: normal;
		font-weight: 900;
	}
	.about {
		margin-top: 8px;
		padding: 8px 14px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: #fff6cf;
		text-align: left;
	}
	.about small {
		display: block;
	}
	@media (min-width: 690px) {
		.hint {
			bottom: 74px;
		}
	}
	/* a tall phone: the water above, the thumb's side below */
	@media (max-width: 599px) and (min-height: 600px) {
		.pond {
			display: flex;
			flex-direction: column;
			background: var(--cream);
		}
		canvas {
			flex: 1;
			min-height: 0;
			border-bottom: 3px solid var(--ink);
		}
		.tools {
			position: static;
			flex: none;
			min-height: 212px;
			padding: 14px 12px;
		}
		.cast-group {
			order: -1;
			width: 100%;
			display: flex;
		}
		.cast {
			flex: 1;
			min-height: 74px;
			font-size: 22px;
		}
		.lure-btn {
			min-height: 74px;
			padding: 0 14px;
		}
		.baits,
		nav {
			width: 100%;
			justify-content: space-between;
		}
		.baits {
			justify-content: center;
			gap: 18px;
		}
		nav button {
			flex: 1;
		}
		.hint {
			bottom: 226px;
		}
	}
	@media (max-height: 460px) {
		.stage {
			height: 120px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.stage img {
			animation: none;
		}
	}
</style>
