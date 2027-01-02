<script lang="ts">
	import { createEventDispatcher, onDestroy, onMount } from 'svelte';
	import { artUrl, fitCanvas } from './art';
	import { crew } from './orbit';
	import { buzz, play } from './sfx';
	import Errand from './Errand.svelte';
	import ErrandButton from './ErrandButton.svelte';
	import { change, earn } from './save';
	import { clockText, holdClose, resting, taskNews } from './ui';
	import { bosses, chapters, chipOf, lordOf, skyArt, mutators, pilots, WEAPON_MAX, weaponOf } from './voyage-data';
	import { draw, lensFor, loadSprites, type Sprites } from './voyage-draw';
	import {
		BOSS_AT,
		choose,
		closeChest,
		MAGNET_CD,
		pulseMagnet,
		reroll,
		settle,
		start,
		step,
		ult,
		weaponName,
		type Choice,
		type Run,
		type Setup
	} from './voyage-engine';
	import { completesVoyageSynergy, voyageContractOf } from './voyage-synergy';

	export let setup: Setup;
	export let bonus = 0;
	export let initialRun: Run | null = null;

	const here = setup.mode === 'chapter' ? chapters[setup.chapter] : undefined;
	const lordName = (i: number) => (here ? lordOf(here) : bosses[i]).name;
	const dispatch = createEventDispatcher<{ end: ReturnType<typeof settle> & { run: Run }; again: void; leave: void }>();

	let canvas: HTMLCanvasElement;
	let run: Run = initialRun ?? start(setup);
	let sprites: Sprites | null = null;
	let paused = false;
	let autoUlt = false;
	let why = '';
	let result: (ReturnType<typeof settle> & { run: Run }) | null = null;
	let frame = 0;
	let stick: { id: number; x: number; y: number; dx: number; dy: number } | null = null;
	let warn = '';
	let warnLeft = 0;

	/** what the panel shows, refreshed ten times a second */
	const read = () => ({
		state: run.state,
		t: run.t,
		hp: Math.max(0, run.hp),
		max: run.maxHp,
		level: run.level,
		xp: Math.min(1, run.xp / run.need),
		kills: run.kills,
		coins: run.coins,
		combo: run.combo,
		charge: run.charge,
		magnetCd: run.magnetCd,
		gems: run.gems.filter((g) => g.kind !== 'chest').length,
		boss: run.boss ? { name: lordName(run.boss.boss), hp: Math.max(0, run.boss.hp / run.boss.max) } : null,
		gear: Object.entries(run.gear),
		chips: Object.entries(run.chips),
		synergies: run.synergies,
		choices: run.choices,
		loot: run.loot,
		rerolls: run.rerolls
	});
	$: activeContract = setup.mode === 'daily' ? null : voyageContractOf(setup.contract);
	let hud = read();

	const keys = new Set<string>();
	const WAYS: Record<string, [number, number]> = {
		KeyW: [0, -1], ArrowUp: [0, -1], KeyS: [0, 1], ArrowDown: [0, 1],
		KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0]
	};

	function moveOf() {
		if (stick) return { x: stick.dx, y: stick.dy };
		let x = 0;
		let y = 0;
		for (const key of keys) {
			x += WAYS[key][0];
			y += WAYS[key][1];
		}
		const d = Math.hypot(x, y) || 1;
		return { x: x / d, y: y / d };
	}

	/** a 真事卡 once the ship is back: one for each flight, for a part more of what it brought */
	let errand = false;
	let thanked = false;
	$: thanks = result ? Math.max(20, Math.round(result.coins * 0.15)) : 0;
	function thank() {
		if (thanked) return;
		thanked = true;
		change((s) => earn(s, thanks));
	}
	function finish() {
		if (result) return;
		result = { ...settle(run, bonus), run };
		holdClose.set(null);
		dispatch('end', result);
	}

	const pause = (reason = '') => {
		if (result) return;
		paused = true;
		why = reason;
	};

	function giveUp() {
		paused = false;
		run.state = 'dead';
		finish();
	}

	function pressUlt() {
		if (paused || !ult(run)) return;
		buzz([20, 30, 50]);
		say(pilots[setup.pilot].ult);
		hud = read();
	}
	function pressMagnet() {
		if (paused || run.state !== 'play') return;
		const pulled = pulseMagnet(run);
		if (!pulled) {
			play('no');
			return;
		}
		buzz([15, 25]);
		say(`吸星 ×${pulled}`);
		hud = read();
	}
	function say(text: string) {
		warn = text;
		warnLeft = 1.8;
	}

	function pickOne(i: number) {
		if (!hud.choices[i]) return;
		choose(run, i);
		play('snap');
		hud = read();
	}

	function onKey(e: KeyboardEvent) {
		if (result || $resting) return;
		if (hud.state === 'pick' && /^Digit[1-4]$/.test(e.code)) return pickOne(Number(e.code.slice(5)) - 1);
		if (e.code === 'KeyP') paused = !paused;
		else if (e.code === 'Space' && hud.state === 'play' && !paused) {
			e.preventDefault();
			if (!e.repeat) pressUlt();
		} else if ((e.code === 'KeyM' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') && hud.state === 'play' && !paused) {
			e.preventDefault();
			if (!e.repeat) pressMagnet();
		} else if (WAYS[e.code]) {
			if (hud.state === 'play' && !paused) e.preventDefault();
			keys.add(e.code);
		}
	}

	const REACH = 48;
	function down(e: PointerEvent) {
		if (stick || paused) return;
		canvas.setPointerCapture(e.pointerId);
		const box = canvas.getBoundingClientRect();
		stick = { id: e.pointerId, x: e.clientX - box.left, y: e.clientY - box.top, dx: 0, dy: 0 };
	}
	function drag(e: PointerEvent) {
		if (!stick || stick.id !== e.pointerId) return;
		const box = canvas.getBoundingClientRect();
		const x = e.clientX - box.left - stick.x;
		const y = e.clientY - box.top - stick.y;
		const d = Math.hypot(x, y);
		const k = Math.max(d, REACH);
		// the base follows a thumb that wanders off
		const over = Math.max(0, d - REACH * 1.5);
		stick = { ...stick, x: stick.x + (d ? (x / d) * over : 0), y: stick.y + (d ? (y / d) * over : 0), dx: x / k, dy: y / k };
	}
	const up = (e: PointerEvent) => {
		if (stick?.id === e.pointerId) stick = null;
	};

	onMount(() => {
		holdClose.set(() => pause());
		const ctx = canvas.getContext('2d', { alpha: false });
		let last = performance.now();
		let rest = 0;
		let shown = 0;
		let limit = 2;
		let slow = 0;
		const loop = (now: number) => {
			frame = requestAnimationFrame(loop);
			const real = Math.min(0.1, (now - last) / 1000);
			last = now;
			if (!ctx || !sprites || $resting) return;
			// a device that cannot keep up gets fewer pixels, not fewer frames
			slow = real > 0.024 ? slow + 1 : Math.max(0, slow - 0.5);
			if (slow > 50 && limit > 1) {
				limit = limit > 1.5 ? 1.5 : 1;
				slow = 0;
			}
			if (!paused && !result) {
				// the last blow on a boss is worth a slow second
				rest += real * (run.endIn > 0.7 ? 0.3 : 1);
				const move = moveOf();
				for (let i = 0; rest >= 1 / 60 && i < 4; i++) {
					rest -= 1 / 60;
					step(run, 1 / 60, move);
				}
				if (rest > 1 / 30) rest = 0;
				if (autoUlt && run.state === 'play' && run.charge >= 1) pressUlt();
				warnLeft -= real;
			}
			for (const sound of run.sounds) {
				play(sound, sound === 'gem' ? 1 + Math.min(0.6, run.combo * 0.012) : 1);
				if (sound === 'hurt') buzz(45);
				else if (sound === 'boss') {
					say(run.boss ? `${lordName(run.boss.boss)} 来了` : '');
					buzz([80, 60, 120]);
				}
			}
			run.sounds.length = 0;
			const size = fitCanvas(canvas, limit);
			const lens = lensFor(size.w, size.h, size.dpr);
			run.view = { w: size.w / 2 / lens.zoom, h: size.h / 2 / lens.zoom };
			draw(ctx, run, sprites, lens, now / 1000);
			if (now - shown > 100 || run.state !== hud.state) {
				shown = now;
				hud = read();
				if (run.state !== 'play') stick = null;
				if (run.state === 'won' || run.state === 'dead') finish();
			}
		};
		const sky = here ? skyArt(here) : `space-${setup.seed % 4}`;
		void loadSprites(setup.pilot, sky, here?.skin).then((got) => {
			sprites = got;
			last = performance.now();
			frame = requestAnimationFrame(loop);
		});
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
		holdClose.set(null);
	});

	const iconOf = (c: Choice) => artUrl(`icon-${c.kind === 'heal' ? 'heart' : c.kind === 'coins' ? 'coin' : c.id}`);
	const titleOf = (c: Choice) =>
		c.kind === 'weapon' ? weaponOf(c.id).name : c.kind === 'evolve' ? weaponOf(c.id).evolved : c.kind === 'chip' ? chipOf(c.id).name : c.kind === 'heal' ? '修一修船' : '一袋星币';
	const noteOf = (c: Choice) => {
		if (c.kind === 'evolve') return weaponOf(c.id).evolvedNote;
		if (c.kind === 'weapon') return c.level === 1 ? weaponOf(c.id).note : weaponOf(c.id).ups[c.level - 2];
		if (c.kind === 'chip') return chipOf(c.id).note;
		return c.kind === 'heal' ? '回复四成生命' : '+25 星币';
	};
	/** "goes with X", when X is already in hand */
	const pairOf = (c: Choice) => {
		if (c.kind === 'weapon') return `满级 + ${chipOf(weaponOf(c.id).with).name} 可进化`;
		if (c.kind !== 'chip') return '';
		const gun = (Object.keys(run.gear) as Array<keyof typeof run.gear>).find((id) => weaponOf(id).with === c.id);
		return gun && run.gear[gun]! <= WEAPON_MAX ? `能让「${weaponOf(gun).name}」进化` : '';
	};
	const synergyHintOf = (c: Choice) => (c.kind === 'weapon' ? completesVoyageSynergy(run.gear, c.id) : null);
	const gearText = (r: Run) =>
		(Object.keys(r.gear) as Array<keyof typeof r.gear>).map((id) => weaponName(id, r.gear[id] ?? 0)).join('、');
	const bossIn = (t: number) => Math.max(0, BOSS_AT - t);
</script>

<svelte:window on:keydown={onKey} on:keyup={(e) => keys.delete(e.code)} on:blur={() => { keys.clear(); if (!paused) pause(); }} />

<div class="fly" class:is-low={hud.hp < hud.max * 0.3 && hud.state === 'play'}>
	<canvas bind:this={canvas} on:pointerdown={down} on:pointermove={drag} on:pointerup={up} on:pointercancel={up}></canvas>
	{#if !sprites}<div class="g-wait load"><img src={artUrl(`ship-${setup.pilot}`)} alt="" /><span>点火中…</span></div>{/if}

	<div class="top">
		<div class="xp"><i style:transform={`scaleX(${hud.xp})`}></i><b>Lv.{hud.level}</b></div>
		<div class="line">
			<div class="life"><i style:transform={`scaleX(${hud.hp / hud.max})`}></i><b>{Math.ceil(hud.hp)} / {hud.max}</b></div>
			<b class="time">{clockText(hud.t)}</b>
			<span class="num">✕ {hud.kills}</span>
			<button
				type="button"
				class="auto-ult"
				class:is-on={autoUlt}
				aria-pressed={autoUlt}
				data-halo-voyage-autoult
				on:click={() => {
					autoUlt = !autoUlt;
					play('tap');
					if (autoUlt && run.state === 'play' && !paused && run.charge >= 1) pressUlt();
				}}
			>
				{autoUlt ? '自动大招:开' : '自动大招'}
			</button>
			<button type="button" class="g-round" aria-label="暂停" on:click={() => pause()}>
				<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 5v10M13 5v10" /></svg>
			</button>
		</div>
		{#if hud.boss}
			<div class="boss"><b>{hud.boss.name}</b><div class="g-bar"><i style:width={`${hud.boss.hp * 100}%`}></i></div></div>
		{:else if setup.mode !== 'endless' && hud.t > 20 && hud.t < BOSS_AT}
			<small class="soon">首领还有 {clockText(bossIn(hud.t))}</small>
		{/if}
		<div class="bag">
			{#each hud.gear as [id, lv] (id)}<span class:is-top={lv > WEAPON_MAX}><img src={artUrl(`icon-${id}`)} alt={id} /><i>{lv > WEAPON_MAX ? '★' : lv}</i></span>{/each}
			{#each hud.chips as [id, lv] (id)}<span class="is-chip"><img src={artUrl(`icon-${id}`)} alt={id} /><i>{lv}</i></span>{/each}
		</div>
		{#if hud.synergies.length || activeContract}
			<div class="syn-row" data-halo-voyage-synergies>
				{#if activeContract}<span class="syn-badge is-con">{activeContract.name}</span>{/if}
				{#each hud.synergies as s (s.id)}<span class="syn-badge" style:--syn={s.color}>✦ {s.name}</span>{/each}
			</div>
		{/if}
	</div>
	{#if warnLeft > 0 && warn}{#key warn}<div class="shout">{warn}</div>{/key}{/if}
	{#if hud.combo >= 30}<div class="combo">{hud.combo}<small>连击</small></div>{/if}

	<button
		type="button"
		class="magnet"
		class:is-ready={hud.state === 'play' && hud.magnetCd <= 0 && hud.gems > 0}
		disabled={hud.state !== 'play' || hud.magnetCd > 0 || hud.gems === 0}
		aria-label="吸星脉冲：全图吸取经验与星币"
		data-halo-voyage-magnet
		on:click={pressMagnet}
	>
		<i style:transform={`scaleY(${Math.min(1, hud.magnetCd / MAGNET_CD)})`}></i>
		<b>{hud.magnetCd > 0 ? `${Math.ceil(hud.magnetCd)}s` : '吸星'}</b>
	</button>
	<button type="button" class="ult" class:is-ready={hud.charge >= 1} disabled={hud.charge < 1} aria-label={`大招：${pilots[setup.pilot].ult}`} on:click={pressUlt}>
		<img src={artUrl(`face-${setup.pilot}`)} alt="" />
		<i style:transform={`scaleY(${1 - hud.charge})`}></i>
		<b>{hud.charge >= 1 ? '大招' : `${Math.floor(hud.charge * 100)}%`}</b>
	</button>
	{#if stick}<div class="stick" style:left={`${stick.x}px`} style:top={`${stick.y}px`}><i style:transform={`translate(${stick.dx * 34}px, ${stick.dy * 34}px)`}></i></div>{/if}

	{#if hud.state === 'pick' && !paused}
		<div class="g-veil">
			<div class="picks">
				<h3>升到 {hud.level} 级，挑一个</h3>
				<div class="cards">
					{#each hud.choices as c, i}
						{@const syn = synergyHintOf(c)}
						<button type="button" class="card is-{c.kind}" on:click={() => pickOne(i)}>
							<img src={iconOf(c)} alt="" />
							<span>
								<b>{titleOf(c)}</b>
								{#if c.kind === 'evolve'}<em>进化</em>{:else if c.level === 1}<em class="is-new">新</em>{/if}
								<small>{noteOf(c)}</small>
								{#if syn}<small class="syn-tip" data-halo-voyage-pick-syn={syn.id}>✦ 凑成共鸣「{syn.name}」：{syn.note}</small>{/if}
								{#if pairOf(c)}<small class="pair">{pairOf(c)}</small>{/if}
								{#if c.level && c.kind !== 'evolve'}
									<span class="pips" aria-label={`第 ${c.level} 级`}>{#each [1, 2, 3, 4, 5] as n}<i class:is-on={n <= c.level}></i>{/each}</span>
								{/if}
							</span>
						</button>
					{/each}
				</div>
				{#if hud.rerolls > 0}
					<button type="button" class="g-btn is-small" on:click={() => { reroll(run); play('tap'); hud = read(); }}>
						<img src={artUrl('icon-mix')} alt="" />换一批（{hud.rerolls}）
					</button>
				{/if}
			</div>
		</div>
	{:else if hud.state === 'chest' && !paused}
		<div class="g-veil">
			<div class="g-sheet">
				<img class="prize" src={artUrl('icon-chest-open')} alt="" />
				<h3>{hud.loot.length > 1 ? '三连宝箱！' : '开到了'}</h3>
				{#each hud.loot as c}
					<div class="found is-{c.kind}"><img src={iconOf(c)} alt="" /><span><b>{titleOf(c)}</b><small>{noteOf(c)}</small></span></div>
				{/each}
				<div class="g-acts">
					<!-- svelte-ignore a11y-autofocus -->
					<button type="button" class="g-btn is-gold" autofocus on:click={() => { closeChest(run); hud = read(); }}>装上继续</button>
				</div>
			</div>
		</div>
	{:else if paused}
		<div class="g-veil">
			<div class="g-sheet">
				<h3>{why || '先停一下'}</h3>
				<p>{clockText(hud.t)} · 击落 {hud.kills} · {hud.coins} 星币</p>
				{#if setup.mutators.length}<p>{setup.mutators.map((id) => mutators.find((m) => m.id === id)?.note).join('；')}</p>{/if}
				{#if hud.synergies.length}<p>{hud.synergies.map((s) => `✦ ${s.name}（${s.note}）`).join('；')}</p>{/if}
				<p><small>按住画面任意处拖动来开船，武器自动开火；电脑用 WASD 或方向键，空格放大招，M / Shift 吸星。</small></p>
				<div class="g-acts">
					<button type="button" class="g-btn is-mint" on:click={() => (paused = false)}>继续飞</button>
					<button type="button" class="g-btn" on:click={giveUp}>撤退结算</button>
				</div>
			</div>
		</div>
	{/if}

	{#if errand}<Errand boon={`这一趟多领 ${thanks} 星币`} back="回来" on:done={thank} on:close={() => (errand = false)} />{/if}
	{#if result}
		<div class="g-veil">
			<div class="g-sheet end">
				<img class="girl" src={artUrl(`pilot-${setup.pilot}`)} alt={crew[setup.pilot].name} />
				<div>
					<h3>{result.won ? '打赢了！' : setup.mode === 'endless' ? '飞到这里了' : '下次再来'}</h3>
					{#if setup.mode === 'chapter'}
						<div class="stars" aria-label={`${result.stars} 星`}>{#each [1, 2, 3] as n}<i class:is-on={result.stars >= n} style:--n={n}>★</i>{/each}</div>
						<small>通关 · 剩一半以上生命 · 击落 {chapters[setup.chapter].kills}</small>
					{:else}
						<p class="score">{result.score.toLocaleString('en-US')} 分</p>
					{/if}
					<p>坚持 {clockText(result.run.t)} · 击落 {result.run.kills} · Lv.{result.run.level}</p>
					<p class="gain"><img src={artUrl('icon-coin')} alt="星币" />+{result.coins}{#if bonus > 0}<small>含加成 {Math.round(bonus * 100)}%</small>{/if}</p>
					<p class="gear">{gearText(result.run)}</p>
				</div>
				<div class="g-acts">
					<button type="button" class="g-btn is-gold" on:click={() => dispatch('again')}>再来一局</button>
					<button type="button" class="g-btn" on:click={() => dispatch('leave')}>回机库</button>
					{#if !thanked}<ErrandButton boon={`多领 ${thanks} 星币`} onOpen={() => (errand = true)} />{/if}
				</div>
			</div>
		</div>
	{/if}
</div>

<style>
	.fly {
		position: relative;
		flex: 1;
		min-height: 0;
		overflow: hidden;
		background: #1b1040;
	}
	canvas {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		touch-action: none;
		cursor: crosshair;
	}
	.fly.is-low::after {
		content: '';
		position: absolute;
		inset: 0;
		box-shadow: inset 0 0 70px 14px rgba(239, 68, 68, 0.75);
		pointer-events: none;
	}
	.load {
		position: absolute;
		inset: 0;
		color: #fff;
	}
	.top {
		position: absolute;
		inset: 8px 10px auto;
		display: grid;
		gap: 6px;
		pointer-events: none;
	}
	.top > * {
		min-width: 0;
	}
	.syn-row {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.syn-badge {
		padding: 1px 7px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: color-mix(in srgb, var(--syn, #ffc83d) 40%, #fffdf8);
		color: var(--ink);
		font-size: 11px;
		font-weight: 900;
	}
	.syn-badge.is-con {
		background: #dff3ff;
	}
	.syn-tip {
		display: block;
		color: #6b21a8;
		font-weight: 850;
	}
	.xp,
	.life {
		position: relative;
		overflow: hidden;
		border: 3px solid var(--ink);
		border-radius: 999px;
		background: rgba(42, 20, 64, 0.75);
	}
	.xp {
		height: 18px;
	}
	.xp i,
	.life i {
		position: absolute;
		inset: 0;
		background: linear-gradient(180deg, #7ff0ff, #2fb8f0);
		transform-origin: 0 50%;
	}
	.xp b,
	.life b {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		color: #fff;
		font-size: 11px;
		font-weight: 900;
		line-height: 1;
		text-shadow: 0 1px 0 var(--ink), 1px 0 0 var(--ink), -1px 0 0 var(--ink), 0 -1px 0 var(--ink);
	}
	.line {
		display: flex;
		align-items: center;
		gap: 10px;
		color: #fff;
		font-weight: 900;
		text-shadow: 0 2px 0 var(--ink), 1px 0 0 var(--ink), -1px 0 0 var(--ink);
	}
	.life {
		flex: 1;
		max-width: 260px;
		height: 22px;
	}
	.life i {
		background: linear-gradient(180deg, #ff9fb0, #f2476a);
	}
	.time {
		margin-left: auto;
		font-size: 20px;
		font-variant-numeric: tabular-nums;
	}
	.num {
		min-width: 58px;
		font-variant-numeric: tabular-nums;
	}
	.line .g-round,
	.auto-ult {
		pointer-events: auto;
	}
	.auto-ult {
		padding: 4px 9px;
		border: 2.5px solid var(--ink);
		border-radius: 999px;
		background: rgba(255, 250, 238, 0.92);
		color: var(--ink);
		font-size: 11.5px;
		font-weight: 900;
		text-shadow: none;
		white-space: nowrap;
		cursor: pointer;
	}
	.auto-ult.is-on {
		background: #ffe27a;
	}
	.boss {
		color: #fff;
		text-align: center;
		text-shadow: 0 2px 0 var(--ink);
	}
	.boss .g-bar {
		height: 16px;
	}
	.boss i {
		background: linear-gradient(180deg, #ffb05c, #e8332a);
	}
	.soon {
		justify-self: center;
		padding: 0 10px;
		border-radius: 999px;
		background: rgba(42, 20, 64, 0.6);
		color: #fff !important;
	}
	.bag {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.bag span {
		position: relative;
		width: 32px;
		height: 32px;
		border: 2px solid var(--ink);
		border-radius: 10px;
		background: #ffe9c2;
	}
	.bag span.is-chip {
		background: #dcefff;
	}
	.bag span.is-top {
		background: var(--gold);
	}
	.bag img {
		width: 100%;
		height: 100%;
	}
	.bag i {
		position: absolute;
		right: -4px;
		bottom: -5px;
		min-width: 15px;
		border-radius: 8px;
		background: var(--ink);
		color: #fff;
		font-size: 10px;
		font-style: normal;
		font-weight: 900;
		text-align: center;
	}
	.shout {
		position: absolute;
		top: 30%;
		left: 0;
		right: 0;
		color: #ffe27a;
		font-size: 34px;
		font-weight: 900;
		text-align: center;
		text-shadow: 0 3px 0 var(--ink), 2px 0 0 var(--ink), -2px 0 0 var(--ink), 0 -2px 0 var(--ink);
		pointer-events: none;
		animation: g-pop 0.3s cubic-bezier(0.2, 1.6, 0.4, 1);
	}
	.combo {
		position: absolute;
		right: 14px;
		top: 168px;
		color: #fff;
		font-size: 26px;
		font-weight: 900;
		line-height: 1;
		text-align: right;
		text-shadow: 0 2px 0 var(--ink), 1px 0 0 var(--ink), -1px 0 0 var(--ink);
		pointer-events: none;
	}
	.combo small {
		display: block;
		color: #ffe27a !important;
	}
	.magnet {
		position: absolute;
		right: 112px;
		bottom: max(24px, env(safe-area-inset-bottom));
		width: 64px;
		height: 64px;
		padding: 0;
		overflow: hidden;
		border: 3.5px solid var(--ink);
		border-radius: 50%;
		background: linear-gradient(180deg, #b8f6ff, #38bdf8);
		color: #fff;
		cursor: pointer;
	}
	.magnet:disabled {
		opacity: 0.62;
		cursor: default;
	}
	.magnet.is-ready {
		border-color: #aef4ff;
		box-shadow: 0 0 0 3px var(--ink);
	}
	.magnet i {
		position: absolute;
		inset: 0;
		background: rgba(42, 20, 64, 0.68);
		transform-origin: 50% 0;
	}
	.magnet b {
		position: relative;
		z-index: 1;
		font-size: 14px;
		font-weight: 900;
		text-shadow: 0 2px 0 var(--ink), 1px 0 0 var(--ink), -1px 0 0 var(--ink);
	}
	.ult {
		position: absolute;
		right: 16px;
		bottom: max(20px, env(safe-area-inset-bottom));
		width: 84px;
		height: 84px;
		padding: 0;
		overflow: hidden;
		border: 4px solid var(--ink);
		border-radius: 50%;
		background: var(--paper);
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
		background: rgba(42, 20, 64, 0.72);
		transform-origin: 50% 0;
	}
	.ult b {
		position: absolute;
		inset: auto 0 6px;
		color: #fff;
		font-size: 15px;
		font-weight: 900;
		text-shadow: 0 2px 0 var(--ink), 1px 0 0 var(--ink), -1px 0 0 var(--ink);
	}
	.ult.is-ready {
		border-color: #ffe27a;
		box-shadow: 0 0 0 4px var(--ink);
		animation: beat 0.7s ease-in-out infinite alternate;
	}
	@keyframes beat {
		to {
			transform: scale(1.1);
		}
	}
	.stick {
		position: absolute;
		width: 96px;
		height: 96px;
		margin: -48px 0 0 -48px;
		border: 3px solid rgba(255, 255, 255, 0.55);
		border-radius: 50%;
		background: rgba(255, 255, 255, 0.14);
		pointer-events: none;
	}
	.stick i {
		position: absolute;
		inset: 24px;
		border-radius: 50%;
		background: rgba(255, 255, 255, 0.8);
	}
	.picks {
		width: min(760px, 100%);
		margin: auto;
		color: #fff;
		text-align: center;
	}
	.picks h3 {
		margin: 0 0 12px;
		font-size: 24px;
		font-weight: 900;
		text-shadow: 0 3px 0 var(--ink);
	}
	.cards {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
		gap: 12px;
		margin-bottom: 14px;
	}
	.card {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
		padding: 14px 10px;
		border: 4px solid var(--ink);
		border-radius: 22px;
		background: #fff1d9;
		box-shadow: 0 6px 0 var(--ink);
		color: var(--ink);
		cursor: pointer;
		animation: g-pop 0.25s cubic-bezier(0.2, 1.5, 0.4, 1) backwards;
	}
	.card:nth-child(2) {
		animation-delay: 0.05s;
	}
	.card:nth-child(3) {
		animation-delay: 0.1s;
	}
	.card.is-chip {
		background: #dcefff;
	}
	.card.is-evolve {
		background: var(--gold);
	}
	.card > img {
		width: 76px;
	}
	.card b {
		font-size: 17px;
		font-weight: 900;
	}
	.card em {
		margin-left: 4px;
		padding: 0 7px;
		border-radius: 999px;
		background: var(--ink);
		color: #ffe27a;
		font-size: 11px;
		font-style: normal;
		font-weight: 900;
	}
	.card em.is-new {
		background: var(--coral);
		color: #fff;
	}
	.card small {
		display: block;
		font-size: 13px;
	}
	.card small.pair {
		color: #b4460f;
		font-size: 11.5px;
	}
	.pips {
		display: flex;
		justify-content: center;
		gap: 4px;
		margin-top: 6px;
	}
	.pips i {
		width: 14px;
		height: 8px;
		border: 2px solid var(--ink);
		border-radius: 4px;
	}
	.pips i.is-on {
		background: var(--coral);
	}
	@media (max-width: 560px) {
		.line {
			gap: 6px;
		}
		.time {
			font-size: 16px;
		}
		.num {
			min-width: 44px;
			font-size: 13px;
		}
		.auto-ult {
			padding: 3px 7px;
			font-size: 10.5px;
		}
		.magnet {
			right: 104px;
			width: 56px;
			height: 56px;
		}
		.cards {
			grid-template-columns: 1fr;
			gap: 9px;
		}
		.card {
			flex-direction: row;
			padding: 9px 12px;
			text-align: left;
		}
		.card > img {
			width: 58px;
		}
		.pips {
			justify-content: flex-start;
		}
	}
	.prize {
		width: 130px;
		margin: -54px auto 0;
		display: block;
	}
	.found {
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
	.found.is-evolve {
		background: var(--gold);
	}
	.found img {
		width: 50px;
	}
	.found small {
		display: block;
	}
	.end .girl {
		height: 170px;
		margin: -76px auto 0;
		display: block;
	}
	.stars i {
		color: #d8cbe6;
		font-size: 42px;
		font-style: normal;
		line-height: 1;
		-webkit-text-stroke: 2px var(--ink);
	}
	.stars i.is-on {
		color: var(--gold);
		animation: g-pop 0.4s cubic-bezier(0.2, 1.8, 0.4, 1) backwards;
		animation-delay: calc(var(--n) * 0.18s);
		display: inline-block;
	}
	.score {
		font-size: 28px;
		font-weight: 900;
	}
	.gain {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		font-size: 20px;
		font-weight: 900;
	}
	.gain img {
		width: 30px;
	}
	.gear {
		color: var(--soft);
		font-size: 12.5px;
	}
	@media (prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse) {
		.ult.is-ready {
			animation: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.shout,
		.card,
		.stars i.is-on {
			animation: none;
		}
	}
</style>
