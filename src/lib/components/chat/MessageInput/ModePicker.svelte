<script lang="ts">
	import { onDestroy, tick } from 'svelte';

	import { config, models, modelsStatus, user } from '$lib/stores';
	import { canUseHermes, knownModels } from '$lib/utils/destinations';
	import SidebarModeIcon from '$lib/components/layout/Sidebar/SidebarModeIcon.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';
	import {
		EMPTY_HERMES_RUN_OPTIONS,
		isModeDispatch,
		normalizeHermesRunOptions,
		TEAM_DELIVERIES,
		type HermesRunOptions,
		type TeamDelivery
	} from '$lib/utils/hermes';
	import { composerPanelStyle, listenViewport, portal } from './composer-panel';

	// 方式: how the next message is answered, with any model. 直接 = the model picked answers
	// (with Hermes: Hermes, or the runner picked under 谁来执行); 精答 / 讨论 / 协作 hand the
	// message over and the result comes back into this chat; 自动 (Hermes only) lets Hermes pick.
	// It is the composer's `hermesOptions.dispatch`, shared with HermesRunOptions (a 方式 leaves
	// no runner, a runner takes 方式 back to 直接), so queueing, regenerating, editing and the reset
	// after sending (Chat.svelte's takeHermesOptionsForMessage) work as they do for a runner.
	export let options: HermesRunOptions = { ...EMPTY_HERMES_RUN_OPTIONS };
	/** The model picked is Hermes: 直接 reads "Hermes 回答" and 自动 is offered. */
	export let hermes = false;
	/** Why no 方式 can be picked now (a temporary chat, models side by side); '' when they can. */
	export let blockedReason = '';

	type Mode = 'answer' | 'discuss' | 'team' | 'auto';
	type Choice = {
		value: '' | Mode;
		label: string;
		sub: string;
		hint: string;
		icon: string;
		/** The icon's tile in the panel. */
		tile: string;
		/** The page that keeps its runs (记录), now that it is no longer a place to start one. */
		record?: string;
	};
	// Hues of the modes elsewhere (sidebar marks, the workbench pages).
	const MODES: Record<Mode, Choice & { chip: string }> = {
		answer: {
			value: 'answer',
			label: '精答',
			sub: '挑最合适的助手答',
			hint: '调度器从助手库挑最合适的助手（没有就现写一个）来回答，对话前文作背景，答完发回这里',
			icon: 'answer',
			tile: 'bg-amber-500/12 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300',
			chip: 'border-amber-500/40 bg-amber-500/12 text-amber-800 dark:border-amber-400/35 dark:bg-amber-400/15 dark:text-amber-200',
			record: '/answer'
		},
		discuss: {
			value: 'discuss',
			label: '讨论',
			sub: '几个模型讨论，主持人给结论',
			hint: '主持人按问题安排几个模型讨论（附件放上讨论桌），结论发回这里',
			icon: 'discuss',
			tile: 'bg-indigo-500/12 text-indigo-700 dark:bg-indigo-400/15 dark:text-indigo-300',
			chip: 'border-indigo-500/40 bg-indigo-500/12 text-indigo-800 dark:border-indigo-400/35 dark:bg-indigo-400/15 dark:text-indigo-200',
			record: '/discuss'
		},
		team: {
			value: 'team',
			label: '协作',
			sub: '团队拆任务并行做',
			hint: '负责人拆任务、成员并行（含生图），进度在对话里实时显示，完整结果发回这里；改代码的活做完默认自动发布，选中后旁边能改',
			icon: 'teams',
			tile: 'bg-blue-500/12 text-blue-700 dark:bg-blue-400/15 dark:text-blue-300',
			chip: 'border-blue-500/40 bg-blue-500/12 text-blue-800 dark:border-blue-400/35 dark:bg-blue-400/15 dark:text-blue-200',
			record: '/teams'
		},
		auto: {
			value: 'auto',
			label: '自动',
			sub: '按问题选方式',
			hint: '日常对话和本机小事（看状态、查日志、跑命令、提醒、生图）→ Hermes 直接回答；知识与表达 → 精答；多方案取舍 → 讨论；要拆计划分工的大活 → 协作（先出计划等你批准）',
			icon: 'auto',
			tile: 'bg-cyan-500/12 text-cyan-700 dark:bg-cyan-400/15 dark:text-cyan-300',
			chip: 'border-cyan-500/40 bg-cyan-500/12 text-cyan-800 dark:border-cyan-400/35 dark:bg-cyan-400/15 dark:text-cyan-200'
		}
	};

	$: current = normalizeHermesRunOptions(options);
	// The 方式 picked; a runner or "Hermes 自己" is 直接 here (谁来执行 says which).
	let selected: '' | Mode = '';
	$: selected = isModeDispatch(current.dispatch) ? current.dispatch : '';
	$: active = selected ? MODES[selected] : null;
	// 协作 runs on Hermes: offered only to an account that has it (or while it is already picked).
	$: teamsEnabled =
		Boolean($config?.features?.enable_agent_teams) &&
		(canUseHermes($config, $user, knownModels($models, $modelsStatus)) || selected === 'team');
	$: choices = [
		{
			value: '',
			label: '直接',
			sub: hermes ? 'Hermes 回答' : '当前模型回答',
			hint: hermes ? '由 Hermes（或「谁来执行」里选的执行者）回答' : '由选中的模型直接回答',
			icon: hermes ? 'hermes' : 'chat',
			tile: 'bg-gray-500/10 text-gray-600 dark:bg-white/10 dark:text-gray-300'
		},
		MODES.answer,
		MODES.discuss,
		...(teamsEnabled ? [MODES.team] : []),
		...(hermes ? [MODES.auto] : [])
	] as Choice[];

	// 协作: a team that changes code merges, pushes and deploys it when done unless told otherwise.
	// Said next to the chip, and the last choice is kept.
	const deliveryKey = () => `halo.team.delivery.${$user?.id ?? ''}`;
	const rememberedDelivery = (): TeamDelivery => {
		try {
			const kept = localStorage.getItem(deliveryKey());
			return TEAM_DELIVERIES.find((d) => d.value === kept)?.value ?? 'auto';
		} catch {
			return 'auto';
		}
	};
	const fillDelivery = () => {
		options = normalizeHermesRunOptions({ ...current, delivery: rememberedDelivery() });
	};
	$: if (selected === 'team' && !current.delivery) fillDelivery();
	$: delivery = TEAM_DELIVERIES.find((d) => d.value === current.delivery) ?? TEAM_DELIVERIES[0];
	const setDelivery = (value: string) => {
		options = normalizeHermesRunOptions({ ...current, delivery: value });
		try {
			localStorage.setItem(deliveryKey(), value);
		} catch {
			// storage unavailable: asked again next time
		}
	};

	let open = false;
	let root: HTMLDivElement;
	let button: HTMLButtonElement;
	let panel: HTMLDivElement;
	let panelStyle = '';
	const placePanel = () => {
		panelStyle =
			composerPanelStyle(button, panel, { width: 272, fullWidthBelow: 600 }) ?? panelStyle;
	};

	const pick = async (value: Choice['value']) => {
		if (value && blockedReason) return;
		// 直接 leaves a runner picked under 谁来执行 as it is; it only takes a 方式 off.
		const dispatch = value || (isModeDispatch(current.dispatch) ? '' : current.dispatch);
		options = normalizeHermesRunOptions({ ...current, dispatch });
		open = false;
		await tick();
		button?.focus();
	};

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
	// Arrow keys move between the choices, as in a radio group.
	const onChoicesKey = (event: KeyboardEvent) => {
		const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
		if (!keys.includes(event.key) || !panel) return;
		const radios = Array.from(
			panel.querySelectorAll<HTMLButtonElement>('[role="radio"]:not([disabled])')
		);
		if (radios.length === 0) return;
		event.preventDefault();
		const at = radios.indexOf(document.activeElement as HTMLButtonElement);
		const next =
			event.key === 'Home'
				? 0
				: event.key === 'End'
					? radios.length - 1
					: (at + (event.key === 'ArrowDown' ? 1 : -1) + radios.length) % radios.length;
		radios[next]?.focus();
	};
	// Placed again once drawn (its height picks the side), then keyboard users land on the choice.
	const focusCurrentChoice = async () => {
		await tick();
		placePanel();
		panel?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
	};
	$: if (typeof window !== 'undefined') {
		if (open) {
			placePanel();
			window.addEventListener('pointerdown', onWindowPointer, true);
			window.addEventListener('keydown', onWindowKey, true);
			window.addEventListener('resize', placePanel);
			listenViewport(true, placePanel);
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

<div class="relative flex shrink-0" bind:this={root} data-halo-mode-picker={selected || 'direct'}>
	{#if active}
		<!-- A 方式 is on for the next message: its colour and name, and one tap takes it off. -->
		<div class="flex h-8 items-center rounded-full border {active.chip}">
			<button
				bind:this={button}
				type="button"
				class="flex h-full items-center gap-1 whitespace-nowrap rounded-l-full pl-2.5 pr-1 text-xs font-medium focus-visible:outline-2 focus-visible:outline-primary-500"
				aria-haspopup="dialog"
				aria-expanded={open}
				aria-label="回答方式：{active.label}"
				title="下一条消息用「{active.label}」：{active.sub}，结果发回这个对话"
				data-halo-mode-picker-button
				on:click={() => {
					open = !open;
				}}
			>
				<SidebarModeIcon mode={active.icon} className="size-3.5 shrink-0" />
				<span>{active.label}</span>
			</button>
			{#if selected === 'team'}
				<label
					class="relative flex h-full items-center border-l border-current/20 pl-1.5 pr-1 text-xs font-medium"
					title={delivery.hint}
					data-halo-team-delivery={delivery.value}
				>
					<span class="whitespace-nowrap">{delivery.short}</span>
					<svg class="ml-0.5 size-3 shrink-0 opacity-60" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"
						><path
							fill-rule="evenodd"
							d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
							clip-rule="evenodd"
						/></svg
					>
					<!-- the phone's own picker, over the words -->
					<select
						class="absolute inset-0 size-full cursor-pointer opacity-0"
						aria-label="协作做完以后"
						value={delivery.value}
						on:change={(event) => setDelivery(event.currentTarget.value)}
					>
						{#each TEAM_DELIVERIES as item (item.value)}
							<option value={item.value}>{item.label}</option>
						{/each}
					</select>
				</label>
			{/if}
			<button
				type="button"
				class="flex h-full items-center rounded-r-full pl-0.5 pr-2 opacity-70 transition hover:opacity-100 focus-visible:outline-2 focus-visible:outline-primary-500"
				aria-label="取消{active.label}，回到直接"
				title="取消{active.label}，回到直接"
				data-halo-mode-clear
				on:click={() => pick('')}
			>
				<XMark className="size-3" strokeWidth="2.5" />
			</button>
		</div>
	{:else}
		<button
			bind:this={button}
			type="button"
			class="flex h-8 items-center gap-1 whitespace-nowrap rounded-full border border-gray-200 px-2.5 text-xs font-medium text-gray-600 transition hover:bg-gray-100 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800 {blockedReason
				? 'opacity-60'
				: ''}"
			aria-haspopup="dialog"
			aria-expanded={open}
			aria-label="回答方式：直接"
			title={blockedReason || '回答方式：直接。可改用精答、讨论或协作'}
			data-halo-mode-picker-button
			on:click={() => {
				open = !open;
			}}
		>
			<span>方式</span>
			<!-- No caret on phones: the tool row is narrow there, and the chip still reads as a button. -->
			<svg class="size-3 shrink-0 opacity-60 max-[600px]:hidden" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"
				><path
					fill-rule="evenodd"
					d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
					clip-rule="evenodd"
				/></svg
			>
		</button>
	{/if}

	{#if open}
		<div
			bind:this={panel}
			use:portal
			style={panelStyle}
			class="halo-dispatch rounded-2xl p-3 text-sm text-gray-900 dark:text-gray-100"
			data-halo-mode-picker-panel
			role="dialog"
			aria-label="回答方式"
		>
			<div class="halo-dispatch__label mb-2">回答方式</div>
			{#if blockedReason}
				<div
					class="mb-2 rounded-xl bg-amber-500/10 px-2.5 py-1.5 text-2xs leading-relaxed text-amber-800 dark:text-amber-200"
					data-halo-mode-picker-blocked
				>
					{blockedReason}
				</div>
			{/if}
			<!-- svelte-ignore a11y-interactive-supports-focus -->
			<div
				class="flex flex-col gap-1.5"
				role="radiogroup"
				aria-label="回答方式"
				on:keydown={onChoicesKey}
			>
				{#each choices as item (item.value)}
					{@const checked = item.value === selected}
					{@const off = Boolean(blockedReason) && item.value !== ''}
					<div class="flex items-center gap-1">
						<button
							type="button"
							role="radio"
							aria-checked={checked}
							disabled={off}
							title={item.hint}
							data-halo-mode-choice={item.value || 'direct'}
							class="halo-dispatch__choice min-w-0 flex-1 {checked ? 'is-on' : ''} {off
								? 'cursor-not-allowed opacity-50'
								: ''}"
							on:click={() => pick(item.value)}
						>
							<span class="flex w-full min-w-0 items-center gap-2">
								<span class="grid size-6 shrink-0 place-items-center rounded-md {item.tile}">
									<SidebarModeIcon mode={item.icon} className="size-3.5" />
								</span>
								<span class="flex min-w-0 flex-col items-start">
									<span class="halo-dispatch__name">{item.label}</span>
									<span class="halo-dispatch__sub">{item.sub}</span>
								</span>
							</span>
						</button>
						{#if item.record}
							<a
								href={item.record}
								class="shrink-0 rounded-md px-1.5 py-1.5 text-2xs text-gray-500 transition hover:bg-gray-100 hover:text-gray-800 dark:text-gray-400 dark:hover:bg-white/5 dark:hover:text-gray-100"
								title="{item.label}的记录和设置"
								data-halo-mode-record={item.value}
								on:click={() => {
									open = false;
								}}>记录</a
							>
						{/if}
					</div>
				{/each}
			</div>
			<div
				class="mt-2 text-2xs leading-relaxed text-gray-500 dark:text-gray-400"
				data-halo-mode-picker-note
			>
				只对下一条消息生效，发出后回到「直接」；结果发回这个对话。消息以 /命令 开头时按命令处理。
			</div>
		</div>
	{/if}
</div>
