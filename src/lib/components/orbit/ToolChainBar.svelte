<script lang="ts">
	// 机舱工具连招仪 (ToolCallGroup.svelte):
	// Rendered inside expanded multi-step tool call groups: shows action category breakdown,
	// copies a troubleshooting prompt for any failed/interrupted steps, and rewards signing off.
	import { onMount } from 'svelte';
	import './play-bar.css';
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
		class="plb not-prose halo-own-size"
		aria-label="机舱工具连招仪"
		data-halo-tool-chain={summary.running > 0 ? 'running' : summary.issues.length ? 'warn' : 'ok'}
	>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('icon-bolt')} alt="" />
			<div class="plb-text">
				<b>机舱连招 · {summary.total} 步</b>
				<span class="plb-tag {summary.issues.length ? 'is-warn' : 'is-good'}" data-warn={summary.issues.length > 0 ? '1' : '0'}>{summary.healthBadge}</span>
				<small>主力动作：{summary.topLabel} · 完成 {summary.done}/{summary.total}</small>
			</div>
			{#if rewarded}
				<span class="plb-done" role="status" data-halo-tl-done>
					✓ 已签收{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if owner && summary.running === 0}
				<button type="button" class="plb-btn is-gold" data-halo-tl-claim on:click={signoff}>
					签收机舱日志
				</button>
			{/if}
		</header>

		<div class="plb-row" aria-label="工具动作构成">
			{#each kinds as kind (kind)}
				<span class="plb-chip" data-kind={kind}>
					{TOOL_KIND_LABELS[kind]} ×{summary.counts[kind]}
				</span>
			{/each}
			{#if summary.issues.length > 0}
				<button type="button" class="plb-btn" data-halo-tl-copy on:click={copyRetry}>
					复制异常步骤排查单（{summary.issues.length}）
				</button>
			{/if}
		</div>
	</section>
{/if}
