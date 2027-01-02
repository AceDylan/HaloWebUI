<script lang="ts">
	// 星港真活指挥台: operate real HaloWebUI functions without leaving 星港 —
	// 1) dispatch work (chat / 精答 / 讨论 / 生图 / 协作 / 后台任务) + in-place Link Digest when a URL is pasted
	// 2) save a real workspace note right in place (createNewNote)
	// 3) save & optionally pin a real AI memory right in place (addNewMemory / setMemoryPinned, undoable)
	// 4) search real Notes / Memories / Knowledge Bases (zero chat-model spend), copy or feed straight into dispatch
	// 5) inspect & clear real Task Inbox items in place (mark read / hide / two-step stop)
	import { onDestroy, onMount } from 'svelte';
	import {
		getBookmarkContent,
		getBookmarks,
		removeBookmark,
		searchBookmarks,
		type MessageBookmark
	} from '$lib/apis/bookmarks';
	import {
		archiveChatById,
		getChatList,
		getChatListBySearchText,
		getPinnedChatList,
		toggleChatPinnedStatusById
	} from '$lib/apis/chats';
	import {
		actOnTaskInboxItem,
		getTaskInbox,
		markHermesChatRead,
		type TaskInboxItem
	} from '$lib/apis/hermes';
	import { getKnowledgeBaseList } from '$lib/apis/knowledge';
	import { cancelLinkDigest, getLinkDigest, startLinkDigest, type LinkDigestJob } from '$lib/apis/links';
	import { addNewMemory, deleteMemoryById, getMemories, setMemoryPinned } from '$lib/apis/memories';
	import { createNewNote, getNotes, searchNotes, type NoteRecord } from '$lib/apis/notes';
	import {
		createNewPrompt,
		deletePromptById,
		getPromptList,
		type PromptRecord
	} from '$lib/apis/prompts';
	import { queryCollection } from '$lib/apis/retrieval';
	import { approveTeam, cancelTeam, getTeam, listTeams } from '$lib/apis/teams';
	import { getVaultNote, searchVaultNotes, type VaultNote, type VaultNoteHit } from '$lib/apis/vault';
	import { config, models, user } from '$lib/stores';
	import { copyToClipboard } from '$lib/utils';
	import { formatError } from '$lib/utils/format-error';
	import { hermesModelSelection } from '$lib/utils/hermes';
	import { HANDOFF_TEXT_MAX } from '$lib/utils/handoff';
	import { taskHref } from '$lib/utils/task-asks';
	import { artUrl } from './art';
	import { heroArt, heroOf, type HeroId } from './heroes';
	import { veinsOf, type Vein } from './knowledge-drill';
	import {
		buildDigestNote,
		buildOpsDispatch,
		defaultNoteTitle,
		dispatchFromPort,
		extractFirstUrl,
		filterMemoryMatches,
		filterPromptMatches,
		inboxItemStoppable,
		inboxRows,
		normalizeActiveTeams,
		normalizeChatHits,
		normalizeKnowledgeList,
		OPS_TARGETS,
		promptSaveSpec,
		teamPlanBrief,
		RUNNER_CHOICES,
		type ActiveTeamBrief,
		type ChatBrief,
		type KnowledgeBaseBrief,
		type MemoryItemLike,
		type OpsTargetId,
		type RunnerChoiceId,
		type TeamPlanBrief
	} from './port-ops';
	import { buzz, play } from './sfx';

	export let onClose: () => void;
	export let onOpen: (href: string) => void;

	type Tab = 'dispatch' | 'note' | 'memory' | 'lookup' | 'inbox';
	let tab: Tab = 'dispatch';
	let sheet: HTMLElement;
	let alive = true;

	const admin = $user?.role === 'admin';
	$: targets = OPS_TARGETS.filter((t) => !t.adminOnly || admin);

	// ---- tab 1: dispatch + real prompts + inline link digest ----
	let target: OpsTargetId = 'chat';
	let runner: RunnerChoiceId = 'officlaude';
	let promptText = '';
	let prompts: PromptRecord[] = [];
	let promptsLoaded = false;
	let dispatchError = '';
	let dispatchHint = '';
	let digestBusy = false;
	let digestJob: LinkDigestJob | null = null;
	let digestPollTimer: ReturnType<typeof setTimeout> | null = null;
	let digestSaving = false;
	let digestSavedNote: { id: string; title: string } | null = null;
	let digestCopied = false;
	let savingPrompt = false;
	let savedPrompt: { id: string; name: string; undone?: boolean } | null = null;
	$: detectedUrl = extractFirstUrl(promptText);

	// ---- tab 2: quick note ----
	let noteTitle = '';
	let noteBody = '';
	let noteBusy = false;
	let noteError = '';
	let savedNote: { id: string; title: string } | null = null;

	// ---- tab 3: quick memory ----
	let memText = '';
	let memPin = false;
	let memBusy = false;
	let memError = '';
	let savedMem: { id: string; content: string; pinned: boolean; undone?: boolean } | null = null;

	// ---- tab 4: lookup (Notes / Memories / Knowledge / Chats / Bookmarks / Prompts / Obsidian Vault) ----
	type LookupSource = 'notes' | 'memories' | 'knowledge' | 'chats' | 'bookmarks' | 'prompts' | 'vault';
	let lookupSource: LookupSource = 'notes';
	let lookupQuery = '';
	let lookupBusy = false;
	let lookupError = '';
	let lookupNotice = '';
	let noteHits: NoteRecord[] = [];
	let vaultHits: VaultNoteHit[] = [];
	let vaultLoaded = false;
	let vaultEnabled = true;
	let vaultPreview: VaultNote | null = null;
	let vaultBusyPath = '';
	let allMemories: MemoryItemLike[] = [];
	let memoriesLoaded = false;
	let kbList: KnowledgeBaseBrief[] = [];
	let kbLoaded = false;
	let selectedKbId = '';
	let kbHits: Vein[] = [];
	let kbSearched = false;
	let chatHits: ChatBrief[] = [];
	let chatsLoaded = false;
	let pinnedChatIds = new Set<string>();
	let chatActionId = '';
	let archivedChatUndo: { id: string; title: string } | null = null;
	let bookmarkHits: MessageBookmark[] = [];
	let bookmarksLoaded = false;
	let bmActionId = '';
	let armedBmDelete = '';
	let allPrompts: PromptRecord[] = [];
	let allPromptsLoaded = false;
	let promptActionId = '';
	let armedPromptDelete = '';
	let armedMemDelete = '';
	let memActionId = '';
	$: memHits = filterMemoryMatches(allMemories, lookupQuery, 8);
	$: promptHits = filterPromptMatches(allPrompts, lookupQuery, 10);

	// ---- tab 5: in-port task inbox + active Teams approval/cancel ----
	let inboxLoading = false;
	let inboxLoaded = false;
	let inboxError = '';
	let inboxNotice = '';
	let inboxItems: TaskInboxItem[] = [];
	let inboxBusyId = '';
	let armedStopInboxId = '';
	let inboxStopTimer: ReturnType<typeof setTimeout> | null = null;
	let activeTeams: ActiveTeamBrief[] = [];
	let teamBusyId = '';
	let armedTeamApproveId = '';
	let armedTeamCancelId = '';
	let plan: TeamPlanBrief | null = null;
	$: unreadChatItems = inboxItems.filter((it) => it.unread && it.chat_id);

	const keepKeys = (event: KeyboardEvent) => {
		if (event.key !== 'Escape' && !sheet?.contains(event.target as Node)) event.stopPropagation();
	};

	onMount(() => {
		sheet?.focus?.({ preventScroll: true });
		window.addEventListener('keydown', keepKeys, true);
		const token = typeof localStorage !== 'undefined' ? localStorage.token : '';
		if (token) {
			getPromptList(token, 1, 100)
				.then((res) => {
					if (!alive) return;
					const valid = (res?.items ?? []).filter((p) => p?.content?.trim());
					allPrompts = valid;
					allPromptsLoaded = true;
					prompts = valid.slice(0, 8);
					promptsLoaded = true;
				})
				.catch(() => {
					if (alive) promptsLoaded = true;
				});
		} else {
			promptsLoaded = true;
		}
	});
	onDestroy(() => {
		alive = false;
		if (inboxStopTimer) clearTimeout(inboxStopTimer);
		if (digestPollTimer) clearTimeout(digestPollTimer);
		window.removeEventListener('keydown', keepKeys, true);
	});

	$: currentTarget = targets.find((t) => t.id === target) ?? targets[0];
	/** who stands at the desk: whoever takes the order, or keeps what one looks for */
	const RUNNER_HERO: Record<RunnerChoiceId, HeroId> = { officlaude: 'claude', codex: 'codex', agy: 'agy' };
	const clerks: Record<Exclude<Tab, 'dispatch'>, [HeroId, string]> = {
		note: ['kimi', '写多长都行，我一个字不漏地收着。'],
		memory: ['index', '你说一次，我记很久。'],
		lookup: ['index', '要找什么？我记得放在第几排抽屉。'],
		inbox: ['hermes', '信都在这儿，红的先看。']
	};
	$: clerk = heroOf(tab !== 'dispatch' ? clerks[tab][0] : target === 'runner' ? RUNNER_HERO[runner] : currentTarget.hero);
	$: line = tab === 'dispatch' ? currentTarget.line : clerks[tab][1];

	function switchTab(next: Tab) {
		tab = next;
		play('tap');
		if (next === 'lookup') void ensureLookupLoaded(lookupSource);
		if (next === 'inbox' && !inboxLoaded) void loadInbox();
	}

	function pickPrompt(item: PromptRecord) {
		const content = String(item.content ?? '').trim();
		if (!content) return;
		promptText = content;
		dispatchError = '';
		digestJob = null;
		dispatchHint = `已填入提示词「${item.name || item.command || '未命名'}」`;
		play('tap');
	}

	async function sendDispatch() {
		if (!promptText.trim()) {
			dispatchError = '先写一句你想交代的事，或点上面的提示词填入';
			play('no');
			return;
		}
		dispatchError = '';
		const hm = hermesModelSelection($models as never, $config?.hermes_agent_model_ids);
		const built = buildOpsDispatch(target, promptText, { runner, hermesModel: hm || '' });
		const state = await dispatchFromPort(
			{ to: built.to, text: built.text, models: built.models, ownerId: $user?.id },
			{
				go: (href) => {
					onClose();
					onOpen(href);
				},
				onCopied: () => {
					dispatchHint = '已复制内容并切到目标工作台，粘贴即可使用';
				}
			}
		);
		if (state === 'failed') {
			dispatchError = '没能带过去，请先复制文本再切到目标页面';
			play('no');
			return;
		}
		play('snap');
		buzz(20);
	}

	function stopDigestPoll() {
		if (digestPollTimer) {
			clearTimeout(digestPollTimer);
			digestPollTimer = null;
		}
	}

	function scheduleDigestPoll(id: string) {
		stopDigestPoll();
		if (typeof getLinkDigest !== 'function') return;
		digestPollTimer = setTimeout(async () => {
			if (!alive || digestJob?.id !== id || digestJob?.status !== 'running') return;
			try {
				const latest = await getLinkDigest(localStorage.token, id);
				if (!alive || digestJob?.id !== id) return;
				digestJob = latest;
				if (latest.status === 'running') {
					scheduleDigestPoll(id);
				} else if (latest.status === 'done') {
					play('win');
					buzz(24);
				}
			} catch {
				// Keep polling once more later unless cancelled/unmounted
				if (alive && digestJob?.id === id && digestJob?.status === 'running') {
					scheduleDigestPoll(id);
				}
			}
		}, 2500);
	}

	async function digestLinkInPlace() {
		if (!detectedUrl || digestBusy) return;
		digestBusy = true;
		dispatchError = '';
		dispatchHint = '';
		digestSavedNote = null;
		digestCopied = false;
		stopDigestPoll();
		try {
			const job = await startLinkDigest(localStorage.token, promptText.trim());
			digestJob = job;
			play('win');
			buzz(22);
			if (job?.id && job.status === 'running') scheduleDigestPoll(job.id);
		} catch (error) {
			dispatchError = formatError(error, '没发起链接要点，请检查链接后重试');
			play('no');
		} finally {
			digestBusy = false;
		}
	}

	async function refreshDigestNow() {
		if (!digestJob?.id || digestBusy || typeof getLinkDigest !== 'function') return;
		digestBusy = true;
		dispatchError = '';
		try {
			const latest = await getLinkDigest(localStorage.token, digestJob.id);
			if (!alive) return;
			digestJob = latest;
			if (latest.status === 'running') scheduleDigestPoll(latest.id);
			else {
				stopDigestPoll();
				if (latest.status === 'done') play('win');
			}
		} catch (error) {
			if (alive) dispatchError = formatError(error, '刷新拆包进度失败');
		} finally {
			if (alive) digestBusy = false;
		}
	}

	async function cancelDigestNow() {
		if (!digestJob?.id || digestBusy || typeof cancelLinkDigest !== 'function') return;
		digestBusy = true;
		stopDigestPoll();
		dispatchError = '';
		try {
			await cancelLinkDigest(localStorage.token, digestJob.id);
			if (alive && digestJob) digestJob = { ...digestJob, status: 'cancelled' };
			play('snap');
		} catch (error) {
			if (alive) dispatchError = formatError(error, '取消链接拆包失败');
		} finally {
			if (alive) digestBusy = false;
		}
	}

	async function saveDigestAsNote() {
		if (!digestJob?.text?.trim() || digestSaving) return;
		digestSaving = true;
		dispatchError = '';
		try {
			const draft = buildDigestNote(digestJob);
			const created = await createNewNote(localStorage.token, {
				title: draft.title,
				content: draft.content,
				meta: { journal: false },
				access_control: {}
			});
			if (!created?.id) throw new Error('未收到笔记保存回执');
			digestSavedNote = { id: created.id, title: created.title || draft.title };
			play('win');
			buzz(20);
		} catch (error) {
			dispatchError = formatError(error, '要点没存成笔记，请重试');
			play('no');
		} finally {
			digestSaving = false;
		}
	}

	async function copyDigestText() {
		if (!digestJob?.text?.trim()) return;
		if (await copyToClipboard(digestJob.text.trim())) {
			digestCopied = true;
			play('tap');
		}
	}

	async function saveDispatchPrompt() {
		const spec = promptSaveSpec(promptText);
		if (!spec || savingPrompt) return;
		savingPrompt = true;
		dispatchError = '';
		dispatchHint = '';
		try {
			const created = (await createNewPrompt(localStorage.token, {
				name: spec.name,
				command: spec.command,
				content: spec.content
			})) as PromptRecord | null;
			const id = String(created?.id ?? '');
			const record: PromptRecord = created?.id
				? created
				: { id, name: spec.name, command: spec.command, content: spec.content };
			allPrompts = [record, ...allPrompts];
			prompts = [record, ...prompts].slice(0, 8);
			savedPrompt = { id, name: record.name || spec.name };
			play('win');
			buzz(20);
		} catch (error) {
			dispatchError = formatError(error, '没存进提示词库，已保留当前输入');
			play('no');
		} finally {
			savingPrompt = false;
		}
	}

	async function undoSavedPrompt() {
		if (!savedPrompt?.id || savedPrompt.undone || savingPrompt) return;
		savingPrompt = true;
		dispatchError = '';
		const id = savedPrompt.id;
		try {
			await deletePromptById(localStorage.token, id);
			allPrompts = allPrompts.filter((p) => p.id !== id);
			prompts = prompts.filter((p) => p.id !== id);
			savedPrompt = { ...savedPrompt, undone: true };
			play('snap');
		} catch (error) {
			dispatchError = formatError(error, '没能撤回提示词');
			play('no');
		} finally {
			savingPrompt = false;
		}
	}

	async function saveNote() {
		const content = noteBody.trim();
		if (!content || noteBusy) return;
		noteBusy = true;
		noteError = '';
		const title = noteTitle.trim() || defaultNoteTitle('quick');
		try {
			const created = await createNewNote(localStorage.token, {
				title,
				content,
				meta: { journal: false },
				access_control: {}
			});
			if (!created?.id) throw new Error('未收到笔记保存回执');
			savedNote = { id: created.id, title: created.title || title };
			noteTitle = '';
			noteBody = '';
			play('win');
			buzz(24);
		} catch (error) {
			noteError = formatError(error, '没存成笔记，已保留输入内容，请再试一次');
			play('no');
		} finally {
			noteBusy = false;
		}
	}

	async function saveMemory() {
		const content = memText.trim();
		if (!content || memBusy) return;
		memBusy = true;
		memError = '';
		try {
			const created = (await addNewMemory(localStorage.token, content)) as { id?: string; content?: string } | null;
			const id = String(created?.id ?? '');
			let pinned = false;
			if (memPin && id) {
				try {
					await setMemoryPinned(localStorage.token, id, true);
					pinned = true;
				} catch {
					// Saved successfully even if pin limit reached.
				}
			}
			savedMem = { id, content, pinned };
			memText = '';
			memPin = false;
			memoriesLoaded = false;
			play('win');
			buzz(24);
		} catch (error) {
			memError = formatError(error, '没记进记忆，已保留输入内容，请再试一次');
			play('no');
		} finally {
			memBusy = false;
		}
	}

	async function undoMemory() {
		if (!savedMem?.id || savedMem.undone || memBusy) return;
		memBusy = true;
		memError = '';
		try {
			await deleteMemoryById(localStorage.token, savedMem.id);
			savedMem = { ...savedMem, undone: true };
			memoriesLoaded = false;
			play('snap');
		} catch (error) {
			memError = formatError(error, '没能撤回，请去设置里删除');
			play('no');
		} finally {
			memBusy = false;
		}
	}

	// ---- Lookup actions ----
	async function ensureLookupLoaded(source: LookupSource) {
		lookupError = '';
		lookupNotice = '';
		if (source === 'notes' && !noteHits.length && !lookupQuery.trim()) {
			await runLookup();
		} else if (source === 'memories' && !memoriesLoaded) {
			lookupBusy = true;
			try {
				const rows = await getMemories(localStorage.token);
				if (alive) {
					allMemories = Array.isArray(rows) ? (rows as MemoryItemLike[]) : [];
					memoriesLoaded = true;
				}
			} catch (error) {
				if (alive) lookupError = formatError(error, '没读到记忆列表');
			} finally {
				if (alive) lookupBusy = false;
			}
		} else if (source === 'knowledge' && !kbLoaded) {
			lookupBusy = true;
			try {
				const raw = await getKnowledgeBaseList(localStorage.token);
				if (alive) {
					kbList = normalizeKnowledgeList(raw);
					kbLoaded = true;
					if (!selectedKbId && kbList[0]) selectedKbId = kbList[0].id;
				}
			} catch (error) {
				if (alive) lookupError = formatError(error, '没读到知识库列表');
			} finally {
				if (alive) lookupBusy = false;
			}
		} else if (source === 'chats' && !chatsLoaded) {
			await runLookup();
		} else if (source === 'bookmarks' && !bookmarksLoaded) {
			await runLookup();
		} else if (source === 'prompts' && !allPromptsLoaded) {
			lookupBusy = true;
			try {
				const res = await getPromptList(localStorage.token, 1, 100);
				if (alive) {
					allPrompts = (res?.items ?? []).filter((p) => p?.content?.trim());
					allPromptsLoaded = true;
				}
			} catch (error) {
				if (alive) lookupError = formatError(error, '没读到提示词库');
			} finally {
				if (alive) lookupBusy = false;
			}
		} else if (source === 'vault' && !vaultLoaded) {
			await runLookup();
		}
	}

	function pickLookupSource(source: LookupSource) {
		lookupSource = source;
		armedMemDelete = '';
		armedBmDelete = '';
		armedPromptDelete = '';
		archivedChatUndo = null;
		vaultPreview = null;
		lookupError = '';
		lookupNotice = '';
		play('tap');
		void ensureLookupLoaded(source);
	}

	async function runLookup() {
		if (lookupBusy) return;
		lookupError = '';
		lookupNotice = '';
		const q = lookupQuery.trim();
		if (lookupSource === 'memories') {
			if (!memoriesLoaded) await ensureLookupLoaded('memories');
			return;
		}
		if (lookupSource === 'prompts') {
			if (!allPromptsLoaded) await ensureLookupLoaded('prompts');
			return;
		}
		if (lookupSource === 'knowledge') {
			if (!kbLoaded) await ensureLookupLoaded('knowledge');
			if (!selectedKbId || !q) return;
			lookupBusy = true;
			kbSearched = true;
			try {
				const kb = kbList.find((k) => k.id === selectedKbId);
				const found = await queryCollection(localStorage.token, [selectedKbId], q, 5);
				if (alive) kbHits = veinsOf(found, kb?.files ?? []);
			} catch (error) {
				if (alive) lookupError = formatError(error, '知识库检索失败，请重试');
			} finally {
				if (alive) lookupBusy = false;
			}
			return;
		}
		if (lookupSource === 'chats') {
			lookupBusy = true;
			try {
				const [rows, pinned] = await Promise.all([
					q
						? getChatListBySearchText(localStorage.token, q, 1)
						: getChatList(localStorage.token, 1, { includeFolders: true, kind: null }),
					chatsLoaded ? Promise.resolve(null) : getPinnedChatList(localStorage.token).catch(() => [])
				]);
				if (alive) {
					if (Array.isArray(pinned)) {
						pinnedChatIds = new Set(pinned.map((c: { id?: string }) => String(c?.id ?? '')).filter(Boolean));
					}
					chatHits = normalizeChatHits(rows, pinnedChatIds, 10);
					chatsLoaded = true;
				}
			} catch (error) {
				if (alive) lookupError = formatError(error, '没读到历史对话');
			} finally {
				if (alive) lookupBusy = false;
			}
			return;
		}
		if (lookupSource === 'bookmarks') {
			lookupBusy = true;
			try {
				const rows = q
					? await searchBookmarks(localStorage.token, q, 10)
					: await getBookmarks(localStorage.token);
				if (alive) {
					bookmarkHits = Array.isArray(rows) ? rows.slice(0, 10) : [];
					bookmarksLoaded = true;
				}
			} catch (error) {
				if (alive) lookupError = formatError(error, '没读到消息收藏');
			} finally {
				if (alive) lookupBusy = false;
			}
			return;
		}
		if (lookupSource === 'vault') {
			if (!admin || typeof searchVaultNotes !== 'function') return;
			lookupBusy = true;
			vaultPreview = null;
			try {
				const res = await searchVaultNotes(localStorage.token, q, 8);
				if (alive) {
					vaultEnabled = res?.enabled !== false;
					vaultHits = Array.isArray(res?.notes) ? res.notes : [];
					vaultLoaded = true;
				}
			} catch (error) {
				if (alive) lookupError = formatError(error, '没读到 Obsidian 笔记');
			} finally {
				if (alive) lookupBusy = false;
			}
			return;
		}
		lookupBusy = true;
		try {
			if (q) {
				const res = await searchNotes(localStorage.token, q, 0, 'updated_at', 8);
				if (alive) noteHits = res.items;
			} else {
				const rows = (await getNotes(localStorage.token)) as NoteRecord[];
				if (alive) noteHits = rows.slice(0, 8);
			}
		} catch (error) {
			if (alive) lookupError = formatError(error, '没读到工作区笔记');
		} finally {
			if (alive) lookupBusy = false;
		}
	}

	async function openVaultHit(hit: VaultNoteHit) {
		if (vaultPreview?.path === hit.path) {
			vaultPreview = null;
			return;
		}
		if (vaultBusyPath || typeof getVaultNote !== 'function') return;
		vaultBusyPath = hit.path;
		lookupError = '';
		try {
			const note = await getVaultNote(localStorage.token, hit.path);
			if (alive) vaultPreview = note;
			play('tap');
		} catch (error) {
			if (alive) lookupError = formatError(error, '没读到 Obsidian 笔记正文');
			play('no');
		} finally {
			if (alive) vaultBusyPath = '';
		}
	}

	async function vaultContentFor(hit: VaultNoteHit): Promise<string> {
		if (vaultPreview?.path === hit.path && vaultPreview.content.trim()) return vaultPreview.content.trim();
		if (typeof getVaultNote === 'function') {
			vaultBusyPath = hit.path;
			try {
				const note = await getVaultNote(localStorage.token, hit.path);
				if (alive) vaultPreview = note;
				if (note?.content?.trim()) return note.content.trim();
			} catch {
				// Fall back to snippet if full read fails
			} finally {
				if (alive) vaultBusyPath = '';
			}
		}
		return (hit.snippet || hit.title || hit.path).trim();
	}

	async function feedVaultHit(hit: VaultNoteHit) {
		if (vaultBusyPath) return;
		const text = await vaultContentFor(hit);
		feedToDispatch(text, hit.title || hit.path);
	}

	async function copyVaultHit(hit: VaultNoteHit) {
		if (vaultBusyPath) return;
		const text = await vaultContentFor(hit);
		await copySnippet(text);
	}

	async function togglePinChat(chat: ChatBrief) {
		if (chatActionId) return;
		chatActionId = chat.id;
		lookupError = '';
		try {
			await toggleChatPinnedStatusById(localStorage.token, chat.id);
			const nextPinned = !chat.pinned;
			if (nextPinned) pinnedChatIds.add(chat.id);
			else pinnedChatIds.delete(chat.id);
			chatHits = chatHits.map((c) => (c.id === chat.id ? { ...c, pinned: nextPinned } : c));
			lookupNotice = nextPinned ? `已置顶对话「${chat.title.slice(0, 20)}」` : '已取消置顶';
			play('snap');
		} catch (error) {
			lookupError = formatError(error, '置顶操作失败');
			play('no');
		} finally {
			chatActionId = '';
		}
	}

	async function archiveChat(chat: ChatBrief) {
		if (chatActionId) return;
		chatActionId = chat.id;
		lookupError = '';
		try {
			await archiveChatById(localStorage.token, chat.id);
			chatHits = chatHits.filter((c) => c.id !== chat.id);
			archivedChatUndo = { id: chat.id, title: chat.title };
			lookupNotice = `已归档「${chat.title.slice(0, 20)}」`;
			play('snap');
		} catch (error) {
			lookupError = formatError(error, '归档失败');
			play('no');
		} finally {
			chatActionId = '';
		}
	}

	async function undoArchiveChat() {
		if (!archivedChatUndo || chatActionId) return;
		const targetChat = archivedChatUndo;
		chatActionId = targetChat.id;
		lookupError = '';
		try {
			await archiveChatById(localStorage.token, targetChat.id);
			archivedChatUndo = null;
			lookupNotice = `已取消归档「${targetChat.title.slice(0, 20)}」`;
			play('snap');
			await runLookup();
		} catch (error) {
			lookupError = formatError(error, '没能撤回归档');
			play('no');
		} finally {
			chatActionId = '';
		}
	}

	async function bookmarkTextOf(bm: MessageBookmark): Promise<string> {
		try {
			const res = await getBookmarkContent(localStorage.token, bm.id);
			const full = String(res?.content ?? '').trim();
			if (full) return full;
		} catch {
			// Fall back to excerpt if full content endpoint fails.
		}
		return (bm.excerpt || bm.chat_title || '').trim();
	}

	async function copyBookmark(bm: MessageBookmark) {
		if (bmActionId) return;
		bmActionId = bm.id;
		try {
			const text = await bookmarkTextOf(bm);
			await copySnippet(text);
		} finally {
			bmActionId = '';
		}
	}

	async function feedBookmark(bm: MessageBookmark) {
		if (bmActionId) return;
		bmActionId = bm.id;
		try {
			const text = await bookmarkTextOf(bm);
			feedToDispatch(text, bm.chat_title || '消息收藏');
		} finally {
			bmActionId = '';
		}
	}

	async function removeBookmarkItem(bm: MessageBookmark) {
		if (bmActionId) return;
		if (armedBmDelete !== bm.id) {
			armedBmDelete = bm.id;
			play('tap');
			return;
		}
		armedBmDelete = '';
		bmActionId = bm.id;
		lookupError = '';
		try {
			await removeBookmark(localStorage.token, bm.id);
			bookmarkHits = bookmarkHits.filter((b) => b.id !== bm.id);
			lookupNotice = '已移出消息收藏';
			play('snap');
		} catch (error) {
			lookupError = formatError(error, '移出收藏失败');
			play('no');
		} finally {
			bmActionId = '';
		}
	}

	async function removePromptItem(item: PromptRecord) {
		const id = String(item.id ?? '');
		if (!id || promptActionId) return;
		if (armedPromptDelete !== id) {
			armedPromptDelete = id;
			play('tap');
			return;
		}
		armedPromptDelete = '';
		promptActionId = id;
		lookupError = '';
		try {
			await deletePromptById(localStorage.token, id);
			allPrompts = allPrompts.filter((p) => p.id !== id);
			prompts = prompts.filter((p) => p.id !== id);
			lookupNotice = '已从提示词库删除';
			play('snap');
		} catch (error) {
			lookupError = formatError(error, '删除提示词失败');
			play('no');
		} finally {
			promptActionId = '';
		}
	}

	async function copySnippet(text: string) {
		if (await copyToClipboard(text)) {
			lookupNotice = '已复制到剪贴板';
			play('tap');
		} else {
			lookupError = '复制失败，请手动选中文字';
		}
	}

	function feedToDispatch(text: string, label: string) {
		const whole = text.trim();
		promptText = whole.slice(0, HANDOFF_TEXT_MAX);
		dispatchHint = `已带入「${label}」${whole.length > HANDOFF_TEXT_MAX ? `，太长了，只带前 ${HANDOFF_TEXT_MAX} 字` : ''}，在前面写上要做什么`;
		dispatchError = '';
		tab = 'dispatch';
		play('gem');
	}

	async function togglePinMemory(item: MemoryItemLike) {
		if (memActionId) return;
		memActionId = item.id;
		lookupError = '';
		try {
			const nextPinned = !item.pinned;
			await setMemoryPinned(localStorage.token, item.id, nextPinned);
			allMemories = allMemories.map((m) => (m.id === item.id ? { ...m, pinned: nextPinned } : m));
			lookupNotice = nextPinned ? '已置顶这条记忆' : '已取消置顶';
			play('snap');
		} catch (error) {
			lookupError = formatError(error, '置顶操作失败');
			play('no');
		} finally {
			memActionId = '';
		}
	}

	async function removeMemory(item: MemoryItemLike) {
		if (memActionId) return;
		if (armedMemDelete !== item.id) {
			armedMemDelete = item.id;
			play('tap');
			return;
		}
		memActionId = item.id;
		armedMemDelete = '';
		lookupError = '';
		try {
			await deleteMemoryById(localStorage.token, item.id);
			allMemories = allMemories.filter((m) => m.id !== item.id);
			lookupNotice = '已从记忆库删除';
			play('snap');
		} catch (error) {
			lookupError = formatError(error, '删除失败，请重试');
			play('no');
		} finally {
			memActionId = '';
		}
	}

	// ---- Inbox actions ----
	async function loadInbox() {
		if (inboxLoading) return;
		inboxLoading = true;
		inboxError = '';
		try {
			const [res, teamPage] = await Promise.all([
				getTaskInbox(localStorage.token, 7),
				admin ? listTeams(localStorage.token, { scope: 'current', limit: 6 }).catch(() => null) : Promise.resolve(null)
			]);
			if (!alive) return;
			activeTeams = admin ? normalizeActiveTeams(teamPage, 5) : [];
			inboxItems = inboxRows(res, activeTeams);
			inboxLoaded = true;
		} catch (error) {
			if (alive) inboxError = formatError(error, '没读到任务收件箱');
		} finally {
			if (alive) inboxLoading = false;
		}
	}

	async function approveActiveTeam(team: ActiveTeamBrief) {
		if (teamBusyId) return;
		inboxError = '';
		if (armedTeamApproveId !== team.id || plan?.id !== team.id) {
			// what one says yes to lies open first
			teamBusyId = team.id;
			try {
				plan = teamPlanBrief((await getTeam(localStorage.token, team.id)).team);
				armedTeamApproveId = team.id;
				armedTeamCancelId = '';
				play('tap');
			} catch (error) {
				inboxError = formatError(error, '没读到这份方案，请进协作台看');
				play('no');
			} finally {
				teamBusyId = '';
			}
			return;
		}
		armedTeamApproveId = '';
		plan = null;
		teamBusyId = team.id;
		try {
			await approveTeam(localStorage.token, team.id);
			inboxNotice = `已批准协作方案「${team.title.slice(0, 22)}」，团队开始干活`;
			play('win');
			buzz(24);
			await loadInbox();
		} catch (error) {
			inboxError = formatError(error, '批准方案失败，请进协作台查看');
			play('no');
		} finally {
			teamBusyId = '';
		}
	}

	async function cancelActiveTeam(team: ActiveTeamBrief) {
		if (teamBusyId) return;
		if (armedTeamCancelId !== team.id) {
			armedTeamCancelId = team.id;
			armedTeamApproveId = '';
			play('tap');
			return;
		}
		armedTeamCancelId = '';
		teamBusyId = team.id;
		inboxError = '';
		try {
			await cancelTeam(localStorage.token, team.id);
			activeTeams = activeTeams.filter((t) => t.id !== team.id);
			inboxNotice = `已取消协作「${team.title.slice(0, 22)}」`;
			play('snap');
		} catch (error) {
			inboxError = formatError(error, '取消协作失败');
			play('no');
		} finally {
			teamBusyId = '';
		}
	}

	async function markReadItem(item: TaskInboxItem) {
		if (!item.chat_id || inboxBusyId) return;
		inboxBusyId = item.id;
		inboxError = '';
		try {
			await markHermesChatRead(localStorage.token, item.chat_id);
			inboxItems = inboxItems.map((row) => (row.id === item.id ? { ...row, unread: false } : row));
			inboxNotice = `已标为已读：「${item.title.slice(0, 24)}」`;
			play('snap');
		} catch (error) {
			inboxError = formatError(error, '标记已读失败');
			play('no');
		} finally {
			inboxBusyId = '';
		}
	}

	async function markAllUnreadRead() {
		if (!unreadChatItems.length || inboxBusyId) return;
		inboxBusyId = '__all__';
		inboxError = '';
		let ok = 0;
		const targetsToRead = [...unreadChatItems];
		for (const item of targetsToRead) {
			try {
				await markHermesChatRead(localStorage.token, item.chat_id!);
				ok += 1;
				inboxItems = inboxItems.map((row) => (row.id === item.id ? { ...row, unread: false } : row));
			} catch {
				// continue clearing remaining unread items
			}
		}
		inboxBusyId = '';
		inboxNotice = ok ? `已将 ${ok} 条未读报告标为已读` : '没能标记已读，请稍后再试';
		play(ok ? 'win' : 'no');
	}

	async function hideInboxItem(item: TaskInboxItem) {
		if (inboxBusyId) return;
		inboxBusyId = item.id;
		inboxError = '';
		try {
			await actOnTaskInboxItem(localStorage.token, item.id, 'hide');
			inboxItems = inboxItems.filter((row) => row.id !== item.id);
			inboxNotice = '已从收件箱隐藏';
			play('tap');
		} catch (error) {
			inboxError = formatError(error, '隐藏失败');
			play('no');
		} finally {
			inboxBusyId = '';
		}
	}

	async function stopInboxItem(item: TaskInboxItem) {
		if (inboxBusyId) return;
		if (armedStopInboxId !== item.id) {
			armedStopInboxId = item.id;
			if (inboxStopTimer) clearTimeout(inboxStopTimer);
			inboxStopTimer = setTimeout(() => {
				if (armedStopInboxId === item.id) armedStopInboxId = '';
			}, 5000);
			play('tap');
			return;
		}
		armedStopInboxId = '';
		inboxBusyId = item.id;
		inboxError = '';
		try {
			await actOnTaskInboxItem(localStorage.token, item.id, 'stop', item.stop_ref || undefined);
			inboxNotice = `已请求停止「${item.title.slice(0, 24)}」`;
			play('snap');
			await loadInbox();
		} catch (error) {
			inboxError = formatError(error, '没能停止该任务');
			play('no');
		} finally {
			inboxBusyId = '';
		}
	}

	const bucketLabel: Record<TaskInboxItem['bucket'], string> = {
		attention: '待处理',
		running: '进行中',
		ended: '已结束'
	};
</script>

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div class="g-veil ops-veil" data-halo-port-ops on:keydown|stopPropagation on:keyup|stopPropagation>
	<div
		bind:this={sheet}
		tabindex="-1"
		class="g-sheet ops-sheet"
		role="dialog"
		aria-modal="true"
		aria-label="星港指挥台：直接操作 HaloWebUI"
	>
		<div class="ops-head" style:--tint={clerk.tint}>
			{#key clerk.id}<img src={artUrl(heroArt(clerk.id))} alt="" />{/key}
			<div class="ops-title">
				<h3>指挥台</h3>
				<p aria-live="polite"><b>{clerk.name}</b>{line}</p>
			</div>
			<button type="button" class="g-x" aria-label="关闭" on:click={onClose}>×</button>
		</div>

		<nav class="g-tabs ops-tabs" aria-label="指挥台功能">
			<button type="button" aria-pressed={tab === 'dispatch'} data-halo-ops-tab="dispatch" on:click={() => switchTab('dispatch')}>发指令</button>
			<button type="button" aria-pressed={tab === 'note'} data-halo-ops-tab="note" on:click={() => switchTab('note')}>记笔记</button>
			<button type="button" aria-pressed={tab === 'memory'} data-halo-ops-tab="memory" on:click={() => switchTab('memory')}>记记忆</button>
			<button type="button" aria-pressed={tab === 'lookup'} data-halo-ops-tab="lookup" on:click={() => switchTab('lookup')}>查资料</button>
			<button type="button" aria-pressed={tab === 'inbox'} data-halo-ops-tab="inbox" on:click={() => switchTab('inbox')}>收件箱</button>
		</nav>

		{#if tab === 'dispatch'}
			<div class="ops-body" data-halo-ops-pane="dispatch">
				<div class="crew" role="group" aria-label="交给谁">
					{#each targets as t (t.id)}
						<button
							type="button"
							aria-pressed={target === t.id}
							data-halo-ops-target={t.id}
							title={t.hint}
							style:--tint={heroOf(t.hero).tint}
							on:click={() => { target = t.id; dispatchError = ''; play('tap', 1 + targets.indexOf(t) * 0.05); }}
						>
							<img src={artUrl(`hface-${t.hero}`)} alt="" />
							{t.label}
						</button>
					{/each}
				</div>

				{#if target === 'runner'}
					<div class="pills is-sub" role="group" aria-label="选择执行伙伴">
						{#each RUNNER_CHOICES as r (r.id)}
							<button
								type="button"
								aria-pressed={runner === r.id}
								data-halo-ops-runner={r.id}
								on:click={() => { runner = r.id; play('tap'); }}
							>
								<img src={artUrl(`hface-${RUNNER_HERO[r.id]}`)} alt="" />{r.name}
							</button>
						{/each}
					</div>
				{/if}

				{#if prompts.length}
					<div class="prompt-strip" data-halo-ops-prompts>
						<small>我的常用提示词：</small>
						<div class="prompt-chips">
							{#each prompts as item (item.id || item.command || item.name)}
								<button
									type="button"
									data-halo-ops-prompt={item.id || item.name}
									on:click={() => pickPrompt(item)}
								>
									{item.name || item.command || '提示词'}
								</button>
							{/each}
						</div>
					</div>
				{:else if promptsLoaded}
					<small class="muted">提示：在「提示词」页收藏常用卡后，这里能一键填入。</small>
				{/if}

				<textarea
					rows="3"
					placeholder={target === 'studio'
						? '写下想画的画面提示词…'
						: target === 'video'
							? '写下想生成的视频画面或分镜脚本…'
							: target === 'auto'
								? '写下你想办的事，交给自动分流判断最合适的工具…'
								: target === 'runner'
									? '写下要交办的后台任务要求…'
									: `写下要发给「${currentTarget.label}」的内容，或粘贴链接直接拆要点…`}
					aria-label="要发送的指令内容"
					data-halo-ops-input
					bind:value={promptText}
				></textarea>

				{#if detectedUrl}
					<div class="url-bar" data-halo-ops-url-bar>
						<span>检测到链接：可直接在后台启动「链接要点」拆包</span>
						<button
							type="button"
							class="g-btn is-small is-sky"
							disabled={digestBusy}
							data-halo-ops-digest
							on:click={() => void digestLinkInPlace()}
						>
							{digestBusy ? '发起中…' : '原地拆链接要点'}
						</button>
					</div>
				{/if}

				{#if digestJob}
					<div class="digest-card" role="status" data-halo-ops-digest-started={digestJob.id} data-halo-ops-digest-status={digestJob.status}>
						<div class="digest-head">
							<b>
								{#if digestJob.status === 'done'}✓ 链接要点已拆完：{:else if digestJob.status === 'error'}拆包失败：{:else if digestJob.status === 'cancelled'}已停止拆包：{:else}正在拆链接要点：{/if}{digestJob.title || digestJob.url}
							</b>
							{#if digestJob.status === 'running' && digestJob.step}
								<small>{digestJob.step}</small>
							{:else if digestJob.status === 'error' && digestJob.error}
								<small class="bad-inline">{digestJob.error}</small>
							{/if}
						</div>
						{#if digestJob.text?.trim()}
							<pre class="digest-preview" data-halo-ops-digest-text>{digestJob.text.trim().slice(0, 600)}{digestJob.text.trim().length > 600 ? '…' : ''}</pre>
						{/if}
						<div class="hit-acts">
							{#if digestJob.status === 'running'}
								<button type="button" class="mini-btn" disabled={digestBusy} data-halo-ops-digest-refresh on:click={() => void refreshDigestNow()}>刷新进度</button>
								<button type="button" class="mini-btn is-danger" disabled={digestBusy} data-halo-ops-digest-cancel on:click={() => void cancelDigestNow()}>停止拆包</button>
							{:else if digestJob.status === 'done' && digestJob.text?.trim()}
								<button type="button" class="mini-btn is-mint" disabled={digestSaving} data-halo-ops-digest-note on:click={() => void saveDigestAsNote()}>
									{digestSaving ? '保存中…' : '存为笔记'}
								</button>
								<button type="button" class="mini-btn" data-halo-ops-digest-copy on:click={() => void copyDigestText()}>
									{digestCopied ? '已复制' : '复制要点'}
								</button>
								<button
									type="button"
									class="mini-btn"
									data-halo-ops-digest-feed
									on:click={() => digestJob && feedToDispatch(`基于下面这份链接要点继续深挖：\n${digestJob.text.trim()}`, digestJob.title || '链接要点')}
								>
									带去继续聊
								</button>
							{/if}
							<button
								type="button"
								class="link-btn"
								on:click={() => {
									onClose();
									onOpen('/workspace/links');
								}}
							>
								去链接页 ›
							</button>
						</div>
						{#if digestSavedNote}
							<small class="ok-inline" data-halo-ops-digest-note-saved={digestSavedNote.id}>
								✓ 已存进工作区笔记「{digestSavedNote.title}」
							</small>
						{/if}
					</div>
				{/if}

				{#if savedPrompt}
					<div class="ok-box" role="status" data-halo-ops-prompt-saved={savedPrompt.id || 'ok'}>
						{#if savedPrompt.undone}
							<span>已撤回刚存的提示词。</span>
						{:else}
							<span>✓ 已存进提示词库「{savedPrompt.name}」</span>
							{#if savedPrompt.id}
								<button type="button" class="link-btn" disabled={savingPrompt} data-halo-ops-prompt-undo on:click={() => void undoSavedPrompt()}>
									撤回
								</button>
							{/if}
						{/if}
					</div>
				{/if}

				{#if dispatchHint}<p class="ok" role="status">{dispatchHint}</p>{/if}
				{#if dispatchError}<p class="bad" role="alert">{dispatchError}</p>{/if}

				<div class="g-acts">
					<button
						type="button"
						class="g-btn is-small is-gold"
						data-halo-ops-send
						disabled={!promptText.trim()}
						on:click={() => void sendDispatch()}
					>
						带去{currentTarget.label}
					</button>
					<button
						type="button"
						class="g-btn is-small is-mint"
						data-halo-ops-save-prompt
						disabled={savingPrompt || !promptText.trim()}
						on:click={() => void saveDispatchPrompt()}
					>
						{savingPrompt ? '保存中…' : '存为提示词'}
					</button>
				</div>
				<small class="muted centre">只是替你填好，到那边看过再发，不会自己开跑</small>
			</div>
		{:else if tab === 'note'}
			<div class="ops-body" data-halo-ops-pane="note">
				<input
					type="text"
					maxlength="80"
					placeholder={`标题（留空默认「${defaultNoteTitle('quick')}」）`}
					aria-label="笔记标题"
					data-halo-ops-note-title
					bind:value={noteTitle}
				/>
				<textarea
					rows="4"
					placeholder="记下灵感、待办或结论，保存后直接留在星港继续玩…"
					aria-label="笔记内容"
					data-halo-ops-note-body
					bind:value={noteBody}
				></textarea>

				{#if noteError}<p class="bad" role="alert">{noteError}</p>{/if}
				{#if savedNote}
					<div class="ok-box" role="status" data-halo-ops-note-saved={savedNote.id}>
						<span>✓ 已存入工作区笔记「{savedNote.title}」</span>
						<button
							type="button"
							class="link-btn"
							on:click={() => {
								const id = savedNote?.id;
								onClose();
								if (id) onOpen(`/workspace/notes?item=${encodeURIComponent(id)}`);
							}}
						>
							去笔记页看看 ›
						</button>
					</div>
				{/if}

				<div class="g-acts">
					<button
						type="button"
						class="g-btn is-small is-mint"
						data-halo-ops-note-save
						disabled={noteBusy || !noteBody.trim()}
						on:click={() => void saveNote()}
					>
						{noteBusy ? '正在存…' : '直接存进笔记库'}
					</button>
					<button type="button" class="g-btn is-small" on:click={onClose}>回星港</button>
				</div>
			</div>
		{:else if tab === 'memory'}
			<div class="ops-body" data-halo-ops-pane="memory">
				<textarea
					rows="3"
					placeholder="一句话让 AI 长期记住（偏好、习惯、项目背景等）…"
					aria-label="AI 记忆内容"
					data-halo-ops-mem-input
					bind:value={memText}
				></textarea>
				<label class="pin-check">
					<input type="checkbox" data-halo-ops-mem-pin bind:checked={memPin} />
					<span>置顶这条记忆（每次对话优先带上）</span>
				</label>

				{#if memError}<p class="bad" role="alert">{memError}</p>{/if}
				{#if savedMem}
					<div class="ok-box" role="status" data-halo-ops-mem-saved>
						{#if savedMem.undone}
							<span>已撤回这条记忆。</span>
						{:else}
							<span>✓ 已写入 AI 记忆{savedMem.pinned ? '并置顶' : ''}：「{savedMem.content.slice(0, 36)}{savedMem.content.length > 36 ? '…' : ''}」</span>
							{#if savedMem.id}
								<button type="button" class="link-btn" disabled={memBusy} data-halo-ops-mem-undo on:click={() => void undoMemory()}>
									撤回
								</button>
							{/if}
							<button
								type="button"
								class="link-btn"
								on:click={() => {
									onClose();
									onOpen('/settings/account');
								}}
							>
								管理全部记忆 ›
							</button>
						{/if}
					</div>
				{/if}

				<div class="g-acts">
					<button
						type="button"
						class="g-btn is-small is-sky"
						data-halo-ops-mem-save
						disabled={memBusy || !memText.trim()}
						on:click={() => void saveMemory()}
					>
						{memBusy ? '正在记…' : '直接写入 AI 记忆'}
					</button>
					<button type="button" class="g-btn is-small" on:click={onClose}>回星港</button>
				</div>
			</div>
		{:else if tab === 'lookup'}
			<div class="ops-body" data-halo-ops-pane="lookup">
				<div class="pills" role="group" aria-label="查哪类资料">
					<button type="button" aria-pressed={lookupSource === 'notes'} data-halo-ops-src="notes" on:click={() => pickLookupSource('notes')}>工作区笔记</button>
					<button type="button" aria-pressed={lookupSource === 'memories'} data-halo-ops-src="memories" on:click={() => pickLookupSource('memories')}>AI 记忆</button>
					<button type="button" aria-pressed={lookupSource === 'knowledge'} data-halo-ops-src="knowledge" on:click={() => pickLookupSource('knowledge')}>知识库检索</button>
					<button type="button" aria-pressed={lookupSource === 'chats'} data-halo-ops-src="chats" on:click={() => pickLookupSource('chats')}>历史对话</button>
					<button type="button" aria-pressed={lookupSource === 'bookmarks'} data-halo-ops-src="bookmarks" on:click={() => pickLookupSource('bookmarks')}>消息收藏</button>
					<button type="button" aria-pressed={lookupSource === 'prompts'} data-halo-ops-src="prompts" on:click={() => pickLookupSource('prompts')}>提示词库</button>
					{#if admin}
						<button type="button" aria-pressed={lookupSource === 'vault'} data-halo-ops-src="vault" on:click={() => pickLookupSource('vault')}>Obsidian</button>
					{/if}
				</div>

				{#if lookupSource === 'knowledge'}
					{#if kbList.length}
						<select class="kb-select" aria-label="选择知识库" data-halo-ops-kb-select bind:value={selectedKbId}>
							{#each kbList as kb (kb.id)}
								<option value={kb.id}>{kb.name}</option>
							{/each}
						</select>
					{:else if kbLoaded}
						<small class="muted">还没有可用知识库，可先去「知识库」页上传资料。</small>
					{/if}
				{/if}

				<form class="search-row" on:submit|preventDefault={() => void runLookup()}>
					<input
						type="text"
						placeholder={lookupSource === 'notes'
							? '搜笔记标题或内容（留空看最近）…'
							: lookupSource === 'memories'
								? '按关键词筛 AI 记忆…'
								: lookupSource === 'chats'
									? '搜对话标题或聊天内容（留空看最近）…'
									: lookupSource === 'bookmarks'
										? '搜收藏的消息内容（留空看全部）…'
										: lookupSource === 'prompts'
											? '按名称、命令或正文筛提示词…'
											: lookupSource === 'vault'
												? '搜 Obsidian 知识库笔记（留空看最近修改）…'
												: '输入问题直接检索知识库段落（不耗对话额度）…'}
						aria-label="搜索关键词"
						data-halo-ops-lookup-input
						bind:value={lookupQuery}
					/>
					{#if lookupSource !== 'memories' && lookupSource !== 'prompts'}
						<button
							type="button"
							class="g-btn is-small is-gold"
							disabled={lookupBusy || (lookupSource === 'knowledge' && (!selectedKbId || !lookupQuery.trim()))}
							data-halo-ops-lookup-go
							on:click={() => void runLookup()}
						>
							{lookupBusy ? '查询中…' : '查找'}
						</button>
					{/if}
				</form>

				{#if lookupError}<p class="bad" role="alert">{lookupError}</p>{/if}
				{#if lookupNotice}
					<p class="ok" role="status">
						{lookupNotice}
						{#if archivedChatUndo}
							<button type="button" class="link-btn" disabled={!!chatActionId} data-halo-ops-chat-undo on:click={() => void undoArchiveChat()}>
								撤回归档
							</button>
						{/if}
					</p>
				{/if}

				<div class="list-box" data-halo-ops-lookup-list>
					{#if lookupBusy && !noteHits.length && !memHits.length && !kbHits.length && !chatHits.length && !bookmarkHits.length && !promptHits.length && !vaultHits.length}
						<small class="muted">正在翻找资料…</small>
					{:else if lookupSource === 'notes'}
						{#if noteHits.length}
							{#each noteHits as note (note.id)}
								<article class="hit-card" data-halo-ops-note-hit={note.id}>
									<b>{note.title || '无标题笔记'}</b>
									<p>{(note.content || '').slice(0, 140)}{(note.content || '').length > 140 ? '…' : ''}</p>
									<div class="hit-acts">
										<button type="button" class="mini-btn" on:click={() => feedToDispatch(note.content || note.title, note.title || '笔记')}>带去发指令</button>
										<button type="button" class="mini-btn" on:click={() => void copySnippet(note.content || note.title)}>复制</button>
										<button
											type="button"
											class="mini-btn"
											on:click={() => {
												onClose();
												onOpen(`/workspace/notes?item=${encodeURIComponent(note.id)}`);
											}}
										>
											打开笔记 ›
										</button>
									</div>
								</article>
							{/each}
						{:else}
							<small class="muted">{lookupQuery.trim() ? '没搜到匹配的笔记。' : '还没有工作区笔记，可以去「记笔记」写第一条。'}</small>
						{/if}
					{:else if lookupSource === 'memories'}
						{#if memHits.length}
							{#each memHits as item (item.id)}
								<article class="hit-card" data-halo-ops-mem-hit={item.id}>
									<p>{item.pinned ? '置顶 · ' : ''}{item.content}</p>
									<div class="hit-acts">
										<button
											type="button"
											class="mini-btn"
											disabled={memActionId === item.id}
											data-halo-ops-mem-toggle-pin={item.id}
											on:click={() => void togglePinMemory(item)}
										>
											{item.pinned ? '取消置顶' : '置顶'}
										</button>
										<button
											type="button"
											class="mini-btn is-danger"
											disabled={memActionId === item.id}
											data-halo-ops-mem-del={item.id}
											on:click={() => void removeMemory(item)}
										>
											{armedMemDelete === item.id ? '确定删除' : '删除'}
										</button>
									</div>
								</article>
							{/each}
						{:else}
							<small class="muted">{lookupQuery.trim() ? '没找到包含这个词的记忆。' : '还没有记录 AI 记忆。'}</small>
						{/if}
					{:else if lookupSource === 'chats'}
						{#if chatHits.length}
							{#each chatHits as chat (chat.id)}
								<article class="hit-card" data-halo-ops-chat-hit={chat.id}>
									<b>{chat.pinned ? '置顶 · ' : ''}{chat.title}</b>
									<div class="hit-acts">
										<button
											type="button"
											class="mini-btn is-mint"
											data-halo-ops-chat-open={chat.id}
											on:click={() => {
												onClose();
												onOpen(`/c/${encodeURIComponent(chat.id)}`);
											}}
										>
											打开对话 ›
										</button>
										<button
											type="button"
											class="mini-btn"
											disabled={chatActionId === chat.id}
											data-halo-ops-chat-pin={chat.id}
											on:click={() => void togglePinChat(chat)}
										>
											{chat.pinned ? '取消置顶' : '置顶'}
										</button>
										<button
											type="button"
											class="mini-btn"
											disabled={chatActionId === chat.id}
											data-halo-ops-chat-archive={chat.id}
											on:click={() => void archiveChat(chat)}
										>
											归档
										</button>
									</div>
								</article>
							{/each}
						{:else}
							<small class="muted">{lookupQuery.trim() ? '没搜到匹配的对话。' : '最近还没有对话记录。'}</small>
						{/if}
					{:else if lookupSource === 'bookmarks'}
						{#if bookmarkHits.length}
							{#each bookmarkHits as bm (bm.id)}
								<article class="hit-card" data-halo-ops-bm-hit={bm.id}>
									<b>{bm.chat_title || '收藏片段'}</b>
									{#if bm.excerpt}<p>{bm.excerpt.slice(0, 150)}{bm.excerpt.length > 150 ? '…' : ''}</p>{/if}
									<div class="hit-acts">
										<button
											type="button"
											class="mini-btn"
											disabled={bmActionId === bm.id}
											data-halo-ops-bm-feed={bm.id}
											on:click={() => void feedBookmark(bm)}
										>
											带去发指令
										</button>
										<button
											type="button"
											class="mini-btn"
											disabled={bmActionId === bm.id}
											data-halo-ops-bm-copy={bm.id}
											on:click={() => void copyBookmark(bm)}
										>
											复制
										</button>
										<button
											type="button"
											class="mini-btn is-mint"
											data-halo-ops-bm-open={bm.id}
											on:click={() => {
												onClose();
												onOpen(`/c/${encodeURIComponent(bm.chat_id)}?message=${encodeURIComponent(bm.message_id)}`);
											}}
										>
											跳原对话 ›
										</button>
										<button
											type="button"
											class="mini-btn is-danger"
											disabled={bmActionId === bm.id}
											data-halo-ops-bm-del={bm.id}
											on:click={() => void removeBookmarkItem(bm)}
										>
											{armedBmDelete === bm.id ? '确定移出' : '移出收藏'}
										</button>
									</div>
								</article>
							{/each}
						{:else}
							<small class="muted">{lookupQuery.trim() ? '没找到匹配的收藏。' : '还没有收藏消息，在对话里点收藏即可出现在这里。'}</small>
						{/if}
					{:else if lookupSource === 'prompts'}
						{#if promptHits.length}
							{#each promptHits as item (item.id || item.command || item.name)}
								<article class="hit-card" data-halo-ops-prompt-hit={item.id || item.name}>
									<b>{item.name || item.title || '未命名提示词'}{#if item.command} <small>/{item.command}</small>{/if}</b>
									<p>{String(item.content || '').slice(0, 150)}{String(item.content || '').length > 150 ? '…' : ''}</p>
									<div class="hit-acts">
										<button type="button" class="mini-btn is-mint" data-halo-ops-prompt-use={item.id || item.name} on:click={() => feedToDispatch(String(item.content || ''), item.name || '提示词')}>填入发指令</button>
										<button type="button" class="mini-btn" on:click={() => void copySnippet(String(item.content || ''))}>复制</button>
										{#if item.id}
											<button
												type="button"
												class="mini-btn is-danger"
												disabled={promptActionId === item.id}
												data-halo-ops-prompt-del={item.id}
												on:click={() => void removePromptItem(item)}
											>
												{armedPromptDelete === item.id ? '确定删除' : '删除'}
											</button>
										{/if}
									</div>
								</article>
							{/each}
						{:else}
							<small class="muted">{lookupQuery.trim() ? '没找到匹配的提示词。' : '还没有保存提示词，可在「发指令」写好后直接点「存为提示词」。'}</small>
						{/if}
					{:else if lookupSource === 'vault'}
						{#if !vaultEnabled}
							<small class="muted">当前环境未开启 Obsidian 知识库挂载。</small>
						{:else if vaultHits.length}
							{#each vaultHits as hit (hit.path)}
								<article class="hit-card" data-halo-ops-vault-hit={hit.path}>
									<b>{hit.title || hit.path}{#if hit.folder} <small>· {hit.folder}</small>{/if}</b>
									{#if hit.snippet}<p>{hit.snippet.slice(0, 150)}{hit.snippet.length > 150 ? '…' : ''}</p>{/if}
									{#if vaultPreview?.path === hit.path}
										<pre class="digest-preview" data-halo-ops-vault-preview>{vaultPreview.content.trim().slice(0, 600)}{vaultPreview.content.trim().length > 600 ? '…' : ''}</pre>
									{/if}
									<div class="hit-acts">
										<button
											type="button"
											class="mini-btn is-mint"
											disabled={vaultBusyPath === hit.path}
											data-halo-ops-vault-read={hit.path}
											on:click={() => void openVaultHit(hit)}
										>
											{vaultBusyPath === hit.path ? '读取中…' : vaultPreview?.path === hit.path ? '收起正文' : '展开正文'}
										</button>
										<button
											type="button"
											class="mini-btn"
											disabled={vaultBusyPath === hit.path}
											data-halo-ops-vault-feed={hit.path}
											on:click={() => void feedVaultHit(hit)}
										>
											带去发指令
										</button>
										<button
											type="button"
											class="mini-btn"
											disabled={vaultBusyPath === hit.path}
											data-halo-ops-vault-copy={hit.path}
											on:click={() => void copyVaultHit(hit)}
										>
											复制
										</button>
									</div>
								</article>
							{/each}
						{:else}
							<small class="muted">{lookupQuery.trim() ? 'Obsidian 里没搜到相关笔记。' : '输入关键词搜 Obsidian，或留空点「查找」看最近笔记。'}</small>
						{/if}
					{:else}
						{#if kbHits.length}
							{#each kbHits as vein, i (`${vein.file}-${i}`)}
								<article class="hit-card" data-halo-ops-kb-hit={i}>
									<b>{vein.name}</b>
									<p>{vein.text.slice(0, 180)}{vein.text.length > 180 ? '…' : ''}</p>
									<div class="hit-acts">
										<button type="button" class="mini-btn" on:click={() => feedToDispatch(vein.text, vein.name)}>带去发指令</button>
										<button type="button" class="mini-btn" on:click={() => void copySnippet(vein.text)}>复制段落</button>
									</div>
								</article>
							{/each}
						{:else if kbSearched}
							<small class="muted">这个知识库里没检索到相关段落。</small>
						{:else}
							<small class="muted">选好知识库、输入问题点「查找」，只走向量检索不消耗聊天模型。</small>
						{/if}
					{/if}
				</div>
			</div>
		{:else}
			<div class="ops-body" data-halo-ops-pane="inbox">
				<div class="inbox-head">
					<small>最近 7 天任务（待处理 / 进行中 / 已结束）</small>
					<div class="hit-acts">
						{#if unreadChatItems.length}
							<button
								type="button"
								class="mini-btn is-mint"
								disabled={!!inboxBusyId}
								data-halo-ops-inbox-read-all
								on:click={() => void markAllUnreadRead()}
							>
								未读全标已读 ({unreadChatItems.length})
							</button>
						{/if}
						<button type="button" class="mini-btn" disabled={inboxLoading} data-halo-ops-inbox-refresh on:click={() => void loadInbox()}>
							{inboxLoading ? '刷新中…' : '刷新'}
						</button>
					</div>
				</div>

				{#if inboxError}<p class="bad" role="alert">{inboxError}</p>{/if}
				{#if inboxNotice}<p class="ok" role="status">{inboxNotice}</p>{/if}

				{#if activeTeams.length}
					<div class="teams-box" data-halo-ops-teams>
						<small class="teams-head">协作台实时队列（待批准 / 进行中）</small>
						{#each activeTeams as team (team.id)}
							<article class="hit-card" class:is-unread={team.approvable} data-halo-ops-team={team.id}>
								<div class="inbox-title">
									<span class="badge {team.approvable ? 'is-attention' : 'is-running'}">{team.statusLabel}</span>
									<b>{team.title}</b>
								</div>
								{#if team.project || team.taskCount > 0}
									<p>{[team.project, team.taskCount > 0 ? `任务 ${team.doneCount}/${team.taskCount}` : ''].filter(Boolean).join(' · ')}</p>
								{/if}
								{#if plan?.id === team.id}
									<div class="plan" data-halo-ops-team-plan={team.id}>
										{#if plan.summary}<p>{plan.summary}</p>{/if}
										<ol>{#each plan.tasks as task}<li><b>{task.title}</b>{#if task.who}<small>{task.who}</small>{/if}</li>{/each}</ol>
										<small>{plan.more ? `还有 ${plan.more} 件，` : ''}批准后他们就动手改真的代码</small>
									</div>
								{/if}
								<div class="hit-acts">
									{#if team.approvable}
										<button
											type="button"
											class="mini-btn is-mint"
											disabled={teamBusyId === team.id}
											data-halo-ops-team-approve={team.id}
											on:click={() => void approveActiveTeam(team)}
										>
											{armedTeamApproveId === team.id ? '确认批准，开工' : '看方案再批准'}
										</button>
									{/if}
									{#if team.cancellable}
										<button
											type="button"
											class="mini-btn is-danger"
											disabled={teamBusyId === team.id}
											data-halo-ops-team-cancel={team.id}
											on:click={() => void cancelActiveTeam(team)}
										>
											{armedTeamCancelId === team.id ? '确认取消' : '取消'}
										</button>
									{/if}
									<button
										type="button"
										class="mini-btn"
										data-halo-ops-team-open={team.id}
										on:click={() => {
											onClose();
											onOpen(`/teams/${encodeURIComponent(team.id)}`);
										}}
									>
										进协作台 ›
									</button>
								</div>
							</article>
						{/each}
					</div>
				{/if}

				<div class="list-box" data-halo-ops-inbox-list>
					{#if inboxLoading && !inboxLoaded}
						<small class="muted">正在读取任务收件箱…</small>
					{:else if inboxItems.length}
						{#each inboxItems as item (item.id)}
							{@const href = taskHref(item)}
							<article class="hit-card" class:is-unread={item.unread} data-halo-ops-inbox-item={item.id}>
								<div class="inbox-title">
									<span class="badge is-{item.bucket}">{bucketLabel[item.bucket]}</span>
									<b>{item.title || '未命名任务'}</b>
									{#if item.unread}<em class="unread-dot">未读</em>{/if}
								</div>
								{#if item.activity || item.summary || item.status_label}
									<p>{item.activity || item.summary || item.status_label}</p>
								{/if}
								<div class="hit-acts">
									{#if item.unread && item.chat_id}
										<button
											type="button"
											class="mini-btn is-mint"
											disabled={inboxBusyId === item.id}
											data-halo-ops-inbox-read={item.id}
											on:click={() => void markReadItem(item)}
										>
											标已读
										</button>
									{/if}
									{#if inboxItemStoppable(item)}
										<button
											type="button"
											class="mini-btn is-danger"
											disabled={inboxBusyId === item.id}
											data-halo-ops-inbox-stop={item.id}
											on:click={() => void stopInboxItem(item)}
										>
											{armedStopInboxId === item.id ? '确认停止' : '停止'}
										</button>
									{/if}
									{#if item.bucket === 'ended'}
										<button
											type="button"
											class="mini-btn"
											disabled={inboxBusyId === item.id}
											data-halo-ops-inbox-hide={item.id}
											on:click={() => void hideInboxItem(item)}
										>
											隐藏
										</button>
									{/if}
									{#if href}
										<button
											type="button"
											class="mini-btn"
											on:click={() => {
												onClose();
												onOpen(href);
											}}
										>
											打开查看 ›
										</button>
									{/if}
								</div>
							</article>
						{/each}
					{:else}
						<small class="muted">收件箱很干净，近 7 天没有待看任务。</small>
					{/if}
				</div>
			</div>
		{/if}
	</div>
</div>

<style>
	.ops-veil {
		z-index: 34;
	}
	.teams-box {
		display: grid;
		gap: 6px;
		padding: 7px 8px;
		border: 2px dashed rgba(42, 20, 64, 0.25);
		border-radius: 13px;
		background: rgba(255, 245, 214, 0.55);
	}
	.teams-head {
		color: #6b3f00;
		font-size: 11.5px;
		font-weight: 850;
	}
	.ops-sheet {
		width: min(560px, 100%);
		text-align: left;
		user-select: text;
	}
	.ops-head {
		position: relative;
		display: flex;
		align-items: flex-end;
		gap: 10px;
		min-height: 92px;
		margin: -18px -16px 0;
		padding: 12px 46px 0 14px;
		overflow: hidden;
		border-bottom: 3px solid var(--ink);
		border-radius: 21px 21px 0 0;
		background: linear-gradient(100deg, var(--tint), #fff8e6 75%);
	}
	.ops-head img {
		flex: none;
		width: 86px;
		height: 104px;
		margin-bottom: -22px;
		object-fit: cover;
		object-position: center top;
		animation: come 0.28s cubic-bezier(0.2, 1.5, 0.4, 1);
	}
	.ops-head .g-x {
		position: absolute;
		top: 6px;
		right: 8px;
	}
	@keyframes come {
		from {
			transform: translateY(34px) rotate(-5deg);
		}
	}
	.ops-title {
		flex: 1;
		min-width: 0;
		padding-bottom: 11px;
	}
	.ops-title h3 {
		margin: 0 0 5px;
		font-size: 17px;
		font-weight: 900;
	}
	.ops-title p {
		position: relative;
		width: fit-content;
		max-width: 100%;
		margin: 0;
		padding: 5px 11px;
		border: 2.5px solid var(--ink);
		border-radius: 13px 13px 13px 3px;
		background: var(--paper);
		font-size: 13px;
		line-height: 1.4;
	}
	.ops-title p b {
		margin-right: 6px;
		color: #7a4ad0;
	}
	.crew {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 7px;
	}
	.crew button {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		min-width: 0;
		padding: 6px 2px 5px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		color: var(--ink);
		font-size: 12.5px;
		font-weight: 850;
		white-space: nowrap;
		cursor: pointer;
	}
	.crew img {
		width: 40px;
		height: 40px;
		border-radius: 50%;
		background: var(--tint);
		object-fit: cover;
	}
	.crew button[aria-pressed='true'] {
		background: var(--gold);
		box-shadow: 0 3px 0 var(--ink);
		transform: translateY(-2px);
	}
	.pills img {
		width: 22px;
		height: 22px;
		margin: 0 4px 0 -6px;
		border-radius: 50%;
		vertical-align: -6px;
	}
	.centre {
		text-align: center;
	}
	.plan {
		padding: 7px 10px;
		border: 2px solid rgba(42, 20, 64, 0.3);
		border-radius: 11px;
		background: #fffdf3;
	}
	.plan ol {
		margin: 4px 0;
		padding-left: 20px;
		list-style: decimal;
	}
	.plan li b {
		font-size: 13px;
	}
	.plan li small {
		margin-left: 6px;
	}
	.ops-tabs {
		padding: 10px 0 0;
	}
	.ops-body {
		display: grid;
		gap: 9px;
		margin-top: 10px;
	}
	.pills {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.pills button {
		min-height: 34px;
		padding: 0 11px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		color: var(--ink);
		font-size: 12.5px;
		font-weight: 800;
		cursor: pointer;
	}
	.pills button[aria-pressed='true'] {
		background: var(--gold);
	}
	.pills.is-sub button[aria-pressed='true'] {
		background: #cfeaff;
	}
	.prompt-strip {
		display: grid;
		gap: 4px;
	}
	.prompt-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}
	.prompt-chips button {
		max-width: 100%;
		min-height: 30px;
		padding: 2px 9px;
		overflow: hidden;
		border: 2px solid var(--ink);
		border-radius: 10px;
		background: #f1e9ff;
		color: var(--ink);
		font-size: 11.5px;
		font-weight: 750;
		text-overflow: ellipsis;
		white-space: nowrap;
		cursor: pointer;
	}
	.muted {
		display: block;
		color: var(--soft);
	}
	input[type='text'],
	textarea,
	.kb-select {
		box-sizing: border-box;
		width: 100%;
		padding: 8px 10px;
		border: 2.5px solid var(--ink);
		border-radius: 12px;
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		font-size: 16px;
	}
	textarea {
		resize: vertical;
	}
	.url-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 7px 10px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: #e4f4ff;
		font-size: 12px;
		font-weight: 750;
	}
	.search-row {
		display: flex;
		gap: 7px;
		align-items: stretch;
	}
	.search-row input {
		flex: 1;
		min-width: 0;
	}
	.list-box {
		display: grid;
		gap: 7px;
		max-height: 44dvh;
		overflow: auto;
		padding-right: 2px;
	}
	.hit-card {
		display: grid;
		gap: 5px;
		padding: 8px 10px;
		border: 2px solid var(--ink);
		border-radius: 13px;
		background: var(--paper);
	}
	.hit-card.is-unread {
		background: #fff9e6;
	}
	.hit-card b {
		font-size: 13.5px;
		font-weight: 850;
		overflow-wrap: anywhere;
	}
	.hit-card p {
		margin: 0;
		font-size: 12.5px;
		line-height: 1.45;
		color: var(--soft);
		overflow-wrap: anywhere;
	}
	.hit-acts {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.mini-btn {
		min-height: 30px;
		padding: 2px 9px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #f5f0ff;
		color: var(--ink);
		font-size: 11.5px;
		font-weight: 800;
		cursor: pointer;
	}
	.mini-btn.is-mint {
		background: #cbf5df;
	}
	.mini-btn.is-danger {
		background: #ffe0da;
	}
	.mini-btn:disabled {
		opacity: 0.55;
	}
	.inbox-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
	}
	.inbox-title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.badge {
		padding: 1px 7px;
		border: 1.5px solid var(--ink);
		border-radius: 999px;
		font-size: 10.5px;
		font-weight: 850;
		background: #ece4ff;
	}
	.badge.is-attention {
		background: #ffe4a6;
	}
	.badge.is-running {
		background: #cfeaff;
	}
	.unread-dot {
		padding: 0 6px;
		border-radius: 999px;
		background: var(--coral);
		color: #fff;
		font-size: 10.5px;
		font-style: normal;
		font-weight: 850;
	}
	.pin-check {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		font-size: 13px;
		font-weight: 700;
		cursor: pointer;
	}
	.pin-check input {
		width: 17px;
		height: 17px;
	}
	.ok,
	.ok-box {
		margin: 0;
		padding: 7px 10px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: #d9f6e6;
		font-size: 12.5px;
		font-weight: 750;
	}
	.ok-box {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 10px;
	}
	.bad {
		margin: 0;
		padding: 6px 10px;
		border: 2px solid #c6352b;
		border-radius: 10px;
		background: #fff0ee;
		color: #8c1914;
		font-size: 12.5px;
		font-weight: 750;
	}
	.link-btn {
		padding: 2px 3px;
		border: 0;
		background: none;
		color: var(--ink);
		font-size: 12px;
		font-weight: 850;
		text-decoration: underline;
		cursor: pointer;
	}
	.digest-card {
		display: grid;
		gap: 6px;
		padding: 8px 10px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: #eef9f3;
		font-size: 12.5px;
	}
	.digest-head b,
	.digest-head small {
		display: block;
		overflow-wrap: anywhere;
	}
	.digest-preview {
		margin: 0;
		max-height: 130px;
		padding: 6px 8px;
		overflow: auto;
		border: 1.5px solid rgba(42, 20, 64, 0.25);
		border-radius: 9px;
		background: var(--paper);
		font: inherit;
		font-size: 12px;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		user-select: text;
	}
	.ok-inline {
		color: #15803d;
		font-weight: 800;
	}
	.bad-inline {
		color: #b3261e;
		font-weight: 750;
	}
	@media (prefers-reduced-motion: reduce) {
		.ops-head img {
			animation: none;
		}
	}
	@media (max-width: 420px) {
		.ops-tabs {
			gap: 4px;
		}
		.ops-tabs button {
			padding: 0 2px;
			font-size: 12.5px;
			white-space: nowrap;
		}
	}
	@media (max-width: 380px) {
		.ops-tabs button {
			border-width: 2px;
			font-size: 12px;
		}
		.crew button {
			font-size: 11.5px;
		}
	}
</style>
