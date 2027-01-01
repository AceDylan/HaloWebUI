<script lang="ts">
	import AccountDraft from '$lib/components/common/AccountDraft.svelte';
	import SubmitShortcutHint from '$lib/components/common/SubmitShortcutHint.svelte';
	import { readFormDraft, writeFormDraft, takeRepeatSeats, type FormDraft } from '$lib/utils/mode-form-draft';
	import { afterUpdate, onDestroy, onMount, tick } from 'svelte';
	import { goto, replaceState } from '$app/navigation';
	import { toast } from 'svelte-sonner';

	import '$lib/components/teams/teams.css';
	import './discuss.css';
	import { config, mobile, models, modelsStatus, settings, showSidebar, user } from '$lib/stores';
	import { CONNECTIONS_SETTINGS_HREF, noModelsMessage } from '$lib/utils/no-models';
	import {
		createDiscussion,
		DiscussApiError,
		deleteDiscussion,
		listDiscussions,
		type Discussion,
		type DiscussMode,
		type DiscussionSummary
	} from '$lib/apis/discussions';
	import { listLibrary, searchTemplates, type LibraryEntry } from '$lib/apis/assistant-library';
	import { v4 as uuidv4 } from 'uuid';
	import { discussionSeatModels } from '$lib/utils/discussion-seats';
	import { originLabel, takeHandoff, type HandoffOrigin } from '$lib/utils/handoff';
	import { WEBUI_API_BASE_URL } from '$lib/constants';
	import HandoffBack from '$lib/components/common/HandoffBack.svelte';
	import LoadMore from '$lib/components/common/LoadMore.svelte';
	import { appendPage, cursorAfter, mergeHead } from '$lib/utils/paged';
	import { uploadErrorText, uploadFileReliably } from '$lib/utils/reliable-upload';
	import { isVideoFile, videoContactSheet } from '$lib/utils/video-contact-sheet';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import UploadProgress from '$lib/components/common/UploadProgress.svelte';
	import MenuLines from '$lib/components/icons/MenuLines.svelte';
	import ModeDock from '$lib/components/scifi/ModeDock.svelte';
	import ModeHero from '$lib/components/starcore/ModeHero.svelte';
	import { clearModeDraft, setModeDraft } from '$lib/components/scifi/mode-relay';
	import { warp } from '$lib/components/scifi/scifi';
	import { now, timeAgo } from '$lib/components/teams/clock';
	import { playOn } from '$lib/components/orbit/on';
	import { BLIND_MODES } from './blind-table';
	import MemoryToggle from './MemoryToggle.svelte';
	import SeatAvatar from './SeatAvatar.svelte';
	import LookBack from './LookBack.svelte';
	import SeatPicker from './SeatPicker.svelte';
	import {
		defaultLead,
		isLive,
		MAX_ROUNDS,
		MAX_SEATS,
		MIN_SEATS,
		MODES,
		modeSpec,
		modelById,
		modelRef,
		pictureState,
		seatHue,
		STATUS_LABEL,
		type SeatDraft
	} from './model';

	const LAST_KEY = 'halo.discuss.last';
	const settingsKey = (owner: string | undefined) => owner ? LAST_KEY + '.' + encodeURIComponent(owner) : LAST_KEY;

	let question = '';
	let mode: DiscussMode = 'roundtable';
	let seats: SeatDraft[] = [];
	let rounds = 2;
	let moderator = '';
	// 联网查资料: on unless the user turned it off
	let research = true;
	// the user's Hermes 画像 and saved memories go to the table while 设置 → 记忆 is on; off here: not this time
	let useMemory = true;
	let localInspect = false;
	// 主持人安排 (the default): the moderator reads the question and chooses the format, the rounds,
	// the seats and their roles; off, the user sets the table
	let smart = true;
	// 自动匹配助手: each question gets each seat a fitting assistant (on by default)
	let autoMatch = true;
	// 蒙眼挑: who wrote which answer stays covered until one is picked (各自回答 / 独立评审)
	let blind = false;
	$: mayBlind = $playOn && !smart && BLIND_MODES.includes(mode);
	let library: LibraryEntry[] = [];
	let creating = false;
	// Handed over from a chat (its model menu, its + menu, a reply): the conversation as background
	// for every seat, and the way back.
	let background = '';
	let origin: HandoffOrigin | null = null;
	// Files for the question: images (for the models that read images) and documents (their text
	// goes to every seat). Uploaded as soon as they are picked, with a progress ring.
	type Attachment = { key: string; name: string; image: boolean; preview?: string; progress: number; id?: string; error?: string; source?: File };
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
		options: { mode, seats, rounds, moderator, research, localInspect, autoMatch, smart, memory: useMemory, ...(blind ? { blind } : {}) }
	});
	afterUpdate(() => {
		const draft = snapshot();
		setModeDraft('discuss', question, {context:background, from:origin, files:draft.files});
		if (!draftHydrated || !draftOwner || draftOwner !== $user?.id || submitted) return;
		writeFormDraft(draftOwner, 'discuss', question || background || draft.files.length ? draft : null);
	});
	let accountDraft: AccountDraft;
	const applyDraft = (d: FormDraft, missing: string[] = d.missingFiles ?? []) => {
		for (const a of attachments) if (a.preview?.startsWith('blob:')) URL.revokeObjectURL(a.preview);
		question = d.question; background = d.background; origin = d.origin;
		attachments = d.files.map((f) => ({key:'saved-' + f.id, name:f.name, image:f.type === 'image', id:f.id, progress:100,
			error:missing.includes(f.id) ? '附件已失效，请移除或补传' : undefined,
			preview:f.type === 'image' && !missing.includes(f.id) ? WEBUI_API_BASE_URL + '/files/' + encodeURIComponent(f.id) + '/content' : undefined}));
		const o = d.options;
		research = o.research !== false; localInspect = o.localInspect === true; useMemory = o.memory !== false;
		if (o.mode && MODES.some((m) => m.value === o.mode)) mode = o.mode;
		if (Array.isArray(o.seats)) seats = o.seats.filter((a) => a && modelById(choices,a.model)).slice(0,MAX_SEATS);
		if (o.moderator && modelById(choices,o.moderator)) moderator = o.moderator;
		if (typeof o.rounds === 'number' && Number.isInteger(o.rounds)) rounds = Math.max(1,Math.min(MAX_ROUNDS,o.rounds));
		smart = o.smart === true; autoMatch = o.autoMatch !== false; blind = o.blind === true;
		restored = false;
		void tick().then(() => resize());
	};
	const discardDraft = () => {
		for (const a of attachments) if (a.preview?.startsWith('blob:')) URL.revokeObjectURL(a.preview);
		question = ''; background = ''; origin = null; attachments = []; restored = false;
		writeFormDraft(draftOwner, 'discuss', null);
	};

	const upload = async (item: Attachment, file: File) => {
		item.error = undefined; item.progress = 0; attachments = attachments;
		try {
			const { file: result } = await uploadFileReliably(localStorage.token, file, {
				...(item.image ? { process: false } : {}),
				onProgress: ({percent}) => { item.progress = percent; attachments = attachments; }
			});
			if (!result?.id) throw new Error('上传失败');
			item.id = result.id; item.source = undefined;
		} catch (e) { item.error = uploadErrorText(e); }
		attachments = attachments;
	};
	const attach = async (list: FileList | File[] | null | undefined) => {
		if (creating) return;
		preparing += 1;
		try {
			const files = (await Promise.all(Array.from(list ?? []).map(async (f) =>
				isVideoFile(f) ? [f, await videoContactSheet(f)] : [f]))).flat().filter((f): f is File => !!f);
			const room = Math.max(0, MAX_FILES - attachments.length);
			if (files.length > room) toast.info(`最多 ${MAX_FILES} 个附件`);
			await Promise.all(files.slice(0,room).map((file) => {
				const image=file.type.startsWith('image/');
				const item: Attachment = {key:uuidv4(), name:file.name, source:file, image,
					preview:image ? URL.createObjectURL(file) : undefined, progress:0};
				attachments = [...attachments, item]; return upload(item,file);
			}));
		} catch(e) { toast.error(uploadErrorText(e)); }
		finally { preparing -= 1; }
	};
	const detach = (key: string) => {
		const item = attachments.find((a) => a.key === key);
		if (item?.preview?.startsWith('blob:')) URL.revokeObjectURL(item.preview);
		attachments = attachments.filter((a) => a.key !== key);
	};
	let composer: HTMLTextAreaElement;

	// the history a page at a time (newest first); filter, search and the live count on the server
	const PAGE = 30;
	let items: DiscussionSummary[] = [];
	let more = false;
	let loadingMore = false;
	let total: number | null = null;
	let liveTotal = 0;
	let searched = '';
	let filtered: 'all' | 'live' | 'ended' = 'all';
	let searchTimer: ReturnType<typeof setTimeout> | null = null;
	let loaded = false;
	let loadError = '';
	let filter: 'all' | 'live' | 'ended' = 'all';
	let query = '';
	let pendingDelete: DiscussionSummary | null = null;
	let showDelete = false;
	let timer: ReturnType<typeof setInterval> | null = null;

	// Text models that can sit at the table (the chat's model menu offers the same ones)
	$: choices = discussionSeatModels(($models ?? []) as any[], $config?.hermes_agent_model_ids);
	// Picked here, before the values below: pickDefaults sets the question, seats, mode and moderator
	// inside this update, and a `$:` placed after them would leave them worked out from the empty
	// setup (a question handed over from a chat kept 开始讨论 greyed out until the text was edited).
	let defaultsPicked = false;
	$: if (!defaultsPicked && choices.length) {
		defaultsPicked = true;
		pickDefaults();
	}
	$: spec = modeSpec(mode);
	$: if (spec.fixedRounds) rounds = spec.rounds;
	$: seatsValid = seats.length >= MIN_SEATS && seats.length <= MAX_SEATS && seats.every((s) => modelById(choices, s.model));
	$: canStart = !creating && !uploading && !attachments.some((a) => a.error) && !!question.trim() && (smart || seatsValid) && !!moderator;
	// no model to seat (the list is in and holds none): say what to do, and why 开始讨论 is off
	$: noChoices = ($modelsStatus === 'ready' || ($models ?? []).length > 0) && choices.length === 0;
	$: startReason = noChoices
		? noModelsMessage($user)
		: uploading
			? '附件还在上传'
			: attachments.some((a) => a.error)
				? '有附件没传上去，先移除再开始'
				: !question.trim()
					? '先写下要讨论的问题'
					: !smart && !seatsValid
						? `先选好 ${MIN_SEATS}–${MAX_SEATS} 个席位模型`
						: !moderator
							? '先选一个主持人'
							: '';
	$: moderatorChoices = choices;
	// 自选席位: a moderator that also speaks tends to side with itself when it sums up
	$: moderatorSeated =
		!smart && !!moderator && seats.some((s) => !!modelById(choices, s.model) && modelById(choices, s.model) === modelById(choices, moderator));
	$: webSearchEnabled = $config?.features?.enable_web_search !== false;
	$: canLocalInspect = $user?.role === 'admin';

	const pickDefaults = () => {
		if (!choices.length) return;
		let saved: any = null;
		try {
			// (the setup was saved without the account before 2026-12-10)
			saved = JSON.parse(localStorage.getItem(settingsKey($user?.id)) || localStorage.getItem(LAST_KEY) || 'null');
		} catch {
			saved = null;
		}
		const incoming = takeHandoff(typeof sessionStorage === 'undefined' ? null : sessionStorage, 'discuss', { ownerId: $user?.id ?? '' });
		const params = new URLSearchParams(window.location.search);
		const fromUrl = (params.get('models') || '')
			.split(',')
			.map((s) => s.trim())
			.filter((ref) => ref && modelById(choices, ref));
		const savedSeats: SeatDraft[] = Array.isArray(saved?.seats)
			? saved.seats.filter((s: any) => s?.model && modelById(choices, s.model))
			: [];
		if (fromUrl.length >= MIN_SEATS) {
			seats = fromUrl.slice(0, MAX_SEATS).map((ref) => ({ model: modelRef(modelById(choices, ref)!), role: '' }));
		} else if (savedSeats.length >= MIN_SEATS) {
			seats = savedSeats.slice(0, MAX_SEATS).map((s) => ({
				model: s.model,
				role: String(s.role || ''),
				...(s.assist === 'pick' || s.assist === 'generic' || s.assist === 'auto' ? { assist: s.assist } : {}),
				...(s.assist === 'pick' && s.assistant ? { assistant: s.assistant, assistantName: s.assistantName } : {}),
				...(s.duty ? { duty: String(s.duty).slice(0, 120) } : {})
			}));
		} else {
			seats = choices.slice(0, Math.min(3, choices.length)).map((m) => ({ model: modelRef(m), role: '' }));
		}
		// models ticked in the chat take the first seats (two of them: exactly those)
		const handed = (incoming?.models ?? [])
			.map((ref) => modelById(choices, ref))
			.filter((m): m is NonNullable<typeof m> => !!m)
			.map((m) => modelRef(m));
		if (handed.length) {
			const rest = seats.filter((s) => !handed.includes(s.model));
			seats = [
				...handed.slice(0, MAX_SEATS).map((model) => ({ model, role: '' })),
				...(handed.length >= MIN_SEATS ? [] : rest.slice(0, MIN_SEATS - handed.length))
			];
		}
		if (incoming) {
			if (incoming.text) question = incoming.text;
			background = incoming.context;
			origin = incoming.from;
			attachments = incoming.files.map((f) => ({
				key: `handoff-${f.id}`,
				name: f.name,
				image: f.type === 'image',
				preview: f.type === 'image' ? `${WEBUI_API_BASE_URL}/files/${f.id}/content` : undefined,
				progress: 100,
				id: f.id
			}));
		}
		if (saved?.mode && MODES.some((m) => m.value === saved.mode)) mode = saved.mode;
		// (setups saved before v 2 hold the old default, off, not a choice)
		research = !(saved?.v >= 2 && saved.research === false);
		useMemory = saved?.memory !== false;
		autoMatch = saved?.autoMatch !== false;
		blind = saved?.blind === true;
		// models ticked in a chat or named in the link: the user has chosen the table
		smart = saved?.smart !== false && !handed.length && fromUrl.length < MIN_SEATS;
		// 「用于讨论」 from the assistant library: the first seat speaks with that assistant
		const picked = (params.get('assistant') || '').trim();
		if (/^(model|builtin):/.test(picked) && seats.length) {
			smart = false;
			seats = seats.map((s, i) => (i === 0 ? { ...s, assist: 'pick', assistant: picked, assistantName: undefined } : s));
			resolveNames();
		}
		if (Number.isInteger(saved?.rounds)) rounds = Math.max(1, Math.min(MAX_ROUNDS, saved.rounds));
		else rounds = modeSpec(mode).rounds;
		// the moderator judges the discussion: a strong model that does not also take a seat
		const seated = (m: (typeof choices)[number]) => !smart && seats.some((s) => modelById(choices, s.model) === m);
		const strong = defaultLead(choices, seated);
		moderator =
			saved?.moderator && modelById(choices, saved.moderator)
				? saved.moderator
				: strong
					? modelRef(strong)
					: seats[0]?.model ?? '';
		const q = params.get('q');
		if (q && !question) question = q.slice(0, 8000);
		// read once: a reload or a later visit starts from the saved setup, not these
		const repeat = takeRepeatSeats($user?.id || '', params.get('repeat'));
		if (repeat) {
			smart = false;
			seats = repeat.seats.slice(0,MAX_SEATS).map((s) => ({
				model: typeof s.model === 'string' ? s.model : '', role: String(s.role || ''),
				duty: String(s.duty || ''), assist: s.assist === 'generic' || s.assist === 'pick' ? s.assist : 'auto',
				...(s.assist === 'pick' && s.assistant ? {assistant:s.assistant} : {})
			}));
			if (repeat.mode && MODES.some((m) => m.value === repeat.mode)) mode = repeat.mode;
			if (typeof repeat.rounds === 'number' && Number.isInteger(repeat.rounds)) rounds=Math.max(1,Math.min(MAX_ROUNDS,repeat.rounds));
			if (repeat.moderator && modelById(choices,repeat.moderator)) moderator = repeat.moderator;
			autoMatch = repeat.autoMatch !== false; research = repeat.research === true;
			if (seats.some((s) => !modelById(choices,s.model))) toast.error('部分席位模型已不可用，请重新选择后开始');
			resolveNames();
		}
		if (params.has('q') || params.has('models') || params.has('assistant') || params.has('repeat')) {
			try {
				replaceState('/discuss', {});
			} catch {
				// before the router is ready: harmless, the parameters are only read here
			}
		}
		draftOwner = $user?.id || '';
		const d = readFormDraft(draftOwner, 'discuss');
		if (d && !incoming && !params.has('q') && !params.has('models') && !params.has('assistant') && !params.has('repeat')) {
			applyDraft(d);
			restored = true;
		}
		draftHydrated = true;
	};
	/** Names of picked assistants the page does not know yet (a link from the library, a saved setup). */
	const resolveNames = async () => {
		const missing = seats.filter((s) => s.assist === 'pick' && s.assistant && !s.assistantName).map((s) => s.assistant!);
		if (!missing.length) return;
		const names = new Map(library.map((a) => [a.ref, a.name]));
		const templates = missing.filter((ref) => ref.startsWith('builtin:'));
		if (templates.length) {
			try {
				for (const t of await searchTemplates(localStorage.token, { refs: templates })) names.set(t.ref, t.name);
			} catch {
				// shown by its reference
			}
		}
		seats = seats.map((s) => (s.assist === 'pick' && s.assistant && !s.assistantName && names.has(s.assistant) ? { ...s, assistantName: names.get(s.assistant) } : s));
	};
	const loadLibrary = async () => {
		try {
			library = (await listLibrary(localStorage.token)).assistants;
		} catch {
			library = [];
		}
		resolveNames();
	};

	const setMode = (value: DiscussMode) => {
		mode = value;
		rounds = modeSpec(value).rounds;
	};

	const resize = () => {
		if (!composer) return;
		composer.style.height = 'auto';
		composer.style.height = `${Math.min(composer.scrollHeight, 320)}px`;
	};

	// One key per question as sent: a retry after a lost response gets the same discussion back,
	// never a second one. A changed question or setup is a new request with a new key.
	let attempt: { payload: string; key: string } | null = null;
	const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	const start = async () => {
		if (!canStart) return;
		creating = true;
		const sentDraft = JSON.stringify(snapshot());
		const sendingToken = localStorage.token;
		const form = {
			question: question.trim(),
			mode,
			smart,
			seats: smart
				? []
				: seats.map((s) => ({
						model: s.model,
						role: s.role.trim(),
						...(s.assist === 'pick' && s.assistant ? { assist: 'pick' as const, assistant: s.assistant } : s.assist === 'generic' ? { assist: 'generic' as const } : {}),
						...(s.duty?.trim() ? { duty: s.duty.trim() } : {})
					})),
			auto_match: smart || autoMatch,
			...(mayBlind && blind ? { blind: true } : {}),
			rounds,
			moderator,
			research: research && webSearchEnabled,
			...($settings?.memory && !useMemory ? { memory: false } : {}),
			...(canLocalInspect && localInspect ? { local_inspect: true } : {}),
			files: attachments.filter((a) => a.id).map((a) => a.id!),
			context: background
				? { text: background, title: origin?.title ?? '', chat_id: origin?.kind === 'chat' ? origin.id : null }
				: null
		};
		const payload = JSON.stringify(form);
		if (attempt?.payload !== payload) {
			attempt = { payload, key: uuidv4() };
		}
		try {
			const key = attempt.key;
			// a dropped connection (a phone between networks) is tried again with the same key
			const send = async (tries: number): Promise<Discussion> => {
				if (!alive || draftOwner !== ($user?.id || '')) throw new Error('页面已关闭');
				try {
					return await createDiscussion(sendingToken, { ...form, client_key: key });
				} catch (e: any) {
					if (e instanceof DiscussApiError || tries >= 2) throw e;
					await sleep(1500 * (tries + 1));
					return send(tries + 1);
				}
			};
			const res = await send(0);
			if (!alive || draftOwner !== ($user?.id || '')) {
				const retained = readFormDraft(draftOwner, 'discuss');
				if (retained && JSON.stringify(retained) === sentDraft) writeFormDraft(draftOwner,'discuss',null);
				return;
			}
			attempt = null;
			const changed = JSON.stringify(snapshot()) !== sentDraft;
			if (changed) { toast.info('上一条已开始，当前编辑保留在草稿中，可在历史记录中打开结果'); return; }
			if (res.deduplicated) toast.info('这个问题刚刚已经开始讨论了，直接打开它');
			attachments.forEach((a) => a.preview && URL.revokeObjectURL(a.preview));
			attachments = [];
			try {
				localStorage.setItem(settingsKey(draftOwner), JSON.stringify({ v: 2, mode, seats, rounds, moderator, research, autoMatch, smart, memory: useMemory, blind }));
			} catch {
				// storage unavailable: defaults next time
			}
			void accountDraft?.clearSubmitted(sentDraft);
			submitted = true; writeFormDraft(draftOwner, 'discuss', null);
			await goto(`/discuss/${res.id}`);
		} catch (e: any) {
			if (!alive || draftOwner !== ($user?.id || '')) return;
			toast.error(e instanceof DiscussApiError ? e.message || '没能开始讨论' : '网络不稳，没能开始讨论；再点一次不会重复创建');
		} finally {
			creating = false;
		}
	};

	// What people bring to a discussion; how it is discussed is the moderator's to decide.
	// The cursor lands where the first blank is.
	const QUICK = [
		{ title: '审一下这份方案', hint: '贴上内容或加附件，找出风险和漏洞', text: '帮我审一下这份方案，最大的风险和漏掉的地方是什么，该怎么改：\n\n' },
		{ title: '买哪个', hint: '写上候选、预算和用途', text: '帮我决定买哪个：\n候选：\n预算：\n主要用来：\n最在意：', at: '候选：' },
		{ title: '两个 AI 说法不一，听谁的', hint: '贴上两边的说法，判断谁对', text: '同一个问题，两个 AI 说法不一样，帮我判断该听谁的：\n问题：\nA 说：\nB 说：', at: '问题：' },
		{ title: '这件事要不要做', hint: '说说情况和顾虑，给个明确建议', text: '这件事要不要做：\n我的情况：\n顾虑：', at: '这件事要不要做：' }
	];
	const useQuick = async (q: (typeof QUICK)[number]) => {
		question = q.text;
		await tick();
		resize();
		composer?.focus();
		const at = q.at ? q.text.indexOf(q.at) + q.at.length : q.text.length;
		composer?.setSelectionRange?.(at, at);
	};

	const keyOf = (d: DiscussionSummary): [number, string] => [d.updated_at, d.id];
	const statusOf = (f: typeof filter) => (f === 'all' ? undefined : f);
	// the first page: afresh (a new filter or search), or folded into the pages already read
	const load = async (afresh = false) => {
		const q = searched;
		const f = filtered;
		try {
			const fresh = afresh || !loaded;
			const page = await listDiscussions(localStorage.token, {
				limit: PAGE,
				q,
				status: statusOf(f),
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
			const page = await listDiscussions(localStorage.token, {
				limit: PAGE,
				q,
				status: statusOf(f),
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
	// a filter at once, a search a moment after typing: both over the whole history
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

	const FILTERS = [
		{ value: 'all', label: '全部' },
		{ value: 'live', label: '进行中' },
		{ value: 'ended', label: '已结束' }
	] as const;
	// a run that ended while the 进行中 filter is on leaves it at the next refresh
	$: shown = items;
	$: liveCount = Math.max(liveTotal, items.filter((d) => isLive(d.status) || d.running).length);
	// concluded, the picture still being drawn: the list keeps refreshing until it is in
	$: drawingCount = items.filter((d) => d.status === 'done' && pictureState(d.picture, $now) === 'generating').length;

	const askDelete = (d: DiscussionSummary) => {
		pendingDelete = d;
		showDelete = true;
	};
	const confirmDelete = async () => {
		const d = pendingDelete;
		pendingDelete = null;
		if (!d) return;
		try {
			await deleteDiscussion(localStorage.token, d.id);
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
		// while anything is under way, the first page again (never every page read)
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
		clearModeDraft('discuss');
	});
</script>

<div class="tm-ambient relative flex h-screen max-h-[100dvh] w-full flex-col" data-sc-kind="discuss" data-teams-ui data-discuss-ui data-discuss-home>
	<nav class="halo-mode-nav flex flex-nowrap items-center gap-2 px-3 py-2">
		<div class="{$mobile ? '' : 'hidden'} flex flex-none items-center">
			<button
				class="rounded-xl p-1.5 hover:bg-gray-100 dark:hover:bg-gray-850"
				on:click={() => showSidebar.set(!$showSidebar)}
				aria-label="切换侧栏"><MenuLines /></button
			>
		</div>
		<h1 class="sr-only">讨论台</h1>
		<ModeDock current="discuss" />
		{#if origin}
			<HandoffBack {origin} />
		{/if}
	</nav>

	<div class="tm-scroll flex-1 overflow-y-auto px-4 pb-16">
		<div class="mx-auto flex max-w-5xl flex-col pt-3 sm:pt-7">
			<ModeHero
				mode="discuss"
				kind="discuss"
				code="Halo Roundtable"
				tagline="多模型讨论"
				title="让几个模型把问题讨论透"
				flowLabel="讨论怎么进行"
				steps={smart
					? ['主持人读题', '安排方式、轮数与席位', '各自发言、互相交锋', '主持人给结论']
					: ['选 2–5 个席位', '同一轮各自发言', '互相补充、交锋', '主持人给结论']}
				description="主持人按题自动编排模式、轮数与席位，也可切到「自己安排」手动配席；结束后汇总共识与分歧。"
				stats={[
					{ key: 'sessions', label: '讨论记录', value: String(total ?? items.length), num: true },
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
				data-discuss-composer
				data-scifi-conduit
			>
				<label for="discuss-question" class="sr-only">要讨论的问题</label>
				<textarea
					id="discuss-question"
					bind:this={composer}
					bind:value={question}
					rows="3"
					maxlength="8000"
					class="tm-scroll w-full resize-none bg-transparent px-5 pt-4 pb-2 text-[15px] leading-relaxed text-gray-900 outline-none placeholder:text-gray-400 dark:text-gray-100 dark:placeholder:text-gray-500"
					placeholder="写下要讨论的问题，比如：小团队的内部工具，后端用 Postgres 还是 MongoDB？"
					on:input={resize}
					on:paste={(e) => {
						const files = e.clipboardData?.files;
						if (files?.length) {
							e.preventDefault();
							attach(files);
						}
					}}
					on:keydown={(e) => {
						if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
							e.preventDefault();
							start();
						}
					}}
				/>
				{#if attachments.length}
					<ul class="flex flex-wrap items-center gap-2 px-4 pb-2" aria-label="附件" data-discuss-attachments>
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
										on:click={() => { if (a.source) upload(a, a.source); }}>重试：{a.error}</button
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
					<div class="px-4 pb-2" data-discuss-context>
						<span class="dc-chip relative max-w-full !pr-6" title={background.slice(0, 600)}>
							<svg class="size-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
								><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg
							>
							<span class="truncate">带上{origin ? originLabel(origin) : '之前的对话'}作背景</span>
							<span class="tm-num shrink-0 text-gray-400">{background.length} 字</span>
							<button
								type="button"
								class="halo-tap-target absolute right-1 top-1/2 grid size-4 -translate-y-1/2 place-items-center rounded-full text-gray-400 hover:bg-gray-500/15 hover:text-gray-700 dark:hover:text-gray-200"
								aria-label="不带对话背景"
								on:click={() => (background = '')}
								data-discuss-context-remove>×</button
							>
						</span>
					</div>
				{/if}

				<div class="flex flex-col gap-3 border-t border-gray-100 px-4 pt-3 pb-3 dark:border-gray-800/70">
					<div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
						<div class="tm-segment w-fit" role="radiogroup" aria-label="谁来安排讨论" data-discuss-planner>
							<button type="button" role="radio" aria-checked={smart} on:click={() => (smart = true)} data-discuss-smart="on"
								>主持人安排</button
							>
							<button type="button" role="radio" aria-checked={!smart} on:click={() => (smart = false)} data-discuss-smart="off"
								>自己安排</button
							>
						</div>
						{#if smart}
							<span class="text-[11.5px] leading-snug text-gray-500 dark:text-gray-400" data-discuss-smart-hint
								>主持人读完问题再定讨论方式、轮数、参与模型和各自的角色与助手</span
							>
						{/if}
					</div>
					{#if !smart}
					<div class="flex flex-col gap-2.5 rounded-xl border border-gray-200/60 bg-gray-50/45 p-2.5 dark:border-white/[0.06] dark:bg-white/[0.02]">
						<div class="tm-scroll tm-fade-x -mx-1 flex items-center gap-1.5 overflow-x-auto px-1" role="radiogroup" aria-label="讨论方式">
							{#each MODES as m}
								<button
									type="button"
									class="dc-chip shrink-0"
									role="radio"
									aria-checked={mode === m.value}
									data-on={mode === m.value}
									title={m.hint}
									on:click={() => setMode(m.value)}
									data-discuss-mode={m.value}>{m.label}</button
								>
							{/each}
							<span class="hidden shrink-0 pl-1 text-2xs text-gray-500 sm:inline dark:text-gray-500">{spec.hint}</span>
						</div>

						<SeatPicker bind:seats {choices} mode={spec} {autoMatch} {library} />
					</div>
					{/if}
					<input bind:this={fileInput} type="file" multiple class="hidden" on:change={(e) => { attach(e.currentTarget.files); e.currentTarget.value = ''; }} data-discuss-file-input />

					<div class="flex flex-wrap items-center gap-2">
						<button
							type="button"
							class="dc-chip"
							disabled={creating || attachments.length >= MAX_FILES}
							title="附带文件或图片：文档的文字给每位参与者，图片给能看图的模型（也可以粘贴或拖进来）"
							on:click={() => fileInput?.click()}
							data-discuss-attach
							><svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
								><path d="M10.5 4.5 5.4 9.6a1.6 1.6 0 0 0 2.3 2.3l5.2-5.2a3 3 0 0 0-4.3-4.3L3.4 7.6a4.4 4.4 0 0 0 6.2 6.2l4-4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" /></svg
							>附件</button
						>
						{#if !smart}
						<div class="dc-chip !pr-1 !pl-2.5" data-discuss-rounds>
							<span>轮数</span>
							<button
								type="button"
								class="grid size-5 place-items-center rounded-full hover:bg-gray-500/10 disabled:opacity-30"
								disabled={spec.fixedRounds || rounds <= 1}
								on:click={() => (rounds = Math.max(1, rounds - 1))}
								aria-label="少一轮">−</button
							>
							<b class="tm-num w-3 text-center text-gray-800 dark:text-gray-100">{rounds}</b>
							<button
								type="button"
								class="grid size-5 place-items-center rounded-full hover:bg-gray-500/10 disabled:opacity-30"
								disabled={spec.fixedRounds || rounds >= MAX_ROUNDS}
								on:click={() => (rounds = Math.min(MAX_ROUNDS, rounds + 1))}
								aria-label="多一轮">+</button
							>
						</div>
						{/if}
						<label
							class="dc-chip !py-1 !pr-1.5"
							title={smart ? '主持人：先读问题安排讨论方式、轮数和席位，所有人发言后写结论' : '主持人：所有人发言后写结论，列出共识与分歧'}
							data-discuss-moderator
						>
							<span>主持人</span>
							<select bind:value={moderator} class="dc-select max-w-[9rem] truncate">
								{#each moderatorChoices as m (m.id)}
									<option value={modelRef(m)}>{m.name ?? m.id}</option>
								{/each}
							</select>
						</label>
						{#if moderatorSeated}
							<span class="text-2xs text-amber-600 dark:text-amber-300" data-discuss-moderator-seated
								>主持人也在席位上，总结时可能偏向自己的发言</span
							>
						{/if}
						{#if !smart}
						<button
							type="button"
							class="dc-chip"
							aria-pressed={autoMatch}
							title="开始时按问题、讨论方式和席位职责，为每个模型匹配一个助手（用它的完整设定发言，模型不变）；指定了助手的席位保持不变"
							on:click={() => (autoMatch = !autoMatch)}
							data-discuss-automatch-toggle
						>
							<svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
								><circle cx="8" cy="5.5" r="2.6" stroke="currentColor" stroke-width="1.3" /><path
									d="M3 13.5c.6-2.6 2.6-4 5-4s4.4 1.4 5 4"
									stroke="currentColor"
									stroke-width="1.3"
									stroke-linecap="round"
								/></svg
							>
							自动匹配助手
						</button>
						{/if}
						{#if mayBlind}
							<button
								type="button"
								class="dc-chip"
								aria-pressed={blind}
								title="回答先显示成甲、乙、丙，你挑一个最好的，再揭晓是谁写的；结论要挑完才看得到，随时能直接看"
								on:click={() => (blind = !blind)}
								data-discuss-blind-toggle>蒙眼挑</button
							>
						{/if}
						{#if webSearchEnabled}
							<button
								type="button"
								class="dc-chip"
								aria-pressed={research}
								title="开始前用联网搜索查一次资料，所有参与者看同一份资料并标注引用 [n]（多花约半分钟）"
								on:click={() => (research = !research)}
								data-discuss-research-toggle
							>
								<svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
									><circle cx="8" cy="8" r="6.2" stroke="currentColor" stroke-width="1.3" /><path
										d="M1.8 8h12.4M8 1.8c1.8 2 1.8 10.4 0 12.4M8 1.8c-1.8 2-1.8 10.4 0 12.4"
										stroke="currentColor"
										stroke-width="1.1"
									/></svg
								>
								联网查资料
							</button>
						{/if}
						{#if $settings?.memory}
							<MemoryToggle bind:on={useMemory} readers="主持人和每个参与的模型（它们可能来自不同公司）" />
						{/if}
						{#if canLocalInspect}
							<button
								type="button"
								class="dc-chip"
								aria-pressed={localInspect}
								title="仅管理员：开始前由 Hermes 只读查看本机相关文件/配置，脱敏后同时提供给所有参与者与主持人（不写记忆、不改文件）"
								on:click={() => (localInspect = !localInspect)}
								data-discuss-local-inspect-toggle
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
							<button type="submit" class="tm-btn-primary" disabled={!canStart} title={creating ? undefined : startReason || undefined} data-discuss-start>
								{#if creating}
									<span class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" aria-hidden="true" />开始中…
								{:else}
									开始讨论
									<svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
										><path d="M3 8h9.5M8.5 4l4 4-4 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg
									>
								{/if}
							</button>
						</div>
					</div>
				</div>
			</form>
			{#if noChoices}
				<p
					class="mt-2 rounded-xl border border-amber-500/25 bg-amber-500/[0.07] px-3.5 py-2 text-xs leading-5 text-amber-900 dark:text-amber-100"
					role="status"
					data-discuss-no-models
				>
					{noModelsMessage($user)}{#if $user?.role === 'admin'}<a
							href={CONNECTIONS_SETTINGS_HREF}
							class="ml-1.5 font-medium underline underline-offset-2">去添加</a
						>{/if}
				</p>
			{/if}
			{#if draftHydrated}
				<AccountDraft bind:this={accountDraft} mode="discuss" {snapshot} restore={applyDraft}
					hasContent={!!(question || background || attachments.length)}
					blocked={creating || uploading || attachments.some(a => !!a.error)} />
			{/if}
			<p class="mt-2 px-1 text-2xs leading-relaxed text-gray-500 dark:text-gray-500">
				{#if smart}
					主持人按问题复杂度动态定 2–5 席与轮数；结论完成后可一键「交给 Hermes」核查或执行。
				{:else}
					预计调用 <span class="tm-num font-medium text-gray-500 dark:text-gray-400">{seats.length} 位 × {rounds} 轮 + 1 = {seats.length * rounds + 1} 次</span>；结论完成后可「交给 Hermes」执行。
				{/if}
			</p>

			<LookBack />

			<section class="tm-rise mt-5" style="--i:2" aria-label="快速开始">
				<div class="mb-2"><span class="tm-eyebrow">快速开始</span></div>
				<ul class="grid grid-cols-2 gap-2 sm:grid-cols-4">
					{#each QUICK as q}
						<li>
							<button
								type="button"
								class="tm-card-quiet tm-hover flex h-full w-full flex-col items-start gap-1 px-3 py-2.5 text-left"
								on:click={() => useQuick(q)}
								title={q.hint}
								data-discuss-quick={q.title}
							>
								<span class="text-xsm font-medium text-gray-900 dark:text-gray-100">{q.title}</span>
								<span class="text-[11.5px] text-gray-500 dark:text-gray-400">{q.hint}</span>
							</button>
						</li>
					{/each}
				</ul>
			</section>

			<section class="tm-rise mt-8" style="--i:3" aria-label="我的讨论">
				<div class="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2">
					<h3 class="tm-display text-base font-semibold text-gray-900 dark:text-gray-50">我的讨论</h3>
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
							placeholder="搜索标题或问题"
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
								data-discuss-filter={f.value}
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
						{searched || filtered !== 'all' ? '没有符合条件的讨论' : '还没有讨论。写下一个问题，让几个模型一起想。'}
					</div>
				{:else}
					<ul class="flex flex-col gap-2" data-discuss-list>
						{#each shown as d (d.id)}
							{@const live = isLive(d.status) || d.running}
							{@const drawing = !live && d.status === 'done' && pictureState(d.picture, $now) === 'generating'}
							<li class="sc-row group tm-card tm-hover relative px-4 py-3 {live ? 'sc-row-live' : ''}" data-discuss-row={d.id}>
								{#if live}<span class="sc-edge" aria-hidden="true"><i /></span>{/if}
								<div class="flex shrink-0 -space-x-2">
									{#each (d.seats ?? []).slice(0, 4) as seat, i}
										{#if d.covered && $playOn}
											<SeatAvatar model="" name="" state={live ? 'streaming' : 'idle'} size={22} />
										{:else}
											<SeatAvatar model={seat.model} name={seat.label} hue={seatHue(i)} state={live ? 'streaming' : 'idle'} size={22} />
										{/if}
									{/each}
								</div>
								<a href="/discuss/{d.id}" class="min-w-0 flex-1 after:absolute after:inset-0" data-sveltekit-preload-data="off">
									<div class="flex min-w-0 items-center gap-2">
										<span class="truncate text-[14px] font-medium text-gray-900 dark:text-gray-100">{d.title}</span>
									</div>
									<div class="mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400">
										{d.covered && $playOn ? (live ? d.question : `等你蒙眼挑：${d.question}`) : d.preview || d.question}
									</div>
									<div class="sc-row-meta mt-1 flex min-w-0 items-center gap-1.5">
										<span>{modeSpec(d.mode).label}</span>
										<span aria-hidden="true">·</span>
										<span>{d.seats?.length ?? 0} 位</span>
										{#if d.asks > 1}<span aria-hidden="true">·</span><span>{d.asks} 问</span>{/if}
										<span aria-hidden="true">·</span>
										<span>{timeAgo(d.updated_at, $now)}</span>
									</div>
								</a>
								<span class="sc-row-end">
								<span
									class="relative shrink-0 rounded-full px-2 py-0.5 text-2xs {live || drawing
										? 'sc-lit-badge'
										: d.status === 'error'
											? 'bg-red-500/10 text-red-600 dark:text-red-300'
											: 'bg-gray-500/10 text-gray-500 dark:text-gray-400'}"
									data-discuss-row-status={drawing ? 'drawing' : d.status}
									>{live ? (d.status === 'concluding' ? '总结中' : '讨论中') : drawing ? '配图中' : STATUS_LABEL[d.status] ?? d.status}</span
								>
								<button
									type="button"
									class="sc-row-act relative shrink-0 rounded-lg p-1.5 text-gray-400 hover:bg-red-500/10 hover:text-red-600"
									aria-label="删除「{d.title}」"
									on:click={() => askDelete(d)}
									><svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
										><path d="M3 4.5h10M6.5 4.5V3h3v1.5M5 4.5l.5 8.5h5l.5-8.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" /></svg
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
	title="删除这个讨论？"
	message={`「${pendingDelete?.title ?? ''}」和其中所有发言、结论都会删除（它也是一个对话，会一起从侧栏消失）。`}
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
