<script lang="ts">
	// A fight of 星牌秘境: foes with what they mean to do, oneself, the hand. A card is tapped and tapped
	// again, or pushed up onto a foe. The rules are in deck-engine.ts; here it is only shown and told.
	import { createEventDispatcher, onDestroy, onMount } from 'svelte';
	import { fade } from 'svelte/transition';
	import { artUrl } from './art';
	import DeckCard from './DeckCard.svelte';
	import { aimed, cardOf, relicOf, snackOf, statuses, turrets, type St, type StatusId } from './deck-data';
	import { blowOf, canPlay, closeTurn, eat, fightAssistOf, foeStep, guardOf, ME, playCard, priceNow, snackRoom, styleNow, threatOf, type Beat, type Fight, type FoeIn, type Held, type Run } from './deck-engine';
	import { heroes } from './heroes';
	import { buzz, play } from './sfx';
	import { calm } from './ui';

	export let run: Run;
	/** put it away: after every move */
	export let keep: () => void;
	export let fast = false;

	const dispatch = createEventDispatcher<{ done: void }>();
	let f: Fight = run.fight!;
	$: if (run.fight) f = run.fight;
	$: live = run && f.foes.filter((foe) => foe.hp > 0);
	$: mine = f.phase === 'me' && !run.over && !!run.fight;
	$: world = styleNow(run);
	$: assist = run.fight ? fightAssistOf(run) : { playableCount: 0, incoming: 0, block: 0, netDamage: 0, safe: false, warnEndTurn: false };
	$: hero = heroes[run.hero];

	let chosen: number | null = null;
	let food: number | null = null;
	let confirmEnd = false;
	$: if (!mine || !assist.warnEndTurn) confirmEnd = false;
	let drag: { u: number; x: number; y: number; dx: number; dy: number; on: boolean } | null = null;
	let dragged = false;
	let over: number | null = null;
	let hand: HTMLElement;
	let width = 360;
	let gone = false;
	let acting: number | null = null;
	let pose = 0;
	let look: { name: string; st: St; note: string } | null = null;
	let piles: 'draw' | 'pile' | null = null;

	interface Float {
		id: number;
		who: number;
		text: string;
		tone: string;
		at: number;
	}
	let floats: Float[] = [];
	let hurt: Record<number, number> = {};
	let n = 0;
	const timers = new Set<ReturnType<typeof setTimeout>>();
	const later = (ms: number, go: () => void) => {
		const t = setTimeout(() => {
			timers.delete(t);
			if (!gone) go();
		}, ms);
		timers.add(t);
	};
	const wait = (ms: number) => new Promise<void>((done) => later(ms, done));
	onDestroy(() => {
		gone = true;
		timers.forEach(clearTimeout);
	});

	const wordOf = (b: Beat): [string, string] | null =>
		b.k === 'hit' ? (b.n ? [`-${b.n}`, 'hit'] : ['挡住', 'block'])
		: b.k === 'burn' ? [`-${b.n}`, 'burn']
		: b.k === 'block' ? [`+${b.n}`, 'block']
		: b.k === 'heal' ? [`+${b.n}`, 'heal']
		: b.k === 'st' ? [`${statuses[b.id].name}${b.n > 0 ? '+' : ''}${b.n}`, statuses[b.id].bad ? 'bad' : 'good']
		: b.k === 'page' ? [`书页 +${b.n}`, 'good']
		: b.k === 'say' ? [b.text, 'say'] : null;
	function tell(log: Beat[]) {
		let delay = 0;
		const lanes: Record<number, number> = {};
		for (const b of log) {
			const word = wordOf(b);
			const who = 'who' in b ? b.who : ME;
			if (word) {
				const at = (lanes[who] = (lanes[who] ?? -1) + 1);
				later(delay, () => {
					const id = ++n;
					floats = [...floats.slice(-24), { id, who, text: word[0], tone: word[1], at: at % 4 }];
					later(950, () => (floats = floats.filter((one) => one.id !== id)));
					if (b.k === 'hit' || b.k === 'burn') {
						hurt = { ...hurt, [who]: id };
						play(who === ME ? 'hurt' : 'hit', who === ME ? 0.8 : 1);
						if (who === ME && b.n) buzz(25);
					} else if (b.k === 'block') play('tap', 0.8);
				});
				delay += calm() ? 20 : 70;
			} else if (b.k === 'die') later(delay, () => play('kill'));
		}
	}
	/** After anything was done: shown, put away, and when it was the last of them, on. */
	function after(log: Beat[]) {
		tell(log);
		run = run;
		f = f;
		chosen = food = null;
		confirmEnd = false;
		keep();
		if (!run.fight || run.over) {
			pose = run.over ? 0 : 2;
			later(run.over ? 900 : 750, () => dispatch('done'));
		}
	}
	function use(u: number, foe: number | null) {
		const log: Beat[] = [];
		const attack = cardOf(run.fight?.hand.find((h) => h.u === u)?.id ?? '').kind === 'attack';
		if (!playCard(run, u, foe, log)) return;
		if (attack) {
			pose = 1;
			later(320, () => pose === 1 && (pose = 0));
		}
		play('snap');
		after(log);
	}
	function tap(one: Held) {
		if (dragged) return void (dragged = false);
		if (!mine) return;
		food = null;
		confirmEnd = false;
		if (chosen !== one.u) {
			chosen = one.u;
			play('tap');
			return;
		}
		if (!canPlay(run, one)) return void (chosen = null);
		// on whom is plain when there is one
		if (!aimed(cardOf(one.id)) || live.length === 1) use(one.u, live[0]?.u ?? null);
	}
	function tapFoe(foe: FoeIn) {
		const one = run.fight?.hand.find((h) => h.u === chosen);
		if (mine && one && canPlay(run, one)) return use(one.u, foe.u);
		if (mine && food !== null) return feed(foe.u);
		look = { name: foe.name, st: foe.st, note: `${foe.tip ? `${foe.tip}。` : ''}接下来：${meaning(foe)}` };
	}
	function feed(foe: number | null) {
		const log: Beat[] = [];
		if (food === null || !eat(run, food, foe, log)) return;
		play('coin');
		after(log);
	}
	function grab(e: PointerEvent, one: Held) {
		if (!mine || e.button) return;
		drag = { u: one.u, x: e.clientX, y: e.clientY, dx: 0, dy: 0, on: false };
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}
	const under = (x: number, y: number) => {
		for (const el of document.elementsFromPoint(x, y)) {
			const u = (el.closest('[data-foe]') as HTMLElement | null)?.dataset.foe;
			if (u) return Number(u);
		}
		return null;
	};
	function pull(e: PointerEvent) {
		if (!drag) return;
		const [dx, dy] = [e.clientX - drag.x, e.clientY - drag.y];
		const on = drag.on || Math.hypot(dx, dy) > 9;
		drag = { ...drag, dx, dy, on };
		if (on) {
			chosen = null;
			over = under(e.clientX, e.clientY);
		}
	}
	function drop(e: PointerEvent) {
		const was = drag;
		drag = null;
		over = null;
		if (!was?.on) return;
		dragged = true;
		later(60, () => (dragged = false));
		const one = run.fight?.hand.find((h) => h.u === was.u);
		if (!one || !canPlay(run, one)) return;
		const foe = under(e.clientX, e.clientY);
		if (foe !== null) return use(one.u, foe);
		if (e.clientY > hand.getBoundingClientRect().top - 12) return;
		if (!aimed(cardOf(one.id)) || live.length === 1) use(one.u, live[0]?.u ?? null);
		else chosen = one.u;
	}

	let busy = false;
	async function theirs() {
		if (busy) return;
		busy = true;
		while (run.fight && run.fight.phase === 'foes' && !run.over) {
			acting = run.fight.queue[0] ?? null;
			if (acting) await wait(fast || calm() ? 130 : 330);
			if (gone) return;
			const log: Beat[] = [];
			foeStep(run, log);
			const shown = log.length > 0;
			after(log);
			if (shown) await wait(fast || calm() ? 160 : 430);
			if (gone) return;
		}
		acting = null;
		busy = false;
	}
	function end() {
		if (!mine || busy) return;
		if (assist.warnEndTurn && !confirmEnd) {
			confirmEnd = true;
			play('tap', 1.15);
			return;
		}
		confirmEnd = false;
		const log: Beat[] = [];
		closeTurn(run, log);
		play('tap', 0.7);
		after(log);
		void theirs();
	}
	function onKey(e: KeyboardEvent) {
		const tag = (e.target as HTMLElement | null)?.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
		if (e.key === 'Escape' && (look || piles)) {
			e.preventDefault();
			e.stopPropagation();
			look = null;
			piles = null;
			return;
		}
		if (look || piles || !mine || busy) return;
		if (e.key >= '1' && e.key <= '9') {
			const idx = Number(e.key) - 1;
			const one = cards[idx];
			if (one) {
				e.preventDefault();
				tap(one);
			}
		} else if ((e.key === 'e' || e.key === 'E') && !e.metaKey && !e.ctrlKey && !e.altKey) {
			e.preventDefault();
			end();
		}
	}
	onMount(() => {
		// left in the middle of their turn: they go on
		if (run.fight?.phase === 'foes') void theirs();
	});

	const meaning = (foe: FoeIn) => {
		const a = foe.acts[foe.next];
		const parts = [
			a.hit && `打 ${threatOf(run, foe)} 点${(a.times ?? 1) > 1 ? ` × ${a.times} 次` : ''}`,
			a.block && '给自己加格挡',
			a.str && (a.all ? '让大家都变强' : '变强'),
			a.heal && '治伤',
			a.you && `让你${Object.entries(a.you).map(([id, v]) => `${statuses[id as StatusId].name} ${v}`).join('、')}`,
			a.junk && `往你牌里塞一张「${cardOf(a.junk).name}」`,
			a.call && '叫帮手',
			a.wait && !a.hit && '在蓄力，下一下很重'
		].filter(Boolean);
		return foe.st.stun ? '动不了' : `${a.name}，${parts.join('，')}`;
	};
	const signs = (foe: FoeIn): Array<[string, string]> => {
		const a = foe.acts[foe.next];
		if (foe.st.stun) return [['icon-orb', '']];
		const out: Array<[string, string]> = [];
		if (a.hit) out.push(['icon-sword', `${threatOf(run, foe)}${(a.times ?? 1) > 1 ? `×${a.times}` : ''}`]);
		if (a.block) out.push(['icon-shield', '']);
		if (a.str) out.push(['rl-dumb', '']);
		if (a.heal) out.push(['icon-heart', '']);
		if (a.you) out.push(['icon-bubble', '']);
		if (a.junk) out.push(['dk-z-bug', '']);
		if (a.call) out.push(['rl-bell', '']);
		if (a.wait && !a.hit) out.push(['rl-clock', '']);
		return out;
	};
	const list = (st: St) => (Object.entries(st) as Array<[StatusId, number]>).filter(([, v]) => v);
	$: target = live[0] ?? null;
	$: hitNow = run && ((v: number, id: string) => (run.fight ? blowOf(run, v, id, over !== null ? (live.find((x) => x.u === over) ?? target) : live.length === 1 ? target : null) : v));
	$: guardNow = run && ((v: number) => guardOf(run, v));
	$: cards = run.fight ? f.hand : [];
	$: w = Math.max(92, Math.min(124, width / 4.1));
	$: step = cards.length > 1 ? Math.min(w + 6, (width - w - 20) / (cards.length - 1)) : 0;
	$: start = (width - (step * (cards.length - 1) + w)) / 2;
</script>

<svelte:window on:keydown={onKey} />

<div class="fight" style:--wall={`url(${artUrl(world.id === 'space' ? 'space-2' : `bg-${world.id}`)})`}>
	<div class="tops">
		<div class="relics" aria-label="宝物">
			{#each run.relics as id (id)}<button type="button" title={`${relicOf(id).name}：${relicOf(id).about}`} aria-label={relicOf(id).name} on:click={() => (look = { name: relicOf(id).name, st: {}, note: relicOf(id).about })}><img src={artUrl(`rl-${id}`)} alt="" /></button>{/each}
		</div>
		<div class="foods">
			{#each Array.from({ length: snackRoom(run) }, (_, i) => run.snacks[i] ?? '') as id, i}
				{#if id}<button type="button" class:is-on={food === i} title={`${snackOf(id).name}：${snackOf(id).about}`} aria-label={`便当 ${snackOf(id).name}`} on:click={() => ((food = food === i ? null : i), (chosen = null))}><img src={artUrl(`dish-${id}`)} alt="" /></button>
				{:else}<span></span>{/if}
			{/each}
		</div>
	</div>

	<div class="stage">
		<button type="button" class="me" aria-label="看看自己的状态" on:click={() => (look = { name: hero.name, st: f.st, note: '' })}>
			<span class="body" data-hurt={hurt[ME] ?? 0}>{#key hurt[ME]}<img class:shake={!!hurt[ME]} src={artUrl(`hero-${hero.id}-${pose}`)} alt={hero.name} draggable="false" />{/key}</span>
			<span class="sts">{#each list(f.st) as [id, v] (id)}<i title={`${statuses[id].name}：${statuses[id].about(v)}`}><img src={artUrl(statuses[id].icon)} alt={statuses[id].name} />{v}</i>{/each}</span>
			{#if f.turrets.length}<span class="guns">{#each f.turrets as id, i (i)}<img src={artUrl(turrets[id].art)} alt={turrets[id].name} title={`${turrets[id].name}：${turrets[id].about(turrets[id].n + (f.st.focus ?? 0))}`} />{/each}</span>{/if}
			{#each floats.filter((x) => x.who === ME) as x (x.id)}<b class="float" data-tone={x.tone} style:--at={x.at}>{x.text}</b>{/each}
		</button>
		<div class="foes" data-n={live.length}>
			{#each live as foe (foe.u)}
				<button type="button" class="foe" class:is-aim={mine && (chosen !== null || food !== null || drag?.on)} class:is-over={over === foe.u} class:is-acting={acting === foe.u} data-foe={foe.u} style:--size={foe.size} aria-label={`${foe.name}，生命 ${foe.hp}，${meaning(foe)}`} on:click={() => tapFoe(foe)} out:fade={{ duration: 260 }}>
					<span class="sign">{#each signs(foe) as [icon, text]}<i><img src={artUrl(icon)} alt="" />{text}</i>{/each}</span>
					<span class="body">{#key hurt[foe.u]}<img class:shake={!!hurt[foe.u]} src={artUrl(foe.art)} alt="" draggable="false" />{/key}</span>
					<span class="hp"><i style:width={`${(foe.hp / foe.max) * 100}%`}></i><em>{foe.hp}/{foe.max}</em>{#if foe.block}<b><img src={artUrl('icon-shield')} alt="格挡" />{foe.block}</b>{/if}</span>
					<span class="sts">{#each list(foe.st) as [id, v] (id)}<i><img src={artUrl(statuses[id].icon)} alt={statuses[id].name} />{v}</i>{/each}</span>
					{#each floats.filter((x) => x.who === foe.u) as x (x.id)}<b class="float" data-tone={x.tone} style:--at={x.at}>{x.text}</b>{/each}
				</button>
			{/each}
		</div>
	</div>

	<div class="bar">
		<span class="energy" title="能量：出牌要花，每回合补满">{f.energy}</span>
		<span class="hp is-me"><i style:width={`${(run.hp / run.max) * 100}%`}></i><em>{run.hp}/{run.max}</em>{#if f.block}<b><img src={artUrl('icon-shield')} alt="格挡" />{f.block}</b>{/if}</span>
		{#if f.pages}<span class="pages" title="书页"><img src={artUrl('icon-paper')} alt="书页" />{f.pages}</span>{/if}
		{#if mine && assist.netDamage > 0}
			<span class="warn" data-halo-deck-threat="danger">来袭 {assist.incoming} · 穿盾 {assist.netDamage}</span>
		{:else if mine && assist.safe}
			<span class="safe" data-halo-deck-threat="safe">来袭 {assist.incoming} · 已全挡 ✓</span>
		{/if}
		<button
			type="button"
			class="g-btn is-small"
			class:is-gold={!confirmEnd}
			class:is-coral={confirmEnd}
			data-halo-deck-end
			disabled={!mine || busy}
			on:click={end}
		>
			{!mine ? '敌人行动' : confirmEnd ? `确认结束（剩 ${f.energy} 费）` : '结束回合'}
		</button>
	</div>

	<div class="hand" bind:this={hand} bind:clientWidth={width} style:--w={`${w}px`}>
		{#each cards as one, i (one.u)}
			{@const can = mine && canPlay(run, one)}
			{@const mid = i - (cards.length - 1) / 2}
			<button
				type="button"
				class="slot"
				class:is-on={chosen === one.u}
				class:is-drag={drag?.on && drag.u === one.u}
				style:transform={drag?.on && drag.u === one.u ? `translate(${start + i * step + drag.dx}px, ${drag.dy - 10}px) scale(1.06)` : chosen === one.u ? `translate(${Math.max(w * 0.2, Math.min(width - w * 1.2, start + i * step))}px, -58px) scale(1.34)` : `translate(${start + i * step}px, ${Math.abs(mid) * 3}px) rotate(${mid * (cards.length > 5 ? 1.6 : 2.2)}deg)`}
				style:z-index={chosen === one.u || (drag?.on && drag.u === one.u) ? 30 : i}
				aria-label={cardOf(one.id).name}
				aria-pressed={chosen === one.u}
				on:click={() => tap(one)}
				on:pointerdown={(e) => grab(e, one)}
				on:pointermove={pull}
				on:pointerup={drop}
				on:pointercancel={() => ((drag = null), (over = null))}
			>
				<DeckCard id={one.id} up={one.up} cost={priceNow(one)} hit={hitNow} block={guardNow} dim={!can} />
			</button>
		{/each}
	</div>
	<div class="under">
		<button type="button" on:click={() => (piles = 'draw')}>牌堆 {f.draw.length}</button>
		<span>
			{#if food !== null}
				{snackOf(run.snacks[food])?.about}
				<button type="button" class="g-btn is-small is-mint" on:click={() => feed(null)}>吃掉</button>
			{:else if chosen !== null}
				{#if !canPlay(run, cards.find((h) => h.u === chosen) ?? cards[0])}打不出去{:else if aimed(cardOf(cards.find((h) => h.u === chosen)?.id ?? '')) && live.length > 1}点一个敌人{:else}再点一下打出{/if}
			{:else}第 {f.turn} 回合{/if}
		</span>
		<button type="button" on:click={() => (piles = 'pile')}>弃牌 {f.pile.length}</button>
	</div>
</div>

{#if look}
	<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
	<div class="g-veil" on:click={() => (look = null)}>
		<div class="g-sheet" role="dialog" aria-label={look.name}>
			<h3>{look.name}</h3>
			{#if look.note}<p>{look.note}</p>{/if}
			{#each list(look.st) as [id, v] (id)}<p class="line"><img src={artUrl(statuses[id].icon)} alt="" /><span><b>{statuses[id].name} {v}</b> {statuses[id].about(v)}</span></p>{/each}
			{#if !look.note && !list(look.st).length}<p>现在什么状态都没有。</p>{/if}
			<div class="g-acts"><button type="button" class="g-btn is-small" on:click={() => (look = null)}>知道了</button></div>
		</div>
	</div>
{/if}
{#if piles}
	<div class="g-veil">
		<div class="g-sheet wide" role="dialog" aria-label={piles === 'draw' ? '牌堆' : '弃牌堆'}>
			<h3>{piles === 'draw' ? '牌堆（顺序打乱显示）' : '弃牌堆'}</h3>
			<div class="lay">{#each [...(piles === 'draw' ? f.draw : f.pile)].sort((a, b) => a.id.localeCompare(b.id)) as one (one.u)}<DeckCard id={one.id} up={one.up} />{:else}<p>空的</p>{/each}</div>
			<div class="g-acts"><button type="button" class="g-btn is-small" on:click={() => (piles = null)}>关上</button></div>
		</div>
	</div>
{/if}

<style>
	.fight {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		background: var(--wall) center 20% / cover;
		overflow: hidden;
	}
	.tops {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		padding: 6px 10px;
	}
	.relics {
		display: flex;
		flex: 1;
		flex-wrap: wrap;
		gap: 2px;
		min-width: 0;
		max-height: 62px;
		overflow: auto;
	}
	.relics button,
	.foods button,
	.foods span {
		width: 30px;
		height: 30px;
		padding: 1px;
		border: 0;
		background: none;
		cursor: pointer;
	}
	.foods {
		display: flex;
		flex: none;
		gap: 4px;
	}
	.foods button,
	.foods span {
		width: 38px;
		height: 38px;
		border: 2.5px solid var(--ink);
		border-radius: 11px;
		background: rgba(255, 253, 248, 0.86);
	}
	.foods span {
		border-style: dashed;
		background: rgba(255, 253, 248, 0.35);
	}
	.foods .is-on {
		background: var(--mint);
	}
	.tops img {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
	.stage {
		display: flex;
		flex: 1;
		align-items: flex-end;
		gap: 4px;
		min-height: 0;
		padding: 0 8px 4px;
	}
	.me,
	.foe {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		padding: 0;
		border: 0;
		background: none;
		color: var(--ink);
		cursor: pointer;
	}
	.me {
		flex: 0 0 clamp(84px, 24%, 170px);
		justify-content: flex-end;
		height: 100%;
	}
	.body {
		display: flex;
		align-items: flex-end;
		justify-content: center;
		width: 100%;
		min-height: 0;
	}
	.me .body {
		flex: 0 1 clamp(110px, 24dvh, 210px);
	}
	.me .body img {
		max-width: 100%;
		height: 100%;
		object-fit: contain;
		object-position: bottom;
		filter: drop-shadow(0 4px 0 rgba(42, 20, 64, 0.35));
	}
	.foes {
		display: flex;
		flex: 1;
		align-items: flex-end;
		justify-content: space-evenly;
		min-width: 0;
		height: 100%;
	}
	.foe {
		flex: 1 1 0;
		justify-content: flex-end;
		min-width: 0;
		max-width: 260px;
		height: 100%;
		padding-bottom: 4px;
		border-radius: 18px;
	}
	.foe .body {
		flex: 0 1 calc(clamp(74px, 15dvh, 130px) * var(--size));
	}
	.foe .body img {
		max-width: 100%;
		height: 100%;
		object-fit: contain;
		object-position: bottom;
		filter: drop-shadow(0 4px 0 rgba(42, 20, 64, 0.35));
	}
	.foe.is-aim .body img {
		filter: drop-shadow(0 0 0 #ffe27a) drop-shadow(0 0 6px #ffe27a);
	}
	.foe.is-over {
		background: rgba(255, 226, 122, 0.4);
	}
	.foe.is-acting .body {
		animation: lunge 0.34s ease-in-out;
	}
	@keyframes lunge {
		50% {
			transform: translateX(-26px) scale(1.06);
		}
	}
	.shake {
		animation: shake 0.28s;
	}
	@keyframes shake {
		25% {
			transform: translateX(-7px) rotate(-3deg);
		}
		60% {
			transform: translateX(6px) rotate(2deg);
		}
	}
	.sign {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 3px;
		margin-bottom: 4px;
	}
	.sign i {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 1px 7px 1px 3px;
		border: 2.5px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		font-size: 14px;
		font-style: normal;
		font-weight: 900;
		line-height: 1.2;
	}
	.sign i:has(img:only-child) {
		padding: 1px 3px;
	}
	.sign img {
		width: 20px;
		height: 20px;
	}
	.hp {
		position: relative;
		width: min(100%, 130px);
		height: 17px;
		margin-top: 4px;
		border: 2.5px solid var(--ink);
		border-radius: 999px;
		background: #5a3d6b;
	}
	.hp > i {
		display: block;
		height: 100%;
		border-radius: 999px;
		background: linear-gradient(180deg, #ff9a86, #f0503f);
		transition: width 0.25s;
	}
	.hp em {
		position: absolute;
		inset: 0;
		color: #fff;
		font-size: 11px;
		font-style: normal;
		font-weight: 900;
		line-height: 12px;
		text-align: center;
		text-shadow: 0 1px 0 var(--ink);
	}
	.hp b {
		position: absolute;
		top: -9px;
		left: -12px;
		display: grid;
		place-items: center;
		width: 30px;
		height: 30px;
		color: #fff;
		font-size: 12px;
		font-weight: 900;
		text-shadow: 0 0 3px var(--ink), 0 0 3px var(--ink);
	}
	.hp b img {
		position: absolute;
		inset: 0;
		z-index: -1;
		width: 30px;
		height: 30px;
	}
	.hp b {
		z-index: 1;
	}
	.sts {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 1px 4px;
		min-height: 18px;
		margin-top: 2px;
	}
	.sts i {
		display: inline-flex;
		align-items: center;
		gap: 1px;
		padding: 0 4px 0 1px;
		border-radius: 999px;
		background: rgba(255, 253, 248, 0.9);
		font-size: 11px;
		font-style: normal;
		font-weight: 900;
		line-height: 16px;
	}
	.sts img {
		width: 15px;
		height: 15px;
	}
	.guns {
		display: flex;
		gap: 1px;
	}
	.guns img {
		width: 25px;
		height: 30px;
		object-fit: contain;
	}
	.float {
		position: absolute;
		top: calc(34% + var(--at) * 22px);
		left: 50%;
		z-index: 5;
		color: #fff;
		font-size: 21px;
		font-weight: 900;
		white-space: nowrap;
		text-shadow: 0 0 3px var(--ink), 0 2px 0 var(--ink), 0 0 5px var(--ink);
		animation: rise 0.95s ease-out both;
		pointer-events: none;
	}
	.float[data-tone='hit'] {
		color: #ffd23d;
		font-size: 27px;
	}
	.float[data-tone='burn'] {
		color: #d9a8ff;
	}
	.float[data-tone='block'] {
		color: #a8dcff;
	}
	.float[data-tone='heal'],
	.float[data-tone='good'] {
		color: #8ff0b8;
		font-size: 17px;
	}
	.float[data-tone='bad'],
	.float[data-tone='say'] {
		font-size: 16px;
	}
	@keyframes rise {
		from {
			opacity: 0;
			transform: translate(-50%, 16px) scale(0.6);
		}
		25% {
			opacity: 1;
			transform: translate(-50%, 0) scale(1.15);
		}
		to {
			opacity: 0;
			transform: translate(-50%, -34px) scale(1);
		}
	}
	.bar {
		display: flex;
		align-items: center;
		gap: 9px;
		padding: 7px 12px;
		border-top: 3px solid var(--ink);
		background: var(--cream);
	}
	.energy {
		display: grid;
		flex: none;
		place-items: center;
		width: 40px;
		height: 40px;
		border: 3px solid var(--ink);
		border-radius: 50%;
		background: radial-gradient(circle at 35% 30%, #fff2b0, #ffc32e 60%);
		font-size: 20px;
		font-weight: 900;
	}
	.hp.is-me {
		flex: 1;
		width: auto;
		max-width: 300px;
		height: 21px;
		margin: 0;
	}
	.hp.is-me > i {
		background: linear-gradient(180deg, #8df0b6, #2fb679);
	}
	.hp.is-me em {
		font-size: 12.5px;
		line-height: 16px;
	}
	.pages {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		font-size: 16px;
		font-weight: 900;
	}
	.pages img {
		width: 24px;
	}
	.warn {
		flex: none;
		color: #c02f1d;
		font-size: 12.5px;
		font-weight: 850;
	}
	.safe {
		flex: none;
		padding: 1px 8px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #c8f5dc;
		color: #135e36;
		font-size: 12px;
		font-weight: 850;
	}
	.bar .g-btn {
		margin-left: auto;
		white-space: nowrap;
	}
	.hand {
		position: relative;
		flex: none;
		height: calc(var(--w) * 1.46 + 20px);
		background: var(--cream);
	}
	.slot {
		position: absolute;
		top: 12px;
		left: 0;
		padding: 0;
		border: 0;
		background: none;
		cursor: grab;
		touch-action: none;
		transform-origin: 50% 100%;
		transition: transform 0.16s ease-out;
	}
	.slot.is-drag {
		cursor: grabbing;
		transition: none;
		pointer-events: none;
	}
	.slot.is-on {
		filter: drop-shadow(0 8px 0 rgba(42, 20, 64, 0.3));
	}
	.under {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		min-height: 38px;
		padding: 2px 10px max(4px, env(safe-area-inset-bottom));
		background: var(--cream);
		font-size: 12.5px;
		font-weight: 800;
	}
	.under > button {
		min-height: 32px;
		padding: 0 10px;
		border: 2px solid var(--ink);
		border-radius: 10px;
		background: var(--paper);
		color: var(--ink);
		font-size: 12px;
		font-weight: 800;
		cursor: pointer;
	}
	.under span {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		text-align: center;
	}
	.line {
		display: flex;
		align-items: center;
		gap: 8px;
		text-align: left;
	}
	.line img {
		width: 28px;
	}
	.wide {
		width: min(640px, 100%) !important;
	}
	.lay {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 14px 10px;
		padding: 12px 0;
	}
	@media (max-height: 640px) {
		.tops {
			padding: 3px 10px;
		}
		.me .body {
			flex-basis: 90px;
		}
		.foe .body {
			flex-basis: calc(66px * var(--size));
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.shake,
		.foe.is-acting .body {
			animation: none;
		}
	}
</style>
