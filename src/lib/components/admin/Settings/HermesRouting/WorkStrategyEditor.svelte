<script lang="ts">
	// 「/work 策略」 editor (version 2, docs/work-strategy.md). Read from the top: which profile
	// (默认 / 深度 / 快速), the six switches, who does each step, how review problems get fixed,
	// the review before release, then the seats all three share. Beside it (below it on a narrow
	// page) Hermes works out how this profile would really run from the draft. Every step is one
	// closed line until opened. The draft belongs to HermesRouting.svelte (one save bar); this
	// edits it, asks for the preview, restores defaults into the draft, and rolls back (saved).
	import { createEventDispatcher, onDestroy } from 'svelte';
	import { toast } from 'svelte-sonner';
	import {
		previewHermesWorkConfig,
		type HermesWorkConfigResponse,
		type WorkPresetKey,
		type WorkPreview,
		type WorkPreviewResult,
		type WorkRunnerSettings,
		type WorkScenario,
		type WorkStepKey,
		type WorkStepRef,
		type WorkStrategy,
		type WorkStrategyProfile,
		type WorkSubstepKey
	} from '$lib/apis/hermes';
	import { WORK_PRESET_INFO, WORK_PRESET_KEYS } from '$lib/utils/hermes-routing';
	import {
		STRATEGY_FLAGS,
		STRATEGY_STEP_LABELS,
		SUBSTEP_INFO,
		addSeat,
		locateStrategyError,
		restoreAll,
		restoreProfile,
		seatUsage,
		strategyDraftFrom,
		strategyPayload,
		strategyProfile,
		withStrategyProfile,
		type StrategyChangeItem
	} from '$lib/utils/work-strategy';
	import WorkRefRow from './WorkRefRow.svelte';
	import WorkSeatsCard from './WorkSeatsCard.svelte';
	import WorkPreviewPanel from './WorkPreviewPanel.svelte';

	export let response: HermesWorkConfigResponse;
	export let draft: WorkStrategy;
	export let activePreset: WorkPresetKey = 'default';
	/** a place the page jumped to (opens its row); `n` makes the same place open again */
	export let focus: { jump: string; n: number } | null = null;
	/** the unsaved changes (marks, counts) */
	export let changes: StrategyChangeItem[] = [];
	/** the last save's error (Hermes' Chinese message) */
	export let saveError = '';
	export let disabled = false;
	/** roll back to the config before the last save (takes effect at once) */
	export let rollback: () => Promise<void>;
	/** the preview's debounce (ms) */
	export let previewDelay = 400;

	const dispatch = createEventDispatcher<{ jump: { preset?: WorkPresetKey; jump: string } }>();

	// ---- the profile being edited ----
	$: profile = strategyProfile(draft, activePreset);
	$: seats = draft.seats;
	$: runners = response.runners ?? [];
	$: usage = seatUsage(draft);
	$: options = response.options;
	$: info = WORK_PRESET_INFO[activePreset];

	const patch = (fn: (p: WorkStrategyProfile) => WorkStrategyProfile) => {
		draft = withStrategyProfile(draft, activePreset, fn(strategyProfile(draft, activePreset)));
	};
	const setStep = (key: WorkStepKey, ref: WorkStepRef | null) =>
		ref && patch((p) => ({ ...p, steps: { ...p.steps, [key]: ref } }));
	const setSub = (key: WorkSubstepKey, ref: WorkStepRef | null) =>
		patch((p) => ({ ...p, substeps: { ...p.substeps, [key]: ref } }));
	const setReview = (next: Partial<WorkStrategyProfile['review']>) =>
		patch((p) => ({ ...p, review: { ...p.review, ...next } }));
	const setAudit = (next: Partial<WorkStrategyProfile['audit']>) =>
		patch((p) => ({ ...p, audit: { ...p.audit, ...next } }));
	/** flip a switch of the profile being edited (read from the draft, not the screen) */
	const toggleFlag = (key: (typeof STRATEGY_FLAGS)[number]['key']) =>
		patch((p) => ({ ...p, [key]: !p[key] }));

	const setFixBy = (fix_by: WorkStrategyProfile['review']['fix_by']) =>
		// a named fixer needs someone: start from whoever writes the code
		setReview(
			fix_by === 'fixer' && !profile.review.fixer
				? { fix_by, fixer: profile.steps.dev }
				: { fix_by }
		);

	// ---- open rows (by place; a jump opens its row) ----
	let open: Record<string, boolean> = {};
	let seatsOpen: Record<string, boolean> = {};
	let lastFocus = 0;
	$: if (focus && focus.n !== lastFocus) {
		lastFocus = focus.n;
		const jump = focus.jump;
		if (jump.startsWith('work-seat:')) seatsOpen = { ...seatsOpen, [jump.slice(10)]: true };
		else if (/^work-(step|sub|review|audit):/.test(jump)) open = { ...open, [jump]: true };
	}
	const go = (jump: string, preset: WorkPresetKey | undefined = activePreset) =>
		dispatch('jump', { preset, jump });
	/** open the place a Hermes error names */
	const locate = (message: string) => {
		const spot = locateStrategyError(message, draft.seats, seatDirty);
		if (spot.jump) go(spot.jump, spot.preset);
		else if (spot.preset) activePreset = spot.preset;
	};

	const saveAsSeat = (settings: WorkRunnerSettings, apply: (ref: WorkStepRef) => void) => {
		const { strategy, id } = addSeat(draft, settings);
		draft = strategy;
		apply({ seat: id });
		seatsOpen = { ...seatsOpen, [id]: true };
		toast.success('已存成席位，可以在「席位」里改名');
	};

	// ---- marks ----
	$: here = new Set(changes.filter((c) => c.preset === activePreset).map((c) => c.jump));
	$: stepsDirty = [...here].some((jump) => /^work-(step|sub):/.test(jump));
	$: seatDirty = new Set(
		changes.filter((c) => !c.preset && c.jump.startsWith('work-seat:')).map((c) => c.jump.slice(10))
	);
	$: presetCounts = Object.fromEntries(
		WORK_PRESET_KEYS.map((key) => [key, changes.filter((c) => c.preset === key).length])
	) as Record<WorkPresetKey, number>;

	// ---- the preview: the saved one first, then Hermes works out the draft (debounced) ----
	let scenario: WorkScenario = 'fullstack';
	let named = '';
	let result: WorkPreviewResult | null = null;
	let last: WorkPreview | null = null;
	let loading = false;
	let netError = '';
	let timer: ReturnType<typeof setTimeout> | undefined;
	let ctrl: AbortController | null = null;
	let seq = 0;

	$: payload = strategyPayload(draft);
	$: savedPayload = response.strategy
		? strategyPayload(strategyDraftFrom(response.strategy))
		: null;
	$: key = JSON.stringify([payload, activePreset, scenario, named]);
	$: savedKey = JSON.stringify([savedPayload, activePreset, 'fullstack', '']);
	$: schedule(key);

	function schedule(k: string) {
		clearTimeout(timer);
		ctrl?.abort();
		const saved = response.preview?.[activePreset];
		if (k === savedKey && saved) {
			seq += 1;
			result = { ok: true, ...saved };
			last = saved;
			loading = false;
			netError = '';
			return;
		}
		loading = true;
		const body = {
			config: payload,
			preset: activePreset,
			scenario,
			...(named ? { named } : {})
		};
		timer = setTimeout(() => run(body), previewDelay);
	}

	async function run(body: Parameters<typeof previewHermesWorkConfig>[1]) {
		const mine = ++seq;
		ctrl = typeof AbortController === 'undefined' ? null : new AbortController();
		try {
			const next = await previewHermesWorkConfig(localStorage.token, body, ctrl?.signal);
			if (mine !== seq) return;
			result = next;
			if (next.ok) last = next;
			netError = '';
		} catch (e) {
			if (mine !== seq || (e as Error)?.name === 'AbortError') return;
			netError = `${(e as Error)?.message ?? e}`;
		} finally {
			if (mine === seq) loading = false;
		}
	}
	onDestroy(() => {
		clearTimeout(timer);
		ctrl?.abort();
	});

	$: skipped = new Map(
		(result?.ok ? result.skipped : (last?.skipped ?? [])).map((item) => [item.step, item.reason])
	);
	$: previewBad = Boolean(result && !result.ok);
	$: previewSteps = (result?.ok ? result : last)?.steps.length ?? 0;
	$: reviewText = (result?.ok ? result : last)?.review?.text ?? '';
	$: auditText = (result?.ok ? result : last)?.audit?.text ?? '';

	// ---- restore and roll back ----
	const restoreThis = () => {
		if (!response.strategy_defaults) return;
		draft = restoreProfile(draft, response.strategy_defaults, activePreset);
		toast.success(`「${info.label}」已恢复默认，保存后生效`);
	};
	const restoreEvery = () => {
		if (!response.strategy_defaults) return;
		draft = restoreAll(response.strategy_defaults);
		toast.success('三档和席位都已恢复默认，保存后生效');
	};
	let confirmRollback = false;
	let rollingBack = false;
	const doRollback = async () => {
		rollingBack = true;
		try {
			await rollback();
			confirmRollback = false;
		} finally {
			rollingBack = false;
		}
	};
	const savedAt = (ts: number | undefined) => {
		if (!ts) return '';
		const d = new Date(ts * 1000);
		const pad = (n: number) => `${n}`.padStart(2, '0');
		return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
	};
	$: dirtyCount = changes.length;

	const STEP_HINTS: Record<WorkStepKey, string> = {
		plan: '出规划、提方案',
		plan_review: '审规划、当主控',
		dev: '写后端；没分拆时写全栈',
		frontend: '写前端界面',
		review: '最后审一遍改动'
	};
	const MAIN_ROWS: { key: WorkStepKey; subs: WorkSubstepKey[] }[] = [
		{ key: 'plan', subs: ['plan_alt', 'copy_review'] },
		{ key: 'plan_review', subs: ['plan_merge', 'design', 'design_final'] },
		{ key: 'dev', subs: [] },
		{ key: 'frontend', subs: [] }
	];
	const inheritOf = (key: WorkSubstepKey) => ({
		label: `继承「${STRATEGY_STEP_LABELS[SUBSTEP_INFO[key].inherits]}」`,
		short: `继承 · ${STRATEGY_STEP_LABELS[SUBSTEP_INFO[key].inherits].split(' / ')[0]}`,
		ref: profile.steps[SUBSTEP_INFO[key].inherits]
	});
</script>

<div class="ws" data-work-strategy data-preset={activePreset}>
	<!-- which profile, and what can be done to it as a whole -->
	<div class="ws-bar">
		<div class="ws-seg ws-presets" role="radiogroup" aria-label="工作流档位">
			{#each WORK_PRESET_KEYS as key (key)}
				<button
					type="button"
					class="halo-wb-opt ws-seg-opt"
					role="radio"
					data-preset-tab={key}
					aria-checked={activePreset === key}
					on:click={() => (activePreset = key)}
				>
					{WORK_PRESET_INFO[key].laneTitle}
					{#if presetCounts[key]}<span class="hr-tab-dirty">{presetCounts[key]}</span>{/if}
				</button>
			{/each}
		</div>
		<div class="ws-bar-actions">
			<button
				type="button"
				class="hr-mini-btn"
				data-restore-preset
				{disabled}
				on:click={restoreThis}>恢复本档默认</button
			>
			<button type="button" class="hr-mini-btn" data-restore-all {disabled} on:click={restoreEvery}
				>恢复全部默认</button
			>
			{#if response.previous}
				<button
					type="button"
					class="hr-mini-btn"
					data-rollback
					aria-expanded={confirmRollback}
					disabled={disabled || rollingBack}
					on:click={() => (confirmRollback = !confirmRollback)}>回退到上一次保存</button
				>
			{/if}
		</div>
		<div class="ws-bar-foot">
			<p class="ws-bar-hint">
				发 <code>{info.command} 需求</code> 时用这一档。{activePreset === 'fast'
					? '自由协作改代码也会自动用它。'
					: ''}
			</p>
			<!-- one column (the preview sits under the whole editor): the way down to it, and what it found -->
			<button
				type="button"
				class="hr-mini-btn ws-pv-jump"
				data-preview-jump
				data-state={previewBad ? 'down' : undefined}
				on:click={() => go('work-preview')}
				>{previewBad
					? '预览有问题'
					: previewSteps
						? `看怎么跑 · ${previewSteps} 步`
						: '看怎么跑'}<span aria-hidden="true">↓</span></button
			>
		</div>
	</div>

	{#if confirmRollback && response.previous}
		<div
			class="ws-alert ws-confirm"
			data-state="warn"
			role="alertdialog"
			aria-label="确认回退"
			data-rollback-confirm
		>
			<p>
				<b>立即生效</b>：/work 配置换回上一次保存之前的样子{response.previous.builtin
					? '（内置默认）'
					: response.previous.saved_at
						? `（${savedAt(response.previous.saved_at)} 存的那版）`
						: ''}，之后的新任务都按它跑。{dirtyCount
					? `这页上 ${dirtyCount} 处没保存的改动会丢掉。`
					: ''}再回退一次可以换回来。
			</p>
			<div class="ws-confirm-actions">
				<button
					type="button"
					class="hr-mini-btn hr-danger"
					data-rollback-go
					disabled={rollingBack}
					on:click={doRollback}>{rollingBack ? '回退中…' : '确认回退'}</button
				>
				<button type="button" class="hr-mini-btn" on:click={() => (confirmRollback = false)}
					>取消</button
				>
			</div>
		</div>
	{/if}

	{#if saveError}
		<div class="ws-alert" data-state="down" role="alert" data-save-error>
			<span>保存没成功：{saveError}</span>
			<button type="button" class="hr-mini-btn" on:click={() => locate(saveError)}>去改</button>
		</div>
	{/if}

	<div class="ws-layout">
		<div class="ws-edit">
			<!-- the six switches -->
			<section
				class="glass-item hr-card ws-card"
				data-jump="work-flags"
				data-dirty={here.has('work-flags') ? '' : undefined}
			>
				<header class="hr-card-head">
					<div class="hr-card-heading">
						<h3 class="hr-card-title">
							流程模块
							{#if here.has('work-flags')}<span class="hr-tag hr-tag-warn">未保存</span>{/if}
						</h3>
						<p class="hr-card-hint">开哪些环节。关掉的环节不跑，它的分工留着不丢。</p>
					</div>
				</header>
				<div class="ws-flags" role="group" aria-label="流程模块">
					{#each STRATEGY_FLAGS as flag (flag.key)}
						<button
							type="button"
							class="ws-flag"
							role="switch"
							data-work-flag={flag.key}
							aria-checked={profile[flag.key]}
							{disabled}
							on:click={() => toggleFlag(flag.key)}
						>
							<span class="ws-flag-led" aria-hidden="true"></span>
							<span class="ws-flag-text">
								<span class="ws-flag-name">{flag.label}</span>
								<span class="ws-flag-hint">{flag.hint}</span>
							</span>
						</button>
					{/each}
				</div>
			</section>

			<!-- who does each step -->
			<section class="glass-item hr-card ws-card" data-jump="work-steps">
				<header class="hr-card-head">
					<div class="hr-card-heading">
						<h3 class="hr-card-title">
							环节分工
							{#if stepsDirty}<span class="hr-tag hr-tag-warn">未保存</span>{/if}
						</h3>
						<p class="hr-card-hint">每步选一个席位，或单独设置。细分环节默认跟着它的主环节。</p>
					</div>
				</header>
				<div class="ws-rows">
					{#each MAIN_ROWS as row (row.key)}
						<WorkRefRow
							jump="work-step:{row.key}"
							title={STRATEGY_STEP_LABELS[row.key]}
							hint={STEP_HINTS[row.key]}
							ref={profile.steps[row.key]}
							{seats}
							{runners}
							{usage}
							{disabled}
							idle={skipped.get(row.key) ?? ''}
							dirty={here.has(`work-step:${row.key}`)}
							bind:open={open[`work-step:${row.key}`]}
							on:change={(e) => setStep(row.key, e.detail)}
							on:seat={(e) => go(`work-seat:${e.detail}`, undefined)}
							on:saveAsSeat={(e) => saveAsSeat(e.detail, (ref) => setStep(row.key, ref))}
						/>
						{#each row.subs.filter((sub) => profile[SUBSTEP_INFO[sub].when]) as sub (sub)}
							<WorkRefRow
								sub
								jump="work-sub:{sub}"
								title={SUBSTEP_INFO[sub].label}
								hint={SUBSTEP_INFO[sub].hint}
								ref={profile.substeps[sub]}
								inherit={inheritOf(sub)}
								{seats}
								{runners}
								{usage}
								{disabled}
								idle={skipped.get(sub) ?? ''}
								dirty={here.has(`work-sub:${sub}`)}
								bind:open={open[`work-sub:${sub}`]}
								on:change={(e) => setSub(sub, e.detail)}
								on:seat={(e) => go(`work-seat:${e.detail}`, undefined)}
								on:saveAsSeat={(e) => saveAsSeat(e.detail, (ref) => setSub(sub, ref))}
							/>
						{/each}
					{/each}
				</div>
			</section>

			<!-- how review problems get fixed -->
			<section
				class="glass-item hr-card ws-card"
				data-jump="work-review"
				data-dirty={here.has('work-review') ? '' : undefined}
			>
				<header class="hr-card-head">
					<div class="hr-card-heading">
						<h3 class="hr-card-title">
							审修策略
							{#if here.has('work-review')}<span class="hr-tag hr-tag-warn">未保存</span>{/if}
						</h3>
						<p class="hr-card-hint">开发完由谁审、审出问题谁来修、修完再审几轮。</p>
					</div>
				</header>
				{#if reviewText}<p class="hr-readline">现在：<b>{reviewText}</b></p>{/if}
				<div class="ws-rows">
					<WorkRefRow
						jump="work-step:review"
						title="最终审阅"
						hint={STEP_HINTS.review}
						ref={profile.steps.review}
						{seats}
						{runners}
						{usage}
						{disabled}
						dirty={false}
						bind:open={open['work-step:review']}
						on:change={(e) => setStep('review', e.detail)}
						on:seat={(e) => go(`work-seat:${e.detail}`, undefined)}
						on:saveAsSeat={(e) => saveAsSeat(e.detail, (ref) => setStep('review', ref))}
					/>
				</div>
				<div class="hr-fields">
					<div class="hr-field" data-review-field="fix_by">
						<div class="hr-field-label">审出问题</div>
						<div class="hr-field-ctl">
							<div class="ws-seg" role="radiogroup" aria-label="审出问题怎么修">
								{#each options?.fix_by ?? [] as item (item.value)}
									<button
										type="button"
										class="halo-wb-opt ws-seg-opt"
										role="radio"
										data-fix-by={item.value}
										aria-checked={profile.review.fix_by === item.value}
										{disabled}
										on:click={() => setFixBy(item.value)}>{item.label}</button
									>
								{/each}
							</div>
							<p class="ws-f-note">
								{profile.review.fix_by === 'reviewer'
									? '审阅者边审边改，不另派人修'
									: profile.review.fix_by === 'author'
										? '审阅者只列问题：后端问题给后端开发，前端问题给前端开发'
										: '审阅者只列问题，交给下面指定的修复者'}
							</p>
						</div>
					</div>
					{#if profile.review.fix_by === 'fixer'}
						<div class="ws-rows ws-rows-inset">
							<WorkRefRow
								jump="work-review:fixer"
								title={profile.review.split === 'separate' && profile.split_dev
									? '后端修复者'
									: '修复者'}
								ref={profile.review.fixer}
								{seats}
								{runners}
								{usage}
								{disabled}
								bind:open={open['work-review:fixer']}
								on:change={(e) => setReview({ fixer: e.detail })}
								on:seat={(e) => go(`work-seat:${e.detail}`, undefined)}
								on:saveAsSeat={(e) => saveAsSeat(e.detail, (ref) => setReview({ fixer: ref }))}
							/>
						</div>
					{/if}
					<div class="hr-field" data-review-field="split">
						<div class="hr-field-label">前后端</div>
						<div class="hr-field-ctl">
							<div class="ws-seg" role="radiogroup" aria-label="审出问题前后端一起修还是分开修">
								{#each options?.split ?? [] as item (item.value)}
									{@const off =
										item.value === 'separate' &&
										(profile.review.fix_by === 'reviewer' || !profile.split_dev)}
									<button
										type="button"
										class="halo-wb-opt ws-seg-opt"
										role="radio"
										data-review-split={item.value}
										aria-checked={profile.review.split === item.value}
										disabled={disabled || off}
										on:click={() => setReview({ split: item.value })}>{item.label}</button
									>
								{/each}
							</div>
							{#if profile.review.fix_by === 'reviewer'}
								<p class="ws-f-note">审阅者直接修时一起改，不分前后端</p>
							{:else if !profile.split_dev}
								<p class="ws-f-note" data-review-degrade>
									没开「前后端分拆」，{profile.review.split === 'separate'
										? '会自动按一起修执行'
										: '只能一起修'}
								</p>
							{/if}
						</div>
					</div>
					{#if profile.review.fix_by === 'fixer' && profile.review.split === 'separate' && profile.split_dev}
						<div class="ws-rows ws-rows-inset">
							<WorkRefRow
								jump="work-review:fixer_frontend"
								title="前端修复者"
								ref={profile.review.fixer_frontend}
								inherit={{
									label: '同后端修复者',
									short: '同后端修复者',
									ref: profile.review.fixer
								}}
								{seats}
								{runners}
								{usage}
								{disabled}
								bind:open={open['work-review:fixer_frontend']}
								on:change={(e) => setReview({ fixer_frontend: e.detail })}
								on:seat={(e) => go(`work-seat:${e.detail}`, undefined)}
								on:saveAsSeat={(e) =>
									saveAsSeat(e.detail, (ref) => setReview({ fixer_frontend: ref }))}
							/>
						</div>
					{/if}
					<div class="hr-field" data-review-field="rounds">
						<div class="hr-field-label">修完复审</div>
						<div class="hr-field-ctl">
							<div class="ws-seg" role="radiogroup" aria-label="修完复审轮数">
								{#each options?.review_rounds ?? [0, 1, 2] as n (n)}
									<button
										type="button"
										class="halo-wb-opt ws-seg-opt ws-mono"
										role="radio"
										data-review-rounds={n}
										aria-checked={profile.review.rounds === n}
										disabled={disabled || profile.review.fix_by === 'reviewer'}
										on:click={() => setReview({ rounds: n })}
										>{n === 0 ? '不复审' : `${n} 轮`}</button
									>
								{/each}
							</div>
							{#if profile.review.fix_by === 'reviewer'}
								<p class="ws-f-note">审阅者直接修时不复审</p>
							{/if}
						</div>
					</div>
				</div>
			</section>

			<!-- the review before release -->
			<section
				class="glass-item hr-card ws-card"
				data-jump="work-audit"
				data-dirty={here.has('work-audit') ? '' : undefined}
			>
				<header class="hr-card-head">
					<div class="hr-card-heading">
						<h3 class="hr-card-title">
							交付前独立审查
							{#if here.has('work-audit')}<span class="hr-tag hr-tag-warn">未保存</span>{/if}
						</h3>
						<p class="hr-card-hint">合并主分支前再由一位独立审查者把关，不通过就修了再审。</p>
					</div>
					<button
						type="button"
						class="ws-flag ws-flag-mini"
						role="switch"
						aria-label="交付前独立审查"
						data-audit-switch
						aria-checked={profile.codex_review}
						{disabled}
						on:click={() => toggleFlag('codex_review')}
					>
						<span class="ws-flag-led" aria-hidden="true"></span>
						<span class="ws-flag-name">{profile.codex_review ? '开' : '关'}</span>
					</button>
				</header>
				{#if !profile.codex_review}
					<p class="ws-f-note ws-pad">关着：审阅修复把关后直接发布。</p>
				{:else}
					{#if auditText}<p class="hr-readline">现在：<b>{auditText}</b></p>{/if}
					<div class="ws-rows">
						<WorkRefRow
							jump="work-audit:reviewer"
							title="审查者"
							hint="只读审查，判通过与否"
							ref={profile.audit.reviewer}
							need="audit"
							{seats}
							{runners}
							{usage}
							{disabled}
							bind:open={open['work-audit:reviewer']}
							on:change={(e) => e.detail && setAudit({ reviewer: e.detail })}
							on:seat={(e) => go(`work-seat:${e.detail}`, undefined)}
							on:saveAsSeat={(e) => saveAsSeat(e.detail, (ref) => setAudit({ reviewer: ref }))}
						/>
					</div>
					<div class="hr-fields">
						<div class="hr-field" data-audit-field="rounds">
							<div class="hr-field-label">最多审几轮</div>
							<div class="hr-field-ctl">
								<div class="ws-seg" role="radiogroup" aria-label="独立审查轮数">
									{#each options?.audit_rounds ?? [1, 2, 3] as n (n)}
										<button
											type="button"
											class="halo-wb-opt ws-seg-opt ws-mono"
											role="radio"
											data-audit-rounds={n}
											aria-checked={profile.audit.rounds === n}
											{disabled}
											on:click={() => setAudit({ rounds: n })}>{n} 轮</button
										>
									{/each}
								</div>
							</div>
						</div>
					</div>
					<div class="ws-rows">
						<WorkRefRow
							jump="work-audit:fixer"
							title={profile.audit.split === 'separate' && profile.split_dev
								? '后端修复者'
								: '不通过时修复'}
							ref={profile.audit.fixer}
							inherit={{
								label: '自动：Claude 家族按顺序挑（命令点名了就用点名的）',
								short: '自动 · Claude 家族',
								ref: null
							}}
							need="pipeline"
							{seats}
							{runners}
							{usage}
							{disabled}
							bind:open={open['work-audit:fixer']}
							on:change={(e) => setAudit({ fixer: e.detail })}
							on:seat={(e) => go(`work-seat:${e.detail}`, undefined)}
							on:saveAsSeat={(e) => saveAsSeat(e.detail, (ref) => setAudit({ fixer: ref }))}
						/>
					</div>
					<div class="hr-fields">
						<div class="hr-field" data-audit-field="split">
							<div class="hr-field-label">前后端</div>
							<div class="hr-field-ctl">
								<div
									class="ws-seg"
									role="radiogroup"
									aria-label="审查不通过时前后端一起修还是分开修"
								>
									{#each options?.split ?? [] as item (item.value)}
										<button
											type="button"
											class="halo-wb-opt ws-seg-opt"
											role="radio"
											data-audit-split={item.value}
											aria-checked={profile.audit.split === item.value}
											disabled={disabled || (item.value === 'separate' && !profile.split_dev)}
											on:click={() => setAudit({ split: item.value })}>{item.label}</button
										>
									{/each}
								</div>
								{#if !profile.split_dev}
									<p class="ws-f-note" data-audit-degrade>
										没开「前后端分拆」，{profile.audit.split === 'separate'
											? '会自动按一起修执行'
											: '只能一起修'}
									</p>
								{/if}
							</div>
						</div>
					</div>
					{#if profile.audit.split === 'separate' && profile.split_dev}
						<div class="ws-rows">
							<WorkRefRow
								jump="work-audit:fixer_frontend"
								title="前端修复者"
								ref={profile.audit.fixer_frontend}
								inherit={{ label: '同后端修复者', short: '同后端修复者', ref: profile.audit.fixer }}
								need="pipeline"
								{seats}
								{runners}
								{usage}
								{disabled}
								bind:open={open['work-audit:fixer_frontend']}
								on:change={(e) => setAudit({ fixer_frontend: e.detail })}
								on:seat={(e) => go(`work-seat:${e.detail}`, undefined)}
								on:saveAsSeat={(e) =>
									saveAsSeat(e.detail, (ref) => setAudit({ fixer_frontend: ref }))}
							/>
						</div>
					{/if}
				{/if}
			</section>

			<WorkSeatsCard
				strategy={draft}
				{runners}
				{disabled}
				max={options?.max_seats ?? 24}
				dirty={seatDirty}
				bind:open={seatsOpen}
				on:change={(e) => (draft = e.detail)}
				on:jump={(e) => go(e.detail.jump, e.detail.preset)}
			/>
		</div>

		<aside class="ws-side" aria-label="预览">
			<WorkPreviewPanel
				{result}
				{last}
				{loading}
				{netError}
				{runners}
				scenarios={options?.scenarios ?? []}
				bind:scenario
				bind:named
				on:jump={(e) => go(e.detail)}
				on:locate={(e) => locate(e.detail)}
			/>
		</aside>
	</div>
</div>
