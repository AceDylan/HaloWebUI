<script lang="ts">
	import type { Writable } from 'svelte/store';
	import { getContext } from 'svelte';
	import { toast } from 'svelte-sonner';

	import {
		WEBUI_NAME,
		banners,
		chatId,
		config,
		mobile,
		requestNewChat,
		selectedAssistantScene,
		settings,
		showArchivedChats,
		showControls,
		showSidebar,
		temporaryChatEnabled,
		user
	} from '$lib/stores';

	import { slide } from 'svelte/transition';
	import { page } from '$app/stores';

	import ShareChatModal from '../chat/ShareChatModal.svelte';
	import ModelSelector from '../chat/ModelSelector.svelte';
	import Tooltip from '../common/Tooltip.svelte';
	import Menu from '$lib/components/layout/Navbar/Menu.svelte';
	import UserMenu from '$lib/components/layout/Sidebar/UserMenu.svelte';
	import MenuLines from '../icons/MenuLines.svelte';
	import AdjustmentsHorizontal from '../icons/AdjustmentsHorizontal.svelte';

	import PencilSquare from '../icons/PencilSquare.svelte';
	import Banner from '../common/Banner.svelte';

	const i18n: Writable<any> = getContext('i18n');

	export let title: string = $WEBUI_NAME;
	export let shareEnabled: boolean = false;

	export let chat;
	export let history;
	export let selectedModels;
	export let multiModelDiscussionEnabled = false;
	export let maxDiscussionModels = 5;
	export let showModelSelector = true;
	/** Ticking several models in the menu: the chat hands its draft and conversation to 讨论台. */
	export let onDiscuss: ((models: string[]) => void) | null = null;

	let showShareChatModal = false;
	let showDownloadChatModal = false;
</script>

<ShareChatModal bind:show={showShareChatModal} chatId={$chatId} />

<nav
	class="halo-navbar sticky top-0 z-40 w-full py-1.5 -mb-8 flex flex-col items-center drag-region glass border-b border-[var(--surface-border)] dark:border-transparent transition-colors duration-300"
>
	<div class="flex min-w-0 items-center w-full px-1.5">
		<div class=" flex min-w-0 max-w-full w-full mx-auto px-1 pt-0.5 bg-transparent">
			<div class="flex min-w-0 items-center gap-1 w-full max-w-full">
				<div
					class="{$mobile
						? ''
						: 'hidden'} mr-1 self-start flex flex-none items-center text-gray-600 dark:text-gray-400"
				>
					<button
						id="sidebar-toggle-button"
						class="cursor-pointer halo-icon-btn"
						on:click={() => {
							showSidebar.set(!$showSidebar);
						}}
						aria-label={$i18n.t('Toggle Sidebar')}
					>
						<div class=" m-auto self-center">
							<MenuLines />
						</div>
					</button>
				</div>

				<div
					class="min-w-0 flex-1 overflow-hidden max-w-full py-0.5
			{$showSidebar ? 'ml-1' : ''}
			"
				>
					{#if showModelSelector}
						<ModelSelector
							bind:selectedModels
							bind:multiModelDiscussionEnabled
							{maxDiscussionModels}
							{onDiscuss}
							showSetDefault={!shareEnabled}
						/>
					{/if}
				</div>

				<!-- The open chat's title. Inside the Hub the browser tab belongs to the
				     Hub, so this is the only place it shows. -->
				{#if $chatId && title}
					<div
						class="hidden sm:flex min-w-0 max-w-[40%] shrink items-center self-start py-2 pl-2 pr-1 text-xsm text-[var(--sc-muted,#52627a)] dark:text-gray-400"
						{title}
						data-halo-navbar-chat-title
					>
						<span class="truncate">{title}</span>
					</div>
				{/if}

				<div class="self-start flex flex-none items-center gap-1 text-gray-600 dark:text-gray-400">
					<!-- <div class="md:hidden flex self-center w-[1px] h-5 mx-2 bg-gray-300 dark:bg-stone-700" /> -->
					{#if shareEnabled && chat && (chat.id || $temporaryChatEnabled)}
						<!-- Dropdown's trigger is min-w-0, which let this row squeeze it to 16px
						     while the 36px button kept drawing over "Controls". -->
						<div class="flex shrink-0">
							<Menu
								{chat}
								{shareEnabled}
								shareHandler={() => {
									showShareChatModal = !showShareChatModal;
								}}
								downloadHandler={() => {
									showDownloadChatModal = !showDownloadChatModal;
								}}
							>
								<button
									class="cursor-pointer halo-icon-btn"
									id="chat-context-menu-button"
									aria-label={$i18n.t('Chat Menu')}
								>
									<div class=" m-auto self-center">
										<svg
											xmlns="http://www.w3.org/2000/svg"
											fill="none"
											viewBox="0 0 24 24"
											stroke-width="1.5"
											stroke="currentColor"
											class="size-5"
										>
											<path
												stroke-linecap="round"
												stroke-linejoin="round"
												d="M6.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM12.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM18.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0Z"
											/>
										</svg>
									</div>
								</button>
							</Menu>
						</div>
					{/if}

					<Tooltip content={$i18n.t('Controls')}>
						<button
							class="cursor-pointer halo-icon-btn"
							on:click={async () => {
								await showControls.set(!$showControls);
							}}
							aria-label={$i18n.t('Controls')}
						>
							<div class=" m-auto self-center">
								<AdjustmentsHorizontal className=" size-5" strokeWidth="0.5" />
							</div>
						</button>
					</Tooltip>

					<Tooltip content={$i18n.t('New Chat')}>
						<button
							id="new-chat-button"
							class="{$mobile ? 'hidden' : 'flex'} {$showSidebar
								? 'md:hidden'
								: ''} cursor-pointer halo-icon-btn"
							on:click={() => {
								selectedAssistantScene.set(null);
								requestNewChat({ source: 'navbar' });
							}}
							aria-label={$i18n.t('New Chat')}
						>
							<div class=" m-auto self-center">
								<PencilSquare className=" size-5" strokeWidth="2" />
							</div>
						</button>
					</Tooltip>

					{#if $user !== undefined && $user !== null}
						<UserMenu
							className="max-w-[200px]"
							role={$user?.role}
							on:show={(e) => {
								if (e.detail === 'archived-chat') {
									showArchivedChats.set(true);
								}
							}}
							let:builder
						>
							<button
								{...builder}
								use:builder.action
								class="select-none flex rounded-full p-1 w-full hover:ring-2 hover:ring-gray-200 dark:hover:ring-gray-700 transition"
								aria-label={$i18n.t('User Menu')}
							>
								<div class=" self-center">
									<img
										src={$user?.profile_image_url}
										class="size-6 object-cover rounded-full"
										alt="User profile"
										draggable="false"
									/>
								</div>
							</button>
						</UserMenu>
					{/if}
				</div>
			</div>
		</div>
	</div>

	{#if !history.currentId && !$chatId && ($banners.length > 0 || ($config?.license_metadata?.type ?? null) === 'trial' || (($config?.license_metadata?.seats ?? null) !== null && $config?.user_count > $config?.license_metadata?.seats))}
		<div class=" w-full z-30 mt-5">
			<div class=" flex flex-col gap-1 w-full">
				{#if ($config?.license_metadata?.type ?? null) === 'trial'}
					<Banner
						banner={{
							type: 'info',
							title: 'Trial License',
							content: $i18n.t(
								'You are currently using a trial license. Please contact support to upgrade your license.'
							)
						}}
					/>
				{/if}

				{#if ($config?.license_metadata?.seats ?? null) !== null && $config?.user_count > $config?.license_metadata?.seats}
					<Banner
						banner={{
							type: 'error',
							title: 'License Error',
							content: $i18n.t(
								'Exceeded the number of seats in your license. Please contact support to increase the number of seats.'
							)
						}}
					/>
				{/if}

				{#each $banners.filter( (b) => (b.dismissible ? !JSON.parse(localStorage.getItem('dismissedBannerIds') ?? '[]').includes(b.id) : true) ) as banner}
					<Banner
						{banner}
						on:dismiss={(e) => {
							const bannerId = e.detail;

							localStorage.setItem(
								'dismissedBannerIds',
								JSON.stringify(
									[
										bannerId,
										...JSON.parse(localStorage.getItem('dismissedBannerIds') ?? '[]')
									].filter((id) => $banners.find((b) => b.id === id))
								)
							);
						}}
					/>
				{/each}
			</div>
		</div>
	{/if}
</nav>

<style>
	:global(html:not(.dark)) .halo-navbar {
		background: color-mix(in oklab, var(--sc-surface, #ffffff) 95%, transparent);
	}
</style>

