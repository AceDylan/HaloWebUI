<script lang="ts">
	// 星门讨伐 · 装备: what lies in the bag, made stronger with stardust or turned into it.
	import { artUrl } from './art';
	import { BAG_MOST, bagOf, dustOf, type Gear, GEAR_MOST, gearCost, gearDust, gearScore, mainValue, type Plan, putBag, raiseGear, rarities, sets, slots, statText } from './gate-data';
	import { type HeroId, heroOf } from './heroes';
	import { add, change, save } from './save';
	import { buzz, play } from './sfx';

	export let plan: Plan;
	export let bag: Gear[];

	let slot = -1;
	let set = -1;
	let picked = '';
	let melting = false;
	$: dust = dustOf($save);
	$: wearers = new Map(Object.entries(plan.worn).flatMap(([id, ids]) => (ids ?? []).flatMap((gear) => (gear ? [[gear, id as HeroId] as const] : []))));
	$: list = bag.filter((g) => (slot < 0 || g.slot === slot) && (set < 0 || g.set === set)).sort((a, b) => b.rare - a.rare || gearScore(b) - gearScore(a));
	$: one = bag.find((g) => g.id === picked) ?? null;
	$: cost = one ? gearCost(one) : 0;
	$: spare = bag.filter((g) => !g.lock && !wearers.has(g.id) && g.rare < 2 && !g.level);

	function edit(change_: (g: Gear) => Gear) {
		change((s) => putBag(s, bagOf(s).map((g) => (g.id === picked ? change_(g) : g))));
	}
	function raise(times: number) {
		let done = 0;
		change((s) => {
			let g = bagOf(s).find((x) => x.id === picked);
			while (g && done < times && g.level < GEAR_MOST && dustOf(s) >= gearCost(g)) {
				add(s, 'gt.dust.out', gearCost(g));
				g = raiseGear(g, Math.random);
				done++;
			}
			if (g) putBag(s, bagOf(s).map((x) => (x.id === g?.id ? g : x)));
		});
		play(done ? 'level' : 'no');
	}
	function melt(ids: string[]) {
		change((s) => {
			const all = bagOf(s);
			for (const g of all) if (ids.includes(g.id)) add(s, 'gt.dust.in', gearDust(g));
			putBag(s, all.filter((g) => !ids.includes(g.id)));
		});
		picked = '';
		melting = false;
		play('boom');
		buzz(20);
	}
	const n = (x: number) => Math.round(x).toLocaleString('en-US');
</script>

<div class="sum">
	<span class="g-tag"><img src={artUrl('icon-comet')} alt="" />星尘 {n(dust)}</span><span class="g-tag">{bag.length} / {BAG_MOST} 件</span>
	{#if spare.length}<button type="button" class="g-btn is-small" on:click={() => (melting = true)}>分解没用的（{spare.length}）</button>{/if}
</div>
<div class="sum">
	<span class="pills" role="group" aria-label="部位"><button type="button" class="pill" aria-pressed={slot < 0} on:click={() => (slot = -1)}>全部</button>{#each slots as s, i}<button type="button" class="pill" aria-pressed={slot === i} on:click={() => (slot = i)}>{s.name}</button>{/each}</span>
	<select aria-label="套装" bind:value={set}><option value={-1}>所有套装</option>{#each sets as s, i}<option value={i}>{s.name}（二件：{s.two}）</option>{/each}</select>
</div>
{#if list.length}
	<div class="grid">
		{#each list as g (g.id)}
			{@const by = wearers.get(g.id)}
			<button type="button" class="item" style:--c={rarities[g.rare].color} on:click={() => ((picked = g.id), play('tap'))} data-halo-gate-gear={g.id}>
				<img src={artUrl(slots[g.slot].art)} alt={slots[g.slot].name} loading="lazy" />
				<b>+{g.level}</b><small>{sets[g.set].name}</small><small>{statText(g.main, mainValue(g))}</small>
				{#if by}<img class="by" src={artUrl(`hface-${by}`)} alt={`${heroOf(by).name}穿着`} />{/if}
				{#if g.lock}<em>锁</em>{/if}
			</button>
		{/each}
	</div>
{:else}
	<div class="g-wait"><img src={artUrl('gear-3')} alt="" /><span>{bag.length ? '这一类还没有' : '背包是空的。第一次通过星门必掉一件'}</span></div>
{/if}

{#if one}
	{@const s = sets[one.set]}
	<div class="g-veil"><div class="g-sheet" role="dialog" aria-label={`${s.name} ${slots[one.slot].name}`}>
		<img class="big" src={artUrl(slots[one.slot].art)} alt="" />
		<h3>{s.name} · {slots[one.slot].name} +{one.level}</h3>
		<p><span class="g-tag" style:background={rarities[one.rare].color}>{rarities[one.rare].name}</span> <b>{statText(one.main, mainValue(one))}</b></p>
		<ul>{#each one.subs as sub}<li>{statText(sub.stat, sub.value)}{#if sub.ups}<small>（加过 {sub.ups} 次）</small>{/if}</li>{/each}</ul>
		<p><small>二件：{s.two}<br />四件：{s.four}</small></p>
		<p><small>{one.level < GEAR_MOST ? `强化一级要 ${n(cost)} 星尘，每三级副词条变强一次` : '强化满了'}{wearers.has(one.id) ? `。${heroOf(wearers.get(one.id) ?? 'claude').name}穿着` : ''}</small></p>
		<div class="g-acts">
			{#if one.level < GEAR_MOST}<button type="button" class="g-btn is-small is-gold" disabled={dust < cost} on:click={() => raise(1)} data-halo-gate-raise>强化</button><button type="button" class="g-btn is-small is-gold" disabled={dust < cost} on:click={() => raise(3)}>连强三级</button>{/if}
			<button type="button" class="g-btn is-small" on:click={() => edit((g) => ({ ...g, lock: !g.lock }))}>{one.lock ? '解锁' : '锁定'}</button>
			<button type="button" class="g-btn is-small is-coral" disabled={one.lock || wearers.has(one.id)} on:click={() => melt([one?.id ?? ''])}>分解 +{n(gearDust(one))}</button>
			<button type="button" class="g-btn is-small" on:click={() => (picked = '')}>关上</button>
		</div>
	</div></div>
{:else if melting}
	<div class="g-veil"><div class="g-sheet" role="alertdialog" aria-label="分解装备">
		<h3>分解 {spare.length} 件？</h3><p>没穿、没锁、没强化过的蓝色和紫色，换 {n(spare.reduce((sum, g) => sum + gearDust(g), 0))} 星尘。</p>
		<div class="g-acts"><button type="button" class="g-btn is-coral" on:click={() => melt(spare.map((g) => g.id))}>分解</button><button type="button" class="g-btn" on:click={() => (melting = false)}>留着</button></div>
	</div></div>
{/if}

<style>
	button {
		color: var(--ink);
	}
	.sum {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 7px;
	}
	.sum img {
		width: 16px;
		height: 16px;
	}
	.sum .g-btn {
		margin-left: auto;
	}
	.pills {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}
	.pill {
		min-height: 32px;
		padding: 0 10px;
		border: 2.5px solid var(--ink);
		border-radius: 99px;
		background: var(--paper);
		font-size: 13px;
		font-weight: 850;
		cursor: pointer;
	}
	.pill[aria-pressed='true'] {
		background: var(--gold);
	}
	select {
		flex: 1 1 160px;
		min-width: 0;
		padding: 5px 8px;
		border: 2.5px solid var(--ink);
		border-radius: 11px;
		background: #fff;
		color: var(--ink);
		font-size: 13px;
		font-weight: 750;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
		gap: 8px;
	}
	.item {
		position: relative;
		display: grid;
		justify-items: center;
		min-width: 0;
		padding: 7px 3px 6px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: linear-gradient(var(--c) 0 42%, var(--paper) 43%);
		cursor: pointer;
	}
	.item > img:first-child {
		width: 46px;
		height: 46px;
		object-fit: contain;
	}
	.item b {
		font-weight: 900;
	}
	.item small {
		overflow: hidden;
		max-width: 100%;
		color: var(--ink);
		font-size: 11.5px;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.by {
		position: absolute;
		top: 3px;
		right: 3px;
		width: 26px;
		height: 26px;
		border: 2px solid var(--ink);
		border-radius: 50%;
		background: var(--paper);
	}
	.item em {
		position: absolute;
		top: 4px;
		left: 5px;
		padding: 0 4px;
		border: 1.5px solid var(--ink);
		border-radius: 6px;
		background: var(--paper);
		font-size: 10.5px;
		font-style: normal;
		font-weight: 900;
	}
	.big {
		display: block;
		width: 96px;
		margin: -40px auto 0;
	}
	ul {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 3px 10px;
		margin: 8px 0;
		padding: 0;
		font-weight: 800;
		list-style: none;
	}
</style>
