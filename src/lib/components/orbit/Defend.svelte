<script lang="ts">
	// One round of 塔防: the board, the bar of turrets, and what is said about both.
	import { createEventDispatcher, onDestroy, onMount } from 'svelte';
	import { artUrl, fitCanvas } from './art';
	import { crew } from './orbit';
	import { keepRound, save } from './save';
	import { buzz, play } from './sfx';
	import { chips, COLS, foeName, foeRows, GOLD_FOE, LEVEL_MOST, maps, ROWS, skills, towerOf, towers, traitNames, type ChipId, type TowerId } from './tower-data';
	import { boardFor, drawRound, type Look } from './tower-draw';
	import { callWave, canMerge, choose, costOf, extraOffer, merge, mergeBestPair, mergePairsCount, mergePartnerOf, place, refund, rerollOffer, sell, setTarget, settle, shift, skill, start, step, type Round, type Setup, type Tower } from './tower-engine';
	import { activeTowerSynergies, nextTargetMode, targetModeName, targetModeOf, towerSupportOf } from './tower-synergy';
	import Errand from './Errand.svelte';
	import { errandsFor, nests, stock, stocked } from './errands';
	import { offPlays } from './off';
	import { bosses } from './voyage-data';
	import { holdClose, resting, taskNews } from './ui';

	export let setup: Setup;
	export let bonus = 0;
	export let open: TowerId[];
	/** a round put away earlier */
	export let kept: Round | null = null;

	const dispatch = createEventDispatcher<{ end: ReturnType<typeof settle> & { round: Round }; again: void; leave: void }>();

	let canvas: HTMLCanvasElement;
	let round: Round = kept ?? start(setup);
	let look: Look = { holding: '', hover: null, picked: null, drag: null };
	let paused = !!kept;
	let why = kept ? '上次打到这里' : '';
	let fast = false;
	let autoWave = false;
	let result: (ReturnType<typeof settle> & { round: Round }) | null = null;
	let frame = 0;
	let warn = '';
	let warnLeft = 0;
	let press: { x: number; y: number; tower: Tower | null; moved: boolean } | null = null;

	const read = () => ({
		energy: Math.floor(round.energy),
		core: round.core,
		wave: round.wave,
		wait: Math.max(0, Math.ceil(round.wait)),
		calling: !round.queue.length && (!round.setup.waves || round.wave < round.setup.waves),
		early: round.wave ? Math.round(Math.max(0, round.wait) * 2) : 0,
		charge: round.charge,
		kills: round.kills,
		coming: [...new Set(round.queue.map((s) => (s.boss >= 0 ? -1 - s.boss : s.k)))],
		foes: round.foes.length,
		offer: round.offer ?? null,
		rerolls: round.rerolls ?? 0,
		synergies: activeTowerSynergies(round.towers),
		chips: chips.filter((c) => round.chips?.[c.id]).map((c) => ({ ...c, n: round.chips?.[c.id] ?? 0 })),
		costs: Object.fromEntries(towers.map((t) => [t.id, costOf(round, t.id)])) as Record<TowerId, number>,
		mergePairs: mergePairsCount(round)
	});
	$: activeSupport = towerSupportOf(setup.support);
	let hud = read();

	function finish() {
		if (result) return;
		result = { ...settle(round, bonus), round };
		holdClose.set(null);
		keepRound('tower', null);
		dispatch('end', result);
	}
	function pause(reason = '') {
		if (result) return;
		paused = true;
		why = reason;
		put();
	}
	const put = () => keepRound('tower', round.state === 'play' && round.wave ? { ...round, marks: [], sounds: [] } : null);
	function giveUp() {
		round.state = 'lost';
		paused = false;
		finish();
	}
	const say = (text: string) => {
		warn = text;
		warnLeft = 1.6;
	};
	/** a 真事卡 between two waves, once for every chip; what it brings is one chip more */
	let errand = false;
	let owed = false;
	let extra = false;
	function take(id: ChipId) {
		if (choose(round, id)) {
			buzz(25);
			if (!round.offer && !extra && !$offPlays.has('errand') && errandsFor($save, $stock).length) errand = true;
			if (!round.offer) extra = false;
		}
		hud = read();
	}
	/** one mended meanwhile is gone from the map; a new one waits for the next round */
	$: if ($stocked && $nests.length < (round.setup.nests ?? 0)) round.setup.nests = $nests.length;
	function errandOver() {
		errand = false;
		if (owed) {
			extraOffer(round);
			extra = !!round.offer;
		}
		owed = false;
		hud = read();
	}
	function cycleTarget() {
		if (!picked) return;
		const next = nextTargetMode(picked.k, picked.target);
		setTarget(picked, next);
		play('tap', 1.12);
		say(`集火：${targetModeName(picked.k, next)}`);
		look = look;
		hud = read();
	}
	function rerollChips() {
		if (!rerollOffer(round)) return play('no');
		play('snap');
		hud = read();
	}
	function mergePicked() {
		if (!picked) return;
		const partner = mergePartnerOf(round, picked);
		if (!partner || !merge(round, partner, picked)) return play('no');
		buzz(25);
		say(`${towerOf(picked.k).name} 升到 ${picked.lv} 级！`);
		look = look;
		hud = read();
	}
	function fastMerge() {
		const upgraded = mergeBestPair(round);
		if (!upgraded) return play('no');
		buzz(25);
		look = { ...look, holding: '', picked: upgraded };
		say(`${towerOf(upgraded.k).name} 合成到 ${upgraded.lv} 级！`);
		hud = read();
	}
	function hold(id: TowerId) {
		if (hud.energy < hud.costs[id]) {
			play('no');
			return say('能量不够');
		}
		look = { ...look, holding: look.holding === id ? '' : id, picked: null };
		play('tap');
	}
	function useSkill() {
		if (!skill(round)) return;
		say(skills[setup.pilot].name);
		buzz([20, 40, 60]);
	}

	const cellAt = (e: PointerEvent) => {
		const box = canvas.getBoundingClientRect();
		const b = boardFor(box.width, box.height);
		return { x: (e.clientX - box.left - b.x) / b.cell, y: (e.clientY - box.top - b.y) / b.cell };
	};
	const towerAt = (x: number, y: number) => round.towers.find((t) => t.x === Math.floor(x) && t.y === Math.floor(y)) ?? null;
	const inside = (p: { x: number; y: number }) => p.x >= 0 && p.y >= 0 && p.x < COLS && p.y < ROWS;

	function down(e: PointerEvent) {
		if (result) return;
		canvas.setPointerCapture?.(e.pointerId);
		const p = cellAt(e);
		press = { ...p, tower: look.holding ? null : towerAt(p.x, p.y), moved: false };
		if (look.holding) look.hover = { x: Math.floor(p.x), y: Math.floor(p.y) };
	}
	function move(e: PointerEvent) {
		const p = cellAt(e);
		look.hover = look.holding && inside(p) ? { x: Math.floor(p.x), y: Math.floor(p.y) } : null;
		if (!press?.tower) return;
		if (!press.moved && Math.hypot(p.x - press.x, p.y - press.y) < 0.35) return;
		press.moved = true;
		look.drag = { tower: press.tower, ...p };
	}
	function up(e: PointerEvent) {
		const p = cellAt(e);
		const was = press;
		press = null;
		const drag = look.drag;
		look.drag = null;
		if (!was || !inside(p)) return;
		const [x, y] = [Math.floor(p.x), Math.floor(p.y)];
		if (drag) {
			const on = towerAt(p.x, p.y);
			if (on && on !== drag.tower) {
				if (merge(round, drag.tower, on)) {
					buzz(25);
					look.picked = on;
				} else {
					play('no');
					say(on.lv >= LEVEL_MOST ? '已经满级了' : '要同一种、同一级');
				}
			} else if (!on && !shift(round, drag.tower, x, y)) play('no');
		} else if (look.holding) {
			if (place(round, look.holding, x, y)) {
				if (round.energy < costOf(round, look.holding)) look.holding = '';
			} else {
				play('no');
				const on = towerAt(p.x, p.y);
				if (on) look = { ...look, holding: '', picked: on };
			}
		} else {
			const on = towerAt(p.x, p.y);
			if (on && look.picked && canMerge(look.picked, on)) {
				merge(round, look.picked, on);
				buzz(25);
				look.picked = on;
			} else {
				look.picked = on === look.picked ? null : on;
				if (on) play('tap');
			}
		}
		hud = read();
		look = look;
	}
	function onKey(e: KeyboardEvent) {
		if (result || errand || $resting) return;
		if (e.code === 'KeyP') paused ? (paused = false) : pause();
		else if (/^Digit[1-6]$/.test(e.code)) {
			const one = towers[Number(e.code.slice(5)) - 1];
			if (open.includes(one.id)) hold(one.id);
		} else if (e.code === 'Space' && !paused) {
			e.preventDefault();
			if (!e.repeat) useSkill();
		}
	}

	onMount(() => {
		holdClose.set(() => pause());
		const ctx = canvas.getContext('2d', { alpha: false });
		let last = performance.now();
		let rest = 0;
		let shown = 0;
		const loop = (now: number) => {
			frame = requestAnimationFrame(loop);
			const real = Math.min(0.1, (now - last) / 1000);
			last = now;
			if ($resting) return;
			if (!paused && !result && !errand) {
				rest += real * (fast ? 2 : 1);
				for (let i = 0; rest >= 1 / 60 && i < 8; i++) {
					rest -= 1 / 60;
					step(round, 1 / 60);
				}
				if (rest > 0.05) rest = 0;
				warnLeft -= real;
				if (
					autoWave &&
					round.wave > 0 &&
					round.state === 'play' &&
					!round.offer &&
					!round.queue.length &&
					(!round.setup.waves || round.wave < round.setup.waves)
				) {
					callWave(round);
				}
			}
			for (const sound of round.sounds) {
				play(sound);
				if (sound === 'hurt') buzz(40);
				if (sound === 'boss') {
					const b = round.queue.find((s) => s.boss >= 0);
					if (b) say(`${bosses[b.boss].name}来了`);
				}
			}
			round.sounds.length = 0;
			if (now - shown > 120 || round.state !== 'play') {
				shown = now;
				hud = read();
				if (round.state !== 'play') finish();
			}
			if (ctx) drawRound(ctx, round, look, fitCanvas(canvas, 2), now / 1000);
		};
		frame = requestAnimationFrame(loop);
		const hide = () => document.hidden && pause();
		document.addEventListener('visibilitychange', hide);
		return () => document.removeEventListener('visibilitychange', hide);
	});
	let news = $taskNews;
	$: if ($taskNews !== news) {
		news = $taskNews;
		pause('AI 交报告了，先停在这里');
	}
	onDestroy(() => {
		cancelAnimationFrame(frame);
		if (!result) put();
		holdClose.set(null);
	});

	const traitsOf = (list: number[]) =>
		list.map((k) => (k < 0 ? { art: `boss-${-1 - k}`, text: bosses[-1 - k].name } : { art: `foe-${k}`, text: foeName(k) + (k === GOLD_FOE.k ? `：${traitNames.gold}` : foeRows.find((f) => f.k === k)?.trait ? `：${traitNames[foeRows.find((f) => f.k === k)?.trait ?? 'rush']}` : '') }));
	$: picked = look.picked && round.towers.includes(look.picked) ? look.picked : null;
	$: pickedPartner = (hud, picked ? mergePartnerOf(round, picked) : null);
</script>

<svelte:window on:keydown={onKey} on:blur={() => paused || pause()} />

<div class="defend">
	<div class="line">
		<span class="g-money"><img src={artUrl('icon-battery')} alt="能量" />{hud.energy}</span>
		<span class="g-money core" class:is-low={hud.core < 7}><img src={artUrl('icon-heart')} alt="核心" />{hud.core}</span>
		<b>第 {hud.wave}{setup.waves ? ` / ${setup.waves}` : ''} 波</b>
		{#if round.setup.nests}<span class="g-tag" title="上次没跑成的定时任务，修好就没了" data-halo-nests={round.setup.nests}>虫巢 {round.setup.nests}</span>{/if}
		<div class="foes">{#each traitsOf(hud.coming) as f}<img src={artUrl(f.art)} alt={f.text} title={f.text} />{/each}</div>
		<button
			type="button"
			class="g-btn is-small"
			class:is-mint={autoWave}
			aria-pressed={autoWave}
			data-halo-tower-autowave
			title="上一波出怪完毕后自动叫下一波并领取提前奖励"
			on:click={() => { autoWave = !autoWave; play('tap'); }}
		>
			{autoWave ? '自动叫波:开' : '自动叫波'}
		</button>
		<button type="button" class="g-btn is-small" aria-pressed={fast} on:click={() => { fast = !fast; play('tap'); }}>{fast ? '两倍速' : '一倍速'}</button>
		<button type="button" class="g-round" aria-label="暂停" on:click={() => pause()}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 5v10M13 5v10" /></svg></button>
	</div>
	{#if hud.synergies.length || activeSupport}
		<div class="syn-strip" data-halo-tower-synergies>
			{#if activeSupport}
				<span class="syn-pill is-sup" title={activeSupport.note}>真活 · {activeSupport.name}</span>
			{/if}
			{#each hud.synergies as s (s.id)}
				<span class="syn-pill" style:--syn={s.color} title={`${s.need}：${s.note}`}>{s.name}</span>
			{/each}
		</div>
	{/if}
	<div class="field">
		<canvas bind:this={canvas} aria-label="防线" on:pointerdown={down} on:pointermove={move} on:pointerup={up} on:pointercancel={() => { press = null; look.drag = null; }} on:pointerleave={() => (look.hover = null)}></canvas>
		{#if warnLeft > 0 && warn}{#key warn}<div class="shout" role="status">{warn}</div>{/key}{/if}
	</div>
	<div class="bar">
		{#if picked}
			{@const k = towerOf(picked.k)}
			<div class="about">
				<img src={artUrl(`tower-${picked.k}`)} alt="" />
				<div>
					<b>{k.name} · {picked.lv} 级</b>
					<small>{picked.lv >= LEVEL_MOST ? `${k.ups.join('，')}。已经满级` : `拖到另一座 ${picked.lv} 级${k.name}上合成，伤害翻倍${picked.lv < 3 ? `；3 级：${k.ups[0]}` : `；5 级：${k.ups[1]}`}`}</small>
				</div>
				{#if pickedPartner}
					<button type="button" class="g-btn is-small is-gold" data-halo-tower-merge-one on:click={mergePicked}>
						合成 → {picked.lv + 1} 级
					</button>
				{/if}
				{#if picked.k !== 'frost'}
					<button type="button" class="g-btn is-small is-sky" data-halo-tower-target={targetModeOf(picked.k, picked.target)} on:click={cycleTarget}>
						集火：{targetModeName(picked.k, picked.target)}
					</button>
				{/if}
				<button type="button" class="g-btn is-small" on:click={() => { if (picked) sell(round, picked); look.picked = null; hud = read(); }}>拆掉 +{refund(picked, round)}</button>
			</div>
		{:else}
			<div class="shop">
				{#each towers as t, i (t.id)}
					{@const locked = !open.includes(t.id)}
					<button type="button" class:is-on={look.holding === t.id} class:is-poor={hud.energy < hud.costs[t.id]} disabled={locked} title={locked ? `战役通过第 ${t.after} 关后解锁` : t.note} on:click={() => hold(t.id)}>
						<img src={artUrl(`tower-${t.id}`)} alt="" /><b>{t.name}</b><span>{locked ? `第 ${t.after} 关后` : hud.costs[t.id]}</span><i>{i + 1}</i>
					</button>
				{/each}
			</div>
		{/if}
		<div class="acts">
			{#if !picked && hud.mergePairs > 0}
				<button type="button" class="g-btn is-small is-gold" data-halo-tower-merge-fast on:click={fastMerge}>
					快合 ({hud.mergePairs})
				</button>
			{/if}
			<button type="button" class="ult" class:is-ready={hud.charge >= 1} disabled={hud.charge < 1} title={skills[setup.pilot].note} aria-label={`技能：${skills[setup.pilot].name}`} on:click={useSkill}>
				<img src={artUrl(`face-${setup.pilot}`)} alt="" /><i style:transform={`scaleY(${1 - hud.charge})`}></i><b>{hud.charge >= 1 ? '技能' : `${Math.floor(hud.charge * 100)}%`}</b>
			</button>
			<button type="button" class="g-btn is-small is-coral" disabled={!hud.calling} on:click={() => { callWave(round); hud = read(); }}>
				{!hud.wave ? '开始' : hud.calling ? `下一波 +${hud.early}` : '来了'}
			</button>
		</div>
	</div>

	{#if errand}
		<Errand boon="多挑一枚芯片" back="接着守" on:done={() => (owed = true)} on:close={errandOver} />
	{:else if result}
		<div class="g-veil">
			<div class="g-sheet">
				<img class="girl" src={artUrl(`pilot-${setup.pilot}`)} alt={crew[setup.pilot].name} />
				<h3>{result.won ? '守住了！' : setup.mode === 'endless' ? `守了 ${result.waves} 波` : '核心失守'}</h3>
				{#if setup.mode === 'campaign'}<p class="stars" aria-label={`${result.stars} 星`}>{#each [1, 2, 3] as n}<i class:is-on={result.stars >= n}>★</i>{/each}</p><small>守住 · 核心剩一半 · 核心一点没掉</small>{/if}
				<p>击退 {round.kills} 只 · 合成 {round.merges} 次</p>
				<p class="gain"><img src={artUrl('icon-coin')} alt="星币" />+{result.coins}</p>
				<div class="g-acts">
					<button type="button" class="g-btn is-gold" on:click={() => dispatch('again')}>再来一局</button>
					<button type="button" class="g-btn" on:click={() => dispatch('leave')}>回防御中心</button>
				</div>
			</div>
		</div>
	{:else if hud.offer && !paused}
		<div class="g-veil">
			<div class="g-sheet" data-halo-tower-chips>
				<h3>又守住三波，挑一枚芯片</h3>
				<div class="picks">
					{#each hud.offer as id (id)}
						{@const c = chips.find((one) => one.id === id)}
						{#if c}
							<button type="button" on:click={() => take(id)}>
								<img src={artUrl(c.art)} alt="" />
								<span><b>{c.name}{round.chips?.[id] ? ` · 第 ${(round.chips[id] ?? 0) + 1} 枚` : ''}</b><small>{c.note}</small></span>
							</button>
						{/if}
					{/each}
				</div>
				<small>这一局一直有效，同一种最多三枚</small>
				{#if hud.rerolls > 0}
					<div class="g-acts">
						<button type="button" class="g-btn is-small is-sky" data-halo-tower-reroll on:click={rerollChips}>
							<img src={artUrl('icon-mix')} alt="" />换一批芯片（剩 {hud.rerolls}）
						</button>
					</div>
				{/if}
			</div>
		</div>
	{:else if paused}
		<div class="g-veil">
			<div class="g-sheet">
				<h3>{why || '先停一下'}</h3>
				<p>{maps[round.setup.map].name} · 第 {round.wave} 波 · 核心 {round.core}</p>
				{#if hud.chips.length}<p class="have">{#each hud.chips as c (c.id)}<span class="g-tag" title={c.note}>{c.name}{c.n > 1 ? ` ×${c.n}` : ''}</span>{/each}</p>{/if}
				{#if hud.synergies.length}<p class="have">{#each hud.synergies as s (s.id)}<span class="g-tag" title={s.note}>协同 · {s.name}</span>{/each}</p>{/if}
				<p><small>选炮塔、点空地放下；把两座同种同级的拖到一起就升级。放空格键用技能。离开也没关系，这一局会留着。</small></p>
				<div class="g-acts">
					<button type="button" class="g-btn is-mint" on:click={() => (paused = false)}>继续守</button>
					<button type="button" class="g-btn" on:click={() => dispatch('leave')}>先离开</button>
					<button type="button" class="g-btn" on:click={giveUp}>放弃结算</button>
				</div>
			</div>
		</div>
	{/if}
</div>

<style>
	.defend {
		position: relative;
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		background: #1b1040;
	}
	.line {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 7px 10px;
		background: rgba(42, 20, 64, 0.85);
		color: #fff;
	}
	.line b {
		white-space: nowrap;
	}
	.line .g-money {
		color: var(--ink);
	}
	.syn-strip {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		padding: 4px 10px;
		background: rgba(27, 16, 64, 0.9);
		border-top: 1px solid rgba(255, 255, 255, 0.12);
	}
	.syn-pill {
		padding: 1px 8px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: color-mix(in srgb, var(--syn, #ffc83d) 36%, #fffdf8);
		color: var(--ink);
		font-size: 11px;
		font-weight: 850;
		white-space: nowrap;
	}
	.syn-pill.is-sup {
		background: #dff3ff;
	}
	.core.is-low {
		background: #ffb3a8;
	}
	.foes {
		display: flex;
		flex: 1;
		min-width: 0;
		overflow: hidden;
	}
	.foes img {
		width: 28px;
		height: 28px;
		object-fit: contain;
	}
	.field {
		position: relative;
		flex: 1;
		min-height: 0;
	}
	canvas {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		touch-action: none;
		cursor: pointer;
	}
	.shout {
		position: absolute;
		top: 18%;
		left: 50%;
		width: max-content;
		padding: 6px 22px;
		border: 3px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		font-size: 18px;
		font-weight: 900;
		transform: translateX(-50%);
		pointer-events: none;
	}
	.bar {
		display: flex;
		align-items: stretch;
		gap: 10px;
		padding: 8px 10px 14px;
		border-top: 3px solid var(--ink);
		background: var(--cream);
	}
	.shop {
		display: grid;
		flex: 1;
		grid-template-columns: repeat(6, minmax(0, 1fr));
		gap: 6px;
		min-width: 0;
	}
	.shop button {
		position: relative;
		display: grid;
		justify-items: center;
		padding: 3px 2px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		color: var(--ink);
		cursor: pointer;
	}
	.shop button.is-on {
		background: #ffe08a;
	}
	.shop button.is-poor {
		opacity: 0.62;
	}
	.shop button:disabled {
		filter: grayscale(1);
		opacity: 0.5;
	}
	.shop img {
		width: 46px;
		height: 46px;
	}
	.shop b {
		font-size: 12px;
		line-height: 1.2;
	}
	.shop span {
		font-size: 12px;
		font-weight: 900;
	}
	.shop i {
		display: none;
	}
	@media (hover: hover) and (min-width: 900px) {
		.shop i {
			position: absolute;
			top: 2px;
			left: 7px;
			display: block;
			color: var(--soft);
			font-size: 11px;
			font-style: normal;
			font-weight: 800;
		}
	}
	.about {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 10px;
		min-width: 0;
	}
	.about img {
		width: 62px;
	}
	.about div {
		flex: 1;
		min-width: 0;
	}
	.about small {
		display: block;
		line-height: 1.35;
	}
	.acts {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.ult {
		position: relative;
		width: 58px;
		height: 58px;
		padding: 0;
		overflow: hidden;
		border: 3px solid var(--ink);
		border-radius: 50%;
		background: none;
		cursor: pointer;
	}
	.ult img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.ult i {
		position: absolute;
		inset: 0;
		background: rgba(42, 20, 64, 0.68);
		transform-origin: 0 0;
	}
	.ult b {
		position: absolute;
		inset: auto 0 3px;
		color: #fff;
		font-size: 12px;
		text-shadow: 0 1px 0 var(--ink), 1px 0 0 var(--ink), -1px 0 0 var(--ink);
	}
	.ult.is-ready {
		box-shadow: 0 0 0 4px var(--gold);
	}
	.picks {
		display: grid;
		gap: 9px;
		margin: 12px 0 10px;
	}
	.picks button {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 9px 12px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: var(--paper);
		box-shadow: 0 4px 0 var(--ink);
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.picks button:active {
		box-shadow: 0 1px 0 var(--ink);
		transform: translateY(3px);
	}
	.picks img {
		width: 50px;
		height: 50px;
		object-fit: contain;
	}
	.picks small {
		display: block;
		line-height: 1.35;
	}
	.have {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 5px;
	}
	.girl {
		height: 150px;
		margin-top: -60px;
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
	.gain {
		display: flex;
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
		.line {
			gap: 5px;
			padding: 6px;
		}
		.foes img {
			width: 22px;
			height: 22px;
		}
		.bar {
			flex-direction: column;
			gap: 7px;
			padding: 7px 7px 12px;
		}
		.shop img {
			width: 38px;
			height: 38px;
		}
		.acts {
			justify-content: space-between;
		}
		.acts .g-btn {
			flex: 1;
		}
		.ult {
			width: 48px;
			height: 48px;
		}
	}
</style>
