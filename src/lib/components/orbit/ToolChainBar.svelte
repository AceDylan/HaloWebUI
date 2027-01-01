<script lang="ts">
	// 机舱工具连招仪 (ToolCallGroup.svelte):
	// Rendered inside expanded multi-step tool call groups: shows action category breakdown,
	// copies a troubleshooting prompt for any failed/interrupted steps, and rewards signing off.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { artUrl } from './art';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import {
		analyzeToolChain,
		buildToolRetryPrompt,
		claimToolChainReward,
		TOOL_KIND_LABELS,
		toolChainRewarded,
		type ToolActionKind,
		type ToolCallLike
	} from './tool-chain';

	export let groupId = '';
	export let calls: ToolCallLike[] = [];
	export let owner = '';

	let ready = false;
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: summary = analyzeToolChain(calls);
	$: runKey = groupId || `tc-${summary.total}-${summary.topKind}-${summary.failed}`;
	$: rewarded = toolChainRewarded($save, runKey);
	$: kinds = (['terminal', 'file', 'search', 'image', 'other'] as ToolActionKind[]).filter(
		(k) => summary.counts[k] > 0
	);

	function signoff() {
		if (!owner || summary.running > 0 || summary.total < 2 || rewarded) return;
		let earned = 0;
		change((s) => {
			earned = claimToolChainReward(s, runKey, summary.total, summary.issues.length);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'gem');
		buzz(16);
	}

	async function copyRetry() {
		const text = buildToolRetryPrompt(summary.issues);
		if (!text) return;
		if (await copyToClipboard(text)) toast.success('已复制异常步骤排查单');
		else toast.error('复制失败');
	}
</script>

{#if ready && summary.total >= 2}
	<section
		class="tl-box not-prose halo-own-size"
		aria-label="机舱工具连招仪"
		data-halo-tool-chain={summary.running > 0 ? 'running' : summary.issues.length ? 'warn' : 'ok'}
	>
		<header class="tl-head">
			<img class="tl-icon" src={artUrl('icon-bolt')} alt="" />
			<div class="tl-title">
				<b>机舱连招 · {summary.total} 步</b>
				<span class="tl-badge" data-warn={summary.issues.length > 0 ? '1' : '0'}>{summary.healthBadge}</span>
				<small>主力动作：{summary.topLabel} · 完成 {summary.done}/{summary.total}</small>
			</div>
			{#if rewarded}
				<span class="tl-done" role="status" data-halo-tl-done>
					✓ 已签收{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if owner && summary.running === 0}
				<button type="button" class="tl-claim" data-halo-tl-claim on:click={signoff}>
					签收机舱日志
				</button>
			{/if}
		</header>

		<div class="tl-chips" aria-label="工具动作构成">
			{#each kinds as kind (kind)}
				<span class="tl-chip" data-kind={kind}>
					{TOOL_KIND_LABELS[kind]} ×{summary.counts[kind]}
				</span>
			{/each}
			{#if summary.issues.length > 0}
				<button type="button" class="tl-copy" data-halo-tl-copy on:click={copyRetry}>
					📋 复制异常步骤排查单（{summary.issues.length}）
				</button>
			{/if}
		</div>
	</section>
{/if}

<style>
	.tl-box {
		display: flex;
		flex-direction: column;
		gap: 7px;
		margin-bottom: 8px;
		padding: 8px 10px;
		border-radius: 11px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.9), rgba(224, 242, 254, 0.65));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 11.5px;
	}
	:global(.dark) .tl-box {
		background: linear-gradient(135deg, rgba(30, 41, 59, 0.7), rgba(49, 46, 129, 0.34));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
	}
	.tl-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.tl-icon {
		width: 22px;
		height: 22px;
		flex: none;
		object-fit: contain;
	}
	.tl-title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 3px 6px;
		min-width: 0;
		flex: 1 1 160px;
	}
	.tl-title b {
		font-size: 12px;
		font-weight: 800;
		color: #2a1440;
	}
	:global(.dark) .tl-title b {
		color: #f5f3ff;
	}
	.tl-title small {
		flex: 1 0 100%;
		font-size: 11px;
		color: #4b5563;
	}
	:global(.dark) .tl-title small {
		color: #cbd5e1;
	}
	.tl-badge {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(16, 185, 129, 0.18);
		color: #065f46;
		font-size: 10.5px;
		font-weight: 800;
	}
	.tl-badge[data-warn='1'] {
		background: rgba(245, 158, 11, 0.22);
		color: #92400e;
	}
	:global(.dark) .tl-badge {
		color: #6ee7b7;
	}
	:global(.dark) .tl-badge[data-warn='1'] {
		color: #fcd34d;
	}
	.tl-claim,
	.tl-copy {
		min-height: 36px;
		padding: 0 10px;
		border-radius: 9px;
		font-size: 11.5px;
		font-weight: 700;
		cursor: pointer;
	}
	.tl-claim {
		background: #ffc83d;
		border: 1.5px solid #2a1440;
		color: #2a1440;
	}
	.tl-copy {
		margin-left: auto;
		background: #2a1440;
		border: none;
		color: #fff8e6;
	}
	:global(.dark) .tl-copy {
		background: #ffc83d;
		color: #2a1440;
	}
	.tl-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 800;
		color: #0f766e;
	}
	:global(.dark) .tl-done {
		color: #5eead4;
	}
	.tl-done em {
		font-style: normal;
		color: #b45309;
	}
	.tl-chips {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
	}
	.tl-chip {
		padding: 2px 7px;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.78);
		color: #374151;
		font-size: 10.5px;
		font-weight: 700;
	}
	:global(.dark) .tl-chip {
		background: rgba(15, 23, 42, 0.52);
		color: #e5e7eb;
	}
</style>
