<script lang="ts">
	/**
	 * 日志: today's page. Write (or let a model tidy it, previewed first), then 存入日志 adds it to the
	 * day's note in the Obsidian vault, where 精答 / 讨论 / 协作 and Hermes find it. Until then it is a
	 * private draft no model reads. 草稿 is the private notes page. Admin only, like the vault.
	 */
	import { onDestroy, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { beforeNavigate } from '$app/navigation';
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
		type Journal
	} from '$lib/apis/vault';
	import { getModelRequestId } from '$lib/utils/chat-model-request';
	import { discussionSeatModels } from '$lib/utils/discussion-seats';
	import { formatError } from '$lib/utils/format-error';
	import { resolveModelSelectionId } from '$lib/utils/model-identity';
	import { handleLeave } from '$lib/utils/unsaved-guard';
	import {
		TIDY_CHOICES,
		draftFromNote,
		emptyDraft,
		journalBody,
		journalDayLabel,
		journalKey,
		noteVersion,
		parseTidied,
		readLocalDraft,
		tidyMessages,
		writeLocalDraft,
		type JournalDraft
	} from '$lib/utils/journal';
	import ReportMarkdown from '$lib/components/teams/ReportMarkdown.svelte';
	import VaultNoteLink from '$lib/components/chat/Messages/Markdown/VaultNoteLink.svelte';
	import ModelSelect from '$lib/components/common/ModelSelect.svelte';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import Notes from './Notes.svelte';

	export let linkedItem = '';

	const MAX_CHARS = 32000;
	const MODEL_KEY = 'haloJournalModel';
	const owner = $user?.id ?? '';
	const token = () => localStorage.token;

	let tab: 'write' | 'drafts' = 'write';
	$: if (linkedItem) tab = 'drafts';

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
		const body = { ...sent, meta: { journal: true, journal_key: draft.key } };
		try {
			const saved = target.noteId
				? await updateNoteById(token(), target.noteId, { ...body, expected_version: target.version })
				: await createNewNote(token(), { ...body, access_control: {} });
			if (!saved?.id) throw new Error('no receipt');
			target.noteId = saved.id;
			target.version = noteVersion(saved);
			target.dirty = target.title !== sent.title || target.content !== sent.content;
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
			tab = 'write';
			void sync();
		} catch (error) {
			toast.error(formatError(error));
		}
	}

	// --- the model: its text is a preview until 采用 ---
	let modelId = '';
	let request = '';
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

	async function loadJournal() {
		try {
			journal = await getJournal(token());
			journalError = '';
		} catch (error) {
			journalError = formatError(error);
		}
	}

	async function openDay(path: string) {
		if (path in opened) {
			delete opened[path];
			opened = opened;
			return;
		}
		try {
			const note = await getVaultNote(token(), path);
			opened = { ...opened, [path]: journalBody(note.content) };
		} catch (error) {
			toast.error(formatError(error));
		}
	}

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
				key: journalKey(draft.key, draft.content)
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
		} catch (error) {
			toast.error(formatError(error), { duration: 8000 });
		} finally {
			saving = false;
		}
	}

	beforeNavigate((navigation) => {
		// The draft survives in this browser: only ask when even that failed.
		handleLeave(navigation, draft.dirty && !blank && !localOk);
	});

	const flush = () => {
		if (document.visibilityState === 'hidden') void sync();
	};
	const online = () => void sync();

	onMount(() => {
		void loadJournal();
		void loadDraft().finally(() => {
			ready = true;
			if (draft.dirty) void sync();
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

<div class="space-y-4 text-sm text-gray-800 dark:text-gray-100" data-journal>
	<header class="halo-page-head">
		<div class="min-w-0 max-w-3xl">
			<h1 class="halo-page-title">
				日志{#if journal?.today}<span class="ml-2 text-base font-normal opacity-70"
						>{journalDayLabel(journal.today.date)}</span
					>{/if}
			</h1>
			<p class="halo-page-desc">
				随手写，或让模型整理好再存。存入日志后，精答、讨论、协作和 Hermes 都能查到；草稿只有你能看到。
			</p>
		</div>
	</header>
	<div class="halo-seg halo-seg-tabs inline-flex max-w-full items-center" role="group" aria-label="日志">
		<button
			type="button"
			data-active={tab === 'write' ? '' : undefined}
			aria-pressed={tab === 'write'}
			on:click={() => (tab = 'write')}>写日志</button
		>
		<button
			type="button"
			data-active={tab === 'drafts' ? '' : undefined}
			aria-pressed={tab === 'drafts'}
			on:click={() => (tab = 'drafts')}>草稿</button
		>
	</div>

	{#if tab === 'drafts'}
		<Notes {linkedItem} onUse={pickUp} />
	{:else}
		<div class="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
			<section class="min-w-0 space-y-3" aria-label="写日志">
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
				<input
					class="workspace-field w-full font-medium"
					aria-label="主题"
					placeholder="主题（可不填，存入时自动起）"
					maxlength="60"
					bind:value={draft.title}
					on:input={edited}
					readonly={!ready || saving}
				/>
				<textarea
					class="workspace-field h-[38dvh] min-h-44 w-full resize-y leading-relaxed"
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
				<div class="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
					<p class="mr-auto text-xs opacity-75 max-sm:w-full" role="status" data-journal-draft-state>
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
						on:click={save}>{saving ? '正在存…' : '存入日志'}</button
					>
				</div>
				{#if draft.content.length > MAX_CHARS}
					<p role="alert" class="text-xs text-amber-700 dark:text-amber-300">
						一条最多 32,000 字，请分成几条存。
					</p>
				{/if}

				<div class="space-y-3 rounded-2xl border border-[var(--surface-border-strong)] p-3">
					<div class="flex flex-wrap items-center gap-2">
						<span class="text-xs font-medium opacity-75">让模型整理</span>
						<div class="workspace-field w-52 max-w-full">
							<ModelSelect
								bind:value={modelId}
								models={choices}
								disabled={tidying}
								placeholder="选择模型"
								searchPlaceholder="搜索模型"
								showIdInList={false}
								triggerClassName="text-xs"
							/>
						</div>
					</div>
					<div class="flex flex-wrap gap-2">
						{#each TIDY_CHOICES as choice (choice.key)}
							<button
								type="button"
								class="workspace-chip"
								disabled={!draft.content.trim() || tidying || saving}
								on:click={() => tidy(choice.ask)}>{choice.label}</button
							>
						{/each}
					</div>
					<form class="flex gap-2" on:submit|preventDefault={() => tidy(request)}>
						<input
							class="workspace-field grow"
							aria-label="整理要求"
							placeholder="或者写你的要求，例如：写成今天的工作日报"
							maxlength="500"
							bind:value={request}
						/>
						<button
							class="workspace-chip"
							disabled={!request.trim() || !draft.content.trim() || tidying || saving}>整理</button
						>
					</form>
					{#if tidying || answered}
						<div class="space-y-2 border-t border-[var(--surface-border-strong)] pt-3" data-journal-preview>
							<p class="flex items-center gap-2 text-xs opacity-75" role="status">
								{#if tidying}<Spinner className="size-3.5" />正在整理，原文不会动{:else}整理好了，采用之前原文不会动{/if}
							</p>
							{#if tidied.title}<p class="font-medium">{tidied.title}</p>{/if}
							<div class="max-h-[40dvh] overflow-y-auto">
								<ReportMarkdown id="journal-preview" content={tidied.content} />
							</div>
							<div class="flex flex-wrap gap-2">
								{#if answered}
									<button type="button" class="workspace-chip" aria-pressed="true" on:click={() => adopt(false)}
										>替换原文</button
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
				</div>
			</section>

			<aside class="min-w-0 space-y-4" aria-label="已记的日志">
				{#if journalError}
					<div role="alert" class="space-y-2">
						<p>日志读取失败 · {journalError}</p>
						<button type="button" class="workspace-chip" on:click={loadJournal}>重试</button>
					</div>
				{:else if journal && !journal.enabled}
					<p class="opacity-75">笔记库没有接入，暂时只能写草稿。</p>
				{:else if journal?.today}
					<div class="space-y-2" data-journal-today>
						<h2 class="flex items-center gap-2 font-medium">
							今天已记
							{#if journal.today.content}<VaultNoteLink path={journal.today.path} compact />{/if}
						</h2>
						{#if journal.today.content}
							<ReportMarkdown id="journal-today" content={journalBody(journal.today.content)} />
						{:else}
							<p class="text-xs opacity-75">今天还没有记。</p>
						{/if}
					</div>
					{#if journal.days.length}
						<div class="space-y-1" data-journal-days>
							<h2 class="font-medium">前几天</h2>
							{#each journal.days as day (day.path)}
								<div>
									<button
										type="button"
										class="flex w-full min-w-0 items-baseline gap-2 rounded-xl px-2 py-2 text-left hover:bg-gray-500/10"
										aria-expanded={day.path in opened}
										on:click={() => openDay(day.path)}
									>
										<span class="shrink-0">{journalDayLabel(day.date)}</span>
										<span class="min-w-0 truncate text-xs opacity-75"
											>{day.entries.map((entry) => entry.replace(/^(\d\d:\d\d|补记) /, '')).join(' · ')}</span
										>
									</button>
									{#if day.path in opened}
										<div class="px-2 pb-3">
											<ReportMarkdown id={`journal-${day.date}`} content={opened[day.path]} />
											<VaultNoteLink path={day.path} compact />
										</div>
									{/if}
								</div>
							{/each}
						</div>
					{/if}
				{:else}
					<Spinner />
				{/if}
			</aside>
		</div>
	{/if}
</div>
