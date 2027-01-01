<script lang="ts">
	// A team's work as a raid, over its progress: who stands in the way, who is being fought, who
	// stood up again. It reads; it starts and changes nothing.
	import { onMount } from 'svelte';
	import type { Acceptance, LiveTask } from '$lib/apis/teams';
	import { trackWaves } from '$lib/components/teams/deck/track';
	import { artUrl } from './art';
	import { crew } from './orbit';
	import { raidOf, raidPaid, raidPays, spoilsOf, takeSpoils } from './raid';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import { calm } from './ui';

	export let teamId: string;
	export let owner: string;
	export let tasks: LiveTask[];
	/** the plan's waves of task keys, when it has them */
	export let layers: string[][] | null = null;
	export let states: Map<string, { status: string; sub_status: string }>;
	export let acceptance: Acceptance | null | undefined = undefined;
	export let finishedAt: number | null | undefined = undefined;
	export let onPick: (task: string) => void = () => {};

	let road: HTMLElement;
	let ready = false;

	$: byId = new Map(tasks.map((t) => [t.id, t]));
	$: inOrder = trackWaves(tasks, states, layers).flatMap((w) => w.ids.map((id) => byId.get(id)!));
	$: raid = raidOf(teamId, inOrder, states, acceptance);
	$: paid = raidPaid($save, teamId);
	$: pays = raid.stars > 0 && raidPays(finishedAt);
	$: words = raid.stars
		? `通关 · ${raid.healed ? `回血 ${raid.healed} 次` : '没回过血'}`
		: raid.now
			? raid.now.state === 'stuck'
				? raid.now.task
					? `卡在「${raid.now.name}」`
					: '验收没全过'
				: `正在打「${raid.now.name}」`
			: raid.won
				? '在往下一关走'
				: '还没开打';

	onMount(() => {
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});
	// the one being fought stays in sight
	$: if (road && raid.now) follow(raid.now.id);
	function follow(id: string) {
		const at = Array.from(road.children).find((el) => (el as HTMLElement).dataset.stage === id) as HTMLElement | undefined;
		if (at) road.scrollTo?.({ left: at.offsetLeft - road.clientWidth / 2 + at.clientWidth / 2, behavior: calm() ? 'auto' : 'smooth' });
	}
	function claim() {
		setMuted($save.pref.mute === true);
		change((s) => takeSpoils(s, teamId, raid));
		play('win');
		buzz([40, 40, 60]);
	}
</script>

{#if raid.stages.length}
	<section class="raid" aria-label="闯关" data-halo-raid>
		<div class="head">
			<b>第 {Math.min(raid.won + 1, raid.stages.length)} / {raid.stages.length} 关</b>
			{#if raid.stars}<span class="stars" aria-label={`${raid.stars} 星`}>{#each [1, 2, 3] as n}<i class:is-off={n > raid.stars}>★</i>{/each}</span>{/if}
			<small>{words}</small>
			{#if ready && pays}
				{#if paid}<small class="got">战利品已收</small>
				{:else}<button type="button" on:click={claim}><img src={artUrl('icon-chest')} alt="" />结算 {spoilsOf(raid)}{raid.stars === 3 ? ' 和星糖' : ''}</button>{/if}
			{/if}
		</div>
		<ol bind:this={road}>
			{#each raid.stages as stage, i (stage.id)}
				<li data-stage={stage.id} class="is-{stage.state}" class:is-guard={stage.guard}>
					<button
						type="button"
						disabled={!stage.task}
						title={stage.name}
						aria-label={`第 ${i + 1} 关 ${stage.name}：${{ ahead: '还没到', fight: '正在打', stuck: '卡住了', won: '打赢了' }[stage.state]}${stage.healed ? `，回血 ${stage.healed} 次` : ''}`}
						on:click={() => stage.task && onPick(stage.task)}
					>
						<span class="foe">
							<img src={artUrl(stage.art)} alt="" loading="lazy" />
							{#if stage.state === 'fight' && stage.who >= 0}<img class="ship" src={artUrl(`craft-${stage.who}`)} alt={crew[stage.who].name} />{/if}
							{#if stage.healed}<em>回血{stage.healed > 1 ? `×${stage.healed}` : ''}</em>{/if}
						</span>
						<span class="hp"><i style:transform={`scaleX(${stage.hp})`}></i></span>
						<span class="name">{stage.name}</span>
					</button>
				</li>
			{/each}
		</ol>
	</section>
{/if}

<style>
	.raid {
		min-width: 0;
		margin-bottom: 10px;
		padding: 9px 10px 7px;
		border-radius: 16px;
		background:
			radial-gradient(1px 1px at 18% 34%, #fff, transparent 60%),
			radial-gradient(1px 1px at 47% 72%, #ffe9a8, transparent 60%),
			radial-gradient(1.3px 1.3px at 81% 26%, #cfe7ff, transparent 60%),
			linear-gradient(100deg, #1a1140, #33236d 52%, #17466b);
		color: #f4ecff;
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px 10px;
		min-height: 28px;
	}
	.head b {
		font-size: 13px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.head small {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		color: #cdbfea;
		font-size: 12px;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.head .got {
		flex: none;
	}
	.head button {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-height: 34px;
		padding: 0 12px 0 6px;
		border-radius: 11px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
		font-size: 13px;
		font-weight: 700;
	}
	.head button img {
		width: 22px;
	}
	.stars i {
		color: #ffc83d;
		font-size: 17px;
		font-style: normal;
		line-height: 1;
	}
	.stars .is-off {
		color: rgba(244, 236, 255, 0.25);
	}
	ol {
		display: flex;
		gap: 4px;
		margin: 2px 0 0;
		padding: 2px 0 3px;
		overflow-x: auto;
		list-style: none;
		overscroll-behavior-x: contain;
		scrollbar-width: none;
	}
	ol::-webkit-scrollbar {
		display: none;
	}
	li {
		flex: none;
		width: 74px;
	}
	li button {
		display: grid;
		justify-items: center;
		width: 100%;
		border-radius: 12px;
		color: inherit;
		text-align: center;
	}
	li button:not(:disabled):hover {
		background: rgba(255, 255, 255, 0.08);
	}
	li button:focus-visible {
		outline: 2px solid #55bdff;
	}
	.foe {
		position: relative;
		display: grid;
		place-items: center;
		width: 62px;
		height: 52px;
	}
	.foe > img:first-child {
		width: 42px;
		height: 42px;
		object-fit: contain;
	}
	.is-guard .foe > img:first-child {
		width: 54px;
		height: 50px;
	}
	.is-ahead .foe > img:first-child {
		opacity: 0.45;
	}
	.is-won .foe > img:first-child {
		filter: grayscale(1);
		opacity: 0.35;
		transform: rotate(10deg) translateY(4px);
	}
	.is-fight .foe > img:first-child {
		animation: raid-hit 1.5s ease-in-out infinite;
	}
	.ship {
		position: absolute;
		bottom: -2px;
		left: -7px;
		width: 30px;
		height: 24px;
		object-fit: contain;
	}
	em {
		position: absolute;
		top: 0;
		right: -5px;
		padding: 0 5px;
		border-radius: 999px;
		background: #ff7d5c;
		color: #2a1440;
		font-size: 10px;
		font-style: normal;
		font-weight: 700;
		line-height: 15px;
	}
	.hp {
		width: 48px;
		height: 5px;
		overflow: hidden;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.18);
	}
	.hp i {
		display: block;
		height: 100%;
		border-radius: 999px;
		background: #ff7d5c;
		transform-origin: 0 50%;
		transition: transform 0.6s;
	}
	.is-stuck .hp i {
		background: #ffc83d;
	}
	.name {
		width: 100%;
		overflow: hidden;
		padding: 2px 2px 0;
		color: #d9cdf2;
		font-size: 11px;
		line-height: 1.35;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.is-fight .name {
		color: #fff;
		font-weight: 650;
	}
	@keyframes raid-hit {
		50% {
			transform: translateX(3px) rotate(4deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.is-fight .foe > img:first-child {
			animation: none;
		}
		.hp i {
			transition: none;
		}
	}
</style>
