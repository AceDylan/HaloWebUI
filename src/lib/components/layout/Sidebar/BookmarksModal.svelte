<script lang="ts">
	import HaloDialogHeader from '$lib/components/common/HaloDialogHeader.svelte';
	import dayjs from 'dayjs';
	import { getContext, onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';

	import ExcerptEditor from '$lib/components/common/ExcerptEditor.svelte';
	import { excerptText, type Excerpt } from '$lib/utils/chat-excerpt';
	import {
		getBookmarkContent,
		getBookmarks,
		searchBookmarks,
		removeBookmark,
		type MessageBookmark
	} from '$lib/apis/bookmarks';
	import {
		user,
		bookmarksState,
		chatBookmarkIds,
		mobile,
		pendingMessageReveal,
		showSidebar
	} from '$lib/stores';
	import { snippetParts } from '$lib/utils/search-snippet';
	import Modal from '$lib/components/common/Modal.svelte';
	import Spinner from '$lib/components/common/Spinner.svelte';

	/** 收藏: the replies a person kept, newest first. Opening one goes to its chat at that reply. */
	export let show = false;

	import type { Readable } from 'svelte/store';
	import type { i18n as I18n } from 'i18next';
	const i18n = getContext<Readable<I18n>>('i18n');

	let bookmarks: MessageBookmark[] | null = null;
	let error = '';
	let query = '';
	let removing: string | null = null;

	let generation = 0;
	let previewing = '';
	let excerpt: Excerpt | null = null;
	let previewError = '';
	let loadedTerm = '';
	let reading = false;
	let timer: ReturnType<typeof setTimeout>;
	const invalidate = () => {
		clearTimeout(timer);
		previewing = '';
		previewError = '';
		return ++generation;
	};
	let account = $user?.id;
	const load = (visible: boolean, term: string, owner = $user?.id) => {
		if (owner !== account) {
			account = owner;
			excerpt = null;
			bookmarks = null;
			query = '';
			term = '';
		}
		const seq = invalidate();
		// rows on screen stay while the next ones are read
		if (!visible || !bookmarks?.length) bookmarks = null;
		error = '';
		reading = visible;
		if (!visible) return;
		const read = async () => {
			try {
				const rows = term
					? await searchBookmarks(localStorage.token, term)
					: await getBookmarks(localStorage.token);
				if (seq !== generation) return;
				reading = false;
				if (!Array.isArray(rows)) throw new Error();
				bookmarks = rows;
				loadedTerm = term;
				if (!term) bookmarksState.set(rows.length ? 'some' : 'none');
			} catch (e) {
				if (seq !== generation) return;
				reading = false;
				const status = (e as { status?: number })?.status;
				if (status === 401 || status === 403) bookmarks = null;
				bookmarks ??= [];
				error = bookmarks.length ? '刷新失败，仍显示上次的结果' : '收藏没有加载出来';
			}
		};
		if (term) timer = setTimeout(read, 200);
		else void read();
	};
	onDestroy(invalidate);
	$: if (!show) query = '';
	$: needle = query.trim();
	$: if (!show) excerpt = null;
	$: owner = $user?.id;
	$: load(show, needle, owner);

	async function preview(bookmark: MessageBookmark) {
		if (previewing || reading || error || removing) return;
		const seq = generation;
		const token = localStorage.token;
		previewing = bookmark.id;
		previewError = '';
		try {
			const result = await getBookmarkContent(token, bookmark.id);
			if (seq !== generation || !show || token !== localStorage.token) return;
			if (result.chat_id !== bookmark.chat_id || result.message_id !== bookmark.message_id)
				throw new Error();
			const content = excerptText(result.content, bookmark.role ?? 'assistant');
			if (!content.trim()) {
				previewError = '这条消息没有可摘录的文字，可点原消息查看附件。';
				return;
			}
			excerpt = {
				chatId: result.chat_id,
				messageId: result.message_id,
				title: bookmark.chat_title || '收藏摘录',
				content
			};
		} catch (e) {
			if (seq !== generation) return;
			const status = (e as { status?: number })?.status;
			if (status === 401 || status === 403) {
				bookmarks = [];
				error = '登录状态已变化，请重新登录后再试';
				return;
			}
			previewError =
				status === 404
					? '找不到收藏或原消息，无法摘录全文。'
					: '读取原消息失败，请再点一次「摘录」重试。';
		} finally {
			if (seq === generation) previewing = '';
		}
	}

	const open = async (bookmark: MessageBookmark) => {
		show = false;
		pendingMessageReveal.set({ chatId: bookmark.chat_id, messageId: bookmark.message_id });
		if ($mobile) showSidebar.set(false);
		await goto(`/c/${bookmark.chat_id}`);
	};

	const remove = async (bookmark: MessageBookmark) => {
		if (removing) return;
		const seq = generation;
		removing = bookmark.id;
		try {
			await removeBookmark(localStorage.token, bookmark.id);
			if (seq === generation && !reading)
				bookmarks = (bookmarks ?? []).filter((item) => item.id !== bookmark.id);
			else if (show) load(show, needle);
			// the last one gone: 收藏 leaves the user menu
			if (bookmarks?.length === 0) bookmarksState.set(needle ? 'unknown' : 'none');
			chatBookmarkIds.update((state) => {
				if (state.chatId !== bookmark.chat_id) return state;
				const ids = new Set(state.ids);
				ids.delete(bookmark.message_id);
				return { chatId: state.chatId, ids };
			});
		} catch (e) {
			toast.error(typeof e === 'string' && e ? e : '没有删掉，请稍后再试');
		} finally {
			removing = null;
		}
	};
</script>

<Modal size="lg" bind:show dismissible={!excerpt}>
	<div>
		<HaloDialogHeader
			onClose={() => {
				show = false;
			}}>收藏</HaloDialogHeader
		>

		<div class="flex flex-col w-full px-5 pb-4 dark:text-gray-200">
			<div class="flex w-full mt-2 items-center">
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 20 20"
					fill="currentColor"
					class="ml-1 mr-3 w-4 h-4 shrink-0 text-gray-500"
					aria-hidden="true"
				>
					<path
						fill-rule="evenodd"
						d="M9 3.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2 9a7 7 0 1112.452 4.391l3.328 3.329a.75.75 0 11-1.06 1.06l-3.329-3.328A7 7 0 012 9z"
						clip-rule="evenodd"
					/>
				</svg>
				<input
					class="w-full text-sm pr-4 py-1 outline-hidden bg-transparent"
					bind:value={query}
					type="search"
					maxlength="512"
					aria-label="搜索收藏"
					placeholder="搜索收藏"
				/>
			</div>
			<hr class="border-gray-100 dark:border-gray-850 my-2" />

			{#if error}
				<p role="alert" class="py-2 text-center text-sm">
					{error}
					<button
						type="button"
						class="rounded-lg px-3 py-2 underline"
						on:click={() => load(show, needle)}>重试</button
					>
				</p>
			{:else if previewError}
				<p role="alert" class="py-2 text-sm text-amber-700 dark:text-amber-300">{previewError}</p>
			{:else if reading && bookmarks?.length}
				<p role="status" class="text-xs opacity-70">正在更新…</p>
			{/if}
			<div class="max-h-[60dvh] overflow-y-auto scrollbar-hidden">
				{#if bookmarks === null}
					<div class="flex justify-center py-8"><Spinner className="size-5" /></div>
				{:else if error && !bookmarks.length}
					<!-- Retry above, no empty state for a failed request. -->
				{:else if !needle && bookmarks.length === 0}
					<div class="py-8 text-center text-sm leading-6 text-gray-500 dark:text-gray-400">
						还没有收藏。<br />在回复下方的「更多」菜单里点「收藏」，好的回答就会留在这里。
					</div>
				{:else if bookmarks.length === 0}
					<div class="py-8 text-center text-sm text-gray-500">{$i18n.t('No results found')}</div>
				{:else}
					<div class="flex flex-col gap-0.5 pb-1">
						{#each bookmarks as bookmark (bookmark.id)}
							<div
								class="group flex items-start gap-2 rounded-xl px-3 py-2 transition hover:bg-gray-50 dark:hover:bg-gray-850"
								data-halo-bookmark={bookmark.id}
							>
								<button
									type="button"
									class="min-w-0 flex-1 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/50 rounded-lg"
									on:click={() => open(bookmark)}
								>
									<div
										class="line-clamp-3 break-words text-sm leading-[1.45] text-gray-800 dark:text-gray-100"
									>
										{#if loadedTerm}
											{#each snippetParts(bookmark.excerpt ?? '', loadedTerm) as piece}{#if piece.match}<mark
														class="rounded-sm bg-amber-200/70 px-px text-gray-900 dark:bg-amber-400/30 dark:text-amber-100"
														>{piece.text}</mark
													>{:else}{piece.text}{/if}{/each}
										{:else}
											{bookmark.excerpt || '（没有文字内容）'}
										{/if}
									</div>
									<div
										class="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400"
									>
										<span class="truncate">{bookmark.chat_title}</span>
										{#if bookmark.chat_archived}
											<span
												class="shrink-0 rounded px-1 py-0.5 text-2xs leading-none ring-1 ring-inset ring-gray-200 dark:ring-gray-700"
												>{$i18n.t('Archived')}</span
											>
										{/if}
										<span class="shrink-0"
											>· {dayjs(bookmark.created_at * 1000).format('YYYY-MM-DD')}</span
										>
									</div>
								</button>
								<div class="flex shrink-0 flex-col gap-0.5 text-xs">
									<button
										type="button"
										class="rounded-lg px-2 py-2.5 text-sky-700 hover:bg-sky-500/10 disabled:opacity-50 dark:text-sky-300"
										disabled={reading || !!error || !!previewing || !!removing}
										on:click={() => preview(bookmark)}
									>
										{previewing === bookmark.id ? '正在读取…' : '摘录'}
									</button>
									<button
										type="button"
										class="rounded-lg px-2 py-2.5 text-gray-500 hover:bg-gray-500/10 disabled:opacity-50 dark:text-gray-400"
										disabled={reading || !!error || !!removing || !!previewing}
										aria-label="取消收藏"
										on:click={() => remove(bookmark)}>取消收藏</button
									>
								</div>
							</div>
						{/each}
					</div>
				{/if}
			</div>
		</div>
	</div>
</Modal>

{#if show && excerpt}
	<ExcerptEditor {excerpt} close={() => (excerpt = null)} on:open={() => (show = false)} />
{/if}
