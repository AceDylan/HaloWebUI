<script lang="ts">
	// 星海餐厅: the counter by day, one evening at a time; robots keep it open in between.
	import { onDestroy, onMount } from 'svelte';
	import { markHermesChatRead } from '$lib/apis/hermes';
	import { hermesBackgroundRuns } from '$lib/stores';
	import { artUrl } from './art';
	import {
		CREW_GUEST,
		crowdOf,
		dishes,
		dishOf,
		fame,
		fameOf,
		guestArt,
		guests,
		IDLE_HOURS,
		idleCoins,
		takeIdle,
		idleRate,
		knows,
		larderOf,
		lookOf,
		looks,
		masteryOf,
		MASTER_MAX,
		menuOf,
		MENU_MOST,
		nights,
		nightsOf,
		priceUp,
		RUSH_MAX,
		rushOf,
		rushOpen,
		specialName,
		specialPlus,
		stoves,
		upgradeCost,
		upgrades,
		workNightOf,
		worthOf,
		type Night,
		type Upgrade
	} from './diner-data';
	import { carry, cook, OPEN_SECONDS, readyCarryCount, serveAllReady, settle, start, step, urgentDishesOf, wantsOf, type Evening, type Pan } from './diner-engine';
	import { speciesOf } from './fishing-data';
	import { roster, visitorsOf } from './crew-live';
	import { heroAt } from './heroes';
	import { crew, type Fleet } from './orbit';
	import { dayKey } from './rand';
	import { add, addToday, atLeast, buy, change, earn, num, own, prefer, save, write } from './save';
	import { buzz, play } from './sfx';
	import { collectedSpecialties, TAKEOUT_SPECIALTIES } from './takeout-data';
	import { loadToday, todayCounts } from './today';
	import { clockText, holdClose, portGo, taskNews, type Place } from './ui';
	import Errand from './Errand.svelte';
	import ErrandButton from './ErrandButton.svelte';
	import { unseen } from './errands';
	import TakeoutBar from './TakeoutBar.svelte';

	export let fleet: Fleet;
	export let go: ((place: Place) => void) | null = null;

	type Tab = 'menu' | 'staff' | 'look' | 'album';
	const day = dayKey();
	const crowd = crowdOf(day);

	let tab: Tab = 'menu';
	let e: Evening | null = null;
	let paused = false;
	let why = '';
	let special = '';
	let choosing = false;
	/** how the evening goes is chosen at the door */
	let atDoor = false;
	/** the night market level just opened by this evening */
	let opened = 0;
	let result: (ReturnType<typeof settle> & { e: Evening }) | null = null;
	let frame = 0;
	let shake = 0;
	let throwId = 0;
	let now = Date.now();
	const clock = setInterval(() => (now = Date.now()), 15_000);

	$: menu = menuOf($save);
	$: look = lookOf($save);
	$: served = num($save, 'dn.served');
	$: rate = idleRate($save);
	$: waiting = idleCoins($save, now);
	$: larder = larderOf($save);
	$: takeoutOwned = new Set(collectedSpecialties($save).map((sp) => sp.planetIdx));
	$: next = fame.find(([n]) => served < n);
	$: specialRarity = speciesOf(special)?.rarity ?? 0;
	$: if (num($save, 'dn.chef') && !num($save, 'dn.at')) change((s) => atLeast(s, 'dn.at', Math.floor(Date.now() / 1000)));

	$: most = rushOpen($save);
	$: rush = Math.min(most, Number($save.pref['diner.rush'] ?? most));
	$: tonight = nightsOf(day, num($save, 'dn.days'));
	$: bonusNight = workNightOf({
		tasksToday: fleet.today.reduce((a, b) => a + b, 0) + ($todayCounts.task ?? 0),
		runningTasks: $hermesBackgroundRuns.length,
		drawsToday: ($todayCounts.draw ?? 0) + ($todayCounts.redraw ?? 0),
		talksToday: ($todayCounts.ask ?? 0) + ($todayCounts.discuss ?? 0)
	});
	const setRush = (n: number) => (change((s) => prefer(s, 'diner.rush', n)), play('tap'));

	onMount(() => {
		void loadToday(30_000);
	});

	function openUp(night: Night = nights[0]) {
		const n = (id: string) => num($save, `dn.${id}`);
		const plus = special ? specialPlus[specialRarity] : 0;
		const hard = rushOf(rush);
		atDoor = false;
		opened = 0;
		e = start({
			seed: (Date.now() ^ (Math.random() * 1e9)) >>> 0,
			menu,
			seats: 4 + n('seat'),
			slots: [1 + n('st0'), 1 + n('st1'), 1 + n('st2'), 1 + n('st3')],
			fire: (1 + worthOf(n('fire')) * 0.08) * night.fire,
			patience: (1 + worthOf(n('music')) * 0.08) * night.patience * hard.patience,
			chef: n('chef'),
			waiter: n('waiter'),
			price: priceUp($save) * (1 + plus / 100) * night.pay * hard.pay,
			night,
			pace: night.pace * hard.pace,
			vip: n('vip'),
			mastery: Object.fromEntries(menu.map((id) => [id, masteryOf(num($save, `cook.${id}`))])),
			crowd: crowd.stove,
			tip: 1 + look.tip / 100,
			crew: [...[0, 1, 2].filter((i) => fleet.today[i] > 0), ...visitorsOf($roster)]
		});
		if (special) change((s) => add(s, `eat.${special}`));
		special = '';
		result = null;
		paused = false;
		choosing = false;
		holdClose.set(() => pause());
		play('ult');
		let last = performance.now();
		const loop = (t: number) => {
			frame = requestAnimationFrame(loop);
			const real = Math.min(0.1, (t - last) / 1000);
			last = t;
			if (!e || paused || result) return;
			step(e, real);
			for (const sound of e.sounds) play(sound);
			e.sounds.length = 0;
			e = e;
			if (e.over) finish();
		};
		cancelAnimationFrame(frame);
		frame = requestAnimationFrame(loop);
	}
	function pause(reason = '') {
		if (!e || result) return;
		paused = true;
		why = reason;
	}
	function finish() {
		if (!e) return;
		cancelAnimationFrame(frame);
		holdClose.set(null);
		const got = settle(e);
		const evening = e;
		result = { ...got, e: evening };
		change((s) => {
			earn(s, got.coins);
			add(s, 'dn.served', evening.served);
			add(s, 'dn.days');
			atLeast(s, 'dn.best', got.coins);
			if (got.stars >= 2 && rush === rushOpen(s) && rush < RUSH_MAX) atLeast(s, 'dn.rush', (opened = rush + 1));
			atLeast(s, 'dn.combo', evening.bestCombo);
			for (const [id, n] of Object.entries(evening.plates)) add(s, `cook.${id}`, n);
			for (const [g, n] of Object.entries(evening.met)) add(s, `guest.${g}`, n);
			addToday(s, 'shift');
			addToday(s, 'serve', evening.served);
			if (evening.crewTips.shards) add(s, 'shard.in', evening.crewTips.shards);
			if (evening.crewTips.shrimp) add(s, 'shrimp.in', evening.crewTips.shrimp);
			// a meal together: the crew remember it in the dormitory
			for (const g of Object.keys(evening.met)) if (Number(g) >= CREW_GUEST && Number(g) < CREW_GUEST + crew.length && !s.day[day]?.[`meal.${g}`]) {
				addToday(s, `meal.${g}`);
				add(s, `heart.${Number(g) - CREW_GUEST}`);
			}
		});
	}
	function close() {
		if (!e) return;
		e.over = true;
		paused = false;
		finish();
	}
	/** a 真事卡 after closing time, once an evening: one more table comes in */
	let errand = false;
	let lateTable = false;
	$: tip = result ? Math.max(25, Math.round(result.coins * 0.15)) : 0;
	function seatLate() {
		if (lateTable) return;
		lateTable = true;
		change((s) => {
			earn(s, tip);
			add(s, 'dn.served', 2);
		});
	}
	/** a result nobody has looked at yet: off to it, and the table is cleared */
	let readingId = '';
	function serve(one: { id: string; href: string }) {
		unseen.update((list) => list.filter((other) => other.id !== one.id));
		leave();
		$portGo?.(one.href);
	}
	async function markRead(one: { id: string; chatId?: string }) {
		if (!one.chatId || readingId) return;
		readingId = one.id;
		try {
			await markHermesChatRead(localStorage.token, one.chatId);
			unseen.update((list) => list.filter((other) => other.id !== one.id));
			play('snap');
		} catch {
			play('no');
		} finally {
			readingId = '';
		}
	}
	function leave() {
		lateTable = false;
		e = null;
		result = null;
	}
	let news = $taskNews;
	$: if ($taskNews !== news) {
		news = $taskNews;
		pause('AI 交报告了，菜先保温');
	}
	const hide = () => document.hidden && pause();
	onDestroy(() => {
		cancelAnimationFrame(frame);
		clearInterval(clock);
		holdClose.set(null);
	});

	function onDish(id: string) {
		if (!e || paused) return;
		if (!cook(e, id)) play('no');
		e = e;
	}
	function onPan(pan: Pan) {
		if (!e || paused) return;
		const what = carry(e, pan);
		if (what === 'served') buzz(15);
		else if (what === 'none') {
			// nobody wants it: a second tap throws it away
			if (throwId === pan.id) e.pans = e.pans.filter((p) => p !== pan);
			throwId = pan.id;
			shake = pan.id;
			setTimeout(() => (shake = 0), 300);
			play('no');
		}
		e = e;
	}
	function serveAll() {
		if (!e || paused || result) return;
		const { served: sCount, thrown } = serveAllReady(e);
		if (!sCount && !thrown) return play('no');
		if (sCount) buzz(sCount > 1 ? [15, 15, 25] : 15);
		e = e;
	}
	function onKey(ev: KeyboardEvent) {
		if (!e || paused || result || errand) return;
		const tag = (ev.target as HTMLElement | null)?.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
		if (ev.code === 'Space') {
			ev.preventDefault();
			if (!ev.repeat) serveAll();
		} else if (/^Digit[1-6]$/.test(ev.code)) {
			const dish = panel[Number(ev.code.slice(5)) - 1];
			if (dish) {
				ev.preventDefault();
				onDish(dish.id);
			}
		}
	}
	function collect() {
		const got = waiting;
		if (got < 1) return;
		change((s) => takeIdle(s, got));
		now = Date.now();
		play('coin');
		buzz(30);
	}
	function pickDish(id: string) {
		const list = menu.includes(id) ? menu.filter((d) => d !== id) : [...menu, id];
		if (!list.length || list.length > MENU_MOST) return play('no');
		change((s) => write(s, 'diner.menu', list.join(' ')));
		play('snap');
	}
	function upgrade(u: Upgrade) {
		const n = num($save, `dn.${u.id}`);
		if (n >= u.max || !buy(upgradeCost(u, n), (s) => {
			atLeast(s, `dn.${u.id}`, n + 1);
			if (u.id === 'chef') atLeast(s, 'dn.at', Math.floor(Date.now() / 1000));
		})) return play('no');
		play('level');
	}
	function dress(l: (typeof looks)[number]) {
		const have = !l.coins || $save.own.includes(`look.${l.id}`);
		if (!have && !buy(l.coins, (s) => own(s, `look.${l.id}`))) return play('no');
		change((s) => prefer(s, 'diner.look', l.id));
		play(have ? 'tap' : 'level');
	}
	const nameOf = (g: number) => (g >= CREW_GUEST ? heroAt(g - CREW_GUEST).name : guests[g].name);
	const crewBadgeOf = (g: number) => {
		const idx = g - CREW_GUEST;
		if (idx < 0) return '';
		const h = heroAt(idx);
		if (idx < 3 && fleet.today[idx] > 0) return `${h.name} · 刚交 ${fleet.today[idx]} 单`;
		return `${h.name} · 今日在岗`;
	};
	const canUpgrade = (id: string) => upgrades.filter((u) => u.id === id)[0];
	$: panel = e?.setup.menu.map(dishOf) ?? [];
	$: readyCount = e ? readyCarryCount(e) : 0;
	$: urgentDishes = e ? urgentDishesOf(e) : new Set<string>();
</script>

<svelte:document on:visibilitychange={hide} />
<svelte:window on:keydown={onKey} />

{#if e}
	<div class="hall" style:background-image={`linear-gradient(${look.wash}, ${look.wash}), url(${artUrl('diner')})`}>
		<div class="line">
			<b class="clock">{e.t < OPEN_SECONDS ? `打烊 ${clockText(OPEN_SECONDS - e.t)}` : '最后几位'}</b>
			<span class="g-money"><img src={artUrl('icon-coin')} alt="营业额" />{e.coins}</span>
			{#if e.fever > 0}<span class="fever-pill" data-halo-diner-fever>满堂红 {Math.ceil(e.fever)}s</span>{/if}
			{#if e.combo > 1}{#key e.combo}<span class="combo">连上 ×{e.combo}</span>{/key}{/if}
			<button
				type="button"
				class="g-btn is-small is-gold serve-all"
				data-halo-diner-serve-all
				disabled={paused || !readyCount}
				title="把所有已熟且有客人的菜一键端出，并清理糊锅（空格键）"
				on:click={serveAll}
			>
				一键齐上{#if readyCount} ({readyCount}){/if}
			</button>
			<button type="button" class="g-round" aria-label="暂停" on:click={() => pause()}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 5v10M13 5v10" /></svg></button>
		</div>
		<div class="seats" class:is-many={e.setup.seats > 5} style:--n={e.setup.seats}>
			{#each Array.from({ length: e.setup.seats }, (_, i) => i) as seat (seat)}
				{@const s = e.sittings.find((one) => one.seat === seat)}
				<div class="seat">
					{#if s}
						{#key s.id}
							<div class="order" class:is-hurry={s.left < s.patience * 0.3 && !s.bye}>
								{#each s.order as o}<span class:is-done={o.done}><img src={artUrl(`dish-${o.dish}`)} alt={dishOf(o.dish).name} /></span>{/each}
								<i class="wait"><i style:transform={`scaleX(${Math.max(0, s.left / s.patience)})`} style:background={s.left > s.patience * 0.5 ? '#46d39a' : s.left > s.patience * 0.25 ? '#ffc83d' : '#ff5a50'}></i></i>
							</div>
							<img class="guest" class:is-crew={s.guest >= CREW_GUEST} class:is-bye={s.bye > 0} class:is-angry={!s.happy} src={artUrl(guestArt(s.guest))} alt={nameOf(s.guest)} />
							{#if s.guest >= CREW_GUEST && !s.bye}<span class="crew-tag" data-halo-diner-crew-guest={s.guest - CREW_GUEST}>{crewBadgeOf(s.guest)}</span>{/if}
						{/key}
					{/if}
					{#each e.notes.filter((n) => n.seat === seat) as n}<b class="float" class:is-bad={n.kind === 'leave'} style:--up={1.1 - n.life}>{n.text}</b>{/each}
				</div>
			{/each}
		</div>
		<div class="kitchen">
			{#each stoves as st, i}
				{@const mine = e.pans.filter((p) => p.stove === i)}
				<section class:is-hot={crowd.stove === i}>
					<div class="pans" class:is-many={e.setup.slots[i] > 2}>
						{#each Array.from({ length: e.setup.slots[i] }, (_, k) => k) as k}
							{@const p = mine[k]}
							<button type="button" class="pan" class:is-ready={p && p.done >= 1 && !p.burnt} class:is-burnt={p?.burnt} class:is-shake={p && shake === p.id} disabled={!p} aria-label={p ? `${dishOf(p.dish).name}${p.burnt ? '糊了' : p.done >= 1 ? '好了，端走' : '在做'}` : '空着'} on:click={() => p && onPan(p)}>
								{#if p}
									<img src={artUrl(`dish-${p.dish}`)} alt="" />
									{#if p.done < 1}<i style:transform={`scaleY(${1 - p.done})`}></i>{:else if p.stood > 4 && !p.burnt}<em>!</em>{/if}
								{:else}<img class="kit" src={artUrl(`kit-${st.art}`)} alt="" />{/if}
							</button>
						{/each}
					</div>
					<div class="cards">
						{#each panel.filter((d) => d.stove === i) as d (d.id)}
							{@const want = wantsOf(e, d.id).length}
							{@const urgent = urgentDishes.has(d.id)}
							<button type="button" class:is-wanted={want > 0} class:is-urgent={urgent} disabled={mine.length >= e.setup.slots[i]} on:click={() => onDish(d.id)}>
								<img src={artUrl(`dish-${d.id}`)} alt="" /><b>{d.name}</b>{#if want}<em>{want}</em>{/if}{#if urgent}<u class="urg-tag" data-halo-diner-urgent={d.id}>急</u>{/if}
							</button>
						{/each}
					</div>
				</section>
			{/each}
		</div>
		{#if errand}<Errand boon={`多来一桌，+${tip} 星币`} back="收工" on:done={seatLate} on:close={() => (errand = false)} />{/if}
		{#if result}
			<div class="g-veil">
				<div class="g-sheet">
					<img class="prize" src={artUrl(result.stars ? 'kit-chef' : 'guest-4')} alt="" />
					<h3>{['今天有点忙乱', '打烊了', '生意不错', '座无虚席！'][result.stars]}</h3>
					<p class="stars" aria-label={`${result.stars} 星`}>{#each [1, 2, 3] as n}<i class:is-on={result.stars >= n}>★</i>{/each}</p>
					<p>招待好 {result.happy} 位{result.lost ? `，等不及走了 ${result.lost} 位` : '，一位都没走'} · 上菜 {result.e.served} 道 · 最长连上 {result.e.bestCombo}{#if result.e.fevers} · 满堂红 {result.e.fevers} 次{/if}</p>
					{#if result.e.crewTips.shards || result.e.crewTips.shrimp}
						<p class="crew-bonus" data-halo-diner-crew-tips>
							在岗伙伴谢礼：{[
								result.e.crewTips.shards ? `星牌碎片 ×${result.e.crewTips.shards}` : '',
								result.e.crewTips.shrimp ? `蓝虾饵 ×${result.e.crewTips.shrimp}` : ''
							].filter(Boolean).join('、')}
						</p>
					{/if}
					{#if opened}<p><b>夜市等级 {opened} 开了</b>：客人更多更急，菜价也更高。</p>{/if}
					<p class="gain"><img src={artUrl('icon-coin')} alt="星币" />+{result.coins}<small>营业额 {result.e.coins}，扣掉食材和房租</small></p>
					{#if $unseen.length && $portGo}
						<div class="unseen" data-halo-diner-unseen>
							<small>今天做好、你还没看的</small>
							{#each $unseen.slice(0, 3) as one (one.id)}
								<span class="unseen-row">
									<button type="button" class="g-btn is-small" on:click={() => serve(one)}>{one.title}</button>
									{#if one.chatId}
										<button
											type="button"
											class="g-btn is-small is-mint"
											disabled={readingId === one.id}
											data-halo-diner-unseen-read={one.id}
											on:click={() => void markRead(one)}
										>
											已读
										</button>
									{/if}
								</span>
							{/each}
						</div>
					{/if}
					<div class="g-acts">
						<button type="button" class="g-btn is-gold" on:click={() => (leave(), (atDoor = true))}>再开一晚</button>
						<button type="button" class="g-btn" on:click={leave}>收拾厨房</button>
						{#if !lateTable}<ErrandButton boon={`多来一桌，+${tip} 星币`} onOpen={() => (errand = true)} />{/if}
					</div>
				</div>
			</div>
		{:else if paused}
			<div class="g-veil">
				<div class="g-sheet">
					<h3>{why || '先停一下'}</h3>
					<p><small>看客人头上的单子，点下面的菜开火；做好的会发亮，点一下就端过去。热锅和烤炉上放久了会糊。</small></p>
					<div class="g-acts"><button type="button" class="g-btn is-mint" on:click={() => (paused = false)}>继续营业</button><button type="button" class="g-btn" on:click={close}>提前打烊</button></div>
				</div>
			</div>
		{/if}
	</div>
{:else}
	<div class="g-roll shop" style:background-image={`linear-gradient(${look.wash}, ${look.wash}), url(${artUrl('diner')})`}>
		<div class="grid">
			<TakeoutBar {go} onOpenAlbum={() => { tab = 'album'; play('tap'); }} />
			<section class="g-card front">
				<img src={artUrl('bld-diner-1')} alt="" />
				<div>
					<h3>{fameOf(served)[1]}</h3>
					<p>今天来的多是<b>{crowd.planet}</b>的客人，爱点<b>{stoves[crowd.stove].name}</b>的菜，价钱多给一半。</p>
					<small>上过 {served} 道菜{next ? `，到 ${next[0]} 道升「${next[1]}」` : ''}{[0, 1, 2].some((i) => fleet.today[i]) ? '。今天做完任务的驾驶员下班会来吃饭' : ''}</small>
					<div class="acts">
						<button type="button" class="g-btn is-coral" on:click={() => ((atDoor = true), play('tap'))}>开门营业</button>
						<button type="button" class="g-btn" class:is-sky={!!special} disabled={!larder.length} on:click={() => (choosing = true)}>{special ? `${specialName(special)} +${specialPlus[specialRarity]}%` : '挂一道今日招牌'}</button>
					</div>
				</div>
			</section>
			<section class="g-card till">
				{#if rate}
					<button type="button" class="g-btn is-small is-gold" disabled={waiting < 1} on:click={collect}><img src={artUrl('icon-coin')} alt="星币" />收 {waiting}</button>
					<span>机器人看店，每小时约 {Math.round(rate)} 星币，最多攒 {IDLE_HOURS} 小时</span>
				{:else}
					<img src={artUrl('kit-chef')} alt="" /><span>请一位机器人厨师，不在的时候也能营业。</span>
					<button type="button" class="g-btn is-small is-gold" on:click={() => upgrade(canUpgrade('chef'))}><img src={artUrl('icon-coin')} alt="星币" />{upgrades[0].cost}</button>
				{/if}
			</section>
			<div class="g-tabs">
				{#each [['menu', '菜单'], ['staff', '厨房'], ['look', '装修'], ['album', '图鉴']] as [id, name]}
					<button type="button" aria-pressed={tab === id} data-halo-diner-tab={id} on:click={() => { tab = id === 'menu' || id === 'staff' || id === 'look' ? id : 'album'; play('tap'); }}>{name}</button>
				{/each}
			</div>
			<section class="g-card">
				{#if tab === 'menu'}
					<p class="tip">今晚的菜单 {menu.length} / {MENU_MOST}。菜做得越多越熟练，每级价钱 +5%，10 级以后每级 +3%，最高 {MASTER_MAX} 级。</p>
					<div class="tiles">
						{#each dishes as d (d.id)}
							{@const ok = knows($save, d)}
							{@const m = masteryOf(num($save, `cook.${d.id}`))}
							<button type="button" class="tile" class:is-off={!ok} aria-pressed={menu.includes(d.id)} disabled={!ok} on:click={() => pickDish(d.id)}>
								<img src={artUrl(`dish-${d.id}`)} alt="" />
								<b>{ok ? d.name : '还不会做'}</b>
								<small>{ok ? `${stoves[d.stove].name} · ${d.price} · ${m >= MASTER_MAX ? '熟练满级' : `熟练 ${m}`}` : `钓到「${speciesOf(d.fish)?.name}」`}</small>
							</button>
						{/each}
					</div>
				{:else if tab === 'staff'}
					<div class="mods">
						{#each upgrades as u (u.id)}
							{@const n = num($save, `dn.${u.id}`)}
							<div class="mod">
								<img src={artUrl(u.art)} alt="" />
								<div><b>{u.name}</b> <span class="g-tag">{n} / {u.max}</span><small>{u.note(n)}{n && n < u.max ? ` → ${u.note(n + 1)}` : ''}</small></div>
								{#if n >= u.max}<b>满级</b>{:else}<button type="button" class="g-btn is-small is-gold" on:click={() => upgrade(u)}><img src={artUrl('icon-coin')} alt="星币" />{upgradeCost(u, n)}</button>{/if}
							</div>
						{/each}
					</div>
				{:else if tab === 'look'}
					<div class="tiles looks">
						{#each looks as l (l.id)}
							{@const have = !l.coins || $save.own.includes(`look.${l.id}`)}
							<button type="button" class="tile" aria-pressed={look.id === l.id} on:click={() => dress(l)}>
								<span class="swatch" style:background-image={`linear-gradient(${l.wash}, ${l.wash}), url(${artUrl('diner')})`}></span>
								<b>{l.name}</b><small>小费 +{l.tip}%</small>
								<span class="price">{#if have}{look.id === l.id ? '正用着' : '换上'}{:else}<img src={artUrl('icon-coin')} alt="星币" />{l.coins}{/if}</span>
							</button>
						{/each}
					</div>
				{:else}
					<div class="subhead">
						<b>星际外卖特产</b>
						<span class="g-tag">{takeoutOwned.size} / {TAKEOUT_SPECIALTIES.length}</span>
					</div>
					<div class="tiles specialties" data-halo-diner-specialties>
						{#each TAKEOUT_SPECIALTIES as sp (sp.planetIdx)}
							{@const got = takeoutOwned.has(sp.planetIdx)}
							<div class="tile" class:is-dark={!got}>
								<img src={artUrl(sp.icon)} alt="" />
								<b>{got ? sp.name : '未带回'}</b>
								<small>{sp.planet}{got ? ` · ${sp.note}` : ' · 派送随行便当带回'}</small>
								{#if got && sp.decoReward}<small class="deco-mark">附赠星港装饰</small>{/if}
							</div>
						{/each}
					</div>
					<div class="subhead is-next">
						<b>常来客人</b>
						<span class="g-tag">{guests.filter((_, i) => num($save, `guest.${i}`) > 0).length} / {guests.length}</span>
					</div>
					<div class="tiles">
						{#each guests as g, i}
							{@const met = num($save, `guest.${i}`)}
							<div class="tile" class:is-dark={!met}>
								<img src={artUrl(`guest-${i}`)} alt="" /><b>{met ? g.name : '？'}</b>
								<small>{met ? `来过 ${met} 次 · 爱${stoves[g.likes].name}` : g.needs ? `菜单上有「${dishOf(g.needs).name}」才会来` : '还没来过'}</small>
								{#if met}<small>{g.word}</small>{/if}
							</div>
						{/each}
					</div>
				{/if}
			</section>
		</div>
	</div>
	{#if atDoor}
		<div class="g-veil">
			<div class="g-sheet door" role="dialog" aria-label="今晚怎么开">
				<button type="button" class="g-x shut" aria-label="先不开" on:click={() => (atDoor = false)}>×</button>
				<h3>今晚怎么开</h3>
				<div class="rush">
					<button type="button" class="g-round" aria-label="低一级" disabled={rush < 1} on:click={() => setRush(rush - 1)}>−</button>
					<div><b>夜市等级 {rush}</b><small>{rush ? `客人快 ${Math.round((rushOf(rush).pace - 1) * 100)}%，耐心少 ${Math.round((1 - rushOf(rush).patience) * 100)}%，菜价 +${Math.round((rushOf(rush).pay - 1) * 100)}%` : '平常的客流'}{most < RUSH_MAX && rush === most ? `。拿两颗星打开 ${most + 1} 级` : ''}</small></div>
					<button type="button" class="g-round" aria-label="高一级" disabled={rush >= most} on:click={() => setRush(rush + 1)}>+</button>
				</div>
				<div class="nights">
					{#if bonusNight}
						<button type="button" class="is-work" data-halo-diner-work-night={bonusNight.id} on:click={() => bonusNight && openUp(bonusNight)}>
							<img src={artUrl(bonusNight.art)} alt="" />
							<span><b>{bonusNight.name}</b><small>{bonusNight.about}</small></span>
						</button>
					{/if}
					{#each tonight as one (one.id)}
						<button type="button" on:click={() => openUp(one)}><img src={artUrl(one.art)} alt="" /><span><b>{one.name}</b><small>{one.about}</small></span></button>
					{/each}
				</div>
			</div>
		</div>
	{/if}
	{#if choosing}
		<div class="g-veil">
			<div class="g-sheet">
				<h3>今日招牌</h3>
				<p><small>拿一条钓到的鱼做招牌，今晚所有菜更贵。图鉴和水族馆不会少。</small></p>
				<div class="tiles">
					{#each larder.slice(0, 18) as r (r.s.id)}
						<button type="button" class="tile" aria-pressed={special === r.s.id} on:click={() => { special = special === r.s.id ? '' : r.s.id; play('snap'); }}>
							<img src={artUrl(`fish-${r.s.id}`)} alt="" /><b>{r.s.name}</b><small>有 {r.left} 条 · +{specialPlus[r.s.rarity]}%</small>
						</button>
					{/each}
				</div>
				<div class="g-acts"><button type="button" class="g-btn is-gold" on:click={() => (choosing = false)}>就这样</button></div>
			</div>
		</div>
	{/if}
{/if}

<style>
	@media (max-width: 599px) {
		.seats.is-many {
			grid-template-columns: repeat(4, minmax(0, 1fr));
			row-gap: 12px;
		}
		.seats.is-many .guest {
			height: clamp(54px, 10dvh, 96px);
		}
	}
	.door {
		position: relative;
	}
	.subhead {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 8px;
	}
	.subhead.is-next {
		margin-top: 14px;
		padding-top: 12px;
		border-top: 2px dashed rgba(42, 20, 64, 0.16);
	}
	.deco-mark {
		color: #8f4700;
		font-weight: 800;
	}
	.shut {
		position: absolute;
		top: 8px;
		right: 8px;
	}
	.rush {
		display: flex;
		align-items: center;
		gap: 10px;
		margin: 10px 0 12px;
		font-size: 18px;
		font-weight: 900;
	}
	.rush > div {
		flex: 1;
	}
	.rush small,
	.nights small {
		display: block;
	}
	.rush button:disabled {
		opacity: 0.35;
	}
	.nights {
		display: grid;
		gap: 9px;
	}
	.nights button {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 8px 12px;
		border: 3px solid var(--ink);
		border-radius: 17px;
		background: var(--paper);
		box-shadow: 0 4px 0 var(--ink);
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.nights button.is-work {
		background: linear-gradient(125deg, #fff3c7, #ffe1ec);
	}
	.fever-pill {
		padding: 2px 10px;
		border: 2.5px solid var(--ink);
		border-radius: 999px;
		background: linear-gradient(90deg, #ff9966, #ffd25e);
		color: var(--ink);
		font-size: 12px;
		font-weight: 900;
		white-space: nowrap;
	}
	.crew-tag {
		position: absolute;
		bottom: 4px;
		left: 50%;
		z-index: 2;
		max-width: 96%;
		padding: 1px 6px;
		overflow: hidden;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #fff3c4;
		color: var(--ink);
		font-size: 10px;
		font-weight: 850;
		text-overflow: ellipsis;
		white-space: nowrap;
		transform: translateX(-50%);
		pointer-events: none;
	}
	.crew-bonus {
		margin: 4px 0;
		padding: 4px 10px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: #eef9f3;
		font-size: 12.5px;
		font-weight: 800;
	}
	.unseen-row {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
	}
	.nights img {
		width: 50px;
		height: 50px;
		object-fit: contain;
	}
	.nights b {
		font-size: 16px;
		font-weight: 900;
	}
	.shop,
	.hall {
		background-position: center;
		background-size: cover;
	}
	.grid {
		display: grid;
		gap: 12px;
		padding: 12px;
	}
	.front {
		display: flex;
		align-items: center;
		gap: 14px;
	}
	.front > img {
		width: clamp(90px, 22%, 180px);
	}
	.front > div {
		flex: 1;
		min-width: 0;
	}
	.front p {
		margin: 4px 0;
	}
	h3 {
		margin: 0;
		font-size: 19px;
		font-weight: 900;
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
		margin: 10px 0 5px;
	}
	.till {
		display: flex;
		align-items: center;
		gap: 12px;
		font-weight: 700;
	}
	.till > img {
		width: 42px;
	}
	.till span {
		flex: 1;
	}
	.grid .g-tabs {
		padding: 0;
	}
	.tip {
		margin: 0 0 8px;
		font-weight: 650;
	}
	.tiles {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
		gap: 9px;
	}
	.tile {
		display: grid;
		justify-items: center;
		align-content: start;
		padding: 6px 5px 8px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
		color: var(--ink);
		text-align: center;
	}
	button.tile {
		cursor: pointer;
	}
	.tile[aria-pressed='true'] {
		background: #ffe9a8;
		box-shadow: 0 4px 0 var(--ink);
	}
	.tile > img {
		width: 66px;
		height: 62px;
		object-fit: contain;
	}
	.tile small {
		font-size: 11.5px;
		line-height: 1.3;
	}
	.tile.is-off > img,
	.tile.is-dark > img {
		filter: brightness(0) opacity(0.28);
	}
	.swatch {
		width: 100%;
		height: 62px;
		border: 2px solid var(--ink);
		border-radius: 10px;
		background-position: center;
		background-size: cover;
	}
	.price {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		font-weight: 900;
	}
	.price img {
		width: 18px;
	}
	.mods {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
		gap: 10px 18px;
	}
	.mod {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.mod > img {
		width: 46px;
		height: 46px;
		object-fit: contain;
	}
	.mod > div {
		flex: 1;
		min-width: 0;
	}
	.mod small {
		display: block;
		line-height: 1.35;
	}

	.hall {
		position: relative;
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
	}
	.line {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 8px 12px;
	}
	.clock,
	.combo {
		padding: 3px 12px;
		border: 3px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		font-weight: 900;
	}
	.combo {
		background: var(--coral);
		animation: g-pop 0.2s;
	}
	.line .g-round {
		margin-left: auto;
	}
	.seats {
		display: grid;
		flex: 1;
		grid-template-columns: repeat(var(--n), minmax(0, 1fr));
		align-items: end;
		gap: 4px;
		min-height: 150px;
		padding: 0 8px;
	}
	.seat {
		position: relative;
		display: grid;
		justify-items: center;
		align-content: end;
		height: 100%;
		min-width: 0;
	}
	.guest {
		max-width: 100%;
		height: clamp(76px, 17dvh, 150px);
		object-fit: contain;
		object-position: bottom;
		animation: sit 0.35s cubic-bezier(0.2, 1.5, 0.4, 1);
		transition: transform 0.9s, opacity 0.9s;
	}
	.guest.is-bye {
		opacity: 0;
		transform: translateY(-14px);
	}
	.guest.is-angry {
		filter: hue-rotate(-30deg) saturate(1.4);
		transform: translateY(18px);
	}
	@keyframes sit {
		from {
			opacity: 0;
			transform: translateY(40px);
		}
	}
	.order {
		position: relative;
		z-index: 1;
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		max-width: 100%;
		margin-bottom: 4px;
		padding: 3px 5px 8px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
	}
	.order.is-hurry {
		background: #ffd0c8;
	}
	.order span {
		width: clamp(30px, 5.4vw, 48px);
	}
	.order span img {
		display: block;
		width: 100%;
	}
	.order span.is-done {
		opacity: 0.22;
	}
	.wait {
		position: absolute;
		right: 6px;
		bottom: 2px;
		left: 6px;
		height: 5px;
		overflow: hidden;
		border-radius: 9px;
		background: #e2d6ee;
	}
	.wait i {
		display: block;
		height: 100%;
		transform-origin: 0 50%;
	}
	.float {
		position: absolute;
		bottom: 40%;
		z-index: 2;
		color: #ffe066;
		font-size: 22px;
		font-weight: 900;
		text-shadow: 0 2px 0 var(--ink), 2px 0 0 var(--ink), -2px 0 0 var(--ink), 0 -2px 0 var(--ink);
		transform: translateY(calc(var(--up) * -46px));
		pointer-events: none;
	}
	.float.is-bad {
		color: #ff9d92;
	}
	.kitchen {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 8px;
		padding: 10px 10px 14px;
		border-top: 4px solid var(--ink);
		background: linear-gradient(180deg, #ffd99a, #f0a765);
	}
	.kitchen section {
		display: grid;
		align-content: start;
		gap: 7px;
		padding: 6px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: rgba(255, 253, 248, 0.72);
	}
	.kitchen section.is-hot {
		background: #ffe08a;
	}
	.pans {
		display: flex;
		justify-content: center;
		gap: 5px;
	}
	.pan {
		position: relative;
		flex: 0 1 74px;
		aspect-ratio: 1;
		min-width: 0;
		padding: 2px;
		overflow: hidden;
		border: 3px solid var(--ink);
		border-radius: 50%;
		background: #6b5b86;
		cursor: pointer;
	}
	.pan img {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
	.pan .kit {
		opacity: 0.55;
	}
	.pan > i {
		position: absolute;
		inset: 0;
		background: rgba(42, 20, 64, 0.62);
		transform-origin: 0 0;
	}
	.pan em,
	.cards em {
		position: absolute;
		top: -2px;
		right: 0;
		display: grid;
		place-items: center;
		min-width: 20px;
		height: 20px;
		border: 2px solid var(--ink);
		border-radius: 50%;
		background: #ff5a50;
		color: #fff;
		font-size: 12px;
		font-style: normal;
		font-weight: 900;
	}
	.pan.is-ready {
		background: #fff3b8;
		box-shadow: 0 0 0 4px var(--gold);
	}
	.pan.is-burnt img {
		filter: brightness(0.25);
	}
	.pan.is-shake {
		animation: shake 0.25s;
	}
	@keyframes shake {
		25% {
			transform: translateX(-5px);
		}
		75% {
			transform: translateX(5px);
		}
	}
	.cards {
		display: grid;
		gap: 6px;
	}
	.cards button {
		position: relative;
		display: flex;
		align-items: center;
		gap: 5px;
		min-height: 44px;
		padding: 2px 6px 2px 3px;
		border: 3px solid var(--ink);
		border-radius: 13px;
		background: var(--paper);
		box-shadow: 0 3px 0 var(--ink);
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.cards button:active {
		transform: translateY(2px);
		box-shadow: 0 1px 0 var(--ink);
	}
	.cards button.is-wanted {
		background: #d5f7e4;
	}
	.cards button.is-urgent {
		background: #ffd8cf;
		box-shadow: 0 3px 0 #b3261e;
	}
	.urg-tag {
		position: absolute;
		top: -6px;
		left: -5px;
		padding: 0 5px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #ff5a50;
		color: #fff;
		font-size: 10px;
		font-weight: 900;
		text-decoration: none;
		line-height: 1.4;
	}
	.serve-all {
		white-space: nowrap;
	}
	.cards button:disabled {
		opacity: 0.55;
	}
	.cards img {
		width: 38px;
	}
	.cards b {
		font-size: 12.5px;
		line-height: 1.15;
	}
	.prize {
		width: 110px;
		margin-top: -46px;
	}
	.stars {
		margin: 0;
	}
	.stars i {
		color: #d5c9e2;
		font-size: 38px;
		font-style: normal;
		line-height: 1;
	}
	.stars i.is-on {
		color: #f2a51a;
	}
	.unseen {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 6px;
		margin: 0 0 10px;
	}
	.unseen small {
		flex: 1 0 100%;
	}
	.unseen button {
		max-width: 100%;
		white-space: normal;
	}
	.gain {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 4px;
		font-size: 22px;
		font-weight: 900;
	}
	.gain img {
		width: 32px;
	}
	@media (max-width: 599px) {
		.kitchen {
			gap: 5px;
			padding: 7px 5px 12px;
		}
		.kitchen section {
			padding: 4px;
			border-radius: 13px;
		}
		.cards button {
			flex-direction: column;
			gap: 0;
			padding: 2px;
			text-align: center;
		}
		.cards b {
			font-size: 11px;
		}
		.pans {
			flex-wrap: wrap;
		}
		.pan {
			flex-basis: 40px;
		}
		.pans.is-many {
			display: grid;
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 3px;
		}
		.pans.is-many .pan {
			border-width: 2px;
		}
		.front {
			align-items: flex-start;
		}
		.till {
			flex-wrap: wrap;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.guest,
		.combo,
		.pan.is-shake {
			animation: none;
		}
	}
</style>
