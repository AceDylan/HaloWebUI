<script lang="ts">
	import type { Writable } from 'svelte/store';
	import { browser } from '$app/environment';
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import { afterNavigate, goto } from '$app/navigation';
	import { page } from '$app/stores';
	import {
		user,
		chatListRefreshTarget,
		chatListRefreshRevision,
		chats,
		settings,
		chatId,
		tags,
		folders as folderStore,
		showSidebar,
		mobile,
		showArchivedChats,
		showHermesSessions,
		showTaskInbox,
		showOfficialQuotas,
		showBookmarks,
		showCommandPalette,
		selectedAssistantScene,
		pinnedChats,
		scrollPaginationEnabled,
		currentChatPage,
		temporaryChatEnabled,
		channels,
		socket,
		config,
		isApp,
		models,
		modelsStatus,
		requestNewChat
	} from '$lib/stores';
	import { onMount, getContext, tick, onDestroy } from 'svelte';

	const i18n: Writable<any> = getContext('i18n');

	import {
		getChatList,
		getChatListByAssistantId,
		getAllTags,
		getChatListBySearchText,
		getPinnedChatList
	} from '$lib/apis/chats';
	import { createNewFolder, getFolders } from '$lib/apis/folders';
	import { getFolderColor } from '$lib/utils/folder-color';
	import { WEBUI_BASE_URL } from '$lib/constants';
	import { MODELS_ERROR_TOAST_ID, describeModelsError, ensureModels } from '$lib/services/models';
	import { getTimeRange } from '$lib/utils';
	import { getModelChatDisplayName, getModelDisplayParts } from '$lib/utils/model-display';
	import {
		resolveInitialAssistantSectionOpen,
		resolveInitialSidebarOpen,
		resolveSidebarLayout
	} from '$lib/utils/sidebar-layout';

	import OfficialQuotasButton from './Sidebar/OfficialQuotasButton.svelte';
	import UserMenu from './Sidebar/UserMenu.svelte';
	import ChatItem from './Sidebar/ChatItem.svelte';
	import Spinner from '../common/Spinner.svelte';
	import Loader from '../common/Loader.svelte';
	import SearchInput from './Sidebar/SearchInput.svelte';
	import Folder from '../common/Folder.svelte';
	import Plus from '../icons/Plus.svelte';
	import Tooltip from '../common/Tooltip.svelte';
	import Folders from './Sidebar/Folders.svelte';
	import ActiveHermesRuns from './Sidebar/ActiveHermesRuns.svelte';
	import { getChannels, createNewChannel } from '$lib/apis/channels';
	import ChannelItem from './Sidebar/ChannelItem.svelte';
	import ChatBubblePlus from '../icons/ChatBubblePlus.svelte';
	import ChatBubbles from '../icons/ChatBubbles.svelte';
	import Search from '../icons/Search.svelte';
	import FolderIcon from '../icons/Folder.svelte';
	import FolderOpen from '../icons/FolderOpen.svelte';
	import SidebarTeamsLink from './Sidebar/SidebarTeamsLink.svelte';
	import SidebarLibrary from './Sidebar/SidebarLibrary.svelte';
	import { libraryDestinations, teamsDestination, knownModels } from '$lib/utils/destinations';
	import { CHAT_LIST_KINDS, chatListKind, type ChatListKind } from '$lib/utils/chat-kind';
	import LazyModal from '$lib/components/common/LazyModal.svelte';
	import { lazy } from '$lib/utils/lazy-load';

	// The sidebar's dialogs load when first opened (lazy-load.ts), not with every page.
	const dialogs = {
		archived: lazy(() => import('./Sidebar/ArchivedChatsModal.svelte'), { feedback: true }),
		hermesSessions: lazy(() => import('./Sidebar/HermesSessionsModal.svelte'), { feedback: true }),
		taskInbox: lazy(() => import('./Sidebar/TaskInboxModal.svelte'), { feedback: true }),
		quotas: lazy(() => import('./Sidebar/OfficialQuotasModal.svelte'), { feedback: true }),
		history: lazy(() => import('./Sidebar/ChatHistoryModal.svelte'), { feedback: true }),
		bookmarks: lazy(() => import('./Sidebar/BookmarksModal.svelte'), { feedback: true }),
		channel: lazy(() => import('./Sidebar/ChannelModal.svelte'), { feedback: true })
	};

	type SidebarStyle = 'flat' | 'card';
	type SidebarFolder = {
		id: string;
		name: string;
		parent_id?: string | null;
		updated_at: number;
		childrenIds?: string[];
		new?: boolean;
		items?: {
			chats?: Array<{ id: string; title: string; assistant_id?: string | null }>;
		};
		[key: string]: any;
	};
	type SidebarFolderOption = {
		id: string;
		name: string;
		parent_id?: string | null;
		depth: number;
	};
	const SIDEBAR_STYLE_QUERY_KEY = 'sidebarStyle';

	const normalizeSidebarStyle = (style: string | null): SidebarStyle | null => {
		if (style === 'flat' || style === 'card') return style;
		return null;
	};

	let sidebarStyle: SidebarStyle = 'flat';

	// Shown next to "New Chat" (Ctrl/⌘+Shift+O, see (app)/+layout.svelte).
	const shortcutModifier =
		typeof navigator !== 'undefined' && /mac/i.test(navigator.platform ?? '') ? '⌘' : 'Ctrl';

	$: {
		const fromQuery = normalizeSidebarStyle(
			$page?.url?.searchParams?.get(SIDEBAR_STYLE_QUERY_KEY) ?? null
		);
		sidebarStyle = fromQuery ?? 'flat';
	}

	// Layout viewport only. visualViewport shrinks when the on-screen keyboard
	// opens (and on pinch-zoom); following it would flip density / compact mode
	// while typing and unmount the sidebar search box under the user's finger.
	const readViewport = () => {
		if (!browser) return { width: 1280, height: 900 };
		return {
			width: Math.round(window.innerWidth || 0),
			height: Math.round(window.innerHeight || 0)
		};
	};

	const initialViewport = readViewport();
	let viewportWidth = initialViewport.width;
	let viewportHeight = initialViewport.height;
	const initialLayout = resolveSidebarLayout(initialViewport);

	$: layout = resolveSidebarLayout({ width: viewportWidth, height: viewportHeight });
	$: drawer = layout.mode === 'drawer';
	$: foldableOverlay = layout.mode === 'foldable-rail';

	$: iconButtonClass =
		sidebarStyle === 'card'
			? 'halo-rail-btn group flex items-center justify-center rounded-2xl bg-white/85 dark:bg-gray-900/55 border border-gray-200/70 dark:border-gray-800/70 shadow-sm hover:bg-white dark:hover:bg-gray-900/75 hover:shadow-md transition active:scale-[0.98]'
			: 'halo-rail-btn group flex items-center justify-center rounded-xl bg-transparent text-gray-600 dark:text-gray-300 hover:bg-[var(--sb-row-hover)] hover:text-gray-900 dark:hover:text-white transition active:scale-[0.96]';

	$: headerIconButtonClass =
		sidebarStyle === 'card'
			? 'group flex items-center justify-center w-9 h-9 rounded-2xl bg-white/85 dark:bg-gray-900/55 border border-gray-200/70 dark:border-gray-800/70 shadow-sm hover:bg-white dark:hover:bg-gray-900/75 hover:shadow-md transition active:scale-[0.98]'
			: 'group flex items-center justify-center w-8 h-8 rounded-xl bg-transparent text-gray-600 dark:text-gray-300 hover:bg-[var(--sb-row-hover)] hover:text-gray-900 dark:hover:text-white transition active:scale-[0.96]';

	$: actionItemClass =
		sidebarStyle === 'card'
			? 'flex items-center gap-2 rounded-2xl bg-white/70 dark:bg-gray-900/45 border border-gray-200/60 dark:border-gray-800/60 shadow-sm hover:bg-white/85 dark:hover:bg-gray-900/60 hover:shadow-md transition w-full px-3 py-1.5'
			: 'halo-nav-row';

	$: userItemClass =
		sidebarStyle === 'card'
			? 'flex items-center rounded-2xl bg-white/70 dark:bg-gray-900/45 border border-gray-200/60 dark:border-gray-800/60 hover:bg-white/85 dark:hover:bg-gray-900/60 transition w-full px-2 py-1.5'
			: 'halo-user-row halo-user-row--compact';

	$: avatarContainerClass =
		sidebarStyle === 'card'
			? 'halo-rail-avatar shrink-0 w-8 h-8 rounded-full overflow-hidden ring-2 ring-gray-200 dark:ring-gray-700 group-hover:ring-blue-300 dark:group-hover:ring-blue-600 transition'
			: 'halo-rail-avatar shrink-0 w-8 h-8 rounded-full overflow-hidden ring-1 ring-gray-200 dark:ring-gray-700 group-hover:ring-blue-300 dark:group-hover:ring-blue-600 transition';

	$: brandLinkClass =
		sidebarStyle === 'card'
			? 'flex items-center gap-2 px-2 py-1 rounded-2xl bg-white/60 dark:bg-gray-900/40 border border-gray-200/60 dark:border-gray-800/60 hover:bg-white/80 dark:hover:bg-gray-900/55 transition'
			: 'halo-brand';

	let navElement;
	let sidebarScrollContainerElement: HTMLDivElement | null = null;
	let search = '';
	let searchExpanded = false;

	let shiftKey = false;

	let selectedChatId = null;
	let showDropdown = false;
	let showPinnedChat = browser ? localStorage?.showPinnedChat !== 'false' : true;
	let showAssistantSection = browser
		? resolveInitialAssistantSectionOpen(
				localStorage?.getItem?.('showAssistantSection') ?? localStorage?.showAssistantSection,
				initialLayout.compactExpanded
			)
		: true;
	// Folders start collapsed so the chat list is on the first screen; opening
	// the section is remembered.
	let showFolderSection = browser ? localStorage?.showFolderSection === 'true' : false;

	let showCreateChannel = false;
	let showChatHistoryModal = false;

	// "Chats" lists every chat, including the ones inside folders (with the
	// folder name as a badge), unless the person switched the list to the
	// classic ungrouped-only view. Folders keep their own listing either way.
	let showAllChats = browser ? localStorage?.showAllChats !== 'false' : true;

	// Collapsed rail (desktop): the pointer resting on it opens the full
	// sidebar as an overlay — no layout shift, nothing persisted — until it
	// leaves. Off on touch, on mobile, on foldable-rail, and when turned off in Settings.
	let peek = false;
	let peekTimer: ReturnType<typeof setTimeout> | null = null;
	const PEEK_OPEN_DELAY_MS = 220;
	const PEEK_CLOSE_DELAY_MS = 160;
	$: peekEnabled =
		!drawer && !foldableOverlay && !$showSidebar && ($settings?.sidebarPeekOnHover ?? true);
	$: if (!peekEnabled && peek) {
		peek = false;
	}
	$: isFloatingPanel = peek || (foldableOverlay && $showSidebar);
	// What the template renders: the full sidebar or the 60px rail.
	$: expanded = $showSidebar || drawer || peek;
	$: showSearchInput = !layout.compactExpanded || searchExpanded || search.trim().length > 0;
	$: if (!expanded && searchExpanded && search.trim() === '') {
		searchExpanded = false;
	}
	$: if (
		foldableOverlay &&
		$showSidebar &&
		($showOfficialQuotas ||
			$showArchivedChats ||
			$showTaskInbox ||
			$showBookmarks ||
			$showHermesSessions ||
			$showCommandPalette ||
			showChatHistoryModal ||
			showCreateChannel)
	) {
		showSidebar.set(false);
	}

	const clearPeekTimer = () => {
		if (peekTimer) {
			clearTimeout(peekTimer);
			peekTimer = null;
		}
	};

	const onSidebarPointerEnter = (e: PointerEvent) => {
		if (!peekEnabled || e.pointerType === 'touch') return;
		clearPeekTimer();
		peekTimer = setTimeout(() => {
			peekTimer = null;
			if (peekEnabled) peek = true;
		}, PEEK_OPEN_DELAY_MS);
	};

	const onSidebarPointerLeave = () => {
		clearPeekTimer();
		if (!peek) return;
		peekTimer = setTimeout(() => {
			peekTimer = null;
			peek = false;
		}, PEEK_CLOSE_DELAY_MS);
	};

	const toggleSidebar = () => {
		clearPeekTimer();
		peek = false;
		showSidebar.set(!$showSidebar);
	};

	const closeIfFloating = () => {
		if (drawer || foldableOverlay) {
			clearPeekTimer();
			peek = false;
			if ($showSidebar) {
				showSidebar.set(false);
			}
		}
	};

	const toggleSearchInput = async () => {
		if (showSearchInput && search.trim() === '') {
			searchExpanded = false;
			return;
		}
		searchExpanded = true;
		await tick();
		const input = document.querySelector('#chat-search input') as HTMLInputElement | null;
		input?.focus();
	};

	const toggleShowAllChats = async () => {
		showAllChats = !showAllChats;
		localStorage.setItem('showAllChats', `${showAllChats}`);
		chats.set(null);
		await initChatList();
	};

	const folderNameOf = (folderId: string | null | undefined): string | null => {
		if (!folderId) return null;
		return folders[folderId]?.name ?? null;
	};

	const folderDotOf = (folderId: string | null | undefined): string | null => {
		if (!folderId || !folders[folderId]) return null;
		return getFolderColor(folderId, folders).dot;
	};

	// The history's type filter (精答 / 讨论 / 协作 / 生图 / 视频, chips above the list): the server
	// lists one kind across folders and pinned chats (GET /chats/?kind=), so the folders and pinned
	// sections step aside as they do for a search. A search or an assistant's chats are lists of
	// their own: the chips are hidden and the filter waits until they are gone. Memory only.
	$: availableModels = knownModels($models, $modelsStatus);
	$: libraryKeys = new Set(libraryDestinations($config, $user, availableModels).map(item => item.key));
	$: kindChips = CHAT_LIST_KINDS.filter(({key}) =>
		key === $chatListKind || ($chats as {kind?:string}[] | null)?.some(row => row.kind === key) ||
		(key === 'team' ? !!teamsDestination($config, $user, availableModels) :
		 libraryKeys.has(key === 'image' ? 'studio' : key)));
	$: showKindChips = !search && !$selectedAssistantScene;
	$: listKind = showKindChips ? $chatListKind : null;
	// a flat list of results: no channels, assistants, folders, running or pinned sections
	$: flatList = !!search || !!listKind;
	$: kindEmptyText = CHAT_LIST_KINDS.find((chip) => chip.key === listKind)?.empty ?? '';
	// (the chats store is typed for its empty start)
	$: listedCount = (($chats as unknown as unknown[] | null) ?? []).length;
	$: if ($config && $chatListKind && !kindChips.some((chip) => chip.key === $chatListKind)) {
		void pickListKind(null);
	}

	// Pagination variables
	let chatListLoading = false;
	let allChatsLoaded = false;
	// Bumped whenever the list starts over: a page asked for before that is dropped.
	let listGeneration = 0;
	let assistantScenes = [];
	let folders: Record<string, SidebarFolder> = {};
	let folderOptions: SidebarFolderOption[] = [];
	let newFolderId: string | null = null;

	const isAssistantSceneModel = (model) => {
		const baseModelId = model?.base_model_id ?? model?.info?.base_model_id ?? null;
		const meta = model?.meta ?? model?.info?.meta ?? {};
		const isActive = model?.is_active ?? model?.info?.is_active ?? true;

		return Boolean(baseModelId) && meta?.hidden !== true && isActive !== false;
	};

	const getAssistantScenes = (modelList = []) =>
		(modelList ?? [])
			.filter((model) => isAssistantSceneModel(model))
			.sort((a, b) =>
				getModelChatDisplayName(a).localeCompare(getModelChatDisplayName(b), undefined, {
					numeric: true,
					sensitivity: 'base'
				})
			);

	$: assistantScenes = getAssistantScenes($models ?? []);

	$: if (
		$modelsStatus === 'ready' &&
		$selectedAssistantScene &&
		!assistantScenes.some((model) => model.id === $selectedAssistantScene?.id)
	) {
		selectedAssistantScene.set(null);
	}

	const loadAssistantScenes = async () => {
		await ensureModels(localStorage.token, { reason: 'sidebar-assistants' }).catch((error) => {
			toast.error(`${$i18n.t('Failed to load models')}: ${describeModelsError(error)}`, {
				id: MODELS_ERROR_TOAST_ID
			});
			return [];
		});

		if (
			$modelsStatus === 'ready' &&
			$selectedAssistantScene &&
			!assistantScenes.some((model) => model.id === $selectedAssistantScene?.id)
		) {
			selectedAssistantScene.set(null);
		}
	};

	const enterAssistantScene = async (assistant) => {
		selectedChatId = null;
		selectedAssistantScene.set(assistant);
		await chatId.set('');
		await goto('/');

		closeIfFloating();
	};

	// Going to 协作台 or to the library (精答 / 讨论 / 生图 / 视频 / 助手 / 提示词 / 定时) leaves the open chat.
	const leaveChatForMode = () => {
		selectedChatId = null;
		chatId.set('');
		selectedAssistantScene.set(null);
		closeIfFloating();
	};

	const startSidebarNewChat = async () => {
		selectedChatId = null;
		selectedAssistantScene.set(null);
		requestNewChat({ source: 'sidebar' });

		if ($page.url.pathname !== '/' && !$page.url.pathname.startsWith('/c/')) {
			await goto('/');
		}

		closeIfFloating();
	};

	const initChannels = async () => {
		await channels.set(await getChannels(localStorage.token));
	};

	const buildFolderOptions = (sourceFolders: Record<string, SidebarFolder>) => {
		const result: SidebarFolderOption[] = [];
		const childrenByParent = new Map<string | null, SidebarFolder[]>();

		for (const folder of Object.values(sourceFolders)) {
			if (!folder?.id || !folder?.name) {
				continue;
			}
			const parentId = folder.parent_id ?? null;
			childrenByParent.set(parentId, [...(childrenByParent.get(parentId) ?? []), folder]);
		}

		for (const children of childrenByParent.values()) {
			children.sort((a, b) =>
				a.name.localeCompare(b.name, undefined, {
					numeric: true,
					sensitivity: 'base'
				})
			);
		}

		const append = (parentId: string | null, depth: number) => {
			for (const folder of childrenByParent.get(parentId) ?? []) {
				result.push({
					id: folder.id,
					name: folder.name,
					parent_id: folder.parent_id ?? null,
					depth
				});
				append(folder.id, depth + 1);
			}
		};

		append(null, 0);
		return result;
	};

	const initFolders = async () => {
		const folderList = await getFolders(localStorage.token).catch((error) => {
			toast.error(formatError(error));
			return [];
		});

		await folderStore.set(folderList.sort((a, b) => b.updated_at - a.updated_at));

		const nextFolders: Record<string, SidebarFolder> = {};
		for (const folder of folderList) {
			nextFolders[folder.id] = {
				...(nextFolders[folder.id] || {}),
				...folder
			};

			if (newFolderId && folder.id === newFolderId) {
				nextFolders[folder.id].new = true;
				newFolderId = null;
			}
		}

		for (const folder of folderList) {
			if (!folder.parent_id) {
				continue;
			}

			if (!nextFolders[folder.parent_id]) {
				continue;
			}

			nextFolders[folder.parent_id].childrenIds = nextFolders[folder.parent_id].childrenIds
				? [...nextFolders[folder.parent_id].childrenIds, folder.id]
				: [folder.id];
		}

		folders = nextFolders;
		folderOptions = buildFolderOptions(nextFolders);
	};

	const createFolder = async (name = 'New chat folder') => {
		name = name.trim();
		if (name === '') {
			toast.error($i18n.t('Folder name cannot be empty.'));
			return;
		}

		const rootFolders = Object.values(folders).filter((folder) => folder.parent_id === null);
		if (rootFolders.find((folder) => folder.name.toLowerCase() === name.toLowerCase())) {
			let i = 1;
			while (
				rootFolders.find((folder) => folder.name.toLowerCase() === `${name} ${i}`.toLowerCase())
			) {
				i++;
			}

			name = `${name} ${i}`;
		}

		const res = await createNewFolder(localStorage.token, name).catch((error) => {
			toast.error(formatError(error));
			return null;
		});

		if (res) {
			newFolderId = res.id;
			showFolderSection = true;
			localStorage.setItem('showFolderSection', 'true');
			await initFolders();
		}
	};

	// Several triggers fire together on page load and after edits (the scene
	// subscription, refresh events, folder changes). One load runs at a time;
	// calls made meanwhile collapse into a single reload after it, which every
	// caller awaits.
	let chatListLoad: Promise<void> | null = null;
	let chatListReloadQueued = false;

	const initChatList = () => {
		if (chatListLoad) {
			chatListReloadQueued = true;
			return chatListLoad;
		}
		chatListLoad = (async () => {
			try {
				do {
					chatListReloadQueued = false;
					await loadChatList();
				} while (chatListReloadQueued);
			} finally {
				chatListLoad = null;
			}
		})();
		return chatListLoad;
	};

	const loadChatList = async () => {
		const generation = ++listGeneration;
		chatListLoading = false;
		const metadata = Promise.allSettled([
			getAllTags(localStorage.token).then((rows) => tags.set(rows)),
			getPinnedChatList(localStorage.token).then((rows) => pinnedChats.set(rows)),
			search ? Promise.resolve() : initFolders()
		]);
		currentChatPage.set(1);
		allChatsLoaded = false;

		let nextChats = [];
		if (!search && $selectedAssistantScene?.id) {
			nextChats = await getChatListByAssistantId(localStorage.token, $selectedAssistantScene.id);
		} else if (search) {
			nextChats = await getChatListBySearchText(localStorage.token, search, $currentChatPage);
		} else {
			nextChats = await getChatList(localStorage.token, $currentChatPage, {
				includeFolders: showAllChats,
				kind: $chatListKind
			});
		}

		// Enable pagination (also for a search that started while this list was being read)
		scrollPaginationEnabled.set(true);
		if (generation !== listGeneration) return;
		await chats.set(promoteChatToTop($chatListRefreshTarget, nextChats));

		for (const result of await metadata) {
			if (result.status === 'rejected') console.warn('Sidebar metadata unavailable', result.reason);
		}
	};

	const loadMoreChats = async () => {
		chatListLoading = true;
		const generation = listGeneration;

		currentChatPage.set($currentChatPage + 1);

		let newChatList = [];

		if (!search && $selectedAssistantScene?.id) {
			newChatList = await getChatListByAssistantId(
				localStorage.token,
				$selectedAssistantScene.id,
				$currentChatPage
			);
		} else if (search) {
			newChatList = await getChatListBySearchText(localStorage.token, search, $currentChatPage);
		} else {
			newChatList = await getChatList(localStorage.token, $currentChatPage, {
				includeFolders: showAllChats,
				kind: $chatListKind
			});
		}

		// the list started over meanwhile (another filter): this page belongs to the old one
		if (generation !== listGeneration) return;

		// once the bottom of the list has been reached (no results) there is no need to continue querying
		allChatsLoaded = newChatList.length === 0;
		await chats.set([...($chats ? $chats : []), ...newChatList]);

		chatListLoading = false;
	};

	let searchDebounceTimeout;
	let lastHandledChatListRefreshRevision = 0;

	const normalizeChatListItem = (chat) => ({
		...chat,
		time_range: getTimeRange(chat.updated_at)
	});

	const canPromoteChatInCurrentContext = (chat) => {
		if (!chat || search) {
			return false;
		}

		if ($selectedAssistantScene?.id) {
			return chat.assistant_id === $selectedAssistantScene.id;
		}

		// A filtered list is read again from the server: the chat may not be of that kind.
		if ($chatListKind) {
			return false;
		}

		// The ungrouped-only view does not list a chat that sits in a folder.
		if (!showAllChats && chat.folder_id) {
			return false;
		}

		return true;
	};

	const promoteChatToTop = (chat, list = $chats ?? []) => {
		if (!chat || !canPromoteChatInCurrentContext(chat)) {
			return list ?? [];
		}

		const normalizedChat = normalizeChatListItem(chat);
		const rest = (list ?? []).filter((item) => item.id !== normalizedChat.id);
		return [normalizedChat, ...rest];
	};

	const scrollChatsToTop = () => {
		requestAnimationFrame(() => {
			sidebarScrollContainerElement?.scrollTo({ top: 0, behavior: 'auto' });
		});
	};

	const pickListKind = async (kind: ChatListKind | null) => {
		if (($chatListKind ?? null) === kind) return;
		chatListKind.set(kind);
		listGeneration += 1;
		allChatsLoaded = false;
		chats.set(null);
		sidebarScrollContainerElement?.scrollTo?.({ top: 0, behavior: 'auto' });
		await initChatList();
	};

	let searchFailed = false;
	const searchDebounceHandler = () => {
		const generation = ++listGeneration;
		const query = search;
		chatListLoading = false;
		searchFailed = false;
		chats.set(null);
		if (searchDebounceTimeout) clearTimeout(searchDebounceTimeout);
		if (!query) {
			void initChatList();
			return;
		}
		searchDebounceTimeout = setTimeout(async () => {
			if (generation !== listGeneration) return;
			allChatsLoaded = false;
			currentChatPage.set(1);
			try {
				const rows = await getChatListBySearchText(localStorage.token, query);
				if (generation !== listGeneration) return;
				allChatsLoaded = rows.length === 0;
				chats.set(rows);
			} catch {
				if (generation !== listGeneration) return;
				allChatsLoaded = true;
				searchFailed = true;
				chats.set([]);
			}
		}, 200);
	};

	$: if (typeof localStorage !== 'undefined') {
		$selectedAssistantScene;
		if (!search) {
			void initChatList();
		}
	}

	$: if (typeof localStorage !== 'undefined') {
		const refreshRevision = $chatListRefreshRevision;
		if (
			refreshRevision > 0 &&
			refreshRevision !== lastHandledChatListRefreshRevision
		) {
			lastHandledChatListRefreshRevision = refreshRevision;
			if ($chatListRefreshTarget) {
				chats.update((list) => promoteChatToTop($chatListRefreshTarget, list ?? []));
				scrollChatsToTop();
			}

			void (async () => {
				await initChatList();
				if ($chatListRefreshTarget) {
					scrollChatsToTop();
					chatListRefreshTarget.set(null);
				}
			})();
		}
	}

	const tagEventHandler = async (type, tagName, chatId) => {
		console.log(type, tagName, chatId);
		if (type === 'delete') {
			initChatList();
		} else if (type === 'add') {
			initChatList();
		}
	};

	let touchstart;
	let touchend;

	function checkDirection() {
		const screenWidth = window.innerWidth;
		const swipeDistance = Math.abs(touchend.screenX - touchstart.screenX);
		if (touchstart.clientX < 40 && swipeDistance >= screenWidth / 8) {
			if (touchend.screenX < touchstart.screenX) {
				showSidebar.set(false);
			}
			if (touchend.screenX > touchstart.screenX) {
				showSidebar.set(true);
			}
		}
	}

	const onTouchStart = (e) => {
		touchstart = e.changedTouches[0];
		console.log(touchstart.clientX);
	};

	const onTouchEnd = (e) => {
		touchend = e.changedTouches[0];
		checkDirection();
	};

	const onKeyDown = (e) => {
		if (e.key === 'Shift') {
			shiftKey = true;
		}
		if (e.key === 'Escape') {
			if (peek) {
				clearPeekTimer();
				peek = false;
			} else if (foldableOverlay && $showSidebar) {
				showSidebar.set(false);
			}
		}
	};

	const onKeyUp = (e) => {
		if (e.key === 'Shift') {
			shiftKey = false;
		}
	};

	const onFocus = () => {
		shiftKey = false;
	};

	const onBlur = () => {
		shiftKey = false;
		selectedChatId = null;
	};

	const onVisibilityChange = () => {
		if (document.hidden) {
			onBlur();
		}
	};

	const getStoredAssistantSection = () =>
		localStorage?.getItem?.('showAssistantSection') ?? localStorage?.showAssistantSection;

	let lastPersistDesktop: boolean | null = null;
	let unsubscribeMobile: (() => void) | null = null;
	let unsubscribeShowSidebar: (() => void) | null = null;

	const applyViewport = (forceSync = false) => {
		const next = readViewport();
		viewportWidth = next.width;
		viewportHeight = next.height;
		const nextLayout = resolveSidebarLayout(next);
		const crossedDesktopBoundary =
			lastPersistDesktop !== null &&
			lastPersistDesktop !== nextLayout.persistDesktopPreference;
		lastPersistDesktop = nextLayout.persistDesktopPreference;

		const storedAssistant = getStoredAssistantSection();
		if (storedAssistant !== 'true' && storedAssistant !== 'false') {
			showAssistantSection = resolveInitialAssistantSectionOpen(
				storedAssistant,
				nextLayout.compactExpanded
			);
		}

		if (forceSync || crossedDesktopBoundary) {
			const targetOpen = resolveInitialSidebarOpen(nextLayout, localStorage.sidebar);
			if ($showSidebar !== targetOpen) {
				showSidebar.set(targetOpen);
			}
		}
	};

	const onViewportResize = () => {
		applyViewport(false);
	};

	if (typeof afterNavigate === 'function') {
		afterNavigate(() => {
			clearPeekTimer();
			peek = false;
			if (foldableOverlay && $showSidebar) {
				showSidebar.set(false);
			}
		});
	}

	onMount(async () => {
		showPinnedChat = localStorage?.showPinnedChat ? localStorage.showPinnedChat === 'true' : true;
		showFolderSection = localStorage?.showFolderSection === 'true';
		showAssistantSection = resolveInitialAssistantSectionOpen(
			getStoredAssistantSection(),
			resolveSidebarLayout(readViewport()).compactExpanded
		);

		// Desktop (>= 900px) restores and persists localStorage.sidebar.
		// Mobile (< 600px) and foldable-rail (600-899px) start collapsed and never
		// overwrite the desktop preference, so switching back to desktop restores it.
		applyViewport(true);

		unsubscribeMobile = mobile.subscribe(() => {
			const current = readViewport();
			viewportWidth = current.width;
			viewportHeight = current.height;
			const currentLayout = resolveSidebarLayout(current);

			if (currentLayout.mode === 'drawer') {
				if ($showSidebar) {
					showSidebar.set(false);
				}
				return;
			}

			const navEl = document.getElementsByTagName('nav')[0];
			if (navEl) {
				navEl.style['-webkit-app-region'] = 'drag';
			}

			const targetOpen = resolveInitialSidebarOpen(currentLayout, localStorage.sidebar);
			if ($showSidebar !== targetOpen) {
				showSidebar.set(targetOpen);
			}
		});

		unsubscribeShowSidebar = showSidebar.subscribe((value) => {
			const currentLayout = resolveSidebarLayout(readViewport());
			if (currentLayout.persistDesktopPreference) {
				localStorage.sidebar = value;
			}

			// nav element is not available on the first render
			const navEl = document.getElementsByTagName('nav')[0];

			if (navEl) {
				if (drawer) {
					if (!value) {
						navEl.style['-webkit-app-region'] = 'drag';
					} else {
						navEl.style['-webkit-app-region'] = 'no-drag';
					}
				} else {
					navEl.style['-webkit-app-region'] = 'drag';
				}
			}
		});

		window.addEventListener('resize', onViewportResize);

		window.addEventListener('keydown', onKeyDown);
		window.addEventListener('keyup', onKeyUp);

		window.addEventListener('touchstart', onTouchStart);
		window.addEventListener('touchend', onTouchEnd);

		window.addEventListener('focus', onFocus);
		window.addEventListener('blur', onBlur);
		document.addEventListener('visibilitychange', onVisibilityChange);

		await initChannels();
		// The chat list itself is loaded by the `$selectedAssistantScene` block
		// above, which runs on init.
		await loadAssistantScenes();
	});

	onDestroy(() => {
		listGeneration++;
		clearTimeout(searchDebounceTimeout);
		clearPeekTimer();
		unsubscribeMobile?.();
		unsubscribeMobile = null;
		unsubscribeShowSidebar?.();
		unsubscribeShowSidebar = null;

		window.removeEventListener('resize', onViewportResize);

		window.removeEventListener('keydown', onKeyDown);
		window.removeEventListener('keyup', onKeyUp);

		window.removeEventListener('touchstart', onTouchStart);
		window.removeEventListener('touchend', onTouchEnd);

		window.removeEventListener('focus', onFocus);
		window.removeEventListener('blur', onBlur);
		document.removeEventListener('visibilitychange', onVisibilityChange);
	});
</script>

<LazyModal
	modal={dialogs.hermesSessions}
	bind:show={$showHermesSessions}
	on:change={async () => {
		await initChatList();
	}}
/>

<LazyModal
	modal={dialogs.taskInbox}
	bind:show={$showTaskInbox}
	on:change={async () => {
		await initChatList();
	}}
/>

<LazyModal modal={dialogs.quotas} bind:show={$showOfficialQuotas} />

<LazyModal
	modal={dialogs.archived}
	bind:show={$showArchivedChats}
	on:change={async () => {
		await initChatList();
	}}
/>

<LazyModal modal={dialogs.history} bind:show={showChatHistoryModal} on:change={() => void initChatList()} />

<LazyModal modal={dialogs.bookmarks} bind:show={$showBookmarks} />

<LazyModal
	modal={dialogs.channel}
	bind:show={showCreateChannel}
	onSubmit={async ({ name, access_control }) => {
		const res = await createNewChannel(localStorage.token, {
			name: name,
			access_control: access_control
		}).catch((error) => {
			toast.error(formatError(error));
			return null;
		});

		if (res) {
			$socket.emit('join-channels', { auth: { token: $user?.token } });
			await initChannels();
			showCreateChannel = false;
		}
	}}
/>

<!-- svelte-ignore a11y-no-static-element-interactions -->

<!-- 移动端 / 折叠屏浮层遮罩 -->
{#if $showSidebar && (drawer || foldableOverlay)}
	<div
		data-halo-sidebar-backdrop
		class="{$isApp
			? 'ml-[4.5rem] md:ml-0 '
			: ''}fixed inset-0 z-40 w-full h-full flex justify-center overflow-hidden overscroll-contain {drawer
			? 'md:hidden bg-black/60'
			: 'bg-black/20'}"
		on:click={() => {
			showSidebar.set(false);
		}}
	/>
{/if}

<div
	bind:this={navElement}
	id="sidebar"
	role="navigation"
	aria-label={$i18n.t('Chat sidebar')}
	class="h-screen max-h-[100dvh] select-none
		{$isApp ? `ml-[4.5rem] md:ml-0 ` : ''}
		shrink-0 {drawer ? 'bg-gray-50' : 'bg-gray-50/80 backdrop-blur-xl'} border-r border-gray-200/50 dark:border-white/[0.08] text-gray-900 dark:text-gray-200
		text-sm fixed min-[600px]:relative z-50 top-0 left-0 {isFloatingPanel
		? 'overflow-visible'
		: 'overflow-hidden'} transform-gpu transition-[width,max-width,transform,visibility] duration-300 ease-in-out
		will-change-transform {!drawer
		? $showSidebar && !foldableOverlay
			? 'w-[260px] max-w-[260px] translate-x-0'
			: 'w-[60px] max-w-[60px] translate-x-0'
		: $showSidebar
			? 'w-[260px] max-w-[260px] translate-x-0'
			: 'w-[260px] max-w-[260px] -translate-x-full invisible'}"
	style="will-change: {drawer ? 'transform' : 'width, transform'};"
	data-state={foldableOverlay && $showSidebar
		? 'overlay'
		: $showSidebar
			? 'expanded'
			: peek
				? 'peek'
				: drawer
					? 'hidden'
					: 'collapsed'}
	data-sidebar-mode={layout.mode}
	data-rail-density={layout.railDensity}
	data-compact-expanded={layout.compactExpanded ? 'true' : 'false'}
	data-halo-drawer={drawer ? 'true' : undefined}
	data-style={sidebarStyle}
	on:pointerenter={onSidebarPointerEnter}
	on:pointerleave={onSidebarPointerLeave}
>
	<!-- While peeking or in foldable overlay, the panel floats over the page at full width;
	     the rail keeps its 60px in the layout underneath. -->
	<div
		class="{!expanded && layout.railDensity === 'tight'
			? 'py-1'
			: 'py-1.5'} flex flex-col h-full max-h-[100dvh] min-h-0 overflow-x-hidden z-50 transition-all duration-300 ease-in-out
			{expanded ? 'w-[260px]' : 'w-[60px]'} {isFloatingPanel
			? 'absolute top-0 left-0 border-r border-[var(--surface-border)] bg-[var(--frame-bg)] shadow-lg dark:border-white/[0.08] dark:bg-[var(--surface-raised)] dark:shadow-2xl'
			: ''}"
	>
		<!-- 顶栏：Logo + 搜索切换(紧凑态) + 折叠按钮 -->
		<div
			class="shrink-0 flex items-center justify-between px-2 {expanded
				? ''
				: 'flex-col'}"
		>
			{#if expanded}
				<!-- 展开状态：Logo左边，操作按钮右边 -->
				<a
					href="/?fresh-chat=true"
					class={brandLinkClass}
					on:click|preventDefault={async () => {
						selectedChatId = null;
						selectedAssistantScene.set(null);
						await goto('/?fresh-chat=true');
						closeIfFloating();
					}}
					draggable="false"
				>
					<svg
						class="halo-mark text-gray-900 dark:text-white"
						viewBox="0 0 120 120"
						xmlns="http://www.w3.org/2000/svg"
						aria-hidden="true"
					>
						<defs>
							<linearGradient id="halo-mark-spectrum" x1="0" y1="0" x2="1" y2="1">
								<stop offset="0" stop-color="var(--halo-ion)" />
								<stop offset="0.55" stop-color="var(--halo-violet)" />
								<stop offset="1" stop-color="var(--halo-solar)" />
							</linearGradient>
						</defs>
						<path class="halo-mark__ring" d="M60 17 A43 43 0 1 1 17 60" />
						<path class="halo-mark__glow" d="M60 17 A43 43 0 1 1 17 60" />
						<circle class="halo-mark__core" cx="60" cy="60" r="13" />
					</svg>
					<span class="halo-wordmark">Halo<span>WebUI</span></span>
				</a>
				<div class="flex items-center gap-1">
					<button type="button" class={headerIconButtonClass} aria-label="全局搜索" title="全局搜索"
						data-sidebar-global on:click={() => { peek = false; showCommandPalette.set(true); }}>
						<Search className="size-[18px]" strokeWidth="2" />
					</button>
					{#if layout.compactExpanded}
						<Tooltip content="筛选对话">
							<button
								type="button"
								class="{headerIconButtonClass} {showSearchInput
									? 'bg-[var(--sb-row-hover)] text-gray-900 dark:text-white'
									: ''}"
								on:click={toggleSearchInput}
								aria-label="筛选对话"
								aria-expanded={showSearchInput}
								aria-pressed={showSearchInput}
								data-sidebar-search-toggle
							>
								<svg class="size-[18px]" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 5h16M5 10h10M8 15h4"/></svg>
							</button>
						</Tooltip>
					{/if}
					<Tooltip
						content="{$i18n.t($showSidebar ? 'Collapse sidebar' : 'Expand sidebar')} · {$i18n.t(
							'Toggle with Ctrl+Shift+S'
						)}"
					>
						<button
							id="sidebar-collapse-button"
							class={headerIconButtonClass}
							on:click={toggleSidebar}
							aria-label={$i18n.t($showSidebar ? 'Collapse sidebar' : 'Expand sidebar')}
						>
							<svg
								xmlns="http://www.w3.org/2000/svg"
								fill="none"
								viewBox="0 0 24 24"
								stroke-width="1.75"
								stroke="currentColor"
								class="size-[18px]"
							>
								<rect x="3" y="4" width="18" height="16" rx="2" />
								<path stroke-linecap="round" stroke-linejoin="round" d="M9 4v16" />
								{#if $showSidebar}
									<path stroke-linecap="round" stroke-linejoin="round" d="M16 8l-3 4 3 4" />
								{:else}
									<path stroke-linecap="round" stroke-linejoin="round" d="M12 8l3 4-3 4" />
								{/if}
							</svg>
						</button>
					</Tooltip>
				</div>
			{:else}
				<!-- 折叠状态：顶锚品牌标，悬停或触屏下显示展开图标。 -->
				<Tooltip
					content="{$i18n.t($showSidebar ? 'Collapse sidebar' : 'Expand sidebar')} · {$i18n.t(
						'Toggle with Ctrl+Shift+S'
					)}"
				>
					<button
						id="sidebar-collapse-button"
						class="{iconButtonClass} halo-rail-toggle"
						on:click={toggleSidebar}
						aria-label={$i18n.t($showSidebar ? 'Collapse sidebar' : 'Expand sidebar')}
					>
						<svg
							class="halo-mark halo-rail-toggle__mark text-gray-900 dark:text-white"
							viewBox="0 0 120 120"
							xmlns="http://www.w3.org/2000/svg"
							aria-hidden="true"
						>
							<path class="halo-mark__ring" d="M60 17 A43 43 0 1 1 17 60" />
							<circle class="halo-mark__core" cx="60" cy="60" r="13" />
						</svg>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							fill="none"
							viewBox="0 0 24 24"
							stroke-width="1.75"
							stroke="currentColor"
							class="size-5 halo-rail-toggle__icon"
						>
							<rect x="3" y="4" width="18" height="16" rx="2" />
							<path stroke-linecap="round" stroke-linejoin="round" d="M9 4v16" />
							{#if $showSidebar}
								<path stroke-linecap="round" stroke-linejoin="round" d="M16 8l-3 4 3 4" />
							{:else}
								<path stroke-linecap="round" stroke-linejoin="round" d="M12 8l3 4-3 4" />
							{/if}
						</svg>
					</button>
				</Tooltip>
			{/if}
		</div>

		{#if expanded}
			<!-- 主动作双联行：新对话 + 协作并排（没开协作台时新对话占满整行） -->
			<div
				class="shrink-0 flex items-center gap-1.5 text-gray-700 dark:text-gray-200 px-2 {layout.compactExpanded
					? 'mt-1 mb-1'
					: 'mt-1.5 mb-1.5'}"
				data-sidebar-primary-actions
			>
				<a
					id="sidebar-new-chat-button"
					class={actionItemClass +
						' flex-1 min-w-0 no-drag-region' +
						(sidebarStyle === 'flat' ? ' halo-new-chat' : '')}
					href="/"
					draggable="false"
					aria-label={$i18n.t('New Chat')}
					on:click|preventDefault={startSidebarNewChat}
				>
					<ChatBubblePlus className="size-[18px] shrink-0" strokeWidth="2" />
					<span class="text-sm font-medium whitespace-nowrap truncate">{$i18n.t('New Chat')}</span>
					{#if !layout.compactExpanded}
						<span class="halo-kbd" aria-hidden="true">{shortcutModifier}⇧O</span>
					{/if}
				</a>
				<SidebarTeamsLink
					buttonClass={sidebarStyle === 'card' ? 'rounded-2xl' : ''}
					onNavigate={leaveChatForMode}
				/>
			</div>
			<!-- 资料库：精答 / 讨论 / 生图 / 视频 工作台，助手 / 提示词 / 定时。对话里仍可用输入框的「方式」发起精答、讨论、协作。 -->
			<SidebarLibrary dense={layout.compactExpanded} onNavigate={leaveChatForMode} />
		{/if}

		{#if !expanded}
			<div
				class="flex-1 min-h-0 overflow-y-auto scrollbar-hidden px-2 flex flex-col items-center halo-rail-stack text-gray-700 dark:text-gray-200 {layout.railDensity ===
				'tight'
					? 'mt-0.5'
					: layout.railDensity === 'compact'
						? 'mt-1'
						: 'mt-1.5'}"
			>
				<Tooltip content={$i18n.t('New Chat')}>
					<a
						id="sidebar-new-chat-button"
						class={iconButtonClass +
							' no-drag-region' +
							(sidebarStyle === 'flat' ? ' halo-rail-new-chat' : '')}
						href="/"
						draggable="false"
						aria-label={$i18n.t('New Chat')}
						on:click|preventDefault={startSidebarNewChat}
					>
						<ChatBubblePlus className="size-5" strokeWidth="2" />
					</a>
				</Tooltip>

				<Tooltip content="搜索（Ctrl/⌘ K）">
					<button
						type="button"
						class={iconButtonClass}
						on:click={() => {
							clearPeekTimer();
							peek = false;
							showCommandPalette.set(true);
						}}
						aria-label={$i18n.t('Search')}
						data-sidebar-command-palette
					>
						<Search className="size-5" strokeWidth="2" />
					</button>
				</Tooltip>

				<div class="halo-rail-divider" aria-hidden="true" />

				<SidebarTeamsLink compact buttonClass={iconButtonClass} onNavigate={leaveChatForMode} />

				<SidebarLibrary
					compact
					{iconButtonClass}
					onNavigate={leaveChatForMode}
					onOpen={() => {
						clearPeekTimer();
						peek = false;
					}}
				/>

				<Tooltip content={$i18n.t('Chat History')}>
					<button
						type="button"
						class={iconButtonClass}
						on:click={() => {
							showChatHistoryModal = true;
						}}
						aria-label={$i18n.t('Chat History')}
					>
						<ChatBubbles className="size-5" strokeWidth="2" />
					</button>
				</Tooltip>

				<ActiveHermesRuns
					compact
					buttonClass={iconButtonClass}
					onOpen={() => {
						clearPeekTimer();
						peek = false;
					}}
				/>
			</div>
		{/if}

		{#if expanded && showSearchInput}
			<div class="shrink-0 relative {$temporaryChatEnabled ? 'opacity-20' : ''}">
				{#if $temporaryChatEnabled}
					<div class="absolute z-40 w-full h-full flex justify-center"></div>
				{/if}

				<SearchInput
					bind:value={search}
					uiStyle={sidebarStyle}
					dense={layout.compactExpanded}
					autoFocus={searchExpanded && layout.compactExpanded}
					on:input={searchDebounceHandler}
					on:escape={() => {
						if (layout.compactExpanded && search.trim() === '') {
							searchExpanded = false;
						}
					}}
					placeholder="筛选对话"
					showClearButton={true}
				/>
			</div>
		{/if}

		{#if expanded && showKindChips}
			<!-- 按类型筛选历史：全部 · 精答 · 讨论 · 协作 · 生图 · 视频。窄时横向滚动；筛选时列表跨分组、含置顶。 -->
			<div
				class="shrink-0 flex items-center gap-1 overflow-x-auto scrollbar-hidden px-2 {layout.compactExpanded
					? 'pt-0.5 pb-1'
					: 'pt-1 pb-1.5'} {$temporaryChatEnabled ? 'pointer-events-none opacity-20' : ''}"
				role="group"
				aria-label="按类型筛选对话"
				data-sidebar-kind-filter
			>
				{#each [{ key: null, label: '全部' }, ...kindChips] as chip (chip.key ?? 'all')}
					{@const active = ($chatListKind ?? null) === chip.key}
					<button
						type="button"
						class="halo-kind-chip grow shrink-0 whitespace-nowrap rounded-full px-1.5 text-center text-xs font-medium leading-5 transition {active
							? 'bg-[var(--sidebar-active-bg)] text-[var(--sidebar-active-fg)] ring-1 ring-inset ring-gray-300/80 dark:ring-white/15'
							: 'text-gray-500 hover:bg-[var(--sb-row-hover)] hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'}"
						aria-pressed={active}
						on:click={() => {
							void pickListKind(chip.key);
						}}
						data-sidebar-kind-chip={chip.key ?? 'all'}
					>
						{chip.label}
					</button>
				{/each}
			</div>
		{/if}

		{#if expanded}
			<div
				bind:this={sidebarScrollContainerElement}
				class="sidebar-scroll relative flex flex-col flex-1 min-h-0 overflow-y-auto overflow-x-hidden {$temporaryChatEnabled
					? 'opacity-20'
					: ''}"
			>
				{#if $config?.features?.enable_channels && ($user?.role === 'admin' || $channels.length > 0) && !flatList}
					<Folder
						className="px-2 mt-0.5"
						name={$i18n.t('Channels')}
						dragAndDrop={false}
						onAdd={async () => {
							if ($user?.role === 'admin') {
								await tick();

								setTimeout(() => {
									showCreateChannel = true;
								}, 0);
							}
						}}
						onAddLabel={$i18n.t('Create Channel')}
					>
						{#each $channels as channel}
							<ChannelItem
								{channel}
								onUpdate={async () => {
									await initChannels();
								}}
							/>
						{/each}
					</Folder>
				{/if}

				<!-- Only shown once an assistant exists: an empty placeholder here pushed
				     the chat list below the first screen. Assistants are created from
				     助手 (/workspace/models). -->
				{#if !flatList && assistantScenes.length > 0}
					<Folder
						className="px-2 mt-0.5"
						name={$i18n.t('Assistants')}
						count={assistantScenes.length}
						dragAndDrop={false}
						bind:open={showAssistantSection}
						on:change={(e) => {
							localStorage.setItem('showAssistantSection', `${e.detail}`);
						}}
					>
						<div class="mt-1 flex flex-col gap-0.5">
							{#each assistantScenes as assistant}
								<button
									type="button"
									class="mx-2 flex w-auto items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition {($selectedAssistantScene?.id ?? null) ===
									assistant.id
										? 'bg-[var(--sidebar-active-bg)] text-[var(--sidebar-active-fg)]'
										: 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-850'}"
									on:click={() => {
										void enterAssistantScene(assistant);
									}}
								>
									<img
										src={assistant?.meta?.profile_image_url ??
											assistant?.info?.meta?.profile_image_url ??
											`${WEBUI_BASE_URL}/static/favicon.png`}
										alt={getModelChatDisplayName(assistant)}
										class="size-6 shrink-0 rounded-md object-cover {(assistant?.meta?.profile_image_url ??
										assistant?.info?.meta?.profile_image_url)
											? ''
											: 'dark:invert'}"
										draggable="false"
									/>
									<div class="min-w-0 flex-1">
										<div class="line-clamp-1 text-xsm font-medium leading-5">
											{getModelDisplayParts(assistant).base}
										</div>
									</div>
								</button>
							{/each}
						</div>
					</Folder>
				{/if}

				{#if !flatList}
					<Folder
						className="px-2 mt-0.5"
						name={$i18n.t('Chat Folders')}
						count={folderOptions.length}
						dragAndDrop={false}
						addButtonVisibility="always"
						bind:open={showFolderSection}
						onAdd={() => {
							createFolder($i18n.t('New chat folder'));
						}}
						onAddLabel={$i18n.t('New chat folder')}
						on:change={(e) => {
							localStorage.setItem('showFolderSection', `${e.detail}`);
						}}
					>
						<Folders
							{folders}
							{folderOptions}
							uiStyle={sidebarStyle}
							{shiftKey}
							on:update={async () => {
								await initChatList();
							}}
							on:change={async () => {
								await initChatList();
							}}
						/>

						{#if folderOptions.length === 0}
							<div
								class="mx-2 mt-1 rounded-lg border border-dashed border-gray-200/80 bg-white/45 px-3 py-2 text-xs text-gray-500 dark:border-gray-800/80 dark:bg-gray-950/20 dark:text-gray-500"
							>
								{$i18n.t('No chat folders')}
							</div>
						{/if}
					</Folder>
				{/if}

				{#if !flatList && !$selectedAssistantScene}
					<ActiveHermesRuns />
				{/if}

				<Folder
					collapsible={!flatList}
					className="px-2 mt-0.5"
					name={$i18n.t('Chats')}
					dragAndDrop={false}
				>
					<svelte:fragment slot="actions">
						{#if !$selectedAssistantScene && !listKind}
							<Tooltip
								content={$i18n.t(
									showAllChats
										? 'Showing all chats, including those in folders'
										: 'Showing only chats outside folders'
								)}
							>
								<button
									type="button"
									class="flex size-6 items-center justify-center rounded-lg transition hover:bg-gray-200/70 dark:hover:bg-gray-850 {showAllChats
										? 'text-gray-600 dark:text-gray-300'
										: 'text-gray-400 dark:text-gray-500'}"
									aria-pressed={showAllChats}
									aria-label={$i18n.t('Include chats in folders')}
									on:click={() => {
										void toggleShowAllChats();
									}}
								>
									{#if showAllChats}
										<FolderOpen className="size-3.5" strokeWidth="2" />
									{:else}
										<FolderIcon className="size-3.5" strokeWidth="2" />
									{/if}
								</button>
							</Tooltip>
						{/if}
					</svelte:fragment>

					{#if $temporaryChatEnabled}
						<div class="absolute z-40 w-full h-full flex justify-center"></div>
					{/if}

					{#if !flatList && !$selectedAssistantScene && $pinnedChats.length > 0}
						<div class="flex flex-col space-y-1 rounded-xl">
							<Folder
								className=""
								bind:open={showPinnedChat}
								dragAndDrop={false}
								on:change={(e) => {
									localStorage.setItem('showPinnedChat', e.detail);
									console.log(e.detail);
								}}
								name={$i18n.t('Pinned')}
							>
								<div
									class="ml-3 pl-1 mt-[1px] flex flex-col overflow-y-auto scrollbar-hidden border-s border-gray-100 dark:border-gray-900"
								>
									{#each $pinnedChats as chat, idx}
										<ChatItem
											className=""
											uiStyle={sidebarStyle}
											id={chat.id}
											title={chat.title}
											kind={chat.kind ?? null}
											origin={chat.origin ?? null}
											folderId={chat.folder_id ?? null}
											folderName={folderNameOf(chat.folder_id)}
											folderDotClass={folderDotOf(chat.folder_id)}
											assistantId={chat.assistant_id}
											{folderOptions}
											{shiftKey}
											selected={selectedChatId === chat.id}
											on:select={() => {
												selectedChatId = chat.id;
											}}
											on:unselect={() => {
												selectedChatId = null;
											}}
											on:change={async () => {
												initChatList();
											}}
											on:tag={(e) => {
												const { type, name } = e.detail;
												tagEventHandler(type, name, chat.id);
											}}
										/>
									{/each}
								</div>
							</Folder>
						</div>
					{/if}

					<div class=" flex-1 flex flex-col overflow-y-auto scrollbar-hidden">
						<div class="pt-1.5">
							{#if $chats}
								{#each $chats as chat, idx}
									{#if idx === 0 || (idx > 0 && chat.time_range !== $chats[idx - 1].time_range)}
										<div
											class="halo-group-label w-full px-2.5 pb-1 {idx !== 0
												? 'pt-4'
												: 'pt-1.5'}"
										>
											{$i18n.t(chat.time_range)}
											<!-- localisation keys for time_range to be recognized from the i18next parser (so they don't get automatically removed):
							{$i18n.t('Today')}
							{$i18n.t('Yesterday')}
							{$i18n.t('Previous 7 days')}
							{$i18n.t('Previous 30 days')}
							{$i18n.t('January')}
							{$i18n.t('February')}
							{$i18n.t('March')}
							{$i18n.t('April')}
							{$i18n.t('May')}
							{$i18n.t('June')}
							{$i18n.t('July')}
							{$i18n.t('August')}
							{$i18n.t('September')}
							{$i18n.t('October')}
							{$i18n.t('November')}
							{$i18n.t('December')}
							-->
										</div>
									{/if}

									<ChatItem
										className=""
										uiStyle={sidebarStyle}
										id={chat.id}
										title={chat.title}
										kind={chat.kind ?? null}
										origin={chat.origin ?? null}
										folderId={chat.folder_id ?? null}
										folderName={folderNameOf(chat.folder_id)}
										folderDotClass={folderDotOf(chat.folder_id)}
										archived={chat.archived === true}
										snippet={search ? (chat.snippet ?? null) : null}
										searchText={search}
										matchMessageId={search ? (chat.message_id ?? null) : null}
										assistantId={chat.assistant_id ?? $selectedAssistantScene?.id ?? null}
										{folderOptions}
										{shiftKey}
										selected={selectedChatId === chat.id}
										on:select={() => {
											selectedChatId = chat.id;
										}}
										on:unselect={() => {
											selectedChatId = null;
										}}
										on:change={async () => {
											initChatList();
										}}
										on:tag={(e) => {
											const { type, name } = e.detail;
											tagEventHandler(type, name, chat.id);
										}}
									/>
								{/each}

								{#if search && $chats.length === 0}
									<div class="px-3 py-2 text-xs text-gray-500 dark:text-gray-400">
										{#if searchFailed}
											搜索失败。<button type="button" class="rounded-full px-2 py-0.5 text-xs font-medium text-gray-700 transition hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-850" on:click={searchDebounceHandler}>重试</button>
										{:else}
											{$i18n.t('No chats found')}
										{/if}
									</div>
								{:else if listKind && listedCount === 0}
									<div
										class="px-3 py-2 text-xs leading-5 text-gray-500 dark:text-gray-400"
										data-sidebar-kind-empty
									>
										{kindEmptyText}
									</div>
								{/if}

								{#if $scrollPaginationEnabled && !allChatsLoaded}
									<Loader
										on:visible={(e) => {
											if (!chatListLoading) {
												loadMoreChats();
											}
										}}
									>
										<div
											class="w-full flex justify-center py-1 text-xs animate-pulse items-center gap-2"
										>
											<Spinner className=" size-4" />
											<div class=" ">{$i18n.t('Loading...')}</div>
										</div>
									</Loader>
								{/if}
							{:else}
								<div
									class="w-full flex justify-center py-1 text-xs animate-pulse items-center gap-2"
								>
									<Spinner className=" size-4" />
									<div class=" ">{$i18n.t('Loading...')}</div>
								</div>
							{/if}
						</div>
					</div>
				</Folder>
			</div>
		{/if}

		<!-- 底部用户区 -->
		{#if expanded}
			<div class="shrink-0 mt-auto px-2 pt-1.5 pb-1">
				<div class="flex items-center gap-1.5 font-primary">
					{#if $user !== undefined && $user !== null}
						<div class="min-w-0 flex-1">
							<UserMenu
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
									title={`${$user?.name ?? ''} (${$user?.role === 'admin' ? $i18n.t('admin') : $i18n.t('user')})`}
									class="group transition active:scale-[0.99] {userItemClass}"
									on:click={() => {
										showDropdown = !showDropdown;
									}}
								>
									<div
										class="shrink-0 size-7 rounded-full overflow-hidden ring-1 ring-gray-200 dark:ring-gray-700 group-hover:ring-blue-300 dark:group-hover:ring-blue-600 transition mr-2"
									>
										<img
											src={$user?.profile_image_url || '/user.png'}
											class="w-full h-full object-cover rounded-full"
											alt={$i18n.t('User profile')}
											draggable="false"
										/>
									</div>
									<div class="flex-1 text-left min-w-0">
										<div
											class="text-xsm font-medium text-gray-800 dark:text-gray-100 truncate leading-tight"
										>
											{$user?.name}
										</div>
									</div>
									<svg
										xmlns="http://www.w3.org/2000/svg"
										fill="none"
										viewBox="0 0 24 24"
										stroke-width="2"
										stroke="currentColor"
										class="size-3.5 shrink-0 text-gray-400"
									>
										<path
											stroke-linecap="round"
											stroke-linejoin="round"
											d="M8.25 15L12 18.75 15.75 15m-7.5-6L12 5.25 15.75 9"
										/>
									</svg>
								</button>
							</UserMenu>
						</div>
					{/if}
					{#if $user?.role === 'admin'}
						<OfficialQuotasButton
							inline
							{sidebarStyle}
							onOpen={() => {
								clearPeekTimer();
								peek = false;
							}}
						/>
					{/if}
				</div>
			</div>
		{:else}
			<div
				class="shrink-0 mt-auto px-2 {layout.railDensity === 'tight'
					? 'pt-0.5 pb-0.5'
					: 'pt-1 pb-0.5'}"
			>
				<div class="flex flex-col items-center font-primary halo-rail-stack">
					{#if $user?.role === 'admin'}
						<OfficialQuotasButton
							compact
							{sidebarStyle}
							buttonClass={iconButtonClass}
							onOpen={() => {
								clearPeekTimer();
								peek = false;
							}}
						/>
					{/if}
					{#if $user !== undefined && $user !== null}
						<UserMenu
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
								class="group transition active:scale-[0.99] {iconButtonClass} mx-auto"
								aria-label={$i18n.t('User profile')}
								on:click={() => {
									showDropdown = !showDropdown;
								}}
							>
								<div class={avatarContainerClass}>
									<img
										src={$user?.profile_image_url || '/user.png'}
										class="w-full h-full object-cover rounded-full"
										alt={$i18n.t('User profile')}
										draggable="false"
									/>
								</div>
							</button>
						</UserMenu>
					{/if}
				</div>
			</div>
		{/if}
	</div>
</div>

<style>
	/* the history's type chips: a taller target on touch screens (Fold6's inner screen is one) */
	.halo-kind-chip {
		padding-block: 0.125rem;
	}
	:global(html:not(.dark)) .halo-kind-chip[aria-pressed='true'] {
		background-color: color-mix(in oklab, var(--halo-action) 12%, var(--sc-surface));
		color: var(--halo-action);
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--halo-action) 42%, transparent);
		font-weight: 600;
	}
	@media (pointer: coarse) {
		.halo-kind-chip {
			padding-block: 0.3125rem;
		}
	}
</style>
