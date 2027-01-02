<script lang="ts">
	// 小队演武: hire, place, and watch them fight. Drag, or tap one and then the place.
	import { onDestroy, onMount } from 'svelte';
	import { hermesBackgroundRuns } from '$lib/stores';
	import { artUrl, fitCanvas, INK } from './art';
	import { levelOf } from './base-data';
	import { pic } from './base-draw';
	import { roster } from './crew-live';
	import { squadLiveOf } from './live-boosts';
	import { masterBonus } from './mastery';
	import { loadTotals, totals } from './records';
	import { add, addToday, atLeast, change, earn, keepRound, keptRound, num, own, prefer, save } from './save';
	import { buzz, play } from './sfx';
	import { BENCH, bondBonus, bondLevel, BOND_STEPS, COLS, jobs, LEVEL_MAX, LIVES, members, pals, rankOf, ranks, REROLL, ROUNDS, ROWS, runes, starterToolOf, TOOL_SLOTS, toolOf, XP_COST, xpFor, type RuneId, type SquadToolId } from './squad-data';
	import { advance, at, bagFull, bondsOf, dismiss, enemiesOf, equip, fightReportOf, fill, goOn, hire, newGame, onBoard, payOf, put, reroll, roomOf, shopHintOf, startFight, stepFight, study, takeRune, unequip, worth, type Bond, type Fight, type FightReportRow, type Fighter, type Game, type Unit } from './squad-engine';
	import { loadToday, todayCounts } from './today';
	import { holdClose, resting, taskNews } from './ui';
	import { foeName } from './tower-data';
	import { bosses } from './voyage-data';
	import Arena from './Arena.svelte';
	import { KIND_NAME, verdictOf, type Kind } from './arena';

	let quiz = false;
	const kinds = Object.keys(KIND_NAME) as Kind[];
	$: verdicts = kinds.flatMap((kind) => {
		const found = verdictOf($save, kind);
		return found ? [`${KIND_NAME[kind]}多半挑 ${found.name}`] : [];
	});

	let canvas: HTMLCanvasElement;
	let g: Game | null = null;
	let kept: Game | null = keptRound<Game>('squad');
	let fight: Fight | null = null;
	let picked: Unit | null = null;
	let shown: number | null = null;
	let bond: Bond | null = null;
	let drag: { unit: Unit; x: number; y: number; sx: number; sy: number; moved: boolean } | null = null;
	let fast = false;
	let paused = false;
	let told: { won: boolean; gold: number; drop?: SquadToolId | null; report?: FightReportRow[] } | null = null;
	let showReport = true;
	let ended: { won: boolean; coins: number; wins: number } | null = null;
	/** selected index into g.bag waiting to be equipped onto a tapped unit */
	let holdingTool = -1;
	let note = '';
	let noteTimer: ReturnType<typeof setTimeout>;
	let frame = 0;
	let endIn = 0;

	$: foes = g ? enemiesOf(g.round, g.seed, g.rank ?? 1) : [];
	$: bonds = g ? bondsOf(onBoard(g)) : [];
	$: count = g ? onBoard(g).length : 0;
	$: best = num($save, 'sq.best');
	$: album = members.map((_, i) => num($save, `sq.m.${i}`));
	$: arena = levelOf($save, 'arena');
	$: won = members.map((_, i) => num($save, `sq.x.${i}`));
	$: liveSquad = squadLiveOf($roster, $totals.teams ?? 0);
	$: starterTool = starterToolOf({
		asks: $todayCounts.ask,
		tasks: $todayCounts.task,
		runningTasks: $hermesBackgroundRuns.length,
		discussions: $todayCounts.discuss,
		papers: $todayCounts.paper,
		draws: ($todayCounts.draw ?? 0) + ($todayCounts.redraw ?? 0)
	});
	// fifteen rounds won before there were ranks are the first of them
	$: beaten = Math.min(ranks.length, Math.max(num($save, 'sq.rank'), best >= ROUNDS ? 1 : 0));
	$: rank = Math.max(1, Math.min(beaten + 1, ranks.length, Number($save.pref['sq.rank'] ?? beaten + 1)));

	const tell = (text: string) => {
		note = text;
		clearTimeout(noteTimer);
		noteTimer = setTimeout(() => (note = ''), 2200);
	};
	const keep = () => keepRound('squad', g && !g.over ? g : null);
	function begin(old: Game | null = null) {
		g = old ?? newGame((Date.now() ^ (Math.random() * 1e9)) >>> 0, rank, liveSquad.startGold, starterTool?.id ?? null);
		kept = null;
		ended = told = null;
		picked = null;
		holdingTool = -1;
		fight = null;
		keep();
		play('ult');
	}

	// ---- between rounds ----
	function buyOne(i: number) {
		if (!g || fight) return;
		const got = hire(g, i);
		if (!got.ok) {
			tell(g.shop[i] >= 0 && g.gold < members[g.shop[i]].cost ? '金币不够' : '候补席满了');
			return play('no');
		}
		play(got.made ? 'match' : 'snap');
		if (got.made) {
			const { who, star } = got.made;
			tell(`${members[who].name}升到 ${star} 星！`);
			buzz(30);
			change((s) => atLeast(s, `sq.m.${who}`, star));
			if (star === 3) change((s) => own(s, `squad.${who}`));
		}
		g = g;
		keep();
	}
	function act(what: 'roll' | 'study' | 'lock' | 'fill') {
		if (!g || fight) return;
		if (what === 'roll') play(reroll(g) ? 'tap' : 'no');
		else if (what === 'study') play(study(g) ? 'gem' : 'no');
		else if (what === 'lock') {
			g.locked = !g.locked;
			play('tap');
		} else {
			fill(g);
			play('snap');
		}
		g = g;
		keep();
	}
	function fire(u: Unit) {
		if (!g || fight) return;
		const hadTools = u.tools?.length ?? 0;
		tell(`送走${members[u.who].name}，+${worth(u)} 金币${hadTools ? '（装备已退回工具箱）' : ''}`);
		dismiss(g, u);
		picked = null;
		holdingTool = -1;
		g = g;
		play('coin');
		keep();
	}
	function fitTool(u: Unit, bagIdx: number) {
		if (!g || fight) return;
		const tid = g.bag?.[bagIdx];
		if (!tid) return;
		if (!equip(g, u, bagIdx)) {
			tell(`${members[u.who].name} 已经带满 ${TOOL_SLOTS} 件装备了`);
			return play('no');
		}
		holdingTool = -1;
		tell(`${members[u.who].name} 装上了「${toolOf(tid).name}」`);
		play('match');
		g = g;
		keep();
	}
	function stripTool(u: Unit, slotIdx: number) {
		if (!g || fight) return;
		const tid = u.tools?.[slotIdx];
		if (!tid) return;
		if (!unequip(g, u, slotIdx)) {
			if (bagFull(g)) tell(`工具箱满了（${g.bag?.length} 件），先给别人装上一件`);
			return play('no');
		}
		tell(`已卸下「${toolOf(tid).name}」放回工具箱`);
		play('tap', 0.9);
		g = g;
		keep();
	}
	function pickBagTool(i: number) {
		if (!g || fight) return;
		if (picked && (picked.tools?.length ?? 0) < TOOL_SLOTS) {
			fitTool(picked, i);
			return;
		}
		holdingTool = holdingTool === i ? -1 : i;
		play('tap');
		if (holdingTool >= 0 && g.bag?.[holdingTool]) {
			tell(`已拿「${toolOf(g.bag[holdingTool]).name}」，点一名队员装上`);
		}
	}
	function rune(id: RuneId) {
		if (!g || !takeRune(g, id)) return;
		play('level');
		buzz(25);
		g = g;
		keep();
	}
	function battle() {
		if (!g || fight || g.offer) return;
		if (!count) fill(g);
		if (!onBoard(g).length) {
			tell('先请一个人上场');
			return play('no');
		}
		picked = null;
		told = null;
		fight = startFight(onBoard(g), foes, g.seed + g.round, g.runes, won, liveSquad.palBonus);
		endIn = 1.1;
		paused = false;
		holdClose.set(() => (paused = true));
		play(g.round % 5 === 0 ? 'boss' : 'bite');
	}
	function conclude() {
		if (!g || !fight) return;
		const victory = fight.over === 1;
		const before = g.gold;
		const boss = g.round % 5 === 0;
		const team = [...new Set(onBoard(g).map((u) => u.who))];
		const beat = g.round === ROUNDS && !g.endless ? (g.rank ?? 1) : 0;
		const report = fightReportOf(fight);
		const drop = advance(g, victory);
		told = { won: victory, gold: g.gold - before, drop, report };
		showReport = true;
		change((s) => {
			addToday(s, 'bout');
			if (g?.over === 'won' && beat) atLeast(s, 'sq.rank', beat);
			if (victory) {
				for (const who of team) add(s, `sq.x.${who}`);
				add(s, 'sq.wins');
				addToday(s, 'boutwin');
				if (boss) add(s, 'sq.boss');
			}
		});
		fight = null;
		holdClose.set(null);
		if (g.over) finish();
		g = g;
		keep();
	}
	function finish() {
		if (!g) return;
		const coins = Math.round(payOf(g) * (1 + arena * 0.05 + masterBonus($save, 'squad') + liveSquad.coinBonus));
		ended = { won: g.over === 'won', coins, wins: g.wins };
		const wins = g.wins;
		change((s) => {
			earn(s, coins);
			add(s, 'sq.games');
			atLeast(s, 'sq.best', wins);
		});
		play(ended.won ? 'win' : 'lose');
	}
	function carryOn() {
		if (!g) return;
		goOn(g);
		ended = null;
		g = g;
		keep();
	}
	/** End a kept round where it stands, for what it is worth. */
	function quit(old: Game) {
		begin(old);
		if (!g) return;
		g.over = 'lost';
		finish();
		keep();
	}
	const away = () => {
		keep();
		g = null;
		ended = null;
		kept = keptRound<Game>('squad');
	};

	// ---- the board ----
	interface Box { cell: number; x: number; y: number; bench: number; benchY: number; benchX: number }
	const boxFor = (w: number, h: number): Box => {
		const cell = Math.min(w / (COLS + 0.4), h / (ROWS * 2 + 1.45));
		const bench = Math.min((w - 8) / BENCH, cell * 1.02);
		return { cell, x: (w - cell * COLS) / 2, y: cell * 0.12, bench, benchX: (w - bench * BENCH) / 2, benchY: cell * (ROWS * 2 + 0.32) };
	};
	function spotAt(e: PointerEvent) {
		const box = canvas.getBoundingClientRect();
		const b = boxFor(box.width, box.height);
		const px = e.clientX - box.left;
		const py = e.clientY - box.top;
		if (py >= b.benchY) return { px, py, x: Math.floor((px - b.benchX) / b.bench), y: -1 };
		return { px, py, x: Math.floor((px - b.x) / b.cell), y: Math.floor((py - b.y) / b.cell) - ROWS };
	}
	function down(e: PointerEvent) {
		if (!g || fight || ended) return;
		canvas.setPointerCapture?.(e.pointerId);
		const s = spotAt(e);
		const unit = s.y >= -1 ? at(g, s.x, s.y) : undefined;
		if (unit) drag = { unit, x: s.px, y: s.py, sx: s.px, sy: s.py, moved: false };
		else if (s.y < -1) {
			const foe = foes.find((f) => f.x === s.x && ROWS - 1 - f.y === s.y + ROWS);
			if (foe) tell(`${foe.boss ? bosses[foe.k].name : foeName(foe.k)}：生命 ${Math.round(foe.hp)}，伤害 ${Math.round(foe.hurt)}`);
		}
	}
	function move(e: PointerEvent) {
		if (!drag) return;
		const s = spotAt(e);
		if (!drag.moved && Math.hypot(s.px - drag.sx, s.py - drag.sy) < 9) return;
		drag = { ...drag, x: s.px, y: s.py, moved: true };
	}
	function up(e: PointerEvent) {
		if (!g || fight || ended) return void (drag = null);
		const s = spotAt(e);
		const was = drag;
		drag = null;
		const place = (u: Unit) => {
			if (s.y < -1 || !g || !put(g, u, s.x, s.y)) {
				if (g && s.y >= 0 && u.y < 0) tell(`现在最多上场 ${roomOf(g)} 个，升级能多带`);
				return play('no');
			}
			play('snap');
			picked = null;
		};
		if (was?.moved) place(was.unit);
		else if (was) {
			if (holdingTool >= 0 && g.bag?.[holdingTool]) fitTool(was.unit, holdingTool);
			else if (picked && picked !== was.unit) place(picked);
			else {
				picked = picked === was.unit ? null : was.unit;
				play('tap');
			}
		} else if (picked && s.y >= -1) place(picked);
		g = g;
		keep();
	}

	function portrait(ctx: CanvasRenderingContext2D, art: string, x: number, y: number, h: number, how: { star?: number; tools?: number; flip?: boolean; flash?: number; dim?: boolean } = {}) {
		const img = pic(art);
		ctx.fillStyle = 'rgba(42,20,64,0.3)';
		ctx.beginPath();
		ctx.ellipse(x, y, h * 0.3, h * 0.1, 0, 0, 7);
		ctx.fill();
		if (img) {
			const k = h / Math.max(img.height, img.width * 0.9);
			ctx.save();
			ctx.translate(x, y);
			if (how.flip) ctx.scale(-1, 1);
			if (how.dim) ctx.globalAlpha *= 0.4;
			if (how.flash) ctx.filter = 'brightness(1.8)';
			ctx.drawImage(img, (-img.width * k) / 2, -img.height * k, img.width * k, img.height * k);
			ctx.restore();
		}
		for (let i = 0; i < (how.star ?? 0); i++) {
			ctx.font = `900 ${h * 0.2}px system-ui`;
			ctx.textAlign = 'center';
			ctx.lineWidth = h * 0.05;
			ctx.strokeStyle = INK;
			const sx = x + (i - ((how.star ?? 1) - 1) / 2) * h * 0.2;
			ctx.strokeText('★', sx, y + h * 0.13);
			ctx.fillStyle = how.star === 3 ? '#ff8ac0' : '#ffd25e';
			ctx.fillText('★', sx, y + h * 0.13);
		}
		for (let i = 0; i < (how.tools ?? 0); i++) {
			const rx = x + h * 0.28;
			const ry = y - h * (0.28 + i * 0.22);
			ctx.beginPath();
			ctx.arc(rx, ry, Math.max(3.5, h * 0.08), 0, 7);
			ctx.fillStyle = '#46d39a';
			ctx.fill();
			ctx.lineWidth = 1.6;
			ctx.strokeStyle = INK;
			ctx.stroke();
		}
	}
	function paint(ctx: CanvasRenderingContext2D, size: { w: number; h: number; dpr: number }, time: number) {
		if (!g) return;
		const b = boxFor(size.w, size.h);
		ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
		const sky = pic(`space-${Math.ceil(g.round / 5) % 4}`);
		if (sky) {
			const s = Math.max(size.w, size.h);
			ctx.drawImage(sky, (size.w - s) / 2, (size.h - s) / 2, s, s);
		} else {
			ctx.fillStyle = '#2b1c66';
			ctx.fillRect(0, 0, size.w, size.h);
		}
		for (let y = 0; y < ROWS * 2; y++) for (let x = 0; x < COLS; x++) {
			ctx.beginPath();
			ctx.roundRect(b.x + x * b.cell + 2, b.y + y * b.cell + 2, b.cell - 4, b.cell - 4, b.cell * 0.16);
			ctx.fillStyle = y < ROWS ? ((x + y) % 2 ? 'rgba(255,170,165,0.42)' : 'rgba(255,190,180,0.52)') : (x + y) % 2 ? 'rgba(170,225,255,0.5)' : 'rgba(205,240,255,0.62)';
			ctx.fill();
		}
		for (let i = 0; i < BENCH; i++) {
			ctx.beginPath();
			ctx.roundRect(b.benchX + i * b.bench + 2, b.benchY, b.bench - 4, b.cell * 1.02, 10);
			ctx.fillStyle = 'rgba(255,248,230,0.3)';
			ctx.fill();
		}
		const foot = (u: Unit) => (u.y < 0 ? { x: b.benchX + (u.x + 0.5) * b.bench, y: b.benchY + b.cell * 0.86, h: Math.min(b.cell * 0.88, b.bench * 1.12) } : { x: b.x + (u.x + 0.5) * b.cell, y: b.y + (ROWS + u.y + 0.86) * b.cell, h: b.cell * 0.92 });
		if (fight) {
			for (const u of fight.all.filter((o) => !o.dead).sort((p, q) => p.y - q.y)) fighter(ctx, u, b, time);
			for (const x of fight.fx) effect(ctx, x, b);
		} else {
			for (const f of foes) {
				const [x, y] = [b.x + (f.x + 0.5) * b.cell, b.y + (ROWS - 1 - f.y + 0.88) * b.cell];
				portrait(ctx, f.boss ? `boss-${f.k}` : `foe-${f.k}`, x, y, b.cell * (f.boss ? 1.25 : 0.72));
			}
			if (picked) {
				const p = foot(picked);
				ctx.beginPath();
				ctx.arc(p.x, p.y - p.h * 0.4, p.h * 0.58, 0, 7);
				ctx.fillStyle = 'rgba(255,200,61,0.55)';
				ctx.fill();
			}
			for (const u of [...g.units].sort((p, q) => p.y - q.y)) {
				if (drag?.moved && drag.unit === u) continue;
				const p = foot(u);
				portrait(ctx, `squad-${u.who}`, p.x, p.y - Math.abs(Math.sin(time * 2 + u.id)) * 2, p.h, { star: u.star, tools: u.tools?.length ?? 0 });
			}
			if (drag?.moved) portrait(ctx, `squad-${drag.unit.who}`, drag.x, drag.y + b.cell * 0.35, b.cell * 1.02, { star: drag.unit.star, tools: drag.unit.tools?.length ?? 0 });
		}
		ctx.setTransform(1, 0, 0, 1, 0, 0);
	}
	function fighter(ctx: CanvasRenderingContext2D, u: Fighter, b: Box, time: number) {
		const aim = fight?.all.find((o) => o.id === u.aim);
		const push = u.lunge > 0 && aim ? Math.sin((u.lunge / 0.18) * Math.PI) * 0.22 : 0;
		const d = aim ? Math.hypot(aim.x - u.x, aim.y - u.y) || 1 : 1;
		const x = b.x + (u.x + (aim ? ((aim.x - u.x) / d) * push : 0)) * b.cell;
		const y = b.y + (u.y + 0.36 + (aim ? ((aim.y - u.y) / d) * push : 0)) * b.cell;
		const h = b.cell * (u.boss ? 1.3 : u.side ? 0.72 : 0.9);
		if (u.might > 0 || u.haste > 0 || u.spikes > 0) {
			ctx.beginPath();
			ctx.ellipse(x, y, h * 0.42, h * 0.17, 0, 0, 7);
			ctx.strokeStyle = u.spikes > 0 ? '#ff7a6a' : u.might > 0 ? '#ffd25e' : '#7dffc0';
			ctx.lineWidth = 3;
			ctx.stroke();
		}
		portrait(ctx, u.art, x, y - Math.abs(Math.sin(time * 6 + u.id)) * 3, h, { star: u.star, tools: u.toolCount, flash: u.flash, flip: !!aim && aim.x < u.x });
		if (u.shield > 1) {
			ctx.beginPath();
			ctx.arc(x, y - h * 0.42, h * 0.52, 0, 7);
			ctx.strokeStyle = 'rgba(160,205,255,0.9)';
			ctx.lineWidth = 2.5;
			ctx.stroke();
		}
		const w = b.cell * (u.boss ? 1.3 : 0.7);
		const top = y - h - 9;
		ctx.fillStyle = INK;
		ctx.fillRect(x - w / 2 - 2, top - 2, w + 4, u.side ? 9 : 13);
		ctx.fillStyle = u.side ? '#ff6a5c' : '#5fe08c';
		ctx.fillRect(x - w / 2, top, w * Math.max(0, u.hp / u.max), 5);
		if (!u.side) {
			ctx.fillStyle = '#5cc8ff';
			ctx.fillRect(x - w / 2, top + 6, w * Math.min(1, u.mana / u.need), 3);
		}
		if (u.stun > 0 || u.mark > 0) label(ctx, u.stun > 0 ? '定住' : '弱点', x, top - 5, 12, u.stun > 0 ? '#ff9bd0' : '#ff8a7a');
	}
	function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, color: string) {
		ctx.font = `900 ${size}px system-ui`;
		ctx.textAlign = 'center';
		ctx.lineWidth = size * 0.28;
		ctx.lineJoin = 'round';
		ctx.strokeStyle = INK;
		ctx.strokeText(text, x, y);
		ctx.fillStyle = color;
		ctx.fillText(text, x, y);
	}
	function effect(ctx: CanvasRenderingContext2D, f: Fight['fx'][number], b: Box) {
		const k = 1 - f.life / f.max;
		const [x, y] = [b.x + f.x * b.cell, b.y + f.y * b.cell];
		const [tx, ty] = [b.x + f.tx * b.cell, b.y + f.ty * b.cell];
		ctx.globalAlpha = Math.min(1, (f.life / f.max) * 2);
		if (f.kind === 'shot') {
			ctx.beginPath();
			ctx.arc(x + (tx - x) * k, y + (ty - y) * k, 5, 0, 7);
			ctx.fillStyle = f.color;
			ctx.fill();
			ctx.lineWidth = 2;
			ctx.strokeStyle = INK;
			ctx.stroke();
		} else if (f.kind === 'ring' || f.kind === 'heal') {
			ctx.beginPath();
			ctx.arc(x, y, Math.max(1, f.r * b.cell * (0.3 + k * 0.7)), 0, 7);
			ctx.strokeStyle = f.color;
			ctx.lineWidth = 6 * (1 - k) + 1;
			ctx.stroke();
		} else if (f.kind === 'star') {
			const img = pic('icon-comet');
			if (img) ctx.drawImage(img, x - 24, y - 24 - (1 - k) * 120, 48, 48);
		} else if (f.kind === 'hit') {
			const img = pic('icon-star');
			if (img) ctx.drawImage(img, x - 10, y - 16, 20, 20);
		} else label(ctx, f.text, x, y - k * 18, 14, f.color);
		ctx.globalAlpha = 1;
	}

	onMount(() => {
		void loadTotals(60_000);
		void loadToday(30_000);
		let last = performance.now();
		const loop = (now: number) => {
			frame = requestAnimationFrame(loop);
			const real = Math.min(0.05, (now - last) / 1000);
			last = now;
			if (!g || !canvas || $resting) return;
			if (fight && !paused) {
				if (!fight.over) for (let i = 0; i < (fast ? 2 : 1); i++) stepFight(fight, real);
				else if ((endIn -= real) <= 0) conclude();
				if (fight) {
					for (const sound of fight.sounds) play(sound);
					fight.sounds.length = 0;
				}
			}
			const ctx = canvas.getContext('2d', { alpha: false });
			if (ctx) paint(ctx, fitCanvas(canvas, 2), now / 1000);
		};
		frame = requestAnimationFrame(loop);
	});
	let news = $taskNews;
	$: if ($taskNews !== news) {
		news = $taskNews;
		if (fight) paused = true;
	}
	onDestroy(() => {
		cancelAnimationFrame(frame);
		clearTimeout(noteTimer);
		holdClose.set(null);
		if (g) keep();
	});
	const jobName = (i: number) => `${jobs[members[i].job].name} · ${pals[members[i].pal].name}`;
	$: info = picked ? picked.who : shown;
</script>

{#if g}
	<div class="game">
		<div class="line">
			<b>第 {g.round}{g.endless ? '' : ` / ${ROUNDS}`} 轮</b>
			<span class="hearts" aria-label={`还有 ${g.lives} 次机会`}>{'♥'.repeat(g.lives)}<i>{'♥'.repeat(Math.max(0, LIVES - g.lives))}</i></span>
			<span class="g-tag">{rankOf(g.rank ?? 1).name}</span>
			<span class="g-tag">上场 {count} / {roomOf(g)}</span>
			{#if fight}
				<button type="button" class="g-btn is-small" on:click={() => { fast = !fast; play('tap'); }}>{fast ? '两倍速' : '一倍速'}</button>
			{:else}
				<button type="button" class="g-btn is-small" on:click={away}>先离开</button>
			{/if}
		</div>
		<div class="bonds">
			{#each bonds as b (b.id)}
				<button type="button" class:is-on={b.on > 0} aria-pressed={bond?.id === b.id} on:click={() => { bond = bond?.id === b.id ? null : b; shown = null; picked = null; }}>{b.name} {b.count}{b.steps[b.on] ? ` / ${b.steps[b.on][0]}` : ''}</button>
			{:else}<small>同职业、同班的人一起上场会有加成</small>{/each}
			{#each [...new Set(g.runes ?? [])] as id (id)}
				{@const r = runes.find((one) => one.id === id)}
				<button type="button" class="rune" title={r?.note} on:click={() => tell(`${r?.name}：${r?.note}`)}>{r?.name}{(g.runes ?? []).filter((x) => x === id).length > 1 ? ' ×2' : ''}</button>
			{/each}
		</div>
		<div class="both">
		<div class="field">
			<canvas bind:this={canvas} aria-label="演武场" on:pointerdown={down} on:pointermove={move} on:pointerup={up} on:pointercancel={() => (drag = null)}></canvas>
			{#if note}<div class="note" role="status">{note}</div>{/if}
			{#if told && !fight && !ended}<button type="button" class="told" class:is-bad={!told.won} on:click={() => (told = null)}>{told.won ? '赢了这一轮' : `输了一轮，还有 ${g.lives} 次机会`} · 金币 +{told.gold}{#if told.drop} · 掉落「{toolOf(told.drop).name}」{/if}</button>{/if}
		</div>
		{#if !fight}
			<div class="bar">
				{#if info !== null}
					{@const m = members[info]}
					{@const livePct = Math.round((liveSquad.palBonus[m.pal] ?? 0) * 100)}
					<div class="info">
						<img src={artUrl(`squad-${info}`)} alt="" />
						<div>
							<b>{m.name}</b> <span class="g-tag">{jobName(info)}</span>{#if livePct > 0} <span class="g-tag is-live" data-halo-squad-info-live>在岗 +{livePct}%</span>{/if}
							<small>{m.range > 1 ? '远程' : '近战'} · 「{m.skill}」{m.note}</small>
							{#if picked?.tools?.length}
								<div class="worn-tools" data-halo-squad-unit-tools>
									{#each picked.tools as tid, si (`${tid}.${si}`)}
										<button type="button" class="tool-pill is-worn" title={`点一下卸下 · ${toolOf(tid).note}`} on:click={() => picked && stripTool(picked, si)}>
											<img src={artUrl(toolOf(tid).art)} alt="" />{toolOf(tid).name} ×
										</button>
									{/each}
								</div>
							{/if}
						</div>
						{#if picked}<button type="button" class="g-btn is-small" on:click={() => picked && fire(picked)}>送走 +{worth(picked)}</button>{:else}<button type="button" class="g-x" aria-label="关闭" on:click={() => (shown = null)}>×</button>{/if}
					</div>
				{:else if bond}
					<div class="info"><div><b>{bond.name}</b>{#each bond.steps as [need, text], i}<small class:is-reached={i < bond.on}>{need} 人：{text}</small>{/each}</div><button type="button" class="g-x" aria-label="关闭" on:click={() => (bond = null)}>×</button></div>
				{/if}
				{#if g.bag?.length}
					<div class="bag-bar" data-halo-squad-bag>
						<small class="bag-label">工具箱{picked ? `（点一下装给${members[picked.who].name}）` : '（点一件，再点队员装上）'}</small>
						<div class="bag-items">
							{#each g.bag as tid, bi (`${tid}.${bi}`)}
								{@const item = toolOf(tid)}
								<button type="button" class="tool-pill" aria-pressed={holdingTool === bi} title={`${item.name}：${item.note}`} data-halo-squad-tool={tid} on:click={() => pickBagTool(bi)}>
									<img src={artUrl(item.art)} alt="" /><span><b>{item.name}</b><small>{item.note}</small></span>
								</button>
							{/each}
						</div>
					</div>
				{/if}
				{#if told?.report?.length && showReport}
					<div class="report-card" data-halo-squad-report>
						<div class="report-head">
							<b>本轮战报（输出 / 承伤 / 护疗）</b>
							<button type="button" class="g-x" aria-label="收起战报" on:click={() => (showReport = false)}>×</button>
						</div>
						<div class="report-rows">
							{#each told.report.slice(0, 4) as row (row.id)}
								<div class="report-row" class:is-mvp={row.mvp} data-halo-squad-report-row={row.who}>
									<img src={artUrl(`squad-${row.who}`)} alt="" />
									<div class="report-meta">
										<span>
											<b>{row.name}</b>
											<em class="report-star">{'★'.repeat(row.star)}</em>
											{#if row.mvp}<i class="mvp-pill" data-halo-squad-mvp>MVP</i>{/if}
											<small class="report-nums">攻 {row.dealt}{#if row.taken} · 承 {row.taken}{/if}{#if row.healed} · 护 {row.healed}{/if}</small>
										</span>
										<div class="report-bar"><i style:width={`${Math.max(4, row.sharePct)}%`}></i></div>
									</div>
								</div>
							{/each}
						</div>
					</div>
				{/if}
				<div class="shop">
					{#each g.shop as who, i}
						{#if who >= 0}
							{@const m = members[who]}
							{@const hint = shopHintOf(g, who)}
							{@const livePct = Math.round((liveSquad.palBonus[m.pal] ?? 0) * 100)}
							<div class="hire-wrap">
								<button
									type="button"
									class="hire cost-{m.cost}"
									class:is-poor={g.gold < m.cost}
									class:is-near={hint.starUp >= 2}
									class:is-star3={hint.starUp === 3}
									class:is-bond={!!hint.bondLabel && hint.starUp === 0}
									class:is-boost={livePct > 0}
									aria-label={`请${m.name}，${m.cost} 金币${hint.badge ? `，${hint.badge}` : ''}${livePct ? `，在岗攻血 +${livePct}%` : ''}`}
									on:click={() => buyOne(i)}
									on:contextmenu|preventDefault={() => ((shown = who), (picked = null))}
								>
									<img src={artUrl(`squad-${who}`)} alt="" />
									<b>{m.name}{#if livePct > 0}<span class="live-chip" data-halo-squad-shop-live={m.pal}>+{livePct}%</span>{/if}</b>
									<small>{jobs[m.job].name}·{pals[m.pal].name.slice(0, -2)}{#if hint.badge}<span class="hint-chip" class:is-star={hint.starUp >= 2} class:is-bond={!!hint.bondLabel && hint.starUp === 0} data-halo-squad-shop-hint={hint.badge}>{hint.badge}</span>{/if}</small>
									<em>{m.cost}</em>
								</button>
								<button
									type="button"
									class="hire-info"
									aria-label={`查看${m.name}技能详情`}
									data-halo-squad-shop-info={who}
									on:click={() => { shown = shown === who ? null : who; picked = null; bond = null; play('tap'); }}
								>
									?
								</button>
							</div>
						{:else}<span class="hire is-gone">已请走</span>{/if}
					{/each}
				</div>
				<div class="acts">
					<span class="g-money"><img src={artUrl('icon-coin')} alt="金币" />{g.gold}</span>
					<button type="button" class="g-btn is-small" disabled={g.gold < REROLL} on:click={() => act('roll')}>换一批 {REROLL}</button>
					<button type="button" class="g-btn is-small" disabled={g.level >= LEVEL_MAX || g.gold < XP_COST} on:click={() => act('study')}>{g.level >= LEVEL_MAX ? '满级' : `升级 ${XP_COST}（${g.xp}/${xpFor(g.level)}）`}</button>
					<button type="button" class="g-btn is-small" aria-pressed={g.locked} class:is-sky={g.locked} on:click={() => act('lock')}>{g.locked ? '锁着' : '锁住'}</button>
					{#if count < roomOf(g) && g.units.some((u) => u.y < 0)}<button type="button" class="g-btn is-small is-mint" on:click={() => act('fill')}>补满上场</button>{/if}
					<button type="button" class="g-btn is-small is-coral go" on:click={battle}>{g.round % 5 === 0 ? '打首领' : '开打'}</button>
				</div>
			</div>
		{/if}
		</div>
		{#if ended}
			<div class="g-veil">
				<div class="g-sheet">
					<h3>{ended.won ? `${rankOf(g.rank ?? 1).name}段打通了！` : `赢了 ${ended.wins} 轮`}</h3>
					<div class="team">{#each onBoard(g) as u (u.id)}<span><img src={artUrl(`squad-${u.who}`)} alt={members[u.who].name} /><i>{'★'.repeat(u.star)}</i></span>{/each}</div>
					<p class="gain"><img src={artUrl('icon-coin')} alt="星币" />+{ended.coins}</p>
					{#if ended.won && (g.rank ?? 1) < ranks.length}<small>下一段「{rankOf((g.rank ?? 1) + 1).name}」开放了</small>{/if}
					<div class="g-acts">
						{#if ended.won}<button type="button" class="g-btn is-mint" on:click={carryOn}>接着打无尽</button>{/if}
						<button type="button" class="g-btn is-gold" on:click={() => begin()}>重新组队</button>
						<button type="button" class="g-btn" on:click={away}>回训练场</button>
					</div>
				</div>
			</div>
		{:else if g.offer && !fight}
			<div class="g-veil"><div class="g-sheet" data-halo-squad-runes>
				<h3>挑一枚符文</h3>
				<div class="picks">
					{#each g.offer as id (id)}
						{@const r = runes.find((one) => one.id === id)}
						{#if r}<button type="button" on:click={() => rune(id)}><img src={artUrl(r.art)} alt="" /><span><b>{r.name}</b><small>{r.note}</small></span></button>{/if}
					{/each}
				</div>
				<small>这一趟一直有效</small>
			</div></div>
		{:else if paused && fight}
			<div class="g-veil"><div class="g-sheet"><h3>先停一下</h3><div class="g-acts"><button type="button" class="g-btn is-mint" on:click={() => (paused = false)}>继续</button></div></div></div>
		{/if}
	</div>
{:else}
	<div class="g-roll menu" style:--wall={`url(${artUrl('space-3')})`}>
		<div class="grid">
			<section class="g-card front">
				<div class="line-up" aria-hidden="true">{#each [1, 3, 0, 8, 5] as i}<img src={artUrl(`squad-${i}`)} alt="" />{/each}</div>
				<h3>带一支小队打擂台</h3>
				<p>花金币请人，三个一样的合成升星，同职业、同班的站在一起有加成。十五轮，每五轮一个首领，输三次就散场。</p>
				<div class="ranks" role="group" aria-label="段位">
					{#each ranks as r, i}
						<button type="button" aria-pressed={rank === i + 1} disabled={i > beaten} title={i > beaten ? '打通前一段后开放' : ''} on:click={() => { change((s) => prefer(s, 'sq.rank', i + 1)); play('tap', 1 + i * 0.06); }}>{r.name}{#if i < beaten}<i aria-label="已打通">★</i>{/if}</button>
					{/each}
				</div>
				<small>{rankOf(rank).name}段：对手强度 ×{rankOf(rank).foe.toFixed(1)}，奖金 ×{rankOf(rank).pay.toFixed(1)}{rankOf(rank).more ? `，每轮多来 ${rankOf(rank).more} 个` : ''}</small>
				<div class="g-acts">
					{#if kept}<button type="button" class="g-btn is-mint" on:click={() => begin(kept)}>接着打第 {kept.round} 轮</button>
						<button type="button" class="g-btn" on:click={() => kept && quit(kept)}>散场结算</button>{/if}
					<button type="button" class="g-btn is-coral" on:click={() => begin()}>新组一队</button>
				</div>
				<small>最多赢过 {best} 轮 · 打赢首领 {num($save, 'sq.boss')} 次{arena ? ` · 训练场让奖金 +${arena * 5}%` : ''}{liveSquad.teamsDone ? ` · 真实协作 ${liveSquad.teamsDone} 次（奖金 +${Math.round(liveSquad.coinBonus * 100)}%${liveSquad.startGold ? `，开局 +${liveSquad.startGold} 金币` : ''}）` : ''}。这里的阵容不影响协作台真实安排。</small>
				<div class="live-leads" data-halo-squad-live>
					{#each liveSquad.leads as lead (lead.who)}
						<span class="g-tag" class:is-hot={lead.bonusPct > 0}>
							{lead.name} 班 · {lead.reason}{lead.bonusPct ? `（攻血 +${lead.bonusPct}%）` : ''}
						</span>
					{/each}
					{#if starterTool}
						<span class="g-tag is-hot" title={starterTool.note} data-halo-squad-starter-tool={starterTool.id}>
							今日真活赠礼 · 「{starterTool.name}」
						</span>
					{/if}
				</div>
			</section>
			<section class="g-card" data-halo-arena-door>
				<div class="cap"><h3>真题擂台</h3><small>拿你真问过的题考两个模型，蒙着名字挑，慢慢看出默认该用谁</small></div>
				{#if verdicts.length}<p>{verdicts.join('；')}</p>{/if}
				<div class="g-acts"><button type="button" class="g-btn is-sky" on:click={() => { play('tap'); quiz = true; }}>去出题</button></div>
			</section>
			<section class="g-card">
				<div class="cap"><h3>队员名册</h3><small>三星收集 {album.filter((n) => n >= 3).length} / {members.length} · 一起赢得越多，默契越高，生命和伤害越高</small></div>
				<div class="roster">
					{#each members as m, i}
						{@const livePct = Math.round((liveSquad.palBonus[m.pal] ?? 0) * 100)}
						<div class="one cost-{m.cost}">
							<img src={artUrl(`squad-${i}`)} alt="" />
							<div><b>{m.name}</b> <span class="stars">{'★'.repeat(album[i])}</span>{#if livePct > 0} <span class="g-tag is-live" data-halo-squad-roster-live={m.pal}>在岗 +{livePct}%</span>{/if}<small>{jobName(i)} · {m.cost} 金币</small><small>「{m.skill}」{m.note}</small><small class="bond">默契 {bondLevel(won[i])} / {BOND_STEPS.length}{bondLevel(won[i]) ? `，生命和伤害 +${(bondBonus(bondLevel(won[i])) * 100).toFixed(1)}%` : ''}{bondLevel(won[i]) < BOND_STEPS.length ? ` · 再赢 ${BOND_STEPS[bondLevel(won[i])] - won[i]} 轮升级` : ''}</small></div>
						</div>
					{/each}
				</div>
			</section>
			<section class="g-card">
				<div class="cap"><h3>一起上场的加成</h3><small>同一个人算一次</small></div>
				<ul>{#each [...Object.values(jobs), ...pals] as b}<li><b>{b.name}</b>{b.steps.map(([n, t]) => `${n} 人 ${t}`).join('；')}</li>{/each}</ul>
			</section>
		</div>
	</div>
	{#if quiz}<Arena on:close={() => (quiz = false)} />{/if}
{/if}

<style>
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
	.picks img {
		width: 50px;
		height: 50px;
		object-fit: contain;
	}
	.picks small {
		display: block;
		line-height: 1.35;
	}
	.ranks {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(62px, 1fr));
		gap: 6px;
		margin: 10px 0 6px;
	}
	.ranks button {
		padding: 5px 4px;
		border: 3px solid var(--ink);
		border-radius: 12px;
		background: var(--paper);
		color: var(--ink);
		font-weight: 850;
		cursor: pointer;
	}
	.ranks button[aria-pressed='true'] {
		background: var(--gold);
		box-shadow: 0 3px 0 var(--ink);
	}
	.ranks button:disabled {
		opacity: 0.45;
	}
	.ranks i {
		color: #e08a00;
		font-size: 12px;
		font-style: normal;
	}
	.menu {
		background: var(--wall) center / 620px;
	}
	.grid {
		display: grid;
		gap: 12px;
		padding: 12px;
	}
	.front {
		text-align: center;
	}
	.line-up {
		display: flex;
		justify-content: center;
	}
	.line-up img {
		width: clamp(60px, 17%, 120px);
		margin: 0 -4px;
	}
	h3 {
		margin: 0;
		font-size: 18px;
		font-weight: 900;
	}
	.front p {
		margin: 4px auto;
		max-width: 540px;
	}
	.front .g-acts {
		margin: 8px 0 14px;
	}
	.cap {
		display: flex;
		align-items: baseline;
		gap: 10px;
		margin-bottom: 8px;
	}
	.cap h3 {
		flex: none;
	}
	.roster {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(270px, 100%), 1fr));
		gap: 8px;
	}
	.one {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 5px 9px 5px 5px;
		border: 3px solid var(--ink);
		border-radius: 14px;
	}
	.one img {
		width: 58px;
		height: 62px;
		object-fit: contain;
	}
	.one small {
		display: block;
		line-height: 1.3;
	}
	.stars {
		color: #ee9d12;
		font-size: 12px;
	}
	.cost-1 {
		background: #eef6ff;
	}
	.cost-2 {
		background: #e8f8e4;
	}
	.cost-3 {
		background: #ffeccb;
	}
	ul {
		display: grid;
		gap: 3px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li b {
		display: inline-block;
		min-width: 84px;
	}
	.game {
		position: relative;
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		background: #2b1c66;
	}
	.line {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 6px 10px 7px;
		color: #fff;
	}
	.line .g-tag {
		color: var(--ink);
	}
	.line .g-btn {
		margin-left: auto;
	}
	.hearts {
		color: #ff6b8d;
		letter-spacing: 2px;
	}
	.hearts i {
		color: rgba(255, 255, 255, 0.25);
		font-style: normal;
	}
	.bonds {
		display: flex;
		gap: 6px;
		min-height: 32px;
		padding: 0 10px 4px;
		overflow-x: auto;
	}
	.bonds button {
		flex: none;
		height: 28px;
		padding: 0 10px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #cdbfe0;
		color: var(--ink);
		font-size: 12px;
		font-weight: 800;
		cursor: pointer;
	}
	.bonds button.is-on {
		background: var(--gold);
	}
	.bonds small {
		color: #d9ccf5;
	}
	.both {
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
	canvas {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		touch-action: none;
		cursor: pointer;
	}
	.note,
	.told {
		position: absolute;
		top: 44%;
		left: 50%;
		width: max-content;
		max-width: 92%;
		padding: 6px 18px;
		border: 3px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		color: var(--ink);
		font-size: 14px;
		font-weight: 900;
		transform: translateX(-50%);
	}
	.note {
		pointer-events: none;
	}
	.told {
		top: 6px;
		background: #b9f3d3;
		cursor: pointer;
	}
	.told.is-bad {
		background: #ffc9c0;
	}
	.bar {
		display: grid;
		gap: 8px;
		padding: 8px 10px 14px;
		border-top: 3px solid var(--ink);
		background: var(--cream);
	}
	.bag-bar {
		display: grid;
		gap: 4px;
		padding: 6px 8px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: #eef9f3;
	}
	.bag-label {
		font-size: 11px;
		font-weight: 800;
		color: var(--soft);
	}
	.bag-items,
	.worn-tools {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		margin-top: 3px;
	}
	.tool-pill {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 3px 8px 3px 5px;
		border: 2px solid var(--ink);
		border-radius: 10px;
		background: var(--paper);
		color: var(--ink);
		font-size: 11.5px;
		font-weight: 800;
		text-align: left;
		cursor: pointer;
	}
	.tool-pill[aria-pressed='true'] {
		background: var(--gold);
	}
	.tool-pill.is-worn {
		background: #d8f8e8;
	}
	.tool-pill img {
		width: 18px;
		height: 18px;
		flex: none;
		object-fit: contain;
	}
	.tool-pill span {
		display: grid;
		line-height: 1.15;
	}
	.tool-pill span small {
		font-size: 10px;
		font-weight: 600;
		color: var(--soft);
	}
	.shop {
		display: grid;
		grid-template-columns: repeat(5, minmax(0, 1fr));
		gap: 7px;
	}
	.hire-wrap {
		position: relative;
		display: flex;
		min-width: 0;
	}
	.hire {
		position: relative;
		display: grid;
		flex: 1;
		width: 100%;
		justify-items: center;
		align-content: center;
		min-height: 92px;
		padding: 3px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		color: var(--ink);
		cursor: pointer;
	}
	.hire-info {
		position: absolute;
		right: 2px;
		bottom: 2px;
		z-index: 2;
		width: 22px;
		height: 22px;
		padding: 0;
		border: 2px solid var(--ink);
		border-radius: 50%;
		background: var(--paper);
		color: var(--ink);
		font-size: 11px;
		font-weight: 900;
		line-height: 1;
		cursor: pointer;
	}
	.hire.is-poor {
		opacity: 0.55;
	}
	.hire.is-near {
		outline: 3px solid var(--coral);
	}
	.hire.is-star3 {
		outline: 3px solid #f59e0b;
		box-shadow: 0 0 0 2px #ffe48a inset;
	}
	.hire.is-bond {
		outline: 2.5px solid #2fb679;
	}
	.hint-chip {
		display: inline-block;
		margin-left: 3px;
		padding: 0 4px;
		border: 1.5px solid var(--ink);
		border-radius: 999px;
		background: #eef2ff;
		color: var(--ink);
		font-size: 9.5px;
		font-weight: 900;
		line-height: 1.3;
	}
	.hint-chip.is-star {
		background: #ffcf5c;
	}
	.hint-chip.is-bond {
		background: #bef3d7;
	}
	.report-card {
		display: grid;
		gap: 5px;
		padding: 6px 8px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: #fff9e8;
	}
	.report-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		font-size: 11.5px;
	}
	.report-rows {
		display: grid;
		gap: 4px;
	}
	.report-row {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.report-row img {
		width: 24px;
		height: 24px;
		flex: none;
		object-fit: contain;
	}
	.report-meta {
		flex: 1;
		min-width: 0;
		display: grid;
		gap: 2px;
	}
	.report-meta > span {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
		font-size: 11px;
	}
	.report-star {
		color: #d98200;
		font-style: normal;
		font-size: 10px;
	}
	.mvp-pill {
		padding: 0 5px;
		border: 1.5px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		font-size: 9.5px;
		font-style: normal;
		font-weight: 900;
	}
	.report-nums {
		margin-left: auto;
		color: var(--soft);
		font-size: 10.5px;
		font-weight: 700;
	}
	.report-bar {
		height: 6px;
		border: 1.5px solid var(--ink);
		border-radius: 999px;
		background: rgba(42, 20, 64, 0.12);
		overflow: hidden;
	}
	.report-bar i {
		display: block;
		height: 100%;
		background: linear-gradient(90deg, #ff9966, #ffd25e);
	}
	.report-row.is-mvp .report-bar i {
		background: linear-gradient(90deg, #ff6a5c, #ffc83d);
	}
	.hire.is-gone {
		border-style: dashed;
		color: var(--soft);
		font-size: 12px;
		cursor: default;
	}
	.hire img {
		width: 52px;
		height: 52px;
		object-fit: contain;
	}
	.hire b {
		font-size: 12px;
		line-height: 1.2;
	}
	.hire small {
		font-size: 10.5px;
	}
	.hire em {
		position: absolute;
		top: 2px;
		left: 6px;
		font-style: normal;
		font-weight: 900;
	}
	.hire .live-chip {
		position: absolute;
		top: 2px;
		right: 3px;
		padding: 0 4px;
		border: 1.5px solid var(--ink);
		border-radius: 999px;
		background: #ffe48a;
		color: var(--ink);
		font-size: 9.5px;
		font-weight: 900;
		line-height: 1.3;
	}
	.is-live {
		background: #fff0b8;
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 7px;
	}
	.acts .go {
		min-width: 86px;
		margin-left: auto;
	}
	.info {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.info > div {
		flex: 1;
		min-width: 0;
	}
	.info img {
		width: 48px;
	}
	.info small {
		display: block;
		line-height: 1.35;
	}
	.info small.is-reached {
		color: #19814f;
		font-weight: 800;
	}
	.team {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 4px;
	}
	.team span {
		display: grid;
		justify-items: center;
	}
	.team img {
		width: 56px;
		height: 60px;
		object-fit: contain;
	}
	.team i {
		color: #ee9d12;
		font-size: 12px;
		font-style: normal;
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
		.bar {
			padding: 7px 7px 12px;
		}
		.shop {
			gap: 4px;
		}
		.hire {
			min-height: 80px;
			padding: 2px 0;
			border-radius: 11px;
		}
		.hire img {
			width: 42px;
			height: 42px;
		}
		.hire b {
			font-size: 11px;
		}
		.acts {
			gap: 5px;
		}
		.acts .g-btn {
			padding: 3px 8px;
			font-size: 12.5px;
		}
		.acts .go {
			min-width: 62px;
		}
	}
	.live-leads {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 6px;
		margin-top: 8px;
	}
	.live-leads .is-hot {
		background: #fff0b8;
	}
	@media (min-width: 640px) {
		.both {
			flex-direction: row;
		}
		.bar {
			align-content: start;
			width: 262px;
			padding: 10px 12px 14px;
			overflow: auto;
			border-top: 0;
			border-left: 3px solid var(--ink);
		}
		.shop {
			grid-template-columns: 1fr;
		}
		.hire {
			grid-template-columns: 54px 1fr auto;
			justify-items: start;
			align-items: center;
			min-height: 58px;
			padding: 1px 32px 1px 6px;
			column-gap: 8px;
			text-align: left;
		}
		.hire-info {
			top: 50%;
			right: 5px;
			bottom: auto;
			transform: translateY(-50%);
		}
		.hire img {
			grid-row: span 2;
		}
		.hire b {
			align-self: end;
			font-size: 14px;
		}
		.hire .live-chip {
			position: static;
			display: inline-block;
			margin-left: 5px;
			vertical-align: 1px;
		}
		.hire small {
			grid-column: 2;
			align-self: start;
		}
		.hire em {
			position: static;
			grid-area: 1 / 3 / span 2;
			font-size: 17px;
		}
		.acts .go {
			flex: 1 1 100%;
			min-height: 46px;
			font-size: 16px;
		}
	}
</style>
