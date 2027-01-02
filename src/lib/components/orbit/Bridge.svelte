<script lang="ts">
	// 舰桥值班: a watch on the bridge. The morning is read from what really goes on in HaloWebUI, and
	// every few cards a real thing lies on the desk.
	import { onDestroy, onMount, tick } from 'svelte';
	import { hermesBackgroundRuns, user } from '$lib/stores';
	import { artUrl } from './art';
	import BridgeDesk from './BridgeDesk.svelte';
	import { cards, endingArt, endingOf, endings, GEAR_MOST, gauges, gear, gearOf, PACKS, type Ending, type GearId } from './bridge-data';
	import { answer, cardsSeen, deal, endingKey, endingsSeen, handOver, morningOf, PAID_A_DAY, paidLeft, read, settle, SHIFT, start, steady, swap, wantsLive, type Levels, type Live, type LiveKind, type Pay, type Side, type Watch } from './bridge-engine';
	import { byDuty, crewBook, loadCrew, onDuty, roster } from './crew-live';
	import Errand from './Errand.svelte';
	import { errandsFor, loadErrands, nests, stock, unseen } from './errands';
	import { fuel, loadFuel } from './fuel';
	import { heroAt } from './heroes';
	import { missionDone, missionMark, missionsNow, type Fleet, type Mission } from './orbit';
	import { offPlays } from './off';
	import { pilotOf } from './pilots';
	import { dayKey } from './rand';
	import { change, keepRound, keptRound, num, prefer, save, today } from './save';
	import { buzz, play } from './sfx';
	import { loadToday, todayCounts } from './today';
	import { backToRound, holdClose, portGo, taskNews } from './ui';

	export let fleet: Fleet;
	export let leaveTo: (mission: Mission) => void;

	const ROUND = 'bridge';
	const admin = $user?.role === 'admin';
	let watch: Watch | null = null;
	let kept: Watch | null = null;
	let moved: Levels | null = null;
	let note = '';
	let errand = false;
	let helped = false;
	let result: (Pay & { ending: Ending; turn: number; news: string[] }) | null = null;
	let looked: Ending | null = null;
	let told = 0;

	onMount(() => {
		const old = keptRound<Watch>(ROUND);
		kept = old?.now && !old.over && old.g ? old : null;
		void loadToday(30_000);
		if (admin) {
			void loadCrew(30_000);
			if ($user?.id) void loadFuel($user.id);
		}
		told = $taskNews;
	});
	onDestroy(() => holdClose.set(null));
	// while one is on the page a card led to, the window waits; back here it may be closed again
	let parked = false;
	$: if ($backToRound) parked = true;
	else if (parked) {
		parked = false;
		holdClose.set(null);
	}
	// a task just ended: its report may be the next real card
	$: if ($taskNews !== told) {
		told = $taskNews;
		if ($user?.id) void loadErrands($user.id, admin, 5_000);
	}

	$: up = byDuty($roster).filter(onDuty).map((one) => one.hero.id);
	$: faults = ($crewBook?.calls?.faults ?? []).length;
	$: morning = morningOf({
		fuel: $fuel?.length ? $fuel.reduce((sum, one) => sum + one.left, 0) / $fuel.length : null,
		done: fleet.today.reduce((sum, n) => sum + n, 0),
		bad: $nests.length + Math.min(2, faults),
		unread: $unseen.length,
		tasks: admin
	});
	$: seen = endingsSeen($save);
	$: worn = String($save.pref['br.gear'] ?? '').split(',').filter((id) => gear.some((g) => g.id === id && g.after <= seen)).slice(0, GEAR_MOST) as GearId[];
	$: total = num($save, 'br.cards');
	$: nextPack = PACKS.find((n) => n > total);
	$: payable = paidLeft($save);

	function wear(id: GearId) {
		const on = worn.includes(id) ? worn.filter((one) => one !== id) : [...worn, id].slice(-GEAR_MOST);
		change((s) => prefer(s, 'br.gear', on.join(',')));
		play('snap');
	}

	// ---- the real things ----
	function liveOf(kind: LiveKind, w: Watch): Live | null {
		const fresh = <T extends { key: string }>(one: T | undefined) => (one && !w.lives.includes(one.key) ? one : null);
		if (kind === 'errand') {
			const one = $offPlays.has('errand') ? null : fresh(errandsFor($save, $stock)[0]);
			return one && { kind, key: one.key, name: one.from, art: one.icon, text: one.title, left: read('先放着', ''), right: read('现在办', '') };
		}
		if (kind === 'report') {
			const one = $unseen.find((r) => !w.lives.includes(`report:${r.id}`));
			return one ? { kind, key: `report:${one.id}`, name: '文书台', art: 'icon-paper', text: `「${one.title}」的报告放在桌上了，还没拆封。`, left: read('待会儿看', 'n-4'), right: read('现在去看', 'n+9 f-3'), href: one.href } : null;
		}
		if (kind === 'mission') {
			const day = dayKey();
			const all = missionsNow($save, day, admin);
			const i = all.findIndex((m, at) => !!m.href && !today($save, missionMark(at)) && !missionDone($save, m, $todayCounts) && !w.lives.includes(`mission:${m.key}`));
			return i < 0 ? null : { kind, key: `mission:${all[i].key}`, name: '航行日志', art: all[i].icon, text: `今天这一栏还空着：「${all[i].text}」。`, left: read('晚点再说', 'm+4 n-4'), right: read('这就去', 'm+6 n+6') };
		}
		const run = $hermesBackgroundRuns.find((r) => !w.lives.includes(`task:${r.run_id}`));
		if (!run) return null;
		const hero = heroAt(Math.max(0, pilotOf(run.agent)));
		const minutes = run.started_at ? Math.max(1, Math.round((Date.now() / 1000 - run.started_at) / 60)) : 0;
		return {
			kind,
			key: `task:${run.run_id}`,
			name: hero.name,
			art: `pose-${hero.id}-hands`,
			text: `报告舰长，「${(run.title || '手上这件活').slice(0, 30)}」还在做${minutes ? `，${minutes} 分钟了` : ''}。`,
			left: read('不打扰', 'f+5 m-4'),
			right: read('送杯热茶', 'm+9 f-6')
		};
	}
	const kinds: LiveKind[] = ['errand', 'report', 'task', 'mission'];
	function nextLive(w: Watch): Live | null {
		if (!wantsLive(w)) return null;
		for (let i = 0; i < kinds.length; i++) {
			const found = liveOf(kinds[(w.lives.length + i) % kinds.length], w);
			if (found) return found;
		}
		return null;
	}

	// ---- a watch ----
	const keep = () => watch && keepRound(ROUND, watch.over ? null : watch);
	function begin() {
		kept = null;
		result = null;
		moved = null;
		note = '';
		const one = start({ seed: Math.floor(Math.random() * 4294967296), g: morning.g, cast: up, gear: worn, known: total });
		deal(one);
		watch = one;
		keep();
		play('level');
	}
	function goOn() {
		watch = kept;
		kept = null;
		play('tap');
	}
	function onAnswer(side: Side) {
		if (!watch?.now || result) return;
		const live = watch.now.live;
		if (live?.kind === 'errand' && side === 'right') {
			helped = false;
			errand = true;
			return play('gem');
		}
		lay(side);
		if (side === 'left' || !live || !watch || watch.over) return;
		if (live.kind === 'report' && live.href && $portGo) {
			// the window waits behind a button, as with any round under way
			holdClose.set(() => undefined);
			$portGo(live.href);
		} else if (live.kind === 'mission') {
			const mission = missionsNow($save, dayKey(), admin).find((m) => `mission:${m.key}` === live.key);
			if (mission) leaveTo(mission);
		}
	}
	function lay(side: Side) {
		if (!watch) return;
		const out = answer(watch, side);
		moved = out.by;
		note = out.held.length ? `${out.held.map((id) => gearOf(id).name).join('和')}替你稳住了一回` : '';
		if (watch.over) return end();
		deal(watch, nextLive(watch));
		watch = watch;
		keep();
		play(out.held.length ? 'level' : 'snap', side === 'left' ? 0.9 : 1.1);
		buzz(out.held.length ? 40 : 12);
	}
	function errandOver() {
		errand = false;
		if (!watch) return;
		if (helped) {
			const before = { ...watch.g };
			steady(watch);
			lay('right');
			const now = watch;
			if (now) moved = Object.fromEntries(gauges.map(({ id }) => [id, now.g[id] - before[id]])) as Levels;
			note = '办成一件真事，船稳了不少';
		} else lay('left');
	}
	function onSwap() {
		if (!watch || !swap(watch)) return;
		deal(watch);
		watch = watch;
		moved = null;
		keep();
		play('snap');
	}
	function onOver() {
		if (!watch) return;
		handOver(watch);
		if (watch.over) end();
	}
	/** The watch leaves the shelf in the same moment it is paid. */
	function end() {
		const one = watch!;
		const before = { seen, total };
		keepRound(ROUND, null);
		let pay!: Pay;
		change((s) => (pay = settle(s, one)));
		const now = endingsSeen($save);
		const news = gear.filter((g) => g.after > before.seen && g.after <= now).map((g) => `抽屉里多了「${g.name}」：${g.text}`);
		if (PACKS.some((n) => n > before.total && n <= before.total + one.turn)) news.push('消息传开了，从下一班起会有新客人上舰桥');
		result = { ...pay, ending: endingOf(one.over!), turn: one.turn, news };
		watch = one;
		const good = !result.ending.edge;
		play(good ? 'win' : 'lose');
		buzz(good ? [30, 40, 60] : 80);
	}
	async function home() {
		watch = result = null;
		await tick();
		play('tap');
	}
	async function again() {
		watch = result = null;
		await tick();
		begin();
	}
</script>

<div class="bridge" style:--bg={`url(${artUrl('bridge')})`}>
	{#if watch}
		<BridgeDesk {watch} {moved} {note} busy={errand || !!result} on:answer={(e) => onAnswer(e.detail)} on:swap={onSwap} on:over={onOver} />
		{#if errand}
			<Errand boon="四根指针各往中间靠 12 格" back="接着值班" on:done={() => (helped = true)} on:close={errandOver} />
		{/if}
		{#if result}
			<div class="g-veil">
				<div class="g-sheet end" role="group" aria-label="这一班的结局" data-halo-bridge-end={result.ending.id}>
					<img class="medal" src={artUrl(endingArt(result.ending.id))} alt="" />
					<h3>{result.ending.name}</h3>
					<p>{result.ending.text}</p>
					<div class="tags">
						<span class="g-tag">答了 {result.turn} 张</span>
						{#if result.best}<span class="g-tag is-hot">新纪录</span>{/if}
						{#if result.fresh}<span class="g-tag is-hot">新结局</span>{/if}
						<span class="g-tag is-coin"><img src={artUrl('icon-coin')} alt="星币" />+{result.coins}</span>
					</div>
					{#each result.news as line}<p class="news">{line}</p>{/each}
					{#if !result.coins}<small>今天的星币领满了，结局照样收集</small>{/if}
					<div class="g-acts">
						<button type="button" class="g-btn is-gold" on:click={again} data-halo-bridge-again>再值一班</button>
						<button type="button" class="g-btn" on:click={home}>歇会儿</button>
					</div>
				</div>
			</div>
		{/if}
	{:else}
		<div class="g-roll">
			<section class="front">
				<div class="crew" aria-hidden="true">
					{#each up.slice(0, 5) as id (id)}<img src={artUrl(`hero-${id}-0`)} alt="" />{/each}
				</div>
				<div class="pitch">
					<h3>这一班归你管</h3>
					<p>一次一张牌，往左或往右。四根指针哪根见底、哪根爆满，这一班就到头了。满 {SHIFT} 张可以体面交班。</p>
					<div class="g-acts">
						{#if kept}
							<button type="button" class="g-btn is-coral" on:click={goOn} data-halo-bridge-resume>接着值，第 {kept.turn + 1} 张</button>
							<button type="button" class="g-btn is-small" on:click={begin}>重开一班</button>
						{:else}
							<button type="button" class="g-btn is-coral" on:click={begin} data-halo-bridge-start>上舰桥</button>
						{/if}
					</div>
					<small>{payable ? `今天还有 ${payable} 班能领星币（每天 ${PAID_A_DAY} 班）` : '今天的星币领满了，结局照样收集'}</small>
				</div>
			</section>

			<div class="wrap">
				<section class="g-card">
					<h4>今早的指针</h4>
					<div class="dials">
						{#each gauges as g (g.id)}
							{@const why = morning.why.find((one) => one.gauge === g.id)}
							<div>
								<img src={artUrl(g.art)} alt="" />
								<span><b>{g.name} {morning.g[g.id]}</b><small>{why ? `${why.text}（${why.by > 0 ? '+' : ''}${why.by}）` : '从正中间开始'}</small></span>
							</div>
						{/each}
					</div>
				</section>

				<section class="g-card">
					<div class="head"><h4>随身带</h4><small>最多 {GEAR_MOST} 样，见过的结局越多，抽屉里东西越多</small></div>
					<div class="gears">
						{#each gear as one (one.id)}
							{@const open = one.after <= seen}
							<button type="button" disabled={!open} aria-pressed={worn.includes(one.id)} on:click={() => wear(one.id)} data-halo-bridge-gear={one.id}>
								<img src={artUrl(one.art)} alt="" />
								<span><b>{open ? one.name : '锁着'}</b><small>{open ? one.text : `见过 ${one.after} 种结局`}</small></span>
							</button>
						{/each}
					</div>
				</section>

				<section class="g-card">
					<div class="head"><h4>结局 {seen} / {endings.length}</h4><small>见过 {cardsSeen($save)} / {cards.length} 张牌{num($save, 'br.best') ? `，最长一班 ${num($save, 'br.best')} 张` : ''}</small></div>
					<div class="ends">
						{#each endings as one (one.id)}
							{@const had = num($save, endingKey(one.id)) > 0}
							<button type="button" class:is-dim={!had} aria-pressed={looked?.id === one.id} aria-label={had ? one.name : `没见过的结局：${one.hint}`} on:click={() => { looked = looked?.id === one.id ? null : one; play('tap'); }}>
								<img src={artUrl(endingArt(one.id))} alt="" loading="lazy" />
							</button>
						{/each}
					</div>
					<p class="told" aria-live="polite">
						{#if looked && num($save, endingKey(looked.id))}<b>{looked.name}</b>{looked.text}
						{:else if looked}<b>还没见过</b>线索：{looked.hint}
						{:else}点一枚看看。没见过的会给一条线索。{/if}
					</p>
					{#if nextPack}<small>再答 {nextPack - total} 张牌，会有新客人上舰桥</small>{/if}
				</section>
			</div>
		</div>
	{/if}
</div>

<style>
	.bridge {
		position: relative;
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		background:
			linear-gradient(rgba(36, 16, 62, 0.25), rgba(36, 16, 62, 0.5)),
			var(--bg) center bottom / cover #3b2166;
	}
	h3,
	h4 {
		margin: 0;
		font-weight: 900;
	}
	h4 {
		font-size: 16px;
	}
	.front {
		display: flex;
		flex-direction: column;
		align-items: center;
		width: min(720px, 100%);
		margin: 0 auto;
		padding: 14px 14px 0;
	}
	.crew {
		display: flex;
		align-items: flex-end;
		justify-content: center;
		width: 100%;
		height: 150px;
		overflow: hidden;
	}
	.crew img {
		width: 90px;
		height: 140px;
		margin: 0 -9px;
		object-fit: contain;
		object-position: center bottom;
	}
	.pitch {
		width: min(460px, 100%);
		margin-top: -6px;
		padding: 14px 16px;
		border: 4px solid var(--ink);
		border-radius: 24px;
		background: var(--cream);
		box-shadow: 0 6px 0 rgba(20, 6, 40, 0.6);
		text-align: center;
	}
	.pitch h3 {
		font-size: 21px;
	}
	.pitch p {
		margin: 5px 0 0;
		text-wrap: pretty;
	}
	.pitch .g-acts {
		margin: 12px 0 9px;
	}
	.wrap {
		display: grid;
		gap: 12px;
		width: min(720px, 100%);
		margin: 0 auto;
		padding: 14px 12px 24px;
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 2px 10px;
	}
	.dials,
	.gears {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
		gap: 8px;
		margin-top: 8px;
	}
	.dials div,
	.gears button {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
		text-align: left;
	}
	.dials img {
		width: 30px;
		height: 30px;
		object-fit: contain;
	}
	.dials span,
	.gears span {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		line-height: 1.35;
	}
	.gears button {
		min-height: 54px;
		padding: 5px 9px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: #f3ecff;
		color: var(--ink);
		font: inherit;
		cursor: pointer;
	}
	.gears button[aria-pressed='true'] {
		background: var(--gold);
		box-shadow: 0 3px 0 var(--ink);
	}
	.gears button[aria-pressed='true'] small {
		color: var(--ink);
	}
	.gears button:disabled {
		border-color: #b3a5c4;
		background: #eee8f4;
		color: #7b6c8d;
		cursor: default;
	}
	.gears img {
		width: 34px;
		height: 34px;
		object-fit: contain;
	}
	.gears button:disabled img {
		filter: brightness(0) opacity(0.28);
	}
	.ends {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(62px, 1fr));
		gap: 7px;
		margin: 9px 0 4px;
	}
	.ends button {
		display: grid;
		place-items: center;
		padding: 2px;
		border: 0;
		border-radius: 50%;
		background: none;
		cursor: pointer;
	}
	.ends button[aria-pressed='true'] {
		background: var(--gold);
	}
	.ends img {
		width: 100%;
		max-width: 74px;
	}
	.ends .is-dim img {
		filter: grayscale(1) brightness(0.45) contrast(0.7);
		opacity: 0.55;
	}
	.told {
		min-height: 42px;
		margin: 4px 0;
	}
	.told b {
		margin-right: 8px;
	}
	.end p {
		text-wrap: balance;
	}
	.end .medal {
		width: 132px;
		margin: -4px auto 4px;
	}
	.tags {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 6px;
		margin-top: 10px;
	}
	.tags .is-hot {
		background: #ffd0c2;
	}
	.tags .is-coin {
		background: #fff0b8;
	}
	.tags img {
		width: 16px;
		height: 16px;
	}
	.news {
		padding: 6px 10px;
		border-radius: 12px;
		background: #e2fbef;
		font-weight: 800;
	}
	@media (min-width: 620px) {
		.crew {
			height: 180px;
		}
		.crew img {
			width: 112px;
			height: 172px;
		}
	}
</style>
