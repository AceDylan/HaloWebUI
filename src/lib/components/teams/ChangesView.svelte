<script lang="ts">
	// 变更与部署: what a team working on a project changed on its own branch — commits per task,
	// files with +/−, a file's diff on demand — plus one-click & automatic merge → push → CI →
	// deploy → cleanup, and granular manual actions.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { user } from '$lib/stores';
	import { playOn } from '$lib/components/orbit/on';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import {
		deployTeamChanges,
		discardTeamChanges,
		getTeamChangeDiff,
		getTeamChanges,
		mergeTeamChanges,
		pushTeamChanges,
		rollbackTeamChanges,
		type TeamChanges
	} from '$lib/apis/teams';
	import { elapsed, now, timeAgo } from './clock';
	import PipelineStrip from './deck/PipelineStrip.svelte';
	import { deployAuditOf, deployPipeline, runLine, type PipeNode, type WorkStrategy } from './deck/deck';
	import AuditRounds from './deck/AuditRounds.svelte';
	import './deck/deck.css';

	export let teamId: string;
	export let phase: string | null = null;
	/** The /work strategy the team was planned with: who reviews before release, before it starts. */
	export let strategy: WorkStrategy | null = null;
	/** a list of what is to be done again, for the box of 对负责人说 */
	export let onRework: ((text: string) => void) | undefined = undefined;

	let data: TeamChanges | null = null;
	let error = '';
	let loading = false;
	let busy = '';
	type DiffRow = { text?: string; newer?: string; error?: string; request?: number };
	let open = new Map<string, DiffRow>();
	let requestId = 0;
	let loadId = 0;
	let activeTeam: string;
	let mounted = false;
	let confirmMerge = false;
	let confirmPushBase = false;
	let confirmDiscard = false;
	let confirmDeploy = false;
	let confirmRollback = false;
	let deployCleanup = true;
	let deployReview = true;
	let deployReviewDefault = true;
	let showDeployLog = false;
	let timer: ReturnType<typeof setTimeout> | null = null;

	$: finished = phase === 'completed' || phase === 'stopped';
	$: project = data?.project ?? null;
	$: files = data?.files ?? [];
	$: commits = data?.commits ?? [];
	$: merged = !!data?.merged;
	$: pushedBranch = !!project?.pushed?.branch;
	$: pushedBase = !!project?.pushed?.base;
	$: deploy = data?.deploy ?? null;
	$: deployProfile = data?.deploy_profile ?? null;
	// taking the release back out moves the same branch: nothing else ships meanwhile
	$: rollback = data?.rollback ?? null;
	$: undoing = rollback?.status === 'running';
	$: deployRunning = deploy?.status === 'running' || undoing;
	$: hasChanges = commits.length > 0 || (data?.pending?.length ?? 0) > 0;
	$: canShip =
		finished &&
		!deployRunning &&
		!!project?.base_branch &&
		(deploy?.status === 'interrupted' || (!!data?.available && hasChanges) || (!!project?.merged_at && deploy?.status === 'failed'));

	const put = (path: string, row: DiffRow) => {
		open = new Map(open).set(path, row);
	};

	// Keep the reviewer's place: a poll stages a changed patch; an explicit refresh applies it.
	const readDiff = async (path: string, apply: boolean) => {
		const row = open.get(path);
		if (!row || (row.request && !apply)) return;
		const request = ++requestId;
		put(path, { ...row, request });
		try {
			const res = await getTeamChangeDiff(localStorage.token, teamId, path);
			const current = open.get(path);
			if (!mounted || current?.request !== request) return;
			const text = res.diff || '（没有文本差异）';
			put(path, apply || current.text === undefined
				? { text }
				: { text: current.text, newer: text === current.text ? undefined : text });
		} catch (e) {
			const current = open.get(path);
			if (mounted && current?.request === request) {
				put(path, { ...current, request: undefined, error: e instanceof Error ? e.message : String(e) });
			}
		}
	};

	const toggle = (path: string) => {
		if (open.has(path)) {
			open.delete(path);
			open = new Map(open);
		} else {
			put(path, {});
			void readDiff(path, true);
		}
	};

	const inspectFile = (path: string) => {
		if (!open.has(path)) {
			put(path, {});
			void readDiff(path, true);
		}
		if (typeof document !== 'undefined') {
			const buttons = document.querySelectorAll<HTMLButtonElement>('[data-changes-file]');
			const target = Array.from(buttons).find((btn) => btn.getAttribute('data-changes-file') === path);
			target?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
		}
	};

	const clearTimer = () => {
		if (timer !== null) clearTimeout(timer);
		timer = null;
	};

	const hidden = () => document.visibilityState === 'hidden';

	const load = async (applyDiffs = false) => {
		clearTimer();
		if (!mounted || hidden()) return;
		const seq = ++loadId;
		const current = () => mounted && seq === loadId;
		loading = true;
		try {
			const next = await getTeamChanges(localStorage.token, teamId);
			if (!current()) return;
			data = next;
			error = '';
			const paths = new Set(next.available ? next.files?.map((file) => file.path) : []);
			open = new Map([...open].filter(([path]) => paths.has(path)));
			// Numstat can stay identical across edits. Check only expanded files, one at a time.
			for (const path of [...open.keys()]) {
				if (!current() || hidden()) break;
				await readDiff(path, applyDiffs);
			}
		} catch (e) {
			if (current()) error = e instanceof Error ? e.message : String(e);
		} finally {
			if (current()) {
				loading = false;
				const delay = data?.deploy?.status === 'running' || data?.rollback?.status === 'running' ? 3000 : finished ? 0 : 20000;
				if (delay && !hidden()) timer = setTimeout(() => load(), delay);
			}
		}
	};

	const syncTeam = (id: string) => {
		if (id !== activeTeam) {
			++loadId;
			activeTeam = id;
			data = null;
			error = '';
			open = new Map();
		}
		void load();
	};

	// Re-read the same team's final state on a phase transition without closing its diffs.
	$: if (mounted) {
		phase;
		syncTeam(teamId);
	}

	onMount(() => {
		mounted = true;
		const visibilityChanged = () => {
			if (hidden()) clearTimer();
			else void load();
		};
		document.addEventListener('visibilitychange', visibilityChanged);
		return () => {
			mounted = false;
			clearTimer();
			document.removeEventListener('visibilitychange', visibilityChanged);
		};
	});

	const act = async (name: string, fn: () => Promise<unknown>, ok: string) => {
		busy = name;
		try {
			await fn();
			toast.success(ok);
			await load(true);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		} finally {
			busy = '';
		}
	};

	const merge = () =>
		act(
			'merge',
			() => mergeTeamChanges(localStorage.token, teamId),
			`已合并到 ${project?.base_branch || '原分支'}`
		);
	const pushBranch = () =>
		act(
			'push-branch',
			() => pushTeamChanges(localStorage.token, teamId, 'branch'),
			`已推送 ${project?.branch}`
		);
	const pushBase = () =>
		act(
			'push-base',
			() => pushTeamChanges(localStorage.token, teamId, 'base'),
			`已推送 ${project?.base_branch}`
		);
	const discard = () =>
		act('discard', () => discardTeamChanges(localStorage.token, teamId), '已删除团队分支');
	const startDeploy = () =>
		act(
			'deploy',
			() =>
				deployTeamChanges(
					localStorage.token,
					teamId,
					deployCleanup,
					deployReview === deployReviewDefault ? undefined : deployReview
				),
			'已启动推送部署流水线'
		);
	const startRollback = () =>
		act('rollback', () => rollbackTeamChanges(localStorage.token, teamId), '开始回滚');

	// 发布流水线: the steps as the server reports them once it ran; before that, the steps this
	// project's deploy profile will take (nothing it does not have)
	$: audit = deployAuditOf(deploy, strategy);
	// who reviews before release: the strategy's reviewer, or (a team planned before strategies) Codex
	$: auditWho = strategy?.audit
		? `${runLine(strategy.audit.runner, strategy.audit.model, strategy.audit.effort)}，最多 ${strategy.audit.rounds || 2} 轮`
		: 'Codex，最多 2 轮，不通过自动派 Claude 修';
	$: shipNodes = deploy?.steps?.length
		? deployPipeline(deploy, strategy)
		: ((): PipeNode[] => {
				if (!deployProfile || !project) return [];
				const pending = (key: string, label: string): PipeNode => ({ key, label, state: 'pending' });
				return [
					...(deployProfile.codex_review
						? [
								strategy?.audit
									? {
											...pending('review', '独立审查'),
											engines: [strategy.audit.runner],
											...(strategy.audit.rounds ? { sub: `最多 ${strategy.audit.rounds} 轮` } : {})
										}
									: { ...pending('review', '独立审查'), engines: ['codex'], sub: '最多 2 轮' }
							]
						: []),
					pending('merge', `合并到 ${project.base_branch || '主分支'}`),
					pending('push', '推送'),
					...(deployProfile.has_ci ? [pending('ci', '等待 CI')] : []),
					...(deployProfile.has_command ? [pending('deploy', '拉取部署')] : []),
					...(deployProfile.has_verify ? [pending('verify', '核实线上')] : []),
					...(deployProfile.cleanup !== false ? [pending('cleanup', '清理分支')] : [])
				];
			})();

	const lineClass = (line: string) =>
		line.startsWith('+++') || line.startsWith('---')
			? 'text-gray-400'
			: line.startsWith('+')
				? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
				: line.startsWith('-')
					? 'bg-red-500/10 text-red-800 dark:text-red-300'
					: line.startsWith('@@')
						? 'text-sky-700 dark:text-sky-300'
						: 'text-gray-600 dark:text-gray-300';
</script>

<div class="flex flex-col gap-4" data-team-changes>
	{#if error && !data}
		<div class="text-sm text-red-600" role="alert">{error}</div>
	{:else if !data}
		<div class="tm-shimmer text-sm text-gray-500">正在读团队分支…</div>
	{:else if !project}
		<div class="text-sm text-gray-500">这个团队不是在项目里做的，没有代码改动可看。</div>
	{:else}
		<section class="dk-panel flex flex-col gap-3 px-4 py-3.5" data-sc-kind="team">
			<div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xsm">
				<span class="font-semibold text-gray-900 dark:text-gray-50">{project.name}</span>
				<span class="font-mono text-xs text-gray-500">{project.branch}</span>
				<span class="text-xs text-gray-500"
					>基于 {project.base_branch || '分离 HEAD'} · {project.base_sha?.slice(0, 8)}</span
				>
				{#if merged}
					<span
						class="rounded-full bg-emerald-50 px-2 py-0.5 text-2xs text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
						data-changes-merged>已合并到 {project.base_branch}</span
					>
				{/if}
				{#if pushedBranch}
					<span
						class="rounded-full bg-sky-50 px-2 py-0.5 text-2xs text-sky-700 dark:bg-sky-950 dark:text-sky-300"
						>分支已推送</span
					>
				{/if}
				{#if pushedBase}
					<span
						class="rounded-full bg-sky-50 px-2 py-0.5 text-2xs text-sky-700 dark:bg-sky-950 dark:text-sky-300"
						>{project.base_branch} 已推送</span
					>
				{/if}
				{#if project.discarded_at}
					<span
						class="rounded-full bg-gray-100 px-2 py-0.5 text-2xs text-gray-500 dark:bg-gray-800"
						data-changes-discarded
						>{project.auto_cleaned
							? '没有改动，分支已自动清理'
							: project.shipped_cleaned
								? '已发布并清理分支'
								: '分支已删除'}</span
					>
				{/if}
			</div>
			{#if project.auto_cleaned}
				<p class="text-xs text-gray-500">
					团队没有改动项目里的任何文件，团队分支和 worktree 已经自动删掉；结论保留。再对负责人追加工作，会从
					{project.base_branch || '原来的提交'} 重新开一个分支。
				</p>
			{:else if project.shipped_cleaned}
				<p class="text-xs text-gray-500">
					代码已合并、推送并完成发布，团队分支与 worktree 已自动清理；结论报告保留。
				</p>
			{/if}

			{#if deployProfile || deploy}
				<div
					class="ship-panel flex flex-col gap-3 px-3.5 py-3 text-xs"
					data-tone={deploy?.status ?? 'idle'}
					data-changes-deploy-panel
				>
					<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
						<span class="dk-code">发布</span>
						<span class="font-semibold text-gray-800 dark:text-gray-100">推送与部署</span>
						{#if deployProfile?.label}
							<span class="min-w-0 flex-1 truncate text-gray-500 dark:text-gray-400" title={deployProfile.label}
								>{deployProfile.label}</span
							>
						{/if}
						{#if !project.discarded_at}
							<span
								class="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-2xs text-sky-700 dark:text-sky-300"
								data-changes-auto-deploy-badge={data?.auto_deploy ? 'on' : 'off'}
								>{data?.auto_deploy
									? deployProfile?.codex_review === false
										? '代码改动完成后自动发布部署'
										: '代码改动完成后自动审查并部署'
									: '不自动部署，可手动推送'}</span
							>
						{/if}
					</div>

					{#if deploy}
						<div class="flex flex-wrap items-center gap-x-2.5 gap-y-1" data-deploy-status={deploy.status}>
							{#if deploy.status === 'running'}
								<i class="sc-lamp" data-tone="moving" aria-hidden="true" />
								<span class="tm-shimmer font-medium text-sky-700 dark:text-sky-300"
									>正在执行推送部署…</span
								>
								{#if deploy.started_at}
									<span class="tm-num text-gray-400">{elapsed($now - deploy.started_at)}</span>
								{/if}
							{:else if deploy.status === 'succeeded'}
								<span class="font-medium text-emerald-700 dark:text-emerald-300"
									>推送与部署已完成</span
								>
								{#if deploy.sha}
									<span class="font-mono text-2xs text-gray-500">{deploy.sha.slice(0, 8)}</span>
								{/if}
								{#if deploy.seconds}
									<span class="tm-num text-gray-400">用时 {elapsed(deploy.seconds)}</span>
								{/if}
							{:else if deploy.quota_hold}
								<span class="font-medium text-amber-700 dark:text-amber-300" data-changes-quota>额度受限，发布已暂停</span>
							{:else if deploy.status === 'interrupted'}
								<span class="text-amber-700 dark:text-amber-300"
									>{deploy.ended_by_user ? '你终止了这次发布' : '发布已中断'}</span
								>
							{:else if deploy.status === 'skipped'}
								<span class="font-medium text-amber-700 dark:text-amber-300">{deploy.hold ? '自动发布已暂停，等你决定' : '已跳过自动部署'}</span>
							{:else if deploy.status === 'failed'}
								<i class="sc-lamp" data-tone="attention" aria-hidden="true" />
								<span class="font-medium text-red-700 dark:text-red-300">推送部署失败</span>
								{#if deploy.seconds}
									<span class="tm-num text-gray-400">用时 {elapsed(deploy.seconds)}</span>
								{/if}
							{/if}
							{#if deploy.ci_url}
								<a
									href={deploy.ci_url}
									target="_blank"
									rel="noopener noreferrer"
									class="dk-chip ml-auto hover:underline"
									data-tone="hue"
									data-changes-ci-link>查看 CI 运行 ↗</a
								>
							{/if}
						</div>

						{#if shipNodes.length}
							<div class="ship-pipe" data-deploy-steps>
								<PipelineStrip nodes={shipNodes} size="sm" label="发布流水线" />
							</div>
						{/if}
						{#if audit && (audit.round || audit.switches.length || audit.state !== 'skipped')}
							<AuditRounds {audit} />
						{/if}

						{#if deploy.error}
							<div
								class="rounded-lg border border-red-500/20 bg-red-500/[0.06] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-red-700 dark:text-red-300"
								role="alert"
								data-deploy-error
							>
								{deploy.error}
							</div>
						{/if}
						{#if deploy.note}
							<p class="text-2xs text-sky-700 dark:text-sky-300">{deploy.note}</p>
						{/if}
						{#if deploy.log}
							<div>
								<button
									type="button"
									class="text-2xs text-sky-700 hover:underline dark:text-sky-300"
									on:click={() => (showDeployLog = !showDeployLog)}
									data-deploy-log-toggle>{showDeployLog ? '收起部署输出' : '查看部署输出'}</button
								>
								{#if showDeployLog}
									<pre
										class="tm-scroll mt-1.5 max-h-56 overflow-auto rounded-lg border bg-black/[0.03] p-2 font-mono text-2xs leading-relaxed text-gray-700 tm-hairline dark:bg-white/[0.03] dark:text-gray-300"
										data-changes-deploy-log>{deploy.log}</pre>
								{/if}
							</div>
						{/if}
					{/if}

					{#if rollback || data?.can_rollback}
						<div class="undo flex flex-col gap-2 pt-2.5" data-changes-rollback={rollback?.status ?? 'idle'}>
							{#if rollback}
								<div class="flex flex-wrap items-center gap-x-2.5 gap-y-1">
									{#if undoing}
										<i class="sc-lamp" data-tone="moving" aria-hidden="true" />
										<span class="tm-shimmer font-medium text-sky-700 dark:text-sky-300">正在回滚…</span>
										{#if rollback.started_at}<span class="tm-num text-gray-400">{elapsed($now - rollback.started_at)}</span>{/if}
									{:else if rollback.status === 'succeeded'}
										<span class="font-medium text-gray-700 dark:text-gray-200">这次发布已回滚</span>
										{#if rollback.finished_at}<span class="text-gray-400">{timeAgo(rollback.finished_at, $now)}</span>{/if}
									{:else}
										<span class="font-medium text-red-700 dark:text-red-300"
											>{rollback.status === 'interrupted' ? '回滚被中断' : '回滚没有完成'}</span
										>
									{/if}
								</div>
								{#if rollback.steps?.length}
									<div class="ship-pipe"><PipelineStrip nodes={deployPipeline(rollback, null)} size="sm" label="回滚步骤" /></div>
								{/if}
								{#if rollback.error}
									<div
										class="rounded-lg border border-red-500/20 bg-red-500/[0.06] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-red-700 dark:text-red-300"
										role="alert"
										data-rollback-error
									>
										{rollback.error}
									</div>
								{/if}
								{#if rollback.note}<p class="text-2xs text-sky-700 dark:text-sky-300">{rollback.note}</p>{/if}
							{/if}
							{#if data?.can_rollback && !undoing}
								<div class="flex flex-wrap items-center gap-2">
									<button
										type="button"
										class="tm-btn-ghost !py-1.5 !text-xs"
										disabled={!!busy || deployRunning}
										on:click={() => (confirmRollback = true)}
										data-changes-rollback-start
										>{busy === 'rollback' ? '启动中…' : rollback && rollback.status !== 'succeeded' ? '继续回滚' : '回滚这次发布'}</button
									>
									<span class="text-2xs text-gray-500">用新提交撤回改动，不改写历史</span>
								</div>
							{/if}
						</div>
					{/if}

					{#if !deploy && shipNodes.length && canShip}
						<div class="ship-pipe" data-deploy-plan>
							<PipelineStrip nodes={shipNodes} size="sm" label="推送部署会走的步骤" summary="never" />
						</div>
					{/if}
					{#if canShip}
						<div class="flex flex-wrap items-center gap-2 pt-0.5">
							<button
								type="button"
								class="tm-btn-primary !py-1.5 !text-xs"
								disabled={!!busy || !!deployProfile?.blocked}
								on:click={() => {
									if (deploy?.status === 'interrupted') {
										void startDeploy();
										return;
									}
									deployCleanup = deployProfile?.cleanup ?? true;
									deployReviewDefault = deployProfile?.codex_review ?? true;
									deployReview = deployReviewDefault;
									confirmDeploy = true;
								}}
								data-changes-deploy
								>{busy === 'deploy'
									? '启动中…'
									: deploy?.quota_hold ? '用原 Runner 立即重试' : deploy?.status === 'interrupted' ? '核对并恢复发布' : deploy?.status === 'failed'
										? '重试推送部署'
										: '一键推送部署'}</button
							>
							<span class="text-2xs text-gray-500"
								>{deploy?.quota_hold
									? '等恢复、换 Runner 或终止，在页面上方的额度卡片里选'
									: deploy?.status === 'failed' || deploy?.status === 'interrupted'
									? '重试会重新走一遍推送部署流程'
									: '按上面的步骤依次执行'}</span
							>
							{#if deployProfile?.blocked}
								<p
									class="w-full text-2xs text-amber-700 dark:text-amber-300"
									data-changes-deploy-blocked
								>
									{deployProfile.blocked}
								</p>
							{/if}
						</div>
					{/if}
				</div>
			{/if}

			{#if data.available}
				<div
					class="tm-num flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm"
					data-changes-stats
				>
					<span><b class="font-semibold">{files.length}</b> 个文件</span>
					<span class="text-emerald-700 dark:text-emerald-300">+{data.added ?? 0}</span>
					<span class="text-red-700 dark:text-red-300">−{data.removed ?? 0}</span>
					<span class="text-gray-500">{commits.length} 次提交</span>
					{#if data.base_moved}
						<span class="text-xs text-amber-700 dark:text-amber-300"
							>{project.base_branch} 之后又有 {data.base_moved} 个新提交</span
						>
					{/if}
				</div>
				{#if data.pending?.length}
					<p class="text-xs text-gray-500">
						还有 {data.pending.length} 个文件没提交{finished
							? '，合并或推送前会自动提交'
							: '（成员还在改）'}。
					</p>
				{/if}
				<div class="flex flex-wrap items-center gap-2">
					{#if !finished}
						<span class="text-xs text-gray-500"
							>成员还在干活；团队完成后可一键推送部署，或手动合并、推送。</span
						>
					{:else}
						{#if !merged && project.base_branch}
							<button
								type="button"
								class="tm-btn-ghost !py-1.5 !text-xs"
								disabled={!!busy || deployRunning || (!commits.length && !data.pending?.length)}
								on:click={() => (confirmMerge = true)}
								data-changes-merge
								>{busy === 'merge' ? '合并中…' : `合并到 ${project.base_branch}`}</button
							>
						{/if}
						{#if merged && project.base_branch && !pushedBase}
							<button
								type="button"
								class="tm-btn-ghost !py-1.5 !text-xs"
								disabled={!!busy || deployRunning}
								on:click={() => (confirmPushBase = true)}
								data-changes-push-base
								>{busy === 'push-base' ? '推送中…' : `推送 ${project.base_branch}`}</button
							>
						{/if}
						<button
							type="button"
							class="tm-btn-ghost !py-1.5 !text-xs"
							disabled={!!busy || deployRunning}
							on:click={pushBranch}
							data-changes-push-branch
							>{busy === 'push-branch'
								? '推送中…'
								: pushedBranch
									? '再次推送团队分支'
									: '推送团队分支'}</button
						>
						<button
							type="button"
							class="tm-btn-ghost !py-1.5 !text-xs !text-red-600 dark:!text-red-400"
							disabled={!!busy || deployRunning}
							on:click={() => (confirmDiscard = true)}
							data-changes-discard>放弃分支</button
						>
					{/if}
					<button
						type="button"
						class="tm-btn-ghost ml-auto !py-1.5 !text-xs"
						disabled={loading}
						data-changes-refresh
						on:click={() => load(true)}>{loading ? '刷新中…' : '刷新'}</button
					>
				</div>
			{/if}
		</section>

		{#if data.available && commits.length}
			<section>
				<div class="tm-eyebrow mb-2">提交</div>
				<ol class="flex flex-col gap-1.5" data-changes-commits>
					{#each commits as c (c.sha)}
						<li class="flex min-w-0 items-center gap-2 text-xsm">
							{#if c.task_key}
								<span
									class="tm-num shrink-0 rounded-md border px-1.5 text-2xs text-gray-500 tm-hairline"
									>{c.task_key}</span
								>
							{/if}
							<span
								class="min-w-0 flex-1 truncate text-gray-800 dark:text-gray-100"
								title={c.subject}>{c.subject.replace(/^\[[^\]]+\]\s*/, '')}</span
							>
							{#if c.member}<span class="shrink-0 text-xs text-gray-500">{c.member}</span>{/if}
							<span class="shrink-0 font-mono text-2xs text-gray-500">{c.sha.slice(0, 7)}</span>
							<span class="shrink-0 text-2xs text-gray-500">{timeAgo(c.at, $now)}</span>
						</li>
					{/each}
				</ol>
			</section>
		{/if}

		{#if data.available}
			{#if $playOn && $user?.id && files.length > 0}
				{#await import('$lib/components/orbit/ShipInspectBar.svelte') then { default: ShipInspectBar }}
					<ShipInspectBar
						{teamId}
						projectName={project?.name ?? ''}
						branch={project?.branch ?? ''}
						{files}
						owner={$user.id}
						onInspectFile={inspectFile}
						{onRework}
					/>
				{:catch}<!-- optional play layer -->{/await}
			{/if}
			<section>
				<div class="tm-eyebrow mb-2">改动的文件</div>
				{#if files.length === 0}
					<div class="text-sm text-gray-500">还没有改动。</div>
				{:else}
					<ul class="flex flex-col gap-1" data-changes-files>
						{#each files as f (f.path)}
							{@const row = open.get(f.path)}
							<li class="tm-card-quiet overflow-hidden">
								<button
									type="button"
									class="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-xsm"
									aria-expanded={!!row}
									on:click={() => toggle(f.path)}
									data-changes-file={f.path}
								>
									<span
										class="min-w-0 flex-1 truncate font-mono text-xs text-gray-800 dark:text-gray-100"
										>{f.path}</span
									>
									{#if f.binary}
										<span class="shrink-0 text-2xs text-gray-500">二进制</span>
									{:else}
										<span class="tm-num shrink-0 text-xs text-emerald-700 dark:text-emerald-300"
											>+{f.added}</span
										>
										<span class="tm-num shrink-0 text-xs text-red-700 dark:text-red-300"
											>−{f.removed}</span
										>
									{/if}
									{#if row?.request}<span class="tm-shimmer shrink-0 text-2xs">…</span
										>{/if}
								</button>
								{#if row?.error}
									<div class="px-3 py-1 text-xs text-amber-700 dark:text-amber-300" role="status">
										差异刷新失败：{row.error}
										<button class="underline" type="button" on:click={() => readDiff(f.path, true)}>重试</button>
									</div>
								{/if}
								{#if row?.newer !== undefined}
									<button type="button" class="px-3 py-1 text-xs text-sky-700 hover:underline dark:text-sky-300"
										data-changes-new-diff on:click={() => put(f.path, { ...row, text: row.newer, newer: undefined })}>
										有新修改，查看最新差异
									</button>
								{/if}
								{#if row?.text}
									<pre
										class="tm-scroll max-h-[28rem] overflow-auto border-t px-0 py-1 font-mono text-[11.5px] leading-[1.55] tm-hairline"
										data-changes-diff>{#each row.text.split('\n') as line}<div
												class="whitespace-pre px-3 {lineClass(line)}">{line ||
													' '}</div>{/each}</pre>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</section>
		{/if}
	{/if}
</div>

<ConfirmDialog
	bind:show={confirmDeploy}
	title="一键推送并部署？"
	confirmLabel="开始推送部署"
	on:confirm={startDeploy}
>
	<div class="flex flex-col gap-3 text-sm text-gray-500 dark:text-gray-400">
		<p>
			将按顺序执行：{deployReview ? `交付前独立审查（${auditWho}） → ` : ''}合并
			<span class="font-mono text-gray-700 dark:text-gray-200">{project?.branch}</span>
			到 <span class="font-mono text-gray-700 dark:text-gray-200">{project?.base_branch}</span> →
			推送 origin{deployProfile?.has_ci ? ' → 等待 GitHub CI 通过' : ''}{deployProfile?.has_command
				? ' → 自动拉取并更新部署'
				: ''}{deployProfile?.has_verify
				? ' → 核实线上状态'
				: ''}{deployCleanup ? ' → 清理团队分支与 worktree（结论保留）' : ''}。
		</p>
		<label
			class="inline-flex cursor-pointer select-none items-center gap-2 text-xs text-gray-700 dark:text-gray-200"
		>
			<input
				type="checkbox"
				class="size-3.5 rounded accent-sky-600"
				bind:checked={deployReview}
				data-deploy-review-checkbox
			/>
			<span>合并前先做交付前独立审查（{auditWho}）</span>
		</label>
		<label
			class="inline-flex cursor-pointer select-none items-center gap-2 text-xs text-gray-700 dark:text-gray-200"
		>
			<input
				type="checkbox"
				class="size-3.5 rounded accent-sky-600"
				bind:checked={deployCleanup}
				data-deploy-cleanup-checkbox
			/>
			<span>部署完成后自动清理团队分支与 worktree</span>
		</label>
	</div>
</ConfirmDialog>
<ConfirmDialog
	bind:show={confirmRollback}
	title="回滚这次发布？"
	message="在 {project?.base_branch} 上加一个撤回提交，把这个团队发布的改动去掉，然后推送{deployProfile?.has_ci
		? '、等 CI'
		: ''}{deployProfile?.has_command
		? '并重新部署'
		: ''}。发布之后别的提交会保留；如果它们改了同一处，会停下来告诉你，不会推送。"
	confirmLabel="开始回滚"
	on:confirm={startRollback}
/>
<ConfirmDialog
	bind:show={confirmMerge}
	title="合并到 {project?.base_branch}？"
	message="把团队分支 {project?.branch} 合并进 {project?.path} 的 {project?.base_branch}（能快进就快进，否则生成一个合并提交；有冲突会撤回并告诉你）。你的工作区必须没有未提交的改动。不会推送。"
	confirmLabel="合并"
	on:confirm={merge}
/>
<ConfirmDialog
	bind:show={confirmPushBase}
	title="推送 {project?.base_branch}？"
	message="把 {project?.path} 的 {project?.base_branch} 推送到 origin。如果这个仓库推送后会自动构建或部署（比如 HaloWebUI），推送就会触发它。"
	confirmLabel="推送"
	on:confirm={pushBase}
/>
<ConfirmDialog
	bind:show={confirmDiscard}
	title="放弃团队分支？"
	message="删除团队的 worktree 和分支 {project?.branch}（没合并、没推送的改动会丢失）。结论报告保留。"
	confirmLabel="放弃分支"
	on:confirm={discard}
/>

<style>
	/* 发布: a recessed bay inside the panel; its edge takes the run's state */
	.ship-panel {
		border-radius: 12px;
		border: 1px solid hsl(var(--tm-line));
		background: hsl(var(--sc-well, var(--tm-surface-2)) / 0.7);
	}
	.ship-panel[data-tone='running'] {
		border-color: hsl(var(--sc-hue) / 0.4);
	}
	.ship-panel[data-tone='failed'] {
		border-color: hsl(var(--tm-bad) / 0.4);
	}
	.undo {
		border-top: 1px dashed hsl(var(--tm-line-strong));
	}
	.ship-pipe {
		padding: 0.2rem 0.1rem 0;
	}
</style>
