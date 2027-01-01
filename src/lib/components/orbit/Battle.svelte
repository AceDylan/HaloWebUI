<script lang="ts">
	// The scene of a running task: who works on the left, what stands in the way on the right, and a
	// blow for every step really taken (battle.ts). It only shows: what can be pressed comes in by
	// the slots. Between two reports nothing happens in it; the sky drifts and the ship bobs for a
	// fine pointer only, and not while nobody is there (a touch screen would paint for hours).
	import { onDestroy, tick } from 'svelte';
	import { fly, scale } from 'svelte/transition';
	import { motionRest } from '$lib/components/scifi/motion-rest';
	import { artUrl } from './art';
	import type { Blow, FightView } from './battle';
	import { save } from './save';
	import { play, setMuted } from './sfx';
	import { calm } from './ui';

	type Fighter = { art: string; name: string; state: 'on' | 'ok' | 'wait' | 'stuck' };

	export let view: FightView;
	/** one pilot on a ship … */
	export let hero: { pilot: string; craft: string; pet?: string } | null = null;
	/** … or a party */
	export let party: Fighter[] = [];
	/** what whoever is working says */
	export let say = '';
	export let mood: 'fight' | 'pause' | 'quiet' | 'won' | 'lost' = 'fight';
	/** inside a card that has a head and buttons of its own */
	export let mini = false;
	/** what the whole of it shows, in words */
	export let label: string;
	/** pause: why it stands still */
	export let halt = '暂停 · 等你';
	/** something met on the way, to be tapped */
	export let met: { art: string; label: string; onOpen: () => void } | null = null;

	let field: HTMLElement;
	let heroEl: HTMLElement | undefined;
	let partyEl: HTMLElement | undefined;
	let foeEl: HTMLElement | undefined;
	let shot: HTMLImageElement;
	let burst: SVGElement;

	let shown = view;
	let busy = false;
	let alive = true;
	let queue: Blow[] = [];
	let call = '';
	let tags: Array<{ id: number; text: string; icon: string; color: string; lane: number }> = [];
	let tagId = 0;
	$: if (!busy) shown = view;

	onDestroy(() => (alive = false));
	const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
	const moves = () => typeof field?.animate === 'function' && !calm() && document.visibilityState !== 'hidden';
	const run = (el: Element | undefined | null, frames: Parameters<Element['animate']>[0], ms: number, easing = 'ease-out') =>
		el?.animate(frames, { duration: ms, easing }).finished.catch(() => {}) ?? Promise.resolve();

	/** Strikes them one after the other; where nothing moves the scene is simply at the last one. */
	export async function strike(blows: Blow[]) {
		if (!blows.length || !moves()) return;
		queue = [...queue, ...blows].slice(-8);
		if (busy) return;
		busy = true;
		try {
			while (alive && queue.length && moves()) await land(queue.shift() as Blow);
		} finally {
			queue = [];
			busy = false;
			shown = view;
		}
	}

	async function land(blow: Blow) {
		shown = blow.before;
		await tick();
		const from = partyEl?.querySelector<HTMLElement>('.is-on') ?? heroEl;
		if (!foeEl || !from || !shot) return;
		const left = (from === heroEl ? 0 : (partyEl?.offsetLeft ?? 0)) + from.offsetLeft;
		const top = (from === heroEl ? 0 : (partyEl?.offsetTop ?? 0)) + from.offsetTop;
		const a = { x: left + from.offsetWidth * 0.82, y: top + from.offsetHeight * 0.5 };
		const b = { x: foeEl.offsetLeft + foeEl.offsetWidth * 0.3, y: foeEl.offsetTop + foeEl.offsetHeight * 0.42 };
		shot.src = artUrl(blow.icon);
		await run(
			shot,
			[
				{ opacity: 1, transform: `translate(${a.x}px,${a.y}px) scale(.5)` },
				{ opacity: 1, transform: `translate(${b.x}px,${b.y}px) scale(1.1) rotate(300deg)` }
			],
			330,
			'cubic-bezier(.5,0,.9,.6)'
		);
		if (!alive) return;
		burst.style.left = `${b.x - 24}px`;
		burst.style.top = `${b.y - 34}px`;
		burst.style.color = blow.color;
		void run(burst, [{ opacity: 1, transform: 'scale(.3)' }, { opacity: 1, transform: 'scale(1.1)', offset: 0.5 }, { opacity: 0, transform: 'scale(1.3)' }], 380);
		const body = foeEl.querySelector('img');
		if (blow.failed) {
			void run(body, [{ transform: 'none' }, { transform: 'translateX(-64px) scale(1.12)' }, { transform: 'none' }], 420);
			void run(from, [{ transform: 'none' }, { transform: 'translateX(-9px) rotate(-3deg)' }, { transform: 'translateX(6px)' }, { transform: 'none' }], 460);
		} else {
			void run(body, [{ transform: 'none' }, { transform: 'translateX(13px) rotate(5deg) scale(.94,1.05)' }, { transform: 'none' }], 260);
		}
		if (blow.tag) {
			const id = ++tagId;
			tags = [...tags, { id, text: blow.tag, icon: blow.icon, color: blow.color, lane: id % 3 }].slice(-3);
			setTimeout(() => alive && (tags = tags.filter((t) => t.id !== id)), 1500);
		}
		if (blow.fell) {
			const life = [...blow.before.life];
			life[life.indexOf(null)] = blow.color;
			shown = { ...blow.before, life };
			call = blow.fell;
			await run(body, [{ opacity: 1, transform: 'none' }, { opacity: 1, transform: 'scale(1.25) rotate(8deg)' }, { opacity: 0, transform: 'scale(.2) rotate(60deg)' }], 520);
			shown = blow.view;
			await wait(800);
			call = '';
		} else {
			shown = blow.view;
			await wait(180);
		}
	}

	/** A tap on the foe: a little star of one's own. It counts for nothing. */
	async function poke() {
		setMuted($save.pref.mute === true);
		play('hit');
		if (!moves() || busy) return;
		void run(foeEl?.querySelector('img'), [{ transform: 'none' }, { transform: 'translateX(8px) rotate(4deg)' }, { transform: 'none' }], 220);
	}
</script>

<section
	class="battle not-prose halo-own-size"
	class:is-mini={mini}
	class:is-party={party.length > 0}
	class:is-still={$motionRest}
	data-mood={mood}
	style:--n={party.length}
	data-halo-battle={shown.key}
	aria-label={label}
>
	<div class="field" bind:this={field}>
		<div class="sky" aria-hidden="true">
			{#each [0, 1, 2, 3, 4] as i (i)}<img src={artUrl(`space-${shown.sky}`)} alt="" />{/each}
		</div>
		{#if met}
			<button type="button" class="met" title={met.label} aria-label={met.label} on:click={met.onOpen}>
				<img src={artUrl(met.art)} alt="" /><i>!</i>
			</button>
		{:else}
			<img class="far" src={artUrl(`planet-${shown.planet}`)} alt="" />
		{/if}
		<div class="shade" aria-hidden="true"></div>

		<div class="hud">
			{#if $$slots.who}<div class="who"><slot name="who" /></div>{/if}
			<div class="life">
				<p><b>{shown.title}</b><span>{shown.left}</span></p>
				<div class="bar" aria-hidden="true">
					{#each shown.life as piece, i (i)}<i class:is-hit={piece} style:--c={piece}></i>{/each}
				</div>
			</div>
			{#if $$slots.clock}<div class="clock"><slot name="clock" /></div>{/if}
		</div>

		{#if hero}
			<div class="hero" bind:this={heroEl} aria-hidden="true">
				<div class="bob">
					<img class="pilot" src={artUrl(hero.pilot)} alt="" />
					{#if hero.pet}<img class="pet" src={artUrl(hero.pet)} alt="" />{/if}
					<img class="craft" src={artUrl(hero.craft)} alt="" />
					{#if mood === 'quiet'}<img class="anchor" src={artUrl('icon-anchor')} alt="" />{/if}
				</div>
			</div>
		{:else}
			<ul class="party" bind:this={partyEl}>
				{#each party as one (one.art + one.name)}
					<li class="is-{one.state}"><img src={artUrl(one.art)} alt="" /><span>{one.name}</span></li>
				{/each}
			</ul>
		{/if}

		{#if mood === 'won'}
			<div class="foe is-chest" bind:this={foeEl}><img src={artUrl('icon-chest')} alt="" /></div>
		{:else}
			<!-- a tap is play only: nothing to reach by keyboard, nothing to read out -->
			<button type="button" class="foe" class:is-boss={shown.foe.boss} bind:this={foeEl} tabindex="-1" aria-hidden="true" on:click={poke}>
				{#key shown.key}
					<img in:fly={{ x: calm() ? 0 : 150, duration: calm() ? 0 : 420 }} src={artUrl(shown.foe.art)} alt="" />
				{/key}
			</button>
		{/if}

		{#if say}<div class="say" aria-live="polite"><span>{say}</span></div>{/if}

		<img class="shot" bind:this={shot} src={artUrl('icon-star')} alt="" />
		<svg class="burst" bind:this={burst} viewBox="-50 -50 100 100" aria-hidden="true">
			<path d="M0-46 10-18 38-32 24-6 48 6 20 14 28 42 4 24-14 46-16 18-46 20-26 0-44-24-16-18Z" />
		</svg>
		{#each tags as one (one.id)}
			<span class="tag" style:--c={one.color} style:--lane={one.lane} in:scale={{ start: 0.6, duration: 160 }} out:fly={{ y: -14, duration: 260 }}>
				<img src={artUrl(one.icon)} alt="" />{one.text}
			</span>
		{/each}
		{#if call}<div class="call" in:scale={{ start: 0.5, duration: 260 }} out:fly={{ y: -18, duration: 240 }}><b>{call}</b></div>{/if}
		{#if mood === 'pause'}<div class="stop"><b>{halt}</b></div>{/if}

		{#if $$slots.side}<div class="side"><slot name="side" /></div>{/if}
		{#if $$slots.bar}<div class="tools"><slot name="bar" /></div>{/if}
	</div>
</section>

<style>
	.battle {
		--ink: #2a1440;
		--cream: #fff8e6;
		container-type: inline-size;
		width: 100%;
		min-width: 0;
		overflow: hidden;
		border: 3px solid var(--ink);
		border-radius: 22px;
		background: #1d1146;
		box-shadow:
			0 4px 0 var(--ink),
			0 14px 30px rgba(42, 20, 64, 0.26);
		color: #fff;
		line-height: 1.35;
		text-align: left;
		user-select: none;
		-webkit-tap-highlight-color: transparent;
	}
	:global(.dark) .battle {
		border-color: #6a4f96;
		box-shadow: 0 4px 0 #12082a;
	}
	.field {
		--hero: 186px;
		--foe: 132px;
		--boss: 202px;
		--base: 58px;
		position: relative;
		height: 272px;
		overflow: hidden;
	}
	img {
		display: block;
		max-width: none;
		margin: 0;
	}
	/* the painting turned over every other time: it has no seam then */
	.sky {
		position: absolute;
		inset: 0 auto 0 0;
		display: flex;
		animation: battle-drift 46s linear infinite;
	}
	.sky img {
		width: 400px;
		height: 400px;
		flex: none;
	}
	.sky img + img {
		margin-left: -1px;
	}
	.sky img:nth-child(even) {
		transform: scaleX(-1);
	}
	.far,
	.met {
		position: absolute;
		top: 60px;
		right: 25%;
		width: 96px;
	}
	.far {
		opacity: 0.85;
		filter: brightness(0.82);
	}
	.met {
		z-index: 4;
		width: 78px;
		animation: battle-met 1.6s ease-in-out 4;
	}
	.met img {
		width: 100%;
		filter: drop-shadow(0 0 7px #ffe27a);
	}
	.met i {
		position: absolute;
		top: -4px;
		right: -2px;
		display: grid;
		width: 24px;
		height: 24px;
		place-items: center;
		border: 2.5px solid var(--ink);
		border-radius: 50%;
		background: #ff5d7a;
		font-size: 14px;
		font-style: normal;
		font-weight: 900;
	}
	.shade {
		position: absolute;
		inset: 0;
		background: linear-gradient(180deg, rgba(20, 8, 50, 0.55), rgba(20, 8, 50, 0) 34%, rgba(20, 8, 50, 0) 62%, rgba(20, 8, 50, 0.72));
	}
	.hud {
		position: absolute;
		z-index: 6;
		top: 9px;
		right: 10px;
		left: 10px;
		display: flex;
		align-items: flex-start;
		gap: 9px;
	}
	.who {
		display: flex;
		min-width: 0;
		max-width: 46%;
		flex: none;
		align-items: center;
	}
	.life {
		min-width: 0;
		flex: 1;
	}
	.life p {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		margin: 0;
		font-size: 11.5px;
		font-variant-numeric: tabular-nums;
		font-weight: 700;
		text-shadow:
			0 1px 0 var(--ink),
			0 0 5px var(--ink);
		white-space: nowrap;
	}
	.life b {
		overflow: hidden;
		font-weight: 800;
		text-overflow: ellipsis;
	}
	.bar {
		display: flex;
		gap: 2px;
		margin-top: 4px;
		padding: 2.5px;
		border: 2.5px solid var(--ink);
		border-radius: 9px;
		background: #150a30;
	}
	.bar i {
		height: 10px;
		flex: 1;
		border-radius: 3px;
		background: linear-gradient(#ff8b7a, #ef3f55);
	}
	.bar .is-hit {
		background: var(--c);
		opacity: 0.6;
	}
	.clock {
		flex: none;
	}
	.hero {
		position: absolute;
		z-index: 3;
		bottom: var(--base);
		left: 20px;
		width: var(--hero);
		height: calc(var(--hero) * 0.82);
	}
	.bob {
		position: absolute;
		inset: 0;
		animation: battle-bob 2.8s ease-in-out infinite;
	}
	.pilot {
		position: absolute;
		bottom: 24%;
		left: 27%;
		height: 80%;
	}
	.craft {
		position: absolute;
		bottom: 0;
		left: 0;
		width: 100%;
	}
	.pet {
		position: absolute;
		bottom: 46%;
		left: 2%;
		width: 26%;
	}
	.anchor {
		position: absolute;
		right: -4px;
		bottom: -10px;
		width: 44px;
	}
	.party {
		position: absolute;
		z-index: 3;
		bottom: var(--base);
		left: 12px;
		display: flex;
		align-items: flex-end;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.party li {
		width: 82px;
		flex: none;
		text-align: center;
	}
	.party img {
		height: 94px;
		margin: 0 auto;
		filter: brightness(0.66) saturate(0.7);
	}
	.party span {
		position: relative;
		display: inline-block;
		max-width: 100%;
		margin-top: -5px;
		padding: 1px 7px;
		overflow: hidden;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #d9cdee;
		color: var(--ink);
		font-size: 10.5px;
		font-weight: 800;
		text-overflow: ellipsis;
		white-space: nowrap;
		vertical-align: bottom;
	}
	.party .is-on,
	.party .is-stuck {
		z-index: 2;
		width: 106px;
	}
	.party .is-on img {
		height: 130px;
		filter: none;
	}
	.party .is-on span {
		background: #ffc83d;
	}
	.party .is-ok img {
		filter: none;
	}
	.party .is-ok span {
		background: #b9f3c6;
	}
	.party .is-stuck img {
		height: 120px;
		filter: none;
	}
	.party .is-stuck span {
		background: #ffb0a4;
	}
	.foe {
		position: absolute;
		z-index: 3;
		right: 32px;
		bottom: calc(var(--base) + 8px);
		width: var(--foe);
		cursor: default;
	}
	.foe img {
		width: 100%;
	}
	.foe.is-boss {
		right: 14px;
		bottom: var(--base);
		width: var(--boss);
	}
	.foe.is-chest {
		width: calc(var(--foe) * 0.95);
		animation: battle-met 0.7s ease-out 2;
	}
	.say {
		position: absolute;
		z-index: 5;
		top: 72px;
		left: calc(var(--hero) + 22px);
		max-width: min(300px, 42%);
		padding: 7px 12px;
		border: 2.5px solid var(--ink);
		border-radius: 15px;
		background: var(--cream);
		box-shadow: 0 2.5px 0 var(--ink);
		color: var(--ink);
		font-size: 13px;
		font-weight: 600;
	}
	.say span {
		display: -webkit-box;
		overflow: hidden;
		overflow-wrap: anywhere;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 3;
		line-clamp: 3;
	}
	.say::after {
		position: absolute;
		bottom: 12px;
		left: -8px;
		width: 12px;
		height: 12px;
		border: solid var(--ink);
		border-width: 0 0 2.5px 2.5px;
		background: inherit;
		content: '';
		transform: rotate(45deg);
	}
	.battle.is-party:not(.is-mini) .field {
		height: 300px;
	}
	.is-party .say {
		top: 50px;
		right: calc(var(--foe) + 52px);
		left: auto;
	}
	.is-party:not(.is-mini) .say span {
		-webkit-line-clamp: 2;
		line-clamp: 2;
	}
	.is-party .say::after {
		display: none;
	}
	.shot {
		position: absolute;
		z-index: 5;
		top: 0;
		left: 0;
		width: 38px;
		height: 38px;
		opacity: 0;
		pointer-events: none;
	}
	.burst {
		position: absolute;
		z-index: 5;
		width: 92px;
		height: 92px;
		opacity: 0;
		pointer-events: none;
	}
	.burst path {
		fill: currentColor;
		stroke: var(--ink);
		stroke-linejoin: round;
		stroke-width: 4;
	}
	.tag {
		position: absolute;
		z-index: 6;
		right: calc(var(--foe) * 0.78 + 32px);
		bottom: calc(var(--base) + 8px + var(--lane) * 31px);
		display: inline-flex;
		max-width: 46%;
		align-items: center;
		gap: 3px;
		padding: 2px 10px 2px 4px;
		overflow: hidden;
		border: 2.5px solid var(--ink);
		border-radius: 999px;
		background: var(--c);
		color: var(--ink);
		font-size: 12px;
		font-weight: 800;
		pointer-events: none;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.tag img {
		width: 19px;
		height: 19px;
		flex: none;
	}
	.call,
	.stop {
		position: absolute;
		z-index: 7;
		inset: 0;
		display: grid;
		place-items: center;
		pointer-events: none;
	}
	.call b,
	.stop b {
		padding: 8px 22px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: #ffc83d;
		box-shadow: 0 4px 0 var(--ink);
		color: var(--ink);
		font-size: 19px;
		font-weight: 900;
		transform: rotate(-3deg);
	}
	.stop {
		z-index: 4;
		place-items: center end;
		background: rgba(20, 8, 50, 0.38);
	}
	.stop b {
		margin: 70px 22px 0 0;
		background: #d9c9ff;
		font-size: 15px;
	}
	[data-mood='quiet'] .craft,
	[data-mood='quiet'] .pilot,
	[data-mood='quiet'] .foe img,
	[data-mood='quiet'] .sky {
		opacity: 0.68;
	}
	.side {
		position: absolute;
		z-index: 6;
		right: 10px;
		bottom: 12px;
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.tools {
		position: absolute;
		z-index: 6;
		bottom: 10px;
		left: 10px;
		display: flex;
		align-items: center;
		gap: 7px;
	}

	/* what goes into the slots: one look, whoever brings it */
	.battle :global(.b-btn) {
		display: flex;
		min-height: 38px;
		align-items: center;
		justify-content: center;
		gap: 5px;
		padding: 0 12px 0 7px;
		border: 2.5px solid var(--ink);
		border-radius: 13px;
		background: var(--cream);
		box-shadow: 0 3px 0 var(--ink);
		color: var(--ink);
		font-size: 12.5px;
		font-weight: 800;
		white-space: nowrap;
	}
	.battle :global(.b-btn:active) {
		box-shadow: 0 1px 0 var(--ink);
		transform: translateY(2px);
	}
	.battle :global(.b-btn:disabled) {
		opacity: 0.6;
	}
	.battle :global(.b-btn:focus-visible),
	.battle :global(.b-chip:focus-visible) {
		outline: 3px solid #7fd4ff;
		outline-offset: 1px;
	}
	.battle :global(.b-btn img) {
		width: 25px;
		height: 25px;
	}
	.battle :global(.b-btn.is-gold) {
		background: #ffc83d;
	}
	.battle :global(.b-btn.is-stop) {
		background: #ffd3cc;
	}
	.battle :global(.b-btn.is-armed) {
		background: #ff7b6b;
	}
	.battle :global(.b-chip) {
		min-height: 32px;
		padding: 0 11px;
		border-radius: 999px;
		background: rgba(20, 8, 50, 0.66);
		box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.3);
		color: #fff;
		font-size: 11.5px;
		font-weight: 700;
		white-space: nowrap;
	}
	.battle :global(.b-chip.is-new) {
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px var(--ink);
		color: var(--ink);
	}
	.battle :global(.b-plate) {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 7px;
		padding: 3px 11px 3px 3px;
		border: 2.5px solid var(--ink);
		border-radius: 999px;
		background: var(--cream);
		box-shadow: 0 2.5px 0 var(--ink);
		color: var(--ink);
		font-size: 12.5px;
		font-weight: 800;
		text-align: left;
		white-space: nowrap;
	}
	.battle :global(.b-plate > span:last-child) {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.battle :global(.b-plate small) {
		display: block;
		overflow: hidden;
		color: #6a4f83;
		font-size: 10.5px;
		font-weight: 700;
		text-overflow: ellipsis;
	}
	.battle :global(.b-time) {
		display: block;
		padding: 4px 10px;
		border: 2.5px solid var(--ink);
		border-radius: 13px;
		background: #ffc83d;
		box-shadow: 0 2.5px 0 var(--ink);
		color: var(--ink);
		font-size: 14px;
		font-variant-numeric: tabular-nums;
		font-weight: 900;
		line-height: 1.15;
		text-align: right;
	}
	.battle :global(.b-time.is-long) {
		background: #ff9d6b;
	}
	.battle :global(.b-time small) {
		display: block;
		font-size: 10px;
		font-weight: 700;
		white-space: nowrap;
	}

	.is-mini .field {
		--hero: 128px;
		--foe: 92px;
		--boss: 138px;
		--base: 14px;
		height: 190px;
	}
	.is-mini .say {
		top: 54px;
	}
	.is-mini.is-party .say {
		right: auto;
		left: calc((var(--n) - 1) * 68px + 116px);
	}
	/* its one chip beside the bar: the corner below is the foe's */
	.is-mini .hud:has(~ .side) {
		right: 74px;
	}
	.is-mini .side {
		top: 9px;
		bottom: auto;
	}
	.is-mini .party li {
		width: 68px;
	}
	.is-mini .party img {
		height: 78px;
	}
	.is-mini .party .is-on,
	.is-mini .party .is-stuck {
		width: 88px;
	}
	.is-mini .party .is-on img,
	.is-mini .party .is-stuck img {
		height: 106px;
	}
	.is-mini .far,
	.is-mini .met {
		width: 66px;
	}

	@container (min-width: 1120px) {
		.battle:not(.is-mini) .field {
			--foe: 168px;
			--boss: 244px;
			height: 306px;
		}
		.battle.is-party:not(.is-mini) .field {
			height: 306px;
		}
		.is-party:not(.is-mini) .say {
			top: 72px;
		}
		.battle:not(.is-mini) .party {
			left: 30px;
		}
		.battle:not(.is-mini) .party li {
			width: 122px;
		}
		.battle:not(.is-mini) .party img {
			height: 130px;
		}
		.battle:not(.is-mini) .party span {
			padding: 2px 10px;
			font-size: 12px;
		}
		.battle:not(.is-mini) .party .is-on,
		.battle:not(.is-mini) .party .is-stuck {
			width: 160px;
		}
		.battle:not(.is-mini) .party .is-on img,
		.battle:not(.is-mini) .party .is-stuck img {
			height: 176px;
		}
		.battle:not(.is-mini).is-party .say {
			right: calc(var(--boss) + 56px);
			max-width: 260px;
		}
	}
	@container (max-width: 580px) {
		.field {
			--hero: 134px;
			--foe: 104px;
			--boss: 152px;
			--base: 70px;
			height: 344px;
		}
		.battle.is-party:not(.is-mini) .field {
			height: 326px;
		}
		.battle:not(.is-mini) .hud {
			flex-wrap: wrap;
			justify-content: space-between;
		}
		.who {
			max-width: 64%;
		}
		.battle:not(.is-mini) .life {
			order: 3;
			flex: 1 0 100%;
		}
		.hero {
			left: 6px;
		}
		.foe {
			right: 12px;
		}
		.foe.is-boss {
			right: -4px;
		}
		.far,
		.met {
			top: 148px;
			right: 32%;
			width: 64px;
		}
		.met {
			top: 158px;
		}
		.say {
			top: 105px;
			left: 10px;
			max-width: 70%;
			padding: 6px 10px;
			font-size: 12px;
		}
		.say span {
			-webkit-line-clamp: 2;
			line-clamp: 2;
		}
		.say::after {
			bottom: -8px;
			left: 32px;
			transform: rotate(-45deg);
		}
		.battle.is-party:not(.is-mini) .hud {
			flex-wrap: nowrap;
		}
		.battle.is-party:not(.is-mini) .life {
			order: 0;
			flex: 1;
		}
		.is-party:not(.is-mini) .say {
			top: 56px;
			right: auto;
			left: 10px;
		}
		.is-mini.is-party .say {
			right: 8px;
			left: auto;
		}
		.battle:not(.is-mini) .side {
			top: 105px;
			right: 8px;
			bottom: auto;
			flex-direction: column;
			align-items: flex-end;
			gap: 5px;
		}
		.tools {
			right: 7px;
			bottom: 8px;
			left: 7px;
			display: grid;
			grid-auto-columns: minmax(0, 1fr);
			grid-auto-flow: column;
			gap: 5px;
		}
		.tools :global(.b-btn) {
			width: 100%;
			min-height: 52px;
			flex-direction: column;
			gap: 0;
			padding: 2px;
			font-size: 11.5px;
		}
		.is-party .tools {
			display: flex;
		}
		.is-party .tools :global(.b-btn) {
			width: auto;
			min-height: 44px;
			flex-direction: row;
			gap: 5px;
			padding: 0 13px 0 8px;
			font-size: 13px;
		}
		.battle.is-party:not(.is-mini) .side {
			top: 56px;
		}
		.party {
			left: 4px;
		}
		.party li {
			width: 56px;
		}
		.party img {
			height: 66px;
		}
		.party span {
			padding: 1px 4px;
			font-size: 9.5px;
		}
		.party .is-on,
		.party .is-stuck {
			width: 78px;
		}
		.party .is-on img,
		.party .is-stuck img {
			height: 96px;
		}
		.is-mini .field {
			--hero: 104px;
			--foe: 78px;
			--boss: 112px;
			--base: 10px;
			height: 196px;
		}
		.is-mini .say {
			top: 48px;
			max-width: 78%;
		}
		.is-mini .far,
		.is-mini .met {
			top: 96px;
			width: 52px;
		}
		.is-mini .party li {
			width: 52px;
		}
		.is-mini .party img {
			height: 58px;
		}
		.is-mini .party .is-on,
		.is-mini .party .is-stuck {
			width: 70px;
		}
		.is-mini .party .is-on img,
		.is-mini .party .is-stuck img {
			height: 80px;
		}
	}
	/* three squads and a foe do not fit a narrow card: those who wait step back */
	@container (max-width: 400px) {
		.party .is-wait:nth-child(n + 4) {
			display: none;
		}
	}

	@keyframes battle-drift {
		to {
			transform: translateX(-800px);
		}
	}
	@keyframes battle-bob {
		50% {
			transform: translateY(-5px);
		}
	}
	@keyframes battle-met {
		50% {
			transform: translateY(-5px) scale(1.06);
		}
	}
	.is-still .sky,
	.is-still .bob {
		animation-play-state: paused;
	}
	@media (prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse) {
		.sky,
		.bob {
			animation: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.met,
		.foe.is-chest {
			animation: none;
		}
	}
	@media (hover: none) and (pointer: coarse) {
		.battle :global(.b-chip) {
			min-height: 36px;
		}
	}
</style>
