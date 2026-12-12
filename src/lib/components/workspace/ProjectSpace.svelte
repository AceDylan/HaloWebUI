<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { requestNewChat, selectedAssistantScene } from '$lib/stores';
	import { getFolders, createNewFolder, type FolderProject } from '$lib/apis/folders';
	import { listTeamSchedules, type TeamScheduleListItem } from '$lib/apis/teams';
	import { personal, saved, saveWork, type SavedWork, type PersonalFile } from '$lib/apis/personal';
	import { formatError } from '$lib/utils/format-error';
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
	$: folder = groups.find((g) => g.id === selected);
	$: settings = folder?.meta?.project;
	$: scheduleRows = tasks.filter((s) =>
		data?.teams.some((t) => t.id === s.team.id || t.id === s.last_team?.id)
	);
	async function choose(id: string) {
		const round = ++seq;
		selected = id;
		data = null;
		error = '';
		const policy = policies.find((p) => p.id === id);
		directory = policy?.directory || '';
		delivery = policy?.delivery || '';
		dispatch = policy?.dispatch || '';
		note = policy?.text || '';
		if (!id) return;
		try {
			const info = await personal<Project>('projects/' + encodeURIComponent(id));
			if (seq === round) data = info;
		} catch (e) {
			if (seq === round) error = formatError(e);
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
			toast.error(formatError(e));
		} finally {
			busy = false;
		}
	}
	function start() {
		selectedAssistantScene.set(null);
		requestNewChat({ source: 'sidebar', folderId: selected });
		void goto('/');
	}
</script>

<div class="flex flex-wrap gap-2">
	<select
		aria-label="项目分组"
		class="max-w-full"
		value={selected}
		disabled={busy}
		on:change={(e) => choose(e.currentTarget.value)}
	>
		{#each groups as g}<option value={g.id}>{g.name}</option>{/each}
	</select>
	<button disabled={busy} on:click={add}>新建分组</button>
	{#if folder}<button disabled={busy} on:click={start}>在项目中新建对话</button>{/if}
</div>
{#if error}<button on:click={() => init(selected)}>{error} · 重试</button>
{:else if busy}加载中…
{:else if folder && data}
	<div class="project">
		<section>
			<h3>项目规则与记忆</h3>
			<p>{folder.system_prompt || '在侧栏分组的「项目设置」中管理指令、知识和记忆。'}</p>
			<p>默认模型 · {settings?.model || '跟随对话'}</p>
			{#each settings?.memories ?? [] as memo}<p>{memo.content}</p>{/each}
			{#each settings?.knowledge ?? [] as kb}<p>{kb.name || kb.id}</p>{/each}
			<input bind:value={directory} placeholder="关联仓库路径" />
			<input bind:value={note} placeholder="Obsidian 相关笔记路径或项目约定" />
			<select aria-label="项目执行器" bind:value={dispatch}>
				<option value="">默认执行器</option>
				{#each ['hermes', 'codex', 'officlaude', 'offiagy'] as d}<option value={d}>{d}</option
					>{/each}
			</select>
			<input bind:value={delivery} placeholder="交付要求，每次发布仍需授权" />
			<button disabled={busy} on:click={save}>保存项目设置</button>
		</section>
		<section>
			<h3>最近对话 · {data.chats.length}</h3>
			{#each data.chats as c}<a href={'/c/' + encodeURIComponent(c.id)}>{c.title}</a>{/each}
		</section>
		<section>
			<h3>协作任务 · {data.teams.length}</h3>
			{#each data.teams as t}<a href={'/teams/' + encodeURIComponent(t.id)}
					>{t.title} · {t.status}</a
				>{/each}
			<h3>关联定时 · {scheduleRows.length}</h3>
			{#each scheduleRows as s}<a href="/workspace/schedules">{s.team.title}</a>{/each}
			{scheduleWarning}
		</section>
		<section>
			<h3>最近成果 · {data.files.length}</h3>
			{#each data.files as f}<a
					href={'/workspace/files?item=' +
						encodeURIComponent(f.id) +
						'&q=' +
						encodeURIComponent(f.name)}>{f.name}</a
				>{/each}
			<h3>标题匹配的笔记 · {data.notes.length}</h3>
			{#each data.notes as n}<a href={'/workspace/notes?item=' + encodeURIComponent(n.id)}
					>{n.title}</a
				>{/each}
		</section>
	</div>
{:else}<p>从已有分组开始，或新建一个项目分组。</p>{/if}

<style>
	.project {
		display: grid;
		gap: 12px;
		grid-template-columns: minmax(0, 1fr);
		margin-top: 12px;
	}
	@media (min-width: 600px) {
		.project {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	section {
		padding: 14px;
		border: 1px solid rgb(140 150 160 / 0.25);
		border-radius: 18px;
		max-height: 42dvh;
		overflow: auto;
		overflow-wrap: anywhere;
	}
	h3 {
		font-weight: 600;
		margin-bottom: 8px;
	}
	input,
	button,
	select {
		background: rgb(120 140 155 / 0.1);
		border-radius: 10px;
		padding: 8px;
	}
	section input,
	section select {
		width: 100%;
		margin: 5px 0;
	}
	a {
		display: block;
		padding: 7px 0;
		color: #0284c7;
	}
</style>
