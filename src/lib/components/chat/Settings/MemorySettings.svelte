<script lang="ts">
	// 记忆: the switch that lets the model save and look up short notes about this person
	// (features.memory on each chat request, read by the built-in memory tools), and the notes
	// themselves, which used to be stored with no way to see or remove them.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';

	import { settings } from '$lib/stores';
	import {
		addNewMemory,
		deleteMemoriesByUserId,
		deleteMemoryById,
		getMemories
	} from '$lib/apis/memories';
	import Switch from '$lib/components/common/Switch.svelte';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';

	export let saveSettings: (patch: Record<string, unknown>) => unknown;

	type Memory = { id: string; content: string; updated_at?: number; created_at?: number };

	let enabled = false;
	let memories: Memory[] | null = null;
	let loadFailed = false;
	let draft = '';
	let busy = false;
	let confirmClear = false;

	const load = async () => {
		loadFailed = false;
		try {
			const list = (await getMemories(localStorage.token)) as Memory[] | null;
			memories = (list ?? []).slice().sort(
				(a, b) => (b.updated_at ?? b.created_at ?? 0) - (a.updated_at ?? a.created_at ?? 0)
			);
		} catch {
			loadFailed = true;
			memories = [];
		}
	};

	const toggle = async (event: CustomEvent<boolean> | undefined) => {
		const wanted = event?.detail ?? enabled;
		try {
			await saveSettings({ memory: wanted });
		} catch {
			enabled = !wanted;
		}
	};

	const add = async () => {
		const content = draft.trim();
		if (!content || busy) return;
		busy = true;
		try {
			await addNewMemory(localStorage.token, content);
			draft = '';
			await load();
		} catch (error) {
			toast.error(`没能记下：${error}`);
		} finally {
			busy = false;
		}
	};

	const remove = async (memory: Memory) => {
		try {
			await deleteMemoryById(localStorage.token, memory.id);
			memories = (memories ?? []).filter((item) => item.id !== memory.id);
		} catch (error) {
			toast.error(`没能删除：${error}`);
		}
	};

	const clearAll = async () => {
		try {
			await deleteMemoriesByUserId(localStorage.token);
			memories = [];
			toast.success('已清空全部记忆');
		} catch (error) {
			toast.error(`没能清空：${error}`);
		}
	};

	const when = (memory: Memory) => {
		const seconds = memory.updated_at ?? memory.created_at;
		if (!seconds) return '';
		const date = new Date(seconds * 1000);
		return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
	};

	onMount(() => {
		enabled = $settings?.memory ?? false;
		load();
	});
</script>

<section class="glass-section p-5 space-y-4" data-memory-settings>
	<div class="flex items-start justify-between gap-3">
		<div class="min-w-0">
			<div class="text-base font-semibold text-gray-800 dark:text-gray-100">记忆</div>
			<div class="mt-0.5 text-xs leading-5 text-gray-500 dark:text-gray-400">
				打开后，AI 会把你在对话里提到的偏好和常用信息记下来，以后的对话会参考。记下的内容只有你自己能看到，可以随时删除。
			</div>
		</div>
		<Switch bind:state={enabled} on:change={toggle} />
	</div>

	<form class="flex items-center gap-2" on:submit|preventDefault={add}>
		<input
			class="min-w-0 flex-1 glass-input px-3 py-2 text-sm dark:text-gray-200 bg-transparent outline-hidden placeholder:text-gray-400"
			placeholder="自己加一条，比如：我对花生过敏"
			maxlength="500"
			bind:value={draft}
			data-memory-draft
		/>
		<button
			type="submit"
			class="halo-button halo-button--secondary shrink-0"
			disabled={busy || !draft.trim()}
			data-memory-add>记下</button
		>
	</form>

	{#if memories === null}
		<div class="text-xs text-gray-400">正在读取…</div>
	{:else if loadFailed}
		<div class="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
			没读到记忆。
			<button type="button" class="underline underline-offset-2" on:click={load}>重试</button>
		</div>
	{:else if memories.length === 0}
		<div class="text-xs text-gray-400 dark:text-gray-500" data-memory-empty>
			{enabled ? '还没有记下任何东西。' : '还没有记下任何东西。打开上面的开关后，AI 才会在对话里记。'}
		</div>
	{:else}
		<ul class="space-y-1.5" data-memory-list>
			{#each memories as memory (memory.id)}
				<li class="glass-item flex items-start gap-2 px-3 py-2">
					<div class="min-w-0 flex-1">
						<div class="text-sm leading-6 text-gray-700 dark:text-gray-200 break-words">{memory.content}</div>
						{#if when(memory)}
							<div class="text-2xs text-gray-400">{when(memory)}</div>
						{/if}
					</div>
					<button
						type="button"
						class="shrink-0 rounded-lg px-2 py-1 text-xs text-gray-500 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/30"
						aria-label="删除这条记忆"
						on:click={() => remove(memory)}>删除</button
					>
				</li>
			{/each}
		</ul>
		<button
			type="button"
			class="text-xs text-gray-500 underline underline-offset-2 hover:text-red-600"
			on:click={() => (confirmClear = true)}>清空全部记忆</button
		>
	{/if}
</section>

<ConfirmDialog
	bind:show={confirmClear}
	title="清空全部记忆？"
	message="AI 记下的所有内容都会删除，不能恢复。"
	confirmLabel="清空"
	on:confirm={clearAll}
/>
