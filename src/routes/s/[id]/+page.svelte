<script lang="ts">
	import Spinner from '$lib/components/common/Spinner.svelte';
	import { onMount, tick, getContext } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';

	import dayjs from 'dayjs';

	import { settings, settingsRevision, chatId, WEBUI_NAME, user as sessionUser } from '$lib/stores';
	import { convertMessagesToHistory, createMessagesList } from '$lib/utils';

	import { getChatByShareId, cloneSharedChatById, getPublicSharedChat } from '$lib/apis/chats';

	import Messages from '$lib/components/chat/Messages.svelte';
	import Navbar from '$lib/components/layout/Navbar.svelte';

	import { getUserById, getUserSettings } from '$lib/apis/users';
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import localizedFormat from 'dayjs/plugin/localizedFormat';
	import { ensureModels } from '$lib/services/models';
	import { applyUserSettingsSnapshot } from '$lib/utils/user-settings';

	const i18n = getContext('i18n');
	dayjs.extend(localizedFormat);

	let loaded = false;
	// Signed out, the link shows this one conversation; a dead link says so
	// instead of bouncing to the sign-in page.
	let notFound = false;

	let autoScroll = true;
	let processing = '';
	let messagesContainerElement: HTMLDivElement;

	// let chatId = $page.params.id;
	let showModelSelector = false;
	let selectedModels = [''];

	let chat = null;
	let user = null;

	let title = '';
	let files = [];

	let messages = [];
	let history = {
		messages: {},
		currentId: null
	};

	$: messages = createMessagesList(history, history.currentId);

	$: if ($page.params.id) {
		(async () => {
			if (await loadSharedChat()) {
				await tick();
				loaded = true;
			} else {
				// signed in or not, a link that no longer works says so (it used to send a signed-in
				// reader home without a word)
				notFound = true;
			}
		})();
	}

	//////////////////////////
	// Web functions
	//////////////////////////

	const showChat = async (chatContent) => {
		if (!chatContent) return null;

		selectedModels =
			(chatContent?.models ?? undefined) !== undefined
				? chatContent.models
				: [chatContent.models ?? ''];
		history =
			(chatContent?.history ?? undefined) !== undefined
				? chatContent.history
				: convertMessagesToHistory(chatContent.messages);
		title = chatContent.title;

		autoScroll = true;
		await tick();

		if (messages.length > 0) {
			history.messages[messages.at(-1).id].done = true;
		}
		await tick();

		return true;
	};

	const loadPublicSharedChat = async () => {
		settings.set({});
		settingsRevision.set(0);
		await chatId.set($page.params.id);
		chat = await getPublicSharedChat($page.params.id).catch(() => null);
		if (!chat) return null;

		user = { name: chat.user?.name ?? '', profile_image_url: '/user.png' };
		return showChat(chat.chat);
	};

	const loadSharedChat = async () => {
		if (!$sessionUser) return loadPublicSharedChat();

		const userSettings = await getUserSettings(localStorage.token).catch((error) => {
			console.error(error);
			return null;
		});

		if (userSettings) {
			applyUserSettingsSnapshot(userSettings, {});
		} else {
			settings.set({});
			settingsRevision.set(0);
		}

		void ensureModels(localStorage.token, { reason: 'shared-chat' }).catch(() => {});
		await chatId.set($page.params.id);
		chat = await getChatByShareId(localStorage.token, $chatId).catch(() => null);

		if (chat) {
			user = await getUserById(localStorage.token, chat.user_id).catch((error) => {
				console.error(error);
				return null;
			});

			return showChat(chat.chat);
		}
	};

	const cloneSharedChat = async () => {
		if (!chat) return;

		const res = await cloneSharedChatById(localStorage.token, chat.id).catch((error) => {
			toast.error(formatError(error));
			return null;
		});

		if (res) {
			goto(`/c/${res.id}`);
		}
	};
</script>

<svelte:head>
	<title>
		{title
			? `${title.length > 30 ? `${title.slice(0, 30)}...` : title} | ${$WEBUI_NAME}`
			: `${$WEBUI_NAME}`}
	</title>
</svelte:head>

{#if loaded}
	<div
		class="h-screen max-h-[100dvh] w-full flex flex-col text-gray-700 dark:text-gray-100 bg-white dark:bg-gray-900"
	>
		<div class="flex flex-col flex-auto justify-center relative">
			<div class=" flex flex-col w-full flex-auto overflow-auto h-0" id="messages-container">
				<div
					class="pt-5 px-2 w-full {($settings?.widescreenMode ?? null)
						? 'max-w-full'
						: 'max-w-5xl'} mx-auto"
				>
					<div class="px-3">
						<div class=" text-2xl font-semibold line-clamp-1">
							{title}
						</div>

						<div class="flex text-sm justify-between items-center mt-1">
							<div class="text-gray-400">
								{dayjs(chat.chat.timestamp).format('LLL')}
							</div>
						</div>
					</div>
				</div>

				<div class=" h-full w-full flex flex-col py-2">
					<div class="w-full">
						<Messages
							className="h-full flex pt-4 pb-8 "
							{user}
							chatId={$chatId}
							readOnly={true}
							{selectedModels}
							{processing}
							bind:history
							bind:messages
							bind:autoScroll
							bottomPadding={files.length > 0}
							sendPrompt={() => {}}
							continueResponse={() => {}}
							regenerateResponse={() => {}}
						/>
					</div>
				</div>
			</div>

			{#if $sessionUser}
				<div
					class="absolute bottom-0 right-0 left-0 flex justify-center w-full bg-linear-to-b from-transparent to-white dark:to-gray-900"
				>
					<div class="pb-5">
						<button
							class="px-4 py-2 text-sm font-medium bg-black hover:bg-gray-900 text-white dark:bg-white dark:text-black dark:hover:bg-gray-100 transition rounded-full"
							on:click={cloneSharedChat}
						>
							{$i18n.t('Clone Chat')}
						</button>
					</div>
				</div>
			{/if}
		</div>
	</div>
{:else if notFound}
	<div
		class="h-screen max-h-[100dvh] w-full flex items-center justify-center px-6 text-center text-sm text-gray-500 dark:text-gray-400 bg-white dark:bg-gray-900"
		data-shared-chat-not-found
	>
		<div>
			<p>{$i18n.t('This shared link is invalid or has been removed.')}</p>
			{#if $sessionUser}
				<a href="/" class="mt-3 inline-block text-xs font-medium text-gray-700 underline underline-offset-2 dark:text-gray-200">回到首页</a>
			{/if}
		</div>
	</div>
{:else}
	<div
		class="h-screen max-h-[100dvh] w-full flex items-center justify-center bg-white dark:bg-gray-900"
		data-shared-chat-loading
		aria-busy="true"
	>
		<Spinner className="size-5 text-gray-400" />
	</div>
{/if}
