<script lang="ts">
	// 星门讨伐 · 伙伴: what each can do, how far it is trained, what it wears, and what its real work
	// in the gateway adds on top.
	import { artUrl } from './art';
	import { crewOf, dutyNames, type DutyPay, liveOf, roster, takeDuty, wellOf } from './crew-live';
	import { type Gear, elements, fighterOf, fighters, gearScore, grownOf, LEVEL_MOST, mainValue, type Plan, planOf, putPlan, rarities, rise, riseCost, riseGifts, RISE_MOST, riseReady, sets, type Sheet, slots, soulsOf, statText, wornBy } from './gate-data';
	import { kits } from './gate-kits';
	import { type HeroId, heroOf } from './heroes';
	import { change, coinsOf, save } from './save';
	import { buzz, play } from './sfx';
	import type { Place } from './ui';

	export let sheets: Map<HeroId, Sheet>;
	export let awake: Set<HeroId>;
	export let plan: Plan;
	export let bag: Gear[];
	export let waiting: Array<DutyPay & { day: string }>;
	export let go: (place: Place) => void;

	let picked: HeroId = plan.team[0] ?? 'claude';
	let slot = -1;
	let got: DutyPay[] = [];
	$: points = waiting.reduce((n, one) => n + one.points, 0);
	$: list = [...fighters].sort((a, b) => Number(awake.has(b.id)) - Number(awake.has(a.id)) || (sheets.get(b.id)?.power ?? 0) - (sheets.get(a.id)?.power ?? 0));
	$: own = fighterOf(picked);
	$: hero = heroOf(picked);
	$: sheet = sheets.get(picked);
	$: grown = grownOf($save, picked);
	$: cost = grown.rise < RISE_MOST ? riseCost(grown.rise) : null;
	$: souls = soulsOf($save, picked);
	$: now = crewOf(picked, $roster);
	$: live = liveOf(now);
	$: worn = wornBy(plan, bag, picked);
	$: kit = kits[picked];
	$: moves = [{ kind: '普攻', ...kit.basic }, { kind: '战技', ...kit.skill }, { kind: '终结技', ...kit.ult }, { kind: '习惯', ...kit.habit }];
	$: wearers = new Map(Object.entries(plan.worn).flatMap(([id, ids]) => (ids ?? []).flatMap((gear) => (gear ? [[gear, id as HeroId] as const] : []))));
	$: choices = slot < 0 ? [] : bag.filter((g) => g.slot === slot).sort((a, b) => gearScore(b) - gearScore(a));
	$: counts = sets.map((set, i) => ({ set, n: worn.filter((g) => g?.set === i).length })).filter((one) => one.n > 1);

	function fetch() {
		const list = waiting;
		change((s) => (got = takeDuty(s, list)));
		play('chest');
		buzz(40);
	}
	function up() {
		let done = false;
		change((s) => (done = rise(s, picked)));
		play(done ? 'level' : 'no');
		if (done) buzz(40);
	}
	/** Off whoever wore it, and on. */
	function wear(ids: Array<string | null>) {
		change((s) => {
			const p = planOf(s);
			const taken = new Set(ids.filter(Boolean));
			const next = Object.fromEntries(Object.entries(p.worn).map(([id, had]) => [id, (had ?? []).map((gear) => (gear && taken.has(gear) ? null : gear))]));
			putPlan(s, { ...p, worn: { ...next, [picked]: slots.map((_, i) => ids[i] ?? null) } });
		});
		play('snap');
	}
	function choose(g: Gear | null) {
		wear(worn.map((had, i) => (i === slot ? (g?.id ?? null) : (had?.id ?? null))));
		slot = -1;
	}
	/** The best of what nobody else wears. */
	function dress() {
		wear(slots.map((_, i) => bag.filter((g) => g.slot === i && (!wearers.has(g.id) || wearers.get(g.id) === picked)).sort((a, b) => gearScore(b) + mainValue(b) / 20 - gearScore(a) - mainValue(a) / 20)[0]?.id ?? null));
	}
	const n = (x: number) => Math.round(x).toLocaleString('en-US');
</script>

<section class="g-card pay">
	<img src={artUrl('icon-ticket')} alt="" />
	<div><b>出勤</b><small>伙伴在网关和 HaloWebUI 里真干了活，就攒出勤分：1 分换 10 点经验，每 20 分一颗魂晶。七天内都能补收。</small></div>
	<button type="button" class="g-btn is-small is-gold" disabled={!points} on:click={fetch} data-halo-gate-duty>{points ? `收 ${n(points)} 分` : '收过了'}</button>
</section>
{#if got.length}<p class="g-note told" aria-live="polite">{got.slice(0, 6).map((one) => `${heroOf(one.id).name} +${n(one.points * 10)} 经验`).join('，')}{got.length > 6 ? ` 等 ${got.length} 位` : ''}</p>{/if}

<div class="faces" role="group" aria-label="选一位伙伴">
	{#each list as f (f.id)}
		<button type="button" class="face" aria-pressed={picked === f.id} class:is-off={!awake.has(f.id)} on:click={() => ((picked = f.id), (slot = -1), play('tap'))} data-halo-gate-hero={f.id}>
			<img src={artUrl(`hface-${f.id}`)} alt="" loading="lazy" /><b>{heroOf(f.id).name}</b><small>{awake.has(f.id) ? `${grownOf($save, f.id).level} 级` : '休眠'}</small>
			<img class="el" src={artUrl(`el-${f.el}`)} alt={elements[f.el].name} />
			{#if awake.has(f.id) && riseReady($save, f.id)}<i aria-label="可以突破"></i>{/if}
		</button>
	{/each}
</div>

{#if sheet}
	<section class="g-card one" style:--tint={hero.tint} aria-label={hero.name}>
		<div class="pic"><img src={artUrl(`hero-${picked}-${awake.has(picked) ? 1 : 0}`)} alt="" class:is-off={!awake.has(picked)} /></div>
		<div class="text">
			<h3>{hero.name}<small>{hero.role}</small></h3>
			<p class="tags"><span class="g-tag"><img src={artUrl(`el-${own.el}`)} alt="" />{elements[own.el].name}</span><span class="g-tag">{own.job}</span><span class="g-tag">{dutyNames[now?.duty ?? 'standby']}</span><span class="g-tag">战力 {n(sheet.power)}</span></p>
			<p class="lv"><b>{grown.level} 级</b><span class="g-bar"><i style:width={`${(grown.into / grown.need) * 100}%`}></i></span><small>{grown.level >= LEVEL_MOST ? '满级' : grown.level >= grown.cap ? '突破后再升' : `${n(grown.into)} / ${n(grown.need)}`}</small></p>
			{#if cost}
				<div class="rise">
					<button type="button" class="g-btn is-small is-coral" disabled={!riseReady($save, picked)} on:click={up} data-halo-gate-rise>突破 {grown.rise + 1}</button>
					<small>{grown.level < grown.cap ? `到 ${grown.cap} 级可以突破。` : ''}魂晶 {souls} / {cost.souls}，星币 {n(Math.min(coinsOf($save), cost.coins))} / {n(cost.coins)}。等级上限 +10，{riseGifts[grown.rise]}</small>
				</div>
			{:else}<small>六次突破都做完了</small>{/if}
			{#if !awake.has(picked)}<p class="sleep">网关现在没有它的渠道，近 30 天也没用过，所以在休眠。网关里接上就会醒。</p>{/if}
		</div>
		<dl class="stats">
			<div><dt>生命</dt><dd>{n(sheet.hp)}</dd></div><div><dt>攻击</dt><dd>{sheet.atk}</dd></div><div><dt>防御</dt><dd>{sheet.def}</dd></div><div><dt>速度</dt><dd>{sheet.spd}</dd></div>
			<div><dt>暴击率</dt><dd>{sheet.crit}%</dd></div><div><dt>暴击伤害</dt><dd>{sheet.cdmg}%</dd></div><div><dt>破韧</dt><dd>{sheet.brk}%</dd></div><div><dt>属性伤害</dt><dd>{sheet.el}%</dd></div>
		</dl>
		<div class="live">
			<b>真实表现带来的加成</b>
			<ul><li><span>攻击 +{live.atk}%</span><small>{live.why.atk}</small></li><li><span>速度 +{live.spd}</span><small>{live.why.spd}</small></li><li><span>暴击率 +{live.crit}%</span><small>{live.why.crit}</small></li></ul>
			<small>{now && wellOf(now.calls.week) !== null ? `近 7 天调用 ${n(now.calls.week.n)} 次。` : ''}<button type="button" class="link" on:click={() => go('crew')}>去调度塔看它今天干了什么</button></small>
		</div>
		<div class="gear">
			<div class="head"><b>装备</b><button type="button" class="g-btn is-small" disabled={!bag.length} on:click={dress} data-halo-gate-dress>一键穿戴</button></div>
			<div class="slots">
				{#each slots as one, i}
					{@const g = worn[i]}
					<button type="button" class="slot" aria-pressed={slot === i} aria-label={`${one.name}：${g ? `${sets[g.set].name} +${g.level}` : '空'}`} style:background={g ? `${rarities[g.rare].color}55` : ''} on:click={() => (slot = slot === i ? -1 : i)} data-halo-gate-slot={i}>
						<img src={artUrl(one.art)} alt="" class:is-off={!g} /><b>{g ? `+${g.level}` : one.name}</b><small>{g ? statText(g.main, mainValue(g)) : '没穿'}</small>
					</button>
				{/each}
			</div>
			{#each counts as one}<small class="set"><b>{one.set.name}</b> 二件：{one.set.two}{#if one.n > 3}；四件：{one.set.four}{/if}</small>{/each}
			{#if slot >= 0}
				<div class="choices">
					{#if worn[slot]}<button type="button" class="g-btn is-small" on:click={() => choose(null)}>脱下</button>{/if}
					{#each choices.slice(0, 24) as g (g.id)}
						{@const by = wearers.get(g.id)}
						<button type="button" class="choice" aria-pressed={worn[slot]?.id === g.id} style:--c={rarities[g.rare].color} on:click={() => choose(g)}>
							<b>{sets[g.set].name} +{g.level}</b><span>{statText(g.main, mainValue(g))}</span><small>{g.subs.map((sub) => statText(sub.stat, sub.value)).join('，')}</small>{#if by}<em>{heroOf(by).name}穿着</em>{/if}
						</button>
					{:else}<small>还没有{slots[slot].name}。打星门和星核矿会掉。</small>{/each}
				</div>
			{/if}
		</div>
		<dl class="kit">
			{#each moves as one}<div><dt>{one.kind} · {one.name}</dt><dd>{one.about}</dd></div>{/each}
		</dl>
	</section>
{/if}

<style>
	button {
		color: var(--ink);
	}
	.pay {
		display: flex;
		align-items: center;
		gap: 11px;
		background: linear-gradient(120deg, #fff3c4, #ffe0c9);
	}
	.pay img {
		width: 48px;
	}
	.pay div {
		flex: 1;
		min-width: 0;
	}
	.pay b {
		display: block;
		font-size: 15.5px;
		font-weight: 900;
	}
	.pay .g-btn {
		flex: none;
	}
	.told {
		border: 2.5px solid var(--ink);
		border-radius: 14px;
	}
	.faces {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(70px, 1fr));
		gap: 7px;
	}
	.face {
		position: relative;
		display: grid;
		justify-items: center;
		min-width: 0;
		padding: 5px 2px 4px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		cursor: pointer;
	}
	.face[aria-pressed='true'] {
		background: var(--gold);
	}
	.face > img:first-child {
		width: 46px;
		height: 46px;
		object-fit: cover;
	}
	.face.is-off > img:first-child,
	img.is-off {
		filter: grayscale(1);
		opacity: 0.5;
	}
	.face b {
		overflow: hidden;
		max-width: 100%;
		font-size: 12px;
		font-weight: 850;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.face small {
		font-size: 11px;
	}
	.face .el {
		position: absolute;
		top: 2px;
		right: 2px;
		width: 18px;
		height: 18px;
	}
	.face > i {
		position: absolute;
		top: -5px;
		left: -4px;
		width: 14px;
		height: 14px;
		border: 2px solid var(--ink);
		border-radius: 50%;
		background: var(--coral);
	}
	.one {
		display: grid;
		gap: 12px;
	}
	.pic {
		display: grid;
		height: 190px;
		place-items: end center;
		margin: -12px -12px 0;
		border-bottom: 3px solid var(--ink);
		border-radius: 16px 16px 0 0;
		background: radial-gradient(circle at 50% 110%, #fff 0 34%, transparent 35%), var(--tint);
	}
	.pic img {
		height: 184px;
		max-width: 96%;
		object-fit: contain;
		object-position: 50% 100%;
	}
	h3 {
		margin: 0;
		font-size: 20px;
		font-weight: 900;
	}
	h3 small {
		margin-left: 8px;
		font-size: 13px;
	}
	.text p {
		margin: 6px 0 0;
	}
	.tags {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}
	.tags img {
		width: 15px;
		height: 15px;
	}
	.lv {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.lv b {
		font-size: 15px;
		font-weight: 900;
		white-space: nowrap;
	}
	.lv .g-bar {
		flex: 1;
	}
	.rise {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-top: 9px;
	}
	.rise .g-btn {
		flex: none;
	}
	.sleep {
		padding: 7px 11px;
		border-radius: 12px;
		background: #e8e0f2;
		font-size: 12.5px;
		font-weight: 700;
	}
	.stats {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 6px;
		margin: 0;
	}
	.stats div {
		padding: 4px 2px;
		border-radius: 11px;
		background: #f0e8ff;
		text-align: center;
	}
	dt {
		font-size: 11px;
		font-weight: 700;
		opacity: 0.8;
	}
	dd {
		margin: 0;
		font-size: 14.5px;
		font-weight: 900;
		font-variant-numeric: tabular-nums;
	}
	.live {
		padding: 9px 11px;
		border: 2.5px solid var(--ink);
		border-radius: 15px;
		background: #dff7ee;
	}
	.live ul {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;
		margin: 5px 0;
		padding: 0;
		list-style: none;
	}
	.live li span {
		display: block;
		font-weight: 900;
	}
	.link {
		padding: 4px 0;
		border: 0;
		background: none;
		font-size: 12px;
		font-weight: 800;
		text-decoration: underline;
		cursor: pointer;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 7px;
		font-size: 15px;
	}
	.slots {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 7px;
	}
	.slot {
		display: grid;
		justify-items: center;
		min-width: 0;
		padding: 6px 2px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: #f3eefb;
		cursor: pointer;
	}
	.slot[aria-pressed='true'] {
		box-shadow: 0 0 0 3px var(--gold);
	}
	.slot img {
		width: 42px;
		height: 42px;
		object-fit: contain;
	}
	.slot b {
		font-weight: 900;
	}
	.slot small {
		color: var(--ink);
		font-size: 11px;
		text-align: center;
	}
	.set {
		display: block;
		margin-top: 6px;
	}
	.choices {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 210px), 1fr));
		gap: 7px;
		margin-top: 9px;
	}
	.choice {
		position: relative;
		padding: 6px 10px;
		border: 2.5px solid var(--ink);
		border-left: 9px solid var(--c);
		border-radius: 13px;
		background: var(--paper);
		text-align: left;
		cursor: pointer;
	}
	.choice[aria-pressed='true'] {
		background: #fff0bd;
	}
	.choice b,
	.choice span,
	.choice small {
		display: block;
	}
	.choice span {
		font-weight: 800;
	}
	.choice em {
		position: absolute;
		top: 5px;
		right: 8px;
		font-size: 11px;
		font-style: normal;
		font-weight: 800;
		opacity: 0.75;
	}
	.kit {
		display: grid;
		gap: 7px;
		margin: 0;
	}
	.kit dt {
		font-size: 13.5px;
		font-weight: 900;
		opacity: 1;
	}
	.kit dd {
		font-size: 13px;
		font-weight: 600;
	}
	@media (min-width: 680px) {
		.one {
			grid-template-columns: 230px 1fr;
		}
		.pic {
			grid-row: span 2;
			height: auto;
			min-height: 230px;
			margin: -12px 0 0 -12px;
			border-right: 3px solid var(--ink);
			border-radius: 16px 0 16px 0;
		}
		.live,
		.gear,
		.kit {
			grid-column: 1 / -1;
		}
		.kit {
			grid-template-columns: 1fr 1fr;
		}
	}
</style>
