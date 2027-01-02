<script lang="ts">
	// 星门讨伐, the fight itself: plays what gate-engine.ts tells, beat by beat, and asks what to do
	// when it is a partner's turn. Phones see the other side above and ours below; wider ones left and right.
	import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
	import { artUrl } from './art';
	import { elements, type Sheet, type Stage, twists } from './gate-data';
	import { act, autoMove, autoUlt, breakPreviewOf, type Beat, burst, canSkill, copyOf, type Fight, foesOf, lowest, orderOf, preyOf, ready, run, sealed, startFight, teamOf, tellOf, type Unit, unitOf, weakOf } from './gate-engine';
	import { kits } from './gate-kits';
	import { heroOf, type HeroId } from './heroes';
	import { change, prefer, save } from './save';
	import { buzz, play } from './sfx';
	import { calm, holdClose } from './ui';

	export let stage: Stage;
	export let team: Array<{ sheet: Sheet; name: string }>;
	export let seed = Math.floor(Math.random() * 4294967296);
	export let dutyIds: ReadonlySet<HeroId> | undefined = undefined;

	const dispatch = createEventDispatcher<{ over: Fight; quit: void }>();
	const f = startFight(stage, team, seed, dutyIds);
	const quiet = calm();
	const kitOf = (u: Unit) => kits[u.id as HeroId];

	// what is on the screen: behind what the engine knows by what was not played yet
	let view: Unit[] = f.units.filter((u) => !u.foe).map(copyOf);
	let line: number[] = [];
	let points = f.points;
	let wave = 1;
	let busy = true;
	let acting = -1;
	let pose: 0 | 1 | 2 = 0;
	let struck: number[] = [];
	let banner = '';
	let cutIn: { art: string; name: string; color: string } | null = null;
	let says: { uid: number; text: string } | null = null;
	type Float = { id: number; uid: number; text: string; tone: string; x: number };
	let floats: Float[] = [];
	let floatId = 0;
	let now = -1;
	let foeAt = -1;
	let mateAt = -1;
	let queued: number[] = [];
	let asking = false;
	let about: Unit | null = null;
	let gone = false;
	const timers = new Set<ReturnType<typeof setTimeout>>();
	const SPEEDS = [1, 2, 3];
	$: auto = $save.pref['gt.auto'] === true;
	$: speed = SPEEDS.includes(Number($save.pref['gt.speed'])) ? Number($save.pref['gt.speed']) : 1;
	const later = (ms: number, then: () => void) => {
		const t = setTimeout(() => (timers.delete(t), then()), ms);
		timers.add(t);
	};
	const wait = (ms: number) => new Promise<void>((done) => later(quiet ? Math.min(ms, 90) / speed : ms / speed, done));
	const held = async () => {
		while ((asking || about) && !gone) await wait(120);
	};

	const put = (uid: number, edit: (u: Unit) => void) => {
		const u = view.find((one) => one.uid === uid);
		if (!u) return;
		edit(u);
		view = view;
	};
	function float(uid: number, text: string, tone = '') {
		const id = ++floatId;
		const many = floats.filter((one) => one.uid === uid).length;
		floats = [...floats, { id, uid, text, tone, x: ((many * 37) % 50) - 25 }];
		later(quiet ? 500 : 850, () => (floats = floats.filter((one) => one.id !== id)));
	}
	async function show(beats: Beat[]) {
		for (let i = 0; i < beats.length && !gone; i++) {
			const b = beats[i];
			const next = beats[i + 1];
			await held();
			switch (b.t) {
				case 'turn':
					now = b.who;
					line = line[0] === b.who ? line : [b.who, ...line.filter((uid) => uid !== b.who)].slice(0, 8);
					struck = [];
					break;
				case 'move': {
					struck = [];
					acting = b.who;
					const u = view.find((one) => one.uid === b.who);
					pose = b.kind === 'ult' ? 2 : 1;
					if (b.kind === 'ult' && u) {
						cutIn = { art: `hero-${u.id}-2`, name: b.name, color: heroOf(u.id as HeroId).color };
						play('ult');
						await wait(quiet ? 400 : 820);
						cutIn = null;
					} else {
						banner = `${u?.name ?? ''} · ${b.name}`;
						await wait(b.kind === 'extra' ? 130 : 240);
					}
					break;
				}
				case 'hit':
					put(b.to, (u) => Object.assign(u, { hp: b.hp, shield: b.shield, tough: b.tough }));
					struck = [...struck.filter((uid) => uid !== b.to), b.to];
					float(b.to, `${b.n}${b.crit ? '!' : ''}`, `${b.crit ? 'is-crit' : ''} el-${b.el}`);
					play(b.crit ? 'kill' : 'hit');
					await wait(b.dot ? 190 : next?.t === 'hit' && next.to !== b.to ? 70 : 170);
					if (next?.t !== 'hit') await wait(120);
					break;
				case 'heal':
					put(b.to, (u) => (u.hp = b.hp));
					if (b.n) float(b.to, `+${b.n}`, 'is-heal');
					await wait(50);
					break;
				case 'shield':
					put(b.to, (u) => (u.shield = b.shield));
					await wait(40);
					break;
				case 'break':
					put(b.to, (u) => Object.assign(u, { broken: true, charge: false, tough: 0 }));
					float(b.to, `击破 ${elements[b.el].broken}`, 'is-break');
					play('boom');
					buzz(25);
					await wait(330);
					break;
				case 'fx':
					float(b.to, b.name, b.good ? 'is-good' : 'is-bad');
					await wait(60);
					break;
				case 'energy':
					put(b.to, (u) => (u.energy = b.energy));
					break;
				case 'down':
					put(b.who, (u) => Object.assign(u, { hp: 0, shield: 0 }));
					play(view.find((u) => u.uid === b.who)?.foe ? 'kill' : 'hurt');
					await wait(200);
					break;
				case 'say':
					says = { uid: b.who, text: b.text };
					put(b.who, (u) => (u.charge = unitOf(f, b.who)?.charge ?? u.charge));
					await wait(620);
					says = null;
					break;
				case 'wave':
					view = [...view.filter((u) => !u.foe), ...b.join];
					wave = b.n;
					banner = stage.waves.length > 1 ? `第 ${b.n} / ${stage.waves.length} 波` : stage.name;
					if (b.join.some((u) => u.kind === 'boss')) play('boss');
					await wait(700);
					break;
				case 'join':
					view = [...view, ...b.join];
					await wait(300);
					break;
				case 'over':
					await wait(500);
					break;
			}
		}
		acting = -1;
		struck = [];
		pose = 0;
	}
	/** What was played is over: the screen takes over what the engine knows (effects, who may come next). */
	function sync() {
		view = view.flatMap((u) => {
			const real = f.units.find((one) => one.uid === u.uid);
			return real ? [copyOf(real)] : [];
		});
		points = f.points;
		now = f.now;
		line = orderOf(f);
		banner = '';
		const foes = foesOf(f);
		const u = f.now < 0 ? null : unitOf(f, f.now);
		if (u && !foes.some((one) => one.uid === foeAt)) foeAt = preyOf(f, u)?.uid ?? -1;
		if (u) mateAt = (kitOf(u).mate?.(f, u) ?? lowest(teamOf(f)))?.uid ?? -1;
	}
	async function go(beats: Beat[]) {
		busy = true;
		await show(beats);
		if (gone) return;
		sync();
		if (f.over) {
			holdClose.set(null);
			play(f.over === 'won' ? 'win' : 'lose');
			dispatch('over', f);
			return;
		}
		busy = false;
		await tick();
		think();
	}
	/** An ultimate that was asked for meanwhile goes first; then, if it is left to itself, the next move. */
	function think() {
		if (busy || gone || f.over || f.now < 0) return;
		const uid = queued.shift();
		queued = queued;
		if (uid !== undefined) {
			if (ready(unitOf(f, uid))) return void go(burst(f, uid, targetOf(kitOf(unitOf(f, uid)).ult.at)));
			return think();
		}
		if (!auto) return;
		busy = true;
		later(160 / speed, async () => {
			await held();
			if (gone) return;
			busy = false;
			if (!auto) return;
			const ult = autoUlt(f);
			if (ult) return void go(burst(f, ult.uid, ult.at));
			const move = autoMove(f);
			void go(act(f, move.kind, move.at));
		});
	}
	$: if (auto) think();
	const targetOf = (at: string) => (at === 'mate' ? mateAt : foeAt);
	function strike(kind: 'basic' | 'skill') {
		if (busy || !who || (kind === 'skill' && !canSkill(f, unitOf(f, f.now)))) return play('no');
		void go(act(f, kind, targetOf(kitOf(who)[kind].at)));
	}
	function unleash(u: Unit) {
		if (u.energy < u.full || u.hp <= 0 || f.over) return play('no');
		if (queued.includes(u.uid)) return void (queued = queued.filter((uid) => uid !== u.uid));
		queued = [...queued, u.uid];
		play('tap');
		think();
	}
	function aim(u: Unit) {
		if (u.hp <= 0) return;
		if (u.foe) foeAt = u.uid;
		else mateAt = u.uid;
		play('tap');
	}

	$: foes = view.filter((u) => u.foe);
	$: mates = view.filter((u) => !u.foe);
	$: who = now >= 0 ? (mates.find((u) => u.uid === now && u.hp > 0) ?? null) : null;
	$: kit = who ? kitOf(who) : null;
	$: myTurn = !busy && !auto && !!who;
	$: skillAt = kit ? kit.skill.at : 'foe';
	$: aimedFoe = foes.find((u) => u.uid === foeAt && u.hp > 0) ?? null;
	$: basicBreak = who && kit ? breakPreviewOf(who, aimedFoe, 'basic', kit.basic.at) : 'none';
	$: skillBreak = who && kit ? breakPreviewOf(who, aimedFoe, 'skill', kit.skill.at) : 'none';
	$: nameOf = (uid: number) => view.find((u) => u.uid === uid)?.name ?? '';

	function onKey(e: KeyboardEvent) {
		const tag = (e.target as HTMLElement | null)?.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
		if (asking || about) {
			if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation();
				asking = false;
				about = null;
			}
			return;
		}
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		if (e.code === 'KeyQ' && myTurn) {
			e.preventDefault();
			strike('basic');
		} else if (e.code === 'KeyE' && myTurn && who && points >= 1 && !sealed(who)) {
			e.preventDefault();
			strike('skill');
		} else if (e.code === 'KeyA') {
			e.preventDefault();
			change((s) => prefer(s, 'gt.auto', !auto));
		} else if ((e.code === 'ArrowLeft' || e.code === 'ArrowRight') && myTurn) {
			const alive = foes.filter((u) => u.hp > 0);
			if (alive.length > 1) {
				e.preventDefault();
				const idx = alive.findIndex((u) => u.uid === foeAt);
				aim(alive[(idx + (e.code === 'ArrowRight' ? 1 : -1) + alive.length) % alive.length]);
			}
		} else if (/^Digit[1-4]$/.test(e.code)) {
			const target = mates[Number(e.code.slice(5)) - 1];
			if (target && target.energy >= target.full && target.hp > 0) {
				e.preventDefault();
				unleash(target);
			}
		}
	}
	$: faceOf = (uid: number) => {
		const u = view.find((one) => one.uid === uid);
		return u ? (u.foe ? artUrl(u.art) : artUrl(`hface-${u.id}`)) : '';
	};
	const pct = (n: number, of: number) => `${Math.max(0, Math.min(100, (n / (of || 1)) * 100))}%`;

	onMount(() => {
		holdClose.set(() => (asking = true));
		void go(run(f));
	});
	onDestroy(() => {
		gone = true;
		timers.forEach(clearTimeout);
		holdClose.set(null);
	});
</script>

<svelte:window on:keydown={onKey} />

<div class="fight" style:--bg={`url(${artUrl(stage.bg)})`} data-halo-gate-fight={f.over || (busy ? 'busy' : 'ready')}>
	<div class="top">
		<ol class="line" aria-label="出手顺序">
			{#each line as uid, i (`${uid}.${i}`)}
				{@const u = view.find((one) => one.uid === uid)}
				{#if u && u.hp > 0}<li class:is-foe={u.foe} class:is-first={i === 0} title={u.name}><img src={faceOf(uid)} alt={u.name} /></li>{/if}
			{/each}
		</ol>
		<span class="wave">{wave}/{stage.waves.length} 波</span>
		<button type="button" class="chip" aria-pressed={auto} on:click={() => change((s) => prefer(s, 'gt.auto', !auto))} data-halo-gate-auto>自动</button>
		<button type="button" class="chip" aria-label={`速度 ${speed} 倍`} on:click={() => change((s) => prefer(s, 'gt.speed', SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]))}>{speed}×</button>
		<button type="button" class="chip" aria-label="离开战斗" on:click={() => (asking = true)}>离开</button>
	</div>

	<div class="field">
		{#if f.synergies.length}
			<div class="syn-bar" aria-label="生效羁绊" data-halo-gate-fight-syns>
				{#each f.synergies as syn (syn.id)}
					<span class="syn-pill" title={syn.about}><img src={artUrl(syn.icon)} alt="" />{syn.name}</span>
				{/each}
			</div>
		{/if}
		{#if banner}<p class="banner" aria-live="polite">{banner}</p>{/if}
		<div class="side foes">
			{#each foes as u (u.uid)}
				<button
					type="button"
					class="unit is-{u.kind}"
					class:is-out={u.hp <= 0}
					class:is-acting={acting === u.uid}
					class:is-struck={struck.includes(u.uid)}
					class:is-aim={foeAt === u.uid && !!who}
					class:is-broken={u.broken}
					disabled={u.hp <= 0}
					aria-label={`${u.name}，生命 ${u.hp}，弱点 ${weakOf(u).map((el) => elements[el].name).join('、')}${foeAt === u.uid ? '，已选中' : ''}`}
					on:click={() => aim(u)}
				>
					<img class="art" src={artUrl(u.art)} alt="" draggable="false" />
					<span class="weak">{#each weakOf(u) as el (el)}<img src={artUrl(`el-${el}`)} alt={elements[el].name} class:is-on={who?.el === el} />{/each}</span>
					{#if u.charge}<span class="tell">蓄力</span>{/if}
					{#if says?.uid === u.uid}<span class="say">{says.text}</span>{/if}
					<span class="bar hp"><i style:width={pct(u.hp, u.max)}></i></span>
					<span class="bar tough"><i style:width={pct(u.tough, u.toughMax)}></i></span>
					<small class="nm">{u.broken ? '失衡' : u.name}</small>
					{#if u.fx.length}<span class="fx">{#each u.fx.slice(0, 3) as fx (fx.id)}<i class:is-good={fx.good}>{fx.name}</i>{/each}</span>{/if}
					{#each floats.filter((one) => one.uid === u.uid) as one (one.id)}<b class="float {one.tone}" style:--x={`${one.x}px`}>{one.text}</b>{/each}
				</button>
			{/each}
		</div>
		<div class="side mates">
			{#each mates as u (u.uid)}
				<button
					type="button"
					class="unit is-hero"
					class:is-out={u.hp <= 0}
					class:is-acting={acting === u.uid}
					class:is-struck={struck.includes(u.uid)}
					class:is-now={now === u.uid}
					class:is-aim={mateAt === u.uid && skillAt === 'mate' && !!who}
					disabled={u.hp <= 0}
					aria-label={`${u.name}，生命 ${u.hp} / ${u.max}`}
					on:click={() => aim(u)}
				>
					<img class="art" src={artUrl(`hero-${u.id}-${u.hp <= 0 ? 0 : acting === u.uid ? pose : 0}`)} alt="" draggable="false" />
					{#if says?.uid === u.uid}<span class="say">{says.text}</span>{/if}
					{#each floats.filter((one) => one.uid === u.uid) as one (one.id)}<b class="float {one.tone}" style:--x={`${one.x}px`}>{one.text}</b>{/each}
				</button>
			{/each}
		</div>
		{#if cutIn}<div class="cut" style:--c={cutIn.color}><img src={artUrl(cutIn.art)} alt="" /><b>{cutIn.name}</b></div>{/if}
	</div>

	<div class="hud">
		<div class="party">
			{#each mates as u (u.uid)}
				{@const full = u.energy >= u.full && u.hp > 0}
				<div class="mate" class:is-now={now === u.uid} class:is-out={u.hp <= 0}>
					<button type="button" class="ult" class:is-full={full} class:is-queued={queued.includes(u.uid)} style:--e={pct(u.energy, u.full)} style:--c={elements[u.el].color} aria-label={`${u.name} 的终结技 ${kitOf(u).ult.name}${full ? '，可以放' : `，能量 ${Math.round(u.energy)} / ${u.full}`}`} on:click={() => unleash(u)}>
						<img src={artUrl(`hface-${u.id}`)} alt="" />
						{#if full}<em>{queued.includes(u.uid) ? '排队' : '终结技'}</em>{/if}
					</button>
					<button type="button" class="info" aria-label={`${u.name} 的状态`} on:click={() => (about = u)}>
						<span class="bar hp"><i style:width={pct(u.hp, u.max)}></i>{#if u.shield}<s style:width={pct(u.shield, u.max)}></s>{/if}</span>
						<small>{u.hp}{#if u.fx.length}<i class="dots">{#each u.fx.slice(0, 5) as fx (fx.id)}<i class:is-good={fx.good}></i>{/each}</i>{/if}</small>
					</button>
				</div>
			{/each}
		</div>
		<div class="moves">
			<span class="pts" aria-label={`战技点 ${points} / ${f.pointsMax}`}>{#each [...Array(f.pointsMax).keys()] as i}<i class:is-on={i < points}></i>{/each}<small>战技点</small></span>
			{#if kit && who}
				<button type="button" class="g-btn is-sky move" disabled={!myTurn} on:click={() => strike('basic')} data-halo-gate-basic>
					<b>
						{kit.basic.name}<em>+1 点</em>
						{#if basicBreak === 'break'}<u class="brk-tag is-break" data-halo-gate-break="basic">可击破!</u>
						{:else if basicBreak === 'weak'}<u class="brk-tag is-weak" data-halo-gate-weak="basic">克制</u>{/if}
					</b>
					<small>{kit.basic.about}</small>
				</button>
				<button type="button" class="g-btn is-gold move" disabled={!myTurn || points < 1 || sealed(who)} on:click={() => strike('skill')} data-halo-gate-skill>
					<b>
						{kit.skill.name}<em>{sealed(who) ? '被封印' : '-1 点'}</em>
						{#if skillBreak === 'break'}<u class="brk-tag is-break" data-halo-gate-break="skill">可击破!</u>
						{:else if skillBreak === 'weak'}<u class="brk-tag is-weak" data-halo-gate-weak="skill">克制</u>{/if}
					</b>
					<small>{kit.skill.at === 'mate' && mateAt >= 0 ? `给 ${nameOf(mateAt)}：` : ''}{kit.skill.about}</small>
				</button>
			{:else}
				<p class="idle">{auto ? '自动战斗中' : '轮到对面了'}</p>
			{/if}
		</div>
	</div>

	{#if asking}
		<div class="g-veil"><div class="g-sheet" role="alertdialog" aria-label="离开战斗">
			<h3>现在离开？</h3><p>这一场不算，什么都不扣。</p>
			{#if stage.twists.length}<p><small>{stage.twists.map((t) => `${twists[t].name}：${twists[t].about}`).join('；')}</small></p>{/if}
			<div class="g-acts"><button type="button" class="g-btn is-gold" on:click={() => (asking = false)}>接着打</button><button type="button" class="g-btn" on:click={() => dispatch('quit')}>离开</button></div>
		</div></div>
	{:else if about}
		{@const own = kitOf(about)}
		<div class="g-veil"><div class="g-sheet read" role="dialog" aria-label={about.name}>
			<h3>{about.name}</h3>
			<p><b>{own.basic.name}</b> {own.basic.about}</p>
			<p><b>{own.skill.name}</b> {own.skill.about}</p>
			<p><b>{own.ult.name}</b> {own.ult.about}</p>
			<p><b>{own.habit.name}</b> {own.habit.about}</p>
			{#if about.fx.length}<p class="on">{#each about.fx as fx (fx.id)}<span class="g-tag">{fx.name} · {fx.turns > 9 ? '一直' : `${fx.turns} 回合`}</span>{/each}</p>{/if}
			{#if foes.some((u) => u.charge)}<p><small>{foes.filter((u) => u.charge).map((u) => `${u.name}：${tellOf(u)}，下一次出手会很重，先击破它`).join('；')}</small></p>{/if}
			<div class="g-acts"><button type="button" class="g-btn is-gold" on:click={() => (about = null)}>好</button></div>
		</div></div>
	{/if}
</div>

<style>
	.fight {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		background: #1f1236;
	}
	.top {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 6px 8px;
		border-bottom: 3px solid var(--ink);
		background: #3a2560;
	}
	.line {
		display: flex;
		flex: 1;
		gap: 4px;
		min-width: 0;
		margin: 0;
		padding: 0;
		overflow: hidden;
		list-style: none;
	}
	.line li {
		flex: none;
		width: 30px;
		height: 30px;
		overflow: hidden;
		border: 2.5px solid #a98bff;
		border-radius: 50%;
		background: #efe6ff;
	}
	.line li.is-foe {
		border-color: #ff8f8f;
		background: #ffe0dc;
	}
	.line li.is-first {
		box-shadow: 0 0 0 2px var(--gold);
	}
	.line img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.line .is-foe img {
		object-fit: contain;
	}
	.wave {
		flex: none;
		color: #fff;
		font-size: 12px;
		font-weight: 800;
	}
	.chip {
		flex: none;
		min-width: 38px;
		height: 32px;
		padding: 0 9px;
		border: 2.5px solid var(--ink);
		border-radius: 11px;
		background: var(--paper);
		color: var(--ink);
		font-size: 12.5px;
		font-weight: 900;
		cursor: pointer;
	}
	.chip[aria-pressed='true'] {
		background: var(--gold);
	}
	.field {
		position: relative;
		display: flex;
		flex: 1;
		flex-direction: column;
		justify-content: space-between;
		min-height: 0;
		padding: 14px 8px 4px;
		overflow: hidden;
		background: linear-gradient(rgba(30, 14, 52, 0.12), rgba(30, 14, 52, 0.34)), var(--bg) center / cover;
		container-type: size;
	}
	.syn-bar {
		position: absolute;
		top: 4px;
		left: 8px;
		z-index: 3;
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		max-width: 72%;
		pointer-events: auto;
	}
	.syn-pill {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		padding: 1px 7px 1px 4px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: rgba(255, 248, 224, 0.92);
		color: var(--ink);
		font-size: 10.5px;
		font-weight: 850;
		white-space: nowrap;
	}
	.syn-pill img {
		width: 14px;
		height: 14px;
		object-fit: contain;
	}
	.side {
		display: flex;
		align-items: flex-end;
		justify-content: center;
		gap: 4px;
		min-height: 0;
	}
	.foes {
		flex: 1.15;
		padding-top: 14px;
	}
	.mates {
		flex: 1;
	}
	.banner {
		position: absolute;
		top: 4px;
		left: 50%;
		z-index: 4;
		max-width: 92%;
		margin: 0;
		padding: 2px 13px;
		overflow: hidden;
		border: 2.5px solid var(--ink);
		border-radius: 99px;
		background: var(--paper);
		font-size: 12.5px;
		font-weight: 850;
		text-overflow: ellipsis;
		white-space: nowrap;
		transform: translateX(-50%);
	}
	.unit {
		position: relative;
		display: grid;
		flex: 0 1 112px;
		justify-items: center;
		min-width: 0;
		padding: 0;
		border: 0;
		background: none;
		color: var(--ink);
		cursor: pointer;
		transition: transform 0.16s, opacity 0.3s;
	}
	.unit.is-boss {
		flex: 0 1 230px;
	}
	.unit.is-elite {
		flex: 0 1 140px;
	}
	.art {
		width: 100%;
		height: auto;
		max-height: 30cqh;
		object-fit: contain;
		object-position: 50% 100%;
		filter: drop-shadow(0 4px 0 rgba(20, 8, 40, 0.35));
		pointer-events: none;
	}
	.is-boss .art {
		max-height: 42cqh;
	}
	.is-out {
		opacity: 0.22;
		filter: grayscale(1);
	}
	.foes .is-out {
		opacity: 0;
	}
	.foes .is-acting {
		transform: translateY(16px) scale(1.06);
	}
	.mates .is-acting {
		transform: translateY(-18px) scale(1.06);
	}
	.is-struck .art {
		animation: struck 0.22s;
	}
	.is-broken .art {
		filter: saturate(0.4) brightness(1.15) drop-shadow(0 4px 0 rgba(20, 8, 40, 0.35));
		transform: rotate(5deg);
	}
	.is-now::before,
	.is-aim::before {
		position: absolute;
		z-index: 3;
		width: 0;
		height: 0;
		border: 9px solid transparent;
		content: '';
	}
	.mates .is-now::before,
	.mates .is-aim::before {
		top: -4px;
		border-top-color: var(--gold);
		filter: drop-shadow(0 0 1px var(--ink)) drop-shadow(0 0 1px var(--ink));
	}
	.mates .is-aim:not(.is-now)::before {
		border-top-color: var(--mint);
	}
	.foes .is-aim::before {
		top: -3px;
		border-top-color: var(--coral);
		filter: drop-shadow(0 0 1px var(--ink)) drop-shadow(0 0 1px var(--ink));
	}
	.weak {
		display: flex;
		gap: 3px;
		margin: 1px 0 3px;
	}
	.weak img {
		width: 20px;
		height: 20px;
	}
	.weak img.is-on {
		border-radius: 50%;
		box-shadow: 0 0 0 2px var(--gold), 0 0 0 4px var(--ink);
	}
	.bar {
		position: relative;
		display: block;
		width: 88%;
		height: 9px;
		overflow: hidden;
		border: 2px solid var(--ink);
		border-radius: 99px;
		background: #5b4774;
	}
	.bar i,
	.bar s {
		position: absolute;
		inset: 0 auto 0 0;
		background: #ff6b6b;
		transition: width 0.18s;
	}
	.bar s {
		height: 45%;
		background: #eaf8ff;
	}
	.mate .bar i {
		background: var(--mint);
	}
	.bar.tough {
		height: 6px;
		margin-top: 1px;
		border-width: 1.5px;
	}
	.bar.tough i {
		background: #f4f0ff;
	}
	.nm {
		overflow: hidden;
		max-width: 100%;
		margin-top: 2px;
		padding: 0 5px;
		border-radius: 7px;
		background: rgba(255, 253, 248, 0.86);
		color: var(--ink);
		font-size: 11px;
		font-weight: 800;
		line-height: 1.4;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.fx {
		position: absolute;
		top: 6px;
		left: 0;
		z-index: 2;
		display: grid;
		justify-items: start;
		gap: 2px;
	}
	.fx i {
		padding: 0 4px;
		border: 1.5px solid var(--ink);
		border-radius: 6px;
		background: #d9c6ff;
		font-size: 10px;
		font-style: normal;
		font-weight: 800;
		line-height: 1.35;
		white-space: nowrap;
	}
	.fx i.is-good {
		background: #ffd0c4;
	}
	.tell,
	.say {
		position: absolute;
		top: 34%;
		z-index: 3;
		padding: 1px 9px;
		border: 2.5px solid var(--ink);
		border-radius: 99px;
		background: var(--coral);
		font-size: 12px;
		font-weight: 900;
		white-space: nowrap;
	}
	.say {
		top: 18%;
		background: var(--paper);
	}
	.float {
		position: absolute;
		top: 32%;
		left: 50%;
		z-index: 5;
		margin-left: var(--x);
		color: #fff;
		font-size: 17px;
		font-weight: 900;
		white-space: nowrap;
		pointer-events: none;
		transform: translateX(-50%);
		-webkit-text-stroke: 4px var(--ink);
		paint-order: stroke fill;
		animation: float 0.85s ease-out both;
	}
	.float.is-crit {
		color: #ffe14d;
		font-size: 24px;
	}
	.float.is-heal {
		color: #8dffb4;
	}
	.float.is-break {
		color: #ffd1f0;
		font-size: 19px;
	}
	.float.is-good,
	.float.is-bad {
		top: 54%;
		color: #bff3ff;
		font-size: 12.5px;
		-webkit-text-stroke-width: 3px;
	}
	.float.is-bad {
		color: #ffc0d2;
	}
	.cut {
		position: absolute;
		inset: 18% 0;
		z-index: 8;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 16px;
		overflow: hidden;
		border-block: 4px solid var(--ink);
		background: linear-gradient(100deg, var(--c), #fff3c4 130%);
		animation: cut 0.26s ease-out;
	}
	.cut img {
		height: 150%;
		object-fit: contain;
	}
	.cut b {
		color: #fff;
		font-size: clamp(24px, 8cqw, 42px);
		font-weight: 900;
		-webkit-text-stroke: 7px var(--ink);
		paint-order: stroke fill;
	}
	.hud {
		padding: 8px 8px calc(8px + env(safe-area-inset-bottom));
		border-top: 3px solid var(--ink);
		background: var(--cream);
	}
	.party {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 6px;
	}
	.mate {
		display: flex;
		align-items: center;
		gap: 5px;
		min-width: 0;
		padding: 4px;
		border: 2.5px solid transparent;
		border-radius: 14px;
	}
	.mate.is-now {
		border-color: var(--ink);
		background: #ffeaa8;
	}
	.ult {
		position: relative;
		flex: none;
		width: 46px;
		height: 46px;
		padding: 4px;
		border: 2.5px solid var(--ink);
		border-radius: 50%;
		background: conic-gradient(var(--c) var(--e), #ded2ec 0);
		cursor: pointer;
	}
	.ult img {
		width: 100%;
		height: 100%;
		border-radius: 50%;
		background: var(--paper);
		object-fit: cover;
	}
	.ult.is-full {
		box-shadow: 0 0 0 3px var(--gold);
	}
	.ult.is-queued {
		box-shadow: 0 0 0 3px var(--mint);
	}
	.ult em {
		position: absolute;
		bottom: -7px;
		left: 50%;
		padding: 0 5px;
		border: 2px solid var(--ink);
		border-radius: 99px;
		background: var(--gold);
		color: var(--ink);
		font-size: 10px;
		font-style: normal;
		font-weight: 900;
		line-height: 1.4;
		white-space: nowrap;
		transform: translateX(-50%);
	}
	.info {
		flex: 1;
		min-width: 0;
		padding: 4px 0;
		border: 0;
		background: none;
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.info .bar {
		width: 100%;
	}
	.info small {
		display: flex;
		align-items: center;
		gap: 4px;
		color: var(--ink);
		font-size: 11.5px;
		font-weight: 800;
	}
	.dots {
		display: flex;
		gap: 2px;
	}
	.dots i {
		width: 7px;
		height: 7px;
		border: 1.5px solid var(--ink);
		border-radius: 50%;
		background: #c9a1ff;
	}
	.dots i.is-good {
		background: #7ce3a8;
	}
	.moves {
		display: grid;
		grid-template-columns: auto 1fr 1fr;
		align-items: stretch;
		gap: 8px;
		min-height: 78px;
		margin-top: 9px;
	}
	.pts {
		display: grid;
		align-content: center;
		justify-items: center;
		gap: 3px;
	}
	.pts i {
		width: 15px;
		height: 9px;
		border: 2px solid var(--ink);
		border-radius: 3px;
		background: #d9cde6;
	}
	.pts i.is-on {
		background: var(--sky);
	}
	.pts small {
		font-size: 10px;
	}
	.move {
		display: grid;
		align-content: center;
		justify-items: start;
		gap: 1px;
		min-width: 0;
		padding: 6px 11px;
		text-align: left;
	}
	.move b {
		font-size: 15px;
		line-height: 1.3;
	}
	.move em {
		margin-left: 6px;
		font-size: 11px;
		font-style: normal;
		font-weight: 800;
		opacity: 0.72;
		white-space: nowrap;
	}
	.move small {
		display: -webkit-box;
		overflow: hidden;
		color: inherit;
		font-size: 11.5px;
		font-weight: 650;
		line-height: 1.35;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 3;
	}
	.idle {
		grid-column: 2 / -1;
		align-self: center;
		margin: 0;
		font-weight: 800;
		text-align: center;
	}
	.read p {
		text-align: left;
	}
	.read .on {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}
	/* wider than high: ours to the left, the others to the right */
	@container (min-aspect-ratio: 13 / 10) {
		.side {
			position: absolute;
			bottom: 8px;
			width: 49%;
			height: 72%;
		}
		.mates {
			left: 6px;
		}
		.foes {
			right: 6px;
			height: 84%;
			padding-top: 0;
		}
		.art {
			max-height: 58cqh;
		}
		.is-boss .art {
			max-height: 66cqh;
		}
		.unit {
			flex-basis: 156px;
		}
		.unit.is-elite {
			flex-basis: 190px;
		}
		.unit.is-boss {
			flex-basis: 300px;
		}
		.mates .is-acting {
			transform: translateX(26px) scale(1.06);
		}
		.foes .is-acting {
			transform: translateX(-26px) scale(1.06);
		}
	}
	@media (max-width: 420px) {
		.line li:nth-child(n + 6) {
			display: none;
		}
		.mate {
			flex-direction: column;
			gap: 2px;
			padding: 3px 2px;
		}
		.info {
			width: 100%;
			padding: 4px 3px 0;
		}
		.move {
			padding: 5px 8px;
		}
		.move b {
			font-size: 13.5px;
		}
		.move small {
			font-size: 11px;
		}
	}
	@keyframes struck {
		30% {
			transform: translateX(-7px) rotate(-3deg);
			filter: brightness(2.2);
		}
		70% {
			transform: translateX(6px);
		}
	}
	@keyframes float {
		0% {
			opacity: 0;
			transform: translate(-50%, 12px) scale(0.6);
		}
		18% {
			opacity: 1;
			transform: translate(-50%, -4px) scale(1.15);
		}
		75% {
			opacity: 1;
			transform: translate(-50%, -24px);
		}
		100% {
			opacity: 0;
			transform: translate(-50%, -34px);
		}
	}
	@keyframes cut {
		from {
			opacity: 0;
			transform: translateX(-12%);
		}
	}
	.brk-tag {
		display: inline-block;
		margin-left: 4px;
		padding: 0 5px;
		border: 1.5px solid var(--ink);
		border-radius: 999px;
		font-size: 10px;
		font-weight: 900;
		text-decoration: none;
		vertical-align: 1px;
	}
	.brk-tag.is-break {
		background: #ff6b57;
		color: #fff;
	}
	.brk-tag.is-weak {
		background: #fff2a6;
		color: var(--ink);
	}
	@media (prefers-reduced-motion: reduce) {
		.unit,
		.bar i {
			transition: none;
		}
		.is-struck .art,
		.float,
		.cut {
			animation: none;
		}
		.float {
			transform: translate(-50%, -14px);
		}
	}
</style>
