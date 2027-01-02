<script lang="ts">
	// The scene of a running task: who works on the left, what stands in the way on the right, and a
	// blow for every step really taken (battle.ts). It only shows: what can be pressed comes in by
	// the slots. Between two reports nothing happens in it; the sky drifts and the ship bobs for a
	// fine pointer only, and not while nobody is there (a touch screen would paint for hours).
	// It is told in 星海 and played in the world chosen for its module (styles.ts): that has its own
	// ground, its own foes, its own way for a blow to travel.
	import { onDestroy, onMount, tick } from 'svelte';
	import { fly, scale } from 'svelte/transition';
	import { motionRest } from '$lib/components/scifi/motion-rest';
	import { user } from '$lib/stores';
	import { artUrl } from './art';
	import type { Blow, FightView } from './battle';
	import { fell } from './dex';
	import { change, closeSave, openSave, prefer, save } from './save';
	import { play, setMuted } from './sfx';
	import { dress, dressBlow, type Module, nextStyle, styleFor, styleKey, styleOf, thingIn } from './styles';
	import { calm } from './ui';

	type Fighter = { art: string; name: string; state: 'on' | 'ok' | 'wait' | 'stuck' };

	export let view: FightView;
	/** one pilot on a ship … */
	export let hero: { pilot: string; craft?: string; pet?: string } | null = null;
	/** … or a party */
	export let party: Fighter[] = [];
	/** what whoever is working says */
	export let say = '';
	export let mood: 'fight' | 'pause' | 'quiet' | 'won' | 'lost' = 'fight';
	/** inside a card that has a head and buttons of its own */
	export let mini = false;
	/** mini, and lower still: under an answer that is being written */
	export let slim = false;
	/** whose scene it is: which world it plays in, and the button that changes it */
	export let module: Module;
	/** what the whole of it shows, in words */
	export let label: string;
	/** pause: why it stands still */
	export let halt = '暂停 · 等你';
	/** something met on the way, to be tapped */
	export let met: { art: string; label: string; onOpen: () => void } | null = null;

	let field: HTMLElement;
	let heroEl: HTMLElement | undefined;
	let ray: HTMLElement;
	let cut: SVGElement;
	let circle: HTMLElement;
	let partyEl: HTMLElement | undefined;
	let foeEl: HTMLElement | undefined;
	let shot: HTMLImageElement;
	let burst: SVGElement;

	$: style = styleFor($save, module);
	let shown = view;
	let busy = false;
	let alive = true;
	let queue: Blow[] = [];
	let call = '';
	/** whoever is at it strikes, or all of them cheer */
	let pose: 0 | 1 | 2 = 0;
	let tags: Array<{ id: number; text: string; icon: string; color: string; lane: number }> = [];
	let tagId = 0;
	$: if (!busy) shown = dress(view, style);
	// the last of them falls when the run is over, and nothing strikes it then
	$: if (mood === 'won') fell(view, module);
	$: pixel = style.id === 'pixel';
	$: ground = style.id !== 'space';
	// the ship is for 星海 and the deep; elsewhere one stands on one's own feet
	$: craft = hero?.craft && (style.id === 'space' || style.id === 'deep') ? hero.craft : '';
	/** a partner (hero-…) has three poses, and smaller ones drawn for 像素街机 */
	const DRAWN = /^(?:hero|squad|pet)-/;
	const picture = (art: string, at: number, small: boolean) => artUrl(`${small && DRAWN.test(art) ? 'px-' : ''}${art}${art.startsWith('hero-') ? `-${at}` : ''}`);
	$: still = mood === 'won' ? 2 : 0;
	$: poseOf = (state: Fighter['state'] | 'hero') => (still || (pose === 2 ? 2 : pose === 1 && (state === 'on' || state === 'hero') ? 1 : 0));
	// the two other poses, before they are needed
	$: fetchPoses(hero ? [hero.pilot] : party.filter((one) => one.state === 'on').map((one) => one.art), pixel);
	const fetched = new Set<string>();
	function fetchPoses(arts: string[], small: boolean) {
		for (const art of arts)
			for (const at of art.startsWith('hero-') ? [1, 2] : []) {
				const url = picture(art, at, small);
				if (fetched.has(url) || typeof Image === 'undefined') continue;
				fetched.add(url);
				new Image().src = url;
			}
	}
	// what is walked past from one level to the next
	$: walked = (Number(/(\d+)/.exec(shown.title)?.[1] ?? 0) % 5) * (slim ? 46 : 90);

	onMount(() => {
		const owner = $user?.id;
		if (!owner) return;
		void openSave(owner);
		return () => closeSave(owner);
	});
	onDestroy(() => (alive = false));
	const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
	const moves = () => typeof field?.animate === 'function' && !calm() && document.visibilityState !== 'hidden';
	const run = (el: Element | undefined | null, frames: Parameters<Element['animate']>[0], ms: number, easing = 'ease-out') =>
		el?.animate(frames, { duration: ms, easing }).finished.catch(() => {}) ?? Promise.resolve();

	/** Strikes them one after the other; where nothing moves the scene is simply at the last one. */
	export async function strike(blows: Blow[]) {
		for (const blow of blows) if (blow.fell) fell(blow.before, module);
		if (!blows.length || !moves()) return;
		queue = [...queue, ...blows].slice(-8);
		if (busy) return;
		busy = true;
		try {
			while (alive && queue.length && moves()) await land(dressBlow(queue.shift() as Blow, style));
		} finally {
			queue = [];
			busy = false;
			pose = 0;
			shown = dress(view, style);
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
		pose = 1;
		await travel(from, a, b, blow);
		if (!alive) return;
		setTimeout(() => alive && pose === 1 && (pose = 0), 260);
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
			pose = 2;
			await run(body, [{ opacity: 1, transform: 'none' }, { opacity: 1, transform: 'scale(1.25) rotate(8deg)' }, { opacity: 0, transform: 'scale(.2) rotate(60deg)' }], 520);
			shown = blow.view;
			await wait(800);
			call = '';
			pose = 0;
		} else {
			shown = blow.view;
			await wait(180);
		}
	}

	type Spot = { x: number; y: number };
	/** The blow on its way, as this world does it; over when it arrives. */
	async function travel(from: HTMLElement, a: Spot, b: Spot, blow: Blow) {
		const { move, light } = style;
		if (move === 'cut') {
			// one leap there, the cut, and back by the time the foe has shaken it off
			const dx = Math.max(0, b.x - a.x - 24);
			void run(from, [{ transform: 'none' }, { transform: `translate(${dx * 0.55}px,-34px)`, offset: 0.3 }, { transform: `translate(${dx}px,0)`, offset: 0.52 }, { transform: `translate(${dx}px,0)`, offset: 0.68 }, { transform: 'none' }], 620, 'cubic-bezier(.3,.1,.4,1)');
			await wait(300);
			if (!alive || !cut) return;
			cut.style.left = `${b.x - 70}px`;
			cut.style.top = `${b.y - 62}px`;
			cut.style.color = light;
			void run(cut, [{ opacity: 1, transform: 'rotate(-38deg) scale(.5,.8)' }, { opacity: 1, transform: 'rotate(8deg) scale(1.08)', offset: 0.55 }, { opacity: 0, transform: 'rotate(22deg) scale(1.15)' }], 300);
			return void (await wait(70));
		}
		if (move === 'ray') {
			ray.style.left = `${a.x}px`;
			ray.style.top = `${a.y - 5}px`;
			ray.style.width = `${Math.hypot(b.x - a.x, b.y - a.y)}px`;
			ray.style.setProperty('--light', light);
			const turn = `rotate(${Math.atan2(b.y - a.y, b.x - a.x)}rad)`;
			void run(ray, [{ opacity: 1, transform: `${turn} scale(0,.4)` }, { opacity: 1, transform: `${turn} scale(1,1)`, offset: 0.35 }, { opacity: 0, transform: `${turn} scale(1,.1)` }], 420);
			return void (await wait(150));
		}
		shot.src = artUrl(blow.icon);
		if (move === 'call') {
			circle.style.left = `${b.x}px`;
			circle.style.top = `${(foeEl?.offsetTop ?? 0) + (foeEl?.offsetHeight ?? 0) - 12}px`;
			circle.style.setProperty('--light', light);
			void run(circle, [{ opacity: 0, transform: 'translate(-50%,-50%) scale(.3)' }, { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: 0.35 }, { opacity: 0, transform: 'translate(-50%,-50%) scale(1.25)' }], 620);
			await wait(140);
			if (!alive) return;
			return void (await run(shot, [{ opacity: 0, transform: `translate(${b.x - 4}px,-44px) scale(1.5) rotate(-50deg)` }, { opacity: 1, transform: `translate(${b.x - 8}px,${b.y * 0.35}px) scale(1.5) rotate(-20deg)`, offset: 0.4 }, { opacity: 1, transform: `translate(${b.x - 12}px,${b.y - 20}px) scale(1.5)` }], 300, 'cubic-bezier(.6,0,1,.7)'));
		}
		const hop = (k: number, y: number) => ({ opacity: 1, transform: `translate(${a.x + (b.x - a.x) * k}px,${a.y + (b.y - a.y) * k - y}px) scale(1)` });
		if (move === 'hop') return void (await run(shot, [hop(0, 0), hop(0.2, 26), hop(0.4, 0), hop(0.6, 22), hop(0.8, 0), hop(1, 8)], 400, 'steps(12)'));
		await run(
			shot,
			[
				{ opacity: 1, transform: `translate(${a.x}px,${a.y}px) scale(.5)` },
				{ opacity: 1, transform: `translate(${b.x}px,${b.y}px) scale(1.1) rotate(300deg)` }
			],
			330,
			'cubic-bezier(.5,0,.9,.6)'
		);
	}

	/** The next world for this kind of work, kept with the save. */
	function swap() {
		const to = nextStyle(style.id);
		const key = styleKey(module);
		change((s) => prefer(s, key, to));
		setMuted($save.pref.mute === true);
		play('snap');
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
	class:is-mini={mini || slim}
	class:is-slim={slim}
	class:is-ground={ground}
	class:is-pixel={pixel}
	class:is-party={party.length > 0}
	class:is-still={$motionRest}
	data-mood={mood}
	style:--n={party.length}
	data-halo-battle={shown.key}
	data-battle-style={style.id}
	aria-label={label}
>
	<div class="field" bind:this={field}>
		{#if ground}
			<div class="land" aria-hidden="true" style:transform={`translateX(-${walked}px)`}>
				{#each [0, 1, 2, 3, 4, 5] as i (i)}<img src={artUrl(`bg-${style.id}`)} alt="" />{/each}
			</div>
		{:else}
			<div class="sky" aria-hidden="true">
				{#each [0, 1, 2, 3, 4] as i (i)}<img src={artUrl(`space-${shown.sky}`)} alt="" />{/each}
			</div>
		{/if}
		{#if met}
			<button type="button" class="met" title={met.label} aria-label={met.label} on:click={met.onOpen}>
				<img src={artUrl(met.art)} alt="" /><i>!</i>
			</button>
		{:else if !ground}
			<img class="far" src={artUrl(`planet-${shown.planet}`)} alt="" />
		{/if}
		<div class="shade" aria-hidden="true"></div>

		<div class="hud">
			{#if $$slots.who}<div class="who"><slot name="who" /></div>{/if}
			<div class="life">
				<p><b>{shown.title}</b><span>{shown.left}</span></p>
				<div class="bar" aria-hidden="true">
					{#each shown.life as piece, i (i)}{@const gone = piece ?? (mood === 'won' ? '#ffc83d' : null)}<i class:is-hit={gone} style:--c={gone}></i>{/each}
				</div>
			</div>
			{#if $$slots.clock}<div class="clock"><slot name="clock" /></div>{/if}
		</div>

		{#if hero}
			<div class="hero" class:is-afoot={!craft} bind:this={heroEl} aria-hidden="true">
				<div class="bob">
					<img class="pilot" src={picture(hero.pilot, poseOf('hero'), pixel)} alt="" />
					{#if hero.pet}<img class="pet" src={picture(hero.pet, 0, pixel)} alt="" />{/if}
					{#if craft}<img class="craft" src={artUrl(craft)} alt="" />{/if}
					{#if mood === 'quiet'}<img class="anchor" src={artUrl('icon-anchor')} alt="" />{/if}
				</div>
			</div>
		{:else}
			<ul class="party" bind:this={partyEl}>
				{#each party as one, i (`${i}:${one.art}:${one.name}`)}
					<li class="is-{one.state}"><img src={picture(one.art, poseOf(one.state), pixel)} alt="" /><span>{one.name}</span></li>
				{/each}
			</ul>
		{/if}

		{#if mood === 'won'}
			<div class="foe is-chest" bind:this={foeEl}><img src={artUrl(thingIn(style, 'chest', 'icon-chest'))} alt="" /></div>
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
		<span class="ray" bind:this={ray} aria-hidden="true"></span>
		<span class="circle" bind:this={circle} aria-hidden="true"></span>
		<svg class="cut" bind:this={cut} viewBox="0 0 140 124" aria-hidden="true"><path d="M8 20C58 4 116 30 132 104 98 62 56 38 8 20Z" /></svg>
		<svg class="burst" bind:this={burst} viewBox="-50 -50 100 100" aria-hidden="true">
			<path d={pixel ? 'M-10-44H10V-28H28V-10H44V10H28V28H10V44H-10V28H-28V10H-44V-10H-28V-28H-10Z' : 'M0-46 10-18 38-32 24-6 48 6 20 14 28 42 4 24-14 46-16 18-46 20-26 0-44-24-16-18Z'} />
		</svg>
		{#each tags as one (one.id)}
			<span class="tag" style:--c={one.color} style:--lane={one.lane} in:scale={{ start: 0.6, duration: 160 }} out:fly={{ y: -14, duration: 260 }}>
				<img src={artUrl(one.icon)} alt="" />{one.text}
			</span>
		{/each}
		{#if call}<div class="call" in:scale={{ start: 0.5, duration: 260 }} out:fly={{ y: -18, duration: 240 }}><b>{call}</b></div>{/if}
		{#if mood === 'pause'}<div class="stop"><b>{halt}</b></div>{/if}

		{#if $$slots.side || mood !== 'won'}
			<div class="side">
				{#if mood !== 'won'}
					<button type="button" class="b-chip b-swap" title={`现在是「${style.name}」，换成「${styleOf(nextStyle(style.id)).name}」`} aria-label={`换战斗风格，现在是${style.name}`} data-halo-battle-swap={style.id} on:click={swap}>
						<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 8.5a6.5 6.5 0 0 1 11.5-3l1.5 1.7M16.5 3.5v3.7h-3.7M16.5 11.5a6.5 6.5 0 0 1-11.5 3l-1.5-1.7M3.5 16.5v-3.7h3.7" /></svg>
					</button>
				{/if}
				<slot name="side" />
			</div>
		{/if}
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
	/* a street seen from the side: turned over every other time, its ground under their feet */
	.land {
		position: absolute;
		inset: 0 auto 0 0;
		display: flex;
		transition: transform 0.9s cubic-bezier(0.4, 0, 0.3, 1);
	}
	.land img {
		width: auto;
		height: 100%;
		flex: none;
	}
	.land img + img {
		margin-left: -1px;
	}
	.land img:nth-child(even) {
		transform: scaleX(-1);
	}
	.is-pixel .hero img,
	.is-pixel .party img,
	.is-pixel .foe img,
	.is-pixel .shot,
	.is-pixel .tag img {
		image-rendering: pixelated;
	}
	.is-pixel .life,
	.is-pixel .call b,
	.is-pixel .stop b {
		font-family: ui-monospace, 'Cascadia Mono', Menlo, 'PingFang SC', 'Microsoft YaHei', monospace;
	}
	.is-pixel .bar,
	.is-pixel .bar i {
		border-radius: 0;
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
	.is-afoot {
		width: calc(var(--hero) * 0.66);
	}
	.is-afoot .pilot {
		bottom: 0;
		left: 16%;
		height: 100%;
	}
	.is-afoot .pet {
		bottom: -2%;
		left: -6%;
		width: 34%;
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
	.is-ground .foe {
		bottom: var(--base);
	}
	/* theirs are square pictures, 星海's are wider than high */
	.is-ground .foe.is-boss {
		width: calc(var(--boss) * 0.84);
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
	.cut,
	.ray,
	.circle {
		position: absolute;
		z-index: 5;
		opacity: 0;
		pointer-events: none;
	}
	.cut {
		width: 140px;
		height: 124px;
	}
	.cut path {
		fill: currentColor;
		stroke: #fff;
		stroke-linejoin: round;
		stroke-width: 4;
	}
	.ray {
		height: 11px;
		border-radius: 6px;
		background: linear-gradient(#fff0, #fff 42% 58%, #fff0), var(--light);
		transform-origin: 0 50%;
	}
	.circle {
		width: 118px;
		height: 34px;
		border: 4px solid var(--light);
		border-radius: 50%;
		background: radial-gradient(closest-side, color-mix(in srgb, var(--light) 55%, transparent), transparent);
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
	.battle :global(.b-swap) {
		display: grid;
		width: 32px;
		padding: 0;
		place-items: center;
	}
	.b-swap svg {
		width: 17px;
		height: 17px;
		fill: none;
		stroke: currentColor;
		stroke-linecap: round;
		stroke-linejoin: round;
		stroke-width: 1.8;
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
	/* its chips beside the bar: the corner below is the foe's */
	.is-mini .hud:has(~ .side) {
		right: 74px;
	}
	.is-mini .hud:has(~ .side .b-swap) {
		right: 112px;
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

	.is-slim .field {
		--hero: 86px;
		--foe: 62px;
		--boss: 92px;
		--base: 7px;
		height: 128px;
	}
	.battle.is-slim {
		border-width: 2.5px;
		border-radius: 18px;
		box-shadow: 0 3px 0 var(--ink);
	}
	.is-slim .say {
		top: auto;
		bottom: 12px;
		left: calc(var(--hero) * 0.66 + 32px);
		max-width: calc(100% - var(--hero) - var(--boss) - 34px);
		padding: 4px 10px;
		border-width: 2px;
		border-radius: 12px;
		font-size: 12px;
	}
	.is-slim .say span {
		-webkit-line-clamp: 2;
		line-clamp: 2;
	}
	.is-slim .far {
		display: none;
	}
	.is-slim .tag {
		bottom: calc(26px + var(--lane) * 13px);
		padding: 1px 8px 1px 3px;
		border-width: 2px;
		font-size: 11px;
	}
	.is-slim .call b {
		padding: 4px 16px;
		font-size: 15px;
	}
	.is-slim .burst {
		width: 62px;
		height: 62px;
	}
	.is-slim .cut {
		width: 96px;
		height: 84px;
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
		/* beside the clock however long that is: a clock in a row of its own pushes the life bar into what is said */
		.battle:not(.is-mini) .who {
			max-width: none;
			flex: 1 1 0;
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
			/* the buttons beside it: two of them in a row */
			max-width: min(66%, calc(100% - 136px));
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
			max-width: 112px;
			flex-wrap: wrap;
			justify-content: flex-end;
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
		.is-slim .field {
			--hero: 84px;
			--foe: 58px;
			--boss: 82px;
			--base: 7px;
			height: 130px;
		}
		.is-slim .say {
			top: auto;
			left: calc(var(--hero) * 0.66 + 20px);
			max-width: calc(100% - var(--hero) - var(--foe) - 10px);
		}
		.is-slim .say::after {
			display: none;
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
		.land {
			transition: none;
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
