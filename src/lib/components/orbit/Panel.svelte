<script lang="ts">
	import { createEventDispatcher, onDestroy, onMount, tick, type ComponentType } from 'svelte';
	import { goto } from '$app/navigation';
	import { config, user } from '$lib/stores';
	import { postPortToHub } from '$lib/utils/hub-embed';
	import type { GalleryImage } from '$lib/utils/image-studio-storage';
	import {
		answerOrbitApproval,
		orbitApproval,
		orbitPanelOpen,
		releaseOrbitApproval,
		setOrbitApprovalMinimized
	} from './approval-bridge';
	import { artUrl } from './art';
	import { loadCrew } from './crew-live';
	import { alloyOf, fleetOf, type Mission } from './orbit';
	import { countAsk, loadErrands } from './errands';
	import { change, closeSave, coinsOf, freshSave, openSave, prefer, save, saveSynced } from './save';
	import { buzz, closeSound, play, setMuted } from './sfx';
	import { backToRound, covered, holdClose, hubWindow, placeNames, portGo, resting, sheets, taskNews, type Place } from './ui';
	import { startMission } from './today';
	import { loadVoyages, recallVoyages, voyages, voyagesOffline } from './voyages';
	import PortApprovalSheet from './PortApprovalSheet.svelte';
	import PortAskSheet from './PortAskSheet.svelte';
	import PortOpsSheet from './PortOpsSheet.svelte';
	import type { PortAskItem } from './port-asks';
	import TaskStrip from './TaskStrip.svelte';
	import Port from './Port.svelte';
	import Voyage from './Voyage.svelte';
	import Fishing from './Fishing.svelte';
	import Treasure from './Treasure.svelte';

	/** fetched when first entered: the hall opens without waiting for them */
	const rooms: Partial<Record<Place, () => Promise<{ default: ComponentType }>>> = {
		base: () => import('./Base.svelte'),
		bridge: () => import('./Bridge.svelte'),
		tower: () => import('./Tower.svelte'),
		squad: () => import('./Squad.svelte'),
		deck: () => import('./Deck.svelte'),
		diner: () => import('./Diner.svelte'),
		cargo: () => import('./Cargo.svelte'),
		alchemy: () => import('./Alchemy.svelte'),
		gate: () => import('./Gate.svelte'),
		crew: () => import('./Crew.svelte'),
		mastery: () => import('./Mastery.svelte'),
		wardrobe: () => import('./Wardrobe.svelte'),
		feats: () => import('./Honor.svelte'),
		stamps: () => import('./Honor.svelte'),
		awards: () => import('./Honor.svelte'),
		taste: () => import('./Taste.svelte'),
		dex: () => import('./Dex.svelte')
	};
	/** one room with three tabs: going from one to another does not enter it anew */
	/** the hall and the rooms that take alloy; on a phone the others leave its sum out, for their own name */
	const SPEND_ALLOY: Place[] = ['port', 'voyage', 'tower', 'base', 'cargo'];
	/** a long sum leaves no room for the name of the place */
	const short = (n: number) => (n < 10_000 ? n.toLocaleString('en-US') : `${Math.floor(n / 1000) / 10}万`);
	const honor = (to: Place) => to === 'feats' || to === 'stamps' || to === 'awards';
	let roomOf: Place;
	$: roomOf = honor(place) ? 'feats' : place;
	const enter = (to: Place) => rooms[to]?.() ?? Promise.reject(new Error(to));

	export let place: Place = 'port';
	export let images: GalleryImage[] = [];
	export let onUse: ((image: GalleryImage) => void) | undefined = undefined;
	export let seedImage: GalleryImage | null = null;

	const dispatch = createEventDispatcher();
	const owner = $user?.id ?? '';

	let box: HTMLDialogElement;
	let ready = false;
	/** put aside with a round under way: paused, behind a button that brings it back */
	let parked = false;
	/** on screen; and whether it closes because one goes on to a page of this site */
	let shown = false;
	let away = false;
	let alchemySeed: GalleryImage | null = seedImage;
	let activeAsk: PortAskItem | null = null;
	let showOps = false;
	let answeredAskKeys = new Set<string>();
	const admin = $user?.role === 'admin';
	// what was known last time, so that levels and alloy do not start from nothing
	if (admin) recallVoyages(owner);

	$: if (box && owner !== ($user?.id ?? '')) end();
	$: fleet = fleetOf(admin ? $voyages : []);
	$: coins = coinsOf($save);
	$: alloy = alloyOf(fleet, $save);
	// in a window of the Hub: it draws the frame, as large as ours would be
	$: if (shown && $hubWindow) postPortToHub({ open: true, wide: place === 'base' }, $config?.hub_origin);
	function gone() {
		shown = false;
		if ($hubWindow) postPortToHub({ open: false, away }, $config?.hub_origin);
		hubWindow.set(0);
		away = false;
		if (!parked) dispatch('close');
	}
	$: muted = $save.pref.mute === true;
	$: setMuted(muted);

	const news = () => {
		if (!admin) return;
		void loadVoyages();
		void loadCrew(10_000);
	};

	let lastApprovalId = '';
	$: if ($orbitApproval && !$orbitApproval.minimized && $orbitApproval.request.request_id !== lastApprovalId) {
		lastApprovalId = $orbitApproval.request.request_id;
		$holdClose?.();
		taskNews.update((n) => n + 1);
		play('snap');
		buzz([45, 35, 45]);
	} else if (!$orbitApproval) {
		lastApprovalId = '';
	}

	$: covered.set(!!activeAsk || showOps || (!!$orbitApproval && !$orbitApproval.minimized));

	onMount(() => {
		box.showModal();
		shown = true;
		portGo.set((href) => void openChat(href));
		orbitPanelOpen.set(true);
		void openSave(owner).finally(() => {
			ready = true;
			if (owner) void loadErrands(owner, admin);
		});
		news();
		return () => {
			orbitPanelOpen.set(false);
			releaseOrbitApproval();
			box?.close();
		};
	});
	onDestroy(() => {
		orbitPanelOpen.set(false);
		releaseOrbitApproval();
		holdClose.set(null);
		resting.set(false);
		covered.set(false);
		backToRound.set(null);
		portGo.set(null);
		closeSave(owner);
		closeSound();
	});

	function openAsk(item: PortAskItem) {
		$holdClose?.();
		play('tap');
		showOps = false;
		activeAsk = item;
	}
	function openOps() {
		$holdClose?.();
		play('tap');
		showOps = true;
	}
	/** A question counts as it does on a 真事卡, once; for a command nothing is given, whatever one says to it. */
	function markAskAnswered(key: string) {
		answeredAskKeys = new Set([...answeredAskKeys, key]);
		if (activeAsk?.ask.type === 'question') countAsk(key);
		activeAsk = null;
	}

	export function leave() {
		if ($orbitApproval && !$orbitApproval.minimized) return;
		if (activeAsk) {
			activeAsk = null;
			return;
		}
		if (showOps) {
			showOps = false;
			return;
		}
		if ($holdClose) $holdClose();
		else box.close();
	}
	function go(to: Place) {
		if ($holdClose) return $holdClose();
		play('tap');
		if (to !== 'alchemy') alchemySeed = null;
		place = to;
	}
	function sendToAlchemy(image: GalleryImage) {
		if ($holdClose) return $holdClose();
		alchemySeed = image;
		play('tap');
		place = 'alchemy';
	}
	/** Off to a page. A round under way is not lost: it pauses, and the window waits for one's return.
	 * Until then a command to approve is asked about on the page again, and not behind it. */
	async function openChat(target: string) {
		activeAsk = null;
		showOps = false;
		if ($holdClose) {
			$holdClose();
			// a game that had nothing to keep just left
			await tick();
			parked = !!$holdClose;
			resting.set(parked);
			backToRound.set(parked ? back : null);
		}
		orbitPanelOpen.set(false);
		releaseOrbitApproval();
		away = !!target;
		box.close();
		if (!target) return;
		void goto(target.startsWith('/') ? target : `/c/${target}`);
	}
	function back() {
		if (!parked) return;
		parked = false;
		resting.set(false);
		backToRound.set(null);
		box.showModal();
		shown = true;
		orbitPanelOpen.set(true);
		void freshSave();
		void loadErrands(owner, admin);
		news();
	}
	function end() {
		if (!parked) return box.close();
		parked = false;
		dispatch('close');
	}
	function closeFor() {
		away = true;
		box.close();
	}
	function leaveTo(mission: Mission) {
		closeFor();
		void startMission(mission);
	}
	function use(image: GalleryImage) {
		box.close();
		onUse?.(image);
	}
</script>

<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-noninteractive-element-interactions -->
<dialog
	bind:this={box}
	class="port"
	class:is-wide={place === 'base'}
	class:is-bare={$hubWindow > 0}
	aria-label={placeNames[place]}
	on:click={(e) => e.target === box && leave()}
	on:cancel={(e) => {
		if ($orbitApproval && !$orbitApproval.minimized) {
			e.preventDefault();
			return;
		}
		if (activeAsk) {
			e.preventDefault();
			activeAsk = null;
			return;
		}
		if (showOps) {
			e.preventDefault();
			showOps = false;
			return;
		}
		const sheet = sheets.at(-1);
		if (sheet) {
			e.preventDefault();
			sheet();
			return;
		}
		if (!$holdClose) return;
		e.preventDefault();
		$holdClose();
	}}
	on:close={gone}
>
	<div class="shell">
		<header class:is-tight={!SPEND_ALLOY.includes(place)} class:is-hall={place === 'port'}>
			{#if place !== 'port'}
				<button type="button" class="g-round" aria-label="回星港" on:click={() => go('port')}>
					<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5 7 10l5.500 5.500" /></svg>
				</button>
			{/if}
			<h2>{placeNames[place]}</h2>
			<span class="g-money" title={`星币 ${coins.toLocaleString('en-US')}：玩游戏、开补给箱得到`}><img src={artUrl('icon-coin')} alt="星币" />{short(coins)}</span>
			{#if admin}
				<span class="g-money is-alloy" title={`合金 ${alloy.toLocaleString('en-US')}：AI 每做完一件真任务得 3 块`}><img src={artUrl('icon-alloy')} alt="合金" />{short(alloy)}</span>
			{/if}
			<button
				type="button"
				class="g-round is-ops"
				aria-label="星港指挥台：直接操作 HaloWebUI"
				title="星港指挥台：发指令 / 记笔记 / 记记忆 / 查资料 / 收件箱"
				data-halo-port-ops-btn
				on:click={openOps}
			>
				<svg viewBox="0 0 20 20" aria-hidden="true">
					<path d="M4 5.5h12M4 10h8M4 14.5h6M14.5 11v6M11.5 14h6" />
				</svg>
			</button>
			<button
				type="button"
				class="g-round is-sound"
				aria-pressed={!muted}
				aria-label={muted ? '打开声音' : '关掉声音'}
				on:click={() => change((s) => prefer(s, 'mute', !muted))}
			>
				<svg viewBox="0 0 20 20" aria-hidden="true">
					<path d="M3 8v4h3l4 3.500v-11L6 8Z" />
					{#if muted}<path d="m13 8 4 4m0-4-4 4" />{:else}<path d="M13 7.500a3.500 3.500 0 0 1 0 5M15 5.500a6.400 6.400 0 0 1 0 9" />{/if}
				</svg>
			</button>
			<button type="button" class="g-round" aria-label="关闭游戏" on:click={leave}>
				<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.500 5.500 9 9m0-9-9 9" /></svg>
			</button>
		</header>
		<TaskStrip
			onOpen={openChat}
			onFinished={news}
			onOpenAsk={openAsk}
			onGo={go}
			currentPlace={place}
			{answeredAskKeys}
			quiet={place !== 'port'}
		/>
		{#if ready && ((admin && $voyagesOffline) || !$saveSynced)}
			<p class="g-note">{!$saveSynced ? '没连上服务器，进度先记在这台设备上，连上后自动合并。' : '没连上任务记录，补给箱和合金按上次看到的算。'}</p>
		{/if}
		<!-- svelte-ignore a11y-autofocus -->
		<main tabindex="-1" autofocus>
			{#if !ready}
				<div class="g-wait"><img src={artUrl('icon-chest')} alt="" /><span>正在靠岸…</span></div>
			{:else if place === 'port'}
				<Port voyages={admin ? $voyages : []} {fleet} tasks={admin} {go} {leaveTo} onOpenOps={openOps} />
			{:else if place === 'voyage'}
				<Voyage {fleet} {alloy} />
			{:else if place === 'fishing'}
				<Fishing />
			{:else if place === 'treasure'}
				<Treasure {images} {use} canReturn={!!onUse} onAlchemy={sendToAlchemy} />
			{:else}
				{#await enter(roomOf)}
					<div class="g-wait"><img src={artUrl('icon-chest')} alt="" /><span>正在过去…</span></div>
				{:then room}
					{#if place === 'base'}
						<svelte:component this={room.default} {fleet} voyages={admin ? $voyages : []} {go} />
					{:else if place === 'diner' || place === 'tower'}
						<svelte:component this={room.default} {fleet} {go} />
					{:else if place === 'bridge'}
						<svelte:component this={room.default} {fleet} {leaveTo} />
					{:else if place === 'alchemy'}
						<svelte:component this={room.default} {use} canReturn={!!onUse} {images} seedImage={alchemySeed} />
					{:else if place === 'mastery' || place === 'gate'}
						<svelte:component this={room.default} {go} />
					{:else if place === 'crew'}
						<svelte:component this={room.default} {fleet} {go} leaveFor={openChat} />
					{:else if place === 'cargo'}
						<svelte:component this={room.default} {fleet} leaveFor={openChat} />
					{:else if place === 'dex'}
						<svelte:component this={room.default} {go} />
					{:else if place === 'taste'}
						<svelte:component this={room.default} leave={closeFor} />
					{:else if honor(place)}
						<svelte:component this={room.default} {place} {go} />
					{:else if place === 'squad' || place === 'deck' || place === 'wardrobe'}
						<svelte:component this={room.default} />
					{:else}
						<svelte:component this={room.default} {fleet} />
					{/if}
				{:catch}
					<div class="g-wait"><img src={artUrl('icon-chest')} alt="" /><span>没打开，多半是网站刚更新过。刷新页面再来。</span></div>
				{/await}
			{/if}
			{#if $orbitApproval && !$orbitApproval.minimized}
				<PortApprovalSheet
					request={$orbitApproval.request}
					chatId={$orbitApproval.chatId}
					onAnswer={(choice) => void answerOrbitApproval(choice)}
					onMinimize={() => setOrbitApprovalMinimized(true)}
					onOpenChat={openChat}
				/>
			{:else if activeAsk}
				<PortAskSheet
					item={activeAsk}
					onAnswered={markAskAnswered}
					onClose={() => (activeAsk = null)}
					onOpenChat={openChat}
				/>
			{:else if showOps}
				<PortOpsSheet
					onClose={() => (showOps = false)}
					onOpen={openChat}
				/>
			{/if}
		</main>
	</div>
</dialog>
{#if parked}
	<div class="aside" data-halo-port-aside>
		<button type="button" on:click={back}><img src={artUrl('icon-ticket')} alt="" />回到{placeNames[place]}<small>这一局停着</small></button>
		<button type="button" class="drop" aria-label="不玩了，结束这一局" title="不玩了" on:click={end}>×</button>
	</div>
{/if}

<style>
	/* lies over the page one went to, above its message box */
	.aside {
		position: fixed;
		right: max(12px, env(safe-area-inset-right));
		bottom: calc(168px + env(safe-area-inset-bottom));
		z-index: 45;
		display: flex;
		overflow: hidden;
		border: 2px solid #2a1440;
		border-radius: 999px;
		background: #fff1d9;
		box-shadow: 0 3px 0 rgba(42, 20, 64, 0.4);
		color: #2a1440;
		font-size: 13px;
		font-weight: 800;
	}
	.aside button {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 40px;
		padding: 0 6px 0 8px;
		border: 0;
		background: none;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
	.aside img {
		width: 24px;
		height: 24px;
	}
	.aside small {
		color: #6f5a85;
		font-size: 11px;
		font-weight: 600;
	}
	.aside .drop {
		padding: 0 13px 0 7px;
		font-size: 18px;
	}
	.aside button:focus-visible {
		outline: 3px solid #2f7bff;
		outline-offset: -3px;
	}
	dialog {
		--ink: #2a1440;
		--soft: #6f5a85;
		--cream: #fff1d9;
		--paper: #fffdf8;
		--gold: #ffc83d;
		--coral: #ff7d5c;
		--mint: #46d39a;
		--sky: #55bdff;
		--grape: #9a7bf0;
		width: 100vw;
		height: 100dvh;
		max-width: none;
		max-height: none;
		margin: 0;
		padding: 0;
		border: 0;
		overflow: hidden;
		background: linear-gradient(180deg, #bfe6ff 0%, #d8d0ff 55%, #ffdcea 100%);
		color: var(--ink);
		font-family: 'Inter', system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif;
		font-size: 14px;
		line-height: 1.5;
		color-scheme: light;
		overscroll-behavior: contain;
		user-select: none;
		-webkit-tap-highlight-color: transparent;
	}
	@media (min-width: 900px) and (min-height: 620px) {
		dialog {
			width: min(980px, 94vw);
			height: min(780px, 92dvh);
			margin: auto;
			border: 4px solid var(--ink);
			border-radius: 28px;
			box-shadow: 0 10px 0 rgba(42, 20, 64, 0.5);
		}
		/* the yard is a map: a big screen gets a big one */
		dialog.is-wide {
			width: min(1600px, 94vw);
			height: min(1120px, 92dvh);
		}
	}
	/* the Hub's window is the frame */
	dialog.is-bare {
		width: 100vw;
		height: 100dvh;
		margin: 0;
		border: 0;
		border-radius: 0;
		box-shadow: none;
	}
	dialog::backdrop {
		background: rgba(30, 14, 52, 0.72);
	}
	.shell {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-width: 0;
	}
	header {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 9px 12px;
		border-bottom: 3px solid var(--ink);
		background: var(--cream);
	}
	h2 {
		flex: 1;
		min-width: 0;
		margin: 0;
		overflow: hidden;
		font-size: 18px;
		font-weight: 900;
		letter-spacing: 0.02em;
		white-space: nowrap;
	}
	main {
		position: relative;
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		overflow: hidden;
		outline: none;
	}
	/* what scrolls inside a place; sheets lie beside it, so they cover what is on screen */
	dialog :global(.g-roll) {
		flex: 1;
		min-height: 0;
		overflow: auto;
		overscroll-behavior: contain;
	}

	/* The parts every game of the port is built from. */
	dialog :global(.g-round) {
		display: grid;
		flex: none;
		place-items: center;
		width: 36px;
		height: 36px;
		padding: 0;
		border: 3px solid var(--ink);
		border-radius: 50%;
		background: var(--paper);
		color: var(--ink);
		cursor: pointer;
	}
	dialog :global(.g-round svg) {
		width: 18px;
		height: 18px;
		fill: none;
		stroke: currentColor;
		stroke-width: 2.6;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	header .is-ops {
		background: #dff2ff;
	}
	dialog :global(.g-x) {
		width: 32px;
		height: 32px;
		border: 0;
		background: none;
		color: var(--ink);
		font-size: 22px;
		font-weight: 800;
		line-height: 1;
		cursor: pointer;
	}
	dialog :global(.g-money) {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 4px;
		height: 32px;
		padding: 0 10px 0 4px;
		border: 3px solid var(--ink);
		border-radius: 999px;
		background: #fff6cf;
		font-size: 13px;
		font-weight: 900;
		font-variant-numeric: tabular-nums;
	}
	dialog :global(.g-money.is-alloy) {
		background: #d6f6f0;
	}
	dialog :global(.g-money img) {
		width: 22px;
		height: 22px;
	}
	dialog :global(.g-btn) {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		min-height: 46px;
		padding: 6px 20px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
		box-shadow: 0 5px 0 var(--ink);
		color: var(--ink);
		font-size: 16px;
		font-weight: 900;
		cursor: pointer;
		transition: transform 0.06s, box-shadow 0.06s;
	}
	dialog :global(.g-btn:active:not(:disabled)) {
		transform: translateY(4px);
		box-shadow: 0 1px 0 var(--ink);
	}
	dialog :global(.g-btn:disabled) {
		background: #e6dfee;
		color: #9486a6;
		cursor: not-allowed;
	}
	dialog :global(.g-btn img) {
		width: 24px;
		height: 24px;
	}
	dialog :global(.g-btn.is-small) {
		min-height: 36px;
		padding: 3px 13px;
		border-radius: 12px;
		box-shadow: 0 3px 0 var(--ink);
		font-size: 13px;
	}
	dialog :global(.g-btn.is-small img) {
		width: 18px;
		height: 18px;
	}
	dialog :global(.g-btn.is-gold:not(:disabled)) {
		background: var(--gold);
	}
	dialog :global(.g-btn.is-coral:not(:disabled)) {
		background: var(--coral);
	}
	dialog :global(.g-btn.is-mint:not(:disabled)) {
		background: var(--mint);
	}
	dialog :global(.g-btn.is-sky:not(:disabled)) {
		background: var(--sky);
	}
	dialog :global(.g-card) {
		min-width: 0;
		padding: 12px;
		border: 3px solid var(--ink);
		border-radius: 20px;
		background: var(--paper);
		box-shadow: 0 5px 0 rgba(42, 20, 64, 0.28);
	}
	dialog :global(.g-tag) {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		padding: 0 8px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #ece4ff;
		font-size: 11.5px;
		font-weight: 800;
		white-space: nowrap;
	}
	dialog :global(.g-bar) {
		display: block;
		height: 12px;
		overflow: hidden;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #e8ddf2;
	}
	dialog :global(.g-bar i) {
		display: block;
		height: 100%;
		border-radius: 999px;
		background: var(--mint);
		transform-origin: 0 50%;
	}
	dialog :global(.g-tabs) {
		display: flex;
		gap: 6px;
		padding: 10px 12px 0;
	}
	dialog :global(.g-tabs button) {
		position: relative;
		flex: 1;
		min-height: 38px;
		padding: 0 8px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: #e9e0fb;
		color: var(--ink);
		font-size: 14px;
		font-weight: 850;
		cursor: pointer;
	}
	dialog :global(.g-tabs button[aria-pressed='true']) {
		background: var(--gold);
	}
	dialog :global(.g-tabs button i) {
		position: absolute;
		top: -5px;
		right: -3px;
		width: 14px;
		height: 14px;
		border: 2px solid var(--ink);
		border-radius: 50%;
		background: var(--coral);
	}
	dialog :global(.g-note) {
		margin: 0;
		padding: 6px 14px;
		background: #ffe9a8;
		font-size: 12.5px;
		font-weight: 700;
	}
	dialog :global(.g-wait) {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 8px;
		height: 100%;
		min-height: 240px;
		font-weight: 800;
	}
	dialog :global(.g-wait img) {
		width: 90px;
	}
	dialog :global(.g-veil) {
		position: absolute;
		inset: 0;
		z-index: 20;
		display: grid;
		padding: 14px;
		overflow: auto;
		background: rgba(36, 16, 62, 0.66);
	}
	dialog :global(.g-sheet) {
		width: min(460px, 100%);
		margin: auto;
		padding: 18px 16px 16px;
		border: 4px solid var(--ink);
		border-radius: 26px;
		background: var(--cream);
		box-shadow: 0 7px 0 rgba(20, 6, 40, 0.6);
		text-align: center;
		animation: g-pop 0.26s cubic-bezier(0.2, 1.5, 0.4, 1);
	}
	dialog :global(.g-sheet h3) {
		margin: 0 0 4px;
		font-size: 22px;
		font-weight: 900;
	}
	dialog :global(.g-sheet p) {
		margin: 4px 0;
	}
	dialog :global(.g-acts) {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 10px;
		margin-top: 14px;
	}
	dialog :global(small) {
		color: var(--soft);
		font-size: 12px;
		font-weight: 600;
	}
	dialog :global(button:focus-visible) {
		outline: 3px solid #2f7bff;
		outline-offset: 2px;
	}
	@keyframes -global-g-pop {
		from {
			opacity: 0;
			transform: scale(0.8);
		}
	}
	@media (max-width: 420px) {
		header {
			gap: 5px;
			padding: 8px;
		}
		h2 {
			font-size: 16px;
		}
		.is-tight .is-alloy {
			display: none;
		}
		header :global(.g-round) {
			width: 32px;
			height: 32px;
			border-width: 2px;
		}
		header :global(.g-money) {
			gap: 2px;
			height: 30px;
			padding: 0 5px 0 2px;
			border-width: 2px;
			font-size: 11.5px;
		}
		header :global(.g-money img) {
			width: 18px;
			height: 18px;
		}
	}
	/* the outer screen of a foldable: the name of the place comes first; the sound is switched in the hall */
	@media (max-width: 380px) {
		header:not(.is-hall) .is-sound {
			display: none;
		}
		h2 {
			font-size: 15px;
			letter-spacing: 0;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		dialog :global(.g-sheet) {
			animation: none;
		}
	}
</style>
