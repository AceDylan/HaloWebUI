<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';

	import '../teams.css';
	import '../deck/deck.css';
	import { mobile, showSidebar, WEBUI_NAME } from '$lib/stores';
	import {
		approveGroup,
		cancelGroup,
		controlGroup,
		decideAcceptance,
		deleteGroup,
		getGroup,
		groupPartAction,
		releaseGroup,
		replanGroup,
		rollbackGroup,
		saveGroupPlan,
		type TeamGroup
	} from '$lib/apis/team-groups';
	import { getQuotaRunners, type QuotaRunner } from '$lib/apis/teams';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import MenuLines from '$lib/components/icons/MenuLines.svelte';
	import MissionHeader from '../deck/MissionHeader.svelte';
	import QuotaDecision from '../QuotaDecision.svelte';
	import { runnerLabel } from '../model';
	import GroupParts from './GroupParts.svelte';
	import GroupPlan from './GroupPlan.svelte';
	import {
		blockedReleases,
		canDelete,
		canPause,
		canRecheck,
		canStop,
		groupChip,
		groupHolds,
		groupLabel,
		isMoving,
		isOver,
		nowLine,
		releaseKeys,
		releaseText,
		rollbackKeys,
		tally
	} from './group';

	/**
	 * 一次跨项目协作: the plan to approve, then where every repository stands, the quota decisions of all of
	 * them in one place, what the joint acceptance said, and the release in order with its way back.
	 */
	export let groupId: string;

	let group: TeamGroup | null = null;
	let error = '';
	let gone = false;
	let busy = '';
	let mounted = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let seq = 0;
	let ask: '' | 'stop' | 'delete' | 'release' | 'retry' | 'finish' | 'rollback' | 'override' = '';
	let show = false;
	let undo: string[] = [];

	$: holds = groupHolds(group);
	$: asking = holds.some((h) => h.state !== 'waiting');
	$: planned = !!group && ['plan_ready', 'planning', 'plan_failed', 'cancelled'].includes(group.status);
	$: toRelease = group ? releaseKeys(group) : [];
	$: toUndo = group ? rollbackKeys(group) : [];
	$: blocked = group ? blockedReleases(group.projects.filter((p) => toRelease.includes(p.key))) : [];
	$: check = group?.acceptance ?? null;
	$: issues = Object.entries(check?.issues ?? {});
	$: tone = !group
		? null
		: asking || ['plan_ready', 'rejected'].includes(group.status) || (group.status === 'accepted' && !group.settings.auto_release)
			? ('user' as const)
			: ['plan_failed', 'release_failed'].includes(group.status)
				? ('fail' as const)
				: isMoving(group) && !group.paused
					? ('run' as const)
					: null;

	// who checks the next time: the one of last time until the user picks another
	let runners: QuotaRunner[] = [];
	let asked = false;
	let checker: string | null = null;
	const readRunners = async () => {
		if (asked) return;
		asked = true;
		try {
			runners = (await getQuotaRunners(localStorage.token)).runners;
		} catch {
			asked = false; // the usual one can still be asked again
		}
	};
	const recheck = () => {
		const runner = checker ?? check?.runner ?? '';
		void act('again', (t) => decideAcceptance(t, groupId, 'again', runner), runner ? `由 ${runnerLabel(runner)} 重新验收` : '重新验收');
	};
	$: if (group && canRecheck(group)) void readRunners();

	const clear = () => {
		if (timer) clearTimeout(timer);
		timer = null;
	};
	const schedule = () => {
		clear();
		if (!mounted || gone || !group || document.visibilityState === 'hidden') return;
		if (isMoving(group) || holds.length) timer = setTimeout(load, group.status === 'planning' ? 3000 : 8000);
		// decided in another tab or by the background loop: seen without a reload
		else if (!isOver(group.status)) timer = setTimeout(load, 20000);
	};
	const load = async () => {
		const at = ++seq;
		try {
			const next = await getGroup(localStorage.token, groupId);
			if (!mounted || at !== seq) return;
			group = next;
			error = '';
		} catch (e) {
			if (!mounted || at !== seq) return;
			gone = (e as { status?: number })?.status === 404;
			error = `${(e as Error)?.message ?? e}`;
		}
		schedule();
		if (!group && !gone && !timer) timer = setTimeout(load, 8000);
	};

	onMount(() => {
		mounted = true;
		void load();
		const seen = () => (document.visibilityState === 'visible' ? void load() : clear());
		document.addEventListener('visibilitychange', seen);
		return () => {
			mounted = false;
			clear();
			document.removeEventListener('visibilitychange', seen);
		};
	});

	const act = async (name: string, fn: (token: string) => Promise<TeamGroup>, done = '') => {
		if (busy) return;
		busy = name;
		++seq; // a read under way is older than what comes back here
		try {
			group = await fn(localStorage.token);
			if (done) toast.success(done);
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
			// changed elsewhere meanwhile: show what it is now
			if ((e as { status?: number })?.status === 409) void load();
		} finally {
			busy = '';
			// the server moves it on right after: look again soon
			clear();
			timer = setTimeout(load, 1500);
		}
	};
	const confirm = (what: typeof ask) => {
		if (what === 'rollback') undo = [...toUndo];
		ask = what;
		show = true;
	};
	const remove = async () => {
		busy = 'delete';
		try {
			await deleteGroup(localStorage.token, groupId);
			toast.success('已删除这次跨项目协作的记录，各仓库的协作还在');
			await goto('/teams');
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			busy = '';
		}
	};
	const confirmed = () => {
		const id = groupId;
		if (ask === 'stop') void act('stop', (t) => controlGroup(t, id, 'stop'), '已停止，已有的改动都保留');
		else if (ask === 'delete') void remove();
		else if (ask === 'release') void act('release', (t) => releaseGroup(t, id, 'start'), '开始发布');
		else if (ask === 'retry') void act('retry', (t) => releaseGroup(t, id, 'retry'), '继续发布');
		else if (ask === 'finish') void act('finish', (t) => releaseGroup(t, id, 'finish'));
		else if (ask === 'override') void act('override', (t) => decideAcceptance(t, id, 'override'));
		else if (ask === 'rollback') {
			if (undo.length) void act('rollback', (t) => rollbackGroup(t, id, undo), '开始回滚');
		}
	};
	const DIALOG = {
		stop: { title: '停止整个协作？', label: '停止' },
		delete: { title: '删除这次跨项目协作？', label: '删除' },
		release: { title: '开始发布？', label: '开始发布' },
		retry: { title: '继续发布？', label: '继续发布' },
		finish: { title: '就到这里？', label: '就到这里' },
		rollback: { title: '回滚已发布的仓库？', label: '开始回滚' },
		override: { title: '不管验收结果，继续？', label: '当作通过' }
	};
</script>

<svelte:head><title>{group?.title ?? '跨项目协作'} · 协作台 | {$WEBUI_NAME}</title></svelte:head>

<div
	class="tm-ambient relative flex h-screen max-h-[100dvh] w-full max-w-full flex-col"
	data-group-page={group?.status ?? ''}
	data-teams-ui
	data-sc-kind="team"
>
	<div class="px-3 pt-2.5 sm:px-4">
		<div class="mx-auto max-w-5xl">
			<MissionHeader
				title={group?.title ?? ''}
				status={group ? groupChip(group) : null}
				statusLabel={group ? groupLabel(group) : ''}
				workflowText={group ? '跨项目协作' : ''}
				{tone}
			>
				<svelte:fragment slot="lead">
					{#if $mobile}
						<button
							class="-ml-1 cursor-pointer rounded-xl p-1.5 hover:bg-gray-100 dark:hover:bg-gray-850"
							on:click={() => showSidebar.set(!$showSidebar)}
							aria-label="切换侧栏"><MenuLines /></button
						>
					{/if}
				</svelte:fragment>
				<svelte:fragment slot="now">
					{#if group}<span data-group-now>{nowLine(group)}</span>{/if}
				</svelte:fragment>
			</MissionHeader>
		</div>
	</div>

	<div class="tm-scroll flex-1 overflow-y-auto px-3 pb-16 pt-3 sm:px-4">
		<div class="mx-auto flex max-w-5xl flex-col gap-5">
			{#if error}
				<div class="text-sm text-red-600 dark:text-red-400" role="alert" data-group-error>
					{gone ? '这次跨项目协作不存在，可能已经删除。' : `暂时读不到最新状态：${error}`}
				</div>
			{/if}
			{#if !group}
				{#if !error}<div class="tm-shimmer text-sm text-gray-500">正在读跨项目协作…</div>{/if}
			{:else}
				<section class="gg-goal">
					<p data-group-goal>{group.goal}</p>
				</section>

				{#if canPause(group) || canStop(group) || canDelete(group) || group.can_continue}
					<div class="gg-row" data-group-controls>
						{#if !planned && group.projects.length}<span class="gg-dim" data-group-tally>{tally(group.projects)}</span>{/if}
						<span class="gg-row ml-auto">
							{#if canPause(group)}
								{#if group.paused}
									<button
										type="button"
										class="tm-btn-primary !py-1.5 !text-xs"
										disabled={!!busy}
										on:click={() => act('resume', (t) => controlGroup(t, groupId, 'resume'), '已继续')}
										data-group-resume>{busy === 'resume' ? '处理中…' : '继续整个协作'}</button
									>
								{:else}
									<button
										type="button"
										class="tm-btn-ghost !text-xs"
										disabled={!!busy}
										title="不再开始新的仓库、验收和发布；在做的仓库做完手上这一步就停"
										on:click={() => act('pause', (t) => controlGroup(t, groupId, 'pause'), '整个协作已暂停，在跑的任务会做完手上这一步')}
										data-group-pause>{busy === 'pause' ? '处理中…' : '暂停整个协作'}</button
									>
								{/if}
							{/if}
							{#if group.can_continue}
								<button
									type="button"
									class="tm-btn-primary !py-1.5 !text-xs"
									disabled={!!busy}
									title="从停下的地方接着做，做好的仓库不重做"
									on:click={() => act('continue', (t) => controlGroup(t, groupId, 'continue'), '接着做了，做好的仓库保留')}
									data-group-continue>{busy === 'continue' ? '处理中…' : '接着做'}</button
								>
							{/if}
							{#if canStop(group)}
								<button type="button" class="tm-btn-ghost !text-xs" disabled={!!busy} on:click={() => confirm('stop')} data-group-stop>停止</button>
							{/if}
							{#if canDelete(group)}
								<button type="button" class="tm-btn-ghost !text-xs" disabled={!!busy} on:click={() => confirm('delete')} data-group-delete
									>删除记录</button
								>
							{/if}
						</span>
					</div>
				{/if}

				<!-- every quota pause of every repository: one account, one decision -->
				{#if holds.length}
					<section aria-label="额度受限" data-group-quota>
						<QuotaDecision {holds} on:changed={load} />
						{#if asking && !group.paused}
							<p class="gg-dim mt-2">不依赖它的仓库照常继续；联合验收和发布会等它。要全部停下来，按上面的「暂停整个协作」。</p>
						{/if}
					</section>
				{/if}

				{#if group.status === 'planning'}
					<p class="tm-shimmer text-sm text-gray-500" data-group-planning>负责人正在写统一计划…</p>
				{:else if group.status === 'plan_failed'}
					<div class="gg-panel" data-tone="fail" data-group-plan-failed>
						<p>{group.error || '计划没做出来。'}</p>
						<div class="gg-row">
							<button
								type="button"
								class="tm-btn-primary !py-1.5 !text-xs"
								disabled={!!busy}
								on:click={() => act('replan', (t) => replanGroup(t, groupId))}
								data-group-replan-failed>{busy === 'replan' ? '提交中…' : '重新做计划'}</button
							>
						</div>
					</div>
				{:else if group.status === 'plan_ready'}
					<GroupPlan
						{group}
						{busy}
						on:save={(e) => act('save', (t) => saveGroupPlan(t, groupId, e.detail), '计划已保存')}
						on:approve={() => act('approve', (t) => approveGroup(t, groupId), '已批准，先开始不用等别人的仓库')}
						on:replan={(e) => act('replan', (t) => replanGroup(t, groupId, e.detail))}
						on:cancel={() => act('cancel', (t) => cancelGroup(t, groupId), '已取消')}
					/>
				{/if}

				{#if !planned}
					{#if ['accepting', 'accepted', 'rejected', 'releasing', 'release_failed', 'done'].includes(group.status) && check && (check.team_id || check.verdict)}
						<section
							class="gg-panel"
							data-tone={group.status === 'rejected' ? 'user' : undefined}
							aria-label="联合验收"
							data-group-acceptance={check.verdict ?? 'running'}
						>
							<div class="gg-row">
								<h2 class="gg-title">联合验收</h2>
								<span class="gg-dim"
									>{check.overridden
										? '你决定当作通过'
										: check.verdict === 'pass'
											? '通过'
											: check.verdict === 'fail'
												? '没通过'
												: check.verdict === 'unclear'
													? '没有写清结论'
													: '进行中'}{check.attempt > 1 ? `，第 ${check.attempt} 次` : ''}</span
								>
								{#if check.team_id}<a class="gg-link ml-auto" href="/teams/{check.team_id}{check.verdict ? '/conclusion' : ''}" data-acceptance-open
										>{check.verdict ? '看验收报告' : '看进展'}</a
									>{/if}
							</div>
							{#if check.note && !check.verdict}<p class="gg-dim">{check.note}</p>{/if}
							{#if issues.length && check.verdict !== 'pass' && !check.overridden}
								<dl class="gg-issues" data-acceptance-issues>
									{#each issues as [key, lines]}
										<div>
											<dt>{key}</dt>
											<dd>{#each lines as line}<p>{line}</p>{/each}</dd>
										</div>
									{/each}
								</dl>
							{/if}
							{#if canRecheck(group)}
								<div class="gg-row" data-acceptance-recheck>
									<label class="gg-pick"
										><span>谁来验收</span>
										<select
											value={checker ?? check.runner ?? ''}
											disabled={!!busy}
											on:change={(e) => (checker = e.currentTarget.value)}
											data-acceptance-runner
										>
											<option value="">默认</option>
											{#each runners as r (r.name)}<option value={r.name} disabled={!r.available}
													>{runnerLabel(r.name)}{r.available ? '' : '（现在不可用）'}</option
												>{/each}
										</select></label
									>
									<button type="button" class="tm-btn-ghost !text-xs" disabled={!!busy} on:click={recheck} data-acceptance-again
										>{busy === 'again' ? '处理中…' : group.status === 'accepting' ? '停下这次，重新验收' : '重新验收一次'}</button
									>
								</div>
							{/if}
							{#if group.status === 'rejected'}
								<div class="gg-row">
									{#if issues.length}
										<button
											type="button"
											class="tm-btn-primary !py-1.5 !text-xs"
											disabled={!!busy}
											on:click={() => act('rework', (t) => decideAcceptance(t, groupId, 'rework'), '已交给对应仓库返工，改完会再验收一次')}
											data-acceptance-rework>{busy === 'rework' ? '处理中…' : '交给对应仓库返工'}</button
										>
									{/if}
									<button type="button" class="tm-btn-ghost !text-xs" disabled={!!busy} on:click={() => confirm('override')} data-acceptance-override
										>当作通过</button
									>
								</div>
								{#if !issues.length}<p class="gg-dim">报告没有写清要改哪个仓库。看过报告后，可以在下面对应的仓库按「让它再改」。</p>{/if}
							{/if}
						</section>
					{/if}

					{#if (group.status === 'accepted' && !group.settings.auto_release) || group.status === 'release_failed' || (toUndo.length && isOver(group.status))}
						<section
							class="gg-panel"
							data-tone={group.status === 'release_failed' ? 'fail' : isOver(group.status) ? undefined : 'user'}
							aria-label="发布"
							data-group-release
						>
							<h2 class="gg-title">{isOver(group.status) ? '回滚' : '发布'}</h2>
							{#if !isOver(group.status) && toRelease.length}
								<ol class="gg-order" data-release-order>
									{#each toRelease as key, i}
										{@const part = group.projects.find((p) => p.key === key)}
										<li>
											<span class="tm-num gg-dim">{i + 1}</span><b>{key}</b><span class="gg-dim">{releaseText(part?.deploy_profile)}</span>
										</li>
									{/each}
								</ol>
								<p class="gg-dim">一个成功了才发下一个；哪个没成功就停在那里，后面的不发。</p>
							{/if}
							{#if group.status === 'accepted' && check?.held?.length}<p class="gg-warn" data-release-held
									>自动发布已暂停：{check.held.join('、')} 自己的逐项验收还有要求没达成。看过后可以照常发布，或让它再改。</p
								>{/if}
							{#if blocked.length}<p class="gg-warn">{blocked.map((b) => b.key).join('、')} 现在发布不了，发到它会停下。</p>{/if}
							<div class="gg-row">
								{#if group.status === 'accepted'}
									<button type="button" class="tm-btn-primary !py-1.5 !text-xs" disabled={!!busy || group.paused} title={group.paused ? '先按「继续整个协作」' : undefined} on:click={() => confirm('release')} data-release-start
										>{busy === 'release' ? '处理中…' : '按顺序发布'}</button
									>
								{:else if group.status === 'release_failed'}
									{#if toRelease.length}
										<button type="button" class="tm-btn-primary !py-1.5 !text-xs" disabled={!!busy || group.paused} title={group.paused ? '先按「继续整个协作」' : undefined} on:click={() => confirm('retry')} data-release-retry
											>{busy === 'retry' ? '处理中…' : '从没成功的继续发布'}</button
										>
									{/if}
									<button type="button" class="tm-btn-ghost !text-xs" disabled={!!busy} on:click={() => confirm('finish')} data-release-finish>就到这里</button>
								{/if}
								{#if toUndo.length}
									<button type="button" class="tm-btn-ghost !text-xs" disabled={!!busy} on:click={() => confirm('rollback')} data-release-rollback
										>{busy === 'rollback' ? '处理中…' : `回滚已发布的（${toUndo.length} 个）`}</button
									>
								{/if}
							</div>
						</section>
					{/if}

					<section aria-label="各仓库">
						<h2 class="gg-title mb-2">各仓库</h2>
						<GroupParts
							{group}
							{busy}
							on:action={(e) => {
								const { key, action, text } = e.detail;
								act(`${key}:${action}`, (t) => groupPartAction(t, groupId, key, action, text ?? ''), {
									retry: '会重新做一次',
									skip: '不做它了，其他的继续',
									rework: '已交给它的负责人'
								}[action]);
							}}
						/>
					</section>

					{#if group.plan?.contract || group.plan?.acceptance?.length}
						<details class="gg-record">
							<summary>约定和验收标准</summary>
							<div class="pt-3"><GroupPlan {group} locked /></div>
						</details>
					{/if}
				{/if}
			{/if}
		</div>
	</div>
</div>

<ConfirmDialog
	bind:show
	title={ask ? DIALOG[ask].title : ''}
	confirmLabel={ask ? DIALOG[ask].label : ''}
	confirmDisabled={ask === 'rollback' && !undo.length}
	on:confirm={confirmed}
>
	<div class="flex flex-col gap-2 text-sm text-gray-500 dark:text-gray-400" data-group-confirm={ask}>
		{#if ask === 'stop'}
			<p>在做的仓库会停下，不再验收和发布。已有的改动、分支和结论都保留，不会清理；之后可以点「接着做」，从停下的地方继续。</p>
		{:else if ask === 'delete'}
			<p>只删除这次跨项目协作的记录。各仓库自己的协作、分支和已发布的内容不受影响。</p>
		{:else if ask === 'release' || ask === 'retry'}
			<p>会依次发布：{toRelease.join(' → ')}。推送后，会自动构建或部署的仓库就会上线。</p>
		{:else if ask === 'finish'}
			<p>已发布的保留，没发布的停在各自的分支上，之后可以在它们自己的协作里发布。</p>
		{:else if ask === 'override'}
			<p>联合验收{check?.verdict === 'unclear' ? '没有写清结论' : '没有通过'}。继续的话，{group?.settings.auto_release
					? '会马上按依赖顺序发布。'
					: '就可以开始发布。'}</p>
		{:else if ask === 'rollback'}
			<p>在每个仓库上加一个撤回提交并推送，需要部署的会重新部署。后发布的先撤回。发布后又改了同一处的，会停下来告诉你。</p>
			{#each toUndo as key}
				<label class="inline-flex items-center gap-2 text-gray-700 dark:text-gray-200">
					<input type="checkbox" value={key} bind:group={undo} data-undo={key} /><span>{key}</span>
				</label>
			{/each}
		{/if}
	</div>
</ConfirmDialog>

<style>
	.gg-goal {
		max-height: 9rem;
		overflow-y: auto;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-size: 0.875rem;
		line-height: 1.65;
		color: hsl(var(--tm-ink) / 0.86);
	}
	.gg-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem 0.6rem;
	}
	.gg-title {
		font-size: 0.9375rem;
		font-weight: 650;
		color: hsl(var(--tm-ink));
	}
	.gg-dim {
		font-size: 0.75rem;
		line-height: 1.55;
		color: hsl(var(--tm-muted));
	}
	.gg-warn {
		font-size: 0.75rem;
		color: hsl(30 90% 34%);
	}
	:global(.dark) .gg-warn {
		color: hsl(var(--tm-warn));
	}
	.gg-link {
		font-size: 0.75rem;
		font-weight: 500;
		color: hsl(var(--tm-accent));
	}
	.gg-link:hover {
		text-decoration: underline;
	}
	.gg-pick {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.75rem;
		color: hsl(var(--tm-muted));
	}
	.gg-pick > span {
		flex: none;
	}
	.gg-panel {
		display: flex;
		flex-direction: column;
		gap: 0.65rem;
		min-width: 0;
		padding: 0.85rem 1rem 0.95rem;
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 1rem;
		background: hsl(var(--tm-surface));
		font-size: 0.8125rem;
		line-height: 1.6;
		color: hsl(var(--tm-ink));
	}
	.gg-panel[data-tone='user'] {
		border-color: hsl(var(--tm-violet) / 0.45);
	}
	.gg-panel[data-tone='fail'] {
		border-color: hsl(var(--tm-bad) / 0.45);
	}
	.gg-issues {
		display: grid;
		gap: 0.5rem;
	}
	.gg-issues > div {
		display: grid;
		grid-template-columns: minmax(5rem, 9rem) minmax(0, 1fr);
		gap: 0.6rem;
	}
	.gg-issues dt {
		overflow-wrap: anywhere;
		font-weight: 600;
	}
	.gg-issues dd {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.gg-order {
		display: grid;
		gap: 0.3rem;
	}
	.gg-order li {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.2rem 0.55rem;
	}
	.gg-record {
		font-size: 0.8125rem;
	}
	.gg-record > summary {
		cursor: pointer;
		font-weight: 600;
		color: hsl(var(--tm-muted));
	}
	@media (max-width: 599px) {
		.gg-issues > div {
			grid-template-columns: minmax(0, 1fr);
			gap: 0.1rem;
		}
	}
</style>
