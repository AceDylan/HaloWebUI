<script lang="ts">
	// 视频剧本流程: who writes the video studio's script, who reviews it, and whether the user
	// approves it before it is made — the user's own, kept on the server; saved on change.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';
	import {
		getVideoScriptFlow,
		setVideoScriptFlow,
		type VideoScriptFlow,
		type VideoScriptFlowOption,
		type VideoScriptFlowState
	} from '$lib/apis/studio-prep';
	import { flowName } from '$lib/utils/studio-prep';

	const GROUP_LABELS: Record<VideoScriptFlowOption['group'], string> = {
		hermes: 'Hermes 模型',
		runner: 'runner',
		model: 'HaloWebUI 模型'
	};

	let state: VideoScriptFlowState | null = null;
	// what the selects show (strings: HaloSelect binds plain values)
	let flow: { writer: string; reviewer: string; approval: string } = { writer: '', reviewer: '', approval: 'auto' };
	const approvalOf = (value: string): VideoScriptFlow['approval'] => (value === 'user' ? 'user' : 'auto');
	let saving = false;
	let loadError = '';

	/** The words of an API error ({detail}) or an Error. */
	const errorText = (error: unknown) => {
		const detail = (error as { detail?: unknown } | null)?.detail;
		return typeof detail === 'string' ? detail : error instanceof Error ? error.message : String(error);
	};

	const optionLabel = (o: VideoScriptFlowOption) =>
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
	const approvalOptions = [
		{ value: 'auto', label: '自动：写好（复核后）直接制作' },
		{ value: 'user', label: '我来拍板：先给我看，可提意见改，确定后再制作' }
	];

	const load = async () => {
		try {
			state = await getVideoScriptFlow(localStorage.token);
			flow = { ...state.flow };
			loadError = '';
		} catch (error) {
			loadError = errorText(error);
		}
	};

	const save = async (patch: Partial<VideoScriptFlow>) => {
		if (saving || !state) return;
		const next = { ...state.flow, ...patch };
		if (next.writer === state.flow.writer && next.reviewer === state.flow.reviewer && next.approval === state.flow.approval) return;
		saving = true;
		try {
			state = await setVideoScriptFlow(localStorage.token, next);
			toast.success('视频剧本流程已保存，下一次写剧本生效');
		} catch (error) {
			toast.error(errorText(error));
		} finally {
			flow = { ...(state?.flow ?? flow) };
			saving = false;
		}
	};

	onMount(load);
</script>

<div class="glass-item p-4 space-y-3" data-video-script-flow-setting>
	<div class="space-y-1">
		<div class="text-sm font-medium">视频剧本流程</div>
		<div class="text-xs leading-5 text-gray-500 dark:text-gray-400">
			视频工作台制作前先把需求写成剧本：这里选谁来写、谁来复核（有意见时由写的一方按意见改一次），以及要不要你最后拍板。runner 写一次要几分钟到二十分钟；选的执行者不可用时自动改由 gpt-chat 写、跳过复核，并在步骤里写明。
		</div>
	</div>
	<div class="grid gap-3 sm:grid-cols-[6rem_minmax(0,1fr)] sm:items-center">
		<label class="text-xs font-medium text-gray-600 dark:text-gray-300" for="video-flow-writer">写剧本</label>
		<HaloSelect
			triggerId="video-flow-writer"
			bind:value={flow.writer}
			options={writerOptions}
			className="min-w-0 w-full"
			searchEnabled={true}
			searchPlaceholder="搜索模型或 runner"
			noResultsText="没有可选的"
			disabled={saving || !state}
			on:change={(event) => save({ writer: event.detail.value })}
		/>
		<label class="text-xs font-medium text-gray-600 dark:text-gray-300" for="video-flow-reviewer">复核</label>
		<HaloSelect
			triggerId="video-flow-reviewer"
			bind:value={flow.reviewer}
			options={reviewerOptions}
			className="min-w-0 w-full"
			searchEnabled={true}
			searchPlaceholder="搜索模型或 runner"
			noResultsText="没有可选的"
			disabled={saving || !state}
			on:change={(event) => save({ reviewer: event.detail.value })}
		/>
		<label class="text-xs font-medium text-gray-600 dark:text-gray-300" for="video-flow-approval">最终拍板</label>
		<HaloSelect
			triggerId="video-flow-approval"
			bind:value={flow.approval}
			options={approvalOptions}
			className="min-w-0 w-full"
			disabled={saving || !state}
			on:change={(event) => save({ approval: approvalOf(event.detail.value) })}
		/>
	</div>
	{#if flow.approval === 'user'}
		<p class="text-xs leading-5 text-gray-500 dark:text-gray-400" data-video-flow-approval-note>
			点「开始制作」会先写剧本放进需求框：可以直接改字，也可以写意见让它重写，满意后再点「开始制作」才交给制作者。
		</p>
	{/if}
	{#if state?.hermes_error}
		<p class="text-xs text-amber-600 dark:text-amber-400" data-video-flow-hermes-error>
			读不到 Hermes 的模型和 runner（{state.hermes_error}），现在只能选 HaloWebUI 模型。
		</p>
	{/if}
	{#if loadError}
		<p class="text-xs text-amber-600 dark:text-amber-400">读取设置失败：{loadError}</p>
	{/if}
</div>
