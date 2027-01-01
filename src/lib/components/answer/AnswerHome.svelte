<script lang="ts">
	import AccountDraft from '$lib/components/common/AccountDraft.svelte';
	import SubmitShortcutHint from '$lib/components/common/SubmitShortcutHint.svelte';
	import { readFormDraft, writeFormDraft, type FormDraft } from '$lib/utils/mode-form-draft';
	import { afterUpdate, onDestroy, onMount, tick } from 'svelte';
	import { goto, replaceState } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { v4 as uuidv4 } from 'uuid';

	import '$lib/components/teams/teams.css';
	import '$lib/components/discuss/discuss.css';
	import './answer.css';
	import { WEBUI_API_BASE_URL } from '$lib/constants';
	import { uploadErrorText, uploadFileReliably } from '$lib/utils/reliable-upload';
	import { isVideoFile, videoContactSheet } from '$lib/utils/video-contact-sheet';
	import MemoryToggle from '$lib/components/discuss/MemoryToggle.svelte';
	import UploadProgress from '$lib/components/common/UploadProgress.svelte';
	import { config, mobile, models, modelsStatus, settings, showSidebar, user } from '$lib/stores';
	import { CONNECTIONS_SETTINGS_HREF, noModelsMessage } from '$lib/utils/no-models';
	import {
		AnswerApiError,
		createAnswer,
		deleteAnswer,
		listAnswerAssistants,
		listAnswers,
		type AnswerDetail,
		type AnswerSummary,
		type LibraryAssistant
	} from '$lib/apis/answers';
	import { discussionSeatModels } from '$lib/utils/discussion-seats';
	import { originLabel, takeHandoff, type HandoffOrigin } from '$lib/utils/handoff';
	import HandoffBack from '$lib/components/common/HandoffBack.svelte';
	import LoadMore from '$lib/components/common/LoadMore.svelte';
	import { appendPage, cursorAfter, mergeHead } from '$lib/utils/paged';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import MenuLines from '$lib/components/icons/MenuLines.svelte';
	import ModeDock from '$lib/components/scifi/ModeDock.svelte';
	import ModeHero from '$lib/components/starcore/ModeHero.svelte';
	import { clearModeDraft, setModeDraft } from '$lib/components/scifi/mode-relay';
	import { warp } from '$lib/components/scifi/scifi';
	import { now, timeAgo } from '$lib/components/teams/clock';
	import { defaultLead, modelById, modelRef } from '$lib/components/discuss/model';
	import { searchTemplates, sourceLabel } from '$lib/apis/assistant-library';
	import AssistantAvatar from './AssistantAvatar.svelte';
	import { pictureState } from '$lib/components/discuss/model';
	import { ACTION_LABEL, deepRowFacts, isLive, QUICK, REACH, statusLabel, type Reach } from './model';

	const LAST_KEY = 'halo.answer.last';
	const settingsKey = (owner: string | undefined) => owner ? LAST_KEY + '.' + encodeURIComponent(owner) : LAST_KEY;

	let question = '';
	let planner = '';
	// 不联网 / 按需联网 / 深度研究 (a subject, researched in rounds; back to the default once sent)
	let reach: Reach = 'auto';
	$: deep = webSearchEnabled && reach === 'deep';
	$: research = reach !== 'off';
	let localInspect = false;
	// the user's Hermes 画像 and saved memories go to the assistant while 设置 → 记忆 is on; off here: not this time
	let useMemory = true;
	let creating = false;
	let origin: HandoffOrigin | null = null;
	// Handed over from a chat: the conversation as background, and the way back.
	let background = '';
	type Attachment = { key: string; name: string; image: boolean; preview?: string; progress: number; id?: string; error?: string };
	const MAX_FILES = 4;
	let attachments: Attachment[] = [];
	let fileInput: HTMLInputElement;
	let preparing = 0;
	$: uploading = preparing > 0 || attachments.some((a) => !a.id && !a.error);
	// A component belongs to one account. An explicit handoff or deep link wins over a saved form.
	let draftOwner = '';
	let draftHydrated = false;
	let submitted = false;
	let alive = true;
	let restored = false;
	const snapshot = (): FormDraft => ({
		question, background, origin,
		files: attachments.filter((a) => a.id).map((a) => ({id:a.id!, name:a.name, type:a.image ? 'image' : 'file'})),
		...(attachments.some(a => a.error && a.id) ? { missingFiles: attachments.filter(a => a.error && a.id).map(a => a.id!) } : {}),
		options: { planner, research, localInspect, chosen, memory: useMemory, ...(reach === 'deep' ? { deep: true } : {}) }
	});
	afterUpdate(() => {
		const draft = snapshot();
		setModeDraft('answer', question, {context:background, from:origin, files:draft.files});
		if (!draftHydrated || !draftOwner || draftOwner !== $user?.id || submitted) return;
		writeFormDraft(draftOwner, 'answer', question || background || draft.files.length ? draft : null);
	});
	let accountDraft: AccountDraft;
	const applyDraft = (d: FormDraft, missing: string[] = d.missingFiles ?? []) => {
		for (const a of attachments) if (a.preview?.startsWith('blob:')) URL.revokeObjectURL(a.preview);
		question = d.question; background = d.background; origin = d.origin;
		attachments = d.files.map((f) => ({key:'saved-' + f.id, name:f.name, image:f.type === 'image', id:f.id, progress:100,
			error:missing.includes(f.id) ? '附件已失效，请移除或补传' : undefined,
			preview:f.type === 'image' && !missing.includes(f.id) ? WEBUI_API_BASE_URL + '/files/' + encodeURIComponent(f.id) + '/content' : undefined}));
		const o = d.options;
		reach = o.deep === true ? 'deep' : o.research === true ? 'auto' : 'off'; localInspect = o.localInspect === true; useMemory = o.memory !== false;
		if (typeof o.planner === 'string' && modelById(choices,o.planner)) planner=o.planner;
		chosen = o.chosen && typeof o.chosen.ref === 'string' ? {ref:o.chosen.ref, name:String(o.chosen.name || '')} : null;
		restored = false;
		void tick().then(() => resize());
	};
	const discardDraft = () => {
		for (const a of attachments) if (a.preview?.startsWith('blob:')) URL.revokeObjectURL(a.preview);
		question = ''; background = ''; origin = null; attachments = []; restored = false;
		writeFormDraft(draftOwner, 'answer', null);
	};

	const attach = async (list: FileList | File[] | null | undefined) => {
		if (creating) return;
		preparing += 1;
		try {
			// A video also brings its frames as one picture, for models that read images.
			const files = (await Promise.all(Array.from(list ?? []).map(async (file) => (isVideoFile(file) ? [file, await videoContactSheet(file)] : [file]))))
				.flat()
				.filter((file): file is File => !!file);
			const room = MAX_FILES - attachments.length;
			if (files.length > room) toast.info(`最多 ${MAX_FILES} 个附件`);
			await Promise.all(
				files.slice(0, Math.max(0, room)).map(async (file) => {
					const image = file.type.startsWith('image/');
					const item: Attachment = {
						key: `${Date.now()}-${Math.random()}`,
						name: file.name,
						image,
						preview: image ? URL.createObjectURL(file) : undefined,
						progress: 0
					};
					attachments = [...attachments, item];
					try {
						const { file: res } = await uploadFileReliably(localStorage.token, file, {
							...(image ? { process: false } : {}),
							onProgress: ({ percent }) => {
								item.progress = percent;
								attachments = attachments;
							}
						});
						if (!res?.id) throw new Error('上传失败');
						item.id = res.id;
					} catch (e: any) {
						item.error = uploadErrorText(e);
					}
					attachments = attachments;
				})
			);
		} catch (e: any) {
			toast.error(uploadErrorText(e));
		} finally {
			preparing -= 1;
		}
	};
	const detach = (key: string) => {
		const item = attachments.find((a) => a.key === key);
		if (item?.preview?.startsWith('blob:')) URL.revokeObjectURL(item.preview);
		attachments = attachments.filter((a) => a.key !== key);
	};
	let composer: HTMLTextAreaElement;

	// the history a page at a time (newest first); the search and the live count come from the server
	const PAGE = 30;
	let items: AnswerSummary[] = [];
	let more = false;
	let loadingMore = false;
	let total: number | null = null;
	let liveTotal = 0;
	let searched = '';
	type Filter = 'all' | 'live' | 'ended' | 'deep';
	let filtered: Filter = 'all';
	let filter: Filter = 'all';
	let searchTimer: ReturnType<typeof setTimeout> | null = null;
	let library: LibraryAssistant[] = [];
	let mayCreate = true;
	// 「管理助手」 opens the assistant manager, which only admins and accounts allowed to manage
	// models can open: anyone else was sent home from there without a word.
	$: mayManageAssistants =
		$user?.role === 'admin' ||
		!!($user?.permissions as { workspace?: { models?: boolean } } | undefined)?.workspace?.models;
	let loaded = false;
	let loadError = '';
	let query = '';
	let pendingDelete: AnswerSummary | null = null;
	let showDelete = false;
	let showAllAssistants = false;
	// 「用于精答」 / a tap on the library: this assistant answers (the dispatcher only decides the rest)
	let chosen: { ref: string; name: string } | null = null;
	let timer: ReturnType<typeof setInterval> | null = null;

	// the dispatcher: any text model the discussion room would seat (not Hermes, not image models)
	$: choices = discussionSeatModels(($models ?? []) as any[], $config?.hermes_agent_model_ids).filter((m: any) => !m?.info?.base_model_id);
	// no model to dispatch with (the list is in and holds none): say what to do, and why 精答 is off
	$: noChoices = ($modelsStatus === 'ready' || ($models ?? []).length > 0) && choices.length === 0;
	$: startReason = noChoices
		? noModelsMessage($user)
		: uploading
			? '附件还在上传'
			: attachments.some((a) => a.error)
				? '有附件没传上去，先移除再开始'
				: !question.trim()
					? '先写下要问的问题'
					: !planner
						? '先选一个调度模型'
						: '';
	$: webSearchEnabled = $config?.features?.enable_web_search !== false;
	$: canLocalInspect = $user?.role === 'admin';
	$: shownAssistants = showAllAssistants ? library : library.slice(0, 10);
	$: shown = items;
	const FILTERS = [
		{ value: 'all', label: '全部' },
		{ value: 'live', label: '进行中' },
		{ value: 'ended', label: '已结束' },
		{ value: 'deep', label: '深度研究' }
	] as const;
	$: liveCount = Math.max(liveTotal, items.filter((d) => isLive(d.status) || d.running).length);
	// answered, the picture still being drawn: the list keeps refreshing until it is in
	$: drawingCount = items.filter((d) => d.status === 'done' && pictureState(d.picture, $now) === 'generating').length;
	const keyOf = (d: AnswerSummary): [number, string] => [d.updated_at, d.id];
	// a filter at once, a search a moment after typing: both on the server (the whole history,
	// not just the pages read)
	$: if (filter !== filtered) {
		filtered = filter;
		load(true);
	}
	$: if (query.trim() !== searched) {
		if (searchTimer) clearTimeout(searchTimer);
		const wanted = query.trim();
		searchTimer = setTimeout(() => {
			searched = wanted;
			load(true);
		}, 300);
	}

	const pickDefaults = () => {
		let saved: any = null;
		try {
			// (the setup was saved without the account before 2026-12-10)
			saved = JSON.parse(localStorage.getItem(settingsKey($user?.id)) || localStorage.getItem(LAST_KEY) || 'null');
		} catch {
			saved = null;
		}
		const strong = defaultLead(choices);
		planner = saved?.planner && modelById(choices, saved.planner) ? saved.planner : strong ? modelRef(strong) : '';
		reach = saved?.research === false ? 'off' : 'auto';
		useMemory = saved?.memory !== false;
		const incoming = takeHandoff(typeof sessionStorage === 'undefined' ? null : sessionStorage, 'answer', { ownerId: $user?.id ?? '' });
		if (incoming) {
			question = incoming.text;
			background = incoming.context;
			origin = incoming.from;
			attachments = incoming.files.slice(0, MAX_FILES).map((f) => ({
				key: `handoff-${f.id}`,
				name: f.name,
				image: f.type === 'image',
				preview: f.type === 'image' ? `${WEBUI_API_BASE_URL}/files/${f.id}/content` : undefined,
				progress: 100,
				id: f.id
			}));
		}
		const params = new URLSearchParams(window.location.search);
		const q = params.get('q');
		if (q && !question) question = q.slice(0, 8000);
		const picked = (params.get('assistant') || '').trim();
		if (/^(model|builtin):/.test(picked)) {
			chosen = { ref: picked, name: library.find((a) => a.ref === picked)?.name ?? '' };
			nameChosen();
		}
		if (params.has('q') || params.has('assistant')) {
			try {
				replaceState('/answer', {});
			} catch {
				// before the router is ready: harmless, the parameter is only read here
			}
		}
		draftOwner = $user?.id || '';
		const d = readFormDraft(draftOwner, 'answer');
		if (d && !incoming && !params.has('q') && !params.has('models') && !params.has('assistant') && !params.has('repeat')) {
			applyDraft(d);
			restored = true;
		}
		draftHydrated = true;
		tick().then(resize);
	};
	let defaultsPicked = false;
	$: if (!defaultsPicked && choices.length) {
		defaultsPicked = true;
		pickDefaults();
	}

	const nameChosen = async () => {
		if (!chosen || chosen.name) return;
		const ref = chosen.ref;
		let name = library.find((a) => a.ref === ref)?.name ?? '';
		if (!name && ref.startsWith('builtin:')) {
			try {
				name = (await searchTemplates(localStorage.token, { refs: [ref] }))[0]?.name ?? '';
			} catch {
				name = '';
			}
		}
		if (chosen?.ref === ref) chosen = { ref, name: name || ref };
	};
	const choose = (a: LibraryAssistant) => {
		chosen = chosen?.ref === a.ref ? null : { ref: a.ref, name: a.name };
	};

	const resize = () => {
		if (!composer) return;
		composer.style.height = 'auto';
		composer.style.height = `${Math.min(composer.scrollHeight, 320)}px`;
	};

	// One key per question as sent: a retry after a lost response gets the same run back.
	let attempt: { payload: string; key: string } | null = null;
	const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	const start = async () => {
		if (creating || uploading || attachments.some((a) => a.error) || !question.trim() || !planner) return;
		creating = true;
		const sentDraft = JSON.stringify(snapshot());
		const sendingToken = localStorage.token;
		const form = {
			question: question.trim(),
			files: attachments.filter((a) => a.id).map((a) => a.id!),
			planner,
			research: webSearchEnabled && research,
			...(deep ? { deep: true } : {}),
			...($settings?.memory && !useMemory && !deep ? { memory: false } : {}),
			...(canLocalInspect && localInspect && !deep ? { local_inspect: true } : {}),
			assistant: chosen?.ref ?? null,
			context: background ? { text: background, title: origin?.title ?? '', chat_id: origin?.kind === 'chat' ? origin.id : null } : null
		};
		const payload = JSON.stringify(form);
		if (attempt?.payload !== payload) attempt = { payload, key: uuidv4() };
		try {
			const key = attempt.key;
			const send = async (tries: number): Promise<AnswerDetail> => {
				if (!alive || draftOwner !== ($user?.id || '')) throw new Error('页面已关闭');
				try {
					return await createAnswer(sendingToken, { ...form, client_key: key });
				} catch (e: any) {
					if (e instanceof AnswerApiError || tries >= 2) throw e;
					await sleep(1500 * (tries + 1));
					return send(tries + 1);
				}
			};
			const res = await send(0);
			if (!alive || draftOwner !== ($user?.id || '')) {
				const retained = readFormDraft(draftOwner, 'answer');
				if (retained && JSON.stringify(retained) === sentDraft) writeFormDraft(draftOwner,'answer',null);
				return;
			}
			attempt = null;
			const changed = JSON.stringify(snapshot()) !== sentDraft;
			// one subject at a time: what is asked next is an ordinary question again
			if (changed) { if (form.deep) reach = 'auto'; toast.info('上一条已开始，当前编辑保留在草稿中，可在历史记录中打开结果'); return; }
			if (res.deduplicated) toast.info('这个问题刚刚已经在答了，直接打开它');
			try {
				localStorage.setItem(settingsKey(draftOwner), JSON.stringify({ planner, research, ...(useMemory ? {} : { memory: false }) }));
			} catch {
				// storage unavailable: defaults next time
			}
			void accountDraft?.clearSubmitted(sentDraft);
			submitted = true; writeFormDraft(draftOwner, 'answer', null);
			await goto(`/answer/${res.id}`);
		} catch (e: any) {
			if (!alive || draftOwner !== ($user?.id || '')) return;
			toast.error(e instanceof AnswerApiError ? e.message || '没能开始' : '网络不稳，没能开始；再点一次不会重复创建');
		} finally {
			creating = false;
		}
	};

	const useQuick = async (q: (typeof QUICK)[number]) => {
		question = q.text;
		await tick();
		resize();
		composer?.focus();
	};

	// the first page: afresh (a new search), or folded into the pages already read (a live refresh)
	const wantedBy = (f: Filter) => (f === 'all' ? {} : f === 'deep' ? { deep: true } : { status: f });
	const load = async (afresh = false) => {
		const q = searched;
		const f = filtered;
		try {
			const fresh = afresh || !loaded;
			const page = await listAnswers(localStorage.token, {
				limit: PAGE,
				q,
				...wantedBy(f),
				...(fresh ? {} : { count: false })
			});
			if (q !== searched || f !== filtered) return; // a newer one went out meanwhile
			if (fresh) {
				items = page.items;
				more = !!page.next;
			} else {
				({ items, more } = mergeHead(items, page.items, !!page.next, more, (d) => d.id, keyOf));
			}
			if (page.total !== null) total = page.total;
			liveTotal = page.live ?? 0;
			loadError = '';
		} catch (e: any) {
			loadError = e?.message || '加载失败';
		} finally {
			loaded = true;
		}
	};
	const loadMore = async () => {
		const last = items[items.length - 1];
		if (loadingMore || !more || !last) return;
		loadingMore = true;
		const q = searched;
		const f = filtered;
		try {
			const page = await listAnswers(localStorage.token, {
				limit: PAGE,
				q,
				...wantedBy(f),
				before: cursorAfter(keyOf(last))
			});
			if (q !== searched || f !== filtered) return;
			items = appendPage(items, page.items, (d) => d.id);
			more = !!page.next;
		} catch (e: any) {
			toast.error(e?.message || '加载失败');
		} finally {
			loadingMore = false;
		}
	};
	const loadLibrary = async () => {
		try {
			const res = await listAnswerAssistants(localStorage.token);
			library = res.assistants;
			mayCreate = res.may_create;
			if (chosen && !chosen.name) nameChosen();
		} catch {
			// the strip is a hint; the desk works without it
		}
	};

	const askDelete = (d: AnswerSummary) => {
		pendingDelete = d;
		showDelete = true;
	};
	const confirmDelete = async () => {
		const d = pendingDelete;
		pendingDelete = null;
		if (!d) return;
		try {
			await deleteAnswer(localStorage.token, d.id);
			items = items.filter((x) => x.id !== d.id);
			if (total !== null) total = Math.max(0, total - 1);
			toast.success('已删除');
		} catch (e: any) {
			toast.error(e?.message || '删除失败');
		}
	};

	onMount(() => {
		warp(520);
		load();
		loadLibrary();
		// while anything is being answered, the first page again (never every page read)
		timer = setInterval(() => {
			if (!document.hidden && (liveCount > 0 || drawingCount > 0)) load();
		}, 4000);
		tick().then(resize);
	});
	onDestroy(() => {
		alive = false;
		if (timer) clearInterval(timer);
		if (searchTimer) clearTimeout(searchTimer);
		for (const a of attachments) if (a.preview?.startsWith('blob:')) URL.revokeObjectURL(a.preview);
		clearModeDraft('answer');
	});
</script>

<div class="tm-ambient relative flex h-screen max-h-[100dvh] w-full flex-col" data-teams-ui data-discuss-ui data-answer-ui data-answer-home data-sc-kind="answer">
	<nav class="halo-mode-nav flex flex-nowrap items-center gap-2 px-3 py-2">
		<div class="{$mobile ? '' : 'hidden'} flex flex-none items-center">
			<button class="rounded-xl p-1.5 hover:bg-gray-100 dark:hover:bg-gray-850" on:click={() => showSidebar.set(!$showSidebar)} aria-label="切换侧栏"
				><MenuLines /></button
			>
		</div>
		<h1 class="sr-only">精答</h1>
		<ModeDock current="answer" />
		{#if origin}
			<HandoffBack {origin} />
		{/if}
	</nav>

	<div class="tm-scroll flex-1 overflow-y-auto px-4 pb-16">
		<div class="mx-auto flex max-w-5xl flex-col pt-3 sm:pt-7">
			<ModeHero
				mode="answer"
				kind="answer"
				code="Halo Precision"
				tagline="按问题挑助手"
				title="每个问题，交给最合适的助手"
				flowLabel="精答怎么答"
				steps={['读你的助手库', '选用 · 升级 · 新建', '按需联网查资料', '作答，成为一个对话']}
				description="优先复用或升级已有专家助手，缺位时自动新建；答完即沉淀为普通对话，支持持续追问。"
				stats={[
					{ key: 'library', label: '助手库', value: String(library.length), num: true },
					{ key: 'answers', label: '精答记录', value: String(total ?? items.length), num: true },
					{ key: 'live', label: '进行中', value: String(liveCount), num: true, ...(liveCount ? { lamp: 'moving' } : {}) }
				]}
			/>

			{#if restored && (question || background || attachments.length)}
				<div class="mb-2 flex flex-wrap items-center gap-2 px-1 text-xs text-gray-500 dark:text-gray-400" role="status" data-mode-draft-restored>
					<span>已恢复这个标签页里没发出的草稿</span>
					<button type="button" class="dc-chip" disabled={creating} on:click={discardDraft}>丢弃草稿</button>
				</div>
			{/if}
			<form
				class="tm-rise composer tm-card relative flex flex-col"
				style="--i:1"
				on:submit|preventDefault={start}
				on:dragover|preventDefault
				on:drop|preventDefault={(e) => attach(e.dataTransfer?.files)}
				data-answer-composer
				data-scifi-conduit
			>
				<label for="answer-question" class="sr-only">{deep ? '要研究的主题' : '要问的问题'}</label>
				<textarea
					id="answer-question"
					bind:this={composer}
					bind:value={question}
					rows="3"
					maxlength="8000"
					class="tm-scroll w-full resize-none bg-transparent px-5 pt-4 pb-2 text-[15px] leading-relaxed text-gray-900 outline-none placeholder:text-gray-400 dark:text-gray-100 dark:placeholder:text-gray-500"
					placeholder={deep
						? '给一个主题，比如：家用储能电池现在值不值得装？我在杭州，家里有光伏'
						: '问任何问题，比如：租房合同里这条押金条款对我有什么风险？'}
					on:input={resize}
					on:paste={(e) => {
						if (e.clipboardData?.files.length) {
							e.preventDefault();
							attach(e.clipboardData.files);
						}
					}}
					on:keydown={(e) => {
						if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
							e.preventDefault();
							start();
						}
					}}
					data-answer-input
				/>
				{#if attachments.length}
					<ul class="flex flex-wrap items-center gap-2 px-4 pb-2" aria-label="附件" data-answer-attachments>
						{#each attachments as a (a.key)}
							<li class="relative" data-attachment-state={a.error ? 'failed' : a.id ? 'ready' : 'uploading'}>
								{#if a.image}
									<div class="relative size-12 overflow-hidden rounded-xl ring-1 ring-gray-200/70 dark:ring-white/10">
										<img src={a.preview} alt={a.name} class="size-full object-cover" />
										{#if !a.id && !a.error}
											<UploadProgress progress={a.progress} ringClassName="size-8" className="absolute inset-0 bg-black/50 text-white" />
										{/if}
									</div>
								{:else}
									<span class="dc-chip max-w-[14rem] !pr-6">
										{#if !a.id && !a.error}
											<UploadProgress progress={a.progress} ringClassName="size-4" showPercent={false} />
										{/if}
										<span class="truncate" title={a.name}>{a.name}</span>
										{#if !a.id && !a.error}<span class="tm-num shrink-0 text-gray-400">{a.progress < 100 ? `${a.progress}%` : '处理中'}</span>{/if}
									</span>
								{/if}
								{#if a.error}
									<!-- the whole reason is a tap away on a touch screen (no hover title there) -->
									<button
										type="button"
										class="absolute inset-x-0 -bottom-4 truncate text-left text-2xs text-red-600 dark:text-red-500"
										title={a.error}
										on:click={() => toast.error(a.error)}>{a.error}</button
									>
								{/if}
								<button
									type="button"
									class="halo-tap-target absolute -top-1.5 -right-1.5 grid size-4 place-items-center rounded-full bg-gray-900 text-2xs text-white ring-2 ring-white dark:bg-gray-100 dark:text-gray-900 dark:ring-gray-900"
									aria-label="去掉 {a.name}"
									on:click={() => detach(a.key)}>×</button
								>
							</li>
						{/each}
					</ul>
				{/if}

				{#if background}
					<div class="px-4 pb-2" data-answer-context>
						<span class="dc-chip relative max-w-full !pr-6" title={background.slice(0, 600)}>
							<svg
								class="size-3.5 shrink-0"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg
							>
							<span class="truncate">带上{origin ? originLabel(origin) : '之前的对话'}作背景</span>
							<span class="tm-num shrink-0 text-gray-400">{background.length} 字</span>
							<button
								type="button"
								class="halo-tap-target absolute right-1 top-1/2 grid size-4 -translate-y-1/2 place-items-center rounded-full text-gray-400 hover:bg-gray-500/15 hover:text-gray-700 dark:hover:text-gray-200"
								aria-label="不带对话背景"
								on:click={() => (background = '')}
								data-answer-context-remove>×</button
							>
						</span>
					</div>
				{/if}
				<div class="flex flex-wrap items-center gap-2 border-t border-gray-100 px-4 pt-3 pb-3 dark:border-gray-800/70">
					<input
						bind:this={fileInput}
						type="file"
						multiple
						class="hidden"
						disabled={creating}
						on:change={(e) => {
							attach(e.currentTarget.files);
							e.currentTarget.value = '';
						}}
						data-answer-file-input
					/>
					<button
						type="button"
						class="dc-chip"
						disabled={creating || attachments.length >= MAX_FILES}
						title="附带文件或图片，也可以粘贴或拖进来（最多 4 个）"
						on:click={() => fileInput?.click()}
						data-answer-attach
						><svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
							><path
								d="M10.5 4.5 5.4 9.6a1.6 1.6 0 0 0 2.3 2.3l5.2-5.2a3 3 0 0 0-4.3-4.3L3.4 7.6a4.4 4.4 0 0 0 6.2 6.2l4-4"
								stroke="currentColor"
								stroke-width="1.3"
								stroke-linecap="round"
								stroke-linejoin="round"
							/></svg
						>附件{attachments.length ? ` ${attachments.length}/${MAX_FILES}` : ''}</button
					>
					<label class="dc-chip !py-1 !pr-1.5" title="由谁读助手库、挑选或编写助手" data-answer-planner>
						<span>调度</span>
						<select bind:value={planner} class="dc-select max-w-[9rem] truncate">
							{#each choices as m (m.id)}
								<option value={modelRef(m)}>{m.name ?? m.id}</option>
							{/each}
						</select>
					</label>
					{#if chosen}
						<span class="dc-chip !py-1 !pr-1" data-on="true" title="这位助手来回答；需要时调度会先给它升级" data-answer-chosen={chosen.ref}>
							<span>指定助手</span>
							<b class="max-w-[8rem] truncate font-medium text-gray-800 dark:text-gray-100">{chosen.name || '…'}</b>
							<button
								type="button"
								class="grid size-5 place-items-center rounded-full hover:bg-gray-500/10"
								aria-label="不指定助手"
								on:click={() => (chosen = null)}
								data-answer-chosen-remove>×</button
							>
						</span>
					{/if}
					{#if webSearchEnabled}
						<div class="tm-segment ad-reach" role="radiogroup" aria-label="要不要联网" data-answer-reach={reach}>
							{#each REACH as r}
								<button
									type="button"
									role="radio"
									aria-checked={reach === r.value}
									title={r.hint}
									disabled={creating}
									on:click={() => (reach = r.value)}
									data-ad-reach={r.value}>{r.label}</button
								>
							{/each}
						</div>
					{/if}
					{#if $settings?.memory && !deep}
						<MemoryToggle bind:on={useMemory} readers="回答的助手" />
					{/if}
					{#if canLocalInspect && !deep}
						<button
							type="button"
							class="dc-chip"
							aria-pressed={localInspect}
							title="仅管理员：开始前由 Hermes 只读查看本机相关文件/配置，脱敏后提供给作答助手（不写记忆、不改文件）"
							on:click={() => (localInspect = !localInspect)}
							data-answer-local-inspect-toggle
						>
							<svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
								><rect x="2.2" y="2.8" width="11.6" height="10.4" rx="2" stroke="currentColor" stroke-width="1.3" /><path
									d="m5 6.3 2 1.7-2 1.7M8.5 9.7h2.5"
									stroke="currentColor"
									stroke-width="1.2"
									stroke-linecap="round"
									stroke-linejoin="round"
								/></svg
							>
							本机取证
						</button>
					{/if}
					{#if question.trim() && !creating}
						<button
							type="button"
							class="dc-chip"
							on:click={() => {
								question = '';
								tick().then(() => {
									resize();
									composer?.focus();
								});
							}}>清空</button
						>
					{/if}
					<div class="ml-auto flex items-center gap-2">
						<SubmitShortcutHint />
						<button
							type="submit"
							class="tm-btn-primary"
							disabled={creating || uploading || attachments.some((a) => a.error) || !question.trim() || !planner}
							title={creating ? undefined : startReason || undefined}
							data-answer-start
						>
							{#if creating}
								<span class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" aria-hidden="true" />开始中…
							{:else}
								{deep ? '深度研究' : '精答'}
								<svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
									><path d="M3 8h9.5M8.5 4l4 4-4 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg
								>
							{/if}
						</button>
					</div>
				</div>
			</form>
			{#if deep}
				<p class="mt-2 px-1 text-xs leading-relaxed text-gray-600 dark:text-gray-300" role="status" data-answer-deep-hint>
					先把主题拆成几个小问题给你改，你确认后才开始搜。比普通精答慢，也更费搜索和模型额度；发出后会自动回到「按需联网」。
				</p>
			{/if}
			{#if noChoices}
				<p
					class="mt-2 rounded-xl border border-amber-500/25 bg-amber-500/[0.07] px-3.5 py-2 text-xs leading-5 text-amber-900 dark:text-amber-100"
					role="status"
					data-answer-no-models
				>
					{noModelsMessage($user)}{#if $user?.role === 'admin'}<a
							href={CONNECTIONS_SETTINGS_HREF}
							class="ml-1.5 font-medium underline underline-offset-2">去添加</a
						>{/if}
				</p>
			{/if}
			{#if draftHydrated}
				<AccountDraft bind:this={accountDraft} mode="answer" {snapshot} restore={applyDraft}
					hasContent={!!(question || background || attachments.length)}
					blocked={creating || uploading || attachments.some(a => !!a.error)} />
			{/if}
			<p
				class="mt-2 px-1 text-2xs leading-relaxed text-gray-500 dark:text-gray-500"
				title={mayCreate
					? '新建和升级的助手会保存到侧栏「助手」里（标签「精答」）；新建的默认不出现在模型菜单，讨论台、协作台也能自动选到它。每次升级都留版本，可以撤销。'
					: ''}
			>
				{mayCreate
					? '新建/升级的助手会自动归档并保留版本（讨论台与协作台可复用）；点击下方助手可直接指定。'
					: '你没有新建助手的权限：无合适助手时会临时组合专家作答（不保存）。'}
			</p>

			<section class="tm-rise mt-5" style="--i:2" aria-label="助手库" data-answer-library>
				<div class="mb-2 flex items-center gap-2">
					<span class="tm-eyebrow">助手库</span>
					<span class="tm-num text-2xs text-gray-500">{library.length}</span>
					{#if library.length && !chosen}
						<span class="hidden text-2xs text-gray-500 sm:inline">· 点选可指定作答助手</span>
					{/if}
					{#if mayManageAssistants}
						<a href="/workspace/models" class="ml-auto text-2xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-200">管理助手 →</a>
					{/if}
				</div>
				{#if library.length}
					<div class="flex flex-wrap gap-1.5">
						{#each shownAssistants as a (a.id)}
							<button
								type="button"
								class="ad-lib-chip"
								aria-pressed={chosen?.ref === a.ref}
								title="{a.name}{a.description ? `：${a.description}` : ''} · {a.baseName}{a.hidden ? ' · 不在模型菜单' : ''}（点一下指定由它回答）"
								on:click={() => choose(a)}
								data-answer-library-item={a.id}
							>
								<AssistantAvatar id={a.id} name={a.name} emoji={a.emoji} size={20} />
								<span class="truncate text-gray-800 dark:text-gray-100">{a.name}</span>
								{#if a.source && a.source !== 'manual'}<span class="shrink-0 text-2xs text-gray-500">{sourceLabel(a.source)}</span>{/if}
							</button>
						{/each}
						{#if library.length > 10}
							<button type="button" class="dc-chip" on:click={() => (showAllAssistants = !showAllAssistants)}
								>{showAllAssistants ? '收起' : `全部 ${library.length} 位`}</button
							>
						{/if}
					</div>
				{:else}
					<p class="text-xs leading-relaxed text-gray-500 dark:text-gray-500">
						{mayCreate
							? '还没有助手。第一次提问时，会按问题的类型新建一位专家助手，以后同类问题都交给它。'
							: '还没有助手。提问时会临时组合专家来回答，不会保存成助手。'}
					</p>
				{/if}
			</section>

			<section class="tm-rise mt-6" style="--i:3" aria-label="试一试">
				<div class="mb-2"><span class="tm-eyebrow">试一试</span></div>
				<ul class="grid grid-cols-2 gap-2 sm:grid-cols-4">
					{#each QUICK as q}
						<li>
							<button
								type="button"
								class="tm-card-quiet tm-hover flex h-full w-full flex-col items-start gap-1 px-3 py-2.5 text-left"
								on:click={() => useQuick(q)}
								title={q.text}
							>
								<span class="text-xsm font-medium text-gray-900 dark:text-gray-100">{q.title}</span>
								<span class="text-[11.5px] text-gray-500 dark:text-gray-400">{q.hint}</span>
							</button>
						</li>
					{/each}
				</ul>
			</section>

			<section class="tm-rise mt-8" style="--i:4" aria-label="我的精答">
				<div class="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2">
					<h3 class="tm-display text-base font-semibold text-gray-900 dark:text-gray-50">我的精答</h3>
					<span class="tm-num text-xs text-gray-500">{total ?? items.length}</span>
					<label class="halo-wb-search ml-auto w-full sm:w-56">
						<svg class="size-3.5 shrink-0 text-gray-400" viewBox="0 0 16 16" fill="none" aria-hidden="true"
							><circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.5" /><path
								d="m10.5 10.5 3 3"
								stroke="currentColor"
								stroke-width="1.5"
								stroke-linecap="round"
							/></svg
						>
						<input
							type="search"
							bind:value={query}
							placeholder="搜索问题或助手"
							class="w-full min-w-0 bg-transparent text-xs outline-none placeholder:text-gray-400"
						/>
					</label>
				</div>
				<div class="tm-scroll tm-fade-x mb-3 overflow-x-auto pb-1">
					<div class="tm-segment" role="tablist" aria-label="按状态筛选">
						{#each FILTERS as f}
							<button
								type="button"
								role="tab"
								aria-selected={filter === f.value}
								class="whitespace-nowrap"
								on:click={() => (filter = f.value)}
								data-answer-filter={f.value}
								>{f.label}{#if f.value === 'live' && liveCount}<span class="tm-num ml-1 opacity-60">{liveCount}</span>{/if}</button
							>
						{/each}
					</div>
				</div>

				{#if !loaded}
					<div class="flex flex-col gap-2">
						{#each [0, 1, 2] as i}
							<div class="tm-card h-[4.5rem] animate-pulse opacity-60" style="animation-delay: {i * 120}ms" />
						{/each}
					</div>
				{:else if loadError}
					<p class="text-sm text-red-600 dark:text-red-300">{loadError}</p>
				{:else if !shown.length}
					<div class="flex flex-col items-center gap-2 py-12 text-center text-sm text-gray-500 dark:text-gray-500">
						{searched || filtered !== 'all' ? '没有符合条件的精答' : '还没有精答。写下一个问题试试。'}
					</div>
				{:else}
					<ul class="flex flex-col gap-2" data-answer-list>
						{#each shown as d (d.id)}
							{@const live = isLive(d.status) || d.running}
							{@const drawing = !live && d.status === 'done' && pictureState(d.picture, $now) === 'generating'}
							<li class="sc-row group tm-card tm-hover relative px-4 py-3 {live ? 'sc-row-live' : ''}" data-answer-row={d.id}>
								{#if live}<span class="sc-edge" aria-hidden="true"><i /></span>{/if}
								<AssistantAvatar
									id={d.assistant?.id ?? ''}
									name={d.assistant?.name ?? '精答'}
									emoji={d.assistant?.emoji || (d.assistant ? '' : '✦')}
									size={26}
									state={live ? 'streaming' : 'idle'}
								/>
								<a href="/answer/{d.id}" class="min-w-0 flex-1 after:absolute after:inset-0" data-sveltekit-preload-data="off">
									<div class="truncate text-[14px] font-medium text-gray-900 dark:text-gray-100">{d.title}</div>
									<div class="mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400">{d.preview || d.question}</div>
									<div class="sc-row-meta mt-1 flex min-w-0 items-center gap-1.5">
										{#if d.deep}
											<span class="ad-badge shrink-0" style="--ad-tone: var(--tm-accent)" data-answer-row-deep>深度研究</span>
											{#if deepRowFacts(d.deep)}<span class="truncate">{deepRowFacts(d.deep)}</span><span aria-hidden="true">·</span>{/if}
										{:else if d.assistant}
											<span class="truncate">{ACTION_LABEL[d.assistant.action] ?? ''} · {d.assistant.name}</span>
											<span aria-hidden="true">·</span>
										{/if}
										{#if d.research && !d.deep}<span>联网</span><span aria-hidden="true">·</span>{/if}
										<span class="shrink-0">{timeAgo(d.updated_at, $now)}</span>
									</div>
								</a>
								<span class="sc-row-end">
								<span
									class="relative shrink-0 rounded-full px-2 py-0.5 text-2xs {live || drawing
										? 'sc-lit-badge'
										: d.status === 'confirming'
											? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
										: d.status === 'error'
											? 'bg-red-500/10 text-red-600 dark:text-red-300'
											: 'bg-gray-500/10 text-gray-500 dark:text-gray-400'}"
									data-answer-row-status={drawing ? 'drawing' : d.status}>{drawing ? '配图中' : d.running && d.status === 'done' ? '补查中' : statusLabel(d.status, d.deep)}</span
								>
								<button
									type="button"
									class="sc-row-act relative shrink-0 rounded-lg p-1.5 text-gray-400 hover:bg-red-500/10 hover:text-red-600"
									aria-label="删除「{d.title}」"
									on:click={() => askDelete(d)}
									><svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
										><path
											d="M3 4.5h10M6.5 4.5V3h3v1.5M5 4.5l.5 8.5h5l.5-8.5"
											stroke="currentColor"
											stroke-width="1.3"
											stroke-linecap="round"
											stroke-linejoin="round"
										/></svg
									></button
								>
								</span>
							</li>
						{/each}
					</ul>
					<LoadMore {more} loading={loadingMore} onMore={loadMore} {total} shown={items.length} />
				{/if}
			</section>
		</div>
	</div>
</div>

<ConfirmDialog
	bind:show={showDelete}
	title="删除这条精答？"
	message={`「${pendingDelete?.title ?? ''}」和之后在对话里的追问都会删除（它也是一个对话，会一起从侧栏消失）。用到的助手不受影响。`}
	confirmLabel="删除"
	on:confirm={confirmDelete}
/>

<style>
	.composer {
		border-radius: 1.4rem;
		transition:
			box-shadow 0.3s var(--tm-ease),
			border-color 0.3s ease;
	}
	.composer:focus-within {
		border-color: hsl(var(--tm-accent) / 0.45);
		box-shadow:
			0 0 0 4px hsl(var(--tm-accent) / 0.1),
			var(--tm-shadow-lift);
	}
</style>
