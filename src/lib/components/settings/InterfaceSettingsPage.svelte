<script lang="ts">
	import { getContext, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import InterfacePreferences from '$lib/components/settings/InterfacePreferences.svelte';
	import DecisionModelSetting from '$lib/components/settings/DecisionModelSetting.svelte';
	import StudioFlowSetting from '$lib/components/settings/StudioFlowSetting.svelte';
	import InlineDirtyActions from '$lib/components/admin/Settings/InlineDirtyActions.svelte';
	import { user } from '$lib/stores';
	import {
		INTERFACE_TAB_QUERY_KEY,
		getVisibleInterfaceTabs,
		interfaceTabHref,
		resolveInterfaceTab,
		MOVED_TO_MODELS_TAB,
		type InterfaceTab
	} from '$lib/components/settings/interface-tabs';
	import { modelsSettingsHref } from '$lib/components/settings/settings-nav';

	import type { Writable } from 'svelte/store';
	import type { UserSettingsContext } from '$lib/types/user-settings';

	const i18n: Writable<any> = getContext('i18n');
	const { saveSettings } = getContext<UserSettingsContext>('user-settings');

	let preferencesForm: InterfacePreferences | null = null;
	let isAdmin = false;
	let selectedTab: InterfaceTab = 'appearance';

	// Per-section dirty state
	let sectionDirty: Record<string, boolean> = {};
	let saving = false;

	$: isAdmin = $user?.role === 'admin';
	$: activeDirty = sectionDirty[selectedTab] ?? false;

	// The section is addressed by ?tab= so the settings layout can link to it (second-level
	// nav on desktop). The strip below is the phone/tablet way to switch.
	$: selectedTab = resolveInterfaceTab($page.url.searchParams.get(INTERFACE_TAB_QUERY_KEY), isAdmin);

	// Old ?tab=tasks links: 智能生成 is now the 模型 page's 后台任务 tab.
	onMount(() => {
		if ($page.url.searchParams.get(INTERFACE_TAB_QUERY_KEY) === MOVED_TO_MODELS_TAB && isAdmin) {
			void goto(modelsSettingsHref('tasks'), { replaceState: true });
		}
	});

	const selectTab = (key: InterfaceTab) => {
		if (key === selectedTab) return;
		void goto(interfaceTabHref(key), { replaceState: true, noScroll: true, keepFocus: true });
	};

	$: allTabs = getVisibleInterfaceTabs(isAdmin).map((t) => ({
		...t,
		title: $i18n.t(t.titleKey),
		description: $i18n.t(t.descKey)
	}));

	$: activeTab = allTabs.find((t) => t.key === selectedTab) ?? allTabs[0];

	const handleSave = async () => {
		if (saving) return;
		saving = true;
		try {
			// success is toasted from the form's save event
			await preferencesForm?.saveSection?.(selectedTab as any);
		} catch (error) {
			console.error(error);
			if (!(error as { __toastShown?: boolean })?.__toastShown) {
				toast.error($i18n.t('Failed to save settings.'));
			}
		} finally {
			saving = false;
		}
	};

	const handleReset = async () => {
		await preferencesForm?.resetSection?.(selectedTab as any);
	};
</script>

<div class="h-full space-y-6 overflow-y-auto scrollbar-hidden">
	<div class="max-w-6xl mx-auto space-y-6">
		<!-- ==================== Section header ==================== -->
		<section class="halo-settings-head glass-section p-4 space-y-3 sm:p-5">
			{#if activeTab}
				<div class="flex items-start gap-3">
					<div class="glass-icon-badge shrink-0 {activeTab.badgeColor}">
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 24 24"
							fill="currentColor"
							class="size-[18px] {activeTab.iconColor}"
						>
							{#each activeTab.iconPaths as pathD}
								<path fill-rule="evenodd" d={pathD} clip-rule="evenodd" />
							{/each}
						</svg>
					</div>
					<div class="min-w-0 flex-1">
						<div class="flex flex-wrap items-start gap-3">
							<!-- Section name with its description underneath. The sub-sections themselves live in
							     the left nav (desktop) or the chip strip below (phone). -->
							<div class="min-w-0 flex-1">
								<h2 class="halo-settings-title text-sm font-semibold text-gray-800 dark:text-gray-100">
									{activeTab.title}
								</h2>
								<p class="halo-settings-desc mt-1 text-xs text-gray-400 dark:text-gray-500">
									{activeTab.description}
								</p>
							</div>
							<div class="ml-auto">
								<InlineDirtyActions
									dirty={activeDirty}
									{saving}
									saveAsSubmit={false}
									on:reset={handleReset}
									on:save={handleSave}
								/>
							</div>
						</div>
					</div>
				</div>
			{/if}

			<!-- Phone / tablet: horizontally scrolling chips with dissolved edges. Desktop uses the
			     second-level links in the settings nav instead. -->
			<div
				class="-mx-4 flex gap-1.5 overflow-x-auto px-4 scrollbar-none scroll-fade-x lg:hidden sm:-mx-5 sm:px-5"
				role="tablist"
				aria-label={$i18n.t('Interface')}
			>
				{#each allTabs as tab (tab.key)}
					<button
						type="button"
						role="tab"
						aria-selected={selectedTab === tab.key}
						class="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1.5 text-xsm font-medium transition {selectedTab ===
						tab.key
							? 'border-transparent bg-[var(--sidebar-active-bg)] text-[var(--sidebar-active-fg)]'
							: 'border-gray-200/80 bg-white/70 text-gray-500 hover:text-gray-800 dark:border-gray-700/70 dark:bg-gray-900/50 dark:text-gray-400 dark:hover:text-gray-100'}"
						on:click={() => selectTab(tab.key)}
					>
						<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="size-3.5">
							{#each tab.iconPaths as pathD}
								<path fill-rule="evenodd" d={pathD} clip-rule="evenodd" />
							{/each}
						</svg>
						<span>{tab.title}</span>
					</button>
				{/each}
			</div>
		</section>

		<!-- ==================== Tab Content ==================== -->
		<section class="p-5 space-y-3 transition-all duration-300 {activeDirty ? 'glass-section glass-section-dirty' : 'glass-section'}">
			<InterfacePreferences
				bind:this={preferencesForm}
				{saveSettings}
				activeSection={selectedTab}
				on:sectionDirtyChange={(event) => {
					sectionDirty = event.detail?.sections ?? {};
				}}
				on:save={() => {
					toast.success($i18n.t('Settings saved successfully!'));
				}}
			/>
		</section>
		{#if selectedTab === 'chat'}
			<!-- saved on its own (server side, per user): outside the section's save/reset -->
			<section class="glass-section p-5 space-y-3">
				<DecisionModelSetting />
				<StudioFlowSetting kind="video" />
				<StudioFlowSetting kind="image" />
			</section>
		{/if}
	</div>
</div>
