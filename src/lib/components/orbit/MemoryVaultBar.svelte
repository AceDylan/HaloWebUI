<script lang="ts">
	// 长对话 · 记忆舱压舱仪表 (ContextUsageRing.svelte):
	// Shown inside the ContextUsageRing dropdown when 游戏点缀 is on. Translates context ratio
	// into a spacecraft memory-cabin status badge and displays cumulative safe handoffs.
	import { onMount } from 'svelte';
	import { artUrl } from './art';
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

{#if ready}
	<div
		class="mv-box not-prose halo-own-size"
		data-level={status.level}
		aria-label="记忆舱舱压状态"
		data-halo-memory-vault={status.level}
	>
		<img class="mv-icon" src={artUrl(status.icon)} alt="" />
		<div class="mv-body">
			<div class="mv-top">
				<b>{status.title}</b>
				<span class="mv-badge">{status.badge}</span>
			</div>
			<small>{status.hint}</small>
			{#if stats.handoffs > 0}
				<span class="mv-stat">累计安全换舱 {stats.handoffs} 次</span>
			{/if}
		</div>
	</div>
{/if}

<style>
	.mv-box {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		margin-top: 8px;
		padding: 7px 9px;
		border-radius: 10px;
		background: rgba(255, 248, 230, 0.85);
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 11.5px;
	}
	:global(.dark) .mv-box {
		background: rgba(56, 42, 86, 0.34);
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
	}
	.mv-box[data-level='warn'] {
		background: rgba(255, 251, 235, 0.92);
	}
	.mv-box[data-level='critical'] {
		background: rgba(254, 242, 242, 0.92);
	}
	:global(.dark) .mv-box[data-level='critical'] {
		background: rgba(153, 27, 27, 0.24);
	}
	.mv-icon {
		width: 22px;
		height: 22px;
		flex: none;
		object-fit: contain;
	}
	.mv-body {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
		flex: 1;
	}
	.mv-top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
	}
	.mv-top b {
		font-size: 12px;
		font-weight: 800;
	}
	.mv-badge {
		padding: 0 6px;
		border-radius: 999px;
		background: rgba(255, 200, 61, 0.32);
		color: #2a1440;
		font-size: 10.5px;
		font-weight: 800;
	}
	:global(.dark) .mv-badge {
		background: rgba(255, 200, 61, 0.22);
		color: #fde68a;
	}
	.mv-body small {
		font-size: 11px;
		line-height: 1.4;
		color: var(--color-gray-600, #4b5563);
	}
	:global(.dark) .mv-body small {
		color: var(--color-gray-300, #d1d5db);
	}
	.mv-stat {
		font-size: 10.5px;
		font-weight: 700;
		color: #0f766e;
	}
	:global(.dark) .mv-stat {
		color: #5eead4;
	}
</style>
