<script lang="ts">
	// 协作台 · 验船安检清单 (ChangesView.svelte): highlights risky files first, lets the user stamp
	// 放行 / 标疑 on changed files while reviewing diffs, generates a structured rework prompt
	// for flagged files (copy or handoff — never auto-sends), and rewards thorough pre-ship review.
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import './play-bar.css';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils';
	import { handOff, HANDOFF_PATH } from '$lib/utils/handoff';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import {
		buildInspectItems,
		buildReworkPrompt,
		claimInspectReward,
		filterInspectItems,
		inspectRankOf,
		inspectRewarded,
		inspectSummaryOf,
		loadInspectMarks,
		safeLowRiskPending,
		saveInspectMarks,
		signOf,
		type ChangeFileLike,
		type InspectFilter,
		type InspectMark,
		type InspectVerdict
	} from './ship-inspect';

	export let teamId: string;
	export let projectName = '';
	export let branch = '';
	export let files: ChangeFileLike[] = [];
	export let owner = '';
	export let onInspectFile: ((path: string) => void) | undefined = undefined;
	/** where the list of what one doubts goes: to the lead of the team, never sent by itself */
	export let onRework: ((text: string) => void) | undefined = undefined;

	let ready = false;
	let expanded = false;
	let showAll = false;
	let filter: InspectFilter = 'all';
	let marks: Record<string, InspectMark> = {};
	let loadedTeam = '';
	let paid = 0;

	// once more when the save is there: what was marked on another device comes with it
	function hydrate(id: string, all = ready) {
		if (!id || `${id}|${all}` === loadedTeam) return;
		loadedTeam = `${id}|${all}`;
		marks = loadInspectMarks(id);
		filter = 'all';
		paid = 0;
	}

	onMount(() => {
		hydrate(teamId);
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: hydrate(teamId, ready);
	$: items = buildInspectItems(files, marks);
	$: summary = inspectSummaryOf(items);
	$: rank = inspectRankOf($save);
	// only once one was looked at by hand: pressing one button is no checking
	$: lowPending = summary.checked ? safeLowRiskPending(items) : [];
	$: activeFilter = (
		filter === 'high' && summary.highTotal === 0
			? 'all'
			: filter === 'pending' && summary.checked >= summary.total
				? 'all'
				: filter === 'flagged' && summary.flagged === 0
					? 'all'
					: filter
	) as InspectFilter;
	$: filteredItems = filterInspectItems(items, activeFilter);
	$: rewarded = inspectRewarded($save, teamId);
	$: pct = summary.target ? Math.min(100, Math.round((summary.checked / summary.target) * 100)) : 0;
	$: visibleItems = showAll || activeFilter !== 'all' ? filteredItems : filteredItems.slice(0, Math.max(4, summary.highTotal));
	$: reworkText = buildReworkPrompt(projectName, branch, items);

	const signAt = (path: string) => signOf(files.find((file) => file.path === path) ?? { path });

	function stamp(path: string, verdict: InspectVerdict) {
		const sign = signAt(path);
		const prev = marks[path]?.sign === sign ? marks[path] : undefined;
		const nextVerdict: InspectVerdict = prev?.verdict === verdict ? 'pending' : verdict;
		marks = {
			...marks,
			[path]: { verdict: nextVerdict, sign, note: nextVerdict === 'flag' ? prev?.note ?? '' : '' }
		};
		saveInspectMarks(teamId, marks);
		setMuted($save.pref.mute === true);
		play(nextVerdict === 'flag' ? 'snap' : 'tap');
		buzz(14);
	}

	function setNote(path: string, note: string) {
		marks = {
			...marks,
			[path]: { verdict: 'flag', sign: signAt(path), note: note.slice(0, 120) }
		};
		saveInspectMarks(teamId, marks);
	}

	function passLowRisk() {
		const safe = safeLowRiskPending(items);
		if (!safe.length) return;
		const next = { ...marks };
		for (const item of safe) {
			next[item.path] = { verdict: 'pass', sign: signAt(item.path), note: '' };
		}
		marks = next;
		saveInspectMarks(teamId, marks);
		setMuted($save.pref.mute === true);
		play('tap');
		buzz(14);
	}

	function settle() {
		if (!summary.readyToSettle || rewarded || !owner) return;
		let earned = 0;
		change((s) => {
			earned = claimInspectReward(s, teamId, items);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'snap');
		buzz(24);
	}

	async function copyRework() {
		if (!reworkText) return;
		if (await copyToClipboard(reworkText)) toast.success('已复制标疑返工清单');
		else toast.error('复制失败，请手动选中');
	}

	function sendReworkToChat() {
		if (!reworkText) return;
		let ok = false;
		try {
			ok = handOff(sessionStorage, { to: 'chat', text: reworkText, ownerId: owner || undefined });
		} catch {
			ok = false;
		}
		if (ok) {
			setMuted($save.pref.mute === true);
			play('tap');
			void goto(HANDOFF_PATH.chat);
		} else {
			toast.error('交接失败，请改用「复制返工清单」');
		}
	}
</script>

{#if ready && files.length > 0 && !$offPlays.has('ship-inspect')}
	<section class="plb not-prose halo-own-size" aria-label="验船安检清单" data-halo-ship-inspect={teamId}>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('icon-shield')} alt="" />
			<div class="plb-text">
				<div class="plb-line">
					<b>验船安检</b>
					<span class="plb-row">
						{#if summary.highTotal > 0}
							<span class="plb-chip is-bad" data-halo-inspect-high>{summary.highTotal} 重点舱</span>
						{/if}
						<span class="plb-chip" data-halo-inspect-progress>已检 {summary.checked}/{summary.target}</span>
						{#if summary.flagged > 0}
							<span class="plb-chip is-warn">{summary.flagged} 存疑</span>
						{/if}
						{#if rank.runs > 0}
							<span class="plb-chip" data-halo-inspect-rank>{rank.title} · {rank.runs} 次</span>
						{/if}
					</span>
				</div>
				<div class="plb-meter" aria-hidden="true">
					<i style:width={`${pct}%`}></i>
				</div>
			</div>

			<div class="plb-row">
				{#if rewarded}
					<span class="plb-done" role="status" data-halo-inspect-done>
						✓ 已验船{#if paid}<em>+{paid} 星币</em>{/if}
					</span>
				{:else if summary.readyToSettle}
					<button type="button" class="plb-btn is-gold" data-halo-inspect-claim on:click={settle}>
						完成验船
					</button>
				{/if}
				<button
					type="button"
					class="plb-btn"
					aria-expanded={expanded}
					data-halo-inspect-toggle
					on:click={() => (expanded = !expanded)}
				>
					{expanded ? '收起清单' : '逐舱安检'}
				</button>
				<button
					type="button"
					class="plb-btn"
					data-halo-inspect-open-gate
					title="进星港星门讨伐查看战利品与星门状态"
					on:click={() => void launch('gate')}
				>
					星门讨伐 ›
				</button>
			</div>
			<PlayOff id="ship-inspect" />
		</header>

		{#if expanded}
			<p class="plb-note">
				重点舱（登录/权限/迁移/构建配置/大改动）排在最前；点文件名可直接展开下方 diff。全部重点舱且至少核对 {summary.target} 个文件即可完成验船。
			</p>
			{#if items.length >= 3 || lowPending.length > 0}
				<div class="plb-row" data-halo-inspect-filters>
					{#if items.length >= 3}
						<button
							type="button"
							class="plb-pick {activeFilter === 'all' ? 'is-on' : ''}"
							aria-pressed={activeFilter === 'all'}
							data-halo-inspect-filter="all"
							on:click={() => (filter = 'all')}>全部 {items.length}</button
						>
						{#if summary.highTotal > 0}
							<button
								type="button"
								class="plb-pick {activeFilter === 'high' ? 'is-on' : ''}"
								aria-pressed={activeFilter === 'high'}
								data-halo-inspect-filter="high"
								on:click={() => (filter = 'high')}>重点舱 {summary.highTotal}</button
							>
						{/if}
						{#if summary.checked < summary.total}
							<button
								type="button"
								class="plb-pick {activeFilter === 'pending' ? 'is-on' : ''}"
								aria-pressed={activeFilter === 'pending'}
								data-halo-inspect-filter="pending"
								on:click={() => (filter = 'pending')}>待检 {summary.total - summary.checked}</button
							>
						{/if}
						{#if summary.flagged > 0}
							<button
								type="button"
								class="plb-pick {activeFilter === 'flagged' ? 'is-on' : ''}"
								aria-pressed={activeFilter === 'flagged'}
								data-halo-inspect-filter="flagged"
								on:click={() => (filter = 'flagged')}>存疑 {summary.flagged}</button
							>
						{/if}
					{/if}
					{#if lowPending.length > 0}
						<button
							type="button"
							class="plb-btn"
							data-halo-inspect-pass-low
							on:click={passLowRisk}
						>
							测试/样式/文档一起放行（{lowPending.length}）
						</button>
					{/if}
				</div>
			{/if}
			<ul class="plb-list">
				{#each visibleItems as item (item.path)}
					<li class="plb-item" data-risk={item.risk} data-verdict={item.verdict} data-halo-inspect-row={item.path}>
						<div class="si-row-main">
							<i class="plb-dot is-{item.risk}" title={item.riskLabel}></i>
							<button
								type="button"
								class="si-path"
								title={`展开 ${item.path} 的代码差异`}
								on:click={() => onInspectFile?.(item.path)}
							>
								<code>{item.path}</code>
								<small>{item.riskLabel}{item.binary ? ' · 二进制' : ` · +${item.added} / −${item.removed}`}</small>
							</button>
							<div class="plb-row" role="group" aria-label={`审阅 ${item.path}`}>
								<button
									type="button"
									class="plb-pick {item.verdict === 'pass' ? 'is-good' : ''}"
									aria-pressed={item.verdict === 'pass'}
									data-halo-inspect-pass={item.path}
									on:click={() => stamp(item.path, 'pass')}>✓ 放行</button
								>
								<button
									type="button"
									class="plb-pick {item.verdict === 'flag' ? 'is-warn' : ''}"
									aria-pressed={item.verdict === 'flag'}
									data-halo-inspect-flag={item.path}
									on:click={() => stamp(item.path, 'flag')}>标疑</button
								>
							</div>
						</div>
						{#if item.verdict === 'flag'}
							<input
								type="text"
								class="plb-input"
								placeholder="记一句要让团队复查的点（可选，将带入返工单）"
								value={item.note}
								maxlength="120"
								data-halo-inspect-note={item.path}
								on:input={(e) => setNote(item.path, e.currentTarget.value)}
							/>
						{/if}
					</li>
				{/each}
			</ul>

			<footer class="plb-row">
				{#if items.length > visibleItems.length}
					<button type="button" class="plb-btn is-link" on:click={() => (showAll = true)}>
						展开其余 {items.length - visibleItems.length} 个文件
					</button>
				{/if}
				{#if reworkText}
					{#if onRework}
						<button type="button" class="plb-btn is-main" data-halo-inspect-rework on:click={() => onRework?.(reworkText)}>
							交给负责人返工（{summary.flagged} 项）
						</button>
					{/if}
					<button type="button" class="plb-btn {onRework ? '' : 'is-main'}" data-halo-inspect-handoff on:click={sendReworkToChat}>
						带去对话追问 ›
					</button>
					<button type="button" class="plb-btn" data-halo-inspect-copy on:click={copyRework}>
						复制 {summary.flagged} 项返工清单
					</button>
				{/if}
			</footer>
		{/if}
	</section>
{/if}

<style>
	.si-row-main {
		display: flex;
		flex: 1 1 100%;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 9px;
		min-width: 0;
	}
	.si-path {
		display: flex;
		flex: 1 1 180px;
		flex-direction: column;
		min-width: 0;
		min-height: 34px;
		justify-content: center;
		border: 0;
		background: none;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}
	.si-path code {
		overflow-wrap: anywhere;
		background: none;
		color: inherit;
		font-size: 12px;
	}
	.si-path:hover code {
		text-decoration: underline;
	}
</style>
