<script lang="ts">
	// 长对话 · 记忆舱压舱仪表 (ContextUsageRing.svelte):
	// Shown inside the ContextUsageRing dropdown when 游戏点缀 is on. Translates context ratio
	// into a spacecraft memory-cabin status badge and displays cumulative safe handoffs.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import { vaultStatsOf, vaultStatusOf } from './memory-vault';
	import { closeSave, openSave, save } from './save';

	export let ratio = 0;
	export let owner = '';

	let ready = false;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: status = vaultStatusOf(ratio);
	$: stats = vaultStatsOf($save);
</script>

{#if ready && !$offPlays.has('memory-vault')}
	<div
		class="plb is-row not-prose halo-own-size"
		data-level={status.level}
		aria-label="记忆舱舱压状态"
		data-halo-memory-vault={status.level}
	>
		<img class="plb-icon" src={artUrl(status.icon)} alt="" />
		<div class="plb-text">
			<div class="plb-line">
				<b>{status.title}</b>
				<span class="plb-tag">{status.badge}</span>
			</div>
			<small>{status.hint}</small>
			{#if stats.handoffs > 0}
				<span class="plb-note">累计安全换舱 {stats.handoffs} 次</span>
			{/if}
		</div>
		<button
			type="button"
			class="plb-btn"
			data-halo-vault-open-crew
			title="进星港调度塔看伙伴负载或切换默认对话模型"
			on:click={() => void launch('crew')}
		>
			调度塔 ›
		</button>
		<PlayOff id="memory-vault" />
	</div>
{/if}
