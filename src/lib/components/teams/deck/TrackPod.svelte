<script lang="ts">
	import { createEventDispatcher } from 'svelte';

	import './deck.css';
	import './track.css';
	import TeamAvatar from '../TeamAvatar.svelte';
	import { avatarKind, type TaskState } from '../model';
	import EngineMark from './EngineMark.svelte';
	import { runLine, stepRunOf, switchesOf, switchLine } from './deck';
	import { podTone, podWord, type PodTone } from './track';

	/**
	 * 任务舱: one task on the mission track — its key and step, its state (lamp and word) and clock,
	 * its title, who runs it on what, and, only when there is something to say: the runner it was
	 * switched to, what it is doing now, how far against the usual time, what it needs from you,
	 * the tasks it waits on. The whole pod is the button that picks it (the log then shows only this
	 * task); 详情 opens its details; nothing needs a hover.
	 */
	export let task: {
		id: string;
		key: string;
		title: string;
		member: string;
		executor?: string | null;
		parents: string[];
		trail?: unknown;
		[k: string]: unknown;
	};
	export let state: TaskState | null | undefined = null;
	/** the member running it (its kind for the face; its settings for what the step is set to) */
	export let member: { name: string; role?: string; kind?: string; [k: string]: unknown } | null = null;
	/** the step (环节) it is: 「后端开发」 — none for 自由协作 */
	export let step = '';
	export let deps: { id: string; key: string; open: boolean }[] = [];
	export let clock: { kind: 'took' | 'running' | 'waits'; text: string } | null = null;
	/** what it is doing now (a running task) */
	export let now = '';
	export let progress: { ratio: number; over: boolean } | null = null;
	/** what it needs from you: a question, why it failed, a runner to pick */
	export let need: { kind: 'reply' | 'fail' | 'runner'; text: string } | null = null;
	export let selected = false;
	export let relation: 'self' | 'up' | 'down' | 'other' | null = null;
	export let flash = false;
	/** ambient motion allowed (fine pointer, wide, motion on, page visible) */
	export let motion = false;
	export let replay = false;

	const dispatch = createEventDispatcher<{
		select: string;
		inspect: string;
		jump: string;
		need: { id: string; kind: 'reply' | 'fail' | 'runner' };
		hover: string | null;
	}>();

	$: tone = podTone(task, state) as PodTone;
	$: word = podWord(task, state);
	$: run = stepRunOf(task, member);
	$: runText = run ? runLine(run.runner, run.model, run.effort) : '';
	$: moves = switchesOf(task).filter((s) => s.from !== s.to);
	$: moved = moves[moves.length - 1] ?? null;
	$: needLabel = need?.kind === 'reply' ? '去回复' : need?.kind === 'runner' ? '换执行器' : '处理';
	$: label = [
		`${task.key}${step ? ` ${step}` : ''}`,
		task.title,
		word,
		clock?.text ?? '',
		`${task.member}${run ? ` · ${runText}` : ''}`
	]
		.filter(Boolean)
		.join('，');
</script>

<article
	class="mt-pod"
	data-track-pod={task.id}
	data-track-key={task.key}
	data-tone={tone}
	data-selected={selected || undefined}
	data-related={relation && relation !== 'self' ? relation : undefined}
	data-flash={flash || undefined}
	on:pointerenter={() => dispatch('hover', task.id)}
	on:pointerleave={() => dispatch('hover', null)}
	on:focusin={() => dispatch('hover', task.id)}
	on:focusout={() => dispatch('hover', null)}
>
	<button
		type="button"
		class="mt-pod-hit"
		aria-pressed={selected}
		aria-label="{label}。{selected ? '再点一次取消筛选' : '只看这个任务的日志'}"
		on:click={() => dispatch('select', task.id)}
		data-track-pick={task.id}
	/>
	{#if motion && (tone === 'run' || tone === 'user') && !replay}<span class="mt-glint" aria-hidden="true" data-track-motion><i /></span>{/if}

	<div class="mt-pod-head">
		<span class="mt-pod-key"><b>{task.key}</b>{#if step}<i aria-hidden="true" />{step}{/if}</span>
		{#if relation === 'up' || relation === 'down'}<span class="mt-rel" aria-hidden="true">{relation === 'up' ? '上游' : '下游'}</span>{/if}
		<span class="mt-pod-state" data-track-state={tone}
			><i class="mt-lamp" aria-hidden="true" />{clock?.kind === 'waits' ? clock.text : word}</span
		>
		{#if clock && clock.kind !== 'waits'}<span class="mt-pod-clock" data-track-clock={clock.kind}>{clock.text}</span>{/if}
	</div>

	<div class="mt-pod-title" title={task.title}>{task.title}</div>

	<div class="mt-pod-crew">
		<TeamAvatar kind={avatarKind(member ?? { name: task.member })} size={18} />
		<span class="mt-who" title={member?.role ? `${task.member}（${member.role}）` : task.member}>{task.member}</span>
		{#if run}
			<EngineMark runner={run.runner} />
			<span class="mt-run" data-planned={run.planned || undefined} data-track-run title={run.planned ? `设定 ${runText}（还没运行）` : runText}
				>{runText}</span
			>
		{/if}
	</div>

	{#if moved}
		<div class="mt-switch" data-track-switch title={moved.reason || null}>
			<span>↪ {switchLine(moved)}</span>
			{#if moved.reason}<span class="mt-switch-why">{moved.reason}</span>{/if}
		</div>
	{/if}

	{#if now && tone === 'run'}
		<div class="mt-pod-now" data-track-now>
			<span class="mt-now-mark" aria-hidden="true">›</span><span class="mt-now-text">{now}</span><i
				class="sc-caret"
				aria-hidden="true"
			/>
		</div>
	{/if}
	{#if progress && tone === 'run'}
		<div class="mt-meter" data-over={progress.over || undefined} data-track-meter title={progress.over ? '比通常用时久' : '已用 / 通常用时'}>
			<i style="transform: scaleX({progress.ratio})" />
		</div>
	{/if}

	{#if need}
		<div class="mt-need" data-track-need={need.kind}>
			<p>{need.text}</p>
			{#if !replay}
				<button type="button" class="mt-need-btn" on:click={() => dispatch('need', { id: task.id, kind: need?.kind ?? 'fail' })}
					>{needLabel}</button
				>
			{/if}
		</div>
	{/if}

	<div class="mt-pod-foot">
		{#if deps.length}
			<span class="mt-deps" data-track-deps
				><span aria-hidden="true">←</span>{#each deps as d (d.id)}<button
						type="button"
						class="mt-chip"
						data-open={d.open || undefined}
						title="{d.open ? '还在等' : '已完成'}：{d.key}，点一下跳过去"
						aria-label="跳到前置任务 {d.key}"
						on:click={() => dispatch('jump', d.id)}
						data-track-dep={d.key}>{d.key}</button
					>{/each}</span
			>
		{/if}
		<button
			type="button"
			class="mt-more"
			aria-label="{task.key} 详情"
			on:click={() => dispatch('inspect', task.id)}
			data-track-inspect={task.id}
			>详情<svg class="size-3" viewBox="0 0 12 12" fill="none" aria-hidden="true"
				><path d="m4.5 3 3 3-3 3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg
			></button
		>
	</div>
</article>
