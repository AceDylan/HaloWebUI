<script lang="ts">
	/**
	 * 日志: today's page. Write (or let a model tidy it, previewed first), then 存入日志 adds it to the
	 * day's note in the Obsidian vault, where 精答 / 讨论 / 协作 and Hermes find it. Until then it is a
	 * private draft no model reads. 草稿 is the private notes page. Admin only, like the vault.
	 */
	import { onDestroy, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import CalendarDays from 'lucide-svelte/icons/calendar-days';
	import ChevronRight from 'lucide-svelte/icons/chevron-right';
	import NotebookPen from 'lucide-svelte/icons/notebook-pen';
	import Sparkles from 'lucide-svelte/icons/sparkles';
	import WandSparkles from 'lucide-svelte/icons/wand-sparkles';
	import { beforeNavigate, goto } from '$app/navigation';
	import { config, models, settings, user } from '$lib/stores';
	import { generateTitle } from '$lib/apis';
	import {
		createNewNote,
		deleteNoteById,
		getNoteById,
		getNotes,
		updateNoteById,
		type NoteRecord
	} from '$lib/apis/notes';
	import { chatCompletion } from '$lib/apis/openai';
	import { createOpenAITextStream } from '$lib/apis/streaming';
	import {
		addJournalEntry,
		getJournal,
		getVaultNote,
		journalSavedText,
		type Journal,
		type JournalDay
	} from '$lib/apis/vault';
	import { getModelRequestId } from '$lib/utils/chat-model-request';
	import { discussionSeatModels } from '$lib/utils/discussion-seats';
	import { formatError } from '$lib/utils/format-error';
	import { resolveModelSelectionId } from '$lib/utils/model-identity';
	import { handleLeave } from '$lib/utils/unsaved-guard';
	import { urlForTab } from '$lib/utils/url-tab';
	import {
		TIDY_CHOICES,
		draftFromNote,
		emptyDraft,
		journalDayLabel,
		journalDayParts,
		journalEntries,
		journalHeading,
		journalKey,
		noteVersion,
		parseTidied,
		readLocalDraft,
		tidyMessages,
		writeLocalDraft,
		type JournalDraft
	} from '$lib/utils/journal';
	import ReportMarkdown from '$lib/components/teams/ReportMarkdown.svelte';
	import { takeForJournal } from '$lib/utils/day-done';
	import JournalDone from './JournalDone.svelte';
	import WorkspaceHero from './shell/WorkspaceHero.svelte';
	import { getActiveWorkspaceTab } from './shell/meta';
	import JournalTimeline from './JournalTimeline.svelte';
	import VaultNoteLink from '$lib/components/chat/Messages/Markdown/VaultNoteLink.svelte';
	import ModelSelect from '$lib/components/common/ModelSelect.svelte';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import Notes from './Notes.svelte';

	export let linkedItem = '';
	/** The address asks for 草稿 (?tab=drafts). */
	export let drafts = false;

	const MAX_CHARS = 32000;
	const MODEL_KEY = 'haloJournalModel';
	const owner = $user?.id ?? '';
	const token = () => localStorage.token;

	const TABS = [
		{ id: 'write', label: '写日志' },
		{ id: 'drafts', label: '草稿' }
	] as const;
	let tab: 'write' | 'drafts' = drafts ? 'drafts' : 'write';
	$: if (linkedItem) tab = 'drafts';

	/** The tab stays in the address, so a reload lands on it again. */
	function show(next: typeof tab) {
		tab = next;
		const url = urlForTab(
			new URL(window.location.href),
			next,
			TABS.map((one) => one.id)
		);
		void goto(url, { replaceState: true, noScroll: true, keepFocus: true });
	}

	// --- the draft: kept in this browser at every key, on the server a moment later ---
	let draft: JournalDraft = emptyDraft();
	let ready = false;
	let alive = true;
	let syncing = false;
	let syncTimer: ReturnType<typeof setTimeout> | null = null;
	let offline = false;
	let localOk = true;
	let conflict: NoteRecord | null = null;
	let saving = false;
	$: blank = !draft.title.trim() && !draft.content.trim();
	$: draftState = !ready
		? '正在读取草稿…'
		: conflict
			? '草稿有两个版本'
			: blank && !draft.noteId
				? '边写边自动保存草稿'
				: draft.dirty
					? offline
						? localOk
							? '没连上服务器，草稿先存在这台设备'
							: '草稿没存上，请先复制正文'
						: '正在保存草稿…'
					: '草稿已保存，只有你能看到';

	const statusOf = (error: unknown) => (error as { status?: number })?.status;

	const keep = () => {
		localOk = writeLocalDraft(owner, draft);
	};
	const edited = () => {
		draft.dirty = true;
		draft = draft;
		keep();
		queueSync();
	};
	const queueSync = (ms = 1200) => {
		if (syncTimer) clearTimeout(syncTimer);
		syncTimer = setTimeout(() => void sync(), ms);
	};

	/** One write at a time; what was typed meanwhile goes with the next. True when all is saved. */
	async function sync(): Promise<boolean> {
		if (syncTimer) clearTimeout(syncTimer);
		syncTimer = null;
		if (syncing || conflict || !ready) return false;
		if (!draft.dirty) return true;
		if (!draft.noteId && !draft.title.trim() && !draft.content.trim()) {
			draft.dirty = false;
			keep();
			return true;
		}
		syncing = true;
		const target = draft;
		const sent = { title: draft.title, content: draft.content };
		const day = draft.day;
		const body = { ...sent, meta: { journal: true, journal_key: draft.key, journal_day: day } };
		try {
			const saved = target.noteId
				? await updateNoteById(token(), target.noteId, { ...body, expected_version: target.version })
				: await createNewNote(token(), { ...body, access_control: {} });
			if (!saved?.id) throw new Error('no receipt');
			target.noteId = saved.id;
			target.version = noteVersion(saved);
			target.dirty =
				target.title !== sent.title || target.content !== sent.content || target.day !== day;
			offline = false;
		} catch (error) {
			if (target.noteId && statusOf(error) === 404) {
				// saved or deleted on another device; what is typed here is still wanted
				target.noteId = null;
				target.version = 0;
			} else if (target.noteId && statusOf(error) === 409) {
				conflict = await getNoteById(token(), target.noteId).catch(() => null);
				offline = !conflict;
			} else {
				offline = true;
			}
		} finally {
			syncing = false;
			draft = draft;
			if (draft === target) keep();
		}
		if (alive && target.dirty && !conflict) queueSync(offline ? 8000 : 400);
		return !target.dirty;
	}

	async function settled() {
		for (let i = 0; syncing && i < 100; i++) await new Promise((done) => setTimeout(done, 100));
	}

	async function loadDraft() {
		const local = readLocalDraft(owner);
		try {
			if (local?.dirty) {
				draft = local;
				if (!local.noteId) return;
				const remote = await getNoteById(token(), local.noteId).catch((error) => {
					if (statusOf(error) !== 404) throw error;
					return null;
				});
				if (!remote) draft = { ...local, noteId: null, version: 0 };
				else if (noteVersion(remote) !== local.version) {
					if (remote.title === local.title && remote.content === local.content)
						draft = { ...draftFromNote(remote), key: local.key };
					else conflict = remote;
				}
				return;
			}
			const mine = (await getNotes(token()))
				.filter((note) => note.user_id === owner && note.meta?.journal === true)
				.sort((a, b) => b.updated_at - a.updated_at)[0];
			draft = mine ? draftFromNote(await getNoteById(token(), mine.id)) : emptyDraft();
			keep();
		} catch {
			offline = true;
			if (local) draft = local;
		}
	}

	function takeTheirs() {
		if (!conflict) return;
		draft = { ...draftFromNote(conflict), key: draft.key };
		conflict = null;
		keep();
	}
	function keepMine() {
		if (!conflict) return;
		draft.version = noteVersion(conflict);
		conflict = null;
		void sync();
	}

	/** 从做过的事起草: open while one chooses */
	let choosing = false;
	function addToDraft(text: string) {
		draft.content = [draft.content.trimEnd(), text].filter(Boolean).join('\n\n');
		choosing = false;
		edited();
	}

	function startNew() {
		draft = emptyDraft();
		keep();
		dropTidied();
		before = null;
	}

	/** 先放着: the draft stays in 草稿, the page is free for another. */
	async function park() {
		if (saving || conflict || blank) return;
		saving = true;
		try {
			await settled();
			if (!(await sync()) || !draft.noteId) throw new Error('草稿还没存到服务器，请稍后再试');
			await updateNoteById(token(), draft.noteId, {
				title: draft.title.trim() || firstWords(draft.content),
				content: draft.content,
				meta: { journal: false },
				expected_version: draft.version
			});
			startNew();
			toast.success('已放进「草稿」，可以写新的了');
		} catch (error) {
			toast.error(formatError(error));
		} finally {
			saving = false;
		}
	}

	const firstWords = (text: string) =>
		(text.split('\n').find((line) => line.trim()) ?? '草稿').replace(/^[\s#>*-]+/, '').slice(0, 24);

	/** 写进日志 in 草稿: that note becomes the draft being written. */
	async function pickUp(id: string) {
		if (saving) return;
		try {
			await settled();
			if (!(await sync())) throw new Error('正在写的草稿还没保存好，请稍后再试');
			const note = await getNoteById(token(), id);
			if (note.user_id !== owner) throw new Error('只能用自己的笔记写日志');
			draft = { ...draftFromNote(note), dirty: true };
			dropTidied();
			before = null;
			keep();
			show('write');
			void sync();
		} catch (error) {
			toast.error(formatError(error));
		}
	}

	// --- the model: its text is a preview until 采用 ---
	let modelId = '';
	let request = '';
	let asking = false;
	let tidying = false;
	let answer = '';
	let answered = false;
	let run = 0;
	let abort: AbortController | null = null;
	let before: { title: string; content: string } | null = null;
	$: choices = discussionSeatModels($models, $config?.hermes_agent_model_ids);
	$: if (!modelId && choices.length) {
		const wanted = [localStorage.getItem(MODEL_KEY), ...($settings?.models ?? [])];
		modelId =
			wanted.map((id) => resolveModelSelectionId(choices, id)).find(Boolean) ||
			getModelRequestId(choices[0]);
	}
	$: tidied = parseTidied(answer);

	function dropTidied() {
		run++;
		abort?.abort();
		abort = null;
		tidying = false;
		answered = false;
		answer = '';
	}

	async function tidy(ask: string) {
		if (!ask.trim() || !draft.content.trim() || saving) return;
		if (!modelId) {
			toast.error('没有可用的模型');
			return;
		}
		dropTidied();
		const mine = run;
		tidying = true;
		localStorage.setItem(MODEL_KEY, modelId);
		try {
			const [res, controller] = await chatCompletion(token(), {
				model: modelId,
				messages: tidyMessages(ask, draft.title, draft.content),
				stream: true
			});
			if (mine !== run) return controller.abort();
			abort = controller;
			if (!res?.ok || !res.body) {
				const detail = await res?.json().catch(() => null);
				throw new Error(formatError(detail) || '模型没有回应');
			}
			for await (const part of await createOpenAITextStream(res.body, false)) {
				if (mine !== run) return;
				if (part.error) throw new Error(formatError(part.error));
				if (part.value) answer += part.value;
				if (part.done) break;
			}
			if (!parseTidied(answer).content) throw new Error('模型没有给出内容，换个模型再试');
			answered = true;
		} catch (error) {
			if (mine !== run) return;
			dropTidied();
			toast.error(`整理没有成功：${formatError(error)}`);
		} finally {
			if (mine === run) tidying = false;
		}
	}

	function adopt(append: boolean) {
		before = { title: draft.title, content: draft.content };
		draft.content = append
			? `${draft.content.trimEnd()}\n\n${tidied.content}`
			: tidied.content;
		if (tidied.title && (!append || !draft.title.trim())) draft.title = tidied.title;
		dropTidied();
		edited();
	}
	function restore() {
		if (!before) return;
		Object.assign(draft, before);
		before = null;
		edited();
	}

	// --- the log ---
	let journal: Journal | null = null;
	let journalError = '';
	let opened: Record<string, string> = {};
	let opening = '';
	// 更早的: the pages after the first one, kept when that is read again
	let older: JournalDay[] = [];
	let olderMore: boolean | null = null;
	let loadingOlder = false;
	$: recent = journal?.days ?? [];
	$: days = [
		...recent,
		...older.filter((day) => !recent.length || day.date < recent[recent.length - 1].date)
	];
	$: more = olderMore ?? journal?.more ?? false;
	$: today = journal?.today ?? null;
	$: todayCount = today?.content ? journalEntries(today.content).length : 0;

	async function loadJournal() {
		try {
			journal = await getJournal(token());
			journalError = '';
		} catch (error) {
			journalError = formatError(error);
		}
	}

	async function loadOlder() {
		const last = days[days.length - 1];
		if (!last || loadingOlder) return;
		loadingOlder = true;
		try {
			const page = await getJournal(token(), last.date);
			older = [...older, ...page.days];
			olderMore = page.more ?? false;
		} catch (error) {
			toast.error(formatError(error));
		} finally {
			loadingOlder = false;
		}
	}

	async function readDay(path: string) {
		opening = path;
		try {
			const note = await getVaultNote(token(), path);
			opened = { ...opened, [path]: note.content };
		} catch (error) {
			toast.error(formatError(error));
		} finally {
			if (opening === path) opening = '';
		}
	}

	async function toggleDay(path: string) {
		if (!(path in opened)) return readDay(path);
		delete opened[path];
		opened = opened;
	}

	/** 补记: which day the entry is for; today is no choice of its own ('' follows the clock). */
	function pickDay(value: string) {
		const day = value && today && value < today.date ? value : '';
		if (day === draft.day) return;
		draft.day = day;
		edited();
	}
	const openPicker = (event: MouseEvent) => {
		try {
			(event.currentTarget as HTMLInputElement).showPicker?.();
		} catch {
			/* the field itself still takes a date */
		}
	};

	async function save() {
		if (saving || conflict || tidying || !draft.content.trim() || draft.content.length > MAX_CHARS)
			return;
		saving = true;
		try {
			if (!draft.title.trim() && modelId) {
				// the subject is what finds this entry later; kept in the draft, so a retry sends the same
				const title = await Promise.race([
					generateTitle(token(), modelId, [
						{ role: 'user', content: draft.content.slice(0, 2000) }
					]).catch(() => ''),
					new Promise<string>((done) => setTimeout(() => done(''), 10000))
				]);
				draft.title = title || firstWords(draft.content);
				edited();
			}
			const result = await addJournalEntry(token(), {
				title: draft.title.trim(),
				content: draft.content,
				key: journalKey(draft.key, draft.content),
				...(draft.day ? { date: draft.day } : {})
			});
			toast.success(journalSavedText(result), { duration: result.redacted ? 10000 : 5000 });
			if (syncTimer) clearTimeout(syncTimer);
			await settled();
			const noteId = draft.noteId;
			startNew();
			if (noteId) {
				await deleteNoteById(token(), noteId).catch(() =>
					toast.info('日志已存好，但那份草稿没删掉，可以到「草稿」里删除')
				);
			}
			await loadJournal();
			// an earlier day got the entry: show it there
			if (result.path !== today?.path && days.some((day) => day.path === result.path))
				await readDay(result.path);
		} catch (error) {
			toast.error(formatError(error), { duration: 8000 });
		} finally {
			saving = false;
		}
	}

	beforeNavigate((navigation) => {
		if (navigation.type !== 'leave' && navigation.to?.url.pathname === '/workspace/notes') return;
		// The draft survives in this browser: only ask when even that failed.
		handleLeave(navigation, draft.dirty && !blank && !localOk);
	});

	const flush = () => {
		if (document.visibilityState === 'hidden') void sync();
		// back on the page: a new day may have begun, Hermes may have added an entry
		else if (!saving) void loadJournal();
	};
	const online = () => void sync();

	onMount(() => {
		void loadJournal();
		void loadDraft().finally(() => {
			ready = true;
			// what was lit in 星港 comes behind what is already written
			const left = takeForJournal(owner);
			if (left) {
				addToDraft(left);
				toast.success('今天做过的事已经放进草稿，接着写就行');
			} else if (draft.dirty) void sync();
		});
		document.addEventListener('visibilitychange', flush);
		window.addEventListener('online', online);
	});
	onDestroy(() => {
		void sync();
		alive = false;
		if (syncTimer) clearTimeout(syncTimer);
		run++;
		abort?.abort();
		if (typeof document === 'undefined') return;
		document.removeEventListener('visibilitychange', flush);
		window.removeEventListener('online', online);
	});
</script>

<div class="jn space-y-4 text-sm text-gray-800 dark:text-gray-100" data-journal>
	<WorkspaceHero
		activeTab={getActiveWorkspaceTab('/workspace/notes')}
		title="日志"
		desc="随手写，或让模型整理好再存。存入后精答、讨论、协作和 Hermes 都能查到；草稿只有你能看到。"
	>
		<div
			class="jn-tabs halo-seg halo-seg-tabs inline-flex max-w-full items-center self-center"
			role="group"
			aria-label="日志"
		>
			{#each TABS as one (one.id)}
				<button
					type="button"
					data-active={tab === one.id ? '' : undefined}
					aria-pressed={tab === one.id}
					on:click={() => show(one.id)}>{one.label}</button
				>
			{/each}
		</div>
	</WorkspaceHero>

	{#if tab === 'drafts'}
		<Notes {linkedItem} onUse={pickUp} />
	{:else}
		<div class="jn-page">
			<div class="jn-grid">
				<section class="workspace-section jn-editor" aria-label="写日志">
					{#if conflict}
						<div
							role="alert"
							class="space-y-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-amber-900 dark:text-amber-100"
						>
							<strong>这份草稿在别的设备上也改过。</strong>
							<details>
								<summary class="cursor-pointer">看看那边写的</summary>
								<pre class="max-h-44 overflow-auto whitespace-pre-wrap break-words">{conflict.title}

{conflict.content}</pre>
							</details>
							<div class="flex flex-wrap gap-2">
								<button type="button" class="workspace-chip" on:click={keepMine}>用这边的</button>
								<button type="button" class="workspace-chip" on:click={takeTheirs}>用那边的</button>
							</div>
						</div>
					{/if}

					<div class="jn-head">
						<input
							class="jn-title"
							aria-label="主题"
							placeholder="主题（可不填，存入时自动起）"
							maxlength="60"
							bind:value={draft.title}
							on:input={edited}
							readonly={!ready || saving}
						/>
						<label class="jn-day" class:is-earlier={!!draft.day} title="记到哪一天；选以前的日期就是补记">
							<CalendarDays class="size-3.5" strokeWidth={2} aria-hidden="true" />
							<span>{draft.day ? `补记 ${journalDayLabel(draft.day)}` : '今天'}</span>
							<input
								type="date"
								aria-label="记到哪一天"
								min="2000-01-01"
								max={today?.date}
								value={draft.day || today?.date || ''}
								disabled={!ready || saving || !today}
								on:click={openPicker}
								on:change={(event) => pickDay(event.currentTarget.value)}
							/>
						</label>
					</div>

					<textarea
						class="jn-text"
						aria-label="正文"
						placeholder="今天有什么想记的？"
						dir="auto"
						bind:value={draft.content}
						on:input={edited}
						on:keydown={(event) => {
							if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.isComposing) {
								event.preventDefault();
								void save();
							}
						}}
						readonly={!ready || saving}
					></textarea>

					{#if choosing}
						<JournalDone onAdd={addToDraft} onClose={() => (choosing = false)} />
					{:else}
						<button type="button" class="workspace-chip self-start" disabled={!ready || saving} on:click={() => (choosing = true)} data-journal-from-done>从今天做过的事起草</button>
					{/if}

					<div class="jn-tidy">
						<div class="jn-tidy-head">
							<span class="jn-tidy-label"
								><Sparkles class="size-3.5" strokeWidth={2} aria-hidden="true" />让模型整理</span
							>
							<div class="jn-model">
								<ModelSelect
									bind:value={modelId}
									models={choices}
									disabled={tidying}
									placeholder="选择模型"
									searchPlaceholder="搜索模型"
									showIdInList={false}
									triggerClassName="text-xs text-left"
								/>
							</div>
						</div>
						{#each TIDY_CHOICES as choice (choice.key)}
							<button
								type="button"
								class="workspace-chip"
								disabled={!draft.content.trim() || tidying || saving}
								on:click={() => tidy(choice.ask)}>{choice.label}</button
							>
						{/each}
						<button
							type="button"
							class="workspace-chip"
							aria-expanded={asking}
							aria-pressed={asking}
							on:click={() => (asking = !asking)}>自己写要求</button
						>
					</div>
					{#if asking}
						<form class="flex gap-2" on:submit|preventDefault={() => tidy(request)}>
							<input
								class="workspace-field grow"
								aria-label="整理要求"
								placeholder="例如：写成今天的工作日报"
								maxlength="500"
								bind:value={request}
							/>
							<button
								class="workspace-chip"
								disabled={!request.trim() || !draft.content.trim() || tidying || saving}>整理</button
							>
						</form>
					{/if}

					{#if tidying || answered}
						<div class="jn-preview" data-journal-preview>
							<p class="flex items-center gap-2 text-xs opacity-75" role="status">
								{#if tidying}<Spinner className="size-3.5" />正在整理，原文不会动{:else}<WandSparkles
										class="size-3.5"
										strokeWidth={2}
										aria-hidden="true"
									/>整理好了，采用之前原文不会动{/if}
							</p>
							{#if tidied.title}<p class="font-semibold">{tidied.title}</p>{/if}
							<div class="max-h-[40dvh] overflow-y-auto">
								<ReportMarkdown id="journal-preview" content={tidied.content} />
							</div>
							<div class="flex flex-wrap gap-2">
								{#if answered}
									<button
										type="button"
										class="workspace-chip"
										aria-pressed="true"
										on:click={() => adopt(false)}>替换原文</button
									>
									<button type="button" class="workspace-chip" on:click={() => adopt(true)}
										>加在原文后面</button
									>
								{/if}
								<button type="button" class="workspace-chip" on:click={dropTidied}
									>{tidying ? '停止' : '不用'}</button
								>
							</div>
						</div>
					{/if}

					<div class="jn-foot">
						<p class="jn-state" role="status" data-journal-draft-state>
							{draft.content.length} 字 · {draftState}
						</p>
						{#if before}
							<button type="button" class="workspace-chip" disabled={saving} on:click={restore}
								>换回原文</button
							>
						{/if}
						<button
							type="button"
							class="workspace-secondary-button"
							disabled={blank || saving || !!conflict || !ready}
							title="留在「草稿」里，不进笔记库，模型查不到"
							on:click={park}>先放着</button
						>
						<button
							type="button"
							class="workspace-primary-button"
							disabled={!draft.content.trim() ||
								draft.content.length > MAX_CHARS ||
								saving ||
								tidying ||
								!!conflict ||
								!ready}
							title="Ctrl / ⌘ + Enter"
							on:click={save}>{saving ? '正在存…' : '存入日志'}</button
						>
					</div>
					{#if draft.content.length > MAX_CHARS}
						<p role="alert" class="text-xs text-amber-700 dark:text-amber-300">
							一条最多 32,000 字，请分成几条存。
						</p>
					{/if}
				</section>

				<aside class="jn-side" aria-label="已记的日志">
					{#if journalError && !journal}
						<div role="alert" class="workspace-section space-y-2">
							<p>日志读取失败 · {journalError}</p>
							<button type="button" class="workspace-chip" on:click={loadJournal}>重试</button>
						</div>
					{:else if journal && !journal.enabled}
						<p class="workspace-section opacity-75">笔记库没有接入，暂时只能写草稿。</p>
					{:else if today}
						<section class="workspace-section" data-journal-today>
							<h2 class="jn-side-head">
								<span class="jn-side-title">今天</span>
								<span class="jn-side-note"
									>{journalDayLabel(today.date)}{todayCount ? ` · ${todayCount} 条` : ''}</span
								>
								{#if today.content}<span class="ml-auto"
										><VaultNoteLink path={today.path} compact /></span
									>{/if}
							</h2>
							{#if today.content}
								<JournalTimeline id="journal-today" content={today.content} />
							{:else}
								<div class="jn-empty">
									<NotebookPen class="size-5" strokeWidth={1.75} aria-hidden="true" />
									<p>今天还没有记。</p>
									<p class="text-xs opacity-75">在 Telegram / QQ 对 Hermes 说「记日志 ……」也会出现在这里。</p>
								</div>
							{/if}
						</section>
						{#if days.length}
							<section class="workspace-section" data-journal-days>
								<h2 class="jn-side-head"><span class="jn-side-title">之前</span></h2>
								{#each days as day, i (day.path)}
									{@const at = journalDayParts(day.date)}
									{@const last = i ? journalDayParts(days[i - 1].date) : journalDayParts(today.date)}
									{#if !i || at.month !== last.month || at.year !== last.year}
										<p class="jn-month">
											{at.year !== journalDayParts(today.date).year ? `${at.year}年` : ''}{at.month}月
										</p>
									{/if}
									<button
										type="button"
										class="jn-row"
										aria-expanded={day.path in opened}
										on:click={() => toggleDay(day.path)}
									>
										<span class="jn-date"><strong>{at.day}</strong>{at.weekday}</span>
										<span class="jn-row-text"
											>{day.entries.map((entry) => journalHeading(entry).title).join(' · ') ||
												'没有小标题'}</span
										>
										{#if opening === day.path}<Spinner className="size-3.5" />{:else}<ChevronRight
												class="jn-chevron size-3.5"
												strokeWidth={2}
												aria-hidden="true"
											/>{/if}
									</button>
									{#if day.path in opened}
										<div class="jn-opened">
											<JournalTimeline id={`journal-${day.date}`} content={opened[day.path]} />
											<p class="text-right"><VaultNoteLink path={day.path} compact /></p>
										</div>
									{/if}
								{/each}
								{#if more}
									<button
										type="button"
										class="workspace-chip mt-2 w-full"
										disabled={loadingOlder}
										on:click={loadOlder}>{loadingOlder ? '正在读取…' : '更早的'}</button
									>
								{/if}
							</section>
						{/if}
					{:else}
						<div class="workspace-section flex justify-center py-10"><Spinner /></div>
					{/if}
				</aside>
			</div>
		</div>
	{/if}
</div>

<style>
	/* Laid out by the room the page has (the sidebar, the Hub's frame, a fold), not by the screen:
	   one column; from 600px the two lists side by side under the editor; from 900px beside it. */
	.jn {
		--jn-accent: var(--halo-ion);
	}
	/* not on .jn: a container would hold the 草稿 editor's fixed overlay inside the page */
	.jn-page {
		container-type: inline-size;
	}
	:global(html.halo-scifi) .jn {
		--jn-accent: var(--scifi-cyan);
	}
	.jn-grid,
	.jn-side {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 1rem;
		align-items: start;
	}
	@container (min-width: 600px) {
		.jn-tabs {
			margin-left: auto;
		}
		.jn-editor .jn-state {
			flex: 1 1 12rem;
		}
		.jn-side:has(> :nth-child(2)) {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@container (min-width: 900px) {
		.jn-grid {
			grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
		}
		.jn-side:has(> :nth-child(2)) {
			grid-template-columns: minmax(0, 1fr);
		}
	}

	/* ---- the editor: one sheet, no boxes inside it ---- */
	.jn-editor {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		transition: border-color 0.2s;
	}
	.jn-editor:has(:is(.jn-title, .jn-text):focus) {
		border-color: color-mix(in oklab, var(--jn-accent) 55%, var(--surface-border));
	}
	.jn-head {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding-bottom: 0.625rem;
		border-bottom: 1px solid var(--surface-border);
	}
	.jn-title {
		flex: 1;
		min-width: 0;
		background: transparent;
		outline: none;
		font-size: 1.0625rem;
		line-height: 1.75rem;
		font-weight: 600;
		text-overflow: ellipsis;
	}
	.jn-title::placeholder {
		font-weight: 400;
		font-size: 0.9375rem;
	}
	:is(.jn-title, .jn-text)::placeholder {
		color: var(--color-gray-500);
		opacity: 1;
	}
	.jn-day {
		position: relative;
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 0.375rem;
		min-height: 2.25rem;
		padding: 0 0.75rem;
		border-radius: 9999px;
		border: 1px solid var(--surface-border-strong);
		font-size: 0.75rem;
		font-weight: 500;
		white-space: nowrap;
	}
	.jn-day:hover,
	.jn-day:focus-within {
		border-color: color-mix(in oklab, var(--jn-accent) 55%, transparent);
	}
	.jn-day:focus-within {
		box-shadow: 0 0 0 3px color-mix(in oklab, var(--jn-accent) 18%, transparent);
	}
	.jn-day.is-earlier {
		border-color: color-mix(in oklab, var(--jn-accent) 45%, transparent);
		background: color-mix(in oklab, var(--jn-accent) 11%, transparent);
	}
	/* the real date field covers the chip: a tap opens the system's picker */
	.jn-day input {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		opacity: 0;
		cursor: pointer;
	}
	.jn-text {
		width: 100%;
		min-height: 11rem;
		max-height: 65dvh;
		background: transparent;
		outline: none;
		resize: vertical;
		font-size: 0.9375rem;
		line-height: 1.8;
	}
	/* grows with the text where the browser can */
	@supports (field-sizing: content) {
		.jn-text {
			field-sizing: content;
			resize: none;
		}
	}
	@container (min-width: 900px) {
		.jn-text {
			min-height: max(15rem, 34dvh);
		}
	}
	.jn-tidy {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}
	.jn-tidy-head {
		display: flex;
		flex-basis: 100%;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
	}
	.jn-tidy-label {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		white-space: nowrap;
		font-size: 0.75rem;
		font-weight: 600;
		color: var(--jn-accent);
	}
	.jn-model {
		width: 12rem;
		min-width: 0;
		margin-right: -0.625rem;
		padding: 0.375rem 0.625rem;
		border-radius: 0.75rem;
	}
	.jn-model:hover {
		background: color-mix(in oklab, var(--jn-accent) 8%, transparent);
	}
	.jn-preview {
		display: flex;
		flex-direction: column;
		gap: 0.625rem;
		padding: 0.75rem 0.875rem;
		border-radius: 0.875rem;
		border: 1px solid color-mix(in oklab, var(--jn-accent) 35%, var(--surface-border));
		background: color-mix(in oklab, var(--jn-accent) 5%, transparent);
	}
	.jn-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
		gap: 0.5rem;
		padding-top: 0.75rem;
		border-top: 1px solid var(--surface-border);
	}
	.jn-state {
		flex: 1 0 100%;
		font-size: 0.75rem;
		color: var(--color-gray-500);
	}
	:global(.dark) .jn-state {
		color: var(--color-gray-400);
	}

	/* ---- what is already written ---- */
	.jn-side-head {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
		margin-bottom: 0.875rem;
	}
	.jn-side-title {
		font-family: var(--font-display, inherit);
		font-size: 0.9375rem;
		font-weight: 600;
	}
	.jn-side-note,
	.jn-month {
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		color: var(--color-gray-500);
	}
	:global(.dark) :is(.jn-side-note, .jn-month) {
		color: var(--color-gray-400);
	}
	.jn-empty {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.375rem;
		padding: 1.5rem 0.5rem;
		text-align: center;
	}
	.jn-empty :global(svg) {
		margin-bottom: 0.25rem;
		color: var(--jn-accent);
	}
	.jn-month {
		margin: 0.75rem 0 0.25rem;
	}
	.jn-side-head + .jn-month {
		margin-top: -0.25rem;
	}
	.jn-row {
		display: flex;
		width: calc(100% + 1rem);
		align-items: center;
		gap: 0.875rem;
		margin: 0 -0.5rem;
		padding: 0.5rem;
		border-radius: 0.75rem;
		text-align: left;
		transition: background-color 0.15s;
	}
	.jn-row:hover,
	.jn-row[aria-expanded='true'] {
		background: color-mix(in oklab, var(--jn-accent) 8%, transparent);
	}
	.jn-date {
		display: flex;
		flex: none;
		flex-direction: column;
		align-items: center;
		width: 2.25rem;
		font-size: 0.6875rem;
		line-height: 1.2;
		color: var(--color-gray-500);
	}
	:global(.dark) .jn-date {
		color: var(--color-gray-400);
	}
	.jn-date strong {
		font-family: var(--font-display, inherit);
		font-size: 1.125rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		color: var(--color-gray-900);
	}
	:global(.dark) .jn-date strong {
		color: var(--color-gray-100);
	}
	.jn-row-text {
		display: -webkit-box;
		flex: 1;
		min-width: 0;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		font-size: 0.8125rem;
		line-height: 1.5;
	}
	.jn-row :global(.jn-chevron) {
		flex: none;
		opacity: 0.55;
		transition: transform 0.15s;
	}
	.jn-row[aria-expanded='true'] :global(.jn-chevron) {
		transform: rotate(90deg);
	}
	.jn-opened {
		padding: 0.875rem 0 0.75rem;
	}
</style>
