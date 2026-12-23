<script lang="ts">
	import {
		CHAT_KIND_LABEL,
		CHAT_KIND_TITLE,
		CHAT_ORIGIN_LABEL,
		CHAT_ORIGIN_TITLE,
		chatHref
	} from '$lib/utils/chat-kind';
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import { goto } from '$app/navigation';
	import { getContext, createEventDispatcher, tick } from 'svelte';
	const i18n = getContext('i18n');

	const dispatch = createEventDispatcher();

	import {
		archiveChatById,
		cloneChatById,
		deleteChatById,
		getAllTags,
		getChatList,
		getPinnedChatList,
		updateChatTitleById
	} from '$lib/apis/chats';
	import {
		chatId,
		chatTitle as _chatTitle,
		chats,
		mobile,
		pinnedChats,
		selectedAssistantScene,
		showSidebar,
		currentChatPage,
		tags,
		hermesActiveRuns,
		hermesUnreadChatIds,
		activeChatIds,
		pendingMessageReveal
	} from '$lib/stores';
	import { snippetParts } from '$lib/utils/search-snippet';

	import { teamChatStates } from '$lib/components/teams/live';
	import ChatMenu from './ChatMenu.svelte';
	import DeleteConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import ShareChatModal from '$lib/components/chat/ShareChatModal.svelte';
	import GarbageBin from '$lib/components/icons/GarbageBin.svelte';
	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import ArchiveBox from '$lib/components/icons/ArchiveBox.svelte';
	import Check from '$lib/components/icons/Check.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';

	export let className = '';
	export let uiStyle: 'flat' | 'card' = 'flat';
	export let variant: 'default' | 'folder' = 'default';

	export let id;
	export let title;
	export let assistantId: string | null = null;
	export let folderId: string | null = null;
	/**
	 * The folder the chat sits in, shown in the "all chats" list as a short bar
	 * in the folder's colour before the title (the name is the bar's tooltip).
	 */
	export let folderName: string | null = null;
	export let folderDotClass: string | null = null;
	/** Search results include archived chats; they carry this mark. */
	export let archived = false;
	/**
	 * What kind of work this chat is (utils/chat_kinds.py): 'discuss' | 'answer' | 'team' | 'video' | 'image',
	 * or 'answer_dispatch' | 'discuss_dispatch' — an ordinary chat that handed a message to 精答 /
	 * 讨论 (it stands for the run in the history, as a team's chat does, and opens as a chat).
	 */
	export let kind: string | null = null;
	/** Imported from a Hermes session on 'telegram' | 'qqbot' | 'cli' (utils/chat_kinds.py chat_origins). */
	export let origin: string | null = null;
	// A search hit: the words around the match, bolded, and the message to open at.
	export let snippet: string | null = null;
	export let searchText = '';
	export let matchMessageId: string | null = null;
	const KIND_LABEL = CHAT_KIND_LABEL;
	const KIND_TITLE = CHAT_KIND_TITLE;
	export let folderOptions: Array<{
		id: string;
		name: string;
		parent_id?: string | null;
		depth: number;
	}> = [];

	export let selected = false;
	export let shiftKey = false;

	// A 协作台 team working for this chat (or waiting for you): marked like a running Hermes run.
	$: teamState = $teamChatStates.get(id) ?? null;

	$: isFolderVariant = variant === 'folder';

	$: itemShellClass =
		isFolderVariant
			? 'w-full flex justify-between rounded-md border border-transparent px-2.5 py-1.5 text-xsm transition-colors duration-150'
			: uiStyle === 'card'
			? 'w-full flex justify-between rounded-xl border border-transparent px-3 py-2 transition-colors duration-150'
			: 'w-full flex justify-between rounded-[0.625rem] px-2.5 py-[7px] text-xsm transition-colors duration-150';

	$: itemStateClass =
		isFolderVariant
			? id === $chatId || confirmEdit
				? 'bg-[var(--sidebar-active-bg)] text-[var(--sidebar-active-fg)] border-transparent font-medium'
				: selected
					? 'bg-white/70 text-gray-800 border-gray-200/60 dark:bg-gray-900/55 dark:text-gray-200 dark:border-gray-800/70'
					: 'text-gray-600 group-hover:bg-white/70 group-hover:border-gray-200/70 dark:text-gray-300 dark:group-hover:bg-gray-900/55 dark:group-hover:border-gray-800/70'
			: uiStyle === 'card'
			? id === $chatId || confirmEdit
				? 'bg-[var(--sidebar-active-bg)] text-[var(--sidebar-active-fg)] dark:bg-gray-900/60 border-transparent dark:border-gray-800/70 shadow-sm font-medium'
				: selected
					? 'bg-white/65 dark:bg-gray-900/45 border-gray-200/60 dark:border-gray-800/60'
					: 'group-hover:bg-white/60 dark:group-hover:bg-gray-900/40 group-hover:border-gray-200/60 dark:group-hover:border-gray-800/60'
			: id === $chatId || confirmEdit
				? 'bg-[var(--sidebar-active-bg)] text-[var(--sidebar-active-fg)] font-medium'
				: selected
					? 'bg-[var(--sb-row-hover)] text-gray-900 dark:text-gray-100'
					: 'text-gray-700 dark:text-gray-300 group-hover:bg-[var(--sb-row-hover)] group-hover:text-gray-900 dark:group-hover:text-gray-100';

	$: menuFromClass =
		isFolderVariant
			? id === $chatId || confirmEdit
				? 'from-[var(--sidebar-active-bg)]'
				: selected
					? 'from-white/70 dark:from-gray-900/55'
					: 'invisible group-hover:visible from-white/70 dark:from-gray-900/55'
			: uiStyle === 'card'
			? id === $chatId || confirmEdit
				? 'from-[var(--sidebar-active-bg)] dark:from-gray-900/60'
				: selected
					? 'from-white/65 dark:from-gray-900/45'
					: 'invisible group-hover:visible from-white/60 dark:from-gray-900/40'
			: id === $chatId || confirmEdit
				? 'from-[var(--sidebar-active-bg)]'
				: selected
					? 'from-[var(--sb-row-hover)]'
					: 'invisible group-hover:visible from-[var(--sb-row-hover)]';

	$: titleClass = isFolderVariant
		? 'text-left self-center min-w-0 flex-1 overflow-hidden text-ellipsis h-[19px] leading-5'
		: 'text-left self-center min-w-0 flex-1 overflow-hidden text-ellipsis h-[20px]';

	$: menuOffsetClass = isFolderVariant ? 'top-[4px]' : 'top-[6px]';
	$: snippetPieces = snippet ? snippetParts(snippet, searchText) : [];
	$: snippetLayoutClass = snippetPieces.length > 0 ? 'flex-col' : '';

	let mouseOver = false;

	let showShareChatModal = false;
	let confirmEdit = false;

	let chatTitle = title;

	const editChatTitle = async (id, requestedTitle) => {
		if (requestedTitle === '') {
			toast.error($i18n.t('Title cannot be an empty string.'));
		} else {
			const updatedChat = await updateChatTitleById(localStorage.token, id, requestedTitle).catch(
				(error) => {
					toast.error(formatError(error));
					return null;
				}
			);

			if (!updatedChat) {
				return;
			}

			const nextTitle = updatedChat.title ?? requestedTitle;

			if (id === $chatId) {
				_chatTitle.set(nextTitle);
			}

			title = nextTitle;

			chats.update((list) =>
				list?.map((chat) => (chat.id === id ? { ...chat, title: nextTitle } : chat)) ?? list
			);
			pinnedChats.update((list) =>
				list?.map((chat) => (chat.id === id ? { ...chat, title: nextTitle } : chat)) ?? list
			);

			dispatch('title-change', { id, title: nextTitle, chat: updatedChat });
		}
	};

	const cloneChatHandler = async (id) => {
		const res = await cloneChatById(
			localStorage.token,
			id,
			$i18n.t('Clone of {{TITLE}}', {
				TITLE: title
			})
		).catch((error) => {
			toast.error(formatError(error));
			return null;
		});

		if (res) {
			goto(`/c/${res.id}`);

			currentChatPage.set(1);
			await chats.set(await getChatList(localStorage.token, $currentChatPage));
			await pinnedChats.set(await getPinnedChatList(localStorage.token));
		}
	};

	const deleteChatHandler = async (id) => {
		const res = await deleteChatById(localStorage.token, id).catch((error) => {
			toast.error(formatError(error));
			return null;
		});

		if (res) {
			tags.set(await getAllTags(localStorage.token));
			if ($chatId === id) {
				await goto('/');

				await chatId.set('');
				await tick();
			}

			dispatch('change');
		}
	};

	const archiveChatHandler = async (id) => {
		await archiveChatById(localStorage.token, id);

		if ($chatId === id) {
			await goto('/');
			await chatId.set('');
			await tick();
		}

		currentChatPage.set(1);
		await chats.set(await getChatList(localStorage.token, $currentChatPage));
		await pinnedChats.set(await getPinnedChatList(localStorage.token));

		dispatch('change');
	};

	const focusEdit = async (node: HTMLInputElement) => {
		node.focus();
	};

	let itemElement;

	let showDeleteConfirm = false;

	const chatTitleInputKeydownHandler = (e) => {
		if (e.key === 'Enter') {
			e.preventDefault();
			editChatTitle(id, chatTitle);
			confirmEdit = false;
			chatTitle = '';
		} else if (e.key === 'Escape') {
			e.preventDefault();
			confirmEdit = false;
			chatTitle = '';
		}
	};
</script>

<ShareChatModal bind:show={showShareChatModal} chatId={id} />

<DeleteConfirmDialog
	bind:show={showDeleteConfirm}
	title={$i18n.t('Delete chat?')}
	on:confirm={() => {
		deleteChatHandler(id);
	}}
>
	<div class=" text-sm text-gray-500 flex-1 line-clamp-3">
		{$i18n.t('This will delete')} <span class="  font-semibold">{title}</span>.
	</div>
</DeleteConfirmDialog>

<div bind:this={itemElement} class=" w-full {className} relative group">
	{#if confirmEdit}
		<div class="{itemShellClass} {itemStateClass} whitespace-nowrap text-ellipsis">
			<input
				use:focusEdit
				bind:value={chatTitle}
				id="chat-title-input-{id}"
				class=" bg-transparent w-full outline-hidden mr-10"
				on:keydown={chatTitleInputKeydownHandler}
			/>
		</div>
	{:else}
		<a
			class="chat-item-link {itemShellClass} {itemStateClass} whitespace-nowrap text-ellipsis {snippetLayoutClass}"
			href={chatHref(id, kind)}
			aria-current={id === $chatId ? 'page' : undefined}
			data-halo-chat-selected={selected ? 'true' : undefined}
			on:click={() => {
				dispatch('select');
				pendingMessageReveal.set(
					matchMessageId && kind !== 'discuss' ? { chatId: id, messageId: matchMessageId } : null
				);

				if ($selectedAssistantScene && $selectedAssistantScene.id !== assistantId) {
					selectedAssistantScene.set(null);
				}

				if ($mobile) {
					showSidebar.set(false);
				}
			}}
			on:dblclick={() => {
				chatTitle = title;
				confirmEdit = true;
			}}
			on:mouseenter={(e) => {
				mouseOver = true;
			}}
			on:mouseleave={(e) => {
				mouseOver = false;
			}}
			on:focus={(e) => {}}
			draggable="false"
		>
			<div class="flex min-w-0 self-center flex-1 w-full">
				{#if folderName}
					<!-- A short bar at the left edge, so it cannot pass for the round status dots
					     on the right. The negative margin keeps titles aligned with or without it. -->
					<span
						class="-ms-2 me-[5px] h-3 w-[3px] shrink-0 self-center rounded-full opacity-75 {folderDotClass ??
							'bg-gray-400 dark:bg-gray-500'}"
						title={folderName}
						data-halo-chat-folder-dot
					>
						<span class="sr-only">{folderName}</span>
					</span>
				{/if}
				<div dir="auto" class={titleClass}>
					{title}
				</div>
				{#if origin && CHAT_ORIGIN_LABEL[origin]}
					<span
						class="ml-1.5 shrink-0 self-center rounded px-1 py-0.5 text-2xs leading-none text-gray-500 ring-1 ring-inset ring-gray-200 dark:text-gray-400 dark:ring-gray-700"
						title={CHAT_ORIGIN_TITLE[origin]}
						data-halo-chat-origin={origin}
					>
						{CHAT_ORIGIN_LABEL[origin]}
					</span>
				{/if}
				{#if kind && KIND_LABEL[kind]}
					<span
						class="ml-1.5 shrink-0 self-center rounded px-1 py-0.5 text-2xs leading-none text-gray-500 ring-1 ring-inset ring-gray-200 dark:text-gray-400 dark:ring-gray-700"
						title={KIND_TITLE[kind]}
						data-halo-chat-kind={kind}
					>
						{KIND_LABEL[kind]}
					</span>
				{/if}
				{#if archived}
					<span
						class="ml-1.5 shrink-0 self-center rounded px-1 py-0.5 text-2xs leading-none text-gray-500 ring-1 ring-inset ring-gray-200 dark:text-gray-400 dark:ring-gray-700"
						data-halo-chat-archived
					>
						{$i18n.t('Archived')}
					</span>
				{/if}
				{#if $hermesActiveRuns.some((run) => run.chat_id === id && run.awaiting_approval)}
					<span
						class="inline-flex shrink-0 items-center gap-1 self-center ml-1.5 rounded-full px-1.5 py-0.5 text-2xs font-medium leading-none bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-300/80 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-400/30"
						title={$i18n.t('Waiting for your approval')}
						data-halo-chat-state="approval"
					>
						<span class="size-1.5 rounded-full bg-amber-500 dark:bg-amber-400" aria-hidden="true"></span>
						<span>待批</span>
					</span>
				{:else if $activeChatIds.has(id) || $hermesActiveRuns.some((run) => run.chat_id === id)}
					<span
						class="inline-flex shrink-0 items-center gap-1 self-center ml-1.5 rounded-full px-1.5 py-0.5 text-2xs font-medium leading-none bg-primary-50 text-primary-700 ring-1 ring-inset ring-primary-200 dark:bg-primary-500/15 dark:text-primary-300 dark:ring-primary-400/30"
						title={$i18n.t('Running')}
						data-halo-chat-state="running"
					>
						<span class="size-1.5 rounded-full bg-primary-600 dark:bg-primary-400" aria-hidden="true"></span>
						<span>运行中</span>
					</span>
				{:else if teamState === 'review' || teamState === 'attention'}
					<span
						class="inline-flex shrink-0 items-center gap-1 self-center ml-1.5 rounded-full px-1.5 py-0.5 text-2xs font-medium leading-none bg-violet-50 text-violet-700 ring-1 ring-inset ring-violet-200 dark:bg-violet-500/15 dark:text-violet-300 dark:ring-violet-400/30"
						title={teamState === 'review' ? '协作：计划等你批准' : '协作：有事需要你处理'}
						data-halo-chat-state="team-{teamState}"
					>
						<span class="size-1.5 rounded-full bg-violet-600 dark:bg-violet-400" aria-hidden="true"></span>
						<span>{teamState === 'review' ? '待批' : '待处理'}</span>
					</span>
				{:else if teamState === 'running'}
					<span
						class="inline-flex shrink-0 items-center gap-1 self-center ml-1.5 rounded-full px-1.5 py-0.5 text-2xs font-medium leading-none bg-primary-50 text-primary-700 ring-1 ring-inset ring-primary-200 dark:bg-primary-500/15 dark:text-primary-300 dark:ring-primary-400/30"
						title="协作：进行中"
						data-halo-chat-state="team-running"
					>
						<span class="size-1.5 rounded-full bg-primary-600 dark:bg-primary-400" aria-hidden="true"></span>
						<span>协作中</span>
					</span>
				{:else if $hermesUnreadChatIds.has(id)}
					<span
						class="inline-flex shrink-0 items-center gap-1 self-center ml-1.5 rounded-full px-1.5 py-0.5 text-2xs font-medium leading-none bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-400/30"
						title={$i18n.t('Finished, not yet opened')}
						data-halo-chat-state="unread"
					>
						<span class="size-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400" aria-hidden="true"></span>
						<span>未读</span>
					</span>
				{/if}
			</div>
			{#if snippetPieces.length > 0}
				<div
					class="mt-0.5 line-clamp-2 whitespace-normal break-words pr-6 text-xs font-normal leading-[1.35] text-gray-500 dark:text-gray-400"
					data-halo-search-snippet
				>
					{#each snippetPieces as piece}{#if piece.match}<mark
								class="rounded-sm bg-amber-200/70 px-px text-gray-900 dark:bg-amber-400/30 dark:text-amber-100"
								>{piece.text}</mark
							>{:else}{piece.text}{/if}{/each}
				</div>
			{/if}
		</a>
	{/if}

	<!-- svelte-ignore a11y-no-static-element-interactions -->
	<div
		class="chat-actions {menuFromClass} absolute {className === 'pr-2'
			? 'right-[8px]'
			: 'right-0'} {menuOffsetClass} py-0.5 pr-0.5 mr-1.5 pl-5 bg-linear-to-l from-80%

              to-transparent"
		on:mouseenter={(e) => {
			mouseOver = true;
		}}
		on:mouseleave={(e) => {
			mouseOver = false;
		}}
	>
		{#if confirmEdit}
			<div
				class="flex self-center items-center space-x-1.5 z-10 translate-y-[0.5px] -translate-x-[0.5px]"
			>
				<Tooltip content={$i18n.t('Confirm')}>
					<button
						class="self-center rounded-md p-1 -m-1 dark:hover:text-white transition"
						aria-label={$i18n.t('Confirm')}
						on:click={() => {
							editChatTitle(id, chatTitle);
							confirmEdit = false;
							chatTitle = '';
						}}
					>
						<Check className=" size-3.5" strokeWidth="2.5" />
					</button>
				</Tooltip>

				<Tooltip content={$i18n.t('Cancel')}>
					<button
						class="self-center rounded-md p-1 -m-1 dark:hover:text-white transition"
						aria-label={$i18n.t('Cancel')}
						on:click={() => {
							confirmEdit = false;
							chatTitle = '';
						}}
					>
						<XMark strokeWidth="2.5" />
					</button>
				</Tooltip>
			</div>
		{:else if shiftKey && mouseOver}
			<div class=" flex items-center self-center space-x-1.5">
				<Tooltip content={$i18n.t('Archive')} className="flex items-center">
					<button
						class="self-center rounded-md p-1 -m-1 dark:hover:text-white transition"
						aria-label={$i18n.t('Archive')}
						on:click={() => {
							archiveChatHandler(id);
						}}
						type="button"
					>
						<ArchiveBox className="size-4  translate-y-[0.5px]" strokeWidth="2" />
					</button>
				</Tooltip>

				<Tooltip content={$i18n.t('Delete')}>
					<button
						class="self-center rounded-md p-1 -m-1 dark:hover:text-white transition"
						aria-label={$i18n.t('Delete')}
						on:click={() => {
							deleteChatHandler(id);
						}}
						type="button"
					>
						<GarbageBin strokeWidth="2" />
					</button>
				</Tooltip>
			</div>
		{:else}
			<div class="flex self-center space-x-1 z-10">
				<ChatMenu
					chatId={id}
					currentFolderId={folderId}
					{folderOptions}
					cloneChatHandler={() => {
						cloneChatHandler(id);
					}}
					shareHandler={() => {
						showShareChatModal = true;
					}}
					archiveChatHandler={() => {
						archiveChatHandler(id);
					}}
					renameHandler={async () => {
						chatTitle = title;
						confirmEdit = true;

						await tick();
						const input = document.getElementById(`chat-title-input-${id}`);
						if (input) {
							input.focus();
						}
					}}
					deleteHandler={() => {
						showDeleteConfirm = true;
					}}
					onClose={() => {
						dispatch('unselect');
					}}
					on:change={async () => {
						dispatch('change');
					}}
					on:tag={(e) => {
						dispatch('tag', e.detail);
					}}
				>
					<button
						aria-label={$i18n.t('Chat Menu')}
						class="self-center rounded-md dark:hover:text-white transition {$mobile
							? 'p-2 -m-2'
							: 'p-1 -m-1'}"
						on:click={() => {
							dispatch('select');
						}}
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 16 16"
							fill="currentColor"
							class="w-4 h-4"
						>
							<path
								d="M2 8a1.5 1.5 0 1 1 3 0 1.5 1.5 0 0 1-3 0ZM6.5 8a1.5 1.5 0 1 1 3 0 1.5 1.5 0 0 1-3 0ZM12.5 6.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z"
							/>
						</svg>
					</button>
				</ChatMenu>

				{#if id === $chatId}
					<!-- Shortcut support using "delete-chat-button" id -->
					<button
						id="delete-chat-button"
						class="hidden"
						on:click={() => {
							showDeleteConfirm = true;
						}}
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 16 16"
							fill="currentColor"
							class="w-4 h-4"
						>
							<path
								d="M2 8a1.5 1.5 0 1 1 3 0 1.5 1.5 0 0 1-3 0ZM6.5 8a1.5 1.5 0 1 1 3 0 1.5 1.5 0 0 1-3 0ZM12.5 6.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z"
							/>
						</svg>
					</button>
				{/if}
			</div>
		{/if}
	</div>
</div>

<style>
	@media not all and (hover: none) and (pointer: coarse) {
		/* Active and menu-selected rows keep .chat-actions visible on desktop; reserve room so
		   status badges and titles stay clear of the opaque ••• fade box without shrinking touch padding. */
		.chat-item-link[aria-current='page'],
		.chat-item-link[data-halo-chat-selected='true'] {
			padding-inline-end: 2.75rem;
		}
	}

	@media (hover: none) and (pointer: coarse) {
		.chat-actions { visibility: visible; }
		.chat-actions button { min-width: 32px; min-height: 32px; }
		/* the ••• button stays on screen here: keep the title and its marks (协作, 自动 · 精答) clear of
		   the whole action box, not only the button. From the link's right edge the box takes
		   mr-1.5 (6px) + pr-0.5 (2px) + the button's laid-out width (32px less its negative margins:
		   24px, or 16px with $mobile's -m-2) + the pl-5 fade (20px, mostly opaque) = 52px / 44px. */
		.chat-item-link { padding-inline-end: 3.5rem; }
	}
</style>
