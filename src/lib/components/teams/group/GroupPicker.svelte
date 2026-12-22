<script lang="ts">
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';

	import {
		deleteProjectSet,
		listProjectSets,
		saveProjectSet,
		type ProjectSet
	} from '$lib/apis/team-groups';
	import { MAX_PARALLEL, MAX_PROJECTS } from './group';

	/**
	 * 跨项目协作 in the composer: the repositories one goal goes over (two at least), as a saved
	 * 项目组 or picked one by one, how many work at the same time, and whether it releases by
	 * itself after the joint acceptance.
	 */
	export let projects: { path: string; name: string }[] = [];
	export let picked: string[] = [];
	export let maxParallel = 3;
	export let autoRelease = false;

	let sets: ProjectSet[] = [];
	let naming = false;
	let name = '';
	let busy = false;
	let query = '';

	$: known = new Map(projects.map((p) => [p.path, p.name]));
	$: shown = query.trim()
		? projects.filter((p) => `${p.name} ${p.path}`.toLowerCase().includes(query.trim().toLowerCase()) || picked.includes(p.path))
		: projects;
	const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
	$: current = sets.find((s) => same(s.projects, picked)) ?? null;

	onMount(async () => {
		try {
			sets = (await listProjectSets(localStorage.token)).sets;
		} catch {
			// a shortcut only: the repositories can still be picked one by one
		}
	});

	const toggle = (path: string) => {
		if (picked.includes(path)) picked = picked.filter((p) => p !== path);
		else if (picked.length >= MAX_PROJECTS) toast.info(`一次最多 ${MAX_PROJECTS} 个仓库`);
		else picked = [...picked, path];
	};
	const use = (set: ProjectSet) => {
		const here = set.projects.filter((p) => known.has(p));
		if (here.length < set.projects.length)
			toast.info(`「${set.name}」里有 ${set.projects.length - here.length} 个仓库现在找不到，没有选上`);
		picked = here;
	};
	const save = async () => {
		if (busy || !name.trim() || picked.length < 2) return;
		busy = true;
		try {
			const saved = await saveProjectSet(localStorage.token, name.trim(), picked);
			sets = [saved, ...sets.filter((s) => s.id !== saved.id)];
			naming = false;
			name = '';
			toast.success(`已存为项目组「${saved.name}」`);
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			busy = false;
		}
	};
	const remove = async (set: ProjectSet) => {
		if (busy) return;
		busy = true;
		try {
			await deleteProjectSet(localStorage.token, set.id);
			sets = sets.filter((s) => s.id !== set.id);
			toast.success(`已删除项目组「${set.name}」，仓库不受影响`);
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			busy = false;
		}
	};
</script>

<section class="gp tm-card-quiet" aria-label="跨项目协作" data-group-picker>
	<div class="gp-head">
		<span class="gp-title">选要一起改的仓库</span>
		<span class="gp-dim tm-num" data-group-count>已选 {picked.length}{picked.length < 2 ? '，至少两个' : ''}</span>
		{#if projects.length > 8}
			<label class="gp-search">
				<span class="sr-only">找仓库</span>
				<input type="search" bind:value={query} placeholder="找仓库" />
			</label>
		{/if}
	</div>

	{#if sets.length}
		<div class="gp-sets" role="group" aria-label="项目组">
			<span class="gp-dim">项目组</span>
			{#each sets as set (set.id)}
				<button
					type="button"
					class="gp-chip"
					aria-pressed={current?.id === set.id}
					title={set.projects.map((p) => known.get(p) ?? p).join('、')}
					on:click={() => use(set)}
					data-project-set={set.name}>{set.name}<span class="gp-dim tm-num">{set.projects.length}</span></button
				>
			{/each}
			{#if current}
				<button type="button" class="gp-link" disabled={busy} on:click={() => current && remove(current)} data-project-set-delete
					>删除「{current.name}」</button
				>
			{/if}
		</div>
	{/if}

	{#if projects.length < 2}
		<p class="gp-dim" data-group-none>Hermes 所在机器上能协作的 git 仓库不到两个，先把仓库放到 Hermes 能找到的位置。</p>
	{:else}
		<ul class="gp-list tm-scroll">
			{#each shown as p (p.path)}
				<li>
					<label class="gp-repo" data-picked={picked.includes(p.path) || undefined}>
						<input
							type="checkbox"
							checked={picked.includes(p.path)}
							on:change={(e) => {
								toggle(p.path);
								e.currentTarget.checked = picked.includes(p.path);
							}}
							data-group-repo={p.path}
						/>
						<span class="gp-name">{p.name}</span>
						<span class="gp-path" title={p.path}>{p.path}</span>
					</label>
				</li>
			{/each}
		</ul>
	{/if}

	<div class="gp-foot">
		<label class="gp-field">
			<span>同时进行</span>
			<select bind:value={maxParallel} data-group-parallel>
				{#each Array.from({ length: MAX_PARALLEL }, (_, i) => i + 1) as n}<option value={n}>{n} 个仓库</option>{/each}
			</select>
		</label>
		<label class="gp-field">
			<input type="checkbox" bind:checked={autoRelease} data-group-auto-release />
			<span>联合验收通过后自动发布</span>
		</label>
		{#if picked.length >= 2 && !current}
			{#if naming}
				<span class="gp-field">
					<input
						type="text"
						class="gp-input"
						maxlength="40"
						placeholder="项目组名字"
						aria-label="项目组名字"
						bind:value={name}
						on:keydown={(e) => {
							if (e.key === 'Enter') {
								e.preventDefault();
								save();
							} else if (e.key === 'Escape') naming = false;
						}}
						data-project-set-name
					/>
					<button type="button" class="gp-link" disabled={busy || !name.trim()} on:click={save} data-project-set-save>存下</button>
				</span>
			{:else}
				<button type="button" class="gp-link" on:click={() => (naming = true)} data-project-set-new>存为项目组</button>
			{/if}
		{/if}
	</div>
	<p class="gp-dim">
		负责人先出一份统一计划，你批准后每个仓库在自己的工作区里做；全部做好后联合验收，{autoRelease
			? '通过就按依赖顺序发布'
			: '再由你决定发布'}。
	</p>
</section>

<style>
	.gp {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		min-width: 0;
		padding: 0.8rem 0.9rem;
		font-size: 0.75rem;
		line-height: 1.55;
		color: hsl(var(--tm-ink));
	}
	.gp-head,
	.gp-sets,
	.gp-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem 0.7rem;
	}
	.gp-title {
		font-size: 0.8125rem;
		font-weight: 600;
	}
	.gp-dim,
	.gp-path {
		color: hsl(var(--tm-muted));
	}
	.gp-search {
		margin-left: auto;
	}
	.gp-search input,
	.gp-input {
		width: 10rem;
		max-width: 100%;
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 0.6rem;
		padding: 0.25rem 0.6rem;
		background: hsl(var(--tm-surface));
		outline: none;
	}
	.gp-search input:focus-visible,
	.gp-input:focus-visible {
		border-color: hsl(var(--tm-accent) / 0.6);
	}
	.gp-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 999px;
		padding: 0.2rem 0.65rem;
		background: hsl(var(--tm-surface));
	}
	.gp-chip[aria-pressed='true'] {
		border-color: hsl(var(--tm-accent) / 0.45);
		color: hsl(var(--tm-accent));
		background: hsl(var(--tm-accent) / 0.08);
	}
	.gp-link {
		padding: 0.2rem 0.1rem;
		color: hsl(var(--tm-accent));
	}
	.gp-link:hover:not(:disabled) {
		text-decoration: underline;
	}
	.gp-link:disabled {
		opacity: 0.5;
	}
	.gp-list {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr));
		gap: 0.4rem;
		max-height: 15rem;
		overflow-y: auto;
	}
	.gp-repo {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		column-gap: 0.55rem;
		align-items: center;
		height: 100%;
		padding: 0.45rem 0.65rem;
		border: 1px solid hsl(var(--tm-line));
		border-radius: 0.7rem;
		background: hsl(var(--tm-surface));
		cursor: pointer;
	}
	.gp-repo:hover {
		border-color: hsl(var(--tm-line-strong));
	}
	.gp-repo[data-picked] {
		border-color: hsl(var(--tm-accent) / 0.45);
		background: hsl(var(--tm-accent) / 0.06);
	}
	.gp-repo input {
		grid-row: span 2;
	}
	.gp-name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 600;
	}
	.gp-path {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-family: var(--font-mono);
		font-size: 0.6875rem;
	}
	.gp-field {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
	}
	.gp-field select {
		width: auto;
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 0.6rem;
		padding: 0.2rem 1.6rem 0.2rem 0.55rem;
		font-size: 0.75rem;
		background-color: hsl(var(--tm-surface));
	}
</style>
