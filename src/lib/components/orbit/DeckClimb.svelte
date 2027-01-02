<script lang="ts">
	// A climb under way: the map, and what each stop has (fight, prizes, shop, rest, a meeting).
	import { createEventDispatcher, tick } from 'svelte';
	import { artUrl } from './art';
	import { boonOf } from './deck-boons';
	import DeckCard from './DeckCard.svelte';
	import DeckFight from './DeckFight.svelte';
	import Errand from './Errand.svelte';
	import ErrandButton from './ErrandButton.svelte';
	import { cardOf, fxOf, goneOf, relicOf, snackOf } from './deck-data';
	import { answer, buyCard, buyDrop, buyRelic, buySnack, choices, deckMixOf, eat, enter, goDeeper, has, helped, LANES, leaveRoom, lookAgain, mayHelp, rest, restHeal, ROWS, snackRoom, styleNow, takeAllPrizes, takeGift, takeOffer, takePrize, waysOn, type NodeKind, type Run } from './deck-engine';
	import { choose, storyOf } from './deck-events';
	import { buzz, play } from './sfx';

	export let run: Run;
	export let keep: () => void;
	export let fast = false;

	const dispatch = createEventDispatcher<{ end: void }>();
	let fighting = !!run.fight;
	let showDeck = false;
	let asking = false;
	/** a 真事卡 on the way: done, a chest stands there */
	let errand = false;
	let owed = false;
	function errandOver() {
		errand = false;
		if (owed) did(() => helped(run), 'chest');
		owed = false;
	}
	let road: HTMLElement;

	$: world = styleNow(run);
	$: open = run ? waysOn(run) : [];
	$: room = run.room;
	$: story = room?.kind === 'event' ? storyOf(room.id) : null;
	$: if (run.fight) fighting = true;
	$: onMap = !fighting && !room && !run.ask && !run.over;
	$: if (onMap && road) void tick().then(() => road?.querySelector('.is-open')?.scrollIntoView?.({ block: 'center' }));

	const icons: Record<NodeKind, string> = { fight: 'icon-sword', elite: '', event: 'feat-lucky', shop: 'rl-cart', rest: 'rl-pillow', chest: 'icon-chest', boss: '' };
	const names: Record<NodeKind, string> = { fight: '打一架', elite: '精英', event: '奇遇', shop: '商店', rest: '休息', chest: '宝箱', boss: '首领' };
	$: pre = world.id === 'space' ? '' : `${world.id}-`;
	$: artFor = (kind: NodeKind) => (kind === 'elite' ? `foe-${pre}${world.id === 'space' ? 8 : 5}` : kind === 'boss' ? `boss-${pre}0` : icons[kind]);

	/** everything done to the climb goes through here: shown, and put away */
	function did(what: () => void, sound = 'tap') {
		what();
		play(sound);
		run = run;
		keep();
		if (run.over) dispatch('end');
	}
	function fought() {
		fighting = false;
		if (run.over) return dispatch('end');
		play('win');
		run = run;
	}
	const X = (lane: number) => ((lane + 0.5) / LANES) * 100;
	const Y = (row: number) => 100 - ((row + 0.6) / (ROWS + 1.25)) * 100;
	$: lines = run.map.flatMap((stops, r) =>
		stops.flatMap((stop, lane) =>
			!stop ? [] : r === ROWS - 1 ? [{ x1: X(lane), y1: Y(r), x2: 50, y2: Y(r + 0.9), on: run.row === r && run.lane === lane }] : stop.to.map((to) => ({ x1: X(lane), y1: Y(r), x2: X(to), y2: Y(r + 1), on: run.row === r && run.lane === lane }))
		)
	);
	const askText = { drop: '删掉哪一张？', up: '升级哪一张？', copy: '要哪一张的分身？', morph: '把哪一张重铸成高一阶的新牌？' };
	$: activeBoon = boonOf(run.boon);
	$: sorted = [...run.deck].sort((a, b) => cardOf(a.id).by - cardOf(b.id).by || a.id.localeCompare(b.id));
	$: deckMix = deckMixOf(run.deck);
	$: claimablePrizes =
		room?.kind === 'prize'
			? (room.gold > 0 ? 1 : 0) + (room.relic ? 1 : 0) + (room.snack && run.snacks.length < snackRoom(run) ? 1 : 0)
			: 0;
	const powers = (id: string, up: boolean) => fxOf(cardOf(id), up).length > 0 || goneOf(cardOf(id), up);
</script>

{#if fighting}
	<DeckFight bind:run {keep} {fast} on:done={fought} />
{:else}
	<div class="top">
		<span class="life"><img src={artUrl('icon-heart')} alt="生命" />{run.hp}/{run.max}</span>
		<span class="life"><img src={artUrl('icon-coin')} alt="金币" />{run.gold}</span>
		<span class="foods">{#each Array.from({ length: snackRoom(run) }, (_, i) => run.snacks[i] ?? '') as id, i}
			{#if id}<button type="button" title={`${snackOf(id).name}：${snackOf(id).about}`} aria-label={`便当 ${snackOf(id).name}`} disabled={!snackOf(id).fx.some((x) => 'heal' in x) || run.hp >= run.max} on:click={() => did(() => eat(run, i, null), 'coin')}><img src={artUrl(`dish-${id}`)} alt="" /></button>{:else}<i></i>{/if}
		{/each}</span>
		<button type="button" class="g-btn is-small" on:click={() => (showDeck = true)}>我的牌 {run.deck.length}</button>
	</div>
	<div class="where"><b>第 {run.act + 1} 界 · {world.name}</b><small>{run.row < 0 ? '挑一条路出发' : `第 ${run.row + 1} 层`}{run.heat ? ` · 危险 ${run.heat}` : ''}</small></div>
	<div class="g-roll" bind:this={road}>
		<div class="map" style:--wall={`url(${artUrl(world.id === 'space' ? 'space-1' : `bg-${world.id}`)})`}>
			<div class="lanes">
				<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{#each lines as l}<line x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} class:on={l.on} vector-effect="non-scaling-stroke" />{/each}</svg>
				<button type="button" class="stop is-boss" class:is-open={onMap && open.includes(-1)} style:left="50%" style:top={`${Y(ROWS - 0.1)}%`} disabled={!onMap || !open.includes(-1)} aria-label="首领" on:click={() => did(() => enter(run, -1), 'boss')}><img src={artUrl(artFor('boss'))} alt="" /></button>
				{#each run.map as stops, r}
					{#each stops as stop, lane}
						{#if stop}
							{@const now = onMap && r === run.row + 1 && open.includes(lane)}
							<button type="button" class="stop" data-kind={stop.kind} class:is-open={now} class:is-here={r === run.row && lane === run.lane} class:is-past={r <= run.row} style:left={`${X(lane)}%`} style:top={`${Y(r)}%`} disabled={!now} aria-label={`第 ${r + 1} 层，${names[stop.kind]}`} title={names[stop.kind]} on:click={() => did(() => enter(run, lane))}><img src={artUrl(artFor(stop.kind))} alt="" /></button>
						{/if}
					{/each}
				{/each}
			</div>
		</div>
		<div class="bag">
			{#if activeBoon}<span class="boon-tag" title={`${activeBoon.source}：${activeBoon.about}`} data-halo-deck-active-boon={activeBoon.id}><img src={artUrl(activeBoon.icon)} alt="" /><small>{activeBoon.name}</small></span>{/if}
			{#each run.relics as id (id)}<span title={relicOf(id).about}><img src={artUrl(`rl-${id}`)} alt="" /><small>{relicOf(id).name}</small></span>{:else}{#if !activeBoon}<small>还没有宝物。宝箱、精英和商店里会有。</small>{/if}{/each}
		</div>
		<div class="foot">
			{#each Object.entries(names) as [kind, name]}{#if kind !== 'boss'}<span><img src={artUrl(artFor(kind === 'elite' ? 'elite' : kind === 'shop' ? 'shop' : kind === 'rest' ? 'rest' : kind === 'chest' ? 'chest' : kind === 'event' ? 'event' : 'fight'))} alt="" />{name}</span>{/if}{/each}
			<button type="button" class="quit" on:click={() => (asking = true)}>不爬了，结算</button>
		</div>
		{#if onMap && mayHelp(run)}<div class="g-acts"><ErrandButton boon="挑一件宝物" onOpen={() => (errand = true)} /></div>{/if}
	</div>

	{#if errand}<Errand boon="挑一件宝物" back="接着爬" on:done={() => (owed = true)} on:close={errandOver} />{/if}
	{#if run.ask}
		<div class="g-veil"><div class="g-sheet wide" role="dialog" aria-label={askText[run.ask.what]}>
			<h3>{askText[run.ask.what]}{run.ask.n > 1 ? `（还要挑 ${run.ask.n} 张）` : ''}</h3>
			<div class="lay">{#each choices(run, run.ask.what) as one (one.u)}<button type="button" class="pick" on:click={() => did(() => answer(run, one.u), 'snap')}><DeckCard id={one.id} up={one.up || run.ask.what === 'up'} /></button>{/each}</div>
			{#if run.ask.what === 'up'}<p><small>显示的是升级以后的样子。</small></p>{/if}
		</div></div>
	{:else if room?.kind === 'prize'}
		<div class="g-veil"><div class="g-sheet wide" role="dialog" aria-label="打赢了">
			<h3>{room.from === 'boss' ? '首领倒下了！' : '打赢了！'}</h3>
			<div class="row">
				{#if claimablePrizes >= 2}
					<button type="button" class="g-btn is-gold" data-halo-deck-take-all on:click={() => did(() => takeAllPrizes(run), 'chest')}>一键全拿 ({claimablePrizes})</button>
				{/if}
				{#if room.gold}<button type="button" class="g-btn is-gold" on:click={() => did(() => takePrize(run, 'gold'), 'coin')}><img src={artUrl('icon-coin')} alt="" />{room.gold} 金币</button>{/if}
				{#if room.relic}{@const id = room.relic}<button type="button" class="g-btn is-mint" title={relicOf(id).about} on:click={() => did(() => takePrize(run, 'relic'), 'chest')}><img src={artUrl(`rl-${id}`)} alt="" />{relicOf(id).name}</button>{/if}
				{#if room.snack}{@const id = room.snack}<button type="button" class="g-btn is-sky" disabled={run.snacks.length >= snackRoom(run)} title={snackOf(id).about} on:click={() => did(() => takePrize(run, 'snack'), 'coin')}><img src={artUrl(`dish-${id}`)} alt="" />{run.snacks.length >= snackRoom(run) ? '包满了' : snackOf(id).name}</button>{/if}
			</div>
			{#if room.relic}<p>{relicOf(room.relic).name}：{relicOf(room.relic).about}</p>{/if}
			{#if room.offers.length}
				<p>挑一张牌放进牌组</p>
				<div class="lay">{#each room.offers as o, i (o.id)}<button type="button" class="pick" on:click={() => did(() => takeOffer(run, i), 'snap')}><DeckCard id={o.id} up={o.up} /></button>{/each}</div>
			{/if}
			<div class="g-acts">
				{#if room.offers.length && run.again > 0}<button type="button" class="g-btn is-small" on:click={() => did(() => lookAgain(run), 'snap')}>重抽（还能 {run.again} 次）</button>{/if}
				<button type="button" class="g-btn is-small" on:click={() => did(() => (takePrize(run, 'gold'), takePrize(run, 'relic'), takePrize(run, 'snack'), leaveRoom(run)))}>{room.offers.length ? '不要牌，继续走' : '继续走'}</button>
			</div>
		</div></div>
	{:else if room?.kind === 'gift'}
		<div class="g-veil"><div class="g-sheet" role="dialog" aria-label="挑一件宝物">
			<img class="prize" src={artUrl('icon-chest-open')} alt="" />
			<h3>{room.why === 'boss' ? '首领守着的宝物' : room.why === 'start' ? '出发前的见面礼' : '宝箱'}</h3>
			<p>{has(run, 'key') && room.why === 'chest' ? '有万能钥匙，都归你' : room.relics.length ? '挑一件带走' : '里面空空的。'}</p>
			<div class="gifts">{#each room.relics as id (id)}<button type="button" on:click={() => did(() => takeGift(run, id), 'chest')}><img src={artUrl(`rl-${id}`)} alt="" /><span><b>{relicOf(id).name}</b><small>{relicOf(id).about}</small></span></button>{/each}</div>
			<div class="g-acts"><button type="button" class="g-btn is-small" on:click={() => did(() => leaveRoom(run))}>{room.relics.length ? '都不要' : '继续走'}</button></div>
		</div></div>
	{:else if room?.kind === 'shop'}
		<div class="g-veil"><div class="g-sheet wide" role="dialog" aria-label="商店">
			<div class="keeper"><img src={artUrl('guest-7')} alt="" /><div><h3>呱老板的小店</h3><p>「随便看，不买也别摸。」你有 <b>{run.gold}</b> 金币。</p></div></div>
			<div class="lay">{#each room.cards as o, i (o.id)}<button type="button" class="pick" class:is-sold={o.sold} disabled={o.sold || run.gold < (o.price ?? 0)} on:click={() => did(() => buyCard(run, i), 'coin')}><DeckCard id={o.id} up={o.up} /><span class="tag" class:is-dear={run.gold < (o.price ?? 0)}><img src={artUrl('icon-coin')} alt="" />{o.sold ? '卖了' : o.price}</span></button>{/each}</div>
			<div class="gifts two">
				{#each room.relics as o, i (o.id)}<button type="button" class:is-sold={o.sold} disabled={o.sold || run.gold < o.price} on:click={() => did(() => buyRelic(run, i), 'coin')}><img src={artUrl(`rl-${o.id}`)} alt="" /><span><b>{relicOf(o.id).name} · {o.sold ? '卖了' : `${o.price} 金币`}</b><small>{relicOf(o.id).about}</small></span></button>{/each}
				{#each room.snacks as o, i (o.id)}<button type="button" class:is-sold={o.sold} disabled={o.sold || run.gold < (o.price ?? 0) || run.snacks.length >= snackRoom(run)} on:click={() => did(() => buySnack(run, i), 'coin')}><img src={artUrl(`dish-${o.id}`)} alt="" /><span><b>{snackOf(o.id).name} · {o.sold ? '卖了' : `${o.price} 金币`}</b><small>{snackOf(o.id).about}{run.snacks.length >= snackRoom(run) && !o.sold ? '（包满了）' : ''}</small></span></button>{/each}
			</div>
			<div class="g-acts">
				<button type="button" class="g-btn is-small is-coral" disabled={room.dropped || run.gold < room.drop} on:click={() => did(() => buyDrop(run), 'coin')}>{room.dropped ? '删过了' : `删掉一张牌（${room.drop} 金币）`}</button>
				<button type="button" class="g-btn is-small" on:click={() => did(() => leaveRoom(run))}>走了</button>
			</div>
		</div></div>
	{:else if room?.kind === 'rest'}
		<div class="g-veil"><div class="g-sheet" role="dialog" aria-label="休息">
			<img class="prize" src={artUrl('deco-tent')} alt="" />
			<h3>篝火还热着</h3>
			{#if room.done}<p>{room.done}</p><div class="g-acts"><button type="button" class="g-btn is-gold" on:click={() => did(() => leaveRoom(run))}>继续走</button></div>
			{:else}<div class="g-acts">
				<button type="button" class="g-btn is-mint" disabled={has(run, 'sun')} on:click={() => did(() => rest(run, 'sleep'), 'level')}><img src={artUrl('rl-pillow')} alt="" />{has(run, 'sun') ? '太阳太亮，睡不着' : `睡一觉，回 ${Math.min(restHeal(run), run.max - run.hp)}`}</button>
				<button type="button" class="g-btn is-gold" disabled={!choices(run, 'up').length} on:click={() => did(() => rest(run, 'study'))}><img src={artUrl('icon-book')} alt="" />练一张牌</button>
				<button type="button" class="g-btn is-sky" disabled={!choices(run, 'morph').length} data-halo-deck-morph on:click={() => did(() => rest(run, 'morph'))}><img src={artUrl('icon-mix')} alt="" />重铸一张牌</button>
				{#if has(run, 'sun') && !choices(run, 'up').length && !choices(run, 'morph').length}<button type="button" class="g-btn" on:click={() => did(() => leaveRoom(run))}>坐一会儿就走</button>{/if}
			</div>{/if}
		</div></div>
	{:else if room?.kind === 'event' && story}
		<div class="g-veil"><div class="g-sheet" role="dialog" aria-label={story.name}>
			<img class="prize" src={artUrl(story.art)} alt="" />
			<h3>{story.name}</h3>
			{#if room.said}<p>{room.said}</p><div class="g-acts"><button type="button" class="g-btn is-gold" on:click={() => did(() => leaveRoom(run))}>继续走</button></div>
			{:else}<p>{story.text}</p>
				<div class="gifts">{#each story.choices as c, i}{@const no = c.not?.(run)}<button type="button" disabled={!!no} on:click={() => did(() => choose(run, i))}><span><b>{c.label}</b><small>{no || c.hint}</small></span></button>{/each}</div>
			{/if}
		</div></div>
	{:else if room?.kind === 'won'}
		<div class="g-veil"><div class="g-sheet" role="dialog" aria-label="通关">
			<img class="prize" src={artUrl('icon-trophy')} alt="" />
			<h3>三界都打通了！</h3>
			<p>现在收手，奖励照拿。再往下是「深渊」：没有尽头，一界比一界硬，倒下了也不会丢掉已经得到的。</p>
			<div class="g-acts">
				<button type="button" class="g-btn is-gold" on:click={() => (buzz(40), (run.over = true), dispatch('end'))}>回去领奖</button>
				<button type="button" class="g-btn is-coral" on:click={() => did(() => goDeeper(run), 'boss')}>跳进深渊</button>
			</div>
		</div></div>
	{/if}
	{#if showDeck}
		<div class="g-veil"><div class="g-sheet wide" role="dialog" aria-label="我的牌">
			<h3>我的牌组 · {run.deck.length} 张</h3>
			<p class="mix-strip" data-halo-deck-mix>
				攻击 {deckMix.attack} · 技能 {deckMix.skill} · 能力 {deckMix.power}{#if deckMix.curse} · 诅咒 {deckMix.curse}{/if} · 已升级 {deckMix.upgraded}/{deckMix.total}
			</p>
			<div class="lay">{#each sorted as one (one.u)}<DeckCard id={one.id} up={one.up} dim={!powers(one.id, one.up) && cardOf(one.id).kind !== 'curse'} />{/each}</div>
			<div class="g-acts"><button type="button" class="g-btn is-small" on:click={() => (showDeck = false)}>关上</button></div>
		</div></div>
	{/if}
	{#if asking}
		<div class="g-veil"><div class="g-sheet" role="dialog" aria-label="不爬了">
			<h3>就到这里？</h3><p>这一趟会结束，走到的层数照样换成星币、碎片和经验。想接着爬，直接离开就行，下次从这里继续。</p>
			<div class="g-acts"><button type="button" class="g-btn" on:click={() => (asking = false)}>再爬爬</button><button type="button" class="g-btn is-coral" on:click={() => ((run.over = true), dispatch('end'))}>结算</button></div>
		</div></div>
	{/if}
{/if}

<style>
	.top {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 7px 12px;
		border-bottom: 3px solid var(--ink);
		background: var(--cream);
	}
	.life {
		white-space: nowrap;
		display: inline-flex;
		align-items: center;
		gap: 3px;
		font-size: 15px;
		font-weight: 900;
	}
	.life img {
		width: 23px;
	}
	.foods {
		display: flex;
		gap: 4px;
	}
	.foods button,
	.foods i {
		width: 34px;
		height: 34px;
		padding: 1px;
		border: 2px solid var(--ink);
		border-radius: 10px;
		background: var(--paper);
	}
	.foods i {
		border-style: dashed;
		opacity: 0.4;
	}
	.foods img {
		width: 100%;
	}
	.top .g-btn {
		margin-left: auto;
		padding: 3px 10px;
		white-space: nowrap;
	}
	.bag .boon-tag {
		border-color: var(--ink);
		background: #ffe48a;
	}
	.map {
		position: relative;
		background: linear-gradient(rgba(255, 241, 217, 0.5), rgba(255, 241, 217, 0.5)), var(--wall) center / cover;
	}
	.lanes {
		position: relative;
		width: min(460px, 100%);
		height: 860px;
		margin: 0 auto;
	}
	.lanes svg {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
	}
	line {
		stroke: var(--ink);
		stroke-width: 3;
		stroke-dasharray: 3 9;
		stroke-linecap: round;
		opacity: 0.55;
	}
	line.on {
		stroke: #d6451f;
		stroke-dasharray: none;
		opacity: 1;
	}
	.stop {
		position: absolute;
		display: grid;
		place-items: center;
		width: 54px;
		height: 54px;
		margin: -27px 0 0 -27px;
		padding: 4px;
		border: 3px solid var(--ink);
		border-radius: 50%;
		background: var(--paper);
		opacity: 0.86;
	}
	.stop img {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
	.stop[data-kind='elite'] {
		background: #ffc9bd;
	}
	.stop[data-kind='shop'] {
		background: #cfe9ff;
	}
	.stop[data-kind='rest'] {
		background: #cdf5dd;
	}
	.stop[data-kind='chest'] {
		background: #ffe79a;
	}
	.stop[data-kind='event'] {
		background: #e6d8ff;
	}
	.stop.is-past {
		opacity: 0.45;
	}
	.stop.is-here {
		background: var(--gold);
		opacity: 1;
	}
	.stop.is-open {
		box-shadow: 0 0 0 5px rgba(255, 200, 61, 0.9), 0 5px 0 5px var(--ink);
		opacity: 1;
		cursor: pointer;
	}
	.stop.is-boss {
		width: 104px;
		height: 104px;
		margin: -52px 0 0 -52px;
		border-radius: 30px;
		background: #ffb7a6;
	}
	.where {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 4px 14px;
		border-bottom: 3px solid var(--ink);
		background: var(--paper);
		font-size: 13px;
	}
	.bag,
	.foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 12px;
		padding: 12px 14px;
		background: var(--cream);
		border-top: 3px solid var(--ink);
	}
	.bag span,
	.foot span {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-size: 12px;
		font-weight: 700;
	}
	.bag img {
		width: 32px;
	}
	.foot {
		padding-top: 0;
		border: 0;
	}
	.foot img {
		width: 20px;
	}
	.quit {
		margin-left: auto;
		padding: 6px 4px;
		border: 0;
		background: none;
		color: var(--soft);
		font-size: 12.5px;
		font-weight: 750;
		text-decoration: underline;
		cursor: pointer;
	}
	.wide {
		width: min(680px, 100%) !important;
	}
	.lay {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 16px 14px;
		padding: 12px 2px 6px;
	}
	.pick {
		display: grid;
		justify-items: center;
		gap: 5px;
		padding: 0;
		border: 0;
		background: none;
		cursor: pointer;
		transition: transform 0.12s;
	}
	.pick:hover:not(:disabled),
	.pick:focus-visible {
		transform: translateY(-5px);
	}
	.pick:disabled {
		cursor: not-allowed;
	}
	.is-sold {
		opacity: 0.35;
	}
	.tag {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		padding: 0 9px 0 3px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #fff6cf;
		font-size: 13px;
		font-weight: 900;
	}
	.tag.is-dear {
		color: #b6391f;
	}
	.tag img {
		width: 18px;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 10px;
		padding: 10px 0;
	}
	.gifts {
		display: grid;
		gap: 9px;
		margin-top: 12px;
	}
	.gifts.two {
		grid-template-columns: repeat(auto-fit, minmax(min(250px, 100%), 1fr));
	}
	.gifts button {
		display: flex;
		align-items: center;
		gap: 11px;
		padding: 8px 12px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
		box-shadow: 0 4px 0 var(--ink);
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.gifts button:disabled {
		background: #e6dfee;
		cursor: not-allowed;
	}
	.gifts img {
		width: 46px;
	}
	.gifts b,
	.gifts small {
		display: block;
	}
	.prize {
		display: block;
		width: 118px;
		margin: -46px auto 0;
	}
	.keeper {
		display: flex;
		align-items: center;
		gap: 10px;
		text-align: left;
	}
	.keeper img {
		width: 78px;
	}
	.mix-strip {
		margin: 4px 0 8px;
		padding: 4px 10px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #fff5d6;
		font-size: 12.5px;
		font-weight: 850;
		display: inline-block;
	}
</style>
