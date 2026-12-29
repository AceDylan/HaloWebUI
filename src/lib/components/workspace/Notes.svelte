<script lang="ts">
	import { consumeWorkspaceItem } from './search-link';
	export let linkedItem = '';
	/** The 日志 page's 草稿 tab: takes one of the user's own notes over as the entry being written. */
	export let onUse: ((id: string) => void) | null = null;
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import { onMount, onDestroy, getContext } from 'svelte';
	import { user, models, socket, pendingMessageReveal } from '$lib/stores';
	import { goto, beforeNavigate } from '$app/navigation';
	import { handleLeave } from '$lib/utils/unsaved-guard';
	import { noteSource, markdownFileName } from '$lib/utils/chat-excerpt';
	import fileSaver from 'file-saver';
	import {
		getNotes, searchNotes,
		getNoteById,
		createNewNote,
		updateNoteById,
		deleteNoteById
	} from '$lib/apis/notes';
	import { generateTitle } from '$lib/apis';
	import { uploadFile } from '$lib/apis/files';
	import { WEBUI_API_BASE_URL } from '$lib/constants';
	import Tooltip from '../common/Tooltip.svelte';
	import ConfirmDialog from '../common/ConfirmDialog.svelte';
	import Search from '../icons/Search.svelte';
	import Plus from '../icons/Plus.svelte';
	import GarbageBin from '../icons/GarbageBin.svelte';
	import Spinner from '../common/Spinner.svelte';
	import StarcoreEmpty from '$lib/components/scifi/StarcoreEmpty.svelte';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';

	import type { Readable } from 'svelte/store';
	import type { i18n as I18n } from 'i18next';
	const i18n = getContext<Readable<I18n>>('i18n');

	let loaded = false;
	let loadError = '';
	let loading = false;
	let notes: any[] = [];
	let filteredItems: any[] = [];
	let query = '';
	let sortBy = 'updated'; // 'name' | 'updated' | 'created'

	let showEditor = false;
	let editingNote: any = null;
	let noteForm: any = { title: '', content: '' };

	let showDeleteConfirm = false;
	let deletingNoteId = '';

	let generatingTitle = false;
	let uploadingImage = false;
	let imageInput: HTMLInputElement;

	// Floating format menu
	let showFormatMenu = false;
	let formatMenuX = 0;
	let formatMenuY = 0;

	// Collaborative editing state
	let activeEditors: Array<{ id: string; name: string; profile_image_url: string }> = [];
	let typingUsers: Set<string> = new Set();
	let typingTimer: ReturnType<typeof setTimeout> | null = null;
	let savingNote = false;
	let editorSession = 0;
	// Never advance the editing baseline while local content differs. The user
	// can compare the two copies and decide how to merge them.
	let conflict: { latest?: any } | null = null;
	const versionOf = (note: any) => Number(note?.meta?.version ?? 0);
	const sameText = (a: any, b: any) => a?.title === b?.title && a?.content === b?.content;

	const visibility = (acl: Record<string, unknown> | null) =>
		acl == null ? '所有成员可读' : Object.keys(acl).length ? '按指定权限共享' : '仅作者和管理员可见';
	$: source = editingNote && $user?.id && editingNote.user_id === $user.id
		? noteSource(editingNote.data) : null;

	beforeNavigate((navigation) => {
		// A link to another note on this page already goes through closeEditor().
		if (navigation.type !== 'leave' && navigation.to?.url.pathname === '/workspace/notes') return;
		handleLeave(navigation, showEditor && (savingNote || uploadingImage ||
			!sameText(noteForm, editingNote ?? { title: '', content: '' })));
	});

	function returnToSource() {
		const target = source;
		if (!target) return;
		closeEditor();
		if (showEditor) return;
		pendingMessageReveal.set(target);
		void goto('/c/' + encodeURIComponent(target.chatId));
	}

	async function makePrivate() {
		const note = editingNote;
		if (!note || note.user_id !== $user?.id || note.access_control !== null || savingNote || conflict) return;
		if (!window.confirm('设为私有后，仅作者和管理员可见。正文的未保存修改会留在编辑器中。')) return;
		savingNote = true;
		try {
			const result = await updateNoteById(localStorage.token, note.id, {
				access_control: {}, expected_version: versionOf(note)
			});
			if (result?.id !== note.id || !result.access_control) throw new Error('未确认权限更新，请刷新后核对');
			editingNote = result;
			toast.success('已设为私有');
			await loadNotes();
		} catch (err) {
			if ((err as { status?: number })?.status === 409) await refreshEditor(true);
			else toast.error(formatError(err));
		} finally {
			savingNote = false;
		}
	}

	async function refreshEditor(mustResolve = false) {
		if (!showEditor || !editingNote) return;
		const id = editingNote.id;
		const session = editorSession;
		if (mustResolve && !conflict) conflict = {};
		try {
			// Socket notifications are invalidations, never trusted note contents.
			const fresh = await fetchFullNote({ id });
			if (!showEditor || session !== editorSession || editingNote?.id !== id) return;
			if (versionOf(fresh) <= versionOf(editingNote) ||
				(conflict?.latest && versionOf(fresh) < versionOf(conflict.latest))) return;
			if (sameText(noteForm, editingNote) && !conflict) {
				editingNote = fresh;
				noteForm = { title: fresh.title, content: fresh.content };
				resetHistory();
			} else if (sameText(fresh, editingNote)) {
				// A reorder changed metadata only; the text baseline still matches.
				editingNote = fresh;
				conflict = null;
			} else {
				conflict = { latest: fresh };
			}
		} catch (err) {
			if (session !== editorSession || !showEditor) return;
			toast.error(formatError(err));
		}
	}

	function keepDraftForMerge() {
		if (!conflict?.latest) return;
		editingNote = conflict.latest;
		conflict = null;
		// Keep the form and undo history. A later save still uses compare-and-swap.
	}

	async function copyDraft() {
		try {
			await navigator.clipboard.writeText(`${noteForm.title}\n\n${noteForm.content}`);
			toast.success($i18n.t('Copied to clipboard'));
		} catch {
			toast.error($i18n.t('Failed to copy'));
		}
	}

	const noteEventHandler = async (event: any) => {
		if (!editingNote || event.note_id !== editingNote.id) return;

		const { data, user: eventUser } = event;
		if (!data) return;

		switch (data.type) {
			case 'presence:join':
				if (eventUser && eventUser.id !== $user?.id) {
					activeEditors = [...activeEditors.filter((e) => e.id !== eventUser.id), eventUser];
				}
				break;
			case 'presence:leave':
				if (eventUser) {
					activeEditors = activeEditors.filter((e) => e.id !== eventUser.id);
					typingUsers.delete(eventUser.id);
					typingUsers = typingUsers;
				}
				break;
			case 'presence:list':
				activeEditors = data.editors || [];
				break;
			case 'content:update':
				// Another tab or device can use the same account. Ignore old revisions, not users.
				if (data.version == null || Number(data.version) > versionOf(editingNote)) {
					await refreshEditor();
				}
				break;
			case 'typing':
				if (eventUser && eventUser.id !== $user?.id) {
					typingUsers.add(eventUser.id);
					typingUsers = typingUsers;
					// Clear typing after 3 seconds
					setTimeout(() => {
						typingUsers.delete(eventUser.id);
						typingUsers = typingUsers;
					}, 3000);
				}
				break;
		}
	};

	const joinNoteRoom = (noteId: string) => {
		$socket?.emit('note:join', { note_id: noteId });
		$socket?.on('note-events', noteEventHandler);
	};

	const leaveNoteRoom = (noteId: string) => {
		$socket?.emit('note:leave', { note_id: noteId });
		$socket?.off('note-events', noteEventHandler);
		activeEditors = [];
		typingUsers = new Set();
	};

	const emitTyping = () => {
		if (!editingNote) return;
		if (typingTimer) clearTimeout(typingTimer);
		typingTimer = setTimeout(() => {
			$socket?.emit('note:typing', { note_id: editingNote.id });
		}, 300);
	};

	// Undo/redo history stack
	const MAX_HISTORY = 100;
	let undoStack: string[] = [];
	let redoStack: string[] = [];
	let lastSnapshot = '';
	let snapshotTimer: ReturnType<typeof setTimeout> | null = null;

	function pushUndoSnapshot() {
		const current = noteForm.content;
		if (current === lastSnapshot) return;
		undoStack = [...undoStack.slice(-(MAX_HISTORY - 1)), lastSnapshot];
		redoStack = [];
		lastSnapshot = current;
	}

	function scheduleSnapshot() {
		if (snapshotTimer) clearTimeout(snapshotTimer);
		snapshotTimer = setTimeout(pushUndoSnapshot, 400);
	}

	function handleUndo() {
		// Ctrl+Z may precede the 400 ms snapshot timer.
		pushUndoSnapshot();
		if (undoStack.length === 0) return;
		redoStack = [...redoStack, noteForm.content];
		noteForm.content = undoStack[undoStack.length - 1];
		undoStack = undoStack.slice(0, -1);
		lastSnapshot = noteForm.content;
	}

	function handleRedo() {
		if (redoStack.length === 0) return;
		undoStack = [...undoStack, noteForm.content];
		noteForm.content = redoStack[redoStack.length - 1];
		redoStack = redoStack.slice(0, -1);
		lastSnapshot = noteForm.content;
	}

	function resetHistory() {
		undoStack = [];
		redoStack = [];
		lastSnapshot = noteForm.content;
		if (snapshotTimer) clearTimeout(snapshotTimer);
	}

	// Drag-and-drop reorder
	let dragIndex: number | null = null;
	let dropIndex: number | null = null;

	const handleDragStart = (index: number) => {
		dragIndex = index;
	};

	const handleDragOver = (index: number) => {
		if (dragIndex === null || dragIndex === index) return;
		dropIndex = index;
	};

	const handleDrop = async () => {
		if (dragIndex === null || dropIndex === null || dragIndex === dropIndex) {
			dragIndex = null;
			dropIndex = null;
			return;
		}
		// Reorder the filtered list
		const reordered = [...filteredItems];
		const [moved] = reordered.splice(dragIndex, 1);
		reordered.splice(dropIndex, 0, moved);

		// Assign new order values and update remotely
		const updates: Promise<any>[] = [];
		for (let i = 0; i < reordered.length; i++) {
			const note = reordered[i];
			const newOrder = reordered.length - i; // higher = first
			if ((note.meta?.order ?? 0) !== newOrder) {
				const expected = versionOf(note);
				note.meta = { ...(note.meta || {}), order: newOrder };
				updates.push(
					updateNoteById(localStorage.token, note.id, {
						meta: { order: newOrder }, expected_version: expected
					})
				);
			}
		}
		// Apply reorder locally immediately
		notes = notes.slice().sort((a: any, b: any) => {
			const oa = a.meta?.order ?? 0;
			const ob = b.meta?.order ?? 0;
			if (ob !== oa) return ob - oa;
			return b.updated_at - a.updated_at;
		});
		dragIndex = null;
		dropIndex = null;

		if (updates.length > 0) {
			try {
				const results = await Promise.allSettled(updates);
				if (results.some((result) => result.status === 'rejected')) throw new Error();
			} catch {
				toast.error($i18n.t('Failed to save order'));
			} finally {
				await loadNotes();
			}
		}
	};

	let matches: any[] = [];
	let moreMatches = false;
	let searchError = '';
	let searching = false;
	let generation = 0;
	let searchTimer: ReturnType<typeof setTimeout>;
	let ready = false;

	async function runSearch(term: string, sort: string, gen: number, append = false) {
		if (gen !== generation) return;
		searching = true;
		searchError = '';
		try {
			const page = await searchNotes(localStorage.token, term, append ? matches.length : 0, sort);
			if (gen !== generation) return;
			matches = append ? [...matches, ...page.items] : page.items;
			moreMatches = page.has_more;
		} catch (err) {
			if (gen === generation) searchError = formatError(err);
		} finally {
			if (gen === generation) searching = false;
		}
	}
	function queueSearch(term: string, sort: string) {
		const gen = ++generation;
		clearTimeout(searchTimer);
		matches = []; moreMatches = false; searchError = ''; searching = !!term;
		if (term) searchTimer = setTimeout(() => runSearch(term, sort, gen), 200);
	}
	$: if (ready) queueSearch(query.trim(), sortBy);
	$: filteredItems = query.trim() ? matches : [...notes]
		.sort((a: any, b: any) => {
			if (sortBy === 'name') return (a.title || '').localeCompare(b.title || '');
			if (sortBy === 'created') return (b.created_at || 0) - (a.created_at || 0);
			// 'updated' — preserve manual order, fall back to updated_at
			const oa = a.meta?.order ?? 0;
			const ob = b.meta?.order ?? 0;
			if (ob !== oa) return ob - oa;
			return b.updated_at - a.updated_at;
		});

	const loadNotes = async () => {
		loading = true;
		try {
			notes = await getNotes(localStorage.token);
			if (ready && query.trim()) queueSearch(query.trim(), sortBy);
			loadError = '';
		} catch (err) {
			const detail = err?.detail ?? err?.message;
			loadError = typeof detail === 'string' ? detail : '请检查网络后重试';
		} finally {
			loading = false;
			loaded = true;
		}
	};

	const fetchFullNote = async (note: any) => {
		if (!note?.id) return note;
		const full = await getNoteById(localStorage.token, note.id);
		if (full?.id !== note.id || typeof full.content !== 'string' || typeof full.title !== 'string') {
			throw new Error('未能读取完整笔记，请重试');
		}
		return full;
	};

	const openCreateModal = () => {
		editorSession++;
		conflict = null;
		editingNote = null;
		noteForm = { title: '', content: '' };
		resetHistory();
		showEditor = true;
	};

	const openEditModal = async (note: { id: string }) => {
		if (showEditor) {
			if (editingNote?.id === note.id) return;
			closeEditor();
			if (showEditor) return;
		}
		const session = ++editorSession;
		try {
			const fullNote = await fetchFullNote(note);
			if (!ready || session !== editorSession) return;
			conflict = null;
			editingNote = fullNote;
			noteForm = {
				title: fullNote.title ?? '',
				content: fullNote.content ?? ''
			};
			resetHistory();
			showEditor = true;
			joinNoteRoom(fullNote.id);
		} catch (err) {
			toast.error(formatError(err));
		}
	};

	let requestedNote = '';
	const openLinkedNote = async (id: string) => {
		requestedNote = id;
		await openEditModal({ id });
		if (ready && linkedItem === id) consumeWorkspaceItem(id);
	};
	$: if (!linkedItem) requestedNote = '';
	else if (ready && linkedItem !== requestedNote) void openLinkedNote(linkedItem);

	const saveNote = async () => {
		if (savingNote || conflict || generatingTitle || uploadingImage) return;
		if (!noteForm.title.trim()) {
			toast.error($i18n.t('Title is required'));
			return;
		}
		const submitted = { title: noteForm.title, content: noteForm.content };
		savingNote = true;
		try {
			const existing = Boolean(editingNote);
			const saved = existing
				? await updateNoteById(localStorage.token, editingNote.id, {
					...submitted, expected_version: versionOf(editingNote)
				}) : await createNewNote(localStorage.token, { ...submitted, access_control: {} });
			if (!saved?.id) throw new Error('未收到保存回执，请重试');
			toast.success($i18n.t(existing ? 'Note updated' : 'Note created'));
			// A slow response must not close over edits made after clicking Save.
			if (sameText(noteForm, submitted)) dismissEditor();
			else {
				editingNote = saved;
				if (!conflict?.latest || versionOf(conflict.latest) <= versionOf(saved)) conflict = null;
				if (!existing) joinNoteRoom(saved.id);
			}
			await loadNotes();
		} catch (err) {
			if (editingNote && (err as { status?: number })?.status === 409) await refreshEditor(true);
			else toast.error(formatError(err));
		} finally {
			savingNote = false;
		}
	};

	const dismissEditor = () => {
		editorSession++;
		if (typingTimer) clearTimeout(typingTimer);
		if (editingNote) leaveNoteRoom(editingNote.id);
		editingNote = null;
		conflict = null;
		showEditor = false;
		generatingTitle = false;
		uploadingImage = false;
		showFormatMenu = false;
	};

	const closeEditor = () => {
		if (savingNote) return;
		if ((uploadingImage || !sameText(noteForm, editingNote ?? { title: '', content: '' })) &&
			!window.confirm('放弃当前未保存的修改并关闭？')) return;
		dismissEditor();
	};

	const confirmDelete = (id: string) => {
		deletingNoteId = id;
		showDeleteConfirm = true;
	};

	const handleDelete = async () => {
		try {
			await deleteNoteById(localStorage.token, deletingNoteId);
			toast.success($i18n.t('Note deleted'));
			await loadNotes();
		} catch (err) {
			toast.error(formatError(err));
		}
	};

	const handleGenerateTitle = async () => {
		if (!noteForm.content.trim()) {
			toast.error($i18n.t('Write some content first'));
			return;
		}

		const modelList = $models ?? [];
		if (modelList.length === 0) {
			toast.error($i18n.t('No models available'));
			return;
		}
		const modelId = modelList[0]?.id;
		if (!modelId) return;

		const session = editorSession;
		const original = noteForm.title;
		const body = noteForm.content;
		generatingTitle = true;
		try {
			const title = await generateTitle(localStorage.token, modelId, [
				{ role: 'user', content: noteForm.content.slice(0, 2000) }
			]);
			if (session === editorSession && noteForm.title === original && noteForm.content === body &&
				title && typeof title === 'string') {
				noteForm.title = title;
			}
		} catch (err) {
			if (session === editorSession) toast.error($i18n.t('Failed to generate title'));
		} finally {
			if (session === editorSession) generatingTitle = false;
		}
	};

	const handleCopyContent = async (note: { id: string }) => {
		try {
			const fullNote = await fetchFullNote(note);
			await navigator.clipboard.writeText(fullNote.content || '');
			toast.success($i18n.t('Copied to clipboard'));
		} catch {
			toast.error($i18n.t('Failed to copy'));
		}
	};

	const insertChecklist = () => {
		const template = '- [ ] ';
		const textarea = document.getElementById('note-content-textarea') as HTMLTextAreaElement;
		if (!textarea) {
			noteForm.content = noteForm.content + (noteForm.content ? '\n' : '') + template;
			return;
		}
		const start = textarea.selectionStart;
		const before = noteForm.content.slice(0, start);
		const after = noteForm.content.slice(start);
		const prefix = before.length > 0 && !before.endsWith('\n') ? '\n' : '';
		noteForm.content = before + prefix + template + after;

		requestAnimationFrame(() => {
			const pos = start + prefix.length + template.length;
			textarea.setSelectionRange(pos, pos);
			textarea.focus();
		});
	};

	const insertTextAtCursor = (text: string) => {
		const textarea = document.getElementById('note-content-textarea') as HTMLTextAreaElement;
		if (!textarea) {
			noteForm.content += text;
			return;
		}
		const start = textarea.selectionStart;
		const before = noteForm.content.slice(0, start);
		const after = noteForm.content.slice(textarea.selectionEnd);
		const prefix = before.length > 0 && !before.endsWith('\n') ? '\n' : '';
		noteForm.content = before + prefix + text + after;
		const newPos = start + prefix.length + text.length;
		requestAnimationFrame(() => {
			textarea.setSelectionRange(newPos, newPos);
			textarea.focus();
		});
	};

	const handleImageFile = async (file: File) => {
		if (!file.type.startsWith('image/')) {
			toast.error($i18n.t('Only image files are supported'));
			return;
		}
		if (file.size > 20 * 1024 * 1024) {
			toast.error($i18n.t('Image must be smaller than 20MB'));
			return;
		}
		if (uploadingImage) return;
		const session = editorSession;
		uploadingImage = true;
		try {
			const result = await uploadFile(localStorage.token, file) as { id?: string } | null;
			if (session === editorSession && typeof result?.id === 'string' && result.id) {
				const url = `${WEBUI_API_BASE_URL}/files/${result.id}/content`;
				const alt = file.name.replace(/\.[^.]+$/, '');
				insertTextAtCursor(`![${alt}](${url})`);
				scheduleSnapshot();
			}
		} catch (err) {
			if (session === editorSession) toast.error($i18n.t('Failed to upload image'));
		} finally {
			if (session === editorSession) uploadingImage = false;
		}
	};

	const handleImagePaste = (e: ClipboardEvent) => {
		const items = e.clipboardData?.items;
		if (!items) return;
		for (const item of items) {
			if (item.type.startsWith('image/')) {
				e.preventDefault();
				const file = item.getAsFile();
				if (file) handleImageFile(file);
				return;
			}
		}
	};

	const wrapSelection = (prefix: string, suffix: string) => {
		const textarea = document.getElementById('note-content-textarea') as HTMLTextAreaElement;
		if (!textarea) return;
		const start = textarea.selectionStart;
		const end = textarea.selectionEnd;
		if (start === end) return;
		const selected = noteForm.content.slice(start, end);
		const wrapped = prefix + selected + suffix;
		noteForm.content = noteForm.content.slice(0, start) + wrapped + noteForm.content.slice(end);
		showFormatMenu = false;
		scheduleSnapshot();
		requestAnimationFrame(() => {
			textarea.setSelectionRange(start + prefix.length, end + prefix.length);
			textarea.focus();
		});
	};

	const insertLink = () => {
		const textarea = document.getElementById('note-content-textarea') as HTMLTextAreaElement;
		if (!textarea) return;
		const start = textarea.selectionStart;
		const end = textarea.selectionEnd;
		const selected = noteForm.content.slice(start, end);
		const linked = `[${selected || 'text'}](url)`;
		noteForm.content = noteForm.content.slice(0, start) + linked + noteForm.content.slice(end);
		showFormatMenu = false;
		scheduleSnapshot();
		const urlStart = start + (selected ? selected.length + 3 : 7);
		requestAnimationFrame(() => {
			textarea.setSelectionRange(urlStart, urlStart + 3);
			textarea.focus();
		});
	};

	const checkSelection = () => {
		const textarea = document.getElementById('note-content-textarea') as HTMLTextAreaElement;
		if (!textarea) return;
		const start = textarea.selectionStart;
		const end = textarea.selectionEnd;
		if (start === end) {
			showFormatMenu = false;
			return;
		}
		// Calculate position relative to the textarea's bounding rect
		// Use a temporary span to measure caret position
		const rect = textarea.getBoundingClientRect();
		const modalEl = textarea.closest('.flex.flex-col') as HTMLElement;
		const modalRect = modalEl?.getBoundingClientRect() || rect;
		// Approximate line/col position for the menu
		const textBefore = noteForm.content.slice(0, start);
		const lines = textBefore.split('\n');
		const lineHeight = 20; // approximate line height in px
		const charWidth = 7; // approximate char width in px
		const row = lines.length - 1;
		const col = lines[lines.length - 1].length;
		const selLen = end - start;
		formatMenuX = Math.min(
			Math.max(col * charWidth + (selLen * charWidth) / 2, 40),
			rect.width - 120
		);
		formatMenuY = row * lineHeight - textarea.scrollTop - 40;
		showFormatMenu = true;
	};

	const countChecklist = (content: string) => {
		const all = (content.match(/^- \[[ x]\] /gm) || []).length;
		if (all === 0) return null;
		const done = (content.match(/^- \[x\] /gm) || []).length;
		return { done, all };
	};

	const formatDate = (epoch: number) => {
		return new Date(epoch * 1000).toLocaleDateString(undefined, {
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});
	};

	onMount(async () => {
		ready = true;
		await loadNotes();
	});

	onDestroy(() => {
		ready = false;
		clearTimeout(searchTimer);
		generation++;
		editorSession++;
		if (typingTimer) clearTimeout(typingTimer);
		if (snapshotTimer) clearTimeout(snapshotTimer);
		if (editingNote) {
			leaveNoteRoom(editingNote.id);
		}
	});
</script>

<ConfirmDialog
	bind:show={showDeleteConfirm}
	on:confirm={handleDelete}
	title={$i18n.t('Delete Note')}
	message={$i18n.t('Are you sure you want to delete this note?')}
/>

{#if loaded}
	<div class="space-y-4">
		<div class="workspace-toolbar-row">
			<div class="workspace-count-pill">
				{filteredItems.length}
				{onUse ? '份草稿' : $i18n.t('Notes')}
			</div>
			<div class="workspace-toolbar">
				<div class="workspace-search workspace-toolbar-search">
					<Search className="size-4 text-gray-400" />
					<input
						class="w-full bg-transparent text-sm outline-none"
						bind:value={query}
						maxlength="512"
						placeholder={onUse ? '搜索草稿' : $i18n.t('Search Notes')}
					/>
				</div>
				<div class="workspace-toolbar-actions">
					<HaloSelect
						bind:value={sortBy}
						options={[
							{ value: 'updated', label: $i18n.t('Recently Updated') },
							{ value: 'created', label: $i18n.t('Recently Created') },
							{ value: 'name', label: $i18n.t('Name') }
						]}
						className="w-fit max-w-full text-xs"
					/>
					<button class="workspace-primary-button" on:click={openCreateModal}>
						<Plus className="size-4" />
						<span>{$i18n.t('Create')}</span>
					</button>
				</div>
			</div>
		</div>

		<section class="min-w-0 space-y-2">
			{#if loadError}
				<div class="workspace-empty-state" role="alert">
					<p>笔记加载失败 · {loadError}</p>
					<button class="workspace-secondary-button" disabled={loading} on:click={loadNotes}>{loading ? '加载中…' : '重试'}</button>
				</div>
			{/if}
			{#each filteredItems as note, i}
				<div
					class="glass-item flex justify-between items-start w-full px-4 py-3 transition group cursor-pointer
					{dropIndex === i && dragIndex !== null && dragIndex !== i ? 'border-t-2 border-blue-400' : ''}"
					draggable={!query.trim()}
					on:dragstart={() => handleDragStart(i)}
					on:dragover|preventDefault={() => handleDragOver(i)}
					on:drop|preventDefault={handleDrop}
					on:dragend={() => {
						dragIndex = null;
						dropIndex = null;
					}}
					on:click={() => openEditModal(note)}
					on:keydown={(event) => {
						if (event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) {
							event.preventDefault();
							void openEditModal(note);
						}
					}}
					role="button"
					tabindex="0"
				>
					<div class="flex-1 min-w-0">
						<div class="font-medium text-sm truncate" dir="auto">{note.title || '未命名草稿'}</div>
						{#if note.content}
							<div
								class="text-xs text-gray-500 dark:text-gray-400 truncate mt-0.5 max-w-[400px]"
								dir="auto"
							>
								{note.content.slice(0, 200)}
							</div>
						{/if}
						<div class="flex flex-wrap items-center gap-2 mt-1">
							<span class="text-xs text-gray-500 dark:text-gray-400">{visibility(note.access_control)}</span>
							<span class="text-xs text-gray-500 dark:text-gray-500">
								{formatDate(note.updated_at)}
							</span>
							{#if countChecklist(note.content || '')}
								{@const checks = countChecklist(note.content || '')}
								<span class="text-xs text-gray-500 dark:text-gray-500 flex items-center gap-0.5">
									<svg
										xmlns="http://www.w3.org/2000/svg"
										viewBox="0 0 20 20"
										fill="currentColor"
										class="size-3"
									>
										<path
											fill-rule="evenodd"
											d="M16.704 4.153a.75.75 0 01.143 1.052l-8 10.5a.75.75 0 01-1.127.075l-4.5-4.5a.75.75 0 011.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 011.05-.143z"
											clip-rule="evenodd"
										/>
									</svg>
									{checks.done}/{checks.all}
								</span>
							{/if}
						</div>
					</div>

					<div class="flex gap-1 items-center opacity-0 group-hover:opacity-100 focus-within:opacity-100 halo-touch-reveal transition ml-2">
						{#if onUse && note.user_id === $user?.id}
							<Tooltip content="拿来写日志（存入日志后这份草稿会移除）">
								<button
									class="workspace-chip"
									on:click|stopPropagation={() => onUse?.(note.id)}>写进日志</button
								>
							</Tooltip>
						{/if}
						<Tooltip content={$i18n.t('Copy')}>
							<button
								class="p-1.5 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-500 transition"
								aria-label={$i18n.t('Copy')}
								on:click|stopPropagation={() => handleCopyContent(note)}
							>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									viewBox="0 0 20 20"
									fill="currentColor"
									class="size-4"
								>
									<path
										d="M7 3.5A1.5 1.5 0 018.5 2h3.879a1.5 1.5 0 011.06.44l3.122 3.12A1.5 1.5 0 0117 6.622V12.5a1.5 1.5 0 01-1.5 1.5h-1v-3.379a3 3 0 00-.879-2.121L10.5 5.379A3 3 0 008.379 4.5H7v-1z"
									/>
									<path
										d="M4.5 6A1.5 1.5 0 003 7.5v9A1.5 1.5 0 004.5 18h7a1.5 1.5 0 001.5-1.5v-5.879a1.5 1.5 0 00-.44-1.06L9.44 6.439A1.5 1.5 0 008.378 6H4.5z"
									/>
								</svg>
							</button>
						</Tooltip>
						<Tooltip content={$i18n.t('Delete')}>
							<button
								class="p-1.5 rounded-lg hover:bg-red-100 dark:hover:bg-red-900/30 text-red-600 dark:text-red-500 transition"
								aria-label={$i18n.t('Delete')}
								on:click|stopPropagation={() => confirmDelete(note.id)}
							>
								<GarbageBin className="size-4" />
							</button>
						</Tooltip>
					</div>
				</div>
			{:else}
				{#if !loadError && !searchError && !searching}
				<StarcoreEmpty
					message={query
						? $i18n.t('No notes found matching your search')
						: onUse
							? '还没有草稿。写日志时点「先放着」，就会放到这里。'
							: $i18n.t('No notes yet. Create your first note to get started.')}
					showAction={!query}
					on:action={openCreateModal}
				/>
				{/if}
			{/each}
			{#if searchError || searching || moreMatches}
				<div class="flex justify-center py-2">
					{#if searchError}
						<button class="workspace-secondary-button" on:click={() => runSearch(query.trim(), sortBy, generation, !!matches.length)}>搜索失败，点击重试</button>
					{:else if searching}
						<p role="status" class="text-xs text-gray-500 dark:text-gray-400">正在搜索…</p>
					{:else}
						<button class="workspace-secondary-button" on:click={() => runSearch(query.trim(), sortBy, generation, true)}>显示更多匹配</button>
					{/if}
				</div>
			{/if}
		</section>
	</div>
{:else}
	<div class="w-full h-full flex justify-center items-center">
		<Spinner />
	</div>
{/if}

<!-- Note Editor Modal -->
{#if showEditor}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
		<div
			class="bg-white dark:bg-gray-900 rounded-2xl shadow-xl w-full min-w-0 max-w-3xl mx-4 max-h-[88dvh] flex flex-col"
		>
			<div class="flex items-center justify-between px-6 py-4 border-b dark:border-gray-800">
				<div class="flex min-w-0 items-center gap-3">
					<h3 class="shrink-0 text-lg font-semibold">
						{editingNote ? $i18n.t('Edit Note') : $i18n.t('Create Note')}
					</h3>

					{#if activeEditors.length > 0}
						<div class="flex min-w-0 overflow-x-auto items-center gap-1">
							{#each activeEditors as editor}
								<Tooltip
									content={editor.name +
										$i18n.t(typingUsers.has(editor.id) ? ' (typing...)' : ' (editing)')}
								>
									<div class="relative">
										<img
											src={editor.profile_image_url || '/user.png'}
											alt={editor.name}
											class="size-6 rounded-full ring-2 ring-green-400"
										/>
										{#if typingUsers.has(editor.id)}
											<div
												class="absolute -bottom-0.5 -right-0.5 size-2.5 bg-green-400 rounded-full animate-pulse"
											/>
										{/if}
									</div>
								</Tooltip>
							{/each}
						</div>
					{/if}
				</div>
				<button
					class="shrink-0 p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition"
					aria-label={$i18n.t('Close')}
					on:click={closeEditor}
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						class="size-5"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
					>
						<path d="M18 6L6 18M6 6l12 12" />
					</svg>
				</button>
			</div>

			<div class="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
				<div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
					<span>{visibility(editingNote ? editingNote.access_control : {})}</span>
					{#if editingNote?.access_control === null && $user?.id && editingNote.user_id === $user.id}
						<button class="py-2 underline" disabled={savingNote || !!conflict} on:click={makePrivate}>设为私有</button>
					{/if}
					{#if source}
						<button class="py-2 text-sky-700 dark:text-sky-300 underline" disabled={savingNote} on:click={returnToSource}>回到原消息</button>
					{/if}
				</div>
				{#if conflict}
					<section role="alert" class="min-w-0 space-y-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-sm text-amber-900 dark:text-amber-100">
						<strong>笔记在其他设备或窗口有更新，你的草稿仍保留在下方。</strong>
						{#if conflict.latest}
							<details>
								<summary class="cursor-pointer">对照服务器版本（v{versionOf(conflict.latest)}）</summary>
								<p class="break-words font-medium" dir="auto">{conflict.latest.title}</p>
								<pre class="max-h-44 overflow-auto whitespace-pre-wrap break-words" dir="auto">{conflict.latest.content}</pre>
							</details>
						{/if}
						<div class="flex flex-wrap gap-2">
							<button class="workspace-secondary-button" on:click={copyDraft}>复制我的草稿</button>
							{#if conflict.latest}
								<button class="workspace-secondary-button" on:click={keepDraftForMerge}>保留草稿，以此版本继续合并</button>
							{:else}
								<button class="workspace-secondary-button" on:click={() => refreshEditor(true)}>重试读取服务器版本</button>
							{/if}
						</div>
					</section>
				{/if}

				<div class="flex items-center gap-2">
					<input
						dir="auto"
						class="min-w-0 flex-1 text-xl font-semibold bg-transparent outline-none placeholder:text-gray-400"
						bind:value={noteForm.title}
						placeholder={$i18n.t('Note title...')}
					/>
					<Tooltip content={$i18n.t('Generate title with AI')}>
						<button
							class="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition shrink-0"
							disabled={generatingTitle}
							on:click={handleGenerateTitle}
						>
							{#if generatingTitle}
								<Spinner className="size-4" />
							{:else}
								<svg
									xmlns="http://www.w3.org/2000/svg"
									viewBox="0 0 20 20"
									fill="currentColor"
									class="size-4"
								>
									<path
										d="M15.98 1.804a1 1 0 00-1.96 0l-.24 1.192a1 1 0 01-.784.785l-1.192.238a1 1 0 000 1.962l1.192.238a1 1 0 01.785.785l.238 1.192a1 1 0 001.962 0l.238-1.192a1 1 0 01.785-.785l1.192-.238a1 1 0 000-1.962l-1.192-.238a1 1 0 01-.785-.785l-.238-1.192zM6.949 5.684a1 1 0 00-1.898 0l-.683 2.051a1 1 0 01-.633.633l-2.051.683a1 1 0 000 1.898l2.051.683a1 1 0 01.633.633l.683 2.051a1 1 0 001.898 0l.683-2.051a1 1 0 01.633-.633l2.051-.683a1 1 0 000-1.898l-2.051-.683a1 1 0 01-.633-.633L6.95 5.684zM13.949 13.684a1 1 0 00-1.898 0l-.184.551a1 1 0 01-.632.633l-.551.183a1 1 0 000 1.898l.551.183a1 1 0 01.633.633l.183.551a1 1 0 001.898 0l.184-.551a1 1 0 01.632-.633l.551-.183a1 1 0 000-1.898l-.551-.184a1 1 0 01-.633-.632l-.183-.551z"
									/>
								</svg>
							{/if}
						</button>
					</Tooltip>
				</div>

				<div class="flex-1 relative">
					<!-- Toolbar -->
					<div class="flex items-center gap-1 mb-2 pb-2 border-b dark:border-gray-800">
						<Tooltip content={$i18n.t('Insert checklist')}>
							<button
								class="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition"
								on:click={insertChecklist}
							>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									viewBox="0 0 20 20"
									fill="currentColor"
									class="size-4"
								>
									<path
										fill-rule="evenodd"
										d="M16.704 4.153a.75.75 0 01.143 1.052l-8 10.5a.75.75 0 01-1.127.075l-4.5-4.5a.75.75 0 011.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 011.05-.143z"
										clip-rule="evenodd"
									/>
								</svg>
							</button>
						</Tooltip>

						<Tooltip content={$i18n.t('Insert image')}>
							<button
								class="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition"
								disabled={uploadingImage}
								on:click={() => imageInput?.click()}
							>
								{#if uploadingImage}
									<Spinner className="size-4" />
								{:else}
									<svg
										xmlns="http://www.w3.org/2000/svg"
										viewBox="0 0 20 20"
										fill="currentColor"
										class="size-4"
									>
										<path
											fill-rule="evenodd"
											d="M1 5.25A2.25 2.25 0 013.25 3h13.5A2.25 2.25 0 0119 5.25v9.5A2.25 2.25 0 0116.75 17H3.25A2.25 2.25 0 011 14.75v-9.5zm1.5 5.81v3.69c0 .414.336.75.75.75h13.5a.75.75 0 00.75-.75v-2.69l-2.22-2.219a.75.75 0 00-1.06 0l-1.91 1.909-4.97-4.969a.75.75 0 00-1.06 0L2.5 11.06zm10-3.56a1.5 1.5 0 113 0 1.5 1.5 0 01-3 0z"
											clip-rule="evenodd"
										/>
									</svg>
								{/if}
							</button>
						</Tooltip>

						<div class="w-px h-4 bg-gray-200 dark:bg-gray-700 mx-0.5" />

						<Tooltip content={$i18n.t('Undo') + ' (Ctrl+Z)'}>
							<button
								class="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition
									{undoStack.length > 0 || noteForm.content !== lastSnapshot
									? 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'
									: 'text-gray-300 dark:text-gray-700 cursor-not-allowed'}"
								disabled={undoStack.length === 0 && noteForm.content === lastSnapshot}
								on:click={handleUndo}
							>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									viewBox="0 0 20 20"
									fill="currentColor"
									class="size-4"
								>
									<path
										fill-rule="evenodd"
										d="M7.793 2.232a.75.75 0 01-.025 1.06L3.622 7.25h10.003a5.375 5.375 0 010 10.75H10.75a.75.75 0 010-1.5h2.875a3.875 3.875 0 000-7.75H3.622l4.146 3.957a.75.75 0 01-1.036 1.085l-5.5-5.25a.75.75 0 010-1.085l5.5-5.25a.75.75 0 011.06.025z"
										clip-rule="evenodd"
									/>
								</svg>
							</button>
						</Tooltip>

						<Tooltip content={$i18n.t('Redo') + ' (Ctrl+Shift+Z)'}>
							<button
								class="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition
									{redoStack.length > 0
									? 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'
									: 'text-gray-300 dark:text-gray-700 cursor-not-allowed'}"
								disabled={redoStack.length === 0}
								on:click={handleRedo}
							>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									viewBox="0 0 20 20"
									fill="currentColor"
									class="size-4"
								>
									<path
										fill-rule="evenodd"
										d="M12.207 2.232a.75.75 0 00.025 1.06l4.146 3.958H6.375a5.375 5.375 0 000 10.75H9.25a.75.75 0 000-1.5H6.375a3.875 3.875 0 010-7.75h10.003l-4.146 3.957a.75.75 0 001.036 1.085l5.5-5.25a.75.75 0 000-1.085l-5.5-5.25a.75.75 0 00-1.06.025z"
										clip-rule="evenodd"
									/>
								</svg>
							</button>
						</Tooltip>
					</div>

					<textarea
						id="note-content-textarea"
						dir="auto"
						class="w-full px-0 py-2 bg-transparent text-sm outline-none min-h-[300px] resize-none"
						bind:value={noteForm.content}
						placeholder={$i18n.t('Start writing...')}
						on:input={() => {
							scheduleSnapshot();
							emitTyping();
						}}
						on:paste={handleImagePaste}
						on:mouseup={checkSelection}
						on:keyup={checkSelection}
						on:blur={() => setTimeout(() => (showFormatMenu = false), 200)}
						on:keydown={(e) => {
							if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !e.isComposing) {
								e.preventDefault();
								void saveNote();
								return;
							}
							// Undo: Ctrl+Z
							if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) {
								e.preventDefault();
								handleUndo();
								return;
							}
							// Redo: Ctrl+Shift+Z or Ctrl+Y
							if (
								(e.ctrlKey || e.metaKey) &&
								(e.key === 'Z' || e.key === 'y') &&
								(e.shiftKey || e.key === 'y')
							) {
								e.preventDefault();
								handleRedo();
								return;
							}

							if (e.key === 'Enter') {
								const ta = e.currentTarget;
								const pos = ta.selectionStart;
								const lines = noteForm.content.slice(0, pos).split('\n');
								const currentLine = lines[lines.length - 1];
								const checkMatch = currentLine.match(/^- \[[ x]\] /);
								if (checkMatch) {
									if (currentLine.trim() === '- [ ]' || currentLine.trim() === '- [x]') {
										e.preventDefault();
										const lineStart = pos - currentLine.length;
										noteForm.content =
											noteForm.content.slice(0, lineStart) + noteForm.content.slice(pos);
										requestAnimationFrame(() => ta.setSelectionRange(lineStart, lineStart));
									} else {
										e.preventDefault();
										const insert = '\n- [ ] ';
										noteForm.content =
											noteForm.content.slice(0, pos) + insert + noteForm.content.slice(pos);
										const newPos = pos + insert.length;
										requestAnimationFrame(() => ta.setSelectionRange(newPos, newPos));
									}
								}
							}
						}}
					></textarea>

					<!-- Floating format menu -->
					{#if showFormatMenu}
						<div
							class="absolute z-10 flex items-center gap-0.5 px-1.5 py-1 rounded-lg bg-gray-800 dark:bg-gray-700 shadow-lg"
							style="left: {formatMenuX}px; top: {formatMenuY}px; transform: translateX(-50%);"
						>
							<button
								class="px-1.5 py-0.5 text-xs font-bold text-white hover:bg-gray-700 dark:hover:bg-gray-600 rounded"
								title="Bold"
								on:mousedown|preventDefault={() => wrapSelection('**', '**')}>B</button
							>
							<button
								class="px-1.5 py-0.5 text-xs italic text-white hover:bg-gray-700 dark:hover:bg-gray-600 rounded"
								title="Italic"
								on:mousedown|preventDefault={() => wrapSelection('*', '*')}>I</button
							>
							<button
								class="px-1.5 py-0.5 text-xs font-mono text-white hover:bg-gray-700 dark:hover:bg-gray-600 rounded"
								title="Code"
								on:mousedown|preventDefault={() => wrapSelection('`', '`')}>&lt;&gt;</button
							>
							<button
								class="px-1.5 py-0.5 text-xs line-through text-white hover:bg-gray-700 dark:hover:bg-gray-600 rounded"
								title="Strikethrough"
								on:mousedown|preventDefault={() => wrapSelection('~~', '~~')}>S</button
							>
							<div class="w-px h-4 bg-gray-600 mx-0.5" />
							<button
								class="px-1.5 py-0.5 text-xs text-white hover:bg-gray-700 dark:hover:bg-gray-600 rounded"
								title="Link"
								on:mousedown|preventDefault={insertLink}
							>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									viewBox="0 0 16 16"
									fill="currentColor"
									class="size-3.5"
								>
									<path
										fill-rule="evenodd"
										d="M8.914 6.025a.75.75 0 0 1 1.06 0 3.5 3.5 0 0 1 0 4.95l-2 2a3.5 3.5 0 0 1-5.396-4.402.75.75 0 0 1 1.251.827 2 2 0 0 0 3.085 2.514l2-2a2 2 0 0 0 0-2.828.75.75 0 0 1 0-1.06Z"
										clip-rule="evenodd"
									/>
									<path
										fill-rule="evenodd"
										d="M7.086 9.975a.75.75 0 0 1-1.06 0 3.5 3.5 0 0 1 0-4.95l2-2a3.5 3.5 0 0 1 5.396 4.402.75.75 0 0 1-1.251-.827 2 2 0 0 0-3.085-2.514l-2 2a2 2 0 0 0 0 2.828.75.75 0 0 1 0 1.06Z"
										clip-rule="evenodd"
									/>
								</svg>
							</button>
						</div>
					{/if}
				</div>
			</div>

			<div class="flex flex-wrap gap-2 justify-between items-center px-4 sm:px-6 py-3 border-t dark:border-gray-800">
				<div class="text-xs text-gray-500 flex items-center gap-2">
					<span>{noteForm.content.length} {$i18n.t('characters')}</span>
					{#if countChecklist(noteForm.content)}
						{@const checks = countChecklist(noteForm.content)}
						<span>{checks.done}/{checks.all} {$i18n.t('tasks')}</span>
					{/if}
					{#if activeEditors.length > 0}
						<span class="text-green-600 dark:text-green-500">
							{activeEditors.length}
							{$i18n.t(activeEditors.length === 1 ? 'editor' : 'editors')}
						</span>
					{/if}
				</div>
				<div class="ml-auto flex flex-wrap gap-2">
					<button type="button" class="rounded-lg px-2 py-2 text-xs hover:bg-gray-500/10"
						disabled={!noteForm.content.trim()}
						on:click={() => fileSaver.saveAs(new Blob([noteForm.content], {type: 'text/markdown;charset=utf-8'}), markdownFileName(noteForm.title))}>
						下载 Markdown
					</button>
					<button
						class="px-4 py-2 text-sm rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition"
						on:click={closeEditor}
					>
						{$i18n.t('Cancel')}
					</button>
					<button
						class="px-4 py-2 text-sm rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition disabled:cursor-not-allowed disabled:opacity-50"
						disabled={savingNote || !!conflict || generatingTitle || uploadingImage}
						on:click={saveNote}
					>
						{editingNote ? $i18n.t('Save') : $i18n.t('Create')}
					</button>
				</div>
			</div>
		</div>
	</div>
	<input
		bind:this={imageInput}
		type="file"
		accept="image/*"
		class="hidden"
		on:change={() => {
			if (imageInput?.files?.[0]) handleImageFile(imageInput.files[0]);
			imageInput.value = '';
		}}
	/>
{/if}
