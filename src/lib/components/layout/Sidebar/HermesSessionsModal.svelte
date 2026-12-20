<script lang="ts">
	import HaloDialogHeader from '$lib/components/common/HaloDialogHeader.svelte';
	import { createEventDispatcher, getContext, onDestroy } from 'svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import dayjs from 'dayjs';
	import relativeTime from 'dayjs/plugin/relativeTime';

	import { mobile, showSidebar, user } from '$lib/stores';
	import {
		deleteHermesSession,
		getHermesSessions,
		importHermesSession,
		renameHermesSession,
		searchHermesSessions,
		type HermesSession
	} from '$lib/apis/hermes';
	import Modal from '$lib/components/common/Modal.svelte';
	import { importResultNotice } from '$lib/utils/hermes-session-link';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import Pencil from '$lib/components/icons/Pencil.svelte';
	import GarbageBin from '$lib/components/icons/GarbageBin.svelte';

	dayjs.extend(relativeTime);

	const dispatch = createEventDispatcher();
	const i18n = getContext('i18n');

	export let show = false;

	// Surfaces a person talks to hermes on; the backend enforces the same set.
	const SOURCES = [
		{ id: 'telegram', label: 'Telegram' },
		{ id: 'qqbot', label: 'QQ' },
		{ id: 'cli', label: 'CLI' }
	];

	// Each surface keeps hundreds of sessions. Read one page at a time and walk
	// forward with the cursor the server hands back — hermes reports no total,
	// so there is no page count to number a pager with.
	const PAGE_SIZE = 20;

	let source = 'telegram';
	let query = '';
	let searchTimer: ReturnType<typeof setTimeout> | null = null;
	let sessions: HermesSession[] = [];
	let nextOffset = 0;
	let hasMore = false;
	let loading = false;
	let loadingMore = false;
	let error = '';
	let loadedFor = '';
	// The same row can be reopened while its first import is still completing.
	// Object identity keeps the newer click from being released by the older one.
	let importing: { id: string } | null = null;
	let destroyed = false;
	let listOwner = $user?.id;
	// Only the newest request may write to the list: switching tabs mid-flight
	// must not let the previous surface's rows land on the new one.
	let requestId = 0;
	// Renaming and deleting change Hermes itself: administrators only (the server checks too).
	$: isAdmin = $user?.role === 'admin';
	let renaming: { id: string; title: string } | null = null;
	let deleting: HermesSession | null = null;
	let showDeleteConfirm = false;
	let changingId: string | null = null;

	const saveRename = async () => {
		const target = renaming;
		const title = target?.title.trim() ?? '';
		if (!target || !title || changingId) return;
		changingId = target.id;
		try {
			const result = await renameHermesSession(localStorage.token, target.id, title);
			sessions = sessions.map((item) => (item.id === target.id ? { ...item, title: result.title || title } : item));
			if (renaming?.id === target.id) renaming = null;
		} catch (e) {
			toast.error(formatError(e));
		} finally {
			changingId = null;
		}
	};

	const confirmDelete = async () => {
		const target = deleting;
		if (!target || changingId) return;
		changingId = target.id;
		try {
			await deleteHermesSession(localStorage.token, target.id);
			sessions = sessions.filter((item) => item.id !== target.id);
			toast.success(target.imported ? '已从 Hermes 删除，网页里导入的对话保留' : '已从 Hermes 删除');
		} catch (e) {
			toast.error(formatError(e));
		} finally {
			changingId = null;
			deleting = null;
		}
	};
	beforeNavigate(() => { importing = null; });
	onDestroy(() => {
		destroyed = true;
		importing = null;
		requestId++;
		if (searchTimer) clearTimeout(searchTimer);
	});

	const load = async (append = false) => {
		const wanted = source;
		const seq = ++requestId;
		const token = localStorage.token, owner = $user?.id;
		const current = () => seq === requestId && !destroyed && show &&
			source === wanted && localStorage.token === token && $user?.id === owner;
		const offset = append ? nextOffset : 0;
		if (append) {
			loadingMore = true;
		} else {
			loading = true;
			error = '';
			sessions = [];
			nextOffset = 0;
			hasMore = false;
		}
		try {
			const trimmed = query.trim();
			if (trimmed) {
				const found = await searchHermesSessions(token, trimmed, {
					source: wanted,
					limit: 30,
					includeImported: true
				});
				if (!current()) return;
				sessions = found;
				nextOffset = found.length;
				hasMore = false;
				error = '';
				return;
			}
			const page = await getHermesSessions(token, wanted, {
				limit: PAGE_SIZE,
				offset
			});
			if (!current()) return;
			// hermes repeats pinned conversations across windows, and a repeated
			// id would also break the keyed #each below.
			const seen = new Set<string>();
			sessions = [...(append ? sessions : []), ...page.sessions].filter((session) => {
				if (seen.has(session.id)) return false;
				seen.add(session.id);
				return true;
			});
			nextOffset = page.next_offset;
			hasMore = page.has_more;
			error = '';
		} catch (e) {
			if (!current()) return;
			if (append) {
				// Keep the rows already on screen; only the next page failed.
				hasMore = true;
				toast.error(formatError(e));
			} else {
				sessions = [];
				hasMore = false;
				error = `${e}`;
			}
		} finally {
			if (seq === requestId) {
				loading = false;
				loadingMore = false;
			}
		}
	};

	const loadMore = () => {
		if (!hasMore || loading || loadingMore) return;
		load(true);
	};

	/** Re-read the current surface from its first page. */
	const reload = () => {
		loadedFor = '';
	};

	const onQueryInput = () => {
		importing = null;
		if (searchTimer) clearTimeout(searchTimer);
		searchTimer = setTimeout(() => {
			searchTimer = null;
			if (show) void load(false);
		}, 220);
	};

	// Fetch on open and whenever the source tab changes; forget on close so the
	// next open shows fresh data. `loadedFor` is claimed before awaiting so this
	// statement cannot fire the same load twice.
	$: if ($user?.id !== listOwner) {
		listOwner = $user?.id;
		importing = null;
		loadedFor = '';
		query = '';
		sessions = [];
	}
	$: if (!show && loadedFor) {
		importing = null;
		loadedFor = '';
		query = '';
		if (searchTimer) {
			clearTimeout(searchTimer);
			searchTimer = null;
		}
	}
	$: if (show && loadedFor !== source) {
		importing = null;
		loadedFor = source;
		load();
	}

	// Pull the next page in as its marker scrolls into view; the button below it
	// stays the way to do it where IntersectionObserver is unavailable.
	const autoLoad = (node: HTMLElement) => {
		if (typeof IntersectionObserver === 'undefined') return {};
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) loadMore();
			},
			{ rootMargin: '160px' }
		);
		observer.observe(node);
		return { destroy: () => observer.disconnect() };
	};

	const when = (value: number | string | null | undefined) => {
		if (value === null || value === undefined || value === '') return '';
		const parsed = typeof value === 'number' ? dayjs.unix(value) : dayjs(value);
		return parsed.isValid() ? parsed.fromNow() : '';
	};

	const openSession = async (session: HermesSession) => {
		if (importing || !show) return;
		const claim = { id: session.id };
		const token = localStorage.token, owner = $user?.id, selected = source;
		const sameLogin = () => !destroyed && token === localStorage.token && owner === $user?.id;
		const stillOpen = () => sameLogin() && show && source === selected && importing === claim;
		importing = claim;
		let result: Awaited<ReturnType<typeof importHermesSession>>;
		try {
			result = await importHermesSession(token, session.id);
		} catch (e) {
			if (stillOpen()) toast.error(formatError(e));
			if (importing === claim) importing = null;
			return;
		}
		// Closing or switching abandons navigation, not the already-submitted import.
		if (sameLogin() && (result.created || result.updated)) dispatch('change');
		if (!stillOpen()) {
			if (importing === claim) importing = null;
			return;
		}
		importing = null;
		const label = SOURCES.find((item) => item.id === selected)?.label ?? 'Hermes';
		const notice = importResultNotice(result, label);
		if (notice) toast.info(notice);
		show = false;
		if ($mobile) showSidebar.set(false);
		try {
			await goto(`/c/${result.chat_id}`);
		} catch (e) {
			if (sameLogin()) toast.error(formatError(e));
		}
	};
</script>

<Modal size="lg" bind:show>
	<div>
		<HaloDialogHeader onClose={() => {
					show = false;
				}}>{$i18n.t('Hermes Sessions')}</HaloDialogHeader>

		<div class="flex flex-col w-full px-5 pb-4 dark:text-gray-200">
			<div class="flex items-center gap-1 mt-1">
				<!-- The selected source is the raised segment (it used to be the one pill
				     without a fill, which read as the unselected one). -->
				<div class="halo-seg halo-seg-tabs inline-flex" role="group" aria-label="会话来源">
					{#each SOURCES as item}
						<button
							class="flex items-center"
							aria-pressed={source === item.id}
							data-active={source === item.id ? '' : undefined}
							on:click={() => {
								source = item.id;
							}}
						>
							{item.label}
						</button>
					{/each}
				</div>
				<div class="flex-1"></div>
				<button
					class="rounded-full px-2 py-1 text-xs text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-850"
					disabled={loading || loadingMore}
					on:click={reload}
				>
					{$i18n.t('Refresh')}
				</button>
			</div>
			<div class="mt-2">
				<input
					type="search"
					bind:value={query}
					on:input={onQueryInput}
					placeholder="按关键词搜索当前来源的会话…"
					class="w-full rounded-xl border border-gray-200/80 bg-gray-50/70 px-3 py-1.5 text-xs text-gray-800 outline-hidden placeholder:text-gray-400 focus:border-primary-400 dark:border-gray-800 dark:bg-gray-900/70 dark:text-gray-100"
					data-halo-hermes-sessions-search
				/>
			</div>
			<hr class="border-gray-100 dark:border-gray-850 my-2" />

			<div class="max-h-[60vh] overflow-y-auto scrollbar-hidden">
				{#if loading}
					<div class="flex justify-center py-8"><Spinner className="size-5" /></div>
				{:else if error}
					<div class="flex flex-col items-center gap-2 py-8 text-sm text-gray-500">
						<div class="max-w-full truncate">{error}</div>
						<button
							class="rounded-full bg-gray-100 px-3 py-1 text-xs font-medium hover:bg-gray-200 dark:bg-gray-850 dark:hover:bg-gray-800"
							on:click={reload}
						>
							{$i18n.t('Retry')}
						</button>
					</div>
				{:else}
					<!-- A page can come back empty while more remain — hermes hands over
					     stretches of the empty shells dropped server-side — so "nothing
					     here" is only true once the walk is over. -->
					{#if sessions.length === 0 && !hasMore}
						<div class="py-8 text-center text-sm text-gray-500">
							{$i18n.t('No hermes sessions')}
						</div>
					{/if}
					{#each sessions as session (session.id)}
						<div class="flex items-center gap-1" data-halo-hermes-session-row>
						{#if renaming?.id === session.id}
							<form
								class="flex min-w-0 flex-1 items-center gap-2 px-3 py-2"
								on:submit|preventDefault={saveRename}
							>
								<!-- svelte-ignore a11y-autofocus -->
								<input
									class="workspace-field min-w-0 flex-1 text-sm"
									bind:value={renaming.title}
									maxlength="100"
									aria-label="会话名称"
									autofocus
									on:keydown={(e) => {
										if (e.key === 'Escape') {
											e.stopPropagation();
											renaming = null;
										}
									}}
								/>
								<button type="submit" class="hr-mini-btn" disabled={!renaming.title.trim() || changingId !== null}>
									{#if changingId === session.id}<Spinner className="size-3" />{:else}保存{/if}
								</button>
								<button type="button" class="hr-mini-btn" on:click={() => (renaming = null)}>取消</button>
							</form>
						{:else}
						<!-- The whole row opens the session; the pill on the right only states what
						     will happen, so the touch target is the full width. -->
						<button
							type="button"
							class="flex w-full min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/50 disabled:cursor-wait dark:hover:bg-gray-850"
							disabled={importing !== null}
							aria-busy={importing?.id === session.id}
							on:click={() => openSession(session)}
						>
							<div class="min-w-0 flex-1">
								<div class="truncate text-sm font-medium">
									{session.title || session.preview || session.id}
								</div>
								<div
									class="mt-0.5 flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400"
								>
									<!-- On a phone the preview takes what is left; the count and the
									     time never wrap a character per line. -->
									<span class="shrink-0 whitespace-nowrap">💬 {session.message_count}</span>
									{#if when(session.last_active)}
										<span class="shrink-0 whitespace-nowrap">· {when(session.last_active)}</span>
									{/if}
									{#if session.title && session.preview}
										<span class="min-w-0 truncate">· {session.preview}</span>
									{/if}
								</div>
							</div>
							<!-- A quiet label, not a button: a column of solid blue pills drew the
							     eye away from the session titles. -->
							<span
								class="shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium transition {session.imported
									? 'text-gray-500 dark:text-gray-400'
									: 'text-primary-700 ring-1 ring-inset ring-primary-200 dark:text-primary-300 dark:ring-primary-800'}"
							>
								{#if importing?.id === session.id}
									<Spinner className="size-3" />
								{:else if session.imported}
									{$i18n.t('Open')}
								{:else}
									{$i18n.t('Import and open')}
								{/if}
							</span>
						</button>
						{#if isAdmin}
							<button
								type="button"
								class="flex size-10 shrink-0 items-center justify-center rounded-xl text-gray-500 transition hover:bg-gray-100 hover:text-gray-800 disabled:opacity-50 dark:hover:bg-gray-850 dark:hover:text-gray-100"
								title="在 Hermes 里改名"
								aria-label="在 Hermes 里改名"
								disabled={changingId !== null || importing !== null}
								on:click={() => (renaming = { id: session.id, title: session.title || session.preview || '' })}
							>
								<Pencil className="size-4" strokeWidth="2" />
							</button>
							<button
								type="button"
								class="flex size-10 shrink-0 items-center justify-center rounded-xl text-gray-500 transition hover:bg-red-50 hover:text-red-600 disabled:opacity-50 dark:hover:bg-red-950/40 dark:hover:text-red-400"
								title="从 Hermes 删除"
								aria-label="从 Hermes 删除"
								disabled={changingId !== null || importing !== null}
								on:click={() => {
									deleting = session;
									showDeleteConfirm = true;
								}}
							>
								{#if changingId === session.id && deleting?.id === session.id}
									<Spinner className="size-4" />
								{:else}
									<GarbageBin className="size-4" strokeWidth="2" />
								{/if}
							</button>
						{/if}
						{/if}
						</div>
					{/each}

					{#if hasMore}
						<div class="flex justify-center py-3" use:autoLoad>
							{#if loadingMore}
								<Spinner className="size-4" />
							{:else}
								<button
									class="rounded-full bg-gray-100 px-3 py-1 text-xs font-medium text-gray-600 transition hover:bg-gray-200 dark:bg-gray-850 dark:text-gray-300 dark:hover:bg-gray-800"
									on:click={loadMore}
								>
									{$i18n.t('Load more')}
								</button>
							{/if}
						</div>
					{/if}
				{/if}
			</div>
		</div>
	</div>
</Modal>

<ConfirmDialog
	bind:show={showDeleteConfirm}
	title="从 Hermes 删除这条会话？"
	message={`「${deleting?.title || deleting?.preview || deleting?.id || ''}」和它的全部消息会从 Hermes 删除，不能恢复。${deleting?.imported ? '网页里导入的那条对话会保留。' : ''}`}
	confirmLabel="删除"
	onConfirm={confirmDelete}
	on:cancel={() => {
		deleting = null;
	}}
/>
