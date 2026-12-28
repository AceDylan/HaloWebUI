<script lang="ts">
	import { onMount, getContext, setContext } from 'svelte';
	import type { Writable } from 'svelte/store';
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';

	import MenuLines from '$lib/components/icons/MenuLines.svelte';
	import { WEBUI_NAME, config, mobile, showSidebar, user } from '$lib/stores';
	import { ensureModels, refreshModels } from '$lib/services/models';
	import { getErrorDetail } from '$lib/apis/response';
	import { saveUserSettingsPatch } from '$lib/utils/user-settings';
	import {
		INTERFACE_TAB_QUERY_KEY,
		getVisibleInterfaceTabs,
		interfaceTabHref,
		resolveInterfaceTab
	} from '$lib/components/settings/interface-tabs';
	import {
		SETTINGS_GROUPS,
		findSettingsNavItem,
		getVisibleSettingsGroups,
		resolveSettingsNavKey
	} from '$lib/components/settings/settings-nav';

	const i18n: Writable<any> = getContext('i18n');

	// Expose a single, consistent way for every Settings section to persist user UI settings.
	const getModels = async () => {
		return await ensureModels(localStorage.token, { reason: 'settings' });
	};

	const saveSettings = async (updated: any, options: { refreshModels?: boolean } = {}) => {
		try {
			await saveUserSettingsPatch(localStorage.token, updated);

			if (options.refreshModels) {
				// Refresh model list when settings affect model availability/behavior.
				await refreshModels(localStorage.token, { force: true, reason: 'settings-save' });
			}
		} catch (error) {
			const isConflict = (error as { status?: number })?.status === 409;
			toast.error(
				isConflict
					? $i18n.t(
							'Settings changed in another tab. The latest settings have been reloaded; please review and save again.'
						)
					: getErrorDetail(error, $i18n.t('Failed to update settings'))
			);
			if (error && typeof error === 'object') {
				(error as { __toastShown?: boolean }).__toastShown = true;
			}
			throw error;
		}
	};

	setContext('user-settings', { saveSettings, getModels });

	let loaded = false;
	let pickerOpen = false;

	$: isAdmin = $user?.role === 'admin';

	onMount(() => {
		loaded = true;
		void ensureModels(localStorage.token, { reason: 'settings-layout' }).catch(() => {});
		if ($user?.role !== 'admin' && $page.url.pathname === '/settings') {
			goto('/settings/interface');
		}
	});

	$: navGroups = getVisibleSettingsGroups(isAdmin);
	$: activeKey = resolveSettingsNavKey($page.url.pathname, $page.url.searchParams);
	$: activeItem = findSettingsNavItem(activeKey);
	// An admin page opened by address (a bookmark, an old link) renders blank for a member: send
	// them to their own settings instead. 家庭成员 lives on the account page, which is theirs too.
	$: if (
		loaded &&
		$user &&
		!isAdmin &&
		activeItem?.adminOnly &&
		activeItem.key !== 'users' &&
		$page.url.pathname !== '/settings/interface'
	) {
		goto('/settings/interface', { replaceState: true });
	}
	$: activeGroupLabel =
		SETTINGS_GROUPS.find((group) => group.key === activeItem?.group)?.label ?? '';
	// The phone picker closes once a page is chosen (any URL change).
	$: $page.url, (pickerOpen = false);

	// Unselected items were gray-400 on white (about 2.1:1); gray-600 reads.
	const navLinkClass = (active: boolean) =>
		`flex items-center rounded-[0.625rem] px-2.5 py-1.5 text-xsm transition-colors ${
			active
				? 'bg-[var(--sidebar-active-bg)] text-gray-950 dark:text-white'
				: 'text-gray-600 dark:text-gray-400 hover:bg-gray-900/[0.04] hover:text-gray-900 dark:hover:bg-white/[0.05] dark:hover:text-white'
		}`;
	const navGroupLabelClass =
		'px-2 pt-3 pb-1 text-2xs font-semibold uppercase tracking-wider text-gray-500 first:pt-0';

	// Interface sub-sections show as a second level under 外观与交互 on wide screens; the
	// page itself renders the same list as a chip strip below that.
	$: interfaceTabs = getVisibleInterfaceTabs(isAdmin);
	$: activeInterfaceTab =
		activeKey === 'interface'
			? resolveInterfaceTab($page.url.searchParams.get(INTERFACE_TAB_QUERY_KEY), isAdmin)
			: null;

	$: activeSectionTitle = activeItem ? $i18n.t(activeItem.label) : '';
</script>

<svelte:head>
	<title>{activeSectionTitle || $i18n.t('Settings')} | {$WEBUI_NAME}</title>
</svelte:head>

{#if loaded}
	<div class="relative flex flex-col w-full h-screen max-h-[100dvh] max-w-full">
		<nav data-halo-layer="0" class="px-2.5 pt-1 backdrop-blur-xl drag-region">
			<div class="flex items-center gap-1">
				<div class="{$mobile ? '' : 'hidden'} self-center flex flex-none items-center">
					<button
						id="sidebar-toggle-button"
						class="cursor-pointer halo-icon-btn !p-1.5"
						on:click={() => {
							showSidebar.set(!$showSidebar);
						}}
						aria-label={$i18n.t('Toggle Sidebar')}
					>
						<div class="m-auto self-center">
							<MenuLines />
						</div>
					</button>
				</div>

				<div class="halo-crumb flex items-center py-1 pr-1 {$mobile ? 'pl-1' : 'pl-[1.125rem]'}">
					{$i18n.t('Settings')}
				</div>
			</div>
		</nav>

		<div class="pb-1 px-[18px] flex-1 max-h-full overflow-y-auto" id="settings-container">
			<div class="flex flex-col md:flex-row w-full h-full min-h-0 pb-2 gap-3 md:gap-4">
				<!-- Phones (< 768px): one button names the open page; tapping it lists every page by
				     group, so nothing hides behind a long sideways scroll. -->
				<div class="md:hidden flex-none" data-testid="settings-picker">
					<button
						type="button"
						class="glass-item flex w-full min-h-[44px] items-center justify-between gap-3 rounded-xl px-3.5 py-2 text-left"
						aria-expanded={pickerOpen}
						aria-controls="settings-picker-panel"
						on:click={() => (pickerOpen = !pickerOpen)}
					>
						<span class="min-w-0">
							{#if activeGroupLabel}
								<span class="block text-2xs text-gray-500 dark:text-gray-400"
									>{$i18n.t(activeGroupLabel)}</span
								>
							{/if}
							<span class="block truncate text-sm font-medium text-gray-900 dark:text-gray-100"
								>{activeSectionTitle || $i18n.t('Settings')}</span
							>
						</span>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 20 20"
							fill="currentColor"
							class="size-4 shrink-0 text-gray-500 transition-transform {pickerOpen ? 'rotate-180' : ''}"
							aria-hidden="true"
						>
							<path
								fill-rule="evenodd"
								d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
								clip-rule="evenodd"
							/>
						</svg>
					</button>
					{#if pickerOpen}
						<div id="settings-picker-panel" class="glass-section mt-2 space-y-3 rounded-xl p-3">
							{#each navGroups as group (group.key)}
								<div>
									<div class="px-1 pb-1.5 text-2xs font-semibold tracking-wider text-gray-500">
										{$i18n.t(group.label)}
									</div>
									<div class="grid grid-cols-1 gap-1.5 min-[480px]:grid-cols-2">
										{#each group.items as item (item.key)}
											<a
												href={item.href}
												class="flex min-h-[44px] flex-col justify-center rounded-lg px-3 py-1.5 transition-colors {activeKey ===
												item.key
													? 'bg-[var(--sidebar-active-bg)] text-gray-950 dark:text-white'
													: 'text-gray-700 hover:bg-gray-900/[0.04] dark:text-gray-300 dark:hover:bg-white/[0.05]'}"
												aria-current={activeKey === item.key ? 'page' : undefined}
											>
												<span class="text-sm font-medium">{$i18n.t(item.label)}</span>
												<span class="text-2xs text-gray-500 dark:text-gray-400">{$i18n.t(item.hint)}</span>
											</a>
										{/each}
									</div>
								</div>
							{/each}
						</div>
					{/if}
				</div>

				<!-- Fold inner screen and up (>= 768px): a narrow side list, grouped. -->
				<div
					id="settings-tabs-container"
					class="hidden md:flex md:flex-col md:flex-none md:w-40 xl:w-44 gap-0.5 pt-2 overflow-y-auto scrollbar-none dark:text-gray-200 text-sm font-medium text-left"
				>
					{#each navGroups as group (group.key)}
						{#if navGroups.length > 1}
							<div class={navGroupLabelClass}>{$i18n.t(group.label)}</div>
						{/if}
						{#each group.items as item (item.key)}
							<a
								class={navLinkClass(activeKey === item.key)}
								href={item.href}
								title={$i18n.t(item.hint)}
								aria-current={activeKey === item.key ? 'page' : undefined}>{$i18n.t(item.label)}</a
							>
							{#if item.key === 'interface' && activeKey === 'interface'}
								<div
									class="hidden lg:flex flex-col gap-0.5 ml-2 mb-1 border-l border-gray-200/80 dark:border-gray-800 pl-2"
									aria-label={$i18n.t(item.label)}
								>
									{#each interfaceTabs as tab (tab.key)}
										<a
											class="rounded-md px-2 py-1 text-xsm transition {activeInterfaceTab === tab.key
												? 'bg-[var(--sidebar-active-bg)] text-[var(--sidebar-active-fg)] font-medium'
												: 'text-gray-600 hover:bg-gray-100 hover:text-gray-800 dark:text-gray-400 dark:hover:bg-gray-850 dark:hover:text-gray-100'}"
											href={interfaceTabHref(tab.key)}
											aria-current={activeInterfaceTab === tab.key ? 'page' : undefined}
											data-sveltekit-noscroll
										>
											{$i18n.t(tab.titleKey)}
										</a>
									{/each}
								</div>
							{/if}
						{/each}
					{/each}
				</div>

				<div data-halo-layer="2" class="min-w-0 flex-1 min-h-0">
					<slot />
				</div>
			</div>
		</div>
	</div>
{/if}
