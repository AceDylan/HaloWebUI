<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { requestNewChat, selectedAssistantScene } from '$lib/stores';
	import { getFolders, createNewFolder, type FolderProject } from '$lib/apis/folders';
	import { listTeamSchedules, type TeamScheduleListItem } from '$lib/apis/teams';
	import { personal, saved, saveWork, type SavedWork, type PersonalFile } from '$lib/apis/personal';
	import { formatError } from '$lib/utils/format-error';
	import { guardUnsavedChanges, UNSAVED_MESSAGE } from '$lib/utils/unsaved-guard';
	import { toast } from 'svelte-sonner';

	type Group = {
		id: string;
		name: string;
		system_prompt?: string;
		meta?: { project?: FolderProject };
	};
	type Link = { title: string; id: string; status?: string };
	let groups: Group[] = [],
		selected = '',
		policies: SavedWork[] = [],
		tasks: TeamScheduleListItem[] = [];
	type Project = { chats: Link[]; teams: Link[]; files: PersonalFile[]; notes: Link[] };
	let data: Project | null = null;
	let directory = '',
		delivery = '',
		dispatch = '',
		note = '',
		error = '',
		scheduleWarning = '',
		busy = false,
		seq = 0;
	let conflict = false;
	let baseline = '';
	let fetching = false;
	$: dirty = !!baseline && JSON.stringify([directory, delivery, dispatch, note]) !== baseline;
	guardUnsavedChanges(() => dirty);
	$: folder = groups.find((g) => g.id === selected);
	$: settings = folder?.meta?.project;
	$: scheduleRows = tasks.filter((s) =>
		data?.teams.some((t) => t.id === s.team.id || t.id === s.last_team?.id)
	);
	async function choose(id: string) {
		const round = ++seq;
		selected = id;
		conflict = false;
		data = null;
		error = '';
		const policy = policies.find((p) => p.id === id);
		directory = policy?.directory || '';
		delivery = policy?.delivery || '';
		dispatch = policy?.dispatch || '';
		note = policy?.text || '';
		baseline = JSON.stringify([directory, delivery, dispatch, note]);
		if (!id) return;
		fetching = true;
		try {
			const info = await personal<Project>('projects/' + encodeURIComponent(id));
			if (seq === round) data = info;
		} catch (e) {
			if (seq === round) error = formatError(e);
		} finally {
			if (seq === round) fetching = false;
		}
	}
	async function init(id = '') {
		busy = true;
		error = '';
		try {
			[groups, policies] = await Promise.all([
				getFolders(localStorage.token) as Promise<Group[]>,
				saved('project')
			]);
			await choose(id || $page.url.searchParams.get('folder') || groups[0]?.id || '');
		} catch (e) {
			error = formatError(e);
		} finally {
			busy = false;
		}
	}
	onMount(() => {
		void init();
		listTeamSchedules(localStorage.token)
			.then((r) => (tasks = r.schedules))
			.catch(() => (scheduleWarning = '协作定时暂不可用'));
	});
	async function add() {
		if (dirty && !confirm(UNSAVED_MESSAGE)) return;
		const name = window.prompt('新项目分组名称')?.trim();
		if (!name) return;
		try {
			const group = (await createNewFolder(localStorage.token, name)) as Group;
			await init(group.id);
		} catch (e) {
			toast.error(formatError(e));
		}
	}
	async function save() {
		busy = true;
		try {
			await saveWork(
				'project',
				selected,
				{ title: folder!.name, text: note, directory, delivery, dispatch },
				policies.find((p) => p.id === selected)?.revision ?? null
			);
			toast.success('项目设置已保存');
			await init(selected);
		} catch (e) {
			conflict = (e as { status?: number })?.status === 409;
			toast.error(formatError(e));
		} finally {
			busy = false;
		}
	}
	/** what a task of this project would have to guess: filled in once, it goes with every new chat */
	$: ready = [
		{ id: 'project-directory', label: '仓库路径', why: '不然它得自己找代码在哪', ok: !!directory.trim() },
		{ id: 'project-delivery', label: '交付要求', why: '推到哪个分支、要不要上线、怎么算做完', ok: !!delivery.trim() },
		{ id: 'project-note', label: '项目约定', why: '写法、禁忌，或者笔记在哪', ok: !!(note.trim() || folder?.system_prompt?.trim()) }
	];
	$: missing = ready.filter((one) => !one.ok).length;
	function start() {
		selectedAssistantScene.set(null);
		requestNewChat({ source: 'sidebar', folderId: selected });
		void goto('/');
	}
</script>

<div class="flex flex-wrap gap-2">
	<select
		aria-label="项目分组"
		class="workspace-field"
		value={selected}
		disabled={busy}
		on:change={(e) => {
			if (dirty && !confirm(UNSAVED_MESSAGE)) e.currentTarget.value = selected;
			else void choose(e.currentTarget.value);
		}}
	>
		{#each groups as g}<option value={g.id}>{g.name}</option>{/each}
	</select>
	<button class="workspace-chip" disabled={busy} on:click={add}>新建分组</button>
	{#if folder}<button
			class="workspace-primary-button"
			disabled={busy || dirty || fetching}
			on:click={start}>在项目中新建对话</button
		>{/if}
</div>
{#if error}<button class="workspace-chip mt-3" on:click={() => init(selected)}
		>{error} · 重试</button
	>
{:else if busy || fetching}<p role="status">正在读取或保存项目…</p>
{:else if folder && data}
	<div class="project">
		<section class="workspace-section" aria-label="出发前还缺什么" data-halo-project-ready={missing}>
			<h3>{missing ? `出发前还缺 ${missing} 样` : '出发前要带的都齐了'}</h3>
			<ul class="ready">
				{#each ready as one (one.id)}
					<li class:is-ok={one.ok}>
						<span aria-hidden="true">{one.ok ? '✓' : '·'}</span>
						<b>{one.label}</b>
						{#if !one.ok}<small>{one.why}</small>
							<button class="workspace-chip" on:click={() => document.getElementById(one.id)?.focus()}>去填</button>{/if}
					</li>
				{/each}
			</ul>
		</section>
		<section class="workspace-section">
			<h3>项目规则与记忆</h3>
			<p>{folder.system_prompt || '在侧栏分组的「项目设置」中管理指令、知识和记忆。'}</p>
			<p>默认模型 · {settings?.model || '跟随对话'}</p>
			{#each settings?.memories ?? [] as memo}<p>{memo.content}</p>{/each}
			{#each settings?.knowledge ?? [] as kb}<p>{kb.name || kb.id}</p>{/each}
			<input id="project-directory" class="workspace-field" bind:value={directory} placeholder="关联仓库路径" />
			<input
				id="project-note"
				class="workspace-field"
				bind:value={note}
				placeholder="Obsidian 相关笔记路径或项目约定"
			/>
			<select class="workspace-field" aria-label="项目执行器" bind:value={dispatch}>
				<option value="">默认执行器</option>
				{#each ['hermes', 'codex', 'officlaude', 'offiagy'] as d}<option value={d}>{d}</option
					>{/each}
			</select>
			<input
				id="project-delivery"
				class="workspace-field"
				bind:value={delivery}
				placeholder="交付要求，每次发布仍需授权"
			/>
			{#if dirty}
				<p role="status">修改尚未保存。保存后，新对话会带入这些设置。</p>
				<button class="workspace-primary-button" disabled={busy} on:click={save}
					>保存项目设置</button
				>
				<button
					class="workspace-chip"
					disabled={busy}
					on:click={() => {
						if (confirm(UNSAVED_MESSAGE)) void init(selected);
					}}
				>
					{conflict ? '放弃本地修改并读取新版' : '放弃修改'}
				</button>
			{/if}
		</section>
		<section class="workspace-section">
			<h3>最近对话 · {data.chats.length}</h3>
			{#each data.chats as c}<a href={'/c/' + encodeURIComponent(c.id)}>{c.title}</a>{/each}
		</section>
		<section class="workspace-section">
			<h3>协作任务 · {data.teams.length}</h3>
			{#each data.teams as t}<a href={'/teams/' + encodeURIComponent(t.id)}
					>{t.title} · {t.status}</a
				>{/each}
			<h3>关联定时 · {scheduleRows.length}</h3>
			{#each scheduleRows as s}<a href="/workspace/schedules">{s.team.title}</a>{/each}
			{scheduleWarning}
		</section>
		<section class="workspace-section">
			<h3>最近成果 · {data.files.length}</h3>
			{#each data.files as f}<a href={'/workspace/files?item=' + encodeURIComponent(f.id)}
					>{f.name}</a
				>{/each}
			<h3>标题匹配的笔记 · {data.notes.length}</h3>
			{#each data.notes as n}<a href={'/workspace/notes?item=' + encodeURIComponent(n.id)}
					>{n.title}</a
				>{/each}
		</section>
	</div>
{:else}<p class="workspace-empty-state mt-3">从已有分组开始，或新建一个项目分组。</p>{/if}

<style>
	.ready {
		display: grid;
		gap: 6px;
		margin: 6px 0 0;
		padding: 0;
		list-style: none;
	}
	.ready li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 8px;
		min-height: 32px;
		font-size: 13px;
	}
	.ready small {
		flex: 1 1 9rem;
		min-width: 0;
		opacity: 0.7;
	}
	.ready .is-ok {
		opacity: 0.65;
	}
	.project {
		display: grid;
		gap: 12px;
		grid-template-columns: minmax(0, 1fr);
		margin-top: 12px;
	}
	@container (min-width: 600px) {
		.project {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	section {
		max-height: 54dvh;
		overflow: auto;
		overflow-wrap: anywhere;
	}
	h3 {
		font-weight: 600;
		margin-bottom: 8px;
	}
	section:first-child {
		max-height: none;
	}
	section input,
	section select {
		width: 100%;
		margin: 5px 0;
	}
	a {
		display: block;
		padding: 7px 0;
		color: var(--color-primary-700);
	}
	:global(.dark) a {
		color: var(--color-primary-300);
	}
</style>
