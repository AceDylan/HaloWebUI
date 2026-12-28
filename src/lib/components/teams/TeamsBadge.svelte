<script context="module" lang="ts">
	// What each team looked like at the last read, kept across remounts (the sidebar swaps its
	// expanded / collapsed entry), so a change is announced once and only when it happens.
	const seen = new Map<string, string>();
	let primed = false;
</script>

<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';

	import { listTeams, type Team } from '$lib/apis/teams';
	import { listGroups, type GroupBrief, type GroupStatus } from '$lib/apis/team-groups';
	import { APP_NAME, WEBUI_BASE_URL } from '$lib/constants';
	import { isLastActiveTab, settings } from '$lib/stores';
	import NotificationToast from '$lib/components/NotificationToast.svelte';
	import { notify } from '$lib/utils/notify';
	import { setModeLive } from '$lib/components/scifi/mode-relay';
	import { chatStatesOf, teamChatStates, teamRelease } from './live';
	import { asksUser } from './group/group';

	/**
	 * Sidebar hint for the 协作台 entry: how many of your teams are at work right now (a live
	 * count), and a violet dot when a plan waits for your approval. Teams work in the background,
	 * so when one finishes, needs you, or has its plan ready, this says so (the app's toast, and a
	 * browser notification when those are on) — unless you are looking at that team already.
	 */
	export let compact = false;

	const ACTIVE_MS = 30000;
	const IDLE_MS = 60000;
	let active = 0;
	let reviewTeams = 0;
	let reviewGroups = 0;
	$: review = reviewTeams + reviewGroups;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let stopped = false;
	let destroyed = false;

	// a task or a release that stopped on a spent quota and waits for your choice
	const QUOTA = ':quota';
	const stateOf = (t: Team) =>
		(teamRelease(t) ? 'release' : t.status === 'running' ? `running:${t.phase ?? 'running'}` : t.status) +
		(t.status === 'running' && t.progress?.quota?.ask ? QUOTA : '');
	const isActive = (t: Team) =>
		['planning', 'starting'].includes(t.status) ||
		(t.status === 'running' && !['completed', 'stopped'].includes(t.phase ?? ''));

	const NEWS: Record<string, string> = {
		plan_ready: '计划好了，等你批准',
		plan_failed: '计划没做出来',
		'running:completed': '全部任务完成，负责人在写结论',
		'running:attention': '有任务需要你处理'
	};

	// the mode dock on the other pages shows the same count
	$: setModeLive('teams', active);

	const announce = (team: Team, state: string, before: string) => {
		const quota = state.endsWith(QUOTA) && !before.endsWith(QUOTA);
		// deciding the quota changes nothing else: what was already said is not said again
		if (!quota && state.replace(QUOTA, '') === before.replace(QUOTA, '')) return;
		const text = quota ? '额度受限，已暂停，等你决定下一步'
			: state === 'release' ? `做完了，${teamRelease(team)?.label ?? '发布等你决定'}`
			: NEWS[state.replace(QUOTA, '')];
		if (!text) return;
		// one repository of several is done: the 跨项目协作 goes on by itself and says what matters
		if (team.group && state === 'running:completed') return;
		say(`协作 · ${team.title}`, text, `team:${team.id}`,
			state === 'running:completed' ? `/teams/${team.id}/conclusion` : `/teams/${team.id}`, `/teams/${team.id}`);
	};
	const GROUP_NEWS: Partial<Record<GroupStatus, string>> = {
		plan_ready: '统一计划好了，等你批准',
		plan_failed: '统一计划没做出来',
		accepted: '联合验收通过，等你开始发布',
		rejected: '联合验收没有通过，等你决定',
		release_failed: '发布停在没成功的仓库，等你决定',
		done: '全部完成',
		rolled_back: '已发布的改动都撤回了'
	};
	const announceGroup = (group: GroupBrief) => {
		const text = group.status === 'accepted' && group.settings.auto_release ? '' : GROUP_NEWS[group.status];
		if (text) say(`跨项目协作 · ${group.title}`, text, `group:${group.id}`, `/teams/group/${group.id}`, `/teams/group/${group.id}`);
	};
	const say = (title: string, text: string, tag: string, href: string, here: string) => {
		if (location.pathname.startsWith(here)) return;
		if ($isLastActiveTab && ($settings?.notificationEnabled ?? false)) {
			void notify(`${title} | ${APP_NAME}`, {
				body: text,
				icon: `${WEBUI_BASE_URL}/static/favicon.png`,
				tag,
				url: href
			});
		}
		toast.custom(NotificationToast, {
			componentProps: { onClick: () => goto(href), content: text, title },
			duration: 15000,
			unstyled: true
		});
	};

	// 跨项目协作: what waits for the user there (their repositories are teams, counted as such)
	const loadGroups = async () => {
		try {
			const { groups } = await listGroups(localStorage.token);
			reviewGroups = groups.filter(asksUser).length;
			for (const g of groups) {
				const before = seen.get(`group:${g.id}`);
				if (primed && before !== undefined && before !== g.status) announceGroup(g);
				seen.set(`group:${g.id}`, g.status);
			}
		} catch {
			// their page has it
		}
	};
	const load = async () => {
		if (stopped || destroyed || typeof localStorage === 'undefined' || !localStorage.token) return;
		if (document.visibilityState === 'hidden') return schedule();
		try {
			// teams at work, waiting, or changed lately: never the whole history
			const { teams } = await listTeams(localStorage.token, { scope: 'current' });
			active = teams.filter(isActive).length;
			reviewTeams = teams.filter((t) => t.status === 'plan_ready' || teamRelease(t)).length;
			// each team's chat in the history shows what the team is doing
			teamChatStates.set(chatStatesOf(teams));
			for (const t of teams) {
				const state = stateOf(t);
				const before = seen.get(t.id);
				if (primed && before !== undefined && before !== state) announce(t, state, before);
				seen.set(t.id, state);
			}
			await loadGroups();
			primed = true;
		} catch (e) {
			// 404 = feature off, 403 = no Hermes connection: nothing to show, stop asking.
			if ([403, 404].includes((e as { status?: number })?.status ?? 0)) stopped = true;
		}
		schedule();
	};
	const schedule = () => {
		if (timer) clearTimeout(timer);
		if (stopped || destroyed) return;
		timer = setTimeout(load, active ? ACTIVE_MS : IDLE_MS);
	};
	const onVisible = () => document.visibilityState === 'visible' && load();

	onMount(() => {
		load();
		document.addEventListener('visibilitychange', onVisible);
	});
	onDestroy(() => {
		destroyed = true;
		if (timer) clearTimeout(timer);
		if (typeof document !== 'undefined')
			document.removeEventListener('visibilitychange', onVisible);
	});
</script>

{#if compact}
	{#if active || review}
		<span
			class="absolute right-1 top-1 size-2 rounded-full ring-2 ring-white dark:ring-gray-900 {active
				? 'teams-badge-live bg-sky-500'
				: 'bg-violet-500'}"
			aria-label={active ? `${active} 个协作进行中` : `${review} 个等你决定`}
			data-teams-badge
		/>
	{/if}
{:else if active || review}
	<span class="ml-auto flex items-center gap-1.5" data-teams-badge>
		{#if review}
			<span
				class="size-1.5 rounded-full bg-violet-500"
				title="{review} 个等你决定"
				aria-label="{review} 个等你决定"
			/>
		{/if}
		{#if active}
			<span
				class="inline-flex items-center gap-1 rounded-full bg-sky-500/10 px-1.5 py-px text-2xs font-semibold tabular-nums text-sky-700 dark:text-sky-300"
				title="{active} 个协作进行中"
				><span
					class="teams-badge-live size-1.5 rounded-full bg-sky-500"
					aria-hidden="true"
				/>{active}</span
			>
		{/if}
	</span>
{/if}

<style>
	.teams-badge-live {
		animation: teams-badge 1.8s ease-in-out infinite;
	}
	@keyframes teams-badge {
		50% {
			opacity: 0.35;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.teams-badge-live {
			animation: none;
		}
	}
</style>
