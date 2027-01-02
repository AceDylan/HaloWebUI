<script lang="ts">
	// 星牌秘境: who sets out, with whom and how dangerous; what one has found; what lasts.
	import { onDestroy, onMount } from 'svelte';
	import { hermesBackgroundRuns } from '$lib/stores';
	import { artUrl } from './art';
	import { availableBoonsOf, type WorkBoonId } from './deck-boons';
	import DeckCard from './DeckCard.svelte';
	import DeckClimb from './DeckClimb.svelte';
	import {
		allLevels, cardOpen, cards, HEAT_MAX, heats, HERO_MAX, heroLevel, heroLife, heroNotes, LIVES, MASTERY, masteryAt, masteryCoins, masteryNames, MATE_MAX, mateCost, mateLevel, mateOf, mates, rareColors, rareNames, refundOf, relicOpen, relics, talentCost, talentOf, talents, twists,
		type Card, type Mate, type Refund, type Talent
	} from './deck-data';
	import { bank, dailyOf, heatOpen, setOut, type Result, type Run } from './deck-engine';
	import { crewBook, crewOf, dutyNames, onDuty, roster, weekOf } from './crew-live';
	import { heroes, heroOf } from './heroes';
	import { deckLiveOf } from './live-boosts';
	import { dayKey } from './rand';
	import { add, change, earn, keepRound, keptRound, num, own, prefer, save, stockOf } from './save';
	import { buzz, play } from './sfx';
	import { loadToday, todayCounts } from './today';

	type Tab = 'go' | 'cards' | 'relics' | 'sky' | 'mates';
	let tab: Tab = 'go';
	let run: Run | null = null;
	let kept: Run | null = null;
	let result: (Result & { run: Run }) | null = null;
	let refund: Refund | null = null;
	let owner = 0;
	let open: Card | null = null;
	/** asked to set out anew while a climb is still going */
	let sure: Run['mode'] | null = null;

	const ROUND = 'deck';
	onMount(() => {
		const old = keptRound<Run>(ROUND);
		kept = old?.v === 1 && !old.over ? old : null;
		refund = refundOf($save);
		void loadToday(30_000);
	});
	onDestroy(() => run && !run.over && keepRound(ROUND, run));

	$: boons = availableBoonsOf({
		today: $todayCounts,
		runningTasks: $hermesBackgroundRuns.length,
		crewBook: $crewBook
	});
	let chosenBoon: WorkBoonId | '' = '';
	$: activeBoon = boons.some((b) => b.id === chosenBoon) ? chosenBoon : (boons[0]?.id ?? '');

	$: shards = stockOf($save, 'shard');
	$: who = Math.min(2, Math.max(0, Number($save.pref['dk.hero'] ?? 0))) as 0 | 1 | 2;
	$: lv = [0, 1, 2].map((i) => heroLevel($save, i));
	$: most = heatOpen($save, who);
	$: heat = Math.min(most, Number($save.pref[`dk.heat${who}`] ?? most));
	$: mate = mateOf(String($save.pref['dk.mate'] ?? 'halo')) ?? mates[0];
	$: withMate = mateLevel($save, mate) ? mate : mates[0];
	$: liveDeck = deckLiveOf($roster, who, withMate.id);
	$: line = mates.map((m) => ({ m, one: crewOf(m.id, $roster) })).map(({ m, one }) => ({ m, duty: one.duty, did: onDuty(one) ? weekOf(one) + 1 : one.duty === 'rest' ? -1 : 0 })).sort((a, b) => b.did - a.did);
	$: day = dayKey();
	$: daily = dailyOf(day);
	$: dailyBest = $save.day[day]?.['deck.daily'] ?? 0;
	$: fast = $save.pref['dk.fast'] === true;
	$: played = (id: string) => num($save, `dk.c.${id}`);
	$: taken = (id: string) => num($save, `dk.ct.${id}`);
	$: mine = cards.filter((c) => c.by === owner && c.kind !== 'curse');
	$: waiting = $save && cards.reduce((sum, c) => sum + prizeOf(c), 0);
	const prizeOf = (c: Card) => {
		const [from, to] = [num($save, `dk.ct.${c.id}`), masteryAt(num($save, `dk.c.${c.id}`))];
		return masteryCoins.slice(from + 1, to + 1).reduce((a, b) => a + b, 0);
	};

	const keep = () => run && keepRound(ROUND, run.over ? null : run);
	function start(mode: Run['mode']) {
		if (kept && !sure) return void (sure = mode);
		sure = null;
		if (kept) settleRun(kept);
		result = null;
		run = setOut($save, {
			hero: who,
			mate: withMate.id,
			heat,
			mode,
			day,
			seed: Math.floor(Math.random() * 4294967296),
			liveHp: liveDeck.heroHp,
			liveGold: liveDeck.mateGold,
			boon: mode === 'climb' ? activeBoon : ''
		});
		kept = null;
		keep();
		play('level');
	}
	function goOn() {
		run = kept;
		kept = null;
		play('tap');
	}
	/** The climb leaves the shelf in the same moment it is paid: it cannot be paid twice. */
	function settleRun(one: Run): Result {
		keepRound(ROUND, null);
		let got!: Result;
		change((s) => (got = bank(s, one)));
		return got;
	}
	function end() {
		if (!run || result) return;
		const one = run;
		one.over = true;
		result = { ...settleRun(one), run: one };
		play(one.won ? 'win' : 'lose');
		buzz(60);
	}
	function back() {
		run = result = null;
	}
	function takeRefund() {
		const got = refund;
		refund = null;
		if (!got) return;
		change((s) => {
			if (s.own.includes('dk.refund')) return;
			own(s, 'dk.refund');
			add(s, 'shard.in', got.shards);
			add(s, 'alloy.in', got.alloy);
		});
		play('chest');
	}
	function pay(price: number, key: string, most_: number) {
		if (stockOf($save, 'shard') < price || num($save, key) >= most_) return void play('no');
		change((s) => {
			add(s, 'shard.out', price);
			add(s, key);
			if (key.startsWith('dk.m.')) prefer(s, 'dk.mate', key.slice(5));
		});
		play('level');
		buzz(30);
	}
	const learn = (t: Talent) => pay(talentCost(t, talentOf($save, t.id)), `dk.t.${t.id}`, t.max);
	// 小环 walks along from the start, one level in
	const levelUp = (m: Mate) => {
		const level = mateLevel($save, m);
		if (level >= MATE_MAX) return;
		if (!m.cost && !num($save, `dk.m.${m.id}`)) change((s) => add(s, `dk.m.${m.id}`));
		pay(mateCost(m, level), `dk.m.${m.id}`, MATE_MAX);
	};
	function collect() {
		let coins = 0;
		change((s) => {
			for (const c of cards) {
				const to = masteryAt(num(s, `dk.c.${c.id}`));
				for (let i = num(s, `dk.ct.${c.id}`) + 1; i <= to; i++) coins += masteryCoins[i];
				if (to > num(s, `dk.ct.${c.id}`)) s.n[`dk.ct.${c.id}`] = to;
			}
			earn(s, coins);
		});
		play('coin');
	}
	const tabs: Array<[Tab, string]> = [['go', '出发'], ['cards', '牌册'], ['relics', '宝物'], ['mates', '伙伴'], ['sky', '星图']];
</script>

{#if run}
	<DeckClimb bind:run {keep} {fast} on:end={end} />
	{#if result}
		<div class="g-veil"><div class="g-sheet" role="dialog" aria-label="这一趟">
			<img class="prize" src={artUrl(`hero-${heroes[result.run.hero].id}-${result.won ? 2 : 0}`)} alt="" />
			<h3>{result.won ? '通关！' : `倒在第 ${result.floors} 层`}</h3>
			<p>{result.won ? `打通三界${result.run.act > 2 ? `，又往深渊走了 ${result.run.act - 2} 界` : ''}，一共 ${result.floors} 层。` : result.floors > 15 ? '差一点。下次换条路试试？' : '牌还没成形。得到的都留着，下一趟会更好走。'}</p>
			<div class="loot">
				<span><img src={artUrl('icon-coin')} alt="星币" />+{result.coins}</span>
				<span><img src={artUrl('icon-star')} alt="碎片" />+{result.shards}</span>
				<span><img src={artUrl(`face-${result.run.hero}`)} alt="经验" />+{result.xp} 经验</span>
			</div>
			<p><small>首领 {result.run.bosses} · 精英 {result.run.elites} · 最狠一下 {result.run.best}{result.won && result.run.mode === 'climb' && result.run.heat < HEAT_MAX ? ` · 打开了危险 ${result.run.heat + 1}` : ''}</small></p>
			<div class="g-acts"><button type="button" class="g-btn is-gold" on:click={back}>回大厅</button></div>
		</div></div>
	{/if}
{:else}
	<div class="g-roll hall" style:--bg={`url(${artUrl('cardroom')})`}>
		<div class="money"><span class="g-money"><img src={artUrl('icon-star')} alt="碎片" />{shards}</span><small>碎片，爬得越高得越多，用来请伙伴、点星图</small></div>
		<div class="g-tabs">{#each tabs as [id, name]}<button type="button" aria-pressed={tab === id} on:click={() => ((tab = id), play('tap'))}>{name}{#if id === 'cards' && waiting}<i></i>{/if}</button>{/each}</div>

		{#if tab === 'go'}
			<div class="pad">
				{#if kept}
					<section class="g-card going">
						<img src={artUrl(`hero-${heroes[kept.hero].id}-0`)} alt="" />
						<div><b>有一趟没爬完</b><small>{heroes[kept.hero].name} · 第 {kept.act + 1} 界第 {Math.max(1, kept.row + 1)} 层 · 生命 {kept.hp}/{kept.max} · {kept.deck.length} 张牌</small></div>
						<button type="button" class="g-btn is-gold" on:click={goOn}>接着爬</button>
					</section>
				{/if}
				<div class="heroes">
					{#each [0, 1, 2] as i}
						{@const h = heroes[i]}
						<button type="button" class="g-card hero" style:--tint={h.tint} aria-pressed={who === i} on:click={() => (change((s) => prefer(s, 'dk.hero', i)), play('tap'))}>
							<img src={artUrl(`hero-${h.id}-${who === i ? 1 : 0}`)} alt="" />
							<b>{h.name} <span class="g-tag">Lv.{lv[i].level}</span></b>
							<span class="g-bar"><i style:width={`${(lv[i].into / lv[i].need) * 100}%`} style:background={h.color}></i></span>
							<small>{heroNotes[i]}</small>
							<small>生命 {LIVES[i] + heroLife(lv[i].level)}{who === i && liveDeck.heroHp ? `（+${liveDeck.heroHp} 在岗）` : ''} · 通关 {num($save, `dk.won.${i}`)} 次</small>
						</button>
					{/each}
				</div>
				<div class="two">
					<section class="g-card">
						<h3>危险 {heat}{heat ? '' : '（普通）'}</h3>
						<div class="step">
							<button type="button" class="g-round" aria-label="低一级" disabled={heat < 1} on:click={() => change((s) => prefer(s, `dk.heat${who}`, heat - 1))}>−</button>
							<div class="g-bar"><i style:width={`${(heat / HEAT_MAX) * 100}%`} style:background="var(--coral)"></i></div>
							<button type="button" class="g-round" aria-label="高一级" disabled={heat >= most} on:click={() => change((s) => prefer(s, `dk.heat${who}`, heat + 1))}>+</button>
						</div>
						<small>{heat ? `${heats.slice(Math.max(0, heat - 3), heat).join('；')}${heat > 3 ? `；以及前 ${heat - 3} 条` : ''}。奖励 +${heat * 12}%` : most ? '奖励照常。' : '通关一次，就打开危险 1，一共 20 级。'}</small>
					</section>
					<section class="g-card mate" data-halo-deck-live-mate>
						<img src={artUrl(`hface-${withMate.id}`)} alt="" />
						<div>
							<b>同行：{heroOf(withMate.id).name} <span class="g-tag">{mateLevel($save, withMate)} 级</span></b>
							<small>{withMate.about(mateLevel($save, withMate))}{#if liveDeck.mateReason} · <b>{liveDeck.mateReason}</b>{/if}</small>
						</div>
						<button type="button" class="g-btn is-small" on:click={() => (tab = 'mates')}>换人</button>
					</section>
				</div>
				{#if boons.length}
					<section class="g-card boons" data-halo-deck-boons>
						<div class="boon-head"><b>今日真活祝愿</b><small>今天用过的 HaloWebUI 功能会化作一条构筑规则，带进本次爬塔</small></div>
						<div class="boon-row">
							{#each boons as b (b.id)}
								<button type="button" class="boon-btn" aria-pressed={activeBoon === b.id} data-halo-deck-boon={b.id} on:click={() => ((chosenBoon = b.id), play('tap'))}>
									<img src={artUrl(b.icon)} alt="" />
									<span><b>{b.name}</b><small>{b.about}</small></span>
								</button>
							{/each}
						</div>
					</section>
				{/if}
				<div class="g-acts">
					<button type="button" class="g-btn is-gold big" on:click={() => start('climb')}>出发</button>
				</div>
				<section class="g-card daily">
					<img src={artUrl('rl-dice')} alt="" />
					<div><b>每日秘境</b><small>今天由 {heroes[daily.hero].name} 出战：{daily.twists.map((id) => twists.find((t) => t.id === id)).map((t) => `${t?.name}（${t?.about}）`).join('；')}。所有牌和宝物都会出现。{dailyBest ? `今天最高 ${dailyBest} 层。` : ''}</small></div>
					<button type="button" class="g-btn is-small is-mint" on:click={() => start('daily')}>{dailyBest ? '再来' : '挑战'}</button>
				</section>
				<label class="fast"><input type="checkbox" checked={fast} on:change={(e) => change((s) => prefer(s, 'dk.fast', e.currentTarget.checked))} />战斗动画快一点</label>
			</div>
		{:else if tab === 'cards'}
			<div class="pad">
				<div class="pills">{#each ['Claude', 'Codex', 'AGY', '通用'] as name, i}<button type="button" class="g-tag" aria-pressed={owner === i} on:click={() => (owner = i)}>{name} {cards.filter((c) => c.by === i && played(c.id)).length}/{cards.filter((c) => c.by === i).length}</button>{/each}</div>
				{#if waiting}<div class="g-acts"><button type="button" class="g-btn is-gold" on:click={collect}><img src={artUrl('icon-coin')} alt="" />熟练奖励 {waiting}</button></div>{/if}
				<div class="lay">
					{#each mine as c (c.id)}
						{@const can = cardOpen($save, c)}
						{@const m = masteryAt(played(c.id))}
						<button type="button" class="one" on:click={() => (open = c)}>
							{#if can}<DeckCard id={c.id} dim={!played(c.id)} />{:else}<span class="lock"><img src={artUrl(`dk-${c.id}`)} alt="" /><b>{c.by < 3 ? `${heroes[c.by].name} ${c.at} 级` : `三人等级共 ${c.at}`}</b></span>{/if}
							<small class="m" data-m={m}>{masteryNames[m]}{m < 5 ? ` ${played(c.id)}/${MASTERY[m]}` : ` ${played(c.id)}`}</small>
						</button>
					{/each}
				</div>
			</div>
		{:else if tab === 'relics'}
			<div class="pad">
				<p class="hint">带着走过的宝物会记在这里，{relics.filter((r) => num($save, `dk.r.${r.id}`)).length} / {relics.length}。</p>
				<div class="grid">
					{#each relics as r (r.id)}
						{@const n = num($save, `dk.r.${r.id}`)}
						{@const can = relicOpen($save, r)}
						<div class="g-card relic" class:is-new={!n}><img src={artUrl(`rl-${r.id}`)} alt="" /><div><b>{n || can ? r.name : '？？？'} <span class="g-tag" style:background={r.rare === 4 ? '#ffb7a6' : rareColors[r.rare]}>{r.rare === 4 ? '首领' : rareNames[r.rare]}</span></b><small>{can ? r.about : `三人等级共 ${r.at} 打开`}{n ? ` · 带过 ${n} 次` : ''}</small></div></div>
					{/each}
				</div>
			</div>
		{:else if tab === 'mates'}
			<div class="pad">
				<p class="hint">每趟能带一位。升到 5 级要的碎片越来越多。排在前面的是最近真在干活的伙伴；休眠的要等网关接上它的渠道才请得来。</p>
				<div class="grid">
					{#each line as { m, duty } (m.id)}
						{@const level = mateLevel($save, m)}
						{@const h = heroOf(m.id)}
						{@const mateLive = deckLiveOf($roster, who, m.id)}
						<div class="g-card relic" class:is-pick={level && withMate.id === m.id} style:--tint={h.tint}>
							<img src={artUrl(`hero-${m.id}-0`)} alt="" class:is-shade={!level} />
							<div><b>{h.name} <span class="g-tag">{level ? `${level} 级` : h.role}</span> <span class="g-tag" class:is-up={duty === 'busy' || duty === 'duty'}>{dutyNames[duty]}</span>{#if mateLive.mateGold > 0} <span class="g-tag is-live" data-halo-deck-mate-live={m.id}>+{mateLive.mateGold} 开局金币</span>{/if}</b><small>{m.about(Math.max(1, level))}{level && level < MATE_MAX ? ` → ${m.about(level + 1)}` : ''}</small>
								<span class="acts">
									{#if level}<button type="button" class="g-btn is-small" disabled={withMate.id === m.id} on:click={() => (change((s) => prefer(s, 'dk.mate', m.id)), play('tap'))}>{withMate.id === m.id ? '同行中' : '带上'}</button>{/if}
									{#if level < MATE_MAX}<button type="button" class="g-btn is-small is-gold" disabled={shards < mateCost(m, level) || (!level && duty === 'rest')} on:click={() => levelUp(m)}><img src={artUrl('icon-star')} alt="碎片" />{mateCost(m, level)} {level ? '升级' : '请来'}</button>{/if}
								</span>
							</div>
						</div>
					{/each}
				</div>
			</div>
		{:else}
			<div class="pad">
				<p class="hint">点一次，以后每一趟都算数（每日秘境里的牌和宝物除外）。三人等级共 {allLevels($save)} 级，最高 {HERO_MAX * 3}。</p>
				<div class="grid">
					{#each talents as t (t.id)}
						{@const level = talentOf($save, t.id)}
						<div class="g-card relic"><img src={artUrl(t.icon)} alt="" /><div><b>{t.name} <span class="g-tag">{level}/{t.max}</span></b><small>{level ? t.about(level) : ''}{level && level < t.max ? ' → ' : ''}{level < t.max ? t.about(level + 1) : ''}</small>
							<span class="acts">{#if level < t.max}<button type="button" class="g-btn is-small is-gold" disabled={shards < talentCost(t, level)} on:click={() => learn(t)}><img src={artUrl('icon-star')} alt="碎片" />{talentCost(t, level)}</button>{:else}<span class="g-tag">满了</span>{/if}</span></div></div>
					{/each}
				</div>
			</div>
		{/if}
	</div>
	{#if refund}
		<div class="g-veil"><div class="g-sheet" role="dialog" aria-label="造船厂关门了">
			<img class="prize" src={artUrl('bld-yard-1')} alt="" />
			<h3>造船厂改成了星牌秘境</h3>
			<p>以前攒的零件、船体和研究都折算退给你，一点没丢：</p>
			<div class="loot"><span><img src={artUrl('icon-star')} alt="碎片" />+{refund.shards}</span>{#if refund.alloy}<span><img src={artUrl('icon-alloy')} alt="合金" />+{refund.alloy}</span>{/if}</div>
			<p><small>怎么玩：挑一个人，在地图上选路往上爬。每打赢一架挑一张新牌，牌组越来越顺，三界之后是首领。倒下也有奖励，下一趟会更强。</small></p>
			<div class="g-acts"><button type="button" class="g-btn is-gold" on:click={takeRefund}>收下</button></div>
		</div></div>
	{:else if open}
		<div class="g-veil"><div class="g-sheet" role="dialog" aria-label={open.name}>
			<h3>{open.name}</h3>
			<div class="lay big-card"><DeckCard id={open.id} /><DeckCard id={open.id} up /></div>
			<p><small>左边是原样，右边是升级以后。打过 {played(open.id)} 次{taken(open.id) < 5 ? `，打到 ${MASTERY[Math.min(4, masteryAt(played(open.id)))]} 次得 ${masteryCoins[Math.min(5, masteryAt(played(open.id)) + 1)]} 星币` : ''}。</small></p>
			<div class="g-acts"><button type="button" class="g-btn is-small" on:click={() => (open = null)}>关上</button></div>
		</div></div>
	{:else if sure}
		<div class="g-veil"><div class="g-sheet" role="dialog" aria-label="重新出发">
			<h3>先把没爬完的结了？</h3><p>重新出发会把上一趟按走到的层数结算，奖励照给。</p>
			<div class="g-acts"><button type="button" class="g-btn" on:click={() => ((sure = null), goOn())}>接着爬上一趟</button><button type="button" class="g-btn is-coral" on:click={() => start(sure ?? 'climb')}>结算，重新出发</button></div>
		</div></div>
	{/if}
{/if}

<style>
	.hall {
		background: linear-gradient(rgba(42, 20, 64, 0.1), rgba(42, 20, 64, 0.45)), var(--bg) center top / cover fixed;
	}
	.money {
		display: flex;
		align-items: center;
		gap: 9px;
		padding: 10px 12px 0;
	}
	.money small {
		padding: 2px 10px;
		border-radius: 999px;
		background: rgba(255, 253, 248, 0.85);
	}
	.pad {
		display: grid;
		gap: 13px;
		padding: 13px 12px 22px;
	}
	.heroes {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 9px;
	}
	.hero {
		display: grid;
		justify-items: center;
		align-content: start;
		gap: 4px;
		padding: 8px 7px 10px;
		background: var(--tint);
		color: var(--ink);
		text-align: center;
		cursor: pointer;
	}
	.hero[aria-pressed='true'] {
		outline: 5px solid var(--gold);
		outline-offset: -1px;
	}
	.hero > img {
		height: clamp(96px, 20dvh, 170px);
		max-width: 100%;
		object-fit: contain;
	}
	.hero b {
		font-size: 15px;
		font-weight: 900;
	}
	.hero .g-bar {
		width: 100%;
	}
	.two,
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(280px, 100%), 1fr));
		gap: 11px;
	}
	h3 {
		margin: 0;
		font-size: 16px;
		font-weight: 900;
	}
	.step {
		display: flex;
		align-items: center;
		gap: 10px;
		margin: 6px 0;
		font-size: 20px;
		font-weight: 900;
	}
	.step .g-bar {
		flex: 1;
	}
	.step button:disabled {
		opacity: 0.35;
	}
	.mate,
	.daily,
	.going,
	.relic {
		display: flex;
		align-items: center;
		gap: 11px;
	}
	.mate > img,
	.daily > img {
		width: 58px;
	}
	.going > img {
		height: 84px;
	}
	.going {
		background: #fff3c4;
	}
	.mate > div,
	.daily > div,
	.going > div,
	.relic > div {
		flex: 1;
		min-width: 0;
	}
	.pad small {
		display: block;
	}
	.pad b {
		font-weight: 900;
	}
	.big {
		min-width: min(300px, 80%);
		min-height: 56px;
		font-size: 21px;
	}
	.fast {
		display: inline-flex;
		align-items: center;
		justify-self: center;
		gap: 7px;
		padding: 4px 12px;
		border-radius: 999px;
		background: rgba(255, 253, 248, 0.85);
		font-size: 13px;
		font-weight: 700;
	}
	.pills {
		display: flex;
		flex-wrap: wrap;
		gap: 7px;
	}
	.pills button {
		min-height: 34px;
		padding: 0 12px;
		color: var(--ink);
		font-size: 13px;
		cursor: pointer;
	}
	.pills [aria-pressed='true'] {
		background: var(--gold);
	}
	.lay {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 16px 13px;
	}
	.one {
		display: grid;
		justify-items: center;
		gap: 4px;
		padding: 0;
		border: 0;
		background: none;
		color: var(--ink);
		cursor: pointer;
	}
	.m {
		padding: 0 9px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #e6dfee;
		color: var(--ink);
		font-weight: 800;
	}
	.m[data-m='2'] {
		background: #f0b48a;
	}
	.m[data-m='3'] {
		background: #d9e4ef;
	}
	.m[data-m='4'] {
		background: #ffd34d;
	}
	.m[data-m='5'] {
		background: linear-gradient(90deg, #ffb3d1, #ffe27a, #9ff0c8, #a8dcff);
	}
	.lock {
		display: grid;
		place-content: center;
		place-items: center;
		gap: 8px;
		width: 112px;
		height: 163px;
		border: 3px dashed var(--ink);
		border-radius: 13px;
		background: rgba(255, 253, 248, 0.6);
		font-size: 12px;
	}
	.lock img {
		width: 62px;
		filter: brightness(0) opacity(0.35);
	}
	.hint {
		margin: 0;
		padding: 5px 13px;
		border-radius: 13px;
		background: rgba(255, 253, 248, 0.88);
		font-size: 13px;
		font-weight: 700;
	}
	.relic > img {
		width: 56px;
		height: 62px;
		object-fit: contain;
	}
	.relic.is-new > img,
	.is-shade {
		filter: brightness(0) opacity(0.3);
	}
	.relic .is-up {
		background: #bff0d6;
	}
	.relic.is-pick {
		background: #fff3c4;
	}
	.is-live {
		background: #ffe48a;
	}
	.boons {
		display: grid;
		gap: 8px;
		background: #fff7dd;
	}
	.boon-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 4px 8px;
	}
	.boon-row {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
		gap: 8px;
	}
	.boon-btn {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 7px 9px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.boon-btn[aria-pressed='true'] {
		background: var(--gold);
	}
	.boon-btn img {
		flex: none;
		width: 30px;
		height: 30px;
		object-fit: contain;
	}
	.boon-btn span {
		min-width: 0;
	}
	.boon-btn b {
		display: block;
		font-size: 13px;
	}
	.boon-btn small {
		font-size: 11.5px;
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin-top: 6px;
	}
	.prize {
		display: block;
		height: 130px;
		margin: -52px auto 0;
	}
	.loot {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 11px;
		margin: 12px 0;
	}
	.loot span {
		display: grid;
		justify-items: center;
		min-width: 78px;
		padding: 6px 11px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
		font-weight: 900;
	}
	.loot img {
		width: 42px;
		height: 42px;
		object-fit: contain;
	}
	.big-card {
		--w: 148px;
		padding: 12px 0;
	}
	@media (max-width: 420px) {
		.going {
			flex-wrap: wrap;
		}
		.money small {
			font-size: 11px;
		}
	}
</style>
