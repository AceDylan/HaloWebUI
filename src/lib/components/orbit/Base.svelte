<script lang="ts">
	// 星港建设: put things down, raise them, collect what the port earned.
	import { onDestroy } from 'svelte';
	import type { RunnerVoyage } from '$lib/apis/hermes';
	import { artUrl } from './art';
	import {
		buildingOf,
		buildings,
		CHARM_REACH,
		decorOf,
		decors,
		fits,
		forgeOf,
		freeSpot,
		incomeOf,
		landCost,
		LEVEL_MAX,
		levelOf,
		LINK_BONUS,
		milestones,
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
		takeIncome,
		upCost,
		waitingOf,
		writeLayout,
		type Building,
		type Item
	} from './base-data';
	import { itemArt } from './base-draw';
	import BaseView from './BaseView.svelte';
	import Dorm from './Dorm.svelte';
	import Scope from './Scope.svelte';
	import { alloyOf, type Fleet } from './orbit';
	import { add, addToday, atLeast, change, coinsOf, earn, num, own, save, write } from './save';
	import { buzz, play } from './sfx';
	import type { Place } from './ui';

	export let fleet: Fleet;
	export let voyages: RunnerVoyage[];
	export let go: (place: Place) => void;

	type Tab = 'build' | 'decor' | 'road' | 'land';
	let view: BaseView;
	// a bare deck opens with the shop out, so there is something to do
	let tab: Tab | '' = portLevel($save) <= 1 ? 'build' : '';
	let holding = '';
	let moving: Item | null = null;
	let picked: Item | null = null;
	let room: '' | 'dorm' | 'scope' = '';
	let note = '';
	let noteLeft: ReturnType<typeof setTimeout>;
	let now = Date.now();
	const clock = setInterval(() => (now = Date.now()), 15_000);
	onDestroy(() => {
		clearInterval(clock);
		clearTimeout(noteLeft);
	});

	$: items = readLayout($save);
	$: size = sizeOf($save);
	$: coins = coinsOf($save);
	$: alloy = alloyOf(fleet, $save);
	$: income = incomeOf($save, items, fleet);
	$: waiting = waitingOf($save, income.rate, now);
	$: forge = forgeOf($save, voyages);
	$: total = portLevel($save);
	$: due = milestones.filter((m) => total >= m.at && !$save.own.includes(`port.${m.at}`));
	$: goal = milestones.find((m) => total < m.at);
	$: badges = [...(forge.alloy ? ['forge'] : []), ...(due.length ? ['dock'] : [])];
	$: chosen = picked ? items.find((i) => i.kind === picked?.kind && i.x === picked.x && i.y === picked.y) ?? null : null;
	$: home = chosen ? buildingOf(chosen.kind) : undefined;
	$: homeLevel = home ? levelOf($save, home.id) : 0;
	$: price = home && homeLevel < LEVEL_MAX ? upCost(home, homeLevel) : null;
	$: nextLand = num($save, 'base.land') + 1;

	// The till runs from the first visit on.
	$: if (!num($save, 'base.at')) change((s) => atLeast(s, 'base.at', Math.floor(Date.now() / 1000)));

	function tell(text: string) {
		note = text;
		clearTimeout(noteLeft);
		noteLeft = setTimeout(() => (note = ''), 2600);
	}
	const lay = (next: Item[]) => change((s) => write(s, 'base', writeLayout(next)));

	function collect() {
		const got = waiting;
		if (got < 1) return;
		change((s) => takeIncome(s, got));
		now = Date.now();
		play('coin');
		buzz(30);
		tell(`收了 ${got} 星币`);
	}
	function smelt() {
		const got = forge;
		if (!got.alloy) return;
		change((s) => {
			atLeast(s, 'forge.at', Math.max(...voyages.map((v) => v.at)));
			add(s, 'alloy.in', got.alloy);
		});
		play('chest');
		tell(`${got.tasks} 件真任务的材料，炼出 ${got.alloy} 块合金`);
	}

	function hold(kind: string) {
		moving = picked = null;
		holding = holding === kind ? '' : kind;
		play('tap');
		if (holding) tell('点甲板上的空位放下');
	}
	/** Pay if none is in the store. False when it cannot be had. */
	function obtain(kind: string): boolean {
		if (storedOf($save, items, kind) > 0) return true;
		const b = buildingOf(kind);
		const cost = b ? b.coins : kind === 'road' ? ROAD_COINS : decorOf(kind)?.coins ?? Infinity;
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
		const item = { kind, x, y };
		if (!fits(items, item, size)) {
			tell('这里放不下');
			play('no');
			return false;
		}
		if (!obtain(kind)) return false;
		lay([...items, item]);
		play('snap');
		buzz(12);
		return true;
	}
	function onTap(e: CustomEvent<{ x: number; y: number; item: Item | null }>) {
		const { x, y, item } = e.detail;
		if (moving) {
			const rest = items.filter((i) => !(i.kind === moving?.kind && i.x === moving.x && i.y === moving.y));
			const to = { kind: moving.kind, x, y };
			if (!fits(rest, to, size)) {
				tell('这里放不下');
				return play('no');
			}
			lay([...rest, to]);
			play('snap');
			picked = to;
			moving = null;
			holding = '';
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
		if (item && item.kind !== 'road') {
			picked = item;
			tab = '';
			play('tap');
		} else picked = null;
	}
	function onPaint(e: CustomEvent<{ x: number; y: number }>) {
		const item = { kind: 'road', ...e.detail };
		if (fits(items, item, size) && obtain('road')) {
			lay([...items, item]);
			play('snap', 1.3);
		}
	}
	function away(item: Item) {
		lay(items.filter((i) => i !== item && !(i.kind === item.kind && i.x === item.x && i.y === item.y)));
		if (picked === item) picked = null;
		play('tap', 0.8);
	}
	function raise(b: Building) {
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
	function claim() {
		const list = due;
		change((s) => {
			for (const m of list) {
				own(s, `port.${m.at}`);
				earn(s, m.coins);
				add(s, 'candy.in', m.candy);
			}
		});
		play('chest');
		tell(`「${list.at(-1)?.title}」达成，得 ${list.reduce((n, m) => n + m.coins, 0)} 星币`);
	}
	function enter(b: Building) {
		if (b.place) go(b.place);
		else if (b.room === 'forge') smelt();
		else if (b.room) room = b.room;
	}
	const open = (t: Tab) => {
		tab = tab === t ? '' : t;
		picked = moving = null;
		holding = tab === 'road' ? 'road' : '';
		play('tap');
	};
	const stop = () => {
		holding = '';
		moving = null;
		if (tab === 'road') tab = '';
	};
</script>

<div class="base">
	<div class="field">
		<BaseView bind:this={view} {items} grid={!!tab} picked={moving ?? chosen} holding={holding} paint={holding === 'road'} {badges} on:tap={onTap} on:paint={onPaint} />
		<div class="top">
			<button type="button" class="g-btn is-small is-gold" disabled={waiting < 1} on:click={collect}><img src={artUrl('icon-coin')} alt="星币" />收 {waiting}</button>
			<span class="chip" title={`最多攒 ${SAFE_HOURS} 小时`}>每小时 {Math.round(income.rate)}</span>
			{#if shiftBonus(fleet)}<span class="chip is-mint">今天的任务 +{shiftBonus(fleet)}%</span>{/if}
			{#if due.length}
				<button type="button" class="g-btn is-small is-coral" on:click={claim}>领「{due.at(-1)?.title}」</button>
			{:else}
				<span class="chip">{portTitle(total)} · {total} 级{goal ? `，${goal.at} 级升「${goal.title}」` : ''}</span>
			{/if}
		</div>
		<div class="zoom">
			<button type="button" class="g-round" aria-label="拉近" on:click={() => view.zoomBy(1.25)}><svg viewBox="0 0 20 20"><path d="M10 5v10M5 10h10" /></svg></button>
			<button type="button" class="g-round" aria-label="拉远" on:click={() => view.zoomBy(0.8)}><svg viewBox="0 0 20 20"><path d="M5 10h10" /></svg></button>
		</div>
		{#if note}<div class="note" role="status">{note}</div>{/if}
		{#if holding || moving}
			<button type="button" class="g-btn is-small stop" on:click={stop}>{holding === 'road' ? '铺完了' : '不放了'}</button>
		{/if}
	</div>

	<div class="dock">
		{#if home && chosen}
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
					{#if price}
						<button type="button" class="g-btn is-small is-mint" on:click={() => home && raise(home)}>
							升级 <img src={artUrl('icon-coin')} alt="星币" />{price.coins}{#if price.alloy}<img src={artUrl('icon-alloy')} alt="合金" />{price.alloy}{/if}
						</button>
					{/if}
					<button type="button" class="g-btn is-small" on:click={() => { moving = chosen; holding = chosen?.kind ?? ''; tell('点新的位置'); }}>移动</button>
				</div>
			</div>
		{:else if chosen}
			{@const d = decorOf(chosen.kind)}
			<div class="info">
				<img src={itemArt(chosen.kind)} alt="" />
				<div class="about"><h3>{d?.name}</h3><p>让 {CHARM_REACH} 格以内的建筑多赚 {d?.charm}%。同一种挨着放，第二件起减半。</p></div>
				<div class="acts">
					<button type="button" class="g-btn is-small" on:click={() => { moving = chosen; holding = chosen?.kind ?? ''; tell('点新的位置'); }}>移动</button>
					<button type="button" class="g-btn is-small" on:click={() => chosen && away(chosen)}>收起来</button>
				</div>
			</div>
		{:else}
			<div class="g-tabs">
				<button type="button" aria-pressed={tab === 'build'} on:click={() => open('build')}>建筑</button>
				<button type="button" aria-pressed={tab === 'decor'} on:click={() => open('decor')}>装饰</button>
				<button type="button" aria-pressed={tab === 'road'} on:click={() => open('road')}>铺路</button>
				<button type="button" aria-pressed={tab === 'land'} on:click={() => open('land')}>扩建</button>
			</div>
			{#if tab === 'build' || tab === 'decor'}
				<div class="shelf">
					{#each tab === 'build' ? buildings.filter((b) => !placedOf(items, b.id)) : decors as one (one.id)}
						{@const have = storedOf($save, items, one.id)}
						<button type="button" class="ware" class:is-on={holding === one.id} disabled={!have && coins < one.coins} on:click={() => hold(one.id)}>
							<img src={itemArt(one.id, Math.max(1, levelOf($save, one.id)))} alt="" />
							<b>{one.name}</b>
							<span>{#if have}仓库里 {have}{:else}<img src={artUrl('icon-coin')} alt="星币" />{one.coins}{/if}</span>
							{#if 'charm' in one}<small>魅力 +{one.charm}%</small>{/if}
						</button>
					{:else}
						<p class="none">能建的都建好了，点甲板上的建筑可以升级。</p>
					{/each}
				</div>
				{#if tab === 'build' && !freeSpot(items, 'dorm', size)}<p class="none">甲板满了，扩建或者收起一些装饰。</p>{/if}
			{:else if tab === 'road'}
				<p class="none">点或拖着铺，点铺好的收回。还有 {storedOf($save, items, 'road')} 块，用完每块 {ROAD_COINS} 星币。通到停机坪的建筑多赚 {LINK_BONUS}%。</p>
			{:else if tab === 'land'}
				<p class="none">
					现在是 {size} × {size}。
					{#if sizes[nextLand]}
						<button type="button" class="g-btn is-small is-gold" disabled={coins < landCost[nextLand]} on:click={widen}>扩到 {sizes[nextLand]} × {sizes[nextLand]} <img src={artUrl('icon-coin')} alt="星币" />{landCost[nextLand]}</button>
					{:else}已经最大了。{/if}
				</p>
			{/if}
		{/if}
	</div>
</div>
{#if room === 'dorm'}<Dorm onClose={() => (room = '')} />{:else if room === 'scope'}<Scope onClose={() => (room = '')} />{/if}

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
		bottom: 14px;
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
	.stop {
		position: absolute;
		bottom: 12px;
		left: 10px;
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
	.acts {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	@media (max-width: 599px) {
		.info {
			grid-template-columns: 72px minmax(0, 1fr);
		}
		.info > img {
			width: 72px;
		}
		.acts {
			flex-flow: row wrap;
			grid-column: 1 / -1;
		}
	}
</style>
