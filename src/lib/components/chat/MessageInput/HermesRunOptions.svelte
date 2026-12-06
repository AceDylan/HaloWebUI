<script context="module" lang="ts">
	import { getHermesModelOptions, type HermesModelOptions } from '$lib/apis/hermes';

	// Read once for every composer on the page: the chip names the default model, so a chat
	// switch shows it at once instead of "Hermes" and then the name. Read again on a mount
	// after a while (an admin may have changed the default in 设置 → Hermes).
	const MODEL_OPTIONS_FRESH_MS = 30_000;
	let sharedModelOptions: { value: HermesModelOptions; at: number } | null = null;
	/** Tests: forget the shared model list. */
	export const forgetHermesModelOptions = () => {
		sharedModelOptions = null;
	};
</script>

<script lang="ts">
	import { getContext, onDestroy, onMount, tick } from 'svelte';

	import { user } from '$lib/stores';
	import { hermesHealth, hermesHealthTitle } from '$lib/stores/hermes-health';
	import { hermesModelChoices } from '$lib/utils/hermes-model-choices';
	import {
		EMPTY_HERMES_RUN_OPTIONS,
		HERMES_EFFORTS,
		dispatchLabel,
		isModeDispatch,
		normalizeHermesRunOptions,
		type HermesContinuation,
		type HermesRunOptions
	} from '$lib/utils/hermes';
	import { composerPanelStyle, listenViewport, portal } from './composer-panel';

	const i18n: any = getContext('i18n');

	// 谁来执行: who does the next message Hermes gets. "直接" is Hermes itself; a runner puts
	// /officlaude, /codex, /offiagy, /reclaude, /cchclaude, /anyclaude or /agy in front of the
	// next message only (left on, every later "进度怎么样？" started another run); right after a
	// runner's report the next message goes back to that run unless "直接" is picked. How the
	// message is answered (精答 / 讨论 / 协作 / 自动) is the composer's 方式 (ModePicker): it is
	// the same `dispatch`, so a runner picked here takes 方式 back to 直接, and while a 方式 is
	// picked no runner is (the button reads 不适用). The model overrides hermes' configured
	// default for this chat, and so does the 思考强度: hermes' halowebui-reasoning-sync plugin
	// applies the Message Gateway default unless the chat picked its own here (the backend
	// records it on the chat, utils/hermes_chat_effort.py).
	export let options: HermesRunOptions = { ...EMPTY_HERMES_RUN_OPTIONS };
	export let disabled = false;
	// The chat ends on this run's report: left alone, the next message goes
	// back to that run's own session ("接着上次"); "直接" then means hermes
	// answers ('hermes'), a runner starts a new task.
	export let continuation: HermesContinuation | null = null;

	type Runner = {
		value: HermesRunOptions['dispatch'];
		label: string;
		sub: string;
		hint: string;
	};
	// label + a few words on each choice (sub) so the list says who does the work without
	// hovering; hint is the full sentence under it for the one picked. Most runs go to three
	// runners (the 30 days to 2026-11-30: 官方 Claude 168, codex 119, offiagy 85 — 93%): they sit
	// next to 直接, the others under 更多 (open while one of them is picked).
	const RUNNERS: Runner[] = [
		{ value: '', label: '直接', sub: 'Hermes 回答', hint: 'Hermes 自己做' },
		{
			value: 'officlaude',
			label: '官方 Claude',
			sub: 'Claude · 官网订阅',
			hint: '交给官方 Claude（claude.ai 订阅 OAuth 账号）在后台独占执行；需本人登录，额度用尽后手动续跑'
		},
		{ value: 'codex', label: 'codex', sub: 'OpenAI Codex', hint: '交给 Codex 在后台独占执行' },
		{
			value: 'offiagy',
			label: 'offiagy',
			sub: 'AGY · Google 官方登录',
			hint: '交给 AGY（Google 账号官方登录，不走网关）在后台独占执行；需本人登录，登录失效后手动续跑'
		}
	];
	const MORE_RUNNERS: Runner[] = [
		{
			value: 'reclaude',
			label: 'reclaude',
			sub: 'Claude · 拼车',
			hint: '交给 Claude Code（reclaude 拼车）在后台独占执行'
		},
		{
			value: 'cchclaude',
			label: 'cchclaude',
			sub: 'Claude · 自有中转',
			hint: '交给 Claude Code（自己的 cch 中转）在后台独占执行'
		},
		{
			value: 'anyclaude',
			label: 'anyclaude',
			sub: 'Claude · 免费较慢',
			hint: '交给 Claude Code（anyrouter 免费服务，较慢，失败会自动重试）在后台独占执行'
		},
		{ value: 'agy', label: 'agy', sub: 'Gemini · 快', hint: '交给 AGY 在后台独占执行' }
	];
	const ALL_RUNNERS = [...RUNNERS, ...MORE_RUNNERS];

	let open = false;
	let showMore = false;
	let root: HTMLDivElement;
	let button: HTMLButtonElement;
	let panel: HTMLDivElement;
	let panelStyle = '';
	// On a phone the choices need the width: at 288px "reclaude" broke mid-word into "reclaud / e".
	const placePanel = () => {
		panelStyle =
			composerPanelStyle(button, panel, { width: 288, fullWidthBelow: 640 }) ?? panelStyle;
	};
	let modelOptions: HermesModelOptions | null = sharedModelOptions?.value ?? null;
	let modelOptionsError = '';
	let loadingModels = false;

	$: current = normalizeHermesRunOptions(options);
	// A 方式 is picked for the next message (ModePicker): no runner does it.
	$: modeActive = isModeDispatch(current.dispatch);
	$: modeLabel = modeActive ? dispatchLabel(current.dispatch) : '';
	$: continuationLabel =
		ALL_RUNNERS.find((item) => item.value === continuation?.runner)?.label ?? continuation?.runner;
	$: continuing = Boolean(continuation) && current.dispatch === '';
	$: direct = current.dispatch === 'hermes' || (!continuation && current.dispatch === '');
	$: moreShown = showMore || MORE_RUNNERS.some((item) => item.value === current.dispatch);
	// On the button: what differs from the default ("直接" only when it
	// overrides going back to the run); with a 方式 picked, that no runner applies.
	$: runnerLabel = modeActive
		? current.dispatch === 'auto'
			? '自动决定'
			: '不适用'
		: continuing
			? `接着 ${continuationLabel}`
			: direct
				? current.dispatch === 'hermes' && continuation
					? '直接'
					: ''
				: (ALL_RUNNERS.find((item) => item.value === current.dispatch)?.label ?? '');
	// Something differs from the default: the chip is highlighted and 恢复默认 is offered.
	$: customized =
		Boolean(runnerLabel) || Boolean((current.model || current.effort) && !modeActive);
	// Hermes itself answers the next message: the chip says with which model (the chat's own,
	// else hermes' default) and at which thinking level, "Hermes · gpt-chat · 高". A runner
	// or a 方式 keeps its own words; the model shows there only when the chat picked one.
	$: hermesAnswers = direct && !modeActive;
	$: chipModel = hermesAnswers
		? current.model || modelOptions?.model || ''
		: current.model && !modeActive
			? current.model
			: '';
	// The gateway's health: a red dot when it cannot be reached, an amber one when degraded,
	// nothing otherwise. Subscribing here is what polls it, so it is read only while a chat on
	// Hermes shows this chip (hermes-health.ts).
	$: healthState = $hermesHealth;
	$: healthTitle = hermesHealthTitle(healthState);
	$: dispatchHint = modeActive
		? current.dispatch === 'auto'
			? '下一条消息用「自动」方式：Hermes 按问题决定自己回答，还是交给精答、讨论或协作。在这里选执行者会取消「自动」'
			: `下一条消息用「${modeLabel}」方式，不经过 Hermes。在这里选执行者会取消「${modeLabel}」`
		: continuing
			? `${continuation?.status === 'question' ? `${continuationLabel} 在等你决定：回答` : '消息'}交回 ${continuationLabel} 运行 ${continuation?.runId} 的原会话继续，它记得之前读过、做过的。只对下一条消息生效；选「直接」改由 Hermes 回答`
			: direct
				? continuation
					? 'Hermes 自己回答，不交回上次的任务'
					: '消息直接交给 Hermes'
				: `${ALL_RUNNERS.find((item) => item.value === current.dispatch)?.hint ?? ''}。只对下一条消息生效，发送后回到「直接」；消息自己以 /命令 开头时以消息为准，交给 Hermes`;
	$: modelValue = current.model ? `${current.provider}\u0000${current.model}` : '';
	// Flat choices (one per gateway custom_provider entry) and grouped choices (logged-in
	// OAuth accounts with multiple models such as openai-codex), excluding the default model
	// which the top "默认" option already stands for (utils/hermes-model-choices.ts).
	$: ({ flat: flatModelChoices, groups: groupedModelChoices } = hermesModelChoices(modelOptions));
	$: allModelChoices = [
		...flatModelChoices,
		...groupedModelChoices.flatMap((group) => group.items)
	];
	// The thinking level Hermes answers with: the chat's own when it picked one, else the
	// Message Gateway default that hermes' reasoning-sync plugin applies everywhere (Telegram too).
	const EFFORT_LABELS: Record<string, string> = {
		none: '关闭',
		low: '低',
		medium: '中',
		high: '高',
		xhigh: '超高',
		max: '最大'
	};
	$: defaultEffortLabel = EFFORT_LABELS[modelOptions?.reasoning_effort ?? ''] ?? '';
	$: effortValue = current.effort || modelOptions?.reasoning_effort || '';
	$: effortLabel = EFFORT_LABELS[effortValue] ?? '';
	// One character for a phone's chip, where the model name gets the room.
	const EFFORT_MARKS: Record<string, string> = {
		none: '关',
		low: '低',
		medium: '中',
		high: '高',
		xhigh: '超',
		max: '满'
	};
	$: chipEffort = hermesAnswers ? effortLabel : '';
	$: chipEffortMark = EFFORT_MARKS[effortValue] ?? '';
	$: chipTitle = chipEffort
		? `Hermes 用 ${chipModel || '默认模型'}，思考强度${chipEffort}${current.effort ? '（这个对话）' : ''}`
		: '';
	// A model chosen earlier that the list no longer offers stays visible.
	$: pinnedMissing =
		Boolean(current.model) && !allModelChoices.some((item) => item.value === modelValue);

	const update = (patch: Partial<HermesRunOptions>) => {
		options = normalizeHermesRunOptions({ ...current, ...patch });
	};

	// '' goes back to the Message Gateway default.
	const pickEffort = (value: string) => {
		update({ effort: (value || undefined) as HermesRunOptions['effort'] });
	};

	const loadModels = async (refresh = false) => {
		if ((modelOptions && !refresh) || loadingModels) return;
		loadingModels = true;
		modelOptionsError = '';
		try {
			modelOptions = await getHermesModelOptions(localStorage.token);
			sharedModelOptions = { value: modelOptions, at: Date.now() };
		} catch (error) {
			console.warn('hermes model options', error);
			if (!modelOptions) modelOptionsError = '没能读取 Hermes 的模型列表，可以先用默认模型';
		} finally {
			loadingModels = false;
		}
	};
	onMount(() => {
		if (!sharedModelOptions || Date.now() - sharedModelOptions.at > MODEL_OPTIONS_FRESH_MS) {
			void loadModels(true);
		}
	});

	const onWindowPointer = (event: PointerEvent) => {
		const target = event.target as Node;
		if (open && root && !root.contains(target) && !(panel && panel.contains(target))) open = false;
	};
	const onWindowKey = (event: KeyboardEvent) => {
		if (open && event.key === 'Escape') {
			event.stopPropagation();
			open = false;
			button?.focus();
		}
	};
	// Placed again once drawn (its height picks the side), then keyboard users land in the
	// panel, on the current choice (the first one while a 方式 leaves none picked).
	const focusCurrentChoice = async () => {
		await tick();
		placePanel();
		const selected =
			panel?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ??
			panel?.querySelector<HTMLElement>('[role="radio"]');
		selected?.focus();
	};
	$: if (typeof window !== 'undefined') {
		if (open) {
			placePanel();
			window.addEventListener('pointerdown', onWindowPointer, true);
			window.addEventListener('keydown', onWindowKey, true);
			window.addEventListener('resize', placePanel);
			listenViewport(true, placePanel);
			void loadModels();
			void focusCurrentChoice();
		} else {
			window.removeEventListener('pointerdown', onWindowPointer, true);
			window.removeEventListener('keydown', onWindowKey, true);
			window.removeEventListener('resize', placePanel);
			listenViewport(false, placePanel);
		}
	}
	onDestroy(() => {
		if (typeof window === 'undefined') return;
		window.removeEventListener('pointerdown', onWindowPointer, true);
		window.removeEventListener('keydown', onWindowKey, true);
		window.removeEventListener('resize', placePanel);
		listenViewport(false, placePanel);
	});
</script>

<div
	class="relative min-w-0 max-w-[14rem] max-[599px]:max-w-[10rem]"
	bind:this={root}
	data-halo-hermes-options
>
	<button
		bind:this={button}
		type="button"
		class="flex h-8 max-w-full items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-xs max-[599px]:px-2 font-medium transition {modeActive
			? 'border-dashed border-gray-300 text-gray-400 hover:bg-gray-100 dark:border-gray-700 dark:text-gray-500 dark:hover:bg-gray-800'
			: customized
				? 'border-primary-200 bg-primary-50 text-primary-700 dark:border-primary-800/60 dark:bg-primary-900/30 dark:text-primary-200'
				: 'border-gray-200 text-gray-600 hover:bg-gray-100 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800'}"
		aria-haspopup="dialog"
		aria-expanded={open}
		aria-label={healthTitle
			? `${$i18n.t('Hermes options')}（${healthTitle}）`
			: $i18n.t('Hermes options')}
		title={[healthTitle, modeActive ? dispatchHint : chipTitle].filter(Boolean).join('\n') ||
			undefined}
		data-halo-hermes-options-muted={modeActive ? '' : undefined}
		{disabled}
		on:click={() => {
			open = !open;
		}}
	>
		{#if healthTitle}
			<span
				class="size-1.5 shrink-0 rounded-full ring-2 {healthState === 'down'
					? 'bg-red-500 ring-red-500/25'
					: 'bg-amber-500 ring-amber-500/25'}"
				data-halo-hermes-health={healthState}
				aria-hidden="true"
			></span>
		{/if}
		<span class="hermes-chip-name shrink-0">Hermes</span>
		<!-- a phone's chip: the model name gets the room (Hermes' mark only when no model shows) -->
		{#if !chipModel}<svg
				class="hermes-chip-glyph"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="1.7"
				aria-hidden="true"
			>
				<circle cx="12" cy="12" r="2.4" />
				<ellipse cx="12" cy="12" rx="9" ry="3.6" />
				<ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(60 12 12)" />
				<ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(-60 12 12)" />
			</svg>{/if}
		{#if runnerLabel}
			<span class="hermes-chip-part min-w-0 truncate" data-halo-hermes-options-summary
				><span class="hermes-chip-sep">· </span>{runnerLabel}</span
			>
		{/if}
		{#if chipModel}
			<span class="hermes-chip-part min-w-0 truncate" data-halo-hermes-chip-model
				><span class="hermes-chip-sep">· </span>{chipModel}</span
			>
		{/if}
		{#if chipEffort}
			<span class="shrink-0 max-[599px]:hidden" data-halo-hermes-chip-effort>· {chipEffort}</span>
			<span class="hermes-effort-mark shrink-0" data-halo-hermes-chip-effort-mark aria-hidden="true"
				>{chipEffortMark || chipEffort}</span
			>
		{/if}
	</button>

	{#if open}
		<div
			bind:this={panel}
			use:portal
			style={panelStyle}
			class="halo-dispatch rounded-2xl p-3 text-sm text-gray-900 dark:text-gray-100"
			data-halo-hermes-options-panel
			role="dialog"
			aria-label={$i18n.t('Hermes options')}
		>
			<div class="halo-dispatch__label mb-2">谁来执行</div>
			{#if modeActive}
				<div
					class="mb-2 rounded-xl bg-gray-100 px-2.5 py-1.5 text-2xs leading-relaxed text-gray-600 dark:bg-white/5 dark:text-gray-300"
					data-halo-hermes-mode-note
				>
					{dispatchHint}
				</div>
			{/if}
			<div class="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="谁来执行">
				{#if continuation}
					<button
						type="button"
						role="radio"
						aria-checked={continuing}
						title="交回 {continuationLabel} 运行 {continuation.runId} 的原会话"
						data-halo-hermes-dispatch="continue"
						class="halo-dispatch__choice col-span-2 {continuing ? 'is-on' : ''}"
						on:click={() => update({ dispatch: '' })}
					>
						<span class="halo-dispatch__name">接着上次 · {continuationLabel}</span>
						<span class="halo-dispatch__sub"
							>{continuation.status === 'question'
								? '它在等你决定，回到同一个会话'
								: '回到同一个会话，之前读过、做过的都在'}</span
						>
					</button>
				{/if}
				{#each moreShown ? ALL_RUNNERS : RUNNERS as item (item.value)}
					{@const checked = item.value ? current.dispatch === item.value : direct}
					<button
						type="button"
						role="radio"
						aria-checked={checked}
						title={item.hint}
						data-halo-hermes-dispatch={item.value || 'direct'}
						class="halo-dispatch__choice {checked ? 'is-on' : ''}"
						on:click={() => update({ dispatch: item.value || (continuation ? 'hermes' : '') })}
					>
						<span class="halo-dispatch__name">{item.label}</span>
						<span class="halo-dispatch__sub">{item.sub}</span>
					</button>
				{/each}
			</div>
			{#if !MORE_RUNNERS.some((item) => item.value === current.dispatch)}
				<button
					type="button"
					class="mt-1.5 w-full rounded-lg px-2 py-1 text-left text-2xs text-gray-500 hover:bg-gray-100 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-white/5 dark:hover:text-gray-200"
					aria-expanded={moreShown}
					data-halo-hermes-more
					on:click={() => {
						showMore = !showMore;
					}}
				>
					{moreShown ? '收起' : '更多：reclaude · cchclaude · anyclaude · agy'}
				</button>
			{/if}
			{#if !modeActive}
				<div
					class="mt-2 text-2xs leading-relaxed text-gray-500 dark:text-gray-400"
					data-halo-hermes-dispatch-hint
				>
					{dispatchHint}
				</div>
			{/if}

			<label class="mt-3 block">
				<span class="halo-dispatch__label mb-1.5 block">Hermes 用的模型</span>
				<select
					class="halo-dispatch__select w-full rounded-xl px-2.5 py-2 text-xs"
					value={modelValue}
					data-halo-hermes-model
					on:change={(event) => {
						const value = event.currentTarget.value;
						if (!value) {
							update({ model: '', provider: '' });
							return;
						}
						const [provider, model] = value.split('\u0000');
						update({ model, provider });
					}}
				>
					<option value="">
						默认{modelOptions?.model ? `（${modelOptions.model}）` : ''}
					</option>
					{#if pinnedMissing}
						<option value={modelValue}>{current.model}</option>
					{/if}
					{#each flatModelChoices as item (item.value)}
						<option value={item.value} title={item.provider}>{item.label}</option>
					{/each}
					{#each groupedModelChoices as group (group.slug)}
						<optgroup label={group.label}>
							{#each group.items as item (item.value)}
								<option value={item.value} title={item.provider}>{item.label}</option>
							{/each}
						</optgroup>
					{/each}
				</select>
			</label>
			<div class="mt-1 text-2xs text-gray-400 dark:text-gray-500" data-halo-hermes-model-note>
				{#if current.dispatch === 'auto'}
					「自动」交给 Hermes 自己回答时用它
				{:else if modeActive}
					这条消息用「{modeLabel}」，不经过 Hermes 的模型；之后的消息照常用它
				{:else}
					只管 Hermes 自己这一轮；交给官方 Claude、codex、offiagy 等执行者时它们用自己的模型
				{/if}
			</div>
			{#if loadingModels && !modelOptions}
				<div class="mt-1 text-2xs text-gray-400">正在读取 Hermes 的模型列表…</div>
			{:else if modelOptionsError}
				<div class="mt-1 text-2xs text-amber-600 dark:text-amber-400">{modelOptionsError}</div>
			{/if}

			<label class="mt-3 block">
				<span class="halo-dispatch__label mb-1.5 block">思考强度</span>
				<select
					class="halo-dispatch__select w-full rounded-xl px-2.5 py-2 text-xs"
					value={current.effort ?? ''}
					data-halo-hermes-effort
					on:change={(event) => pickEffort(event.currentTarget.value)}
				>
					<option value="">默认{defaultEffortLabel ? `（${defaultEffortLabel}）` : ''}</option>
					{#each HERMES_EFFORTS as level (level)}
						<option value={level}>{EFFORT_LABELS[level]}</option>
					{/each}
				</select>
			</label>
			<div class="mt-1 text-2xs text-gray-400 dark:text-gray-500" data-halo-hermes-effort-note>
				{#if hermesAnswers || current.dispatch === 'auto'}
					调低回复更快，调高想得更深；只改这个对话{#if $user?.role === 'admin'}{' · '}<a
							class="text-primary-600 hover:underline dark:text-primary-400"
							href="/settings/hermes"
							on:click={() => {
								open = false;
							}}>改默认</a
						>{/if}
				{:else if modeActive}
					这条消息用「{modeLabel}」，不经过 Hermes；之后的消息照常用它
				{:else}
					只管 Hermes 自己回答；执行者用它们自己的设置
				{/if}
			</div>

			<div
				class="mt-3 flex items-start justify-between gap-2 text-2xs text-gray-400 dark:text-gray-500"
			>
				<span class="min-w-0"
					>两项对这个对话一直生效{#if $user?.role === 'admin'}{' · '}<a
							class="whitespace-nowrap text-primary-600 hover:underline dark:text-primary-400"
							href="/settings/hermes"
							data-halo-hermes-routing-link
							on:click={() => {
								open = false;
							}}>默认模型和兜底</a
						>{/if}</span
				>
				{#if customized}
					<button
						type="button"
						class="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-gray-500 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800 dark:hover:text-gray-200"
						on:click={() => {
							options = { ...EMPTY_HERMES_RUN_OPTIONS };
						}}
					>
						恢复默认
					</button>
				{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	.hermes-chip-glyph {
		display: none;
		flex: none;
		width: 0.875rem;
		height: 0.875rem;
	}
	@media (max-width: 599px) {
		.hermes-chip-name {
			display: none;
		}
		.hermes-chip-glyph {
			display: block;
		}
		.hermes-chip-name + .hermes-chip-part > .hermes-chip-sep,
		.hermes-chip-glyph + .hermes-chip-part > .hermes-chip-sep {
			display: none;
		}
	}
	/* A phone's chip: the thinking level as one character in a small inset tile, so the
	   model name keeps the room. Wider composers spell it out (· 高). */
	.hermes-effort-mark {
		display: inline-grid;
		place-items: center;
		min-width: 1rem;
		height: 1rem;
		padding: 0 0.2rem;
		border-radius: 0.3rem;
		font-size: 0.625rem;
		line-height: 1;
		background: color-mix(in srgb, currentColor 12%, transparent);
		box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 22%, transparent);
	}
	@media (min-width: 600px) {
		.hermes-effort-mark {
			display: none;
		}
	}
</style>
