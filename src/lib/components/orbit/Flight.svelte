<script lang="ts">
	// A background task as a flight: each report of its progress carries the ship a stretch on, from
	// planet to planet. How far the end is nobody knows, so nothing here says so. No news for long:
	// the ship lies at anchor.
	import { onMount } from 'svelte';
	import { fade } from 'svelte/transition';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { crew, LEG_STEPS, pilotOf } from './orbit';
	import PilotFace from './PilotFace.svelte';
	import { hash } from './rand';
	import { closeSave, openSave, save } from './save';
	import { calm } from './ui';
	import { wornOf } from './wear';

	export let runId: string;
	export let agent: string;
	export let step: number | null = null;
	/** minutes without news, once they are too many */
	export let quiet = 0;
	export let owner: string;

	const planets = ['橘子星', '薄荷星', '棉花糖星', '蓝莓星', '琥珀星', '贝壳星', '焦糖星', '雪糕星', '琉璃星', '抹茶星', '晚霞星', '铃兰星'];
	/** the same route on every device: never the same planet twice in a row */
	const planetAt = (leg: number) => (hash(runId) + leg * 5) % planets.length;

	onMount(() => {
		void openSave(owner);
		return () => closeSave(owner);
	});

	$: who = pilotOf(agent);
	$: steps = Math.max(0, Math.floor(Number(step) || 0));
	$: passed = Math.floor(steps / LEG_STEPS);
	$: far = (steps % LEG_STEPS) / LEG_STEPS;
	$: next = planets[planetAt(passed + 1)];
	$: ship = wornOf($save, 'ship', who);
	$: pet = wornOf($save, 'pet');
	$: words = quiet ? `抛锚了，${quiet} 分钟没有消息` : steps ? `${passed ? `飞过 ${passed} 颗 · ` : ''}去${next}` : '刚起飞';
</script>

{#if who >= 0}
	<div class="flight" class:is-quiet={quiet > 0} data-halo-flight={runId}>
		<button type="button" class="face" title="换装扮" aria-label={`给 ${crew[who].name} 换装扮`} on:click={() => launch('wardrobe')}>
			<PilotFace {who} frame={wornOf($save, 'frame', who)} size={46} />
		</button>
		<button
			type="button"
			class="lane"
			title="每报一次进展，飞船往前飞一段；点开去星港玩"
			aria-label={`${words}。去星港`}
			data-halo-background-runner-port={runId}
			on:click={() => launch('port')}
		>
			{#key passed}
				<span class="leg" in:fade={{ duration: calm() ? 0 : 500 }}>
					<img class="planet" src={artUrl(`planet-${planetAt(passed)}`)} alt="" />
					<img class="planet is-next" src={artUrl(`planet-${planetAt(passed + 1)}`)} alt="" />
					<i class="way"></i>
					<span class="rail" style:transform={`translateX(${Math.round(far * 1000) / 10}%)`}>
						<span class="ship">
							{#if pet}<img class="pet" src={artUrl(pet.art)} alt="" />{/if}
							<img class="hull" src={artUrl(ship?.art ?? `craft-${who}`)} alt="" />
							{#if quiet}<img class="anchor" src={artUrl('icon-anchor')} alt="" />{/if}
						</span>
					</span>
				</span>
			{/key}
			<span class="words">{words}</span>
			<span class="port">星港 ›</span>
		</button>
	</div>
{/if}

<style>
	.flight {
		display: flex;
		flex: 1 0 100%;
		align-items: center;
		gap: 4px;
		min-width: 0;
		height: 66px;
		padding: 0 8px 0 5px;
		overflow: hidden;
		border-radius: 13px;
		background:
			radial-gradient(1.2px 1.2px at 12% 30%, #fff, transparent 60%),
			radial-gradient(1px 1px at 27% 72%, #ffe9a8, transparent 60%),
			radial-gradient(1.3px 1.3px at 41% 22%, #cfe7ff, transparent 60%),
			radial-gradient(1px 1px at 58% 64%, #fff, transparent 60%),
			radial-gradient(1.4px 1.4px at 73% 28%, #ffd7ef, transparent 60%),
			radial-gradient(1px 1px at 88% 76%, #fff, transparent 60%),
			linear-gradient(100deg, #1a1140 0%, #33236d 52%, #17466b 100%);
		color: #f4ecff;
		text-align: left;
	}
	.face {
		flex: none;
		border-radius: 50%;
	}
	button:focus-visible {
		outline: 2px solid var(--halo-ion, #55bdff);
		outline-offset: -2px;
	}
	.lane {
		position: relative;
		flex: 1;
		align-self: stretch;
		min-width: 0;
		text-align: left;
	}
	.leg {
		position: absolute;
		inset: 0;
	}
	.planet {
		position: absolute;
		top: 17px;
		left: 0;
		width: 26px;
		height: 26px;
		opacity: 0.75;
	}
	.planet.is-next {
		top: 9px;
		right: 0;
		left: auto;
		width: 36px;
		height: 36px;
		opacity: 1;
	}
	.way {
		position: absolute;
		top: 36px;
		right: 42px;
		left: 32px;
		border-top: 2px dotted rgba(244, 236, 255, 0.34);
	}
	/* as wide as the way a ship can go: moving the rail by a share of itself moves the ship by it */
	.rail {
		position: absolute;
		top: 10px;
		right: 88px;
		left: 14px;
		height: 40px;
		transition: transform 1.6s cubic-bezier(0.3, 0.1, 0.2, 1);
	}
	.ship {
		position: absolute;
		top: 0;
		left: 0;
		width: 50px;
		height: 38px;
		animation: flight-bob 3.4s ease-in-out infinite;
	}
	.hull {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
	.pet {
		position: absolute;
		top: -9px;
		left: 5px;
		width: 22px;
		height: 22px;
		object-fit: contain;
	}
	.anchor {
		position: absolute;
		right: -13px;
		bottom: -2px;
		width: 22px;
		height: 22px;
	}
	.is-quiet .ship {
		animation: none;
	}
	.is-quiet .hull,
	.is-quiet .pet {
		opacity: 0.72;
	}
	.words {
		position: absolute;
		bottom: 2px;
		left: 4px;
		right: 48px;
		overflow: hidden;
		font-size: 10.5px;
		font-weight: 600;
		line-height: 14px;
		text-overflow: ellipsis;
		text-shadow: 0 1px 2px rgba(20, 8, 50, 0.9);
		white-space: nowrap;
	}
	.port {
		position: absolute;
		bottom: 2px;
		right: 0;
		color: #cdbfea;
		font-size: 10.5px;
		font-weight: 600;
		line-height: 14px;
	}
	.lane:hover .port {
		color: #fff;
	}
	.is-quiet .words {
		color: #ffd58a;
	}
	@keyframes flight-bob {
		50% {
			transform: translateY(-2.5px) rotate(-1.5deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.ship {
			animation: none;
		}
		.rail {
			transition: none;
		}
	}
</style>
