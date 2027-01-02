<script lang="ts">
	// 星港建设: the deck and 数字城区 on one map. Put things down, raise them, collect what they earn;
	// send the partners to use what stands there (acts.ts).
	import { onDestroy, onMount, tick } from 'svelte';
	import type { RunnerVoyage } from '$lib/apis/hermes';
	import { config, models, user } from '$lib/stores';
	import { hermesModelSelection } from '$lib/utils/hermes';
	import { acts } from './acts';
	import { artUrl } from './art';
	import { buildingRealAction, dispatchFromPort, HERO_RUNNER_CMD, heroRealPage, LOT_PORT_PLACE, lotDispatchPrompt, matchHeroModel } from './port-ops';
	import { combosOf } from './base-combos';
	import {
		arranged,
		buildingOf,
		buildings,
		CHARM_REACH,
		decorOf,
		decors,
		fits,
		goalsWaiting,
		forgeOf,
		freeSpot,
		groundOf,
		incomeOf,
		landCost,
		LEVEL_MAX,
		levelOf,
		LINK_BONUS,
		milestones,
		noteRate,
		placedOf,
		portLevel,
		portTitle,
		readLayout,
		ROAD_COINS,
		SAFE_HOURS,
		shiftBonus,
		sizeOf,
		sizes,
		storedOf,
		takeForge,
		takeGoals,
		takeIncome,
		upCost,
		waitingOf,
		writeLayout,
		type Building,
		type Item
	} from './base-data';
	import { type Area, itemArt } from './base-draw';
	import BaseView from './BaseView.svelte';
	import { buyPlot, GIFT_COINS, grantWish, type LotNow, lotsNow, openGifts, plotPrice, plotsOf, type Wish, wishesOf, writeWishes } from './city-data';
	import { cityRows, loadCity, recallCity } from './city-live';
	import Dorm from './Dorm.svelte';
	import { type FolkEvent, type Spot, stepper } from './folk';
	import { CITY_X, type LotId, plotOffers } from './ground';
	import { faceArt, heroAt } from './heroes';
	import Reclaim from './Reclaim.svelte';
	import Scope from './Scope.svelte';
	import { alloyOf, type Fleet } from './orbit';
	import { type NextStep, nextSteps } from './next-steps';
	import { add, addToday, atLeast, change, coinsOf, earn, num, save, write } from './save';
	import { buzz, play } from './sfx';
	import { type Place, portGo, type YardCorner, yardCorner, yardLot } from './ui';
	import { gainsOf } from './waits';
	import { didKey, fillWishes, FIRST_COINS, nameOfKind, nextWish, wishDone, wishesShort } from './wishes';
	import { wishGifts, yardCount, yardWaits } from './yard-waits';
	import YardBook from './YardBook.svelte';
	import YardSet from './YardSet.svelte';
	import YardWish from './YardWish.svelte';

	export let fleet: Fleet;
	export let voyages: RunnerVoyage[];
	export let go: (place: Place) => void;

	type Tab = 'build' | 'decor' | 'road' | 'land' | 'wish' | 'book' | 'set';
	let view: BaseView;
	// a bare deck opens with the shop out, so there is something to do
	let tab: Tab | '' = portLevel($save) <= 1 ? 'build' : '';
	let area: Area = 'deck';
	let holding = '';
	let flip = false;
	let moving: Item | null = null;
	let picked: Item | null = null;
	let lot: LotId | null = null;
	/** the partner one looks at, and whether the view goes along; `sending`: choosing where to */
	let who = -1;
	let following = false;
	let sending = false;
	let room: '' | 'dorm' | 'scope' | 'reclaim' = '';
	/** layouts before the last changes, to go back to */
	let past: string[] = [];
	let note = '';
	let noteLeft: ReturnType<typeof setTimeout>;
	let now = Date.now();
	/** one more whenever somebody starts or stops using something */
	let beat = 0;
	const clock = setInterval(() => (now = Date.now()), 15_000);
	const watch = setInterval(() => beat++, 1000);
	onDestroy(() => {
		clearInterval(clock);
		clearInterval(watch);
		clearTimeout(noteLeft);
	});

	$: items = readLayout($save);
	$: size = sizeOf($save);
	$: ground = groundOf($save);
	$: coins = coinsOf($save);
	$: alloy = alloyOf(fleet, $save);
	$: income = incomeOf($save, items, fleet, $cityRows);
	$: waiting = waitingOf($save, income.rate, now);
	$: forge = forgeOf($save, voyages);
	$: total = portLevel($save);
	$: due = goalsWaiting($save);
	$: goal = milestones.find((m) => total < m.at);
	/** what waits besides the till; one press takes it all */
	$: prizes = yardWaits($save, items, $cityRows, about());
	$: extra = yardCount(prizes) + due.length + (forge.alloy ? 1 : 0);
	$: extras = [...prizes.map((one) => `${one.name} ${one.count}`), ...(due.length ? [`升到「${due.at(-1)?.title}」`] : []), ...(forge.alloy ? [`合金 ${forge.alloy}`] : [])].join('、');
	$: badges = [...(forge.alloy ? ['forge'] : []), ...(due.length ? ['dock'] : [])];
	$: chosen = picked ? items.find((i) => i.kind === picked?.kind && i.x === picked.x && i.y === picked.y) ?? null : null;
	$: home = chosen ? buildingOf(chosen.kind) : undefined;
	$: homeLevel = home ? levelOf($save, home.id) : 0;
	$: price = home && homeLevel < LEVEL_MAX ? upCost(home, homeLevel) : null;
	$: nextLand = num($save, 'base.land') + 1;

	// ---- the city ----
	$: lots = $cityRows ? lotsNow($cityRows, $save) : [];
	$: here = lot ? (lots.find((l) => l.lot.id === lot) ?? null) : null;
	$: plotCost = plotPrice(plotsOf($save).length);
	$: plots = lots.length ? plotOffers(ground).length : 0;
	$: cut = lots.length > 0 && !stepper(items, ground)(size - 1, ground.bridge.y);

	// ---- who uses what ----
	$: spot = (items, beat, view && ($cityRows, chosen ? view.spotOf(chosen) : lot ? view.spotOf(lot) : undefined));
	$: act = spot ? acts[spot.kind] : undefined;
	$: users = (beat, spot ? view.folk.walkers.filter((w) => w.use?.spot.key === spot?.key) : []);
	$: person = (beat, view ? view.folk.walkers.find((w) => w.who === who) : undefined);
	$: doing = person?.use ? `${person.use.on ? '正在' : '正去'}${acts[person.use.spot.kind].name}` : person?.talk ? '正在聊天' : '在散步';
	$: standing = (items, lots, beat, new Set(view ? view.folk.spots.map((s) => s.kind) : []));
	$: granted = wishesOf($save).filter((w) => wishDone($save, items, w)).length;
	$: combos = combosOf($save, items, ground, lots.length > 0);
	/** only while the dock is free to show them: each is tried on a copy */
	$: steps = idle ? nextSteps({ save: $save, items, fleet, city: $cityRows, alloy }) : [];
	$: idle = !tab && !holding && !person && !chosen && !lot;
	$: admin = $user?.role === 'admin';
	$: personHero = person ? heroAt(who) : null;
	$: personRunnerCmd = personHero && admin ? (HERO_RUNNER_CMD[personHero.id] ?? '') : '';
	$: personModel = personHero ? matchHeroModel(personHero.id, $models as never) : null;
	$: personPage = personHero ? heroRealPage(personHero.id) : null;
	$: homeReal = home ? buildingRealAction(home.id) : null;

	function dispatchProject(target: LotNow) {
		const hm = hermesModelSelection($models as never, $config?.hermes_agent_model_ids);
		void dispatchFromPort(
			{ to: 'chat', text: lotDispatchPrompt(target.lot), models: hm ? [hm] : [], ownerId: $user?.id },
			{ go: $portGo }
		);
	}
	function dispatchPersonWork() {
		if (!personHero) return;
		if (personRunnerCmd) {
			const hm = hermesModelSelection($models as never, $config?.hermes_agent_model_ids);
			void dispatchFromPort(
				{ to: 'chat', text: personRunnerCmd, models: hm ? [hm] : [], ownerId: $user?.id },
				{ go: $portGo }
			);
			return;
		}
		if (personModel) {
			void dispatchFromPort({ to: 'chat', models: [personModel.id], ownerId: $user?.id }, { go: $portGo });
			return;
		}
		if (personPage) $portGo?.(personPage.href);
	}

	onMount(() => {
		recallCity();
		void loadCity();
	});
	$: if (view && $yardCorner) turnTo($yardCorner);
	function turnTo(corner: YardCorner) {
		yardCorner.set('');
		room = corner === 'reclaim' ? 'reclaim' : '';
		if (corner === 'city') {
			view.show('city');
			toLot = $yardLot;
			yardLot.set('');
			seekLot();
		}
		// what the city earns is in the till too: its floors first, or that part would be lost
		if (corner === 'collect') void loadCity().then(() => view && takeAll());
	}
	/** the house the address asked for: one sees the city, then goes up to it */
	let toLot = '';
	let lotSoon: ReturnType<typeof setTimeout> | undefined;
	onDestroy(() => clearTimeout(lotSoon));
	$: if (lots.length && view) seekLot();
	function seekLot() {
		if (!toLot || !lots.length || lotSoon) return;
		lotSoon = setTimeout(() => {
			const to = lots.find((l) => l.lot.id === toLot)?.lot.id;
			const at = to && view?.spotOf(to);
			toLot = '';
			lotSoon = undefined;
			if (!at) return;
			lot = to;
			tab = '';
			view.visit(at);
		}, 500);
	}
	// The till runs from the first visit on.
	$: if (!num($save, 'base.at')) change((s) => atLeast(s, 'base.at', Math.floor(Date.now() / 1000)));
	const about = () => (view ? view.folk.walkers.map((w) => w.who) : []);
	$: if (view && wishesShort($save)) change((s) => void fillWishes(s, items, about()));

	function tell(text: string, ms = 2600) {
		note = text;
		clearTimeout(noteLeft);
		noteLeft = setTimeout(() => (note = ''), ms);
	}
	function lay(next: Item[]) {
		past = [...past, writeLayout(items)].slice(-30);
		change((s) => {
			write(s, 'base', writeLayout(next));
			noteRate(s, incomeOf(s, next, fleet, $cityRows).rate);
		});
	}
	function undo() {
		const last = past.at(-1);
		if (!last) return;
		past = past.slice(0, -1);
		picked = moving = null;
		holding = tab === 'road' ? 'road' : '';
		change((s) => write(s, 'base', last));
		play('tap', 0.8);
	}

	/** The till and everything else that waits here, each by its own rule. */
	function takeAll() {
		const before = $save;
		const rate = incomeOf(before, readLayout(before), fleet, $cityRows).rate;
		const got = waitingOf(before, rate);
		const [list, goals] = [yardWaits(before, readLayout(before), $cityRows, about()), goalsWaiting(before)];
		const melted = forgeOf(before, voyages).alloy;
		if (got < 1 && !list.length && !goals.length && !melted) return tell('刚收过，攒一会儿再来');
		change((s) => {
			if (got > 0) takeIncome(s, got);
			noteRate(s, rate);
			for (const one of list) one.take(s);
			if (goals.length) takeGoals(s, goals);
			if (melted) takeForge(s, voyages);
		});
		now = Date.now();
		const more = list.length || goals.length || melted;
		play(more ? 'chest' : 'coin');
		buzz(more ? 40 : 30);
		const { coins: paid, candy, alloy: bars } = gainsOf(before, $save);
		const names = [...list.map((one) => one.name), ...goals.map((m) => `「${m.title}」`)];
		tell(`收了 ${paid.toLocaleString('en-US')} 星币${bars ? `、${bars} 合金` : ''}${candy ? `、${candy} 星糖` : ''}${names.length ? `，含${names.join('、')}` : ''}`, names.length ? 4200 : 2600);
		for (const w of names.length ? about() : []) view.folk.cheer(w, '★');
	}
	function smelt() {
		const got = forge;
		if (!got.alloy) return;
		change((s) => takeForge(s, voyages));
		play('chest');
		tell(`${got.tasks} 件真任务的材料，炼出 ${got.alloy} 块合金`);
	}
	function unwrap(rows: LotNow[]) {
		const n = rows.reduce((sum, r) => sum + r.fresh, 0);
		if (!n) return;
		change((s) => void openGifts(s, rows));
		play('chest');
		buzz(40);
		tell(`${n} 件真事竣工，得 ${n * GIFT_COINS} 星币`);
		for (const w of about()) view.folk.cheer(w, '★');
	}

	function hold(kind: string) {
		moving = picked = null;
		lot = null;
		who = -1;
		holding = holding === kind ? '' : kind;
		flip = false;
		play('tap');
		if (holding) tell('点空位放下');
	}
	/** Pay if none is in the store. False when it cannot be had. */
	function obtain(kind: string): boolean {
		if (storedOf($save, items, kind) > 0) return true;
		const b = buildingOf(kind);
		const d = decorOf(kind);
		if (d?.pop) {
			tell(`${d.name}要去开荒里盖`);
			play('no');
			return false;
		}
		const cost = b ? b.coins : kind === 'road' ? ROAD_COINS : (d?.coins ?? Infinity);
		if (coins < cost) {
			tell(`还差 ${cost - coins} 星币`);
			play('no');
			return false;
		}
		change((s) => {
			add(s, 'coin.out', cost);
			if (b) {
				atLeast(s, `lv.${kind}`, 1);
				if (kind === 'forge') atLeast(s, 'forge.at', Math.floor(Date.now() / 1000));
			} else add(s, `deco.${kind}`);
			addToday(s, 'build');
		});
		return true;
	}
	function put(kind: string, x: number, y: number): boolean {
		const item: Item = { kind, x, y, ...(flip ? { flip } : {}) };
		if (!fits(items, item, ground)) {
			tell('这里放不下');
			play('no');
			return false;
		}
		const last = storedOf($save, items, kind) === 1;
		if (!obtain(kind)) return false;
		lay([...items, item]);
		play('snap');
		buzz(12);
		const cost = decorOf(kind)?.coins;
		if (last && cost) tell(`仓库里的用完了，再放一个要 ${cost} 星币`);
		return true;
	}
	const same = (a: Item, b: Item | null) => a.kind === b?.kind && a.x === b.x && a.y === b.y;
	function shiftTo(from: Item, x: number, y: number, turned: boolean): boolean {
		const rest = items.filter((i) => !same(i, from));
		const to: Item = { kind: from.kind, x, y, ...(turned ? { flip: true } : {}) };
		if (!fits(rest, to, ground)) {
			tell('这里放不下');
			play('no');
			return false;
		}
		picked = to;
		if (same(from, to) && !!from.flip === turned) return true;
		lay([...rest, to]);
		play('snap');
		buzz(12);
		return true;
	}
	const onDrop = (e: CustomEvent<{ x: number; y: number }>) => chosen && shiftTo(chosen, e.detail.x, e.detail.y, !!chosen.flip);
	function onTap(e: CustomEvent<{ x: number; y: number; item: Item | null; lot: LotId | null }>) {
		const { x, y, item } = e.detail;
		if (moving) {
			if (shiftTo(moving, x, y, flip)) {
				moving = null;
				holding = '';
			}
			return;
		}
		if (holding === 'road') {
			const old = items.find((i) => i.kind === 'road' && i.x === x && i.y === y);
			if (old) return away(old);
		}
		if (holding) {
			if (put(holding, x, y) && buildingOf(holding)) {
				picked = { kind: holding, x, y };
				holding = '';
			}
			return;
		}
		who = -1;
		sending = false;
		picked = item && item.kind !== 'road' ? item : null;
		lot = item ? null : e.detail.lot;
		if (picked || lot) {
			tab = '';
			play('tap');
		}
	}
	function onPaint(e: CustomEvent<{ x: number; y: number }>) {
		const item = { kind: 'road', ...e.detail };
		if (fits(items, item, ground) && obtain('road')) {
			lay([...items, item]);
			play('snap', 1.3);
		}
	}
	function away(item: Item) {
		lay(items.filter((i) => !same(i, item)));
		if (picked === item) picked = null;
		play('tap', 0.8);
	}
	function shift() {
		moving = chosen;
		holding = chosen?.kind ?? '';
		flip = !!chosen?.flip;
		tell('点新的位置');
	}
	function turn() {
		if (holding) return void (flip = !flip);
		if (!chosen) return;
		const { kind, x, y } = chosen;
		const turned: Item = { kind, x, y, ...(chosen.flip ? {} : { flip: true }) };
		lay(items.map((i) => (same(i, chosen) ? turned : i)));
		picked = turned;
		play('tap');
	}
	const inArea = (x: number) => area === 'all' || x >= CITY_X === (area === 'city');
	const areas: Area[] = ['deck', 'city', 'all'];
	const areaNames: Record<Area, string> = { deck: '甲板', city: '城区', all: '全景' };
	function clear() {
		const rest = items.filter((i) => !decorOf(i.kind) || !inArea(i.x));
		if (rest.length === items.length) return tell('这一片没有装饰');
		tell(`收起了 ${items.length - rest.length} 件，不满意可以撤销`);
		lay(rest);
		play('tap', 0.8);
	}
	function arrange() {
		const stored = decors.flatMap((d) => Array<string>(storedOf($save, items, d.id)).fill(d.id));
		const next = arranged(items, stored, ground, (x) => inArea(x));
		if (next.length === items.length) return tell(stored.length ? '这一片放满了' : '仓库里没有装饰了');
		tell(`摆好了 ${next.length - items.length} 件，不满意可以撤销`);
		lay(next);
		play('win');
		for (const w of about()) view.folk.cheer(w);
	}
	function onPlot(e: CustomEvent<string>) {
		if (coins < plotCost) {
			tell(`还差 ${plotCost - coins} 星币`);
			return play('no');
		}
		let done = false;
		change((s) => void (done = buyPlot(s, ground, e.detail)));
		if (!done) return;
		play('win');
		tell('填出一块新地，可以摆东西了');
	}
	function raise(b: Building) {
		const price = levelOf($save, b.id) < LEVEL_MAX ? upCost(b, levelOf($save, b.id)) : null;
		if (!price) return;
		if (coins < price.coins || alloy < price.alloy) {
			tell(coins < price.coins ? `还差 ${price.coins - coins} 星币` : `还差 ${price.alloy - alloy} 块合金`);
			return play('no');
		}
		const { coins: c, alloy: a } = price;
		change((s) => {
			add(s, 'coin.out', c);
			add(s, 'alloy.out', a);
			atLeast(s, `lv.${b.id}`, levelOf(s, b.id) + 1);
			addToday(s, 'build');
		});
		play('level');
		buzz(40);
		tell(`${b.name}升到 ${levelOf($save, b.id)} 级`);
		for (const w of users) view.folk.cheer(w.who, '★');
	}
	function widen() {
		const cost = landCost[nextLand];
		if (!cost || coins < cost) return play('no');
		change((s) => {
			add(s, 'coin.out', cost);
			atLeast(s, 'base.land', nextLand);
		});
		play('win');
		tell(`甲板扩到 ${sizes[nextLand]} × ${sizes[nextLand]}`);
	}
	function enter(b: Building) {
		if (b.place) go(b.place);
		else if (b.room === 'forge') smelt();
		else if (b.room) room = b.room;
	}

	// ---- with the partners ----
	function send(to: Spot, one = -1) {
		const w = view.send(to, one);
		sending = false;
		if (!w) {
			tell(!view.folk.walkers.length ? '大家都出任务去了' : !view.folk.room(to, one) ? '满员了，等一个位子' : '路被挡住了，走不过去');
			return play('no');
		}
		beat++;
		play('tap', 1.2);
		tell(`${heroAt(w.who).name}去${acts[to.kind].name}了`);
	}
	function onPerson(e: CustomEvent<number>) {
		who = e.detail;
		picked = lot = null;
		tab = '';
		sending = following = false;
	}
	function sendOff(to: Spot) {
		send(to, who);
		following = true;
	}
	function onAct(e: CustomEvent<FolkEvent>) {
		beat++;
		const { type, sent, who: one, spot: at } = e.detail;
		if (type !== 'use' || !sent) return;
		const first = !num($save, didKey(at.kind));
		const list = wishesOf($save);
		const wish = list.find((w) => w.kind === 'use' && w.a === at.kind && w.who === one && !w.base);
		change((s) => {
			add(s, didKey(at.kind));
			if (first) earn(s, FIRST_COINS);
			if (wish) writeWishes(s, list.map((w) => (w === wish ? { ...w, base: 1 } : w)));
		});
		if (wish) tell(`${heroAt(one).name}的心愿达成了，谢礼在「全收」里`);
		else if (first) tell(`第一次${acts[at.kind].name}，得 ${FIRST_COINS} 星币`);
	}
	function onPlay(kind: string) {
		const all = view.folk.spots.filter((s) => s.kind === kind);
		const to = all.find((s) => view.folk.seatFor(s) >= 0) ?? all.find((s) => view.folk.room(s)) ?? all[0];
		if (!to) return;
		view.visit(to);
		send(to);
	}
	/** Everybody who is about goes to something new: their own wish first, then what nobody played with. */
	function playAll() {
		const spots = view.folk.spots;
		const fresh = spots.filter((s, i) => !num($save, didKey(s.kind)) && spots.findIndex((o) => o.kind === s.kind) === i);
		let n = 0;
		for (const one of about()) {
			const wish = wishesOf($save).find((w) => w.kind === 'use' && w.who === one && !w.base);
			const own = wish && spots.find((s) => s.kind === wish.a && view.folk.room(s, one));
			if (own && view.send(own, one)) {
				fresh.splice(0, fresh.length, ...fresh.filter((s) => s.kind !== own.kind));
				n++;
				continue;
			}
			const at = fresh.findIndex((s) => view.send(s, one));
			if (at < 0) continue;
			fresh.splice(at, 1);
			n++;
		}
		beat++;
		if (!n) {
			tell(about().length ? '路被挡住了，走不过去' : '大家都出任务去了');
			return play('no');
		}
		view.show(lots.length ? 'all' : 'deck');
		play('win');
		tell(`${n} 位伙伴分头去玩了`);
	}
	function takeStep(step: NextStep) {
		if (step.id === 'play') return playAll();
		if (step.id === 'raise') return raise(step.building);
		const before = items.length;
		if (step.id === 'road' && step.buy) change((s) => (add(s, 'coin.out', step.buy * ROAD_COINS), add(s, 'deco.road', step.buy), addToday(s, 'build')));
		lay(step.items);
		view.show(step.id === 'store' && lots.length ? 'city' : 'deck');
		play('win');
		buzz(35);
		tell(step.id === 'road' ? `路通了，每小时多 ${step.gain} 星币` : `摆好了 ${step.items.length - before} 件，每小时多 ${step.gain} 星币`, 4200);
		for (const w of about()) view.folk.cheer(w, '★');
	}
	function giveWish(i: number) {
		const wish = wishesOf($save)[i];
		if (!wish) return;
		let got: ReturnType<typeof grantWish> = null;
		const next = nextWish($save, items, about());
		change((s) => void (got = grantWish(s, i, next, wishGifts)));
		if (!got) return;
		const { coins: paid, gift } = got as { coins: number; gift: string };
		play('chest');
		buzz(30);
		view.folk.cheer(wish.who);
		tell(`${heroAt(wish.who).name}谢谢你，得 ${paid} 星币${gift ? `和一件${nameOfKind(gift)}` : ''}`);
	}
	function swapWish(i: number) {
		const list = wishesOf($save);
		const next = nextWish($save, items, about());
		change((s) => writeWishes(s, list.map((w, n) => (n === i ? next : w))));
		play('tap');
	}
	function doWish(w: Wish) {
		if (w.kind === 'piece') return void (room = 'reclaim');
		if (w.kind !== 'use') {
			tab = 'decor';
			return hold(w.kind === 'near' && placedOf(items, w.a) ? w.b : w.a);
		}
		if (!about().includes(w.who)) return tell(`${heroAt(w.who).name}出任务去了，回来再说`);
		const to = view.folk.spots.find((s) => s.kind === w.a && view.folk.room(s, w.who));
		if (!to) return tell(`${nameOfKind(w.a)}收起来了，先摆出来`);
		who = w.who;
		tab = '';
		sendOff(to);
	}
	function onSet(say: string) {
		const all = about();
		const one = all[Math.floor(Math.random() * all.length)];
		if (one === undefined) return;
		view.folk.cheer(one, '♪');
		view.speak(one, say);
	}
	async function backFrom(brought = '') {
		room = '';
		await tick();
		if (!brought) return;
		area = 'city';
		tab = 'decor';
		hold(brought);
		tell(`${nameOfKind(brought)}盖好了，点城区的空地放下`);
	}

	const open = (t: Tab) => {
		tab = tab === t ? '' : t;
		picked = moving = null;
		lot = null;
		who = -1;
		holding = tab === 'road' ? 'road' : '';
		play('tap');
	};
	const stop = () => {
		holding = '';
		moving = null;
		if (tab === 'road') tab = '';
	};
	const look = (to: Area) => {
		following = false;
		view.show(to);
		play('tap');
	};
	$: wares = (
		tab === 'build' ? buildings.filter((b) => !placedOf(items, b.id)) : decors.filter((d) => !d.pop || storedOf($save, items, d.id))
	).map((one) => ({ one, have: storedOf($save, items, one.id) })).sort((a, b) => Number(!!b.have) - Number(!!a.have));
	$: places = (beat, sending && view ? [...new Map(view.folk.spots.filter((s) => view.folk.room(s, who)).map((s) => [s.kind, s])).values()].sort((a, b) => num($save, didKey(a.kind)) - num($save, didKey(b.kind))) : []);
</script>

{#if room === 'reclaim'}<Reclaim onClose={backFrom} />{/if}
<div class="base" hidden={room === 'reclaim'}>
	<div class="field">
		<BaseView
			bind:this={view}
			bind:area
			bind:following
			{items}
			grid={tab === 'build' || tab === 'decor' || tab === 'road' || tab === 'land'}
			picked={moving ?? chosen}
			lot={holding ? null : lot}
			chosen={who}
			{holding}
			{flip}
			paint={holding === 'road'}
			{badges}
			land={tab === 'land' && lots.length ? plotCost : 0}
			on:tap={onTap}
			on:paint={onPaint}
			on:drop={onDrop}
			on:plot={onPlot}
			on:person={onPerson}
			on:act={onAct}
		/>
		<div class="top">
			<button type="button" class="g-btn is-small is-gold" disabled={waiting < 1 && !extra} title={extras ? `连同${extras}` : undefined} data-halo-base-take on:click={takeAll}><img src={artUrl('icon-coin')} alt="星币" />{!extra ? `收 ${waiting}` : waiting ? `全收 ${waiting} + ${extra} 份奖` : `全收 ${extra} 份奖`}</button>
			<span class="chip" title={`最多攒 ${SAFE_HOURS} 小时${lots.length ? `。城区 ${income.city.floors} 层楼，住 ${income.city.pop} 人，每小时 ${Math.round(income.city.rate)}` : ''}${income.combos.pct ? `。主题街区 +${income.combos.pct}%` : ''}`}>每小时 {Math.round(income.rate)}</span>
			{#if income.combos.count}<span class="chip is-mint" data-halo-base-combos-chip>街区 {income.combos.count}/{combos.length} +{income.combos.pct}%</span>{/if}
			{#if shiftBonus(fleet)}<span class="chip is-mint">今天的任务 +{shiftBonus(fleet)}%</span>{/if}
			<span class="chip">{portTitle(total)} · {total} 级{goal ? `，${goal.at} 级升「${goal.title}」` : ''}</span>
		</div>
		<div class="zoom">
			<button type="button" class="g-round" aria-label="设置" aria-pressed={tab === 'set'} on:click={() => open('set')}><svg viewBox="0 0 20 20"><path d="M3 6h7m4 0h3M3 14h3m4 0h7" /><circle cx="12" cy="6" r="2" /><circle cx="8" cy="14" r="2" /></svg></button>
			<button type="button" class="g-round" aria-label="拉近" on:click={() => view.zoomBy(1.25)}><svg viewBox="0 0 20 20"><path d="M10 5v10M5 10h10" /></svg></button>
			<button type="button" class="g-round" aria-label="拉远" on:click={() => view.zoomBy(0.8)}><svg viewBox="0 0 20 20"><path d="M5 10h10" /></svg></button>
		</div>
		{#if note}<div class="note" role="status">{note}</div>{/if}
		<div class="corner">
			{#if holding || moving || past.length}
				<div class="g-row">
					{#if holding || moving}
						<button type="button" class="g-btn is-small" on:click={stop}>{holding === 'road' ? '铺完了' : '不放了'}</button>
						{#if holding !== 'road'}<button type="button" class="g-btn is-small" on:click={turn}>转向</button>{/if}
					{/if}
					{#if past.length}<button type="button" class="g-btn is-small" on:click={undo}>撤销</button>{/if}
				</div>
			{/if}
			{#if lots.length}
				<div class="areas" role="group" aria-label="看哪里">
					{#each areas as to (to)}<button type="button" aria-pressed={area === to} on:click={() => look(to)}>{areaNames[to]}</button>{/each}
				</div>
			{/if}
		</div>
	</div>

	<div class="dock">
		{#if person}
			<div class="info">
				<img class="face" src={artUrl(faceArt(who))} alt="" />
				<div class="about"><h3>{heroAt(who).name} <span class="g-tag">{heroAt(who).role}</span></h3><p>{doing}。</p></div>
				<div class="acts">
					<button type="button" class="g-btn is-small is-sky" on:click={() => view.chat(who)}>说句话</button>
					<button type="button" class="g-btn is-small is-mint" aria-pressed={sending} on:click={() => (sending = !sending)}>让 ta 去…</button>
					{#if personRunnerCmd}
						<button type="button" class="g-btn is-small is-coral" data-halo-base-person-dispatch={personHero?.id} on:click={dispatchPersonWork}>给 ta 派活</button>
					{:else if personModel || personPage}
						<button type="button" class="g-btn is-small is-gold" data-halo-base-person-chat={personHero?.id} on:click={dispatchPersonWork}>{personPage ? personPage.label : '找 ta 开聊'}</button>
					{/if}
					<button type="button" class="g-btn is-small" aria-pressed={following} on:click={() => (following = !following)}>{following ? '不跟了' : '跟着看'}</button>
				</div>
			</div>
			{#if sending}
				<div class="shelf">
					{#each places as s (s.kind)}
						<button type="button" class="ware is-low" on:click={() => sendOff(s)}>
							<img src={s.lot ? artUrl(`city-${s.lot}-${lots.find((l) => l.lot.id === s.lot)?.tier ?? 1}`) : itemArt(s.kind, Math.max(1, levelOf($save, s.kind)))} alt="" /><b>{acts[s.kind].name}</b>
							{#if !num($save, didKey(s.kind))}<small>没玩过</small>{/if}
						</button>
					{/each}
				</div>
			{/if}
		{:else if here && spot}
			<div class="info">
				<img src={artUrl(`city-${here.lot.id}-${here.tier}`)} alt="" />
				<div class="about">
					<h3>{here.lot.name} <span class="g-tag">{here.floor} 层</span></h3>
					<p>{here.lot.project} · {here.lot.role}</p>
					{#if here.to}<div class="g-bar" title={`${here.done} / ${here.to}`}><i style:width={`${((here.done - here.from) / (here.to - here.from)) * 100}%`}></i></div>{/if}
					<small>
						完成 {here.done} 件真事（修复 {here.repairs}），近 7 天 {here.week} 件{here.to ? `，再 ${here.to - here.done} 件长一层` : ''}{here.open ? `。还有 ${here.open} 条建议等你拍板` : ''}
						{#if cut}<br />甲板这头的桥口被挡住了，大家过不来。{/if}
					</small>
				</div>
				<div class="acts">
					{#if here.fresh}<button type="button" class="g-btn is-small is-gold" on:click={() => here && unwrap([here])}>拆礼包 +{here.fresh * GIFT_COINS}</button>{/if}
					{#if admin}<button type="button" class="g-btn is-small is-coral" data-halo-city-lot-dispatch={here.lot.id} on:click={() => here && dispatchProject(here)}>给此项目派活</button>{/if}
					{#if LOT_PORT_PLACE[here.lot.id]}<button type="button" class="g-btn is-small is-mint" data-halo-city-lot-go={here.lot.id} on:click={() => { const t = here && LOT_PORT_PLACE[here.lot.id]; if (t) go(t.place); }}>{LOT_PORT_PLACE[here.lot.id]?.label}</button>{/if}
					<button type="button" class="g-btn is-small is-sky" on:click={() => spot && send(spot)}>叫人来{act?.name}</button>
				</div>
			</div>
		{:else if home && chosen}
			{@const by = income.by[home.id]}
			<div class="info">
				<img src={itemArt(home.id, homeLevel)} alt="" />
				<div class="about">
					<h3>{home.name} <span class="g-tag">{homeLevel} / {LEVEL_MAX} 级</span></h3>
					<p>{home.note}</p>
					<small>
						每小时 {Math.round(by?.rate ?? 0)} 星币 · 周围装饰 +{by?.charm ?? 0}% · {by?.linked ? `通了路 +${LINK_BONUS}%` : `没通路，铺条路到停机坪能 +${LINK_BONUS}%`}<br />{home.perk(homeLevel)}{price ? `，下一级 ${home.perk(homeLevel + 1)}` : ''}
					</small>
				</div>
				<div class="acts">
					{#if home.room === 'forge'}
						<button type="button" class="g-btn is-small is-sky" disabled={!forge.alloy} on:click={smelt}>{forge.alloy ? `取 ${forge.alloy} 合金` : '等真任务交货'}</button>
					{:else}
						<button type="button" class="g-btn is-small is-sky" on:click={() => home && enter(home)}>进去</button>
					{/if}
					{#if homeReal}
						<button type="button" class="g-btn is-small" data-halo-base-building-real={home.id} on:click={() => homeReal && $portGo?.(homeReal.href)}>{homeReal.label}</button>
					{/if}
					{#if price}
						<button type="button" class="g-btn is-small is-mint" on:click={() => home && raise(home)}>
							升级 <img src={artUrl('icon-coin')} alt="星币" />{price.coins}{#if price.alloy}<img src={artUrl('icon-alloy')} alt="合金" />{price.alloy}{/if}
						</button>
					{/if}
					{#if spot}<button type="button" class="g-btn is-small" on:click={() => spot && send(spot)}>叫人来{act?.name}</button>{/if}
					<button type="button" class="g-btn is-small" on:click={shift}>移动</button>
				</div>
			</div>
		{:else if chosen}
			{@const d = decorOf(chosen.kind)}
			<div class="info">
				<img src={itemArt(chosen.kind)} alt="" />
				<div class="about">
					<h3>{d?.name}{#if d?.pop} <span class="g-tag">住 {d.pop} 人</span>{/if}</h3>
					<p>{chosen.x < CITY_X ? `让 ${CHARM_REACH} 格以内的建筑多赚 ${d?.charm}%。同一种挨着放，第二件起减半。` : `让整个城区多赚 ${d?.charm}%。同一种第二件起减半。`}</p>
				</div>
				<div class="acts">
					{#if spot}<button type="button" class="g-btn is-small is-sky" on:click={() => spot && send(spot)}>叫人来{act?.name}</button>{/if}
					<button type="button" class="g-btn is-small" on:click={shift}>移动</button>
					<button type="button" class="g-btn is-small" on:click={turn}>转向</button>
					<button type="button" class="g-btn is-small" on:click={() => chosen && away(chosen)}>收起来</button>
				</div>
			</div>
		{:else}
			<div class="g-tabs">
				<button type="button" aria-pressed={tab === 'build'} on:click={() => open('build')}>建筑</button>
				<button type="button" aria-pressed={tab === 'decor'} on:click={() => open('decor')}>装饰</button>
				<button type="button" aria-pressed={tab === 'road'} on:click={() => open('road')}>铺路</button>
				<button type="button" aria-pressed={tab === 'land'} on:click={() => open('land')}>扩建</button>
				<button type="button" aria-pressed={tab === 'wish'} on:click={() => open('wish')}>心愿{#if granted}<i aria-label={`${granted} 个做到了`}></i>{/if}</button>
				<button type="button" aria-pressed={tab === 'book'} on:click={() => open('book')}>图鉴</button>
				<button type="button" on:click={() => { stop(); room = 'reclaim'; play('tap'); }}>开荒</button>
			</div>
			{#if steps.length}
				<div class="steps" role="group" aria-label="现在最划算" data-halo-base-steps>
					{#each steps as step (step.id)}
						<button type="button" class="step" data-halo-base-step={step.id} on:click={() => takeStep(step)}>
							<span><b>{step.title}</b><small>{step.note}</small></span>
							<em>{step.go}{step.gain ? ` +${step.gain}/时` : ''}</em>
						</button>
					{/each}
				</div>
			{/if}
			{#if tab === 'build' || tab === 'decor'}
				{#if tab === 'decor'}
					<div class="tools">
						<button type="button" class="g-btn is-small" on:click={arrange}>帮我摆（{areaNames[area]}）</button>
						<button type="button" class="g-btn is-small" on:click={clear}>装饰全收起（{areaNames[area]}）</button>
					</div>
				{/if}
				<div class="shelf">
					{#each wares as { one, have } (one.id)}
						<button type="button" class="ware" class:is-on={holding === one.id} disabled={!have && coins < one.coins} on:click={() => hold(one.id)}>
							<img src={itemArt(one.id, Math.max(1, levelOf($save, one.id)))} alt="" loading="lazy" />
							<b>{one.name}</b>
							<span>{#if have}仓库里 {have}{:else}<img src={artUrl('icon-coin')} alt="星币" />{one.coins}{/if}</span>
							{#if 'charm' in one}<small>魅力 +{one.charm}%{one.pop ? ` · 住 ${one.pop} 人` : ''}</small>{/if}
						</button>
					{:else}
						<p class="none">能建的都建好了，点甲板上的建筑可以升级。</p>
					{/each}
				</div>
				{#if tab === 'build' && !freeSpot(items, 'dorm', ground)}<p class="none">甲板满了，扩建或者收起一些装饰。</p>{/if}
			{:else if tab === 'road'}
				<p class="none">点或拖着铺，点铺好的收回。还有 {storedOf($save, items, 'road')} 块，用完每块 {ROAD_COINS} 星币。通到停机坪的建筑多赚 {LINK_BONUS}%。</p>
			{:else if tab === 'land'}
				<p class="none">
					甲板现在是 {size} × {size}。
					{#if sizes[nextLand]}
						<button type="button" class="g-btn is-small is-gold" disabled={coins < landCost[nextLand]} on:click={widen}>扩到 {sizes[nextLand]} × {sizes[nextLand]} <img src={artUrl('icon-coin')} alt="星币" />{landCost[nextLand]}</button>
					{:else}已经最大了。{/if}
					{#if plots}<span>城区还能填 {plots} 块海，点海上的牌子，这一块 {plotCost} 星币。{#if area === 'deck'}<button type="button" class="g-btn is-small" on:click={() => look('city')}>去城区</button>{/if}</span>{/if}
				</p>
			{:else if tab === 'wish'}
				<YardWish {items} onGive={giveWish} onSwap={swapWish} onDo={doWish} />
			{:else if tab === 'book'}
				<YardBook {standing} {combos} {onPlay} />
			{:else if tab === 'set'}
				<YardSet onChange={onSet} />
			{/if}
		{/if}
		{#if (spot || person) && !holding}
			<div class="who">
				{#if spot && act}
					<span>{users.length ? '这会儿在这儿：' : `现在没人，坐得下 ${act.seats.length} 个`}</span>
					{#each users as w (w.who)}<button type="button" on:click={() => onPerson(new CustomEvent('person', { detail: w.who }))}><img src={artUrl(faceArt(w.who))} alt="" />{heroAt(w.who).name}{w.use?.on ? '' : '（在路上）'}</button>{/each}
				{/if}
				<button type="button" class="shut" on:click={() => { picked = lot = null; who = -1; sending = following = false; }}>关上</button>
			</div>
		{/if}
	</div>
</div>
{#if room === 'dorm'}<Dorm onClose={() => (room = '')} />{:else if room === 'scope'}<Scope onClose={() => (room = '')} onGo={go} />{/if}

<style>
	.base {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
	}
	.field {
		position: relative;
		flex: 1;
		min-height: 0;
	}
	.top {
		position: absolute;
		inset: 10px 10px auto;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		pointer-events: none;
	}
	.top button {
		pointer-events: auto;
	}
	.chip {
		padding: 3px 11px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		font-size: 12.5px;
		font-weight: 800;
	}
	.chip.is-mint {
		background: #c9f5df;
	}
	.zoom {
		position: absolute;
		right: 10px;
		bottom: 10px;
		display: grid;
		gap: 8px;
	}
	.note {
		position: absolute;
		z-index: 2;
		bottom: 64px;
		left: 50%;
		width: max-content;
		max-width: calc(100% - 120px);
		padding: 5px 16px;
		border: 3px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		font-weight: 850;
		transform: translateX(-50%);
		pointer-events: none;
	}
	.base[hidden] {
		display: none;
	}
	.corner {
		position: absolute;
		bottom: 10px;
		left: 10px;
		display: grid;
		gap: 8px;
		justify-items: start;
	}
	.g-row {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.areas {
		display: flex;
		overflow: hidden;
		border: 3px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
	}
	.areas button {
		min-height: 38px;
		padding: 0 13px;
		border: 0;
		background: none;
		color: var(--ink);
		font: inherit;
		font-size: 13px;
		font-weight: 850;
		cursor: pointer;
	}
	.areas button[aria-pressed='true'] {
		background: var(--gold);
	}
	.steps {
		display: flex;
		gap: 8px;
		padding: 10px 12px 0;
		overflow-x: auto;
		overscroll-behavior: contain;
	}
	.step {
		display: flex;
		flex: 1 0 auto;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		max-width: 420px;
		min-height: 46px;
		padding: 5px 7px 5px 12px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: #dcf8e8;
		color: var(--ink);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.step b,
	.step small {
		display: block;
		line-height: 1.35;
		white-space: nowrap;
	}
	.step b {
		font-size: 13.5px;
	}
	.step small {
		font-size: 11.5px;
	}
	.step em {
		flex: none;
		padding: 3px 10px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		font-size: 12.5px;
		font-style: normal;
		font-weight: 850;
		white-space: nowrap;
	}
	.tools {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		padding: 10px 12px 0;
	}
	.who {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		padding: 8px 12px 0;
		font-size: 12.5px;
		font-weight: 700;
	}
	.who button {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-height: 32px;
		padding: 0 10px 0 3px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		cursor: pointer;
	}
	.who img {
		width: 24px;
		height: 24px;
		border-radius: 50%;
		object-fit: cover;
	}
	.who .shut {
		margin-left: auto;
		padding: 0 12px;
	}
	.dock {
		border-top: 3px solid var(--ink);
		background: var(--cream);
		padding-bottom: 12px;
	}
	.shelf {
		display: flex;
		gap: 8px;
		padding: 10px 12px 2px;
		overflow-x: auto;
		overscroll-behavior: contain;
	}
	.ware {
		display: grid;
		flex: none;
		justify-items: center;
		width: 104px;
		padding: 6px 4px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
		color: var(--ink);
		cursor: pointer;
	}
	.ware.is-low > img {
		height: 48px;
	}
	.ware small {
		font-size: 11.5px;
	}
	.ware.is-on {
		background: #ffe9a8;
		outline: 3px solid var(--coral);
	}
	.ware:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
	.ware > img {
		width: 84px;
		height: 62px;
		object-fit: contain;
	}
	.ware b {
		font-size: 13px;
	}
	.ware span {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		font-size: 12.5px;
		font-weight: 800;
	}
	.ware span img {
		width: 18px;
	}
	.none {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
		margin: 0;
		padding: 12px 14px 2px;
		font-weight: 650;
	}
	.info {
		display: grid;
		grid-template-columns: 96px minmax(0, 1fr) auto;
		gap: 4px 12px;
		align-items: center;
		padding: 10px 12px 0;
	}
	.info > img {
		width: 96px;
		max-height: 92px;
		object-fit: contain;
	}
	.info > .face {
		justify-self: center;
		width: 64px;
		height: 64px;
		border: 3px solid var(--ink);
		border-radius: 50%;
		object-fit: cover;
	}
	.info .g-bar {
		max-width: 320px;
	}
	h3 {
		margin: 0;
		font-size: 16px;
		font-weight: 900;
	}
	.about p {
		margin: 2px 0;
		font-size: 13px;
	}
	.about small {
		display: block;
		line-height: 1.45;
	}
	/* in rows: a tall column would push the map up under the finger that picked something */
	.acts {
		display: flex;
		flex-flow: row wrap;
		justify-content: flex-end;
		gap: 8px;
		max-width: min(54vw, 620px);
	}
	@media (max-width: 599px) {
		.dock .g-tabs {
			gap: 4px;
		}
		.dock .g-tabs button {
			padding: 0 2px;
			border-width: 2px;
			font-size: 13px;
		}
		.info {
			grid-template-columns: 72px minmax(0, 1fr);
		}
		.info > img {
			width: 72px;
		}
		.acts {
			grid-column: 1 / -1;
			justify-content: flex-start;
			max-width: none;
		}
	}
</style>
