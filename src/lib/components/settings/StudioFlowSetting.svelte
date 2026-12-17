<script lang="ts">
	// A studio's flow, one card per studio — the user's own, kept on the server; saved on change:
	//   video (视频剧本流程): who writes the script, who reviews it, whether the user approves it
	//   image (生图提示词增强): who enhances the prompt, and whether 生成 enhances first for the user
	//     to confirm (确认生成) or only the 增强 button does (as before)
	import { createEventDispatcher, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';
	import {
		getStudioFlow,
		setStudioFlow,
		type StudioFlow,
		type StudioFlowOption,
		type StudioFlowState,
		type StudioPrepKind
	} from '$lib/apis/studio-prep';
	import { flowName } from '$lib/utils/studio-prep';

	export let kind: StudioPrepKind = 'video';

	// `saved` (the flow now in effect): a studio showing this card in a dialog uses it at once
	const dispatch = createEventDispatcher<{ saved: StudioFlow }>();

	const GROUP_LABELS: Record<StudioFlowOption['group'], string> = {
		hermes: 'Hermes 模型',
		runner: 'runner',
		model: 'HaloWebUI 模型'
	};

	type CardText = {
		title: string;
		about: string;
		writer: string;
		approval: string;
		approvals: { value: StudioFlow['approval']; label: string }[];
		note: string;
		saved: string;
	};

	const TEXT: Record<StudioPrepKind, CardText> = {
		video: {
			title: '视频剧本流程',
			about:
				'视频工作台制作前先把需求写成剧本：这里选谁来写、谁来复核（有意见时由写的一方按意见改一次），以及要不要你最后拍板。runner 写一次要几分钟到二十分钟；选的执行者不可用时自动改由 gpt-chat 写、跳过复核，并在步骤里写明。',
			writer: '写剧本',
			approval: '最终拍板',
			approvals: [
				{ value: 'auto', label: '自动：写好（复核后）直接制作' },
				{ value: 'user', label: '我来拍板：先给我看，可提意见改，确定后再制作' }
			],
			note: '点「开始制作」会先写剧本放进需求框：可以直接改字，也可以写意见让它重写，满意后再点「开始制作」才交给制作者。',
			saved: '视频剧本流程已保存，下一次写剧本生效'
		},
		image: {
			title: '生图提示词增强',
			about:
				'生图工作台的「增强」用谁来改写提示词，以及生成前要不要先增强给你确认。Hermes 模型约一分钟，runner 要几分钟（最长十分钟）；runner 看不到参考图，只知道有几张。选的不可用时自动改由 gpt-chat 写，并在步骤里写明。',
			writer: '增强提示词',
			approval: '生成前',
			approvals: [
				{ value: 'manual', label: '手动：点「增强」才增强，「生成」直接出图' },
				{ value: 'user', label: '我来确认：「生成」先增强给我看，可提意见改，确认后再出图' }
			],
			note: '点「生成」会先增强提示词放进输入框：可以直接改字，也可以写意见让它重写，满意后点「确认生成」才出图。',
			saved: '生图提示词增强已保存，下一次增强生效'
		}
	};
	$: text = TEXT[kind];
	$: hasReviewer = kind === 'video';
	$: defaultApproval = text.approvals[0].value;

	let state: StudioFlowState | null = null;
	// what the selects show (strings: HaloSelect binds plain values)
	let flow: { writer: string; reviewer: string; approval: string } = { writer: '', reviewer: '', approval: '' };
	const approvalOf = (value: string): StudioFlow['approval'] =>
		text.approvals.find((a) => a.value === value)?.value ?? defaultApproval;
	let saving = false;
	let loadError = '';

	/** The words of an API error ({detail}) or an Error. */
	const errorText = (error: unknown) => {
		const detail = (error as { detail?: unknown } | null)?.detail;
		return typeof detail === 'string' ? detail : error instanceof Error ? error.message : String(error);
	};

	const optionLabel = (o: StudioFlowOption) =>
		`${GROUP_LABELS[o.group]} · ${o.name}${o.available ? '' : `（现在不可用${o.reason ? `：${o.reason}` : ''}）`}`;

	const choices = (first: string, current: string) => [
		{ value: '', label: first },
		// a stored choice that is not offered now stays listed, so the user sees what is set
		...(current && !(state?.options ?? []).some((o) => o.ref === current)
			? [{ value: current, label: `${flowName(current) || current}（现在读不到）` }]
			: []),
		...(state?.options ?? []).map((o) => ({ value: o.ref, label: optionLabel(o) }))
	];

	$: writerOptions = choices('默认：gpt-chat（和以前一样）', flow.writer);
	$: reviewerOptions = choices('不复核（和以前一样）', flow.reviewer);

	const load = async () => {
		try {
			state = await getStudioFlow(localStorage.token, kind);
			flow = { ...state.flow };
			loadError = '';
		} catch (error) {
			loadError = errorText(error);
		}
	};

	const save = async (patch: Partial<StudioFlow>) => {
		if (saving || !state) return;
		const next = { ...state.flow, ...patch };
		if (next.writer === state.flow.writer && next.reviewer === state.flow.reviewer && next.approval === state.flow.approval) return;
		saving = true;
		try {
			state = await setStudioFlow(localStorage.token, kind, next);
			toast.success(text.saved);
			dispatch('saved', state.flow);
		} catch (error) {
			toast.error(errorText(error));
		} finally {
			flow = { ...(state?.flow ?? flow) };
			saving = false;
		}
	};

	onMount(load);
</script>

<div class="glass-item p-4 space-y-3" data-studio-flow-setting={kind}>
	<div class="space-y-1">
		<div class="text-sm font-medium">{text.title}</div>
		<div class="text-xs leading-5 text-gray-500 dark:text-gray-400">{text.about}</div>
	</div>
	<div class="grid gap-3 sm:grid-cols-[6rem_minmax(0,1fr)] sm:items-center">
		<label class="text-xs font-medium text-gray-600 dark:text-gray-300" for="{kind}-flow-writer">{text.writer}</label>
		<HaloSelect
			triggerId="{kind}-flow-writer"
			bind:value={flow.writer}
			options={writerOptions}
			className="min-w-0 w-full"
			searchEnabled={true}
			searchPlaceholder="搜索模型或 runner"
			noResultsText="没有可选的"
			disabled={saving || !state}
			on:change={(event) => save({ writer: event.detail.value })}
		/>
		{#if hasReviewer}
			<label class="text-xs font-medium text-gray-600 dark:text-gray-300" for="{kind}-flow-reviewer">复核</label>
			<HaloSelect
				triggerId="{kind}-flow-reviewer"
				bind:value={flow.reviewer}
				options={reviewerOptions}
				className="min-w-0 w-full"
				searchEnabled={true}
				searchPlaceholder="搜索模型或 runner"
				noResultsText="没有可选的"
				disabled={saving || !state}
				on:change={(event) => save({ reviewer: event.detail.value })}
			/>
		{/if}
		<label class="text-xs font-medium text-gray-600 dark:text-gray-300" for="{kind}-flow-approval">{text.approval}</label>
		<HaloSelect
			triggerId="{kind}-flow-approval"
			bind:value={flow.approval}
			options={text.approvals}
			className="min-w-0 w-full"
			disabled={saving || !state}
			on:change={(event) => save({ approval: approvalOf(event.detail.value) })}
		/>
	</div>
	{#if flow.approval === 'user'}
		<p class="text-xs leading-5 text-gray-500 dark:text-gray-400" data-studio-flow-approval-note>{text.note}</p>
	{/if}
	{#if state?.hermes_error}
		<p class="text-xs text-amber-600 dark:text-amber-400" data-studio-flow-hermes-error>
			读不到 Hermes 的模型和 runner（{state.hermes_error}），现在只能选 HaloWebUI 模型。
		</p>
	{/if}
	{#if loadError}
		<p class="text-xs text-amber-600 dark:text-amber-400">读取设置失败：{loadError}</p>
	{/if}
</div>
