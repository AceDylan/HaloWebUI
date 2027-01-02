<script lang="ts">
	// The desk of a watch: the four gauges, one card, two answers. It only shows and asks; what an
	// answer does is settled by Bridge.svelte with the rules of bridge-engine.ts.
	import { createEventDispatcher } from 'svelte';
	import { artUrl } from './art';
	import { gauges, gearOf } from './bridge-data';
	import { edgeOf, effectOf, mayHandOver, SHIFT, type Levels, type Side, type Watch } from './bridge-engine';
	import { calm, covered, resting } from './ui';

	export let watch: Watch;
	/** what the last answer did, to be seen on the gauges */
	export let moved: Levels | null = null;
	export let note = '';
	/** a sheet lies over the desk */
	export let busy = false;

	const dispatch = createEventDispatcher<{ answer: Side; swap: void; over: void }>();
	const PULL = 84;
	const OUT_MS = 190;
	const sides: Side[] = ['left', 'right'];

	let dx = 0;
	let from: number | null = null;
	let leaving: Side | '' = '';
	/** a mouse over an answer shows what it would touch */
	let looked: Side | '' = '';

	$: card = watch.now;
	$: lens = watch.gear.includes('lens');
	$: by = card && { left: effectOf(watch, 'left'), right: effectOf(watch, 'right') };
	$: side = leaving || (dx < -18 ? 'left' : dx > 18 ? 'right' : looked);
	$: shown = side && by ? by[side as Side] : null;
	$: tilt = leaving ? (leaving === 'left' ? -130 : 130) : dx;

	export function choose(to: Side) {
		if (leaving || busy || !card || $covered || $resting) return;
		from = null;
		leaving = to;
		setTimeout(
			() => {
				leaving = looked = '';
				dx = 0;
				dispatch('answer', to);
			},
			calm() ? 0 : OUT_MS
		);
	}
	function grab(e: PointerEvent) {
		if (leaving || busy || (e.pointerType === 'mouse' && e.button)) return;
		from = e.clientX;
		(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
	}
	const drag = (e: PointerEvent) => {
		if (from !== null) dx = Math.max(-170, Math.min(170, e.clientX - from));
	};
	function drop() {
		if (from === null) return;
		from = null;
		if (Math.abs(dx) >= PULL) choose(dx < 0 ? 'left' : 'right');
		else dx = 0;
	}
	function cancel() {
		from = null;
		dx = 0;
	}
	function key(e: KeyboardEvent) {
		if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
		if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement)?.closest?.('input,textarea,select')) return;
		e.preventDefault();
		choose(e.key === 'ArrowLeft' ? 'left' : 'right');
	}
	const size = (n: number) => (Math.abs(n) >= 9 ? 'big' : 'small');
	const spoken = (n: Levels | undefined) =>
		n ? gauges.filter((g) => n[g.id]).map((g) => `${g.name}${lens ? (n[g.id] > 0 ? '涨' : '跌') : '会变'}`).join('，') || '不动指针' : '';
</script>

<svelte:window on:keydown={key} />

<div class="desk" data-halo-bridge-turn={watch.turn}>
	<ul class="dials" aria-label="四根指针">
		{#each gauges as g (g.id)}
			<li class:is-edge={edgeOf(watch.g[g.id])} class:is-hit={!!shown?.[g.id]} style:--c={g.color} aria-label={`${g.name} ${watch.g[g.id]}`}>
				<span class="top"><img src={artUrl(g.art)} alt="" /><b>{g.name}</b><em>{watch.g[g.id]}</em></span>
				<span class="tank"><i style:width={`${watch.g[g.id]}%`}></i></span>
				{#if shown?.[g.id]}<u class={size(shown[g.id])} class:is-up={lens && shown[g.id] > 0} class:is-down={lens && shown[g.id] < 0} aria-hidden="true"></u>{/if}
				{#if moved?.[g.id] && !shown}{#key watch.turn}<strong class:is-less={moved[g.id] < 0} aria-hidden="true">{moved[g.id] > 0 ? '+' : ''}{moved[g.id]}</strong>{/key}{/if}
			</li>
		{/each}
	</ul>

	{#if card}
		<p class="says" aria-live="polite"><b>{#if card.face}<img src={artUrl(card.face)} alt="" />{/if}{card.name}</b><span>{card.text}</span></p>
		<div class="table">
			<div class="pile" aria-hidden="true"></div>
			{#key `${watch.turn}.${card.id}.${watch.swaps}`}
				<div
					class="card"
					class:is-live={!!card.live}
					class:is-held={from !== null}
					style:--x={`${tilt}${leaving ? '%' : 'px'}`}
					style:--r={`${leaving ? (leaving === 'left' ? -18 : 18) : dx / 12}deg`}
					on:pointerdown={grab}
					on:pointermove={drag}
					on:pointerup={drop}
					on:pointercancel={cancel}
					data-halo-bridge-card={card.id}
				>
					<div class="deal">
						<img src={artUrl(card.art)} alt="" draggable="false" />
						{#if card.live}<span class="real"><img src={artUrl('icon-ticket')} alt="" />HaloWebUI 里的真事</span>{/if}
						{#if side}<span class="pick" class:is-left={side === 'left'}>{card[side === 'left' ? 'left' : 'right'].say}</span>{/if}
					</div>
				</div>
			{/key}
		</div>
		<div class="answers">
			{#each sides as to (to)}
				<button
					type="button"
					class={`to-${to}`}
					disabled={busy || !!leaving}
					on:pointerenter={(e) => e.pointerType === 'mouse' && (looked = to)}
					on:pointerleave={() => (looked = '')}
					on:click={() => choose(to)}
					aria-label={`${card[to].say}（${spoken(by?.[to])}）`}
					data-halo-bridge-answer={to}
				>
					<b>{card[to].say}</b>
					<span>
						{#each gauges.filter((g) => by?.[to][g.id]) as g (g.id)}
							{@const n = by?.[to][g.id] ?? 0}
							<i class={size(n)}><img src={artUrl(g.art)} alt="" />{#if lens}<em class:is-down={n < 0}></em>{/if}</i>
						{:else}
							<small>{card.live && to === 'right' ? '办完四项都往中间靠' : '指针不动'}</small>
						{/each}
					</span>
				</button>
			{/each}
		</div>
	{/if}

	<div class="foot">
		<span class="g-tag">第 {watch.turn + 1} 张</span>
		{#each watch.gear as id (id)}
			{@const one = gearOf(id)}
			<img class="gear" class:is-spent={watch.used.includes(id) || (id === 'dice' && !watch.swaps)} src={artUrl(one.art)} alt={one.name} title={`${one.name}：${one.text}`} />
		{/each}
		{#if watch.swaps > 0 && !card?.live}<button type="button" class="g-btn is-small" disabled={busy} on:click={() => dispatch('swap')}>换一张（{watch.swaps}）</button>{/if}
		<span class="note" aria-live="polite">{note}</span>
		{#if mayHandOver(watch)}
			<button type="button" class="g-btn is-small is-mint" disabled={busy} on:click={() => dispatch('over')} data-halo-bridge-over>交班</button>
		{:else}
			<small>满 {SHIFT} 张可交班</small>
		{/if}
	</div>
</div>

<style>
	.desk {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: 8px;
		width: min(560px, 100%);
		min-height: 0;
		margin: 0 auto;
		padding: 10px 12px max(10px, env(safe-area-inset-bottom));
	}
	.dials {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 7px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.dials li {
		position: relative;
		min-width: 0;
		padding: 5px 7px 7px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		transition: transform 0.14s;
	}
	.dials li.is-hit {
		transform: translateY(3px) scale(1.04);
	}
	.dials li.is-edge {
		background: #ffd9cf;
	}
	.top {
		display: flex;
		align-items: center;
		gap: 3px;
		margin-bottom: 4px;
		font-size: 12px;
		white-space: nowrap;
	}
	.top img {
		width: 19px;
		height: 19px;
		object-fit: contain;
	}
	.top em {
		margin-left: auto;
		font-style: normal;
		font-weight: 900;
		font-variant-numeric: tabular-nums;
	}
	/* the middle is where one wants to be: it is marked on the tank */
	.tank {
		position: relative;
		display: block;
		height: 11px;
		overflow: hidden;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: linear-gradient(90deg, #ffb4a3 0 20%, #e8ddf2 20% 80%, #ffb4a3 80%);
	}
	.tank i {
		display: block;
		height: 100%;
		background: var(--c);
		transition: width 0.35s cubic-bezier(0.3, 1.3, 0.5, 1);
	}
	.tank::after {
		content: '';
		position: absolute;
		inset: 0 auto 0 50%;
		width: 2px;
		margin-left: -1px;
		background: var(--ink);
		opacity: 0.45;
	}
	u {
		position: absolute;
		bottom: -13px;
		left: 50%;
		width: 9px;
		height: 9px;
		border: 2px solid var(--ink);
		border-radius: 50%;
		background: #fff;
		transform: translateX(-50%);
		z-index: 2;
	}
	u.big {
		bottom: -17px;
		width: 16px;
		height: 16px;
	}
	u.is-up {
		background: var(--mint);
	}
	u.is-down {
		background: var(--coral);
	}
	strong {
		position: absolute;
		top: 26px;
		right: 4px;
		z-index: 2;
		padding: 0 6px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--mint);
		font-size: 12px;
		animation: rise 1.1s ease-out both;
		pointer-events: none;
	}
	strong.is-less {
		background: var(--coral);
	}
	@keyframes rise {
		from {
			opacity: 0;
			transform: translateY(8px) scale(0.7);
		}
		18%,
		70% {
			opacity: 1;
			transform: none;
		}
		to {
			opacity: 0;
			transform: translateY(-7px);
		}
	}
	.says {
		position: relative;
		display: flex;
		flex: none;
		flex-direction: column;
		justify-content: center;
		min-height: 86px;
		margin: 6px 0 0;
		padding: 9px 14px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: var(--paper);
		font-size: 16px;
		font-weight: 750;
		line-height: 1.45;
		text-wrap: pretty;
	}
	.says::after {
		content: '';
		position: absolute;
		bottom: -11px;
		left: 50%;
		width: 16px;
		height: 16px;
		border: solid var(--ink);
		border-width: 0 3px 3px 0;
		background: var(--paper);
		transform: translateX(-50%) rotate(45deg) scale(0.9);
	}
	.says b {
		display: flex;
		align-items: center;
		gap: 5px;
		color: #7a4ad0;
		font-size: 13px;
		font-weight: 900;
	}
	.says b img {
		width: 22px;
		height: 22px;
		border-radius: 50%;
		object-fit: cover;
	}
	.table {
		position: relative;
		display: grid;
		flex: 1;
		place-items: center;
		min-height: 150px;
		margin-top: 8px;
	}
	.pile,
	.card {
		grid-area: 1 / 1;
		width: min(320px, 82%);
		height: min(400px, 100%);
		min-height: 0;
		border-radius: 24px;
	}
	.pile {
		border: 3px solid var(--ink);
		background: #b79cf5;
		box-shadow: 0 5px 0 rgba(42, 20, 64, 0.55);
		transform: rotate(-3deg) scale(0.95);
	}
	.card {
		z-index: 1;
		cursor: grab;
		touch-action: pan-y;
		transform: translateX(var(--x)) rotate(var(--r));
		transition: transform 0.19s ease-out;
	}
	.card.is-held {
		cursor: grabbing;
		transition: none;
	}
	.deal {
		position: relative;
		display: grid;
		place-items: center;
		width: 100%;
		height: 100%;
		padding: 14px;
		overflow: hidden;
		border: 4px solid var(--ink);
		border-radius: 24px;
		background: radial-gradient(circle at 50% 42%, #fffdf3 0 34%, #ffe9b8 35% 56%, #ffd78a 57%);
		box-shadow: 0 6px 0 rgba(42, 20, 64, 0.5);
		animation: deal 0.24s cubic-bezier(0.2, 1.4, 0.4, 1);
	}
	.is-live .deal {
		background: radial-gradient(circle at 50% 42%, #f4fcff 0 34%, #bfe8ff 35% 56%, #8fd2ff 57%);
	}
	.deal > img {
		max-width: 92%;
		max-height: 100%;
		min-height: 0;
		object-fit: contain;
		pointer-events: none;
	}
	@keyframes deal {
		from {
			opacity: 0;
			transform: rotate(-3deg) scale(0.9);
		}
	}
	.real {
		position: absolute;
		right: 0;
		bottom: 9px;
		left: 0;
		display: flex;
		align-items: center;
		gap: 4px;
		width: max-content;
		margin: 0 auto;
		padding: 1px 9px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #fff;
		font-size: 11.5px;
		font-weight: 850;
		white-space: nowrap;
	}
	.real img {
		width: 15px;
		height: 15px;
	}
	.pick {
		position: absolute;
		top: 12px;
		left: 10px;
		max-width: 80%;
		padding: 3px 12px;
		border: 3px solid var(--ink);
		border-radius: 12px;
		background: var(--gold);
		font-size: 15px;
		font-weight: 900;
		transform: rotate(-5deg);
	}
	.pick.is-left {
		right: 10px;
		left: auto;
		background: var(--sky);
		transform: rotate(5deg);
	}
	.answers {
		display: grid;
		flex: none;
		grid-template-columns: 1fr 1fr;
		gap: 10px;
		margin-top: 8px;
	}
	.answers button {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 3px;
		min-width: 0;
		min-height: 66px;
		padding: 6px 8px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: #a9ddff;
		box-shadow: 0 5px 0 var(--ink);
		color: var(--ink);
		font-size: 15px;
		line-height: 1.25;
		cursor: pointer;
	}
	.answers .to-right {
		background: #ffd66b;
	}
	.answers button:active {
		transform: translateY(4px);
		box-shadow: 0 1px 0 var(--ink);
	}
	.answers b {
		font-weight: 900;
		text-wrap: balance;
	}
	.answers span {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		height: 24px;
	}
	.answers i {
		display: inline-flex;
		align-items: center;
	}
	.answers i img {
		width: 15px;
		height: 15px;
		object-fit: contain;
	}
	.answers i.big img {
		width: 23px;
		height: 23px;
	}
	.answers i em {
		width: 0;
		height: 0;
		margin-left: 1px;
		border: solid transparent;
		border-width: 0 5px 8px;
		border-bottom-color: #0c8d5c;
	}
	.answers i em.is-down {
		border-width: 8px 5px 0;
		border-top-color: #cf3a1b;
	}
	.answers small {
		color: var(--ink);
		opacity: 0.75;
	}
	.foot {
		display: flex;
		flex: none;
		flex-wrap: wrap;
		align-items: center;
		gap: 7px;
		min-height: 40px;
		padding-top: 4px;
		color: #fff;
	}
	.foot .g-tag {
		color: var(--ink);
	}
	.foot small {
		margin-left: auto;
		color: #fff;
	}
	.foot .note {
		flex: 1;
		min-width: 0;
		font-size: 12.5px;
		font-weight: 800;
	}
	.gear {
		width: 28px;
		height: 28px;
		object-fit: contain;
	}
	.gear.is-spent {
		filter: grayscale(1);
		opacity: 0.45;
	}
	@media (max-width: 380px) {
		.dials {
			gap: 5px;
		}
		.dials li {
			padding: 5px 4px 6px;
			border-width: 2px;
		}
		.top {
			gap: 1px;
			font-size: 11px;
		}
		.top img {
			width: 16px;
			height: 16px;
		}
	}
	@media (max-height: 640px) {
		.says {
			min-height: 64px;
			padding: 6px 12px;
			font-size: 15px;
		}
		.desk {
			gap: 5px;
			padding-top: 7px;
		}
		.table {
			min-height: 120px;
		}
		.answers button {
			min-height: 58px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.deal,
		strong {
			animation: none;
		}
		.card,
		.tank i {
			transition: none;
		}
	}
</style>
