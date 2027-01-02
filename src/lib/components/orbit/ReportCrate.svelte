<script lang="ts">
	// The crate a finished task brought, right under its report: the same one that lies on the pier
	// of 星港, so it is opened in one place or the other, once.
	import { onMount } from 'svelte';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { openCrate } from './open-crate';
	import { crateOfRun, crateOpened, crew, lootOf, nameOfCrate, planetCoins } from './orbit';
	import PilotFace from './PilotFace.svelte';
	import { closeSave, coinsOf, openSave, save } from './save';
	import { stampOfRun, stamps } from './records';
	import StampView from './StampView.svelte';
	import { loadVoyages, recallVoyages, voyages } from './voyages';
	import { wornOf } from './wear';
	import type { TakeoutSettlement } from './takeout-data';

	export let runId: string;
	export let agent: string;
	/** when the report came, seconds */
	export let at: number;
	export let owner: string;

	let ready = false;
	let busy = false;
	let justOpened = false;
	let takeoutSettled: TakeoutSettlement | null = null;

	$: crate = crateOfRun($voyages, { id: runId, agent, at });
	$: opened = crateOpened($save, crate.id);
	$: loot = lootOf(crate);
	$: pet = wornOf($save, 'pet');
	$: stamp = stampOfRun($voyages, $stamps, runId);
	$: nextPlay = takeoutSettled
		? { place: 'diner' as const, label: '看便当特产 ›' }
		: loot.shrimp
			? { place: 'fishing' as const, label: '用虾饵钓鱼 ›' }
			: loot.shards
				? { place: 'deck' as const, label: '玩星牌秘境 ›' }
				: loot.candy
					? { place: 'base' as const, label: '去宿舍送糖 ›' }
					: { place: 'port' as const, label: '进星港 ›' };

	onMount(() => {
		recallVoyages(owner);
		void openSave(owner).finally(() => (ready = true));
		// of an opened one the stamp is wanted: a log some minutes old has it
		void loadVoyages(crate.parcel ? 60_000 : 10 * 60_000);
		return () => closeSave(owner);
	});

	async function open() {
		if (busy || opened) return;
		busy = true;
		const done = await openCrate({ id: runId, agent, at });
		if (done.opened) {
			justOpened = true;
			takeoutSettled = done.takeout;
		}
		busy = false;
	}
</script>

{#if ready}
	<!-- it stands inside the message: not its typography, nor its size for pictures (app.css) -->
	<div class="crate not-prose halo-own-size" class:is-open={opened} class:has-pet={pet && !opened} data-halo-report-crate={crate.id}>
		{#if opened}
			{#if stamp}
				<button type="button" class="post" class:is-new={justOpened} title={`邮票「${stamp.name}」，点开看集邮册`} on:click={() => launch('stamps')}>
					<StampView {stamp} width="46px" words={false} />
				</button>
			{:else}
				<img class="box" class:is-new={justOpened} src={artUrl('icon-chest-open')} alt="" />
			{/if}
			<div class="what" aria-live="polite">
				<span class="loot">
					<b><img src={artUrl('icon-coin')} alt="星币" />+{loot.coins}</b>
					{#if loot.shrimp}<b><img src={artUrl('icon-shrimp')} alt="蓝虾饵" />+{loot.shrimp}</b>{/if}
					{#if loot.shards}<b><img src={artUrl('icon-star')} alt="星牌碎片" />+{loot.shards}</b>{/if}
					{#if loot.candy}<b><img src={artUrl('icon-candy')} alt="星糖" />+{loot.candy}</b>{/if}
				</span>
				<small>{crate.planets ? `路过 ${crate.planets} 颗星球，沿途捡到 ${planetCoins(crate)}` : `${crew[crate.who].name} 的${nameOfCrate(crate)}，收好了`}{#if stamp}<br />邮票「{stamp.name}」贴进集邮册了{/if}{#if takeoutSettled}<br />便当送达：带回「{takeoutSettled.specialty.name}」+{takeoutSettled.coins} 星币、好感 +{takeoutSettled.heart}{/if}</small>
			</div>
			<div class="crate-acts">
				<button type="button" class="go is-play" data-halo-report-crate-play={nextPlay.place} on:click={() => launch(nextPlay.place)}>{nextPlay.label}</button>
				<button type="button" class="go" on:click={() => launch('wardrobe')}>有 {coinsOf($save).toLocaleString('en-US')} 星币</button>
			</div>
		{:else}
			<PilotFace who={crate.who} frame={wornOf($save, 'frame', crate.who)} size={44} />
			<div class="what">
				<b class="title">{crew[crate.who].name} 带回一个{nameOfCrate(crate)}</b>
				<small>{crate.planets ? `这一趟飞过 ${crate.planets} 颗星球` : crate.parcel ? '接着上一趟做的，包裹小一点' : '任务做完了'}</small>
			</div>
			<button type="button" class="open" class:is-busy={busy} aria-label="打开补给箱" on:click={open}>
				<img src={artUrl(crate.parcel ? 'icon-parcel' : 'icon-crate')} alt="" />
				<span>打开</span>
			</button>
			{#if pet}<img class="pet" src={artUrl(pet.art)} alt="" />{/if}
		{/if}
	</div>
{/if}

<style>
	.crate {
		position: relative;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 10px;
		width: fit-content;
		max-width: 100%;
		margin: 10px 0 4px;
		padding: 6px 8px 6px 10px;
		border-radius: 16px;
		background: var(--surface-base);
		box-shadow:
			inset 0 0 0 1px var(--surface-border-strong),
			var(--shadow-sm);
	}
	.crate.has-pet {
		margin-top: 24px;
	}
	:global(.dark) .crate {
		background: var(--surface-raised);
	}
	.what {
		flex: 1;
		min-width: 0;
	}
	.title {
		display: block;
		font-size: 13px;
		font-weight: 650;
		line-height: 1.35;
	}
	small {
		display: block;
		color: var(--color-gray-500);
		font-size: 11.5px;
		line-height: 1.4;
	}
	.open,
	.go {
		flex: none;
		border-radius: 12px;
		font-size: 13px;
		font-weight: 700;
	}
	.open {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		min-height: 40px;
		padding: 2px 13px 2px 5px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
	}
	.open img {
		width: 34px;
		height: 34px;
		margin: -4px 0;
	}
	.open.is-busy img {
		animation: crate-shake 0.42s ease-in-out infinite;
	}
	.open:active {
		transform: translateY(1px);
	}
	.go {
		min-height: 34px;
		padding: 0 11px;
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
		font-size: 12px;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.go.is-play {
		background: #ffe7a6;
		box-shadow: inset 0 0 0 1.5px #2a1440;
		color: #2a1440;
	}
	.crate-acts {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.box {
		width: 46px;
		height: 46px;
		margin: -4px 0;
	}
	.post {
		flex: none;
		margin: 3px 4px 3px 2px;
		transform: rotate(-5deg);
	}
	.post.is-new,
	.box.is-new {
		animation: crate-pop 0.5s cubic-bezier(0.2, 1.6, 0.4, 1);
	}
	.loot {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 10px;
		font-size: 13.5px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.loot b {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		font-weight: inherit;
		white-space: nowrap;
	}
	.loot img {
		width: 22px;
		height: 22px;
		object-fit: contain;
	}
	.pet {
		position: absolute;
		top: -19px;
		right: 14px;
		width: 28px;
		height: 28px;
		object-fit: contain;
		pointer-events: none;
	}
	@keyframes crate-shake {
		25% {
			transform: rotate(-9deg);
		}
		75% {
			transform: rotate(9deg);
		}
	}
	@keyframes crate-pop {
		from {
			transform: scale(0.5);
		}
	}
	@media (prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse) {
		.open.is-busy img {
			animation: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.post.is-new,
		.box.is-new {
			animation: none;
		}
	}
</style>
