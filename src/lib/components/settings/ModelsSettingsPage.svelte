<script lang="ts">
	// The 模型 page: the model list plus the small model-related pages that used to be top-level
	// entries (User-Agent, 图片生成) or hid under 外观与交互 (智能生成 → 后台任务). Each tab
	// keeps its own form and save bar; ?section= addresses it (settings-nav.ts).
	import { getContext, tick } from 'svelte';
	import { toast } from 'svelte-sonner';
	import type { Writable } from 'svelte/store';

	import HaloSegTabs from '$lib/components/common/HaloSegTabs.svelte';
	import Models from '$lib/components/admin/Settings/Models.svelte';
	import TaskModels from '$lib/components/admin/Settings/Interface.svelte';
	import Images from '$lib/components/admin/Settings/Images.svelte';
	import UserAgent from '$lib/components/admin/Settings/UserAgent.svelte';
	import InlineDirtyActions from '$lib/components/admin/Settings/InlineDirtyActions.svelte';
	import { config } from '$lib/stores';
	import { getAuthenticatedBackendConfig } from '$lib/apis';
	import { MODELS_SETTINGS_TABS, MODELS_TAB_QUERY_KEY, type ModelsSettingsTab } from './settings-nav';

	const i18n: Writable<{ t: (key: string) => string }> = getContext('i18n');

	let tab: ModelsSettingsTab = 'list';
	$: tabs = MODELS_SETTINGS_TABS.map((item) => ({ id: item.id, label: $i18n.t(item.label) }));
	$: activeHint = MODELS_SETTINGS_TABS.find((item) => item.id === tab)?.hint ?? '';

	let taskForm: TaskModels | null = null;
	let tasksDirty = false;
	let tasksSaving = false;

	const saved = () => toast.success($i18n.t('Settings saved successfully!'));

	const saveTasks = async () => {
		if (tasksSaving) return;
		tasksSaving = true;
		try {
			await taskForm?.save();
			saved();
		} catch (error) {
			console.error(error);
			toast.error($i18n.t('Failed to save settings.'));
		} finally {
			tasksSaving = false;
		}
	};
</script>

<div class="flex h-full min-h-0 flex-col gap-3">
	<div class="mx-auto flex w-full max-w-6xl flex-none flex-wrap items-center gap-x-3 gap-y-1.5">
		<HaloSegTabs {tabs} bind:value={tab} param={MODELS_TAB_QUERY_KEY} ariaLabel={$i18n.t('模型')} />
		<span class="text-xs text-gray-500 dark:text-gray-400" data-testid="models-tab-hint"
			>{$i18n.t(activeHint)}</span
		>
	</div>

	<div class="min-h-0 flex-1">
		{#if tab === 'list'}
			<Models />
		{:else if tab === 'tasks'}
			<div class="h-full overflow-y-auto scrollbar-hidden">
				<section
					class="mx-auto max-w-6xl p-5 space-y-3 transition-all duration-300 {tasksDirty
						? 'glass-section glass-section-dirty'
						: 'glass-section'}"
				>
					<div class="flex flex-wrap items-start justify-between gap-3">
						<div class="min-w-0">
							<div class="text-base font-semibold text-gray-800 dark:text-gray-100">
								{$i18n.t('后台任务模型')}
							</div>
							<p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
								{$i18n.t('生成对话标题、联网搜索词和工具调用时用的模型与提示词；留空即用默认。')}
							</p>
						</div>
						<InlineDirtyActions
							dirty={tasksDirty}
							saving={tasksSaving}
							saveAsSubmit={false}
							on:reset={() => taskForm?.reset()}
							on:save={saveTasks}
						/>
					</div>
					<TaskModels
						bind:this={taskForm}
						on:dirtyChange={(event) => (tasksDirty = !!event.detail?.value)}
						on:save={saved}
					/>
				</section>
			</div>
		{:else if tab === 'images'}
			<Images on:save={saved} />
		{:else}
			<UserAgent
				saveHandler={async () => {
					saved();
					await tick();
					await config.set(await getAuthenticatedBackendConfig());
				}}
			/>
		{/if}
	</div>
</div>
