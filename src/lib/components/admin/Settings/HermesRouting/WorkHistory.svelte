<script lang="ts">
	import { workHistory, type HermesWorkConfigResponse, type WorkStrategy } from '$lib/apis/hermes';
	import { strategyChanges, strategyDraftFrom } from '$lib/utils/work-strategy';
	import { toast } from 'svelte-sonner';

	export let history: NonNullable<HermesWorkConfigResponse['history']>;
	export let currentStrategy: WorkStrategy;
	export let dirtyCount = 0;
	export let disabled = false;
	export let changeHistory: (
		action: 'mark' | 'restore',
		id: string,
		revision: string
	) => Promise<void>;
	let selected = '';
	let preview: { id: string; revision: string; lines: string[] } | null = null;
	let error = '';
	let busy = false;
	let seq = 0;

	async function select(id: string) {
		selected = id;
		preview = null;
		error = '';
		const token = ++seq;
		const revision = history.current;
		if (!id) return;
		try {
			const target = await workHistory(localStorage.token, 'preview', id, revision);
			if (token === seq && revision === history.current) {
				preview = {
					id,
					revision,
					lines: strategyChanges(
						strategyDraftFrom(currentStrategy),
						strategyDraftFrom(target.strategy)
					).lines
				};
			}
		} catch (e) {
			if (token === seq) error = (e as Error).message;
		}
	}

	async function apply(action: 'restore' | 'mark', id: string) {
		if (
			busy ||
			(action === 'restore' &&
				(!preview || preview.id !== id || preview.revision !== history.current))
		)
			return;
		busy = true;
		error = '';
		try {
			await changeHistory(action, id, history.current);
			if (action === 'restore') await select('');
			toast.success(action === 'restore' ? '已恢复，仅之后新建的任务使用此版本' : '已标记稳定版本');
		} catch (e) {
			error = (e as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

<details class="ws-alert" data-work-history>
	<summary>策略版本历史（最近 10 版，保留标记的稳定版）</summary>
	<p>
		当前 {history.current.slice(0, 8)}{history.stable === history.current ? ' · 稳定版' : ''}。
		<button
			type="button"
			class="hr-mini-btn"
			disabled={disabled || busy || history.stable === history.current}
			on:click={() => apply('mark', history.current)}>标记当前已保存版本为稳定版</button
		>
	</p>
	<label
		>选择历史版本
		<select
			value={selected}
			disabled={disabled || busy}
			on:change={(event) => select(event.currentTarget.value)}
		>
			<option value="">选择后先预览差异</option>
			{#each history.versions.filter((row) => row.id !== history.current) as row}
				<option value={row.id}
					>{new Date(row.saved_at * 1000).toLocaleString()} · {row.id.slice(0, 8)}{row.builtin
						? ' · 内置默认'
						: ''}{row.id === history.stable ? ' · 稳定版' : ''}</option
				>
			{/each}
		</select>
	</label>
	{#if error}<p role="alert">{error}</p>{/if}
	{#if preview && preview.id === selected && preview.revision === history.current}
		<p>当前已保存 → 所选版本；只影响新任务，不修改运行中任务。</p>
		{#if preview.lines.length}
			<ul>
				{#each preview.lines as line}<li>{line}</li>{/each}
			</ul>
		{:else}<p>执行策略没有差异。</p>{/if}
		{#if dirtyCount}<p>确认恢复将丢弃本页的 {dirtyCount} 处未保存策略改动。</p>{/if}
		<button
			type="button"
			class="hr-mini-btn"
			disabled={disabled || busy || selected === history.stable}
			on:click={() => apply('mark', selected)}>标记此版为稳定版</button
		>
		<button
			type="button"
			class="hr-mini-btn hr-danger"
			disabled={disabled || busy}
			on:click={() => apply('restore', selected)}>确认恢复此版本</button
		>
	{/if}
</details>
