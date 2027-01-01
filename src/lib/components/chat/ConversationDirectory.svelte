<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { getChatBookmarkIds } from '$lib/apis/bookmarks';
	import { chatBookmarkIds, chatTitle, pendingMessageReveal, user } from '$lib/stores';
	import { playOn } from '$lib/components/orbit/on';
	import {
		directoryRows,
		selectedExcerpt,
		type DirectoryHistory,
		type Excerpt
	} from '$lib/utils/chat-excerpt';
	import Modal from '$lib/components/common/Modal.svelte';
	import ExcerptEditor from '$lib/components/common/ExcerptEditor.svelte';

	export let history: DirectoryHistory;
	export let chatId: string;

	let show = false;
	let search: HTMLInputElement;
	let query = '';
	let filter = 'auto';
	let selecting = false;
	let selection = new Set<string>();
	let excerpt: Excerpt | null = null;
	const filters = [
		['auto', '目录'],
		['user', '只看提问'],
		['assistant', '只看回复'],
		['kept', '已收藏']
	];

	// Chat sets the id during its first reactive pass. This component is keyed by
	// that id and mounts after history has loaded, including on direct /c/ visits.
	let mounted = false;
	let reading = false;
	let failed = false;
	onMount(() => {
		mounted = true;
		chatBookmarkIds.set({ chatId, ids: new Set() });
		if (chatId && !chatId.startsWith('local')) void readBookmarks();
		return () => {
			mounted = false;
		};
	});

	async function readBookmarks() {
		if (reading) return;
		reading = true;
		failed = false;
		const token = localStorage.token;
		const before = $chatBookmarkIds.ids;
		try {
			const result = await getChatBookmarkIds(token, chatId);
			if (!mounted || token !== localStorage.token || $chatBookmarkIds.chatId !== chatId) return;
			if (!Array.isArray(result)) throw new Error();
			const ids = new Set(result);
			// Preserve a keep/remove made while the request was in flight.
			for (const id of $chatBookmarkIds.ids) if (!before.has(id)) ids.add(id);
			for (const id of before) if (!$chatBookmarkIds.ids.has(id)) ids.delete(id);
			chatBookmarkIds.set({ chatId, ids });
		} catch {
			if (mounted) failed = true;
		} finally {
			reading = false;
		}
	}

	$: rows = show ? directoryRows(history) : [];
	$: term = query.trim().replace(/\s+/g, ' ').toLowerCase();
	$: matches = rows.flatMap(({ id, role, text, selectable, report, preview }) => {
		const kept = $chatBookmarkIds.chatId === chatId && $chatBookmarkIds.ids.has(id);
		if (filter === 'kept' && !kept) return [];
		if (filter === 'auto' && !term && !selecting && role !== 'user' && !report) return [];
		if ((filter === 'user' || filter === 'assistant') && filter !== role) return [];
		if (filter === 'user' && report) return [];
		const index = term ? text.toLowerCase().indexOf(term) : 0;
		if (index < 0) return [];
		const start = Math.max(0, index - 25);
		const end = start + 110;
		return [
			{
				id,
				role,
				kept,
				selectable,
				report,
				before: (start ? '…' : '') + text.slice(start, index),
				hit: text.slice(index, index + term.length),
				after:
					report && !term
						? (preview ?? '')
						: text.slice(index + term.length, end) + (text.length > end ? '…' : '')
			}
		];
	});
	$: eligible = matches.filter((row) => row.selectable);
	$: allSelected = eligible.length > 0 && eligible.every((row) => selection.has(row.id));
	$: if (!show) {
		selecting = false;
		selection = new Set();
		excerpt = null;
	}

	function pick(id: string) {
		if (selecting) {
			if (selection.has(id)) selection.delete(id);
			else selection.add(id);
			selection = new Set(selection);
		} else {
			show = false;
			pendingMessageReveal.set({ chatId, messageId: id });
		}
	}

	function toggleMatches() {
		for (const row of eligible) {
			if (allSelected) selection.delete(row.id);
			else selection.add(row.id);
		}
		selection = new Set(selection);
	}

	// The branch can change while the directory is open. Never quietly omit selected text.
	$: selectedCount = rows.filter((row) => row.selectable && selection.has(row.id)).length;
	$: voyageRows = show
		? rows.map((row) => ({
				id: row.id,
				role: row.role,
				text: row.text,
				kept: $chatBookmarkIds.chatId === chatId && $chatBookmarkIds.ids.has(row.id),
				selectable: row.selectable,
				report: row.report ?? null,
				preview: row.preview ?? null
			}))
		: [];
</script>

<button
	type="button"
	class="shrink-0 rounded-lg px-2 py-1.5 hover:bg-gray-500/10"
	on:click={async () => {
		show = true;
		await tick();
		search?.focus();
	}}>对话目录</button
>
<Modal bind:show dismissible={!excerpt}>
	<div
		class="directory flex max-h-[85dvh] flex-col gap-3 p-4 text-sm text-gray-800 dark:text-gray-100"
	>
		<div class="flex items-center gap-1">
			<strong class="mr-auto">当前分支 · 对话目录</strong>
			<button
				type="button"
				class="workspace-chip"
				aria-pressed={selecting}
				on:click={() => {
					selecting = !selecting;
					selection = new Set();
				}}
			>
				{selecting ? '取消多选' : '多选摘录'}
			</button>
			<button type="button" class="workspace-chip" on:click={() => (show = false)}>关闭</button>
		</div>
		<input
			type="search"
			bind:this={search}
			bind:value={query}
			maxlength="120"
			aria-label="搜索当前分支"
			placeholder="搜索提问和回复"
			class="workspace-field w-full"
			on:keydown={(e) => {
				if (e.key === 'Enter' && !e.isComposing && matches.length) {
					e.preventDefault();
					if (!selecting || matches[0].selectable) pick(matches[0].id);
				}
			}}
		/>
		<div class="flex flex-wrap items-center gap-2 text-xs">
			<div class="halo-seg halo-seg-tabs inline-flex max-w-full flex-wrap items-center">
				{#each filters as option}
					<button
						type="button"
						aria-pressed={filter === option[0]}
						data-active={filter === option[0] ? '' : undefined}
						on:click={() => (filter = option[0])}
						>{option[0] === 'auto' && (term || selecting) ? '全部' : option[1]}</button
					>
				{/each}
			</div>
			<span class="ml-auto opacity-70" role="status">{matches.length} 条</span>
		</div>
		{#if filter === 'kept' && failed}
			<p role="alert" class="text-center">
				收藏读取失败 <button type="button" class="workspace-chip ml-1" on:click={readBookmarks}
					>重试</button
				>
			</p>
		{:else if filter === 'kept' && reading}
			<p role="status" class="text-center">正在读取收藏…</p>
		{/if}
		{#if show && $playOn && $user?.id && voyageRows.length >= 2}
			{#await import('$lib/components/orbit/VoyageLogBar.svelte') then { default: VoyageLogBar }}
				<VoyageLogBar
					{chatId}
					rows={voyageRows}
					owner={$user.id}
					onJump={(id) => {
						show = false;
						pendingMessageReveal.set({ chatId, messageId: id });
					}}
					onStartExcerpt={() => {
						selecting = true;
					}}
				/>
			{:catch}<!-- optional play layer -->{/await}
		{/if}
		<div class="min-h-0 overflow-y-auto overscroll-contain">
			{#each matches as row (row.id)}
				<button
					type="button"
					class="flex w-full items-start gap-2 rounded-lg p-2 text-left hover:bg-gray-500/10 disabled:opacity-50"
					class:chosen={selecting && selection.has(row.id)}
					aria-pressed={selecting ? selection.has(row.id) : undefined}
					disabled={selecting && !row.selectable}
					on:click={() => pick(row.id)}
				>
					{#if selecting}
						<span
							class="shrink-0 mt-0.5 grid size-4 place-content-center rounded border text-xs"
							aria-hidden="true">{selection.has(row.id) ? '✓' : ''}</span
						>
					{/if}
					<span class="shrink-0 pt-0.5 text-xs opacity-70"
						>{row.report ? '报告' : row.role === 'user' ? '提问' : '回复'}{#if row.kept}<span
								class="block text-primary-700 dark:text-primary-300">收藏</span
							>{/if}</span
					>
					<span class="min-w-0 break-all" class:text-xs={row.report}
						>{#if row.report}<span class="block text-sm" data-directory-report>{row.report}</span
							>{/if}<span class:opacity-70={row.report}
							>{row.before}{#if row.hit}<mark class="rounded bg-amber-200 px-0.5 text-gray-900"
									>{row.hit}</mark
								>{/if}{row.after}</span
						></span
					>
				</button>
			{:else}
				{#if filter !== 'kept' || (!reading && !failed)}
					<p class="py-6 text-center opacity-70">
						{filter === 'kept' && !term ? '当前分支还没有收藏的回复' : '当前分支没有匹配的消息'}
					</p>
				{/if}
			{/each}
		</div>
		{#if selecting}
			<div class="text-xs">
				<p role="status" class="mb-2 opacity-75">
					{selectedCount !== selection.size
						? '部分消息已变更，请清空后重选。'
						: '跨筛选保留选择，按对话顺序摘录已完成的文字。'}
				</p>
				<div class="flex flex-wrap items-center gap-2">
					<button
						type="button"
						class="workspace-chip"
						on:click={toggleMatches}
						disabled={!eligible.length}>{allSelected ? '取消匹配项' : '全选匹配项'}</button
					>
					<button
						type="button"
						class="workspace-chip"
						on:click={() => (selection = new Set())}
						disabled={!selection.size}>清空</button
					>
					<button
						type="button"
						class="workspace-primary-button ml-auto"
						disabled={!selectedCount || selectedCount !== selection.size}
						on:click={() => (excerpt = selectedExcerpt(rows, selection, chatId, $chatTitle))}
						>预览摘录（{selection.size}）</button
					>
				</div>
			</div>
		{/if}
	</div>
</Modal>

{#if show && excerpt}
	<ExcerptEditor {excerpt} close={() => (excerpt = null)} on:open={() => (show = false)} />
{/if}

<style>
	.directory button {
		min-height: 36px;
	}
	.chosen {
		background: color-mix(in oklab, var(--color-primary-500) 10%, transparent);
	}
	.chosen > span:first-child {
		background: var(--color-primary-600);
		color: white;
		border-color: transparent;
	}
</style>
