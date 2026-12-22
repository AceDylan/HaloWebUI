<script lang="ts">
	import { createEventDispatcher, onDestroy } from 'svelte';
	import { toast } from 'svelte-sonner';

	import {
		decideQuota,
		getQuotaRunners,
		type QuotaAction,
		type QuotaDecision,
		type QuotaDecisionResult,
		type QuotaHold,
		type QuotaRunner
	} from '$lib/apis/teams';
	import { now, timeAgo } from './clock';
	import EngineMark from './deck/EngineMark.svelte';
	import {
		beijing,
		causeOf,
		choicesFor,
		firstChoice,
		holdKey,
		holdName,
		holdRunner,
		isRelease,
		nextCheckOf,
		outcomeOf,
		progressText,
		recheckLabel,
		RECHECK_CHOICES,
		resetOf,
		runnerChoices,
		timeLeft,
		viaLabel
	} from './quota';

	/**
	 * One decision about a spent quota: a task (or a release) that stopped, or several that one
	 * account stopped. It says why, when the quota is back, what was done and what was left, and
	 * offers the choices the user has: wait and go on by itself, try again now, another runner
	 * takes over, stay paused, end it. Nothing here goes on by itself before a choice; a choice
	 * made elsewhere (Telegram, QQ, another page) comes back as a message and the new state.
	 */
	export let holds: QuotaHold[] = [];
	/** the team of holds that do not say theirs */
	export let teamId = '';
	export let project = '';
	export let compact = false;

	const dispatch = createEventDispatcher<{ changed: void }>();

	const modelsId = `quota-models-${Math.random().toString(36).slice(2, 9)}`;
	let busy: QuotaAction | '' = '';
	let picking = false;
	let runners: QuotaRunner[] = [];
	let runnersState: '' | 'loading' | 'ready' | 'error' = '';
	let runnersError = '';
	let target = '';
	let model = '';
	let scope: 'task' | 'round' = 'task';
	let minutes = 0;
	let ending = false;
	let endTimer: ReturnType<typeof setTimeout> | null = null;

	$: first = holds[0];
	$: state = first?.state ?? 'ask';
	$: several = holds.length > 1;
	$: release = holds.some(isRelease);
	$: reset = resetOf(holds);
	$: left = timeLeft(reset, $now);
	$: next = nextCheckOf(holds);
	$: every = minutes || first?.check_minutes || 30;
	$: choices = choicesFor(state);
	$: rows = runnerChoices(runners, holds);
	$: chosen = rows.find((r) => r.name === target);
	$: needsModel = !!chosen?.current;
	$: progress = first && !several ? progressText(first) : { done: '', open: '' };
	$: saved = holds.some((h) => h.saved);
	// 「你在 Telegram 选了」, 「你在网页选了」
	$: via = viaLabel(first?.decided_via).replace(/^[A-Za-z]+$/, ' $& ');
	$: title =
		state === 'waiting'
			? '额度受限，等待恢复'
			: state === 'paused'
				? '额度受限，保持暂停'
				: release && !several
					? '发布因额度受限暂停，等待你的决定'
					: '额度受限，等待你的决定';

	const LABEL: Record<QuotaAction, string> = {
		wait: '等待额度恢复后自动继续',
		retry: '使用原 Runner 立即重试',
		switch: '指定其他 Runner 接手',
		keep: '保持暂停，稍后决定',
		terminate: '终止任务'
	};
	$: labelOf = (a: QuotaAction): string =>
		a === 'wait' && !reset
			? '定期检查，恢复后自动继续'
			: a === 'keep' && state === 'waiting'
				? '取消等待，保持暂停'
				: a === 'terminate'
					? ending
						? '再点一次，确认终止'
						: release && !several
							? '终止这次发布'
							: LABEL.terminate
					: LABEL[a];
	$: hintOf = (a: QuotaAction): string =>
		({
			wait: `${reset ? `约 ${beijing(reset, $now)} 重新检查额度，确认恢复后` : `${recheckLabel(every)}看一次额度，恢复后`}${release || holds.every((h) => h.session) ? '由原 Runner 接着原会话做' : '由原 Runner 接着做'}`,
			retry: '马上再试一次；额度没回来会重新停在这里',
			switch: '看看谁的额度还够，带着交接摘要接手',
			keep: '额度恢复了也不会自己继续',
			terminate: '已有成果和改动记录都保留，不清理分支'
		})[a];

	const send = async (action: QuotaAction, extra: Partial<QuotaDecision> = {}) => {
		if (busy || !holds.length) return;
		busy = action;
		const byTeam = new Map<string, { task_id: string; hold_id: string }[]>();
		for (const h of holds) {
			const team = h.team_id || teamId;
			byTeam.set(team, [...(byTeam.get(team) ?? []), { task_id: h.task_id, hold_id: h.id }]);
		}
		const results: QuotaDecisionResult['results'] = [];
		const failures: string[] = [];
		for (const [team, items] of byTeam) {
			try {
				results.push(
					...(await decideQuota(localStorage.token, team, { action, holds: items, ...extra })).results
				);
			} catch (error) {
				failures.push(`${(error as Error)?.message ?? error}`);
			}
		}
		const out = outcomeOf(results, failures);
		if (out.ok) {
			toast.success(out.text);
			picking = false;
		} else toast.error(out.text);
		busy = '';
		dispatch('changed');
	};

	const loadRunners = async (refresh = false) => {
		if (runnersState === 'loading') return;
		runnersState = 'loading';
		try {
			runners = (await getQuotaRunners(localStorage.token, refresh)).runners;
			runnersState = 'ready';
			if (!target || rows.find((r) => r.name === target)?.why) target = firstChoice(runnerChoices(runners, holds));
		} catch (error) {
			runnersError = `${(error as Error)?.message ?? error}`;
			runnersState = 'error';
		}
	};

	const press = (action: QuotaAction) => {
		if (action === 'switch') {
			picking = !picking;
			if (picking && runnersState !== 'ready') void loadRunners();
			return;
		}
		if (action === 'terminate' && !ending) {
			// two presses: a stray tap must not end the work
			ending = true;
			if (endTimer) clearTimeout(endTimer);
			endTimer = setTimeout(() => (ending = false), 5000);
			return;
		}
		ending = false;
		void send(action, action === 'wait' ? { check_minutes: every } : {});
	};
	const handOver = () => {
		const name = model.trim();
		if (!target || (needsModel && !name)) return;
		void send('switch', { runner: target, scope, ...(name ? { model: name } : {}) });
	};
	/** another interval for a wait that is already on */
	const recheck = (value: number) => {
		minutes = value;
		if (state === 'waiting') void send('wait', { check_minutes: value });
	};

	onDestroy(() => {
		if (endTimer) clearTimeout(endTimer);
	});

	const LIGHT = { green: '可用', red: '额度耗尽', grey: '不可用', white: '额度未知' };
</script>

{#if first}
	<section
		class="qc"
		data-state={state}
		data-compact={compact || undefined}
		aria-label={title}
		data-quota-card={first.group}
		data-quota-state={state}
	>
		<header class="qc-head">
			<svg class="qc-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<circle cx="8" cy="8" r="6.6" stroke="currentColor" stroke-width="1.4" />
				{#if state === 'waiting'}
					<path d="M8 4.6V8l2.2 1.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
				{:else}
					<path d="M6.4 5.7v4.6M9.6 5.7v4.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
				{/if}
			</svg>
			<h3 class="qc-title">{title}</h3>
			{#if several}<span class="qc-count tm-num">{holds.length} 个任务</span>{/if}
			<slot name="aside" />
		</header>

		<dl class="qc-facts">
			{#if project || first.project}
				<div><dt>项目</dt><dd>{several ? [...new Set(holds.map((h) => h.project || project).filter(Boolean))].join('、') : first.project || project}</dd></div>
			{/if}
			<div class:qc-wide={!(project || first.project)}>
				<dt>执行器</dt>
				<dd class="qc-runner"><EngineMark runner={first.runner} /> {holdRunner(first)}</dd>
			</div>
			{#if !several}
				<div class="qc-wide">
					<dt>{release ? '环节' : '任务'}</dt>
					<dd>{holdName(first)}{first.member && !release ? `（${first.member}）` : ''}{first.team_title ? ` · ${first.team_title}` : ''}</dd>
				</div>
			{/if}
			<div><dt>原因</dt><dd>{causeOf(first)}</dd></div>
			<div>
				<dt>预计恢复</dt>
				<dd data-quota-reset>
					{#if reset && left}
						北京时间 {beijing(reset, $now)}，剩余 <b class="tm-num">{left}</b>
					{:else if reset}
						北京时间 {beijing(reset, $now)}，应该已经恢复{state === 'waiting' ? '，正在确认' : ''}
					{:else}
						恢复时间未知
					{/if}
				</dd>
			</div>
		</dl>

		{#if several}
			<ul class="qc-tasks" aria-label="受影响的任务">
				{#each holds as hold (holdKey(hold))}
					<li data-quota-task={hold.task_id}>
						<span class="qc-task-name">{holdName(hold)}</span>
						<span class="qc-task-who">{[hold.member, hold.team_title, hold.project].filter(Boolean).join(' · ')}</span>
					</li>
				{/each}
			</ul>
		{/if}

		{#if progress.done || progress.open}
			<p class="qc-line" data-quota-progress>
				{#if progress.done}已完成：{progress.done}。{/if}{#if progress.open}还没做完：{progress.open}。{/if}
			</p>
		{/if}
		<p class="qc-line qc-dim">
			工作区和已有改动都保留着{saved ? '，没提交的部分已存成一次提交' : ''}。
			{#if state === 'waiting'}
				{via ? `你在${via}选了等待，` : ''}到时先重新检查额度，确认恢复才继续{next && !left
					? `；下次检查 ${beijing(next, $now)}`
					: ''}。
			{:else if state === 'paused'}
				{first.decided_at ? `${timeAgo(first.decided_at, $now)}选了保持暂停，` : ''}额度恢复了也不会自己继续。
			{:else}
				你没选之前会一直停在这里。
			{/if}
			{#if first.note}{first.note}。{/if}
		</p>

		{#if !reset || (state === 'waiting' && !left)}
			<div class="qc-every" role="radiogroup" aria-label="多久检查一次额度">
				<span class="qc-every-k">检查间隔</span>
				{#each RECHECK_CHOICES as value}
					<button
						type="button"
						class="qc-chip"
						role="radio"
						aria-checked={every === value}
						disabled={!!busy}
						on:click={() => recheck(value)}
						data-quota-every={value}>{recheckLabel(value)}</button
					>
				{/each}
			</div>
		{/if}

		<div class="qc-choices" data-count={choices.length} role="group" aria-label="选择下一步">
			{#each choices as action (action)}
				<button
					type="button"
					class="qc-choice"
					data-quota-action={action}
					data-lead={action === 'wait' || undefined}
					data-end={action === 'terminate' || undefined}
					data-danger={(action === 'terminate' && ending) || undefined}
					aria-expanded={action === 'switch' ? picking : undefined}
					disabled={!!busy}
					on:click={() => press(action)}
				>
					<span class="qc-choice-t">{busy === action ? '处理中…' : labelOf(action)}</span>
					{#if !compact || action === 'wait' || (action === 'terminate' && ending)}
						<span class="qc-choice-h">{hintOf(action)}</span>
					{/if}
				</button>
			{/each}
		</div>

		{#if picking}
			<div class="qc-pick" data-quota-picker>
				<div class="qc-pick-head">
					<span>谁来接手</span>
					<button
						type="button"
						class="tm-btn-ghost !px-2 !py-1 !text-2xs"
						disabled={runnersState === 'loading'}
						on:click={() => loadRunners(true)}
						data-quota-refresh>{runnersState === 'loading' ? '正在查额度…' : '重新查额度'}</button
					>
				</div>
				{#if runnersState === 'error'}
					<p class="qc-line qc-bad" role="alert">读不到执行器：{runnersError}</p>
				{:else if !rows.length}
					<div class="sc-well h-16 animate-pulse" aria-busy="true" />
				{/if}
				{#if rows.length}
					<ul class="qc-runners" role="radiogroup" aria-label="可以接手的执行器">
						{#each rows as r (r.name)}
							<li>
								<label class="qc-row" data-off={!!r.why || undefined} data-quota-runner={r.name}>
									<input type="radio" bind:group={target} value={r.name} disabled={!!r.why || !!busy} />
									<i class="qc-light" data-light={r.light} title={LIGHT[r.light]} aria-hidden="true" />
									<span class="qc-row-name">{r.label || r.name}</span>
									{#if r.rank}<span class="qc-tag">备用 {r.rank}</span>{/if}
									<span class="qc-row-text"
										>{r.current && !r.why ? '换一个模型继续' : r.current ? `${r.text}，${r.why}` : r.text}</span
									>
								</label>
							</li>
						{/each}
					</ul>
					{#if needsModel}
						<label class="qc-model">
							<span>换成哪个模型</span>
							<input
								type="text"
								bind:value={model}
								maxlength="120"
								autocomplete="off"
								spellcheck="false"
								placeholder="模型 ID"
								list={chosen?.models?.length ? modelsId : undefined}
								data-quota-model
							/>
							{#if chosen?.models?.length}
								<datalist id={modelsId}>
									{#each chosen.models as m (m.id)}<option value={m.id}>{m.name || m.id}</option>{/each}
								</datalist>
							{/if}
						</label>
					{/if}
					<div class="qc-scope" role="radiogroup" aria-label="换人范围">
						<label
							><input type="radio" bind:group={scope} value="task" disabled={!!busy} />
							<span>仅本次任务换人</span></label
						>
						<label
							><input type="radio" bind:group={scope} value="round" disabled={!!busy} />
							<span>本轮后续使用 {holdRunner(first)} 的任务一起替换</span></label
						>
					</div>
					<div class="qc-go">
						<button
							type="button"
							class="tm-btn-primary !px-3 !py-1.5 !text-xs"
							disabled={!!busy || !target || (needsModel && !model.trim())}
							on:click={handOver}
							data-quota-handover
							>{busy === 'switch' ? '交接中…' : chosen ? `交给 ${chosen.label || chosen.name}` : '先选一个'}</button
						>
						<span class="qc-dim">会先写好交接摘要；接手后先看现场，不重做做完的部分。</span>
					</div>
				{/if}
			</div>
		{/if}
	</section>
{/if}

<style>
	.qc {
		--qc-hue: var(--tm-violet);
		display: flex;
		flex-direction: column;
		gap: 0.7rem;
		min-width: 0;
		padding: 0.9rem 1rem 1rem;
		border: 1px solid hsl(var(--qc-hue) / 0.42);
		border-radius: 1rem;
		background:
			linear-gradient(180deg, hsl(var(--qc-hue) / 0.09), transparent 7rem),
			hsl(var(--tm-surface));
		color: hsl(var(--tm-ink));
		font-size: 0.8125rem;
		line-height: 1.55;
		container-type: inline-size;
	}
	.qc[data-state='waiting'] {
		--qc-hue: 25 95% 48%;
	}
	.qc[data-state='paused'] {
		--qc-hue: var(--tm-done);
	}
	.qc[data-compact] {
		padding: 0.7rem 0.8rem 0.8rem;
		gap: 0.55rem;
		border-radius: 0.8rem;
		font-size: 0.75rem;
	}
	.qc-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.45rem;
	}
	.qc-icon {
		width: 1.1rem;
		height: 1.1rem;
		flex: none;
		color: hsl(var(--qc-hue));
	}
	.qc-title {
		margin: 0;
		font-size: 0.9375rem;
		font-weight: 650;
		line-height: 1.4;
	}
	.qc[data-compact] .qc-title {
		font-size: 0.8125rem;
	}
	.qc-count {
		border-radius: 999px;
		padding: 0.05rem 0.5rem;
		font-size: 0.6875rem;
		font-weight: 600;
		background: hsl(var(--qc-hue) / 0.14);
	}
	.qc-facts {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.3rem 1.25rem;
		margin: 0;
	}
	.qc-facts > div {
		display: grid;
		grid-template-columns: 4.5em minmax(0, 1fr);
		gap: 0.5rem;
	}
	.qc-facts dt {
		color: hsl(var(--tm-muted));
	}
	.qc-facts dd {
		margin: 0;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.qc-runner {
		display: flex;
		align-items: center;
		gap: 0.35rem;
	}
	@container (min-width: 34rem) {
		.qc-facts {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.qc-wide {
			grid-column: 1 / -1;
		}
	}
	.qc-tasks {
		display: grid;
		gap: 0.3rem;
		margin: 0;
		padding: 0.5rem 0.7rem;
		list-style: none;
		border: 1px solid hsl(var(--tm-line));
		border-radius: 0.7rem;
		background: hsl(var(--tm-surface-2));
	}
	.qc-tasks li {
		display: flex;
		flex-wrap: wrap;
		gap: 0 0.6rem;
		min-width: 0;
	}
	.qc-task-name {
		font-weight: 550;
		overflow-wrap: anywhere;
	}
	.qc-task-who,
	.qc-dim {
		color: hsl(var(--tm-muted));
	}
	.qc-line {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.qc-bad {
		color: hsl(var(--tm-bad));
	}
	.qc-every {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35rem;
	}
	.qc-every-k {
		margin-right: 0.15rem;
		color: hsl(var(--tm-muted));
	}
	.qc-chip {
		min-height: 2rem;
		padding: 0.2rem 0.65rem;
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 999px;
		font-size: 0.75rem;
	}
	.qc-chip[aria-checked='true'] {
		border-color: hsl(var(--qc-hue) / 0.7);
		background: hsl(var(--qc-hue) / 0.12);
		font-weight: 600;
	}
	/* one column on a phone, two on a foldable (five choices: the first one over both), one row on a
	   desktop: never a choice left alone in the last row */
	.qc-choices {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.45rem;
	}
	@container (min-width: 25rem) {
		.qc-choices {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.qc-choices[data-count='5'] > :first-child {
			grid-column: 1 / -1;
		}
	}
	@container (min-width: 60rem) {
		.qc-choices {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
		.qc-choices[data-count='5'] {
			grid-template-columns: 1.35fr repeat(4, minmax(0, 1fr));
		}
		.qc-choices[data-count='5'] > :first-child {
			grid-column: auto;
		}
	}
	.qc-choice {
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
		min-width: 0;
		min-height: 2.75rem;
		padding: 0.45rem 0.75rem;
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 0.75rem;
		background: hsl(var(--tm-surface));
		text-align: left;
		transition:
			border-color 0.15s ease,
			background 0.15s ease;
	}
	.qc-choice:hover:not(:disabled),
	.qc-choice[aria-expanded='true'] {
		border-color: hsl(var(--qc-hue) / 0.6);
		background: hsl(var(--qc-hue) / 0.06);
	}
	.qc-choice:focus-visible,
	.qc-chip:focus-visible {
		outline: 2px solid hsl(var(--tm-accent));
		outline-offset: 1px;
	}
	.qc-choice:disabled {
		opacity: 0.6;
	}
	.qc-choice[data-lead] {
		border-color: hsl(var(--qc-hue) / 0.55);
		background: hsl(var(--qc-hue) / 0.1);
	}
	.qc[data-state='paused'] .qc-choice[data-lead] {
		border-color: hsl(var(--tm-violet) / 0.4);
		background: hsl(var(--tm-violet) / 0.06);
	}
	.qc-choice[data-end]:not([data-danger]) {
		border-color: hsl(var(--tm-line));
		background: transparent;
	}
	.qc-choice[data-end]:not([data-danger]) .qc-choice-t {
		font-weight: 550;
		color: hsl(var(--tm-muted));
	}
	.qc-choice[data-danger] {
		border-color: hsl(var(--tm-bad) / 0.6);
		background: hsl(var(--tm-bad) / 0.08);
		color: hsl(var(--tm-bad));
	}
	.qc[data-compact] .qc-choice {
		justify-content: center;
	}
	.qc-choice-t {
		font-weight: 600;
	}
	.qc-choice-h {
		font-size: 0.6875rem;
		line-height: 1.45;
		color: hsl(var(--tm-muted));
	}
	.qc-pick {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		padding-top: 0.7rem;
		border-top: 1px solid hsl(var(--tm-line));
	}
	.qc-pick-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		font-weight: 600;
	}
	.qc-runners {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr));
		gap: 0.3rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.qc-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.15rem 0.5rem;
		min-height: 2.5rem;
		padding: 0.35rem 0.6rem;
		border: 1px solid hsl(var(--tm-line));
		border-radius: 0.65rem;
		cursor: pointer;
	}
	.qc-row:has(input:checked) {
		border-color: hsl(var(--qc-hue) / 0.6);
		background: hsl(var(--qc-hue) / 0.07);
	}
	.qc-row[data-off] {
		cursor: default;
		opacity: 0.62;
	}
	.qc-light {
		width: 0.55rem;
		height: 0.55rem;
		flex: none;
		border-radius: 999px;
		background: hsl(var(--tm-line-strong));
	}
	.qc-light[data-light='green'] {
		background: hsl(var(--tm-ok));
	}
	.qc-light[data-light='red'] {
		background: hsl(var(--tm-bad));
	}
	.qc-light[data-light='white'] {
		background: transparent;
		box-shadow: inset 0 0 0 1.5px hsl(var(--tm-muted));
	}
	.qc-row-name {
		font-weight: 550;
	}
	.qc-tag {
		border-radius: 4px;
		padding: 0 0.35rem;
		font-size: 0.6875rem;
		color: hsl(var(--tm-muted));
		background: hsl(var(--tm-line));
	}
	.qc-row-text {
		min-width: 0;
		margin-left: auto;
		font-size: 0.75rem;
		color: hsl(var(--tm-muted));
		text-align: right;
		overflow-wrap: anywhere;
	}
	.qc-model {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}
	.qc-model input {
		flex: 1 1 12rem;
		min-width: 0;
		padding: 0.4rem 0.6rem;
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 0.6rem;
		background: hsl(var(--tm-surface));
		font-family: var(--font-mono);
		font-size: 0.75rem;
	}
	.qc-scope {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem 1.25rem;
	}
	.qc-scope label {
		display: inline-flex;
		align-items: center;
		gap: 0.45rem;
		min-height: 1.75rem;
		cursor: pointer;
	}
	.qc-go {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 0.75rem;
		font-size: 0.75rem;
	}
	@media (prefers-reduced-motion: reduce) {
		.qc-choice {
			transition: none;
		}
	}
</style>
