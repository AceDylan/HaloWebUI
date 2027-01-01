<script lang="ts">
	import HaloDialogHeader from '$lib/components/common/HaloDialogHeader.svelte';
	import dayjs from 'dayjs';
	import { createEventDispatcher, getContext, onDestroy } from 'svelte';
	import localizedFormat from 'dayjs/plugin/localizedFormat';

	dayjs.extend(localizedFormat);

	import { goto } from '$app/navigation';
	import {
		CHAT_KIND_LABEL,
		CHAT_KIND_TITLE,
		CHAT_ORIGIN_LABEL,
		CHAT_ORIGIN_TITLE,
		chatHref
	} from '$lib/utils/chat-kind';

	import { getChatList, getChatListBySearchText, updateChatFolderIdById } from '$lib/apis/chats';
	import { folders as folderStore, pendingMessageReveal, showArchivedChats, user } from '$lib/stores';
	import { playOn } from '$lib/components/orbit/on';
	import { snippetParts } from '$lib/utils/search-snippet';

	import Modal from '$lib/components/common/Modal.svelte';
	import Loader from '$lib/components/common/Loader.svelte';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import ArchiveBox from '$lib/components/icons/ArchiveBox.svelte';

	const i18n = getContext('i18n');

	export let show = false;

	let chats: Array<{ id: string; [key: string]: any }> | null = null;
	let page = 0;
	let generation = 0;
	let failedPage: number | null = null;
	let searchValue = '';
	let allChatsLoaded = false;
	let chatListLoading = false;
	let searchDebounceTimeout: ReturnType<typeof setTimeout> | null = null;

	// History means everything: chats inside folders are listed too, with the
	// folder name next to them, whatever kind the sidebar's list is filtered to.
	const folderNameOf = (folderId: string | null | undefined): string | null => {
		if (!folderId) return null;
		return ($folderStore ?? []).find((folder) => folder.id === folderId)?.name ?? null;
	};

	const invalidate = () => {
		++generation;
		if (searchDebounceTimeout) clearTimeout(searchDebounceTimeout);
		searchDebounceTimeout = null;
	};
	onDestroy(invalidate);

	const loadPage = async (targetPage: number, query: string, seq: number) => {
		if (seq !== generation || !show || chatListLoading) return;
		failedPage = null;
		chatListLoading = true;
		try {
			const rows = query
				? await getChatListBySearchText(localStorage.token, query, targetPage)
				: await getChatList(localStorage.token, targetPage, { includeFolders: true, kind: null });
			if (seq !== generation || !show) return;
			if (!Array.isArray(rows)) throw new Error('Invalid history page');
			page = targetPage; // Advance only when this exact page has arrived.
			chats = targetPage === 1 ? rows : [...(chats ?? []), ...rows];
			allChatsLoaded = rows.length === 0;
		} catch {
			if (seq === generation && show) failedPage = targetPage;
		} finally {
			if (seq === generation) chatListLoading = false;
		}
	};

	const resetList = (query: string, delay = 0) => {
		invalidate();
		const seq = generation;
		page = 0;
		chats = null;
		chatListLoading = false;
		failedPage = null;
		allChatsLoaded = false;
		if (!delay) void loadPage(1, query.trim(), seq);
		else searchDebounceTimeout = setTimeout(() => {
			searchDebounceTimeout = null;
			void loadPage(1, query.trim(), seq);
		}, delay);
	};

	const openChat = async (chat: Record<string, any>) => {
		show = false;
		// A search hit opens at the message the words were found in.
		pendingMessageReveal.set(
			searchValue.trim() && chat.message_id && chat.kind !== 'discuss'
				? { chatId: chat.id, messageId: chat.message_id }
				: null
		);
		await goto(chatHref(chat.id, chat.kind));
	};

	const dispatch = createEventDispatcher<{ change: void }>();
	// the list behind is brought up to date once, when this closes
	let moved = false;
	$: if (!show && moved) {
		moved = false;
		dispatch('change');
	}
	const moveChatFolder = async (chatId: string, folderId: string | null) => {
		await updateChatFolderIdById(localStorage.token, chatId, folderId);
		moved = true;
		if (chats) {
			chats = chats.map((c) => (c.id === chatId ? { ...c, folder_id: folderId } : c));
		}
	};

	$: if (show) {
		searchValue = '';
		resetList('');
	} else invalidate();
</script>

<Modal size="lg" bind:show>
	<div>
		<HaloDialogHeader onClose={() => (show = false)}>
			{$i18n.t('Chat History')}
			<svelte:fragment slot="actions">
				<button
					type="button"
					class="halo-button halo-button--ghost halo-button--sm"
					data-halo-open-archived-from-history
					on:click={() => {
						show = false;
						showArchivedChats.set(true);
					}}
				>
					<ArchiveBox className="size-3.5" strokeWidth="2" />
					<span>{$i18n.t('Archived Chats')}</span>
				</button>
			</svelte:fragment>
		</HaloDialogHeader>

		<div class="flex flex-col w-full px-5 pb-4 dark:text-gray-200">
			<div class=" flex w-full mt-2 space-x-2">
				<div class="flex flex-1">
					<div class=" self-center ml-1 mr-3">
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 20 20"
							fill="currentColor"
							class="w-4 h-4"
						>
							<path
								fill-rule="evenodd"
								d="M9 3.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2 9a7 7 0 1112.452 4.391l3.328 3.329a.75.75 0 11-1.06 1.06l-3.329-3.328A7 7 0 012 9z"
								clip-rule="evenodd"
							/>
						</svg>
					</div>
					<input
						class=" w-full text-sm pr-4 py-1 rounded-r-xl outline-hidden bg-transparent"
						bind:value={searchValue}
						on:input={(event) => resetList(event.currentTarget.value, 500)}
						placeholder={$i18n.t('Search Chats')}
					/>
				</div>
			</div>
			<hr class="border-gray-100 dark:border-gray-850 my-2" />

			{#if $playOn && $user?.id && !searchValue.trim() && chats && chats.length > 0 && ($folderStore ?? []).length > 0}
				{#await import('$lib/components/orbit/ChatSortBar.svelte') then { default: ChatSortBar }}
					<ChatSortBar
						{chats}
						folders={$folderStore ?? []}
						owner={$user.id}
						onMoveFolder={moveChatFolder}
					/>
				{:catch}<!-- optional play layer -->{/await}
			{/if}

			<div class="max-h-[22rem] overflow-y-auto">
				{#if chats === null && failedPage === null}
					<div class="w-full flex justify-center py-4 text-xs animate-pulse items-center gap-2">
						<Spinner className=" size-4" />
						<div class=" ">Loading...</div>
					</div>
				{:else if chats?.length === 0}
					<div class="text-left text-sm w-full my-4 text-gray-500 dark:text-gray-400">
						{$i18n.t('No results found')}
					</div>
				{:else if chats}
					<div class="flex flex-col gap-0.5 pr-1 pb-2">
						{#each chats as chat}
							<a
								class="flex items-center justify-between gap-3 max-sm:flex-wrap max-sm:justify-start max-sm:gap-x-2 max-sm:gap-y-1.5 rounded-xl px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-850 transition"
								href={chatHref(chat.id, chat.kind)}
								draggable="false"
								on:click|preventDefault={() => {
									void openChat(chat);
								}}
							>
								<div class="min-w-0 flex-1 text-left max-sm:basis-full">
									<div class="line-clamp-1 text-gray-800 dark:text-gray-100">
										{chat.title}
									</div>
									{#if searchValue.trim() && chat.snippet}
										<div
											class="mt-0.5 line-clamp-2 break-words text-xs leading-[1.4] text-gray-500 dark:text-gray-400"
											data-halo-search-snippet
										>
											{#each snippetParts(chat.snippet, searchValue) as piece}{#if piece.match}<mark
														class="rounded-sm bg-amber-200/70 px-px text-gray-900 dark:bg-amber-400/30 dark:text-amber-100"
														>{piece.text}</mark
													>{:else}{piece.text}{/if}{/each}
										</div>
									{/if}
								</div>
								{#if chat.origin && CHAT_ORIGIN_LABEL[chat.origin]}
									<span
										class="shrink-0 rounded px-1 py-0.5 text-2xs leading-none text-gray-500 ring-1 ring-inset ring-gray-200 dark:text-gray-400 dark:ring-gray-700"
										title={CHAT_ORIGIN_TITLE[chat.origin]}
										data-halo-chat-origin={chat.origin}
									>
										{CHAT_ORIGIN_LABEL[chat.origin]}
									</span>
								{/if}
								{#if chat.kind && CHAT_KIND_LABEL[chat.kind]}
									<span
										class="shrink-0 rounded px-1 py-0.5 text-2xs leading-none text-gray-500 ring-1 ring-inset ring-gray-200 dark:text-gray-400 dark:ring-gray-700"
										title={CHAT_KIND_TITLE[chat.kind]}
										data-halo-chat-kind={chat.kind}
									>
										{CHAT_KIND_LABEL[chat.kind]}
									</span>
								{/if}
								{#if folderNameOf(chat.folder_id)}
									<span
										class="max-w-[8rem] shrink-0 truncate rounded-md bg-gray-200/70 px-1.5 py-0.5 text-2xs leading-none text-gray-500 dark:bg-gray-800/80 dark:text-gray-400"
										title={folderNameOf(chat.folder_id)}
									>
										{folderNameOf(chat.folder_id)}
									</span>
								{/if}
								<div class="shrink-0 text-xs text-gray-600 dark:text-gray-400 whitespace-nowrap">
									{dayjs(chat.updated_at * 1000).format('LL')}
								</div>
							</a>
						{/each}

						{#if !allChatsLoaded && failedPage === null}
							<Loader
								on:visible={() => {
									if (!chatListLoading) {
										void loadPage(page + 1, searchValue.trim(), generation);
									}
								}}
							>
								<div
									class="w-full flex justify-center py-1 text-xs animate-pulse items-center gap-2"
								>
									<Spinner className=" size-4" />
									<div class=" ">Loading...</div>
								</div>
							</Loader>
						{/if}
					</div>
				{/if}
				{#if failedPage !== null}
					<div role="status" class="flex flex-wrap items-center gap-1 py-3 text-sm text-gray-500 dark:text-gray-400" data-history-error>
						{failedPage === 1 ? '历史记录加载失败。' : '下一页加载失败，已保留前面的记录。'}
						<button type="button" class="rounded-full px-2 py-0.5 text-xs font-medium text-gray-700 transition hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-850" data-history-retry on:click={() => void loadPage(failedPage ?? 1, searchValue.trim(), generation)}>重试</button>
					</div>
				{/if}
			</div>
		</div>
	</div>
</Modal>
