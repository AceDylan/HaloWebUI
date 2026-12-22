<script lang="ts">
	import { createEventDispatcher } from 'svelte';

	import type { GroupPart, TeamGroup } from '$lib/apis/team-groups';
	import EngineMark from '../deck/EngineMark.svelte';
	import PipelineStrip from '../deck/PipelineStrip.svelte';
	import { deployPipeline, uniqueEngines } from '../deck/deck';
	import { TONE_CHIP, TONE_DOT } from '../tones';
	import { namedBatches, partActions, PART_LABEL, PART_TONE, waitsFor } from './group';

	/**
	 * Every repository of the group: where it stands, what it waits for, its own team to open, and
	 * what can be done about it. In the order they can start, the same as the plan.
	 */
	export let group: TeamGroup;
	/** the key (or action) being carried out */
	export let busy = '';

	const dispatch = createEventDispatcher<{
		action: { key: string; action: 'retry' | 'skip' | 'rework'; text?: string };
	}>();

	let reworking = '';
	let text = '';
	let skipping = '';

	const ACTION_LABEL = { retry: '重新做一次', skip: '不做它了', rework: '让它再改' };

	$: rows = namedBatches(group.projects, (p) => p.state === 'skipped');
	const act = (part: GroupPart, action: 'retry' | 'skip' | 'rework') => {
		if (action === 'rework') {
			reworking = reworking === part.key ? '' : part.key;
			text = '';
			return;
		}
		// going on without it cannot be taken back: a second press
		if (action === 'skip' && skipping !== part.key) {
			skipping = part.key;
			return;
		}
		skipping = '';
		dispatch('action', { key: part.key, action });
	};
	const send = (key: string) => {
		dispatch('action', { key, action: 'rework', text: text.trim() });
		reworking = '';
	};
	const stepsOf = (part: GroupPart) => {
		const run = ['rolling_back', 'rollback_failed', 'rolled_back'].includes(part.state) ? part.rollback : part.deploy;
		return ['releasing', 'release_failed', 'rolling_back', 'rollback_failed'].includes(part.state) ? deployPipeline(run, null) : [];
	};
</script>

<ol class="gs" data-group-parts>
	{#each rows as batch (batch.name)}
		<li class="gs-batch">
			{#if rows.length > 1}<span class="gs-batch-name">{batch.name}</span>{/if}
			<ul class="gs-cards">
				{#each batch.parts as part (part.key)}
					{@const tone = PART_TONE[part.state]}
					{@const waits = waitsFor(part, group.projects)}
					{@const steps = stepsOf(part)}
					{@const total = part.progress?.total ?? 0}
					<li class="gs-card" data-tone={tone} data-group-part={part.key} data-part-state={part.state}>
						<div class="gs-row">
							<span class="gs-name" title={part.path}>{part.name}</span>
							<span
								class="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-[3px] text-2xs font-medium leading-none ring-1 ring-inset {TONE_CHIP[
									tone
								]}"
								><span class="size-1.5 rounded-full {TONE_DOT[tone]}" aria-hidden="true" />{PART_LABEL[part.state]}{part.state === 'ready' &&
								part.unchanged
									? '，没有改动'
									: ''}</span
							>
							{#if total && !['skipped', 'waiting'].includes(part.state)}<span class="gs-dim tm-num">{part.progress?.done ?? 0}/{total}</span>{/if}
							{#if part.team?.executors?.length}
								<span class="gs-engines" aria-hidden="true"
									>{#each uniqueEngines(part.team.executors) as r (r)}<EngineMark runner={r} />{/each}</span
								>
							{/if}
						</div>
						<p class="gs-goal" title={part.goal}>{part.state === 'skipped' ? part.note || part.reason || part.goal : part.goal}</p>
						{#if waits.length}
							<p class="gs-dim">等 {waits.join('、')} 做完再开始</p>
						{:else if part.state === 'waiting' && group.status === 'running'}
							<p class="gs-dim">{group.paused ? '整个协作已暂停' : '前面的仓库腾出位置就开始'}</p>
						{:else if part.note && part.state !== 'skipped'}
							<p class="gs-note" data-tone={tone} data-part-note>{part.note}</p>
						{/if}
						{#if steps.length}<div data-part-steps><PipelineStrip nodes={steps} size="sm" label="{part.name} 的发布步骤" /></div>{/if}
						<div class="gs-row gs-acts">
							{#if part.team_id && part.team}
								<a class="gs-open" href="/teams/{part.team_id}" data-part-open>打开它的协作</a>
							{/if}
							{#each partActions(group, part) as action}
								<button
									type="button"
									class="tm-btn-ghost !px-2.5 !py-1 !text-xs"
									aria-expanded={action === 'rework' ? reworking === part.key : undefined}
									disabled={!!busy}
									on:click={() => act(part, action)}
									data-part-action={action}
									>{busy === `${part.key}:${action}`
										? '处理中…'
										: action === 'skip' && skipping === part.key
											? '再按一次：不做它，继续其他的'
											: ACTION_LABEL[action]}</button
								>
							{/each}
						</div>
						{#if reworking === part.key}
							<div class="gs-rework">
								<label class="sr-only" for="rework-{part.key}">要 {part.name} 改什么</label>
								<textarea
									id="rework-{part.key}"
									rows="3"
									maxlength="2000"
									bind:value={text}
									placeholder="写清哪里不对、应该怎样"
									data-part-rework-text
								/>
								<button
									type="button"
									class="tm-btn-primary !py-1.5 !text-xs"
									disabled={!text.trim() || !!busy}
									on:click={() => send(part.key)}
									data-part-rework-send>交给它的负责人</button
								>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
		</li>
	{/each}
</ol>

<style>
	.gs {
		display: flex;
		flex-direction: column;
		gap: 0.8rem;
		font-size: 0.8125rem;
		line-height: 1.55;
		color: hsl(var(--tm-ink));
	}
	.gs-batch {
		display: grid;
		gap: 0.4rem;
	}
	.gs-batch-name {
		font-size: 0.75rem;
		font-weight: 600;
		color: hsl(var(--tm-muted));
	}
	.gs-cards {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 19rem), 1fr));
		gap: 0.6rem;
	}
	.gs-card {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		min-width: 0;
		padding: 0.75rem 0.9rem;
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 0.9rem;
		background: hsl(var(--tm-surface));
	}
	.gs-card[data-tone='user'] {
		border-color: hsl(var(--tm-violet) / 0.45);
	}
	.gs-card[data-tone='quota'] {
		border-color: hsl(25 95% 48% / 0.45);
	}
	.gs-card[data-tone='fail'] {
		border-color: hsl(var(--tm-bad) / 0.45);
	}
	.gs-card[data-part-state='skipped'] {
		border-style: dashed;
		background: transparent;
	}
	.gs-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35rem 0.55rem;
	}
	.gs-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		font-weight: 650;
	}
	.gs-engines {
		display: inline-flex;
		gap: 0.25rem;
		margin-left: auto;
	}
	.gs-goal {
		display: -webkit-box;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		overflow-wrap: anywhere;
		color: hsl(var(--tm-ink) / 0.82);
	}
	.gs-dim,
	.gs-note {
		font-size: 0.75rem;
		color: hsl(var(--tm-muted));
		overflow-wrap: anywhere;
	}
	.gs-note[data-tone='fail'] {
		color: hsl(var(--tm-bad));
	}
	.gs-note[data-tone='user'],
	.gs-note[data-tone='quota'] {
		color: hsl(var(--tm-ink));
	}
	.gs-acts {
		margin-top: auto;
		padding-top: 0.15rem;
	}
	.gs-open {
		margin-right: auto;
		padding: 0.25rem 0;
		font-size: 0.75rem;
		font-weight: 500;
		color: hsl(var(--tm-accent));
	}
	.gs-open:hover {
		text-decoration: underline;
	}
	.gs-rework {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.4rem;
	}
	.gs-rework textarea {
		width: 100%;
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 0.7rem;
		padding: 0.45rem 0.6rem;
		font-size: 0.8125rem;
		background: hsl(var(--tm-surface));
		outline: none;
		resize: vertical;
	}
	.gs-rework textarea:focus-visible {
		border-color: hsl(var(--tm-accent) / 0.6);
	}
</style>
