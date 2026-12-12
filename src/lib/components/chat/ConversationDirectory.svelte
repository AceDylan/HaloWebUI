<script lang="ts">
	import { tick } from 'svelte';
	import { pendingMessageReveal } from '$lib/stores';
	import { removeDetails, stripThinkingBlocks } from '$lib/utils';
	import Modal from '$lib/components/common/Modal.svelte';

	type Entry = { role: string; parentId?: string | null; content?: unknown };
	export let history: { currentId: string | null; messages: Record<string, Entry> };
	export let chatId: string;

	let show = false;
	let search: HTMLInputElement;
	let query = '';
	let filter = 'auto';
	const filters = [
		['auto', '目录'],
		['user', '只看提问'],
		['assistant', '只看回复']
	];

	// Walk the current branch only while open. A broken parent link must not loop forever.
	function branch(state: typeof history) {
		const seen = new Set<string>();
		const rows = [];
		let id = state.currentId;
		while (id && !seen.has(id)) {
			seen.add(id);
			const entry: Entry = state.messages[id];
			if (!entry) break;
			const { role, content } = entry;
			if (role === 'user' || role === 'assistant') {
				const raw = Array.isArray(content)
					? content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join(' ')
					: typeof content === 'string'
						? content
						: '';
				const text = (
					role === 'assistant'
						? stripThinkingBlocks(
								removeDetails(raw, ['reasoning', 'code_interpreter', 'tool_calls'])
							).replace(
								/<(?:think|thinking|reasoning)>[\s\S]*$|<details\s+type="(?:reasoning|code_interpreter|tool_calls)"[^>]*>[\s\S]*$/i,
								''
							)
						: raw
				)
					.replace(/\s+/g, ' ')
					.trim();
				if (text || role === 'user') rows.push({ id, role, text: text || '附件提问' });
			}
			id = entry.parentId ?? null;
		}
		return rows.reverse();
	}

	$: rows = show ? branch(history) : [];
	$: term = query.trim().replace(/\s+/g, ' ').toLowerCase();
	$: matches = rows.flatMap(({ id, role, text }) => {
		if (filter === 'auto' ? !term && role !== 'user' : filter !== role) return [];
		const index = term ? text.toLowerCase().indexOf(term) : 0;
		if (index < 0) return [];
		const start = Math.max(0, index - 25);
		const end = start + 110;
		return [
			{
				id,
				role,
				before: (start ? '…' : '') + text.slice(start, index),
				hit: text.slice(index, index + term.length),
				after: text.slice(index + term.length, end) + (text.length > end ? '…' : '')
			}
		];
	});

	function reveal(id: string) {
		show = false;
		pendingMessageReveal.set({ chatId, messageId: id });
	}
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
<Modal bind:show>
	<div class="flex max-h-[80dvh] flex-col gap-3 p-4 text-sm text-gray-800 dark:text-gray-100">
		<div class="flex items-center justify-between">
			<strong>当前分支 · 对话目录</strong>
			<button type="button" class="px-3 py-2" on:click={() => (show = false)}>关闭</button>
		</div>
		<input
			type="search"
			bind:this={search}
			bind:value={query}
			maxlength="120"
			aria-label="搜索当前分支"
			placeholder="搜索提问和回复"
			class="rounded-xl bg-gray-500/10 p-3"
			on:keydown={(e) => {
				if (e.key === 'Enter' && !e.isComposing && matches.length) {
					e.preventDefault();
					reveal(matches[0].id);
				}
			}}
		/>
		<div class="flex flex-wrap items-center gap-1 text-xs">
			{#each filters as option}
				<button
					type="button"
					aria-pressed={filter === option[0]}
					class="rounded-xl px-3 py-2 {filter === option[0]
						? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
						: ''}"
					on:click={() => (filter = option[0])}
					>{option[0] === 'auto' && term ? '全部' : option[1]}</button
				>
			{/each}
			<span class="ml-auto opacity-70" role="status">{matches.length} 条</span>
		</div>
		<div class="min-h-0 overflow-y-auto overscroll-contain">
			{#each matches as row (row.id)}
				<button
					type="button"
					class="flex w-full gap-3 rounded-lg p-2 text-left hover:bg-gray-500/10"
					on:click={() => reveal(row.id)}
				>
					<span class="shrink-0 pt-0.5 text-xs opacity-70"
						>{row.role === 'user' ? '提问' : '回复'}</span
					>
					<span class="break-all"
						>{row.before}{#if row.hit}<mark class="rounded bg-amber-200 px-0.5 text-gray-900"
								>{row.hit}</mark
							>{/if}{row.after}</span
					>
				</button>
			{:else}
				<p class="py-6 text-center opacity-70">当前分支没有匹配的消息</p>
			{/each}
		</div>
	</div>
</Modal>
