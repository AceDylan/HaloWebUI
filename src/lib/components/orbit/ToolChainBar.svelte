<script lang="ts">
	// 机舱工具连招仪 (ToolCallGroup.svelte):
	// Rendered inside expanded multi-step tool call groups: shows action category breakdown,
	// and puts a troubleshooting prompt for the failed/interrupted ones into the message box. Only
	// that is worth coins: a chain that went well needs nothing from anybody.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { fillChat } from '$lib/utils/prefill';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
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

	function askRetry() {
		const text = buildToolRetryPrompt(summary.issues);
		if (!text) return;
		fillChat(text);
		if (!owner || summary.running > 0 || rewarded) return;
		let earned = 0;
		change((s) => {
			earned = claimToolChainReward(s, runKey, summary.total, summary.issues.length);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'gem');
		buzz(16);
	}

</script>

{#if ready && summary.total >= 2 && !$offPlays.has('tool-chain')}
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
					✓ 已带去排查{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{/if}
			<button
				type="button"
				class="plb-btn"
				data-halo-tl-open-crew
				title="进星港调度塔看各模型与伙伴近期表现"
				on:click={() => void launch('crew')}
			>
				调度塔 ›
			</button>
			<PlayOff id="tool-chain" />
		</header>

		<div class="plb-row" aria-label="工具动作构成">
			{#each kinds as kind (kind)}
				<span class="plb-chip" data-kind={kind}>
					{TOOL_KIND_LABELS[kind]} ×{summary.counts[kind]}
				</span>
			{/each}
			{#if summary.issues.length > 0}
				<button type="button" class="plb-btn" data-halo-tl-copy on:click={askRetry}>
					让它补做出错的 {summary.issues.length} 步
				</button>
			{/if}
		</div>
	</section>
{/if}
