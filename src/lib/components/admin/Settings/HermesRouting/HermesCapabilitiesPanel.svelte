<script lang="ts">
	import { onMount } from 'svelte';
	import {
		checkHermesRunners,
		getHermesSkills,
		getHermesToolsets,
		type HermesInstalledSkill,
		type HermesRunnerCheckItem,
		type HermesStatusSnapshot,
		type HermesToolset
	} from '$lib/apis/hermes';
	import {
		checkLabels,
		filterSkills,
		filterToolsets,
		skillCategories,
		type ToolsetFilter
	} from '$lib/utils/hermes-admin';
	import { formatError } from '$lib/utils/format-error';

	export let status: HermesStatusSnapshot | null;
	export let statusLoading: boolean;
	export let statusError: string;
	export let onRefreshStatus: () => void;

	let skills: HermesInstalledSkill[] = [];
	let toolsets: HermesToolset[] = [];
	let runners: HermesRunnerCheckItem[] | null = null;
	let skillError = '',
		toolError = '',
		runnerError = '';
	let loading = false,
		checking = false;
	let filter: ToolsetFilter = 'all',
		toolQuery = '',
		category = '',
		skillQuery = '';
	$: visibleTools = filterToolsets(toolsets, filter, toolQuery);
	$: visibleSkills = filterSkills(skills, category, skillQuery);
	$: queues = status?.checks.background_queues;

	async function refresh() {
		if (loading) return;
		loading = true;
		toolError = skillError = '';
		await Promise.all([
			getHermesToolsets(localStorage.token)
				.then((result) => {
					toolsets = result.toolsets;
				})
				.catch((e) => {
					toolError = formatError(e);
				}),
			getHermesSkills(localStorage.token)
				.then((result) => {
					skills = result;
					if (!skillCategories(skills).includes(category)) category = '';
				})
				.catch((e) => {
					skillError = formatError(e);
				})
		]);
		loading = false;
	}
	async function check() {
		if (checking) return;
		checking = true;
		runnerError = '';
		try {
			runners = (await checkHermesRunners(localStorage.token)).runners;
		} catch (e) {
			runnerError = formatError(e);
		} finally {
			checking = false;
		}
	}
	onMount(() => {
		void refresh();
	});
</script>

<div class="space-y-3 pb-4 panel">
	<section class="glass-item space-y-3 p-4">
		<header>
			<h3>网关就绪检查</h3>
			<button class="halo-wb-opt" type="button" disabled={statusLoading} on:click={onRefreshStatus}
				>刷新状态</button
			>
		</header>
		{#if statusError}
			<p role="status">{statusError}</p>
		{:else if status}
			<ul class="tiles">
				{#each Object.entries(checkLabels) as [key, label]}
					<li class="tile" class:text-rose-500={status.checks[key]?.status !== 'ok'}>
						{label} · {status.checks[key]?.status === 'ok'
							? '正常'
							: (status.checks[key]?.status ?? '未报告')}
					</li>
				{/each}
			</ul>
			{#if queues}
				<p>
					活跃 API Run {queues.active_api_runs ?? '—'} · 子代理 {queues.active_delegations ?? '—'} ·
					完成队列 {queues.process_completions ?? '—'}
				</p>
			{/if}
		{:else}<p>正在读取状态…</p>{/if}

		<header>
			<h3>执行器连通性</h3>
			<button
				class="halo-wb-opt"
				type="button"
				id="hermes-check-runners"
				disabled={checking}
				on:click={check}>{checking ? '检测中…' : '检测执行器'}</button
			>
		</header>
		{#if runnerError}<p role="alert">{runnerError}</p>{/if}
		{#if runners}
			<ul class="tiles">
				{#each runners as runner}
					<li class="tile">
						<strong>{runner.label || runner.name}</strong> ·
						<span class:text-rose-500={!runner.available}
							>{runner.available ? '可用' : '不可用'}</span
						>
						{#if runner.reason}<p>{runner.reason}</p>{/if}
						{#if runner.layers.length}
							<details>
								<summary>分项检测</summary>
								{#each runner.layers as layer}<p>
										{layer.layer} · {layer.ok ? '通过' : '失败'}
										{layer.detail}
									</p>{/each}
							</details>
						{/if}
					</li>
				{:else}<li>未发现执行器</li>{/each}
			</ul>
		{/if}
	</section>

	<section class="glass-item space-y-3 p-4">
		<header>
			<h3>Hermes 工具集（{toolsets.length}）</h3>
			<button class="halo-wb-opt" type="button" disabled={loading} on:click={refresh}
				>{loading ? '读取中…' : '刷新工具集与技能'}</button
			>
		</header>
		<div class="filters">
			<select class="halo-input" aria-label="工具集状态" bind:value={filter}>
				<option value="all">全部状态</option><option value="enabled">已启用</option>
				<option value="disabled">未启用</option><option value="unconfigured">缺少配置</option>
			</select>
			<input
				class="halo-input"
				type="search"
				aria-label="搜索工具集"
				placeholder="搜索工具集或工具名"
				bind:value={toolQuery}
			/>
		</div>
		{#if toolError}<p role="alert">{toolError}</p>{/if}
		<ul class="tiles">
			{#each visibleTools as item}
				<li class="tile">
					<strong>{item.label || item.name}</strong>
					{#if item.label && item.label !== item.name}<code>{item.name}</code>{/if}
					<p>
						<span class:text-emerald-600={item.enabled}>{item.enabled ? '已启用' : '未启用'}</span>
						·
						<span class:text-amber-600={!item.configured}
							>{item.configured ? '已配置' : '缺少配置'}</span
						>
					</p>
					<p>{item.description}</p>
					{#if item.tools.length}<details>
							<summary>工具（{item.tools.length}）</summary>{item.tools.join(' · ')}
						</details>{/if}
				</li>
			{:else}{#if !loading && !toolError}<li>没有匹配的工具集</li>{/if}{/each}
		</ul>
	</section>

	<section class="glass-item space-y-3 p-4">
		<h3>Hermes 已安装技能（{skills.length}）</h3>
		<div class="filters">
			<select class="halo-input" aria-label="技能分类" bind:value={category}>
				<option value="">全部分类</option>
				{#each skillCategories(skills) as value}<option {value}>{value}</option>{/each}
			</select>
			<input
				type="search"
				class="halo-input"
				aria-label="搜索技能"
				placeholder="搜索技能名称或描述"
				bind:value={skillQuery}
			/>
		</div>
		{#if skillError}<p role="alert">{skillError}</p>{/if}
		<ul class="tiles">
			{#each visibleSkills as skill}
				<li class="tile">
					<strong>{skill.name}</strong>
					{#if skill.category}<span class="rounded border px-1">{skill.category}</span>{/if}
					<p>{skill.description}</p>
				</li>
			{:else}{#if !loading && !skillError}<li>没有匹配的技能</li>{/if}{/each}
		</ul>
	</section>
</div>

<style>
	.panel {
		container-type: inline-size;
		overflow-wrap: anywhere;
	}
	h3 {
		font-size: 0.9rem;
		font-weight: 600;
	}
	header,
	.filters {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}
	header {
		justify-content: space-between;
	}
	.filters input {
		flex: 1 1 12rem;
		min-width: 0;
	}
	.filters select {
		max-width: 100%;
	}
	.tiles {
		display: grid;
		gap: 0.5rem;
		grid-template-columns: minmax(0, 1fr);
	}
	@container (min-width: 600px) {
		.tiles {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@container (min-width: 900px) {
		.tiles {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	.tile {
		border: 1px solid var(--surface-border);
		border-radius: 0.65rem;
		padding: 0.55rem 0.75rem;
		font-size: 0.8rem;
	}
	.tile p {
		margin-top: 0.2rem;
	}
	summary {
		cursor: pointer;
		padding: 0.3rem 0;
	}
</style>
