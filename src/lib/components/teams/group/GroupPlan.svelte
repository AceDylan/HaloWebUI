<script lang="ts">
	import { createEventDispatcher } from 'svelte';

	import type { GroupPlanProject, TeamGroup } from '$lib/apis/team-groups';
	import {
		acceptanceLines,
		blockedReleases,
		draftOf,
		MAX_PARALLEL,
		namedBatches,
		planProblem,
		releaseText,
		wouldLoop,
		type PlanDraft
	} from './group';

	/**
	 * The one plan over all repositories: what each does, who waits for whom, what they agree on and
	 * what is checked together. Read, changed and approved here; nothing starts before 批准.
	 * `locked`: approved already, shown as the record of what was agreed.
	 */
	export let group: TeamGroup;
	export let busy = '';
	export let locked = false;

	const dispatch = createEventDispatcher<{
		save: {
			revision: number;
			contract: string;
			acceptance: string[];
			projects: Pick<GroupPlanProject, 'key' | 'path' | 'goal' | 'depends_on' | 'skip' | 'reason' | 'files'>[];
			max_parallel: number;
			auto_release: boolean;
		};
		approve: void;
		replan: string;
		cancel: void;
	}>();

	let editing = false;
	let draft: PlanDraft = draftOf(group);
	let from = group.revision;
	let feedback = '';
	let asking = false;

	// a save (or a new plan) comes back with a new revision: the form is done
	$: if (group.revision !== from) {
		from = group.revision;
		editing = false;
		asking = false;
		feedback = '';
	}
	$: plan = group.plan;
	$: rows = namedBatches(plan?.projects ?? [], (p) => !!p.skip);
	$: left = new Set((plan?.projects ?? []).filter((p) => p.skip).map((p) => p.key));
	$: blocked = blockedReleases(plan?.projects ?? []);
	$: problem = editing ? planProblem(draft) : '';

	const edit = () => {
		draft = draftOf(group);
		editing = true;
		asking = false;
	};
	const depend = (key: string, dep: string) => {
		draft.projects = draft.projects.map((p) =>
			p.key !== key
				? p
				: { ...p, depends_on: p.depends_on.includes(dep) ? p.depends_on.filter((d) => d !== dep) : [...p.depends_on, dep] }
		);
	};
	$: files = group.files ?? [];
	const give = (key: string, file: string) => {
		draft.projects = draft.projects.map((p) =>
			p.key !== key ? p : { ...p, files: p.files.includes(file) ? p.files.filter((f) => f !== file) : [...p.files, file] }
		);
	};
	const save = () =>
		dispatch('save', {
			revision: from,
			contract: draft.contract.trim(),
			acceptance: acceptanceLines(draft.acceptance),
			projects: draft.projects.map(({ key, path, goal, depends_on, skip, reason, files: given }) => ({
				key, path, goal: goal.trim(), depends_on, skip, reason, ...(files.length ? { files: given } : {})
			})),
			max_parallel: draft.max_parallel,
			auto_release: draft.auto_release
		});
</script>

{#if plan}
	<section class="pl" data-group-plan>
		{#if plan.summary && !locked}<p class="pl-summary">{plan.summary}</p>{/if}

		{#if editing}
			<div class="pl-edit" data-group-plan-edit>
				{#each draft.projects as p (p.key)}
					<fieldset class="pl-card" data-skip={p.skip || undefined}>
						<legend class="sr-only">{p.name}</legend>
						<div class="pl-row">
							<span class="pl-name">{p.name}</span>
							<label class="pl-check ml-auto"
								><input type="checkbox" bind:checked={p.skip} data-plan-skip={p.key} /><span>这次不改它</span></label
							>
						</div>
						{#if !p.skip}
							<label class="pl-label" for="goal-{p.key}">要做什么</label>
							<textarea
								id="goal-{p.key}"
								class="pl-input tm-scroll"
								rows="4"
								maxlength="3000"
								bind:value={p.goal}
								data-plan-goal={p.key}
							/>
							<div class="pl-deps" role="group" aria-label="{p.name} 要等谁先做完">
								<span class="pl-dim">等谁先做完</span>
								{#each draft.projects.filter((o) => o.key !== p.key && !o.skip) as other (other.key)}
									{@const on = p.depends_on.includes(other.key)}
									{@const loop = !on && wouldLoop(draft.projects, p.key, other.key)}
									<button
										type="button"
										class="pl-chip"
										aria-pressed={on}
										disabled={loop}
										title={loop ? `${other.name} 已经在等 ${p.name}，不能互相等` : undefined}
										on:click={() => depend(p.key, other.key)}
										data-plan-dep="{p.key}:{other.key}">{other.name}</button
									>
								{/each}
							</div>
							{#if files.length}
								<div class="pl-deps" role="group" aria-label="{p.name} 用哪些附件">
									<span class="pl-dim">用哪些附件</span>
									{#each files as file (file)}
										<button
											type="button"
											class="pl-chip"
											aria-pressed={p.files.includes(file)}
											on:click={() => give(p.key, file)}
											data-plan-file="{p.key}:{file}">{file}</button
										>
									{/each}
								</div>
							{/if}
						{/if}
					</fieldset>
				{/each}
				<label class="pl-label" for="group-contract">跨项目约定（接口、字段、错误码、上线先后）</label>
				<textarea id="group-contract" class="pl-input tm-scroll" rows="6" maxlength="4000" bind:value={draft.contract} data-plan-contract />
				<label class="pl-label" for="group-acceptance">联合验收要核对什么，一行一条</label>
				<textarea id="group-acceptance" class="pl-input tm-scroll" rows="4" bind:value={draft.acceptance} data-plan-acceptance />
				<div class="pl-row">
					<label class="pl-check"
						><span>同时进行</span>
						<select bind:value={draft.max_parallel}>
							{#each Array.from({ length: MAX_PARALLEL }, (_, i) => i + 1) as n}<option value={n}>{n} 个仓库</option>{/each}
						</select></label
					>
					<label class="pl-check"
						><input type="checkbox" bind:checked={draft.auto_release} data-plan-auto-release /><span>联合验收通过后自动发布</span></label
					>
				</div>
				<div class="pl-row">
					<button type="button" class="tm-btn-primary !py-1.5 !text-xs" disabled={!!busy || !!problem} on:click={save} data-plan-save
						>{busy === 'save' ? '保存中…' : '保存计划'}</button
					>
					<button type="button" class="tm-btn-ghost !text-xs" disabled={!!busy} on:click={() => (editing = false)}>不改了</button>
					{#if problem}<span class="pl-warn" role="status" data-plan-problem>{problem}</span>{/if}
				</div>
			</div>
		{:else}
			{#if !locked}
				<ol class="pl-batches">
					{#each rows as batch (batch.name)}
						<li class="pl-batch">
							<span class="pl-batch-name">{batch.name}</span>
							<ul class="pl-cards">
								{#each batch.parts as p (p.key)}
									<li class="pl-card" data-skip={p.skip || undefined} data-plan-project={p.key}>
										<div class="pl-row">
											<span class="pl-name" title={p.path}>{p.name || p.key}</span>
											{#if p.skip}<span class="pl-tag">这次不改</span>{/if}
											{#each p.skip ? [] : p.depends_on.filter((d) => !left.has(d)) as dep}<span class="pl-tag">等 {dep}</span>{/each}
										</div>
										<p class="pl-goal">{p.skip ? p.reason || '不用改' : p.goal}</p>
										{#if !p.skip}
											{#if p.files?.length}<p class="pl-dim" data-plan-files={p.key}>附件：{p.files.join('、')}</p>{/if}
											<p class="pl-dim">发布：{releaseText(p.deploy_profile) || '合并并推送'}</p>
											{#if p.dirty}<p class="pl-warn">这个仓库的主工作区现在有没提交的改动，发布前要先处理好。</p>{/if}
										{/if}
									</li>
								{/each}
							</ul>
						</li>
					{/each}
				</ol>
			{/if}
			{#if plan.contract}
				<div>
					<h3 class="pl-label">跨项目约定</h3>
					<p class="pl-contract" data-group-contract>{plan.contract}</p>
				</div>
			{/if}
			{#if plan.acceptance?.length}
				<div>
					<h3 class="pl-label">联合验收核对</h3>
					<ol class="pl-checks">
						{#each plan.acceptance as line}<li>{line}</li>{/each}
					</ol>
				</div>
			{/if}
			{#if !locked}
				<p class="pl-dim" data-group-plan-settings>
					最多同时进行 {group.settings.max_parallel} 个仓库 · 联合验收通过后{group.settings.auto_release ? '自动发布' : '等你决定发布'}{left.size
						? ` · ${left.size} 个仓库这次不改`
						: ''}
				</p>
				{#if blocked.length}
					<p class="pl-warn" data-group-blocked>
						{blocked.map((b) => `${b.key}：${b.why}`).join('；')}{group.settings.auto_release ? '。要批准的话先关掉自动发布。' : '。可以先做，发布时会停在它那里。'}
					</p>
				{/if}
				<div class="pl-row">
					<button
						type="button"
						class="tm-btn-primary"
						disabled={!!busy || (blocked.length > 0 && !!group.settings.auto_release)}
						on:click={() => dispatch('approve')}
						data-group-approve>{busy === 'approve' ? '正在开始…' : '批准并开始'}</button
					>
					<button type="button" class="tm-btn-ghost" disabled={!!busy} on:click={edit} data-group-edit>自己改计划</button>
					<button type="button" class="tm-btn-ghost" disabled={!!busy} aria-expanded={asking} on:click={() => (asking = !asking)} data-group-ask
						>让负责人改</button
					>
					<button type="button" class="tm-btn-ghost ml-auto" disabled={!!busy} on:click={() => dispatch('cancel')} data-group-cancel>取消</button>
				</div>
				{#if asking}
					<div class="pl-ask">
						<label class="pl-label" for="group-feedback">要怎么改</label>
						<textarea
							id="group-feedback"
							class="pl-input"
							rows="3"
							maxlength="2000"
							bind:value={feedback}
							placeholder="例如：监控先不改；网页等接口做完再开始"
							data-group-feedback
						/>
						<button
							type="button"
							class="tm-btn-primary !py-1.5 !text-xs"
							disabled={!!busy || !feedback.trim()}
							on:click={() => dispatch('replan', feedback.trim())}
							data-group-replan>{busy === 'replan' ? '提交中…' : '重新做计划'}</button
						>
					</div>
				{/if}
			{/if}
		{/if}
	</section>
{/if}

<style>
	.pl,
	.pl-edit,
	.pl-ask {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		min-width: 0;
		font-size: 0.8125rem;
		line-height: 1.6;
		color: hsl(var(--tm-ink));
	}
	.pl-ask {
		align-items: flex-start;
		gap: 0.4rem;
	}
	.pl-summary,
	.pl-goal,
	.pl-contract {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.pl-batches {
		display: flex;
		flex-direction: column;
		gap: 0.7rem;
	}
	.pl-batch {
		display: grid;
		gap: 0.4rem;
	}
	.pl-batch-name,
	.pl-label {
		font-size: 0.75rem;
		font-weight: 600;
		color: hsl(var(--tm-muted));
	}
	.pl-cards {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr));
		gap: 0.6rem;
	}
	.pl-card {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		min-width: 0;
		padding: 0.7rem 0.85rem;
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 0.85rem;
		background: hsl(var(--tm-surface));
	}
	.pl-card[data-skip] {
		border-style: dashed;
		background: transparent;
		color: hsl(var(--tm-muted));
	}
	.pl-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem 0.6rem;
	}
	.pl-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		font-weight: 650;
	}
	.pl-tag {
		border-radius: 999px;
		padding: 0.05rem 0.5rem;
		font-size: 0.6875rem;
		color: hsl(var(--tm-muted));
		background: hsl(var(--tm-line));
	}
	.pl-dim {
		font-size: 0.75rem;
		color: hsl(var(--tm-muted));
	}
	.pl-warn {
		font-size: 0.75rem;
		color: hsl(30 90% 34%);
	}
	:global(.dark) .pl-warn {
		color: hsl(var(--tm-warn));
	}
	.pl-contract {
		margin-top: 0.25rem;
		padding: 0.65rem 0.8rem;
		border-radius: 0.75rem;
		background: hsl(var(--tm-surface-2));
		border: 1px solid hsl(var(--tm-line));
	}
	.pl-checks {
		margin-top: 0.25rem;
		padding-left: 1.2rem;
		list-style: decimal;
	}
	.pl-input {
		width: 100%;
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 0.75rem;
		padding: 0.5rem 0.65rem;
		background: hsl(var(--tm-surface));
		outline: none;
		resize: vertical;
	}
	.pl-input:focus-visible {
		border-color: hsl(var(--tm-accent) / 0.6);
	}
	.pl-deps {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35rem;
	}
	.pl-chip {
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 999px;
		padding: 0.15rem 0.6rem;
		font-size: 0.75rem;
	}
	.pl-chip[aria-pressed='true'] {
		border-color: hsl(var(--tm-accent) / 0.45);
		color: hsl(var(--tm-accent));
		background: hsl(var(--tm-accent) / 0.08);
	}
	.pl-chip:disabled {
		opacity: 0.45;
	}
	.pl-check {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		font-size: 0.75rem;
	}
	.pl-check select {
		width: auto;
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 0.6rem;
		padding: 0.2rem 1.6rem 0.2rem 0.55rem;
		font-size: 0.75rem;
		background-color: hsl(var(--tm-surface));
	}
</style>
