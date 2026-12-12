<script lang="ts">
	import { tick, onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';

	import { library, searchWork } from '$lib/apis/personal';
	import { getImageStudioItemPage } from '$lib/apis/image-studio';
	import { listTeams } from '$lib/apis/teams';
	import { getVideoPage } from '$lib/apis/video-studio';
	import { searchNotes } from '$lib/apis/notes';
	import { searchBookmarks } from '$lib/apis/bookmarks';
	import { getChatList, getChatListBySearchText } from '$lib/apis/chats';
	import { importHermesSession, searchHermesSessionPage } from '$lib/apis/hermes';
	import {
		bookmarksState,
		chats,
		config,
		currentChatPage,
		mobile,
		models,
		modelsStatus,
		pendingMessageReveal,
		showArchivedChats,
		showBookmarks,
		showCommandPalette,
		showSidebar,
		showTaskInbox,
		user
	} from '$lib/stores';
	import { CHAT_KIND_LABEL, chatListKind } from '$lib/utils/chat-kind';
	import { askBookmarks } from '$lib/utils/bookmark-presence';
	import {
		paletteItems,
		REMOTE_SOURCE_LABEL,
		type PaletteChat,
		type PaletteItem,
		type PaletteRemoteSession
	} from '$lib/utils/command-palette';
	import { knownModels, paletteDestinations } from '$lib/utils/destinations';
	import { snippetParts } from '$lib/utils/search-snippet';
	import SidebarModeIcon from './Sidebar/SidebarModeIcon.svelte';

	/**
	 * ⌘K / Ctrl+K: one box to go anywhere — 协作, a library page, the records of 精答 / 讨论, any chat
	 * (full-text, archived ones too, opening at the message the words are in), unimported
	 * Telegram/QQ/CLI Hermes sessions (imported on select), or a new chat on some model. Arrow keys
	 * and Enter, or tap; Esc closes.
	 */

	let query = '';
	let scope = '';
	let index = 0;
	let input: HTMLInputElement | null = null;
	let hits: PaletteChat[] | null = null;
	const sources = ['chats', 'hermes', 'videos', 'notes', 'bookmarks', 'work', 'files', 'images', 'teams'] as const;
	const sourceLabel = {
		files: '文件', work: '项目、模板与草稿', images: '图片', teams: '协作任务',
		chats: '对话', hermes: '其他端会话', videos: '成片', notes: '工作区笔记', bookmarks: '收藏的回复'
	};
	type Source = typeof sources[number];
	type State = 'idle' | 'loading' | 'ready' | 'failed';
	const states = (state: State): Record<Source, State> => ({
		work: state, images: state, files: state, teams: state, chats: state, hermes: state, videos: state, notes: state, bookmarks: state
	});
	let sourceState = states('idle');
	let workspaceHits: Partial<Record<Source, PaletteItem[]>> = {};
	let remoteSessions: PaletteRemoteSession[] | null = null;
	let unavailableChannels: string[] = [];
	let importingSessionId: string | null = null;
	let searchTimer: ReturnType<typeof setTimeout> | null = null;
	let searchSeq = 0;
	let listEl: HTMLElement | null = null;
	// the recent chats when the sidebar's list shows one kind only (精答 / 讨论 …): ⌘K lists all
	let allRecent: PaletteChat[] | null = null;
	let recentSeq = 0;

	const close = () => showCommandPalette.set(false);

	const loadAllRecent = () => {
		const seq = ++recentSeq;
		allRecent = null;
		if (!$chatListKind) return;
		getChatList(localStorage.token, 1, { kind: null })
			.then((list) => {
				if (seq === recentSeq && Array.isArray(list)) allRecent = list;
			})
			.catch(() => {});
	};

	$: if ($showCommandPalette) void opened();
	const opened = async () => {
		query = '';
		scope = '';
		hits = null;
		remoteSessions = null;
		importingSessionId = null;
		index = 0;
		loadAllRecent();
		// 收藏 is listed only with something in it, as in the avatar menu
		if ($bookmarksState === 'unknown') void askBookmarks();
		await tick();
		input?.focus();
	};

	$: recent = $chatListKind
		? (allRecent ?? [])
		: Array.isArray($chats)
			? ($chats as PaletteChat[])
			: [];

	const cancelSearch = () => {
		searchSeq += 1;
		if (searchTimer) clearTimeout(searchTimer);
		searchTimer = null;
	};
	onDestroy(cancelSearch);
	const loadSource = async (source: Source, q: string, seq: number) => {
		sourceState = { ...sourceState, [source]: 'loading' };
		try {
			if (source === 'chats') {
				const found = await getChatListBySearchText(localStorage.token, q, 1);
				if (seq !== searchSeq) return;
				if (!Array.isArray(found)) throw new Error('Invalid search response');
				hits = found;
			} else if (source === 'work') {
				const entries = await searchWork(q);
				if (seq !== searchSeq) return;
				const labels = { projects: '项目空间', template: '任务模板', chat: '对话草稿' };
				workspaceHits.work = entries.map(({ kind, id, title }) => ({
					id: 'work:' + kind + ':' + id,
					section: '项目、模板与草稿',
					label: title,
					hint: labels[kind],
					href: '/workspace/files?tab=' + kind +
						(kind === 'projects' ? '&folder=' : '&entry=') + encodeURIComponent(id)
				}));
			} else if (source === 'files') {
				const { items } = await library(q,{limit:'6'});
				if(seq!==searchSeq) return;
				workspaceHits.files=items.map(f=>({id:'file:'+f.id, section:'文件', label:f.name,
					hint:f.mime,href:'/workspace/files?q='+encodeURIComponent(q)+'&item='+encodeURIComponent(f.id)}));
			} else if (source === 'images') {
				const { items } = await getImageStudioItemPage(localStorage.token,'gallery',{q,limit:6});
				if(seq!==searchSeq) return;
				workspaceHits.images=items.map(i=>({id:'image:'+i.id,section:'图片',
					label:String(i.data.title || i.data.prompt || '图库图片').slice(0,100),
					hint:String(i.data.model || ''),href:'/workspace/images?tab=gallery&q='+encodeURIComponent(q)+'&item='+encodeURIComponent(i.id)}));
			} else if (source === 'teams') {
				const { teams } = await listTeams(localStorage.token,{q,limit:6});
				if(seq!==searchSeq) return;
				workspaceHits.teams=teams.map(t=>({id:'team:'+t.id,section:'协作任务',label:t.title||t.goal,
					hint:t.goal,href:'/teams/'+encodeURIComponent(t.id)}));
			} else if (source === 'videos' || source === 'notes' || source === 'bookmarks') {
				let rows: PaletteItem[];
				if (source === 'videos') {
					const { items } = await getVideoPage(localStorage.token, { q, limit: 6 });
					rows = items.map(v => ({ id: 'video:' + v.id, section: '成片',
						label: v.chatTitle || v.runTitle || v.title || v.name, hint: v.name,
						href: '/workspace/videos?tab=library&item=' + encodeURIComponent(v.id) }));
				} else if (source === 'notes') {
					const { items } = await searchNotes(localStorage.token, q, 0, 'updated', 6);
					rows = items.map(n => ({ id: 'note:' + n.id, section: '工作区笔记',
						label: n.title, hint: n.content, href: '/workspace/notes?item=' + encodeURIComponent(n.id) }));
				} else {
					const found = await searchBookmarks(localStorage.token, q, 6);
					rows = found.map(b => ({ id: 'bookmark:' + b.id, section: '收藏的回复',
						label: b.chat_title, hint: b.excerpt || '', chatId: b.chat_id, messageId: b.message_id,
						href: '/c/' + encodeURIComponent(b.chat_id) }));
				}
				if (seq !== searchSeq) return;
				workspaceHits = { ...workspaceHits, [source]: rows };
			} else {
				const found = await searchHermesSessionPage(localStorage.token, q, { limit: 6, includeImported: false });
				if (seq !== searchSeq) return;
				remoteSessions = found.sessions;
				unavailableChannels = found.unavailable;
				if (unavailableChannels.length) {
					sourceState = { ...sourceState, hermes: 'failed' };
					return;
				}
			}
			sourceState = { ...sourceState, [source]: 'ready' };
		} catch {
			if (seq === searchSeq) {
				if (source === 'hermes') unavailableChannels = [];
				sourceState = { ...sourceState, [source]: 'failed' };
			}
		}
	};
	const retrySource = (source: Source) => {
		if (sourceState[source] === 'failed' && query.trim() && $showCommandPalette) {
			void loadSource(source, query.trim(), searchSeq);
		}
	};
	const search = (text: string, visible: boolean, owner?: string) => {
		cancelSearch();
		hits = null;
		remoteSessions = null;
		unavailableChannels = [];
		const q = text.trim();
		workspaceHits = {};
		const active = visible && !!q && !!owner;
		sourceState = states(active ? 'loading' : 'idle');
		if (!active) return;
		const seq = searchSeq;
		searchTimer = setTimeout(() => {
			searchTimer = null;
			const available = paletteDestinations($config, $user, knownModels($models, $modelsStatus));
			for (const source of sources) {
				const key = source==='images'?'studio':source==='teams'?'teams':source==='videos'?'video':'';
				if(key && !available.some(d=>d.key===key)) sourceState[source]='ready';
				else void loadSource(source, q, seq);
			}
		}, 200);
	};
	$: search(query, $showCommandPalette, $user?.id);

	$: items = paletteItems({
		query,
		destinations: paletteDestinations($config, $user, knownModels($models, $modelsStatus)),
		admin: $user?.role === 'admin',
		recent,
		hits,
		remoteSessions,
		models: ($models ?? []) as any[],
		bookmarks: $bookmarksState === 'some'
	}).concat(workspaceHits.videos ?? [], workspaceHits.notes ?? [], workspaceHits.bookmarks ?? [],
		workspaceHits.work ?? [], workspaceHits.files ?? [], workspaceHits.images ?? [], workspaceHits.teams ?? [])
		.filter(item => !scope || !query.trim() || item.section === scope);
	$: shownSources = sources.filter((source) => !scope || sourceLabel[source] === scope);
	$: loadingSources = shownSources.filter((source) => sourceState[source] === 'loading');
	$: if (index >= items.length) index = Math.max(0, items.length - 1);

	const choose = async (item: PaletteItem | undefined) => {
		if (!item || importingSessionId) return;
		if (item.sessionId) {
			importingSessionId = item.sessionId;
			try {
				const result = await importHermesSession(localStorage.token, item.sessionId);
				if (result?.created) {
					currentChatPage.set(1);
					getChatList(localStorage.token, 1)
						.then((list) => {
							if (Array.isArray(list)) chats.set(list);
						})
						.catch(() => {});
				}
				close();
				if ($mobile) showSidebar.set(false);
				await goto(`/c/${result.chat_id}`);
			} catch (e) {
				toast.error(formatError(e));
			} finally {
				importingSessionId = null;
			}
			return;
		}
		close();
		if ($mobile) showSidebar.set(false);
		if (item.open === 'inbox') return showTaskInbox.set(true);
		if (item.open === 'bookmarks') return showBookmarks.set(true);
		if (item.open === 'archived') return showArchivedChats.set(true);
		if (item.messageId && item.chatId) {
			pendingMessageReveal.set({ chatId: item.chatId, messageId: item.messageId });
		}
		if (item.href) await goto(item.href);
	};

	const onKeydown = async (event: KeyboardEvent) => {
		if (event.key === 'Escape') {
			event.preventDefault();
			close();
		} else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			if (!items.length) return;
			index = (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
			await tick();
			listEl?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
		} else if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			await choose(items[index]);
		}
	};

	const iconOf = (item: PaletteItem) => {
		if(item.section==='图片') return 'studio';
		if(item.section==='项目、模板与草稿' || item.section==='文件') return 'files';
		if(item.section==='协作任务') return 'teams';
		if (item.section === '对话') return item.kind === 'discuss' || item.kind === 'discuss_dispatch' ? 'discuss' : 'chat';
		if (item.section === '成片') return 'video';
		if (item.section === '工作区笔记') return 'notes';
		if (item.section === '收藏的回复') return 'bookmarks';
		if (item.section === '其他端会话') return 'chat';
		if (item.section === '用模型开新对话') return 'chat';
		const key = item.id.slice('go:'.length);
		return key === 'new' || key === 'inbox' ? 'chat' : key;
	};
</script>

{#if $showCommandPalette}
	<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
	<div
		class="fixed inset-0 z-[9999] flex items-start justify-center bg-black/30 px-3 pt-[10vh] backdrop-blur-[2px] max-sm:pt-3"
		on:click|self={close}
		data-command-palette
	>
		<div
			class="flex max-h-[min(70vh,560px)] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-gray-200/70 bg-white/95 shadow-2xl dark:border-gray-800 dark:bg-gray-900/95"
			role="dialog"
			aria-modal="true"
			aria-label="命令面板"
			data-command-palette-panel
		>
			<div class="flex items-center gap-2 border-b border-gray-100 px-4 py-3 dark:border-gray-800">
				<svg class="size-4 shrink-0 text-gray-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"
					><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg
				>
				<input
					bind:this={input}
					bind:value={query}
					on:keydown={onKeydown}
					on:input={(event) => {
						index = 0;
						if (!event.currentTarget.value.trim()) scope = '';
					}}
					class="min-w-0 flex-1 bg-transparent text-[15px] text-gray-900 outline-hidden placeholder:text-gray-400 dark:text-gray-100"
					placeholder="搜对话、文件、项目、模板、草稿、任务…"
					role="combobox"
					aria-expanded="true"
					aria-controls="command-palette-list"
					aria-activedescendant={items[index] ? `cp-${index}` : undefined}
					autocomplete="off"
					spellcheck="false"
					data-command-palette-input
				/>
				<kbd class="hidden rounded border border-gray-200 px-1.5 text-2xs text-gray-400 sm:inline dark:border-gray-700">Esc</kbd>
			</div>
			{#if query.trim()}
				<div class="flex gap-1 overflow-x-auto shrink-0 px-3 py-1.5" aria-label="搜索范围">
					{#each ['', ...Object.values(sourceLabel)] as section}
						<button type="button" class="shrink-0 rounded-full px-2 py-1 text-xs {scope===section?'bg-sky-100 text-sky-800':'text-gray-500 dark:text-gray-300'}"
							aria-pressed={scope===section} on:click={()=>{scope=section;index=0;input?.focus()}}>{section||'全部'}</button>
					{/each}
				</div>
			{/if}
			<ul
				id="command-palette-list"
				class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2"
				role="listbox"
				bind:this={listEl}
			>
				{#each items as item, i (item.id)}
					{#if i === 0 || items[i - 1].section !== item.section}
						<li
							class="px-2 pt-2 pb-1 text-2xs font-medium text-gray-400"
							role="presentation"
							data-command-palette-section
						>
							{item.section}
						</li>
					{/if}
					<!-- svelte-ignore a11y-click-events-have-key-events -->
					<li
						id="cp-{i}"
						role="option"
						aria-selected={i === index}
						class="flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm max-sm:py-2.5 {i ===
						index
							? 'bg-gray-100 dark:bg-gray-800'
							: ''}"
						on:mousemove={() => (index = i)}
						on:click={() => choose(item)}
						data-command-palette-item={item.id}
					>
						<span class="shrink-0 text-gray-400"><SidebarModeIcon mode={iconOf(item)} className="size-4" /></span>
						<span class="min-w-0 flex-1">
							<span class="block truncate text-gray-900 dark:text-gray-100">{item.label}</span>
							{#if item.hint}
								<span class="block truncate text-xs text-gray-500 dark:text-gray-400">
									{#if item.section !== '跳转' && item.section !== '用模型开新对话'}
										{#each snippetParts(item.hint, query) as piece}{#if piece.match}<mark
													class="rounded-sm bg-amber-200/70 px-px text-gray-900 dark:bg-amber-400/30 dark:text-amber-100"
													>{piece.text}</mark
												>{:else}{piece.text}{/if}{/each}
									{:else}
										{item.hint}
									{/if}
								</span>
							{/if}
						</span>
						{#if item.source}
							<span
								class="shrink-0 rounded px-1.5 py-0.5 text-2xs font-medium leading-none bg-sky-500/10 text-sky-700 dark:bg-sky-400/15 dark:text-sky-300"
								data-command-palette-source={item.source}
							>
								{REMOTE_SOURCE_LABEL[item.source] ?? item.source}
							</span>
							<span class="shrink-0 text-2xs text-gray-400">
								{importingSessionId === item.sessionId ? '导入中…' : '点开导入'}
							</span>
						{/if}
						{#if item.kind && CHAT_KIND_LABEL[item.kind]}
							<span class="shrink-0 rounded px-1 py-0.5 text-2xs leading-none text-gray-500 ring-1 ring-inset ring-gray-200 dark:text-gray-400 dark:ring-gray-700">
								{CHAT_KIND_LABEL[item.kind]}
							</span>
						{/if}
						{#if item.archived}
							<span class="shrink-0 text-2xs text-gray-400">已归档</span>
						{/if}
					</li>
				{:else}
					{#if !query.trim() || shownSources.every(s => sourceState[s] === 'ready')}
						<li class="px-3 py-6 text-center text-sm text-gray-500 dark:text-gray-400" role="presentation">没有找到</li>
					{/if}
				{/each}
			</ul>
			{#if query.trim() && shownSources.some(s => sourceState[s] !== 'ready')}
				<div class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-xs text-gray-500 dark:text-gray-400" role="status" aria-live="polite">
					{#if loadingSources.length}
						<span>{loadingSources.map((s) => sourceLabel[s]).join('、')}搜索中…</span>
					{/if}
					{#each shownSources as source}
						{#if sourceState[source] === 'failed'}
							<span>{source === 'hermes' && unavailableChannels.length ? unavailableChannels.map((s) => REMOTE_SOURCE_LABEL[s]).join('、') + ' 暂不可用。' : sourceLabel[source] + '搜索失败。'}
								<button type="button" class="rounded-full px-2 py-0.5 text-xs font-medium text-gray-700 transition hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-850" data-search-retry={source} aria-label={'重试' + sourceLabel[source] + '搜索'} on:click={() => retrySource(source)}>重试</button>
							</span>
						{/if}
					{/each}
				</div>
			{/if}
			<div
				class="hidden items-center gap-3 border-t border-gray-100 px-4 py-2 text-2xs text-gray-400 sm:flex dark:border-gray-800"
				data-command-palette-keys
			>
				<span>↑↓ 选择</span><span>Enter 打开</span><span>Esc 关闭</span>
			</div>
		</div>
	</div>
{/if}
