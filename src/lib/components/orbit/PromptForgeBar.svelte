<script lang="ts">
	// 聊天生图等待期 · 暗房配方预热手牌 (ImageGenerationRun.svelte):
	// While a chat-inline image is rendering, deals 3 complementary modifier cards (光线/构图/画风/氛围)
	// missing from the prompt so the user can assemble and reuse an upgraded prompt for next tweak —
	// never auto-regenerates or spends quota.
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import './play-bar.css';
	import FoldButton from './FoldButton.svelte';
	import { foldOf } from './fold';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils';
	import { handOff, HANDOFF_PATH } from '$lib/utils/handoff';
	import { fillChat } from '$lib/utils/prefill';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		buildUpgradedPrompt,
		claimForgeReward,
		dealForgeCards,
		forgeRewarded,
		type ForgeCard
	} from './prompt-forge';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	const open = foldOf('prompt-forge-bar');

	export let messageId = '';
	export let prompt = '';
	export let live = false;
	export let owner = '';

	let ready = false;
	let seed = 0;
	let pickedIds: string[] = [];
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: cards = dealForgeCards(prompt, seed);
	$: picked = cards.filter((c) => pickedIds.includes(c.id));
	$: upgraded = buildUpgradedPrompt(prompt, picked);
	$: key = messageId || `forge:${prompt.slice(0, 32)}`;
	$: rewarded = forgeRewarded($save, key);

	function toggle(card: ForgeCard) {
		if (pickedIds.includes(card.id)) {
			pickedIds = pickedIds.filter((id) => id !== card.id);
		} else if (pickedIds.length < 2) {
			pickedIds = [...pickedIds, card.id];
		} else {
			pickedIds = [pickedIds[1], card.id];
		}
		setMuted($save.pref.mute === true);
		play('tap');
	}

	function reroll() {
		seed += 1;
		pickedIds = [];
		setMuted($save.pref.mute === true);
		play('tap');
	}

	function claimOnce() {
		if (owner && ready && !rewarded && picked.length > 0) {
			let earned = 0;
			change((s) => {
				earned = claimForgeReward(s, key);
			});
			paid = earned;
			setMuted($save.pref.mute === true);
			play(earned ? 'coin' : 'snap');
			buzz(18);
		}
	}

	async function copyUpgraded() {
		if (!upgraded) return;
		const ok = await copyToClipboard(upgraded);
		if (ok) toast.success('已复制增强提示词，出图后不满意可直接粘贴微调');
		else toast.error('复制失败');
		claimOnce();
	}

	function fillComposer() {
		if (!upgraded) return;
		fillChat(upgraded);
		toast.success('已填进输入框，原来写的还在前面，改好再发');
		claimOnce();
	}

	function sendToStudio() {
		if (!upgraded) return;
		let ok = false;
		try {
			ok = handOff(sessionStorage, { to: 'studio', text: upgraded, ownerId: owner || undefined });
		} catch {
			ok = false;
		}
		claimOnce();
		if (ok) void goto(HANDOFF_PATH.studio);
		else toast.error('交接失败，请改用「复制增强提示词」');
	}
</script>

{#if ready && (live || picked.length > 0) && !$offPlays.has('prompt-forge')}
	<section class="plb not-prose halo-own-size" aria-label="暗房配方预热" data-halo-prompt-forge={key}>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('icon-cauldron')} alt="" />
			<div class="plb-text">
				<b>暗房配方预热</b>
				<small>趁渲染挑 1–2 张手牌，配好下一张增强提示词（不自动重画）</small>
			</div>
			{#if rewarded}
				<span class="plb-done" role="status" data-halo-forge-done>
					✓ 已调色{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{/if}
			{#if $open}<button type="button" class="plb-btn is-link" data-halo-forge-reroll on:click={reroll}>换三张</button>{/if}
			<button
				type="button"
				class="plb-btn"
				data-halo-forge-open-alchemy
				title="进星港灵感炼金把元素混搭成提示词并存进提示词库"
				on:click={() => void launch('alchemy')}
			>
				灵感炼金 ›
			</button>
			<FoldButton open={$open} label="配方" toggle={open.toggle} />
			<PlayOff id="prompt-forge" />
		</header>

		{#if $open}
		<div class="pf-cards" role="group" aria-label="构图与光线修饰手牌">
			{#each cards as card (card.id)}
				{@const on = pickedIds.includes(card.id)}
				<button
					type="button"
					class="plb-pick pf-card {on ? 'is-on' : ''}"
					aria-pressed={on}
					data-halo-forge-card={card.id}
					on:click={() => toggle(card)}
				>
					<span class="pf-dim">{card.dimLabel}</span>
					<b>{card.label}</b>
				</button>
			{/each}
		</div>

		{#if picked.length > 0}
			<div class="plb-item" data-halo-forge-preview>
				<p>{upgraded}</p>
				<div class="plb-row pf-acts">
					<button type="button" class="plb-btn is-main" data-halo-forge-fill on:click={fillComposer}>
						填入输入框
					</button>
					<button type="button" class="plb-btn" data-halo-forge-studio on:click={sendToStudio}>
						带去生图工作台
					</button>
					<button type="button" class="plb-btn" data-halo-forge-copy on:click={copyUpgraded}>
						复制增强提示词
					</button>
				</div>
			</div>
		{/if}
		{/if}
	</section>
{/if}

<style>
	.pf-cards {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 6px;
	}
	.pf-card {
		flex-direction: column;
		gap: 0;
		min-height: 48px;
		padding: 5px 6px;
	}
	.pf-dim {
		font-size: 11px;
		opacity: 0.7;
	}
	.plb-item p {
		flex: 1 1 100%;
		margin: 0;
		overflow-wrap: anywhere;
	}
	.pf-acts {
		width: 100%;
	}
</style>
