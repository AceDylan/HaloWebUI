<script lang="ts">
	import WorkShelf from './WorkShelf.svelte';
	/**
	 * 视频工作台 (/workspace/videos). The workbench writes a brief — what you want, frame, length,
	 * voice, subtitles, reference files — and leaves the rest (做法, pace, hook, choreography, the art
	 * direction picked from the final script, JIZURA, MV layout, Douyin packaging for 9:16) to the
	 * maker (video-brief.ts), and
	 * starts it from here (backend utils/video_tasks.py): the server opens a new Hermes chat with the
	 * brief and starts its turn, Hermes itself or a runner (codex, reclaude …, by the command in front)
	 * makes the video with its video-studio skill and hands it over as MEDIA. The workbench stays: its
	 * 制作任务 list follows each video to the end (and plays it) and leads to the chat, which shows the
	 * same task as a card on its reply (?task=<chat id> leads back here). Every video a reply or a
	 * runner's report hands over lands in the library (backend utils/video_library.py), which comes a
	 * page at a time and loads each player only when it scrolls into view.
	 *
	 * 背景音乐: the user's own MP3 (uploaded here or picked again from their earlier uploads) is
	 * decided before the video: the brief has the maker plan to its length and beats and prove
	 * the finished file plays it (video-brief.ts).
	 *
	 * 提示词增强 (utils/studio-prep.ts): gpt-chat reads the request — looks facts up on the web, or
	 * asks 精答 / 讨论 first when the content needs working out, and waits for the answer — and
	 * rewrites it. 开始制作 does not wait for it: the job starts on the server and the brief goes out
	 * at once with its number; the chat's Hermes turn waits for it there (its steps are the reply's
	 * status) and puts the result in the brief, so the page can be left. ✨ 增强 runs it here instead,
	 * to read the result first.
	 */
	import { afterUpdate, onDestroy, onMount, tick } from 'svelte';
	import SubmitShortcutHint from '$lib/components/common/SubmitShortcutHint.svelte';
	import '$lib/components/starcore/starcore.css';
	import '$lib/components/teams/teams.css';
	import '$lib/components/teams/deck/deck.css';
	import './studio-deck.css';
	import { toast } from 'svelte-sonner';
	import { afterNavigate, replaceState } from '$app/navigation';

	import { config, models, user } from '$lib/stores';
	import { WEBUI_API_BASE_URL } from '$lib/constants';
	import { ensureModels } from '$lib/services/models';
	import {
		deleteLibraryVideo,
		redrawVideoCover,
		deleteMusicFile,
		deleteVideoTask,
		getPcStatus,
		getMusicFiles,
		getVideoPage,
		getVideoCovers,
		videoPoster,
		getVideoTask,
		getVideoReceipt,
		getVideoTaskPage,
		startVideoTask,
		stopVideoTask,
		videoTaskCovering,
		videoTaskLive,
		type LibraryVideo,
		type MusicFile,
		type PcStatus,
		type VideoStartForm,
		type VideoTask
	} from '$lib/apis/video-studio';
	import { loadVideoTaskSnapshot } from './video-task-snapshot';
	import { uploadFileReliably } from '$lib/utils/reliable-upload';
	import { getImageStudioItems, upsertImageStudioItems } from '$lib/apis/image-studio';
	import { toImageStudioItemForms, type GalleryImage } from '$lib/utils/image-studio-storage';
	import { studioUrlForImage } from '$lib/utils/image-handoff';
	import { scaleForCanvas } from '$lib/utils/image-canvas-tools';
	import { formatTimecode } from '$lib/utils/video-trim';
	import {
		categoryLabel,
		collectAssetVideoFiles,
		normalizeAssetCardRows,
		type AssetCardImage,
		type StudioAssetCard
	} from '$lib/utils/studio-assets';
	import AssetCardModal from './AssetCardModal.svelte';
	import AssetCardPickerModal from './AssetCardPickerModal.svelte';
	import VideoTrimModal from './VideoTrimModal.svelte';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import { isHermesAgentModel } from '$lib/utils/hermes';
	import { formatFileSize } from '$lib/utils';
	import { HANDOFF_TEXT_MAX, takeHandoff, type Handoff, type HandoffOrigin } from '$lib/utils/handoff';
	import {
		getStudioPrep,
		getStudioFlow,
		startStudioPrep,
		type StudioPrepForm,
		type StudioPrepJob,
		type StudioPrepResult,
		type StudioFlow
	} from '$lib/apis/studio-prep';
	import { DEFAULT_PREP_OPTIONS, flowName, flowSummary, prepErrorText, waitForPrep } from '$lib/utils/studio-prep';
	import {
		VIDEO_MAKERS,
		VIDEO_KINDS,
		MV_CONTENTS,
		MUSIC_ACCEPT,
		MUSIC_HEAD_BYTES,
		usesShortFormPacing,
		MV_LYRICS_MAX,
		VIDEO_PLACES,
		VIDEO_VOICES,
		MUSIC_MAX_SECONDS,
		MUSIC_MAX_BYTES,
		attachmentKind,
		clockLabel,
		fitVideoBrief,
		musicFileProblem,
		musicFormat,
		musicSetsLength,
		normalizeVideoSettings,
		serializeVideoSettings,
		videoSettingsText,
		videoPrepIdea,
		type VideoSettings
	} from '$lib/utils/video-brief';
	import { clearModeDraft, setModeDraft } from '$lib/components/scifi/mode-relay';
	import { validIdeaPath } from './video-idea';
	import VideoIdeaPicker from './VideoIdeaPicker.svelte';
	import VideoIdeaPlayback from './VideoIdeaPlayback.svelte';
	import VideoTaskCard from './VideoTaskCard.svelte';
	import VideoParams from './VideoParams.svelte';
	import { consumeWorkspaceItem } from './search-link';
	export let linkedItem = '';
	import VideoReviewNotes from './VideoReviewNotes.svelte';
	import { playOn } from '$lib/components/orbit/on';
	import { offPlays } from '$lib/components/orbit/off';
	import { huntable, huntId } from '$lib/utils/video-hunt';
	import { videoLaunchNodes } from './video-launch';
	import { draftHash, readSubmission, replaceSubmission, submissionKey, type VideoSubmission } from './video-submission';
	import DeckPanel from '$lib/components/teams/deck/DeckPanel.svelte';
	import PipelineStrip from '$lib/components/teams/deck/PipelineStrip.svelte';
	import HandoffBack from '$lib/components/common/HandoffBack.svelte';
	import LoadMore from '$lib/components/common/LoadMore.svelte';
	import Modal from '$lib/components/common/Modal.svelte';
	import StudioFlowSetting from '$lib/components/settings/StudioFlowSetting.svelte';
	import UploadProgress from '$lib/components/common/UploadProgress.svelte';
	import { createStudioCancel } from '$lib/utils/studio-cancel';
	import MusicLibraryPicker from './MusicLibraryPicker.svelte';
	import StudioCancelNotice from '$lib/components/common/StudioCancelNotice.svelte';
	import StudioPrepPanel from '$lib/components/common/StudioPrepPanel.svelte';
	import Sparkles from '$lib/components/icons/Sparkles.svelte';
	import SidebarModeIcon from '$lib/components/layout/Sidebar/SidebarModeIcon.svelte';
	import GarbageBin from '$lib/components/icons/GarbageBin.svelte';
	import ArrowDownTray from '$lib/components/icons/ArrowDownTray.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';

	const SETTINGS_KEY = 'halo.videoStudio.settings';
	// 提示词增强 always on: it looks facts up and asks 精答 / 讨论 only when the content needs it
	const prepOptions = DEFAULT_PREP_OPTIONS;
	// the enhancement going on in this tab, read again after a visit elsewhere
	const PREP_JOB_KEY = 'halo.videoStudio.prepJob';
	let draftOwner = '';
	let draftReady = false;
	let lastWrittenDraft: string | null | undefined;
	let missingUploads = false;
	let retainedMusicId = '';
	let restoredDraft = false;
	let incomingChoice: Handoff | null = null;
	let discardOpen = false;
	const ownedKey = (name: string) => `${name}::${draftOwner}`;
	const draftKey = () => ownedKey('halo.videoStudio.scriptDraft.v1');
	const MAX_ATTACHMENTS = 8;
	const PAGE = 24;

	type Tab = 'workbench' | 'library';
	let tab: Tab = 'workbench';

	// ---- workbench -----------------------------------------------------------------------------
	let idea = '';
	let ideaNote = '';
	let settings: VideoSettings = normalizeVideoSettings(null);
	let origin: HandoffOrigin | null = null;
	let ideaBox: HTMLTextAreaElement;
	let fileInput: HTMLInputElement;

	type Attachment = {
		key: string;
		id: string;
		name: string;
		kind: 'image' | 'video' | 'audio' | 'file';
		preview?: string;
		uploading?: boolean;
		progress?: number;
	};
	let attachments: Attachment[] = [];

	// ---- background music: the user's MP3, chosen before the video is made ----------------------
	type Music = {
		key: number;
		id: string;
		name: string;
		size: number;
		seconds: number | null;
		reading?: boolean;
		url: string;
		uploading?: boolean;
		progress?: number;
	};
	let music: Music | null = null;
	let musicInput: HTMLInputElement;
	let recentMusic: MusicFile[] = [];
	let recentLoading = false;
	let recentError = false;
	let recentRevision = 0;
	const loadRecentMusic = async () => {
		if (!sameOwner()) return;
		const rev = ++recentRevision;
		recentLoading = true;
		recentError = false;
		try {
			const list = await getMusicFiles(localStorage.token, 6);
			if (!destroyed && sameOwner() && recentRevision === rev) recentMusic = list;
		} catch {
			if (!destroyed && sameOwner() && recentRevision === rev) recentError = true;
		} finally { if (recentRevision === rev) recentLoading = false; }
	};

	// ---- 提示词增强 ------------------------------------------------------------------------------
	let prepJob: StudioPrepJob | null = null;
	// the last enhancement while its text is in the box: what it brought, the words before it
	let prepared: { result: StudioPrepResult; original: string; model: string; fingerprint: string } | null = null;
	let prepStarting = false;
	let resuming = false;
	let destroyed = false;
	let prepFollowEpoch = 0;
	const cancelReceipt = createStudioCancel('video', () => !destroyed && sameOwner() ? draftOwner : '',
		() => localStorage.token, message => { prepJob = null; rememberJob(null); toast.info(message); });
	$: preparing = !!$cancelReceipt || resuming || prepStarting || prepJob?.status === 'running';
	// 视频剧本流程 (设置 → 界面 → 对话): who writes / reviews the script; 'user' approval: 开始制作
	// first writes it into the box, the user changes it (by hand or by asking) and 开始制作 again
	// is the go-ahead
	let scriptFlow: StudioFlow | null = null;
	let flowReadFailed = false;
	let scriptFeedback = '';
	let scriptMode: 'flow' | 'original' = 'flow';
	let originalEdit: string | null = null, enhancedEdit: string | null = null;
	let reviewedOriginal = '';
	$: useOriginal = !isMv && scriptMode === 'original';
	function selectScript(mode: 'flow' | 'original') {
		if (scriptMode === mode || preparing || starting || launch || badReceipt) return;
		if (prepared) {
			if (mode === 'original') { enhancedEdit = idea; idea = originalEdit ?? prepared.original; }
			else { originalEdit = idea; idea = enhancedEdit ?? prepared.result.idea; }
		}
		reviewedOriginal = '';
		scriptMode = mode;
	}
	function resetScriptChoice() {
		scriptMode = 'flow'; reviewedOriginal = ''; originalEdit = enhancedEdit = null;
	}
	const SCRIPT_FEEDBACK_MAX = 2000;
	const usableFlow = (flow: StudioFlow | null | undefined): flow is StudioFlow =>
		flow?.approval === 'user' || flow?.approval === 'auto';
	// read on open, and again when the flow dialog closes (the one in effect until then stays)
	const loadScriptFlow = () =>
		getStudioFlow(localStorage.token, 'video', false)
			.then(({ flow }) => {
				if (!usableFlow(flow)) throw new Error('unknown video approval');
				if (destroyed) return;
				scriptFlow = flow;
				flowReadFailed = false;
			})
			.catch((error) => {
				console.warn('video script flow unavailable', error);
				if (!destroyed && !scriptFlow) flowReadFailed = true;
			});
	// 剧本 settings changed on the workbench itself (the card of 设置 → 界面 → 对话): used as soon as
	// one is saved; not while a script is being written
	let showFlowSetting = false;
	let flowSettingOpened = false;
	const openFlowSetting = () => {
		if (preparing) return;
		showFlowSetting = true;
		flowSettingOpened = true;
	};
	const useSavedFlow = (flow: StudioFlow) => {
		if (!destroyed && usableFlow(flow)) {
			scriptFlow = flow;
			flowReadFailed = false;
		}
	};
	$: if (flowSettingOpened && !showFlowSetting) {
		flowSettingOpened = false;
		void loadScriptFlow();
	}
	// A slow or unavailable settings response is not permission to skip script approval.
	$: waitingForFlow = !isMv && !scriptFlow && !flowReadFailed;
	$: approveFirst = !isMv && scriptFlow?.approval !== 'auto';
	$: scriptPending = approveFirst && !useOriginal && (!prepared || prepStale);
	$: flowSummaryWriter = flowName(scriptFlow?.writer) || prepared?.result.by || 'gpt-chat';
	$: if (prepared && !idea.trim()) prepared = null;
	// a newer pick wins over an older upload or length reading still going
	let musicPick = 0;
	let validatingMusic = '';
	let musicRequest: AbortController | null = null;
	const fileUrl = (id: string) => `${WEBUI_API_BASE_URL}/files/${encodeURIComponent(id)}/content`;

	$: hermes = (($models ?? []) as any[]).find((m) => isHermesAgentModel(m, $config?.hermes_agent_model_ids)) ?? null;
	let modelsChecked = false;
	$: uploading = attachments.some((a) => a.uploading);
	$: musicReady = music && !music.uploading && music.id ? music : null;
	// MP3 做 MV: the song is the video (JIZURA / Remotion on the home PC); its lyrics, when the user has them
	$: isMv = settings.kind === 'mv';
	// 诗词: the MV is a poem read aloud (its text pasted in the lyrics box); kept while away on 普通视频
	$: isPoem = isMv && settings.mvContent === 'poem';
	let lyrics = '';
	// an MV is always as long as its song
	const setKind = (kind: VideoSettings['kind']) =>
		(settings = { ...settings, kind, ...(kind === 'mv' ? { musicFit: 'full' as const } : {}) });

	// the music is listed as music, not again as an attachment (a file handed over from a chat)
	$: ready = attachments.filter((a) => !a.uploading && a.id && a.id !== musicReady?.id);
	$: musicTooLong = !!music?.seconds && music.seconds > MUSIC_MAX_SECONDS;
	$: followsMusic = musicSetsLength(music, settings.musicFit);
	$: prepSettings = {
		...settings,
		attachments: ready.map((a) => ({ name: a.name, kind: a.kind })),
		assetCards: selectedAssetCards,
		music: musicReady ? { name: musicReady.name, seconds: musicReady.seconds } : null
	};
	$: prepFingerprint = JSON.stringify([
		videoSettingsText(prepSettings),
		ready.map((a) => a.id),
		selectedAssetCardIds,
		musicReady?.id
	]);
	$: prepStale = !!prepared && prepared.fingerprint !== prepFingerprint;
	$: briefOptions = {
		...prepSettings,
		...(isMv ? { musicFit: 'full' as const, lyrics } : {}),
		...(useOriginal ? { scriptSource: 'original' as const } : {}),
		prep: !useOriginal && prepared
			? {
					original: prepared.original,
					stale: prepStale,
					notes: prepared.result.notes,
					sources: prepared.result.sources,
					run: prepared.result.run ?? null
				}
			: null
	};
	$: brief = fitVideoBrief({ ...briefOptions, idea: isMv ? idea.trim() : idea.trim() || '（在左边写下想要的视频）' }, HANDOFF_TEXT_MAX);
	$: baseSentFiles = [
		...ready.map((a) => ({ id: a.id, name: a.name, type: a.kind === 'image' ? 'image' as const : 'file' as const })),
		...(musicReady ? [{ id: musicReady.id, name: musicReady.name, type: 'file' as const }] : [])
	];
	$: assetSentFiles = collectAssetVideoFiles(
		selectedAssetCards,
		baseSentFiles.map((f) => f.id)
	).map((f) => ({ id: f.id, name: f.name, type: 'image' as const }));
	$: sentFiles = [...baseSentFiles, ...assetSentFiles];
	$: originalKey = JSON.stringify([brief, sentFiles, ideaNote]);
	$: if (reviewedOriginal && reviewedOriginal !== originalKey) reviewedOriginal = '';
	$: lengthSummary = followsMusic
		? `跟音乐${music?.seconds ? ` ${clockLabel(music.seconds)}` : ''}`
		: `约 ${settings.seconds} 秒`;
	$: maker = VIDEO_MAKERS.find((m) => m.key === settings.maker) ?? VIDEO_MAKERS[0];
	$: place = VIDEO_PLACES.find((p) => p.key === settings.place) ?? VIDEO_PLACES[0];
	$: activeVoiceLabel = settings.voice ? `配音 · ${VIDEO_VOICES.find((v) => v.key === settings.voice)?.label ?? '自动'}` : '不配音';
	$: launchNodes = videoLaunchNodes({ mv: isMv, poem: isPoem, original: useOriginal, flow: scriptFlow ?? (flowReadFailed ? { approval: 'user' } : null), maker, place, sample: settings.sample !== false });
	// what 开始制作 will do (the read-outs beside it say with what)
	$: nextStep = isPoem
		? '诗词动画短片（画风随诗、全屏）· 跟朗诵一样长 · 同时记成一个对话'
		: isMv
		? '动画 MV（画风随歌、形式自动）· 跟歌一样长 · 同时记成一个对话'
		: `${useOriginal ? (approveFirst ? '确认原稿后制作，不再增强' : '按原脚本制作，不再增强') : scriptPending ? '先写剧本给你确认，确定后再制作' : !prepared || prepStale ? '开始后先增强需求再制作' : '按框里的需求制作'} · ${settings.rhythm && settings.rhythm !== 'auto' ? '使用所选剪辑节奏，画风按剧本自动选' : '做法、节奏与画风按剧本自动选'} · 同时记成一个对话`;
	$: liveTasks = tasks.filter((t) => videoTaskLive(t)).length;

	// 家里电脑在不在线: read when the page opens, when returning to the tab (>=30 s throttle), or on click;
	// the host checks every 30 s.
	let pc: PcStatus | null = null;
	let pcFetchedAt = 0;
	let pcRefreshing = false;
	const refreshPcStatus = async (force = false) => {
		if (destroyed || pcRefreshing) return;
		if (!force && Date.now() - pcFetchedAt < 30_000) return;
		pcRefreshing = true;
		try {
			const next = await getPcStatus(localStorage.token);
			if (!destroyed) {
				pc = next;
				pcFetchedAt = Date.now();
			}
		} catch {
			if (!destroyed && !pc) pc = { state: 'unknown', checkedAt: null };
		} finally {
			pcRefreshing = false;
		}
	};
	$: blocked = !hermes
		? modelsChecked
			? $user?.role === 'admin'
				? '还没有可用的 Hermes 模型：到「设置 → 模型接口」添加 Hermes 后才能做视频'
				: '视频需要管理员为你开通 Hermes，开通前不能提交'
			: '正在读取模型…'
		: waitingForFlow
			? '正在读取剧本流程…'
		: preparing
			? '正在增强需求…'
		: uploading
			? '附件还在上传'
			: validatingMusic
				? '正在检查音频，请稍候'
			: music?.uploading
				? (isPoem ? '朗诵音频还在上传' : isMv ? '歌曲还在上传' : '背景音乐还在上传')
				: isMv && !musicReady
				? (isPoem ? '先选朗诵音频（MP3、M4A、WAV）' : '先选一首歌（MP3、M4A、WAV）')
				: !isMv && !idea.trim()
				? '先写下想要的视频'
				: brief.length > HANDOFF_TEXT_MAX ? '需求较长，请精简后再制作' : '';

	const saveSettings = () => {
		try {
			localStorage.setItem(SETTINGS_KEY, serializeVideoSettings(settings));
		} catch {
			/* private mode: the choices just are not remembered */
		}
	};

	// One tab and one signed-in account. Store only server IDs and editable text, never
	// blob URLs, file bytes or authentication. startVideoTask still checks every file permission.
	const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
	const isStoredAttachment = (value: unknown): value is Pick<Attachment, 'id' | 'name' | 'kind'> => {
		const f = value as Partial<Attachment> | null;
		return !!f && isId(f.id) && typeof f.name === 'string' && ['image', 'video', 'audio', 'file'].includes(f.kind ?? '');
	};
	const readDraft = () => {
		if (!draftOwner) return;
		try {
			const d = JSON.parse(sessionStorage.getItem(draftKey()) || 'null');
			if (!d || d.v !== 1 || typeof d.idea !== 'string') return;
			idea = d.idea;
			scriptMode = d.scriptMode === 'original' ? 'original' : 'flow';
			originalEdit = typeof d.originalEdit === 'string' ? d.originalEdit : null;
			enhancedEdit = typeof d.enhancedEdit === 'string' ? d.enhancedEdit : null;
			ideaNote = $user?.role === 'admin' && validIdeaPath(d.ideaNote) ? d.ideaNote : '';
			scriptFeedback = typeof d.feedback === 'string' ? d.feedback : '';
			lyrics = typeof d.lyrics === 'string' ? d.lyrics : '';
			if (d.settings) settings = normalizeVideoSettings(d.settings);
			prepared = d.prepared && typeof d.prepared.original === 'string' && typeof d.prepared.result?.idea === 'string'
				&& Array.isArray(d.prepared.result.sources) ? d.prepared : null;
			origin = d.origin && isId(d.origin.id) ? d.origin : null;
			const files: unknown[] = Array.isArray(d.files) ? d.files : [];
			attachments = files.filter(isStoredAttachment)
				.slice(0, MAX_ATTACHMENTS).map((f) => ({ id: f.id, key: f.id, name: f.name, kind: f.kind, preview: f.kind === 'image' ? fileUrl(f.id) : undefined }));
			if (isId(d.music?.id)) music = { id: d.music.id, name: d.music.name, size: d.music.size, seconds: d.music.seconds, key: ++musicPick, url: fileUrl(d.music.id) };
			missingUploads = d.missing === true;
			restoredDraft = true;
		} catch { /* Invalid or unavailable session storage: keep the editor usable. */ }
	};
	const persistDraft = () => {
		if (!draftReady || !draftOwner || draftOwner !== $user?.id) return;
		try {
			const files = attachments.filter(a => !a.uploading && isId(a.id)).map(({id, name, kind}) => ({id, name, kind}));
			const song = music && !music.uploading && isId(music.id) ? {id: music.id, name: music.name, size: music.size, seconds: music.seconds} : null;
			const missing = missingUploads || attachments.some(a => a.uploading) || !!validatingMusic || !!music?.uploading;
			if (!(ideaNote || idea || lyrics || scriptFeedback || prepared || files.length || missing || (song && song.id !== retainedMusicId))) {
				if (lastWrittenDraft !== null) sessionStorage.removeItem(draftKey());
				lastWrittenDraft = null;
				return;
			}
			const next = JSON.stringify({ v: 1, idea, ideaNote, prepared, scriptMode, originalEdit, enhancedEdit, feedback: scriptFeedback, lyrics, origin,
				settings: JSON.parse(serializeVideoSettings(settings)), files, music: song, missing });
			if (next !== lastWrittenDraft) sessionStorage.setItem(draftKey(), next);
			lastWrittenDraft = next;
		} catch { /* quota/private browsing must not block editing or submission */ }
	};

	const rememberJob = (id: string | null, original = '', fingerprint = '') => {
		try {
			if (!draftOwner) return;
			if (id) sessionStorage.setItem(ownedKey(PREP_JOB_KEY), JSON.stringify({ id, original, fingerprint }));
			else sessionStorage.removeItem(ownedKey(PREP_JOB_KEY));
		} catch {
			/* not resumed after a visit elsewhere */
		}
	};

	/** The job read until it ends; its text into the box when it is done. Returns how it ended
	 * ('stopped': cancelled here, or the page went away). */
	const followPrep = async (job: StudioPrepJob, original: string, fingerprint: string): Promise<'done' | 'failed' | 'stopped'> => {
		const epoch = ++prepFollowEpoch;
		prepJob = job;
		const ended = await waitForPrep(localStorage.token, job, {
			onUpdate: (current) => {
				if (epoch === prepFollowEpoch && prepJob?.id === job.id) prepJob = current;
			},
			stopped: () => destroyed || epoch !== prepFollowEpoch || prepJob?.id !== job.id
		});
		if (destroyed || epoch !== prepFollowEpoch || prepJob?.id !== job.id) return 'stopped';
		rememberJob(null);
		if (ended.status === 'cancelled') return 'stopped';
		if (ended.status === 'done' && ended.result) {
			prepared = { result: ended.result, original, model: ended.model, fingerprint };
			originalEdit = enhancedEdit = null;
			idea = ended.result.idea;
			prepJob = null;
			return 'done';
		}
		prepJob = ended;
		return 'failed';
	};

	/** `revision`: the user's changes to the script in the box (视频剧本流程「我来拍板」). */
	const runPrep = async (
		revision: Pick<StudioPrepForm, 'draft' | 'feedback' | 'previous'> | null = null
	): Promise<'done' | 'failed' | 'stopped'> => {
		const original = prepared?.original || idea.trim();
		const requestIdea = revision ? original.slice(0, 6000) : videoPrepIdea(idea, briefOptions.prep);
		if (requestIdea.length > 6000) { toast.error('需求较长，请精简后再增强'); return 'failed'; }
		const fingerprint = prepFingerprint;
		let job: StudioPrepJob;
		prepStarting = true;
		try {
			job = await startStudioPrep(localStorage.token, {
				kind: 'video',
				idea: requestIdea,
				settings: videoSettingsText(briefOptions),
				research: prepOptions.research,
				deeper: prepOptions.deeper,
				...(revision ?? {})
			});
		} catch (error) {
			prepJob = { id: '', kind: 'video', status: 'error', idea: original, steps: [], run: null, result: null, error: prepErrorText(error), model: '', createdAt: Date.now() };
			return 'failed';
		} finally {
			prepStarting = false;
		}
		rememberJob(job.id, original, fingerprint);
		return followPrep(job, original, fingerprint);
	};

	/** ✨ 增强: the enhanced request into the box, to read and change before 开始制作. */
	const enhance = async () => {
		if (validatingMusic || music?.uploading || preparing || starting || checkingReceipt || launch || badReceipt || !sameOwner() || !idea.trim()) return;
		if ((await runPrep()) === 'failed' && prepJob?.error) toast.error(prepJob.error);
	};

	/** 「按意见改」: the writer revises the script in the box as the user asks. */
	const reviseScript = async () => {
		const feedback = scriptFeedback.trim();
		if (validatingMusic || music?.uploading || preparing || starting || checkingReceipt || launch || badReceipt || !sameOwner() || !prepared || !feedback || !idea.trim()) return;
		const how = await runPrep({ draft: idea.trim().slice(0, 6000), feedback, previous: prepared.result });
		if (how === 'done') {
			scriptFeedback = '';
			toast.success('已按你的意见改好，看看需求框；满意就点「开始制作」');
		} else if (how === 'failed' && prepJob?.error) toast.error(prepJob.error);
	};

	const cancelPrep = () => {
		if (!prepJob?.id) return;
		prepFollowEpoch++;
		cancelReceipt.begin(prepJob.id, idea);
	};

	const undoPrep = () => {
		if (!prepared) return;
		idea = prepared.original;
		prepared = null;
		ideaBox?.focus();
	};

	const addFiles = async (list: Iterable<File> | null | undefined) => {
		const picked = Array.from(list ?? []);
		const room = MAX_ATTACHMENTS - attachments.length;
		if (picked.length > room) toast.info(`最多 ${MAX_ATTACHMENTS} 个附件`);
		await Promise.all(
			picked.slice(0, Math.max(0, room)).map(async (file) => {
				const kind = attachmentKind(file.type, file.name);
				const item: Attachment = {
					key: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`,
					id: '',
					name: file.name,
					kind,
					preview: kind === 'image' ? URL.createObjectURL(file) : undefined,
					uploading: true,
					progress: 0
				};
				attachments = [...attachments, item];
				try {
					// Hermes and the runners read the original file on the host: nothing to extract here
					// (the chat uploads for Hermes the same way).
					const { file: stored } = await uploadFileReliably(localStorage.token, file, {
						process: false,
						onProgress: ({ percent }) => {
							if (!item.uploading || item.progress === percent) return;
							item.progress = percent;
							attachments = attachments;
						}
					});
					if (!stored?.id) throw new Error('upload failed');
					item.id = stored.id;
					item.uploading = false;
					delete item.progress;
					attachments = attachments;
				} catch (error) {
					console.warn('video studio upload failed', error);
					if (item.preview) URL.revokeObjectURL(item.preview);
					attachments = attachments.filter((a) => a !== item);
					toast.error(`「${file.name}」上传失败`);
				}
			})
		);
	};

	/** Whether the browser can play *src*, and its length when it says. */
	const readAudio = (src: string, signal: AbortSignal, ms = 15_000): Promise<{ playable: boolean; seconds: number | null }> =>
		new Promise((resolve) => {
			if (typeof Audio === 'undefined') return resolve({ playable: true, seconds: null });
			const audio = new Audio();
			let settled = false;
			const done = (playable: boolean) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				signal.removeEventListener('abort', abort);
				const seconds = playable && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null;
				audio.onloadedmetadata = null;
				audio.onerror = null;
				audio.removeAttribute('src');
				audio.load?.();
				resolve({ playable, seconds });
			};
			const abort = () => done(false);
			const timer = setTimeout(abort, ms);
			signal.addEventListener('abort', abort, { once: true });
			if (signal.aborted) return abort();
			audio.preload = 'metadata';
			audio.onloadedmetadata = () => done(true);
			audio.onerror = () => done(false);
			audio.src = src;
		});

	const clearMusic = () => {
		if (music?.url.startsWith('blob:')) URL.revokeObjectURL(music.url);
		music = null;
	};

	const dropMusic = () => {
		musicPick++;
		musicRequest?.abort();
		musicRequest = null;
		validatingMusic = '';
		clearMusic();
	};
	$: if (draftOwner && draftOwner !== $user?.id && (music || validatingMusic)) dropMusic();

	/** Reserve the selection before the first await. An older read/upload cannot become the
	 * current song, even if it finishes after a newer local or library selection. */
	const uploadMusic = async (file: File | null | undefined) => {
		if (!file || !sameOwner()) return;
		const pick = ++musicPick;
		musicRequest?.abort();
		if (music?.uploading) clearMusic();
		const controller = (musicRequest = new AbortController());
		const current = () => pick === musicPick && !destroyed && sameOwner();
		validatingMusic = file.name || '音频';
		let probeUrl = '';
		try {
			const head = new Uint8Array(await file.slice(0, MUSIC_HEAD_BYTES).arrayBuffer().catch(() => new ArrayBuffer(0)));
			if (!current()) return;
			const problem = musicFileProblem(file, head);
			if (problem) { toast.error(problem); return; }

			probeUrl = URL.createObjectURL(file);
			const { playable, seconds } = await readAudio(probeUrl, controller.signal);
			if (!current()) return;
			if (!playable) { toast.error(`「${file.name}」放不出来，换一个 MP3、M4A 或 WAV 试试`); return; }

			clearMusic();
			const item: Music = { key: pick, id: '', name: file.name, size: file.size, seconds, url: probeUrl, uploading: true, progress: 0 };
			music = item;
			probeUrl = ''; // preview ownership transferred to the selected item
			validatingMusic = '';
			const { file: stored } = await uploadFileReliably(localStorage.token, file, {
				process: false,
				signal: controller.signal,
				onProgress: ({ percent }) => {
					if (!current() || item.progress === percent) return;
					item.progress = percent;
					music = item;
				}
			});
			if (!current()) return;
			if (!stored?.id) throw new Error('upload failed');
			item.id = stored.id;
			item.uploading = false;
			delete item.progress;
			music = item;
			recentRevision++; recentLoading = recentError = false;
			recentMusic = [
				{ id: stored.id, name: file.name, size: file.size, createdAt: Date.now() },
				...recentMusic.filter((m) => m.id !== stored.id)
			];
		} catch {
			if (!current()) return;
			if (music?.key === pick) clearMusic();
			toast.error(`「${file.name}」上传失败`);
		} finally {
			if (probeUrl) URL.revokeObjectURL(probeUrl);
			if (musicRequest === controller) {
				validatingMusic = '';
				musicRequest = null;
			}
		}
	};

	/** An MP3 uploaded before: let the rendered <audio> player read its metadata directly so the
	 * browser never opens two concurrent range requests for the same URL (which hits Chromium's
	 * 20 s HTTP cache lock timeout and makes a second probe time out). */
	const pickMusic = (picked: MusicFile) => {
		if (!sameOwner()) return;
		dropMusic();
		const key = musicPick;
		music = {
			key,
			id: picked.id,
			name: picked.name,
			size: picked.size,
			seconds: null,
			reading: true,
			url: fileUrl(picked.id)
		};
	};

	const onMusicMetadata = (key: number, node: HTMLAudioElement | null) => {
		if (!music || music.key !== key) return;
		const duration = node?.duration;
		const seconds = typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : music.seconds;
		music = { ...music, seconds, reading: false };
	};

	const onMusicError = (key: number) => {
		if (!music || music.key !== key || music.url.startsWith('blob:')) return;
		const name = music.name;
		if (validatingMusic) { clearMusic(); return; }
		dropMusic();
		toast.error(`「${name}」读不出来，换一首或重新上传`);
	};

	const musicPlayer = (node: HTMLAudioElement, key: number) => {
		if (node.readyState >= 1) onMusicMetadata(key, node);
		return {
			destroy: () => {
				node.pause?.();
				node.removeAttribute('src');
				node.load?.();
			}
		};
	};

	// 「跟随音乐」 among the lengths: the video as long as the MP3 (picked here when there is none yet)
	const followMusic = () => {
		settings = { ...settings, musicFit: 'full' };
		if (!music) musicInput?.click();
	};

	const setLength = (seconds: number) => {
		// with music, a length means: cut the music to it
		settings = { ...settings, seconds, ...(music ? { musicFit: 'trim' as const } : {}) };
	};

	const removeAttachment = (item: Attachment) => {
		if (item.preview) URL.revokeObjectURL(item.preview);
		// The file stays on the server: it may have come from a chat (a handoff), and an upload
		// left behind costs little.
		attachments = attachments.filter((a) => a !== item);
	};

	let starting = false;
	let launch: VideoSubmission | null = null;
	let badReceipt = false;
	let checkingReceipt = false;
	let launchNotice = '';
	let confirmAnother = false;
	const sameOwner = () => !!draftOwner && draftOwner === $user?.id;
	function syncLaunch() {
		if (destroyed || !sameOwner()) return;
		try {
			launch = readSubmission(draftOwner);
			badReceipt = false;
		} catch {
			badReceipt = true;
			launchNotice = '本地提交记录不可读取；请先在制作任务里核对。';
		}
	}
	function record(old: VideoSubmission | null, next: VideoSubmission | null) {
		if (!sameOwner()) return false;
		try {
			const changed = replaceSubmission(draftOwner, old, next);
			syncLaunch();
			return changed;
		} catch {
			if (!destroyed) toast.error('无法保存提交回执，为避免重复制作，本次不会继续发送。请检查浏览器存储。');
			return false;
		}
	}
	function anotherVersion() {
		if (starting || checkingReceipt || !sameOwner()) return;
		if (!confirmAnother) { confirmAnother = true; return; }
		if (badReceipt) {
			try { sessionStorage.removeItem(submissionKey(draftOwner)); } catch { return; }
			syncLaunch();
		} else if (!record(launch, null)) return;
		confirmAnother = false;
		launchNotice = '';
		toast.info('草稿已保留；只有再点开始制作才会提交新任务。');
	}

	// Resolving an old key never consumes a newer edit, including changed settings or files.
	async function acceptTask(entry: VideoSubmission, task: VideoTask, recovered: boolean) {
		if (destroyed || !sameOwner() || !task?.chatId || !record(entry, null)) return;
		launchNotice = '';
		confirmAnother = false;
		if (recovered) focusTask = task.chatId;
		tasks = [task, ...tasks.filter((t) => t.chatId !== task.chatId)];
		watchTasks();
		if (task.state === 'failed' || task.state === 'stopped') {
			toast.error(`制作未继续：${task.error || task.now || '请打开任务对话查看'}。草稿和素材已保留`);
			return;
		}
		persistDraft();
		if (entry.draftHash && draftHash(lastWrittenDraft ?? null) === entry.draftHash) {
			resetScriptChoice();
			ideaNote = idea = lyrics = scriptFeedback = '';
			prepared = null;
			origin = null;
			restoredDraft = missingUploads = false;
			retainedMusicId = musicReady?.id || '';
			attachments.forEach((a) => a.preview?.startsWith('blob:') && URL.revokeObjectURL(a.preview));
			attachments = [];
		}
		toast.success(recovered ? '已找回原任务，没有另开一份' : '已开始制作：进度在「制作任务」里，也可以打开对话看');
		await tick();
		document.querySelector(`[data-video-task="${task.chatId}"]`)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
	}

	async function postRecorded(entry: VideoSubmission, recovered: boolean) {
		try {
			const task = await startVideoTask(localStorage.token, entry.form);
			if (!task?.chatId || !task.state) throw new Error('未收到有效任务回执');
			await acceptTask(entry, task, recovered);
		} catch (error) {
			if (destroyed || !sameOwner()) return;
			const status = (error as {status?: number})?.status;
			if (status && [400, 404, 413, 422].includes(status)) {
				record(entry, null);
				toast.error(`没能开始制作：${(error as any)?.detail ?? '请检查需求'}`);
			} else {
				launchNotice = '未能确认提交结果。请找回原任务，不要重新制作。';
				toast.warning(launchNotice);
			}
		}
	}

	/** On mount only look up the key. Resending a missing key is always a user action and
	 * replays the frozen POST body (including its prep ID), not the current form. */
	async function recoverLaunch(allowResend = false) {
		if (destroyed || !sameOwner() || checkingReceipt || starting) return;
		syncLaunch();
		const entry = launch;
		if (!entry || badReceipt) return;
		if (entry.phase === 'prep' && !allowResend) return;
		checkingReceipt = true;
		try {
			const receipt = await getVideoReceipt(localStorage.token, entry.form.client_key);
			if (destroyed || !sameOwner()) return;
			const latest = readSubmission(draftOwner);
			if (latest?.form.client_key !== entry.form.client_key || latest.phase !== entry.phase) { syncLaunch(); return; }
			if (receipt?.status === 'found' && receipt.task?.chatId && receipt.task.state && Array.isArray(receipt.task.videos)) {
				await acceptTask(entry, receipt.task, true);
			} else if (receipt?.status === 'pending') {
				launchNotice = '服务端已接单，任务编号尚未确认。稍后再查，不会重复提交。';
			} else if (receipt?.status === 'missing' && allowResend) {
				const send: VideoSubmission = { ...entry, phase: 'submit' };
				if (record(entry, send)) await postRecorded(send, true);
			} else if (receipt?.status === 'missing') {
				launchNotice = '尚未查到任务；可用原提交编号继续，不会重复增强。';
			} else throw new Error('invalid receipt');
		} catch {
			if (!destroyed && sameOwner()) launchNotice = '暂时无法查询原任务，本次没有重新提交。';
		} finally { checkingReceipt = false; }
	}

	const start = async () => {
		if (validatingMusic || music?.uploading || !sameOwner() || starting || checkingReceipt) return;
		syncLaunch();
		// Enter/Ctrl+Enter on an edited draft must not resend an older submission.
		if (badReceipt || launch) return;
		if (blocked || !hermes) return;
		if (useOriginal && approveFirst && reviewedOriginal !== originalKey) {
			reviewedOriginal = originalKey;
			return; // An explicit second confirmation, never a write or a charge.
		}
		saveSettings();
		const snapshot = { ...briefOptions, idea, ideaNote: $user?.role === 'admin' ? ideaNote : '' };
		const clickKey = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
		const snapshotFiles = sentFiles;
		const needsPrep = !isMv && !useOriginal && (!prepared || prepStale);
		const requestIdea = videoPrepIdea(idea, snapshot.prep);
		if (needsPrep && requestIdea.length > 6000) { toast.error('需求较长，请精简后再增强'); return; }
		if (fitVideoBrief({ ...snapshot, prepJob: needsPrep ? 'a'.repeat(32) : null }, HANDOFF_TEXT_MAX).length > HANDOFF_TEXT_MAX) {
			toast.error('需求较长，请精简后再制作'); return;
		}
		if (approveFirst && needsPrep) {
			if (preparing) return;
			const how = await runPrep();
			if (how === 'done') toast.success('剧本写好了，在需求框里：可以直接改字或写意见让它改，满意再点「开始制作」');
			else if (how === 'failed' && prepJob?.error) toast.error(prepJob.error);
			return;
		}
		persistDraft();
		const form = (prepJob: string | null): VideoStartForm => ({
			brief: fitVideoBrief({ ...snapshot, prepJob }, HANDOFF_TEXT_MAX),
			idea: (snapshot.prep?.original || snapshot.idea).trim(),
			...(snapshot.ideaNote ? { idea_note: snapshot.ideaNote } : {}),
			files: snapshotFiles, maker: snapshot.maker, client_key: clickKey
		});
		let entry: VideoSubmission = { v: 1, phase: needsPrep ? 'prep' : 'submit', form: form(null), draftHash: draftHash(lastWrittenDraft ?? null) };
		if (!record(null, entry)) return;
		starting = true;
		try {
			if (needsPrep) {
				let prepId: string | null = null;
				try {
					const job = await startStudioPrep(localStorage.token, {
						kind: 'video', idea: requestIdea, settings: videoSettingsText(snapshot),
						research: prepOptions.research, deeper: prepOptions.deeper
					});
					if (!isId(job?.id)) throw new Error('missing prep ID');
					prepId = job.id;
				} catch (error) {
					// A lost response does not tell us whether enhancement already started.
					const status = (error as {status?: number})?.status;
					if (!status || ![400, 422].includes(status)) {
						if (!destroyed && sameOwner()) launchNotice = '增强回执未确认，未发送制作请求。可以用原文继续，不会再增强一次。';
						return;
					}
					if (!destroyed) toast.warning(`${prepErrorText(error)}，按原文制作`);
				}
				const next: VideoSubmission = { ...entry, phase: 'submit', form: form(prepId) };
				// Save a late prep acknowledgment, but do not start background work after leaving.
				if (!record(entry, next)) return;
				entry = next;
			}
			if (!destroyed && sameOwner()) await postRecorded(entry, false);
		} finally { starting = false; }
	};

	// ---- 制作任务: the videos started here, followed to the end -----------------------------------
	const TASKS_SHOWN = 6;
	let tasks: VideoTask[] = [];
	let tasksTimer: ReturnType<typeof setTimeout> | null = null;
	let stoppingTask = '';
	// ?task=<chat id>: the chat's card led here; that task is shown with a ring
	let focusTask = '';
	let showTaskHistory = false;
	let historyShown = TASKS_SHOWN;
	let tasksIndexed = false;
	let taskAnchor: string | null = null;
	let taskNotice = '';
	let focusMissing = false;
	let readingTasks = false;
	// Keep work that needs attention visible; finished tasks remain available on demand.
	$: historyTasks = tasks.filter(
		(t) => (t.state === 'done' || t.state === 'stopped') && t.chatId !== focusTask
	);
	$: visibleTasks = tasks.filter((t) => !historyTasks.includes(t));

	const watchTasks = () => {
		if (tasksTimer) clearTimeout(tasksTimer);
		tasksTimer = null;
		if (destroyed || !tasks.some((t) => videoTaskLive(t) || videoTaskCovering(t))) return;
		const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
		// only runners at work, or only covers being drawn: slower
		const quiet = !tasks.some((t) => t.state === 'running');
		tasksTimer = setTimeout(loadTasks, hidden ? 30000 : quiet ? 10000 : 3000);
	};

	let taskRead = 0;
	const loadTasks = async (rescan = false): Promise<void> => {
		const read = ++taskRead;
		const before = tasks;
		const token = localStorage.token;
		const current = () => !destroyed && read === taskRead && sameOwner();
		readingTasks = true;
		try {
			const result = await loadVideoTaskSnapshot(before, rescan ? null : taskAnchor, focusTask,
				cursor => getVideoTaskPage(token, cursor), id => getVideoTask(token, id), current);
			if (!result || !current()) return;
			const list = result.tasks;
			// A start/stop/delete receipt replaced our snapshot while this GET was in flight.
			// Keep the confirmed cards and read the list again; never replay the action.
			if (tasks !== before) return loadTasks(rescan);
			const received = list.some((t) => {
				const previous = tasks.find((o) => o.chatId === t.chatId);
				return (previous && previous.state !== 'done' && t.state === 'done') ||
					t.videos.some((v) => !previous?.videos.some((o) => v.id === o.id));
			});
			tasks = list;
			tasksIndexed = true;
			taskAnchor = result.anchor;
			focusMissing = result.focusMissing;
			taskNotice = result.partial ? '部分任务暂时无法读取，列表可能不完整。' : '';
			// Imported versions belong in the library even before their final report.
			if (received && libraryLoaded) void refreshCovers(true);
			else if (libraryLoaded && list.some((t) => t.videos.some((v) => videos.some((o) => o.id === v.id && o.coverStatus !== v.coverStatus))))
				void refreshCovers(false, list.flatMap(t => t.videos.filter(v => videos.some(o => o.id === v.id && o.coverStatus !== v.coverStatus)).map(v => v.id)));
		} catch (error) {
			if (current()) taskNotice = '暂时读不到制作任务，不能据此判断是否还在运行。';
		} finally {
			if (read === taskRead) readingTasks = false;
		}
		if (!destroyed && read === taskRead) watchTasks();
	};

	const stopTask = async (task: VideoTask) => {
		if (stoppingTask || !task.stopRef) return;
		stoppingTask = task.chatId;
		try {
			const stopped = await stopVideoTask(localStorage.token, task.chatId, task.stopRef);
			tasks = tasks.map((t) => (t.chatId === stopped.chatId ? stopped : t));
		} catch (error) {
			const detail = error && typeof error === 'object' && 'detail' in error ? error.detail : error;
			toast.error(String(detail));
			void loadTasks();
		} finally {
			stoppingTask = '';
		}
		watchTasks();
	};

	// an answer from a card (画面小样, a question, another version) started the task's next round
	const taskUpdated = (task: VideoTask) => {
		tasks = tasks.map((t) => (t.chatId === task.chatId ? task : t));
		watchTasks();
	};

	/** the card in the library says how many notes its video has */
	const notesCounted = ({ id, count }: { id: string; count: number }) => {
		if (videos.some((video) => video.id === id && (video.noteCount ?? 0) !== count))
			videos = videos.map((video) => (video.id === id ? { ...video, noteCount: count } : video));
	};

	// back on this tab: refresh live tasks and throttled PC status
	const onVisibility = () => {
		if (document.visibilityState !== 'visible') return;
		void loadTasks(true);
		void refreshPcStatus();
	};

	const onKeydown = (event: KeyboardEvent) => {
		if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
			event.preventDefault();
			start();
		}
	};

	// ---- library -------------------------------------------------------------------------------
	let videos: LibraryVideo[] = [];
	let next: string | null = null;
	let loadingMore = false;
	let libraryLoaded = false;
	let libraryRead = 0;
	let libraryError = false;
	let libraryLoading = false;
	let query = '';
	let asked = '';
	let searchTimer: ReturnType<typeof setTimeout> | null = null;
	let playing: LibraryVideo | null = null;
	let playerOpen = false;
	let player: HTMLVideoElement;
	// Reusable asset cards (#112)
	let assetCards: StudioAssetCard[] = [];
	let assetCardsLoaded = false;
	let assetCardsLoading = false;
	let selectedAssetCardIds: string[] = [];
	let assetPickerOpen = false;
	let assetModalOpen = false;
	let assetModalInitImage: AssetCardImage | null = null;
	let assetModalInitDesc = '';
	$: selectedAssetCards = assetCards.filter((card) => selectedAssetCardIds.includes(card.id));

	const ensureAssetCards = async () => {
		if (assetCardsLoaded || assetCardsLoading) return;
		assetCardsLoading = true;
		try {
			const rows = await getImageStudioItems(localStorage.token, 'asset_card');
			assetCards = normalizeAssetCardRows(rows);
			assetCardsLoaded = true;
		} catch (error) {
			console.warn('Failed to load asset cards', error);
		} finally {
			assetCardsLoading = false;
		}
	};

	const openAssetPicker = () => {
		assetPickerOpen = true;
		void ensureAssetCards();
	};

	const onAssetCardSaved = (event: CustomEvent<StudioAssetCard>) => {
		const card = event.detail;
		const exists = assetCards.some((c) => c.id === card.id);
		assetCards = exists
			? assetCards.map((c) => (c.id === card.id ? card : c)).sort((a, b) => b.updatedAt - a.updatedAt)
			: [card, ...assetCards];
		if (!selectedAssetCardIds.includes(card.id)) {
			selectedAssetCardIds = [...selectedAssetCardIds, card.id];
		}
	};

	// Frame capture & server-side trim (#113)
	let capturingFrame = false;
	let capturedFrame: { url: string; fileId: string; stamp: string; studioHref: string } | null = null;
	let trimOpen = false;
	let trimTarget: LibraryVideo | null = null;

	const openTrim = (video: LibraryVideo) => {
		trimTarget = video;
		trimOpen = true;
	};

	const onVideoTrimmed = (event: CustomEvent<LibraryVideo>) => {
		const created = event.detail;
		if (!created?.id) return;
		videos = [created, ...videos.filter((v) => v.id !== created.id)];
		playing = created;
		playerOpen = true;
	};

	const captureCurrentFrame = async () => {
		if (!playing || !player || capturingFrame) return;
		const vw = player.videoWidth || 0;
		const vh = player.videoHeight || 0;
		if (!vw || !vh) {
			toast.error('请等视频画面加载出来后再截帧');
			return;
		}
		capturingFrame = true;
		try {
			const stamp = formatTimecode(player.currentTime || 0);
			const scaled = scaleForCanvas(vw, vh);
			const canvas = document.createElement('canvas');
			canvas.width = scaled.width;
			canvas.height = scaled.height;
			const ctx = canvas.getContext('2d');
			if (!ctx) throw new Error('浏览器不支持截帧导出');
			ctx.drawImage(player, 0, 0, scaled.width, scaled.height);
			const blob = await new Promise<Blob | null>((resolve) =>
				canvas.toBlob((b) => resolve(b), 'image/png')
			);
			if (!blob) throw new Error('截帧导出失败');
			const title = videoTitle(playing);
			const safeBase = title.replace(/[^\u4e00-\u9fa5A-Za-z0-9_-]+/g, '_').slice(0, 24) || 'frame';
			const file = new File([blob], `${safeBase}_${stamp.replace(/[:.]/g, '-')}.png`, {
				type: 'image/png'
			});
			const { file: uploaded } = await uploadFileReliably(localStorage.token, file, {
				process: false
			});
			if (!uploaded?.id) throw new Error('上传截帧失败');
			const url = `${WEBUI_API_BASE_URL}/files/${uploaded.id}/content`;
			const now = Date.now();
			const entry: GalleryImage = {
				id: `gallery_vframe_${now}_${Math.random().toString(36).slice(2, 6)}`,
				url,
				title: `${title} · ${stamp}`,
				prompt: `来自视频《${title}》${stamp} 截帧`,
				model: '视频截帧',
				size: `${scaled.width}x${scaled.height}`,
				createdAt: now,
				tags: ['视频截帧']
			};
			await upsertImageStudioItems(localStorage.token, toImageStudioItemForms('gallery', [entry]));
			capturedFrame = {
				url,
				fileId: uploaded.id,
				stamp,
				studioHref: studioUrlForImage(url, `基于视频《${title}》${stamp} 画面继续创作`) || '/workspace/images?tab=workbench'
			};
			toast.success(`已截取 ${stamp} 画面并存入生图图库`);
		} catch (error) {
			console.warn('Video frame capture failed', error);
			toast.error(error instanceof Error ? error.message : '截帧失败');
		} finally {
			capturingFrame = false;
		}
	};
	// Track portrait (9:16 Douyin) video posters so their big titles are never cropped in 16:9 tiles
	let portraitIds: Record<string, boolean> = {};
	const markPosterShape = (id: string, event: Event) => {
		const img = event.currentTarget as HTMLImageElement | null;
		if (img && img.naturalHeight > img.naturalWidth * 1.05 && !portraitIds[id]) {
			portraitIds = { ...portraitIds, [id]: true };
		}
	};
	$: if (!playerOpen) {
		playing = null;
		hunting = null;
		capturedFrame = null;
	}
	const play = (video: LibraryVideo) => {
		playing = video;
		hunting = null;
		capturedFrame = null;
		playerOpen = true;
	};

	// 找茬审片 (orbit/VideoHunt.svelte): the version just made, watched by oneself before 自动审片's list
	let hunting: VideoTask | null = null;
	let huntPassed = '';
	const startHunt = (task: VideoTask) => {
		const one = task.videos.find((v) => task.review?.fileIds.includes(v.fileId)) ?? task.videos[0];
		if (!one) return;
		play({ ...one, origin: 'runner', chatId: task.chatId });
		hunting = task;
	};
	$: playingTask = (playing && tasks.find((t) => t.chatId === playing?.chatId)) || null;
	$: huntOffered =
		!hunting && $playOn && !$offPlays.has('hunt') && !!draftOwner && huntable(playingTask) && !!playing &&
		!!playingTask?.review?.fileIds.includes(playing.fileId) &&
		(playingTask.endedAt ?? 0) > Date.now() / 1000 - 13 * 86400 && huntPassed !== huntId(playingTask);
	// 今日三件事 counts a video watched to its end
	const watchedOut = () => {
		if (!playing || !$playOn || !draftOwner) return;
		const { fileId } = playing;
		void import('$lib/components/orbit/review-day').then((m) => m.noteReviewed(draftOwner, fileId)).catch(() => {});
	};

	let openingVideo = '';
	const openLinkedVideo = async (id: string) => {
		openingVideo = id;
		try {
			const { items } = await getVideoPage(localStorage.token, { id, limit: 1 });
			if (destroyed || !sameOwner() || linkedItem !== id) return;
			if (items[0]?.id === id) play(items[0]);
			else toast.error('这部成片已移除或无法访问');
		} catch {
			if (!destroyed && linkedItem === id) toast.error('未能打开成片，请重新搜索后重试');
		} finally {
			if (!destroyed && linkedItem === id) consumeWorkspaceItem(id);
		}
	};
	$: if (!linkedItem) openingVideo = '';
	else if (draftOwner && openingVideo !== linkedItem) void openLinkedVideo(linkedItem);

	const loadFirst = async () => {
		const q = query.trim(), read = ++libraryRead;
		if (q !== asked) { videos = []; next = null; }
		asked = q;
		libraryError = false;
		libraryLoading = true;
		const current = () => !destroyed && read === libraryRead && query.trim() === q && sameOwner();
		try {
			const page = await getVideoPage(localStorage.token, { limit: PAGE, q });
			if (!current()) return;
			videos = page.items;
			next = page.next;
		} catch {
			if (current()) libraryError = true;
		} finally {
			if (read === libraryRead && !destroyed) { libraryLoading = false; libraryLoaded = true; }
		}
	};

	// A delivered video may appear on the first page; a redrawn cover can be on any page.
	let coversTimer: ReturnType<typeof setTimeout> | null = null;
	const refreshCovers = async (includeNew = false, changed: string[] = []) => {
		const q = asked;
		try {
			const viewed = playing;
			if (includeNew) {
				const page = await getVideoPage(localStorage.token, { limit: PAGE, q });
				if (asked !== q || destroyed) return;
				const ids = new Set(page.items.map(v => v.id));
				if (!videos.some(v => ids.has(v.id))) next = page.next;
				videos = [...page.items, ...videos.filter(v => !ids.has(v.id))];
			} else {
				const updates = new Set(changed);
				const pending = new Map(videos.filter(v => v.coverStatus === 'generating' || updates.has(v.id)).map(v => [v.id, v]));
				if (viewed && !pending.has(viewed.id) && (viewed.coverStatus === 'generating' || updates.has(viewed.id))) {
					pending.set(viewed.id, viewed);
				}
				if (!pending.size) return;
				const rows = await getVideoCovers(localStorage.token, [...pending.keys()]);
				if (asked !== q || destroyed) return;
				const fresh = new Map(rows.map(row => [row.id, row]));
				videos = videos.flatMap(v => {
					if (pending.get(v.id) !== v) return [v]; // redrawn again/replaced since the read
					const row = fresh.get(v.id);
					return row ? [{ ...v, cover: row.cover, coverStatus: row.coverStatus, coverError: row.coverError }] : [];
				});
				if (viewed && playing === viewed && pending.has(viewed.id)) {
					const cover = fresh.get(viewed.id);
					if (!cover) playerOpen = false;
					else playing = { ...viewed, ...cover };
				}
			}
			if (viewed && playing === viewed) playing = videos.find(v => v.id === viewed.id) ?? viewed;
		} catch (error) {
			console.warn('video covers unavailable', error);
		} finally { watchCovers(); }
	};
	const watchCovers = () => {
		if (coversTimer) clearTimeout(coversTimer);
		coversTimer = null;
		if (!destroyed && drawingCovers) coversTimer = setTimeout(refreshCovers, 8000);
	};
	$: drawingCovers = playing?.coverStatus === 'generating' || videos.some((v) => v.coverStatus === 'generating');
	$: drawingCovers, watchCovers();

	let redrawing = '';
	const redrawCover = async (video: LibraryVideo) => {
		if (redrawing) return;
		redrawing = video.id;
		try {
			const row = await redrawVideoCover(localStorage.token, video.id);
			videos = videos.map((v) => (v.id === row.id ? { ...v, coverStatus: row.coverStatus, coverError: '' } : v));
			if (playing?.id === row.id) playing = { ...playing, coverStatus: row.coverStatus, coverError: '' };
			toast.success('正在生成封面，约 1–2 分钟（gpt-image 失败时改用 offiagy，会更久）');
		} catch (error) {
			toast.error(`${(error as any)?.detail ?? (error as Error)?.message ?? error}`);
		} finally {
			redrawing = '';
		}
	};

	const loadMore = async () => {
		if (loadingMore || !next) return;
		loadingMore = true;
		const q = asked;
		try {
			const page = await getVideoPage(localStorage.token, { limit: PAGE, before: next, q });
			if (asked !== q) return;
			const seen = new Set(videos.map((v) => v.id));
			videos = [...videos, ...page.items.filter((v) => !seen.has(v.id))];
			next = page.next;
		} catch (error) {
			console.warn('video library page failed', error);
			toast.error('加载失败');
		} finally {
			loadingMore = false;
		}
	};

	$: if (libraryLoaded && query.trim() !== asked) {
		if (searchTimer) clearTimeout(searchTimer);
		searchTimer = setTimeout(loadFirst, 300);
	}

	// 删除 asks first: what goes is gone for good (the files, to free the space)
	let ask = { show: false, title: '', message: '', run: async () => {} };
	const confirmThen = (title: string, message: string, run: () => Promise<void>) =>
		(ask = { show: true, title, message, run });
	const freedLabel = (bytes: number) => (bytes > 0 ? `，释放 ${formatFileSize(bytes)}` : '');

	const remove = (video: LibraryVideo) =>
		confirmThen(
			'删除视频文件',
			`彻底删除「${videoTitle(video)}」${video.size ? `（${formatFileSize(video.size)}）` : ''}和它的封面，释放空间。${video.chatId ? '对话里的这个视频之后也放不了了。' : ''}删除后不能恢复。`,
			async () => {
				try {
					const res = await deleteLibraryVideo(localStorage.token, video.id, true);
					videos = videos.filter((v) => v.id !== video.id);
					tasks = tasks.map((t) => ({ ...t, videos: t.videos.filter((v) => v.id !== video.id) }));
					if (playing?.id === video.id) playerOpen = false;
					toast.success(`已删除${freedLabel(res.freed)}`);
				} catch (error) {
					console.warn('video delete failed', error);
					toast.error(`删除失败：${(error as any)?.detail ?? (error as Error)?.message ?? error}`);
				}
			}
		);

	const removeMusic = (m: MusicFile) =>
		confirmThen('删除这首音乐', `仅删除这次上传的「${musicLabel(m, recentMusic)}」（${formatFileSize(m.size)}）。其他同名文件不受影响，删除后不能恢复。`, async () => {
			try {
				const res = await deleteMusicFile(localStorage.token, m.id);
				recentMusic = recentMusic.filter((r) => r.id !== m.id);
				recentRevision++; recentLoading = false;
				if (music?.id === m.id) dropMusic();
				toast.success(`已删除${freedLabel(res.freed)}`);
			} catch (error) {
				toast.error(`删除失败：${(error as any)?.detail ?? (error as Error)?.message ?? error}`);
			}
		});

	let deletingTask = '';
	const removeTask = (task: VideoTask) =>
		confirmThen(
			'删除任务',
			`删除「${task.title}」的对话${task.videos.length ? `和它做出的 ${task.videos.length} 个视频文件` : ''}，释放空间，删除后不能恢复。${task.pcVideos?.length ? '家里电脑上的成片不会删，需要的话在电脑上自己删。' : ''}`,
			async () => {
				deletingTask = task.chatId;
				try {
					const res = await deleteVideoTask(localStorage.token, task.chatId);
					if (res?.deleted !== true) throw new Error('未确认任务已删除，请刷新后重试。');
					tasks = tasks.filter((t) => t.chatId !== task.chatId);
					videos = videos.filter((v) => v.chatId !== task.chatId);
					toast.success(`已删除${freedLabel(res.freed)}`);
				} catch (error) {
					toast.error(`删除失败：${(error as any)?.detail ?? (error as Error)?.message ?? error}`);
				} finally {
					deletingTask = '';
				}
			}
		);

	const videoTitle = (video: LibraryVideo) => video.chatTitle || video.runTitle || video.title || video.name;
	// Who made it: the runner's name for a run (codex, officlaude …), Hermes for its own reply.
	const makerLabel = (video: LibraryVideo) =>
		video.origin === 'runner' ? video.runner || 'runner' : 'Hermes';
	const PLATFORM_LABEL: Record<string, string> = { telegram: 'Telegram', api_server: 'HaloWebUI' };
	// A run started elsewhere (Telegram) has no chat here: where it was asked for, and which run.
	const runSource = (video: LibraryVideo) =>
		video.chatId || !video.runId ? '' : PLATFORM_LABEL[video.platform ?? ''] ?? video.platform ?? '';
	const dateLabel = (ms: number) => {
		const d = new Date(ms);
		return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
	};

	// Names alone cannot distinguish separate uploads. Only show the version hint for siblings.
	const musicLabel = (file: MusicFile, files: MusicFile[]) =>
		files.some((other) => other.id !== file.id && other.name === file.name)
			? `${file.name} · ${dateLabel(file.createdAt)} · ${file.id.slice(-6)}`
			: file.name;

	// A tile shows a picture (the cover, else the first frame the server cut once), never the video:
	// a <video> asked for a first frame buffers megabytes, and a page of them filled a slow link so
	// every other click waited. A frame that cannot be read leaves the tile dark.
	const hideBroken = (event: Event) => ((event.currentTarget as HTMLImageElement).style.visibility = 'hidden');

	// ---- page ----------------------------------------------------------------------------------
	const setTab = (value: Tab) => {
		tab = value;
		const url = new URL(window.location.href);
		if (value === 'library') url.searchParams.set('tab', 'library');
		else url.searchParams.delete('tab');
		replaceState(`${url.pathname}${url.search}`, {});
	};

	// The sidebar's 视频 followed while this page is open: SvelteKit keeps the page, so onMount
	// does not read the address again.
	afterNavigate(({ from, to }) => {
		if (!from || !to || from.url.pathname !== to.url.pathname) return;
		tab = to.url.searchParams.get('tab') === 'library' ? 'library' : 'workbench';
	});

	const discardDraft = () => {
		if (preparing || starting || uploading || validatingMusic || music?.uploading) return;
		resetScriptChoice();
		ideaNote = idea = lyrics = scriptFeedback = '';
		prepared = origin = null;
		prepJob = null;
		rememberJob(null);
		attachments.forEach((a) => a.preview?.startsWith('blob:') && URL.revokeObjectURL(a.preview));
		attachments = [];
		dropMusic();
		restoredDraft = missingUploads = discardOpen = false;
	};
	const useIncoming = (incoming: Handoff) => {
		discardDraft();
		rememberJob(null);
		tab = 'workbench';
		idea = [incoming.text, incoming.context ? `背景：\n${incoming.context}` : ''].filter(Boolean).join('\n\n');
		origin = incoming.from;
		attachments = incoming.files.map((f) => ({
			key: f.id,
			id: f.id,
			name: f.name,
			kind: f.type === 'image' ? 'image' : attachmentKind('', f.name),
			preview: f.type === 'image' ? `${WEBUI_API_BASE_URL}/files/${f.id}/content` : undefined
		}));
		incomingChoice = null;
	};

	// 「用同样需求再做」 on a failed or stopped task: its idea and files go back in the editor, the
	// same way a hand-over from a chat does (a draft being edited is asked about first).
	const startAgain = (task: VideoTask) => {
		const again = task.again;
		if (!again?.idea?.trim()) return;
		const incoming: Handoff = {
			to: 'video',
			text: again.idea,
			models: [],
			context: '',
			from: null,
			send: false,
			at: Date.now(),
			files: again.files.map((f) => ({ id: f.id, name: f.name, type: f.type === 'image' ? 'image' : 'file' }))
		};
		if (idea.trim() || attachments.length || prepared) incomingChoice = incoming;
		else useIncoming(incoming);
		tab = 'workbench';
		void tick().then(() => window.scrollTo?.({ top: 0, behavior: 'smooth' }));
	};

	onMount(async () => {
		draftOwner = $user?.id || '';
		try {
			settings = normalizeVideoSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null'));
		} catch {
			settings = normalizeVideoSettings(null);
		}
		void refreshPcStatus(true);
		const landing = new URL(window.location.href).searchParams;
		if (landing.get('tab') === 'library') tab = 'library';
		const asked = landing.get('task') ?? '';
		focusTask = /^[\w-]{1,128}$/.test(asked) ? asked : '';
		document.addEventListener('visibilitychange', onVisibility);
		const huntAsked = landing.get('hunt') === '1';
		void loadTasks().then(async () => {
			if (!focusTask || destroyed) return;
			await tick();
			const made = huntAsked ? tasks.find((t) => t.chatId === focusTask) : null;
			if (made && $playOn && huntable(made)) {
				// asked for once: going back or reading the page again must not open it again
				const url = new URL(window.location.href);
				url.searchParams.delete('hunt');
				try {
					replaceState(url, {});
				} catch {
					/* the router is not ready this early: only going back would open it once more */
				}
				startHunt(made);
				return;
			}
			document.querySelector(`[data-video-task="${focusTask}"]`)?.scrollIntoView?.({ block: 'center' });
		});

		// Work handed over from a chat or another mode (the dock, 「交给…」): the draft is the idea,
		// its files the attachments, its conversation background the brief keeps.
		readDraft();
		const pendingCancel = cancelReceipt.restore();
		if (pendingCancel && !idea.trim()) idea = pendingCancel.original;
		const incoming = takeHandoff(typeof sessionStorage === 'undefined' ? null : sessionStorage, 'video', { ownerId: draftOwner });
		if (incoming && (restoredDraft || pendingCancel)) incomingChoice = incoming;
		else if (incoming) useIncoming(incoming);
		if (!pendingCancel && (!incoming || incomingChoice) && scriptMode !== 'original') void resumePrep();
		draftReady = true;
		syncLaunch();
		if (launch?.phase === 'submit') void recoverLaunch();

		void loadFirst();
		void loadScriptFlow();
		void loadRecentMusic();
		if (($models ?? []).length === 0) await ensureModels(localStorage.token, { reason: 'video-studio' }).catch(() => {});
		modelsChecked = true;
		if (tab === 'workbench') ideaBox?.focus();
	});

	const resumePrep = async () => {
		let saved: { id?: string; original?: string; fingerprint?: string } | null = null;
		let legacy: string | null = null;
		try {
			saved = JSON.parse(sessionStorage.getItem(ownedKey(PREP_JOB_KEY)) ?? 'null');
			if (!saved && !restoredDraft && draftOwner) {
				// Older clients had one unscoped job per tab. Never use its text. The GET
				// only returns the current user's job; migrate its ID after that check.
				legacy = sessionStorage.getItem(PREP_JOB_KEY);
				const old = legacy ? JSON.parse(legacy) : null;
				if (isId(old?.id)) saved = { id: old.id };
			}
		} catch {
			saved = null;
		}
		if (!saved?.id) return;
		resuming = true;
		try {
			const job = await getStudioPrep(localStorage.token, saved.id);
			if (destroyed) return;
			if (legacy) {
				rememberJob(job.id, job.idea, prepFingerprint);
				try { if (sessionStorage.getItem(PREP_JOB_KEY) === legacy) sessionStorage.removeItem(PREP_JOB_KEY); } catch { /* private mode */ }
			}
			resuming = false;
			if (!idea.trim()) idea = saved.original || job.idea;
			// a job saved without its settings snapshot is taken as made for the settings on screen
			await followPrep(job, saved.original || job.idea, saved.fingerprint || prepFingerprint);
		} catch (error) {
			if (destroyed) return;
			if ([403, 404].includes((error as {status?: number})?.status ?? 0)) rememberJob(null);
			else toast.warning('暂时读不到这次增强，草稿仍在，刷新可重试');
		} finally {
			resuming = false;
		}
	};

	afterUpdate(() => {
		persistDraft();
		setModeDraft('video', idea, { from: origin, files: sentFiles });
	});
	onDestroy(() => {
		destroyed = true;
		if (tasksTimer) clearTimeout(tasksTimer);
		if (coversTimer) clearTimeout(coversTimer);
		if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
		clearModeDraft('video');
		if (searchTimer) clearTimeout(searchTimer);
		attachments.forEach((a) => a.preview?.startsWith('blob:') && URL.revokeObjectURL(a.preview));
		dropMusic();
	});

	// option pills: the same selected-state language as every mode page (starcore.css: the mode's
	// hue lit — an edge, a faint tint from below and a line along the bottom)
	const chip = 'sc-opt';
	const chipOn = 'sc-opt is-on';
</script>

{#if origin}
	<div class="mb-2 flex" data-video-origin>
		<HandoffBack {origin} className="-ml-2.5" />
	</div>
{/if}

<div class="vs" data-teams-ui data-video-page>
<div class="mb-3 flex flex-wrap items-center justify-between gap-3">
	<div class="halo-seg flex w-fit max-w-full items-center overflow-x-auto scrollbar-hidden">
		<button class="tab-button {tab === 'workbench' ? 'active' : ''}" on:click={() => setTab('workbench')} data-video-tab="workbench">
			<SidebarModeIcon mode="video" className="size-4" />
			<span>工作台</span>
		</button>
		<button class="tab-button {tab === 'library' ? 'active' : ''}" on:click={() => setTab('library')} data-video-tab="library">
			<svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
				><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg
			>
			<span>视频库{videos.length ? ` · ${videos.length}${next ? '+' : ''}` : ''}</span>
		</button>
	</div>
	{#if tab === 'workbench' && (liveTasks || videos.length)}
		<div class="dk-readouts" data-video-readouts>
			<span class="dk-readout" data-tone={liveTasks ? 'run' : undefined}>制作中 <b>{String(liveTasks).padStart(2, '0')}</b></span>
			<span class="dk-readout">视频库 <b>{String(videos.length).padStart(2, '0')}{next ? '+' : ''}</b></span>
		</div>
	{/if}
</div>

{#if tab === 'workbench'}
	<form class="flex flex-col gap-3" on:submit|preventDefault={start} data-video-workbench>
		{#if !hermes && modelsChecked}
			<p
				class="rounded-xl border border-amber-500/25 bg-amber-500/[0.07] px-3.5 py-2.5 text-sm leading-6 text-amber-900 dark:text-amber-100"
				role="status"
				data-video-no-hermes
			>
				{#if $user?.role === 'admin'}
					还没有可用的 Hermes 模型，视频暂时做不了。到<a
						href="/settings/connections"
						class="mx-0.5 font-medium underline underline-offset-2">设置 → 模型接口</a
					>添加 Hermes 后再来。
				{:else}
					视频需要管理员为你开通 Hermes，开通前不能提交。
				{/if}
			</p>
		{/if}
		<!-- 发射台: the two kinds as bays, then the chain this video will run -->
		<DeckPanel as="section" kind="video" label="视频类型与流程" class="vs-launch">
			<div class="tm-wf-grid vs-modes" role="radiogroup" aria-label="视频类型" data-video-kinds>
				{#each VIDEO_KINDS as k (k.key)}
					{@const active = settings.kind === k.key}
					<button
						type="button"
						role="radio"
						aria-checked={active}
						class="tm-wf-card vs-mode flex flex-col items-start gap-1 px-3.5 py-2.5 text-left {active ? 'is-active' : ''}"
						on:click={() => setKind(k.key)}
						data-video-kind={k.key}
					>
						<span class="flex w-full items-center gap-2">
							<span class="tm-wf-icon grid size-7 shrink-0 place-items-center rounded-lg" aria-hidden="true">
								{#if k.key === 'mv'}
									<svg class="size-4" viewBox="0 0 20 20" fill="none"
										><path d="M8 14.5V4.8l8-1.6v9.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /><circle cx="6" cy="14.5" r="2" stroke="currentColor" stroke-width="1.3" /><circle cx="14" cy="12.8" r="2" stroke="currentColor" stroke-width="1.3" /></svg
									>
								{:else}
									<svg class="size-4" viewBox="0 0 20 20" fill="none"
										><rect x="2.5" y="4.5" width="11" height="11" rx="2.2" stroke="currentColor" stroke-width="1.4" /><path d="m13.5 8.6 4-2.3v7.4l-4-2.3" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" /><path d="m7 8.2 3 1.8-3 1.8V8.2Z" fill="currentColor" /></svg
									>
								{/if}
							</span>
							<span class="tm-display text-[13.5px] font-semibold text-gray-900 dark:text-gray-50">{k.label}</span>
							{#if active}<span class="tm-wf-dot ml-auto size-1.5 shrink-0 rounded-full" aria-hidden="true" />{/if}
						</span>
						<span class="text-2xs leading-snug text-gray-500 dark:text-gray-400">{k.sub}</span>
					</button>
				{/each}
			</div>
			{#if isMv}
				<div class="halo-seg flex w-fit max-w-full items-center overflow-x-auto scrollbar-hidden" role="radiogroup" aria-label="做什么的 MV" data-video-mv-contents>
					{#each MV_CONTENTS as c (c.key)}
						{@const active = (settings.mvContent ?? 'song') === c.key}
						<button
							type="button"
							role="radio"
							aria-checked={active}
							class="tab-button {active ? 'active' : ''}"
							on:click={() => (settings = { ...settings, mvContent: c.key })}
							data-video-mv-content={c.key}><span>{c.label}</span></button
						>
					{/each}
				</div>
			{/if}
			<div class="dk-row vs-flow" data-video-flow>
				<div class="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
					<span class="dk-code">流程</span>
					{#if !isMv && scriptFlow}
						<button
							type="button"
							class="text-2xs text-gray-500 underline-offset-2 hover:text-gray-900 hover:underline disabled:cursor-not-allowed disabled:opacity-60 dark:text-gray-400 dark:hover:text-white"
							title={preparing ? '正在写剧本，完成后再改' : '改谁写剧本、谁复核、谁拍板'}
							aria-haspopup="dialog"
							disabled={preparing}
							data-video-script-flow
							on:click={openFlowSetting}>{useOriginal ? '本次使用原稿 · 不调用增强' : flowSummary(scriptFlow)}</button
						>
					{:else}
						<span class="text-2xs text-gray-500 dark:text-gray-400">{isPoem ? '朗诵就是成片：先读懂诗意、对齐人声，再逐句做动画' : isMv ? '歌就是成片：先识别并对齐歌词，再按节拍做动画' : flowReadFailed ? '未能读取剧本设置，本次先由你确认剧本，再开始制作。' : '正在读取剧本流程…'}</span>
					{/if}
				</div>
				{#if isMv || scriptFlow}
					<PipelineStrip nodes={launchNodes} size="sm" label="这个视频会怎么做" />
				{/if}
			</div>
		</DeckPanel>

		<!-- 输入舱: the words, the files and the one action of the page -->
		<!-- svelte-ignore a11y-no-static-element-interactions -->
		<div
			class="vs-composer relative flex flex-col"
			data-scifi-conduit
			data-video-launch
			on:dragover={(event) => {
				if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
			}}
			on:drop={(event) => {
				if (!event.dataTransfer?.files?.length) return;
				event.preventDefault();
				void addFiles(event.dataTransfer.files);
			}}
		>
			{#if $user?.role === 'admin'}
				<VideoIdeaPicker selected={ideaNote} disabled={preparing || starting} on:choose={({detail}) => {
					ideaNote = detail.path;
					if (!idea.trim() && detail.path) idea = detail.title;
				}} />
			{/if}
			<label for="video-idea" class="sr-only">{isPoem ? '想要的感觉和画风' : isMv ? '歌名和想要的感觉' : '想要什么样的视频'}</label>
			<textarea
				id="video-idea"
				bind:this={ideaBox}
				bind:value={idea}
				readonly={preparing}
				rows="5"
				on:keydown={onKeydown}
				on:paste={(event) => {
					const files = Array.from(event.clipboardData?.files ?? []);
					if (!files.length) return;
					event.preventDefault();
					void addFiles(files);
				}}
				placeholder={isPoem
					? '想要的感觉或画风（可不填）……例如：水墨，月夜清冷，思乡'
					: isMv
					? '歌名和想要的感觉（可选）……例如：《夏日回响》，晴空海风少年感'
					: '想要什么样的视频……例如：45 秒动画讲“改掉拖延症的一天”，演活心理变化（画风会按剧本自动选，有偏好也可以直接写）'}
				class="tm-scroll min-h-[7.5rem] max-h-[60vh] w-full resize-y bg-transparent px-5 pt-4 pb-2 text-base leading-relaxed text-gray-900 outline-none placeholder:text-gray-400 sm:text-[15px] dark:text-gray-100 dark:placeholder:text-gray-500"
				data-video-idea
			/>
			{#if $playOn && draftOwner && !preparing}
				{#await import('$lib/components/orbit/UsualFix.svelte') then { default: UsualFix }}
					<UsualFix owner={draftOwner} {idea} on:add={(event) => (idea = idea.trim() ? `${idea.trimEnd()}\n${event.detail}` : event.detail)} />
				{:catch}<!-- an old page after an update -->{/await}
			{/if}

			<div class="px-4">
				<WorkShelf category="video" hasContent={!!idea || !!attachments.length || !!lyrics || !!music}
					blocked={preparing||starting||uploading||!!validatingMusic||!!music?.uploading||!!launch}
					snapshot={()=>{
						persistDraft();
						return {title:idea.slice(0,50)||'剧本草稿', text:lastWrittenDraft||'',
							files:[...attachments.map(f=>f.id||''), ...(music?.id?[music.id]:[])]};
					}}
					restore={(row)=>{
						try {
							const draft=JSON.parse(row.text);
							if(draft.v!==1 || typeof draft.idea!=='string')throw new Error();
							sessionStorage.setItem(draftKey(),row.text);
							dropMusic();readDraft(); lastWrittenDraft=row.text;
						}catch {toast.error('无法恢复剧本，请检查浏览器存储')}
					}} />
			</div>
			{#if restoredDraft}
				<p class="px-4 text-xs text-gray-500" data-video-draft-restored>已恢复本标签页的剧本草稿。
					<button type="button" disabled={preparing || starting || uploading || !!validatingMusic || music?.uploading} on:click={() => (discardOpen = true)}>丢弃草稿</button>
				</p>
			{/if}
			{#if incomingChoice}
				<p class="px-4 text-xs">收到转交内容，是否替换当前草稿？
					<button type="button" disabled={preparing || starting || uploading || !!validatingMusic || music?.uploading} on:click={() => incomingChoice && useIncoming(incomingChoice)}>替换草稿</button>
					<button type="button" on:click={() => (incomingChoice = null)}>保留当前草稿</button>
				</p>
			{/if}
			{#if missingUploads}
				<p class="px-4 text-xs text-amber-700 dark:text-amber-300">有素材在刷新前未上传完成，请重新选择。
					<button type="button" on:click={() => (missingUploads = false)}>知道了</button>
				</p>
			{/if}

			{#if isMv}
				<div class="vs-sub space-y-1.5" data-video-lyrics-box>
					<div class="flex items-center justify-between gap-2">
						<span class="dk-code">{isPoem ? '诗文 · 建议填' : '歌词 · 可选'}</span>
						<span class="vs-num text-2xs text-gray-500 dark:text-gray-400">{lyrics.length}/{MV_LYRICS_MAX}</span>
					</div>
					<textarea
						bind:value={lyrics}
						rows="4"
						maxlength={MV_LYRICS_MAX}
						placeholder={isPoem
							? '一行一句，可写题目和作者；不贴也行，会先识别再请你确认拿不准的字'
							: '一行一句；带 [00:12.30] 时间的 LRC 最准。不贴也行：会先识别歌词并和人声对齐，拿不准的词会先问你'}
						class="vs-well max-h-[50vh] w-full resize-y p-3 text-sm leading-6"
						data-video-lyrics
					/>
				</div>
			{/if}

			{#if !isMv}
				<div class="vs-sub space-y-2" data-video-script-choice>
					<span class="dk-code">本次剧本</span>
					<div class="flex flex-wrap gap-2">
						<button type="button" class={useOriginal ? chip : chipOn} aria-pressed={!useOriginal} disabled={preparing || starting || checkingReceipt || !!launch || badReceipt} on:click={() => selectScript('flow')} data-video-mode-flow>按增强流程</button>
						<button type="button" class={useOriginal ? chipOn : chip} aria-pressed={useOriginal} disabled={preparing || starting || checkingReceipt || !!launch || badReceipt} on:click={() => selectScript('original')} data-video-mode-original>按原脚本制作</button>
					</div>
					{#if useOriginal}<p class="text-xs leading-5 text-gray-500 dark:text-gray-400">不再增强，输入框里的原稿直接交给制作者。</p>{/if}
					{#if prepared}
						<details class="text-xs" data-video-script-compare>
							<summary class="cursor-pointer select-none text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white">对照原稿与增强稿</summary>
							<div class="mt-2 grid gap-2 sm:grid-cols-2">
								{#each [
									{ label: '原稿', text: useOriginal ? idea : (originalEdit ?? prepared.original) },
									{ label: '增强稿', text: useOriginal ? (enhancedEdit ?? prepared.result.idea) : idea }
								] as side (side.label)}
									<div class="vs-well tm-scroll max-h-[40vh] min-w-0 overflow-y-auto p-3">
										<span class="dk-code dk-code-dim">{side.label}</span>
										<p class="mt-1 whitespace-pre-wrap break-words leading-5">{side.text}</p>
									</div>
								{/each}
							</div>
						</details>
					{/if}
					{#if useOriginal && approveFirst && reviewedOriginal}
						<div role="status" class="space-y-1.5" data-video-original-preview>
							<span class="dk-code" style="color: hsl(var(--tm-violet))">请确认要制作的原稿</span>
							<p class="vs-well tm-scroll max-h-[40vh] overflow-y-auto whitespace-pre-wrap break-words p-3 text-sm leading-6">{idea}</p>
							<p class="text-xs leading-5 text-gray-500 dark:text-gray-400">确认前不会创建任务；改了原稿或素材要重新确认。</p>
						</div>
					{/if}
				</div>
			{/if}
			{#if !useOriginal && prepStale}
				<p class="px-5 pb-1 text-xs text-amber-700 dark:text-amber-300" role="status" data-video-prep-stale>制作设置已变更，文字修改已保留，开始制作时会按新设置重新增强。</p>
			{/if}

			{#if $cancelReceipt}
				<div class="px-4 pb-2"><StudioCancelNotice receipt={cancelReceipt} /></div>
			{:else if !useOriginal}
				<div class="px-4 empty:hidden"><StudioPrepPanel job={prepJob} result={prepared?.result ?? null} model={prepared?.model ?? ''} onCancel={cancelPrep} onUndo={undoPrep} /></div>
			{/if}

			{#if !useOriginal && approveFirst && prepared && !prepStale && !preparing}
				<div class="vs-sub space-y-2" data-video-script-review>
					<span class="dk-code" style="color: hsl(var(--tm-violet))">剧本由你拍板</span>
					<p class="text-xs leading-5 text-gray-500 dark:text-gray-400">上面就是要交给制作者的剧本。可以直接改字；想让 {flowSummaryWriter} 重写哪里，写在下面。满意就点「开始制作」。</p>
					<div class="flex flex-col gap-2 sm:flex-row sm:items-end">
						<textarea
							bind:value={scriptFeedback}
							rows="2"
							maxlength={SCRIPT_FEEDBACK_MAX}
							placeholder="例如：开场钩子换成反差反转；中段少讲道理多给画面；结尾留一句金句"
							class="vs-well max-h-[40vh] w-full flex-1 resize-y p-2.5 text-base leading-6 sm:text-sm"
							data-video-script-feedback
						/>
						<button
							type="button"
							class="sc-opt shrink-0 justify-center !py-1.5"
							disabled={!scriptFeedback.trim() || starting || !!validatingMusic || music?.uploading}
							on:click={reviseScript}
							data-video-script-revise
						>
							<Sparkles className="size-3.5" strokeWidth="2" />
							<span>按意见改</span>
						</button>
					</div>
				</div>
			{/if}

			{#if attachments.length}
				<div class="flex flex-wrap items-center gap-2 px-4 pb-2" data-video-attachments>
					{#each attachments as item (item.key)}
						<div class="relative shrink-0" title={item.name}>
							{#if item.kind === 'image' && item.preview}
								<img src={item.preview} alt={item.name} class="size-14 rounded-xl object-cover ring-1 ring-gray-200/70 dark:ring-white/10" />
							{:else}
								<div class="flex h-14 w-24 flex-col items-center justify-center gap-0.5 rounded-xl bg-gray-100 px-1.5 text-gray-500 ring-1 ring-gray-200/70 dark:bg-gray-800 dark:text-gray-400 dark:ring-white/10">
									<span class="text-2xs font-semibold uppercase tracking-wide">{item.kind === 'video' ? '视频' : item.kind === 'audio' ? '音频' : '文件'}</span>
									<span class="w-full truncate text-center text-2xs">{item.name}</span>
								</div>
							{/if}
							{#if item.uploading}
								<UploadProgress progress={item.progress} className="absolute inset-0 rounded-xl bg-black/50 text-white pointer-events-none" ringClassName="size-9" />
							{/if}
							<button
								type="button"
								class="absolute -right-1.5 -top-1.5 rounded-full bg-gray-900 p-0.5 text-white shadow ring-2 ring-white transition hover:bg-gray-700 dark:bg-gray-100 dark:text-gray-900 dark:ring-gray-900"
								aria-label="移除 {item.name}"
								on:click={() => removeAttachment(item)}
							>
								<XMark className="size-3" strokeWidth="2.5" />
							</button>
						</div>
					{/each}
					<span class="text-2xs text-gray-500 dark:text-gray-400">{uploading ? '上传中…' : '执行者会先看这些再动手'}</span>
				</div>
			{/if}

			{#if selectedAssetCards.length}
				<div class="flex flex-wrap items-center gap-1.5 px-4 pb-2" data-video-selected-assets>
					{#each selectedAssetCards as card (card.id)}
						<span class="inline-flex items-center gap-1.5 rounded-full border border-sky-500/35 bg-sky-500/10 px-2.5 py-0.5 text-xs text-sky-800 dark:text-sky-200">
							<span>[{categoryLabel(card.category)}] {card.name}{card.voiceNote ? ` · ${card.voiceNote}` : ''}</span>
							<button
								type="button"
								class="rounded-full p-0.5 hover:bg-sky-500/20"
								aria-label="移除资产卡 {card.name}"
								on:click={() => (selectedAssetCardIds = selectedAssetCardIds.filter((id) => id !== card.id))}
							>
								<XMark className="size-3" />
							</button>
						</span>
					{/each}
				</div>
			{/if}

			<div class="vs-bar">
				<input
					bind:this={fileInput}
					type="file"
					multiple
					hidden
					on:change={(event) => {
						const input = event.currentTarget;
						void addFiles(input.files);
						input.value = '';
					}}
				/>
				{#if attachments.length < MAX_ATTACHMENTS}
					<button
						type="button"
						class="sc-opt"
						title={isPoem ? '可选 · 画风参考图，或带时间的 LRC / SRT 诗文（朗诵在「朗诵音频」里单独选）' : isMv ? '可选 · LRC / SRT 歌词文件（歌曲在「歌曲」里单独选）' : '可选 · 参考爆款视频、图片素材或脚本，也可以粘贴或拖进来'}
						on:click={() => fileInput?.click()}
						data-video-add-file
					>
						<svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
							><path d="M10.5 4.5 5.4 9.6a1.6 1.6 0 0 0 2.3 2.3l5.2-5.2a3 3 0 0 0-4.3-4.3L3.4 7.6a4.4 4.4 0 0 0 6.2 6.2l4-4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" /></svg
						>{isMv && !isPoem ? '歌词文件' : '参考附件'}{attachments.length ? ` ${attachments.length}` : ''}
					</button>
				{/if}
				<button
					type="button"
					class="sc-opt {selectedAssetCards.length ? 'is-on' : ''}"
					title="带入角色/画风资产卡，自动附带参考图、设定锚点与音色偏好（画风卡默认只带文字）"
					on:click={openAssetPicker}
					data-video-pick-assets
				>
					<span>资产卡{selectedAssetCards.length ? ` ${selectedAssetCards.length}` : ''}</span>
				</button>
				{#if idea.trim() && !isMv && !useOriginal}
					<button
						type="button"
						class="sc-opt"
						disabled={preparing || starting || !!validatingMusic || music?.uploading || !!launch || badReceipt}
						title="按「视频剧本流程」（设置 → 界面 → 对话）把需求写成剧本（需要时先联网查资料、先交给精答或讨论），写好的放回这里"
						on:click={enhance}
						data-video-enhance
					>
						<Sparkles className="size-3.5" strokeWidth="2" />
						<span>{prepared ? '再增强' : '增强'}</span>
					</button>
					<button
						type="button"
						class="sc-opt"
						disabled={preparing}
						on:click={() => {
							ideaNote = idea = '';
							prepared = null;
							ideaBox?.focus();
						}}>清空</button
					>
				{/if}
				<div class="ml-auto flex shrink-0 items-center gap-2">
					<SubmitShortcutHint title="快捷键开始" />
					<button type="submit" class="tm-btn-primary max-sm:!px-3" disabled={!!blocked || starting || checkingReceipt || !!launch || badReceipt} title={blocked} data-video-start>
						<span>{waitingForFlow ? '读取流程中…' : preparing ? (approveFirst ? '写剧本中…' : '增强中…') : starting ? '发出中…' : useOriginal && approveFirst ? (reviewedOriginal ? '确认原稿并开始制作' : '预览并确认原稿') : scriptPending ? '先写剧本' : '开始制作'}</span>
						<svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
							><path d="M3 8h9.5M8.5 4l4 4-4 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg
						>
					</button>
				</div>
			</div>

			{#if (launch || badReceipt) && draftOwner && draftOwner === $user?.id && !starting}
				<section class="mx-4 mb-2 space-y-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] p-3 text-sm text-amber-900 dark:text-amber-100" aria-label="找回视频任务" data-video-recovery>
					<p role="status">{launchNotice || (launch?.phase === 'prep' ? '上一次增强尚未取得编号；未确认的增强不会再运行。' : '上次提交尚未确认，可找回原任务。')}</p>
					<div class="flex flex-wrap gap-2">
						{#if launch && !badReceipt}
							<button type="button" class="sc-opt" disabled={checkingReceipt} on:click={() => recoverLaunch(true)} data-video-recover>
								{checkingReceipt ? '查询中…' : launch.phase === 'prep' ? '用原文继续，不再增强' : '找回原任务'}
							</button>
						{/if}
						<button type="button" class="sc-opt" disabled={checkingReceipt} on:click={anotherVersion} data-video-another>
							{confirmAnother ? '确认放弃找回，原任务仍可能完成' : '另做一版'}
						</button>
						{#if confirmAnother}<button type="button" class="sc-opt" on:click={() => confirmAnother = false}>取消</button>{/if}
					</div>
				</section>
			{/if}

			<!-- read-outs: what this video will be made with -->
			<div class="vs-foot">
				<div class="flex flex-wrap items-center gap-1.5">
					<span class="dk-chip vs-num">{settings.frame}</span>
					{#if !isMv}
						<span class="dk-chip">{lengthSummary}{musicReady ? ' · 配乐已定' : ''}</span>
						<span class="dk-chip" data-tone="hue" data-video-art-auto title="剧本定稿后由制作者按剧本选画风">画风随剧本</span>
						{#if usesShortFormPacing(settings)}<span class="dk-chip" data-tone="hue">抖音优化</span>{:else if settings.rhythm === 'calm'}<span class="dk-chip">舒缓节奏</span>{/if}
						<span class="dk-chip">{activeVoiceLabel}</span>
					{:else if isPoem}
						<span class="dk-chip" data-tone="hue" data-video-art-auto title="由制作者按诗的时代、情绪和意象选画风">诗词动画 · 画风随诗</span>
					{:else}
						<span class="dk-chip" data-tone="hue" data-video-art-auto title="由制作者按歌词与歌曲情绪选画风">动画 MV · 画风随歌</span>
					{/if}
					<span class="dk-chip">{maker.label} · {place.label}</span>
				</div>
				<p class="mt-1.5 text-2xs leading-relaxed {blocked ? 'text-amber-700 dark:text-amber-300' : 'text-gray-500 dark:text-gray-400'}" data-video-status data-video-blocked={blocked || undefined}>
					{blocked || nextStep}
				</p>
			</div>
		</div>

		<!-- 参数舱 + 配乐 -->
		<div class="grid gap-3 tab:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
			<DeckPanel kind="video" code="01" title="参数" class="h-full" data-video-settings>
				<span slot="meta" class="text-2xs text-gray-500 dark:text-gray-400 max-sm:hidden">只问你知道的，其余交给制作者</span>
				<div class="dk-panel-body">
					<VideoParams
						bind:settings
						mv={isMv}
						poem={isPoem}
						musicSeconds={music?.seconds ?? null}
						hasMusic={!!music}
						{followsMusic}
						{musicTooLong}
						{starting}
						{pc}
						{pcRefreshing}
						onFollowMusic={followMusic}
						onLength={setLength}
						onRefreshPc={() => void refreshPcStatus(true)}
					/>
				</div>
			</DeckPanel>

			<!-- svelte-ignore a11y-no-static-element-interactions -->
			<div
				class="min-w-0"
				data-video-music
				on:dragover={(event) => {
					if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
				}}
				on:drop={(event) => {
					if (!event.dataTransfer?.files?.length) return;
					event.preventDefault();
					void uploadMusic(event.dataTransfer.files[0]);
				}}
			>
				<DeckPanel kind="video" code="02" title={isPoem ? '朗诵音频' : isMv ? '歌曲' : '背景音乐'} class="h-full">
					<span slot="meta" class="text-2xs {isMv && !music ? 'text-amber-700 dark:text-amber-300' : 'text-gray-500 dark:text-gray-400'}">{isMv ? '必选' : '可选'}</span>
					<svelte:fragment slot="actions">
						{#if music}
							<button type="button" class="sc-opt !py-0.5" on:click={() => musicInput?.click()} data-video-music-replace>更换</button>
							<button type="button" class="sc-opt !py-0.5 hover:!text-red-600" on:click={dropMusic} data-video-music-remove>移除</button>
						{/if}
					</svelte:fragment>
					<div class="dk-panel-body space-y-3">
						{#if validatingMusic}<p role="status" class="text-xs text-gray-500">正在检查 {validatingMusic}…</p>{/if}
						{#if music}
							{@const key = music.key}
							<div class="vs-track" data-video-music-picked={music.id || 'uploading'}>
								<span class="vs-disc" aria-hidden="true">
									<svg class="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></svg>
									{#if music.uploading}
										<UploadProgress progress={music.progress} className="absolute inset-0 rounded-lg bg-black/55 text-white pointer-events-none" ringClassName="size-8" />
									{/if}
								</span>
								<div class="min-w-0 flex-1">
									<div class="truncate text-sm font-medium text-gray-800 dark:text-gray-100" title={music.name}>{music.name}</div>
									<div class="vs-num text-xs text-gray-500 dark:text-gray-400">
										{music.seconds ? clockLabel(music.seconds) : music.reading ? '读取时长…' : (musicFormat(music.name) ?? 'mp3').toUpperCase()}{music.size ? ` · ${formatFileSize(music.size)}` : ''}{music.uploading ? ' · 上传中' : ''}
									</div>
								</div>
							</div>
							{#key key}
								<!-- svelte-ignore a11y-media-has-caption -->
								<audio
									src={music.url}
									controls
									preload="metadata"
									class="h-9 w-full"
									use:musicPlayer={key}
									on:loadedmetadata={(event) => onMusicMetadata(key, event.currentTarget)}
									on:durationchange={(event) => onMusicMetadata(key, event.currentTarget)}
									on:error={() => onMusicError(key)}
									data-video-music-player
								/>
							{/key}
							{#if !isMv}
								<div class="flex flex-wrap gap-1.5">
									<button type="button" class={followsMusic ? chipOn : chip} disabled={musicTooLong} on:click={() => (settings = { ...settings, musicFit: 'full' })} data-video-music-fit="full">
										跟音乐一样长{music.seconds ? `（${clockLabel(music.seconds)}）` : ''}
									</button>
									<button type="button" class={!followsMusic ? chipOn : chip} on:click={() => (settings = { ...settings, musicFit: 'trim' })} data-video-music-fit="trim">
										截取到 {settings.seconds >= 60 ? `${settings.seconds / 60} 分钟` : `${settings.seconds} 秒`}
									</button>
								</div>
								<p class="text-2xs leading-relaxed text-gray-500 dark:text-gray-400" data-video-music-hint>
									{musicTooLong
										? `音乐超过 ${MUSIC_MAX_SECONDS / 60} 分钟，按选的时长从开头截取`
										: followsMusic
											? '成片和这首音乐一样长，转场卡在节拍上'
											: `音乐从开头截取、结尾淡出${music.seconds && music.seconds < settings.seconds ? '；音乐比视频短，会循环' : ''}`}
								</p>
							{:else}
								<p class="text-2xs text-gray-500 dark:text-gray-400">{isPoem ? '成片和这段朗诵一样长，画面跟着诗句和停顿走。' : '成片和这首歌一样长，画面跟着节拍和歌词走。'}</p>
							{/if}
						{:else}
							<button type="button" class="vs-drop" on:click={() => musicInput?.click()} data-video-music-upload>
								<span class="vs-drop-icon" aria-hidden="true">＋</span>
								<span class="min-w-0 text-left">
									<span class="block text-xs font-medium text-gray-800 dark:text-gray-100">{isPoem ? '上传朗诵音频' : '上传音频'}</span>
									<span class="block text-2xs text-gray-500 dark:text-gray-400">
										MP3 / M4A / WAV，最大 {MUSIC_MAX_BYTES / 1024 / 1024} MB，可拖进来 · {isPoem ? '成片和这段朗诵一样长' : isMv ? '成片和这首歌一样长' : '转场卡在鼓点与高潮上'}
									</span>
								</span>
							</button>
							{#if draftOwner === $user?.id && recentLoading && !recentMusic.length}<p role="status" class="text-xs text-gray-500 dark:text-gray-400">正在读取最近的音乐…</p>{/if}
							{#if draftOwner === $user?.id && recentError}
								<p role="status" class="flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400">最近的音乐暂时读不到。 <button type="button" class="sc-opt" on:click={loadRecentMusic}>重新读取</button></p>
							{/if}
							{#if draftOwner === $user?.id && recentMusic.length}
								<div class="space-y-1.5" data-video-music-recent>
									<div class="dk-code dk-code-dim">用以前上传的</div>
									<div class="flex flex-wrap gap-1.5">
										{#each recentMusic.slice(0, 6) as m (m.id)}
											<span class="sc-opt !gap-0 !p-0 max-w-[16rem]">
												<button type="button" class="min-w-0 truncate py-1 pl-2.5 pr-1 text-left" title={musicLabel(m, recentMusic)} on:click={() => pickMusic(m)} data-video-music-pick={m.id}>♪ {musicLabel(m, recentMusic)}</button>
												<button type="button" class="shrink-0 rounded-full px-2 py-1 text-gray-400 hover:text-red-600 dark:hover:text-red-400" aria-label="删除 {musicLabel(m, recentMusic)}" title="删除这首音乐（文件一起删）" on:click={() => removeMusic(m)} data-video-music-delete={m.id}>×</button>
											</span>
										{/each}
									</div>
								</div>
							{/if}
						{/if}
						{#if draftOwner && draftOwner === $user?.id}<MusicLibraryPicker owner={draftOwner} onPick={pickMusic} />{/if}
						<input
							bind:this={musicInput}
							type="file"
							accept={MUSIC_ACCEPT}
							hidden
							on:change={(event) => {
								const input = event.currentTarget;
								void uploadMusic(input.files?.[0]);
								input.value = '';
							}}
							data-video-music-input
						/>
					</div>
				</DeckPanel>
			</div>
		</div>

		{#if tasks.length || taskNotice || focusMissing || (readingTasks && !tasksIndexed)}
			<DeckPanel kind="video" code="RUN" title="制作任务" tone={liveTasks ? 'run' : null} data-video-tasks>
				<span slot="meta" class="truncate text-2xs text-gray-500 dark:text-gray-400 max-sm:hidden">可以离开这页；服务器渲染的成片自动进视频库，家里电脑渲染的留在电脑上</span>
				<div class="dk-panel-body space-y-3">
					{#if taskNotice}
						<p role="status" class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-xs text-amber-900 dark:text-amber-100" data-video-task-read-error>{taskNotice}
							<button type="button" class="sc-opt" disabled={readingTasks} on:click={() => loadTasks(true)} data-video-task-retry>重新读取</button>
						</p>
					{:else if readingTasks && !tasksIndexed}
						<p role="status" class="text-xs text-gray-500 dark:text-gray-400">正在读取制作任务…</p>
					{/if}
					{#if focusMissing}<p role="status" class="text-xs text-gray-500 dark:text-gray-400">这个视频任务不存在或已删除。</p>{/if}
					{#each visibleTasks as task (task.chatId)}
						<VideoTaskCard
							{task}
							where="studio"
							stopping={stoppingTask === task.chatId}
							highlight={task.chatId === focusTask}
							on:stop={(event) => stopTask(event.detail)}
							deleting={deletingTask === task.chatId}
							on:delete={(event) => removeTask(event.detail)}
							on:again={(event) => startAgain(event.detail)}
							on:updated={(event) => taskUpdated(event.detail)}
							on:hunt={(event) => startHunt(event.detail)}
						/>
					{/each}
					{#if historyTasks.length}
						<div class="flex flex-wrap items-center justify-between gap-2">
							<button
								type="button"
								class="sc-opt"
								aria-expanded={showTaskHistory}
								aria-controls="video-task-history"
								on:click={() => (showTaskHistory = !showTaskHistory)}
								data-video-task-history-toggle
							>
								{showTaskHistory ? '收起' : '展开'}已完成 / 已停止任务（{historyTasks.length}）
								<span aria-hidden="true">{showTaskHistory ? '▴' : '▾'}</span>
							</button>
							<button type="button" class="text-xs text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200" on:click={() => setTab('library')}>去视频库 →</button>
						</div>
						<div id="video-task-history" class="space-y-3" hidden={!showTaskHistory}>
							{#if showTaskHistory}
								{#each historyTasks.slice(0, historyShown) as task (task.chatId)}
									<VideoTaskCard {task} where="studio" deleting={deletingTask === task.chatId} on:delete={(event) => removeTask(event.detail)} on:again={(event) => startAgain(event.detail)} on:updated={(event) => taskUpdated(event.detail)} on:hunt={(event) => startHunt(event.detail)} />
								{/each}
								{#if historyTasks.length > historyShown}
									<button type="button" class="sc-opt" data-video-task-more on:click={() => (historyShown += TASKS_SHOWN)}>查看更多已结束任务（{historyShown}/{historyTasks.length}）</button>
								{/if}
							{/if}
						</div>
					{/if}
				</div>
			</DeckPanel>
		{/if}

		{#if videos.length}
			<DeckPanel kind="video" code="LIB" title="最近做好的" data-video-recent>
				<button slot="actions" type="button" class="text-xs text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200" on:click={() => setTab('library')}>全部视频 →</button>
				<div class="dk-panel-body grid grid-cols-2 gap-2.5 fold:grid-cols-4">
					{#each videos.slice(0, 4) as video (video.id)}
						<button type="button" class="group min-w-0 text-left" on:click={() => play(video)}>
							<div class="vs-thumb relative aspect-video overflow-hidden rounded-lg bg-gray-950">
								{#if videoPoster(video)}
									<img
										src={videoPoster(video)}
										alt=""
										loading="lazy"
										class="size-full {portraitIds[video.id] ? 'object-contain' : 'object-cover'}"
										data-video-cover={video.cover ? video.id : undefined}
										data-video-thumb={video.cover ? undefined : video.id}
										on:load={(e) => markPosterShape(video.id, e)}
										on:error={hideBroken}
									/>
								{/if}
								<span class="absolute inset-0 grid place-items-center bg-black/10 opacity-80 transition group-hover:bg-black/25">
									<span class="grid size-8 place-items-center rounded-full bg-white/90 text-gray-900 shadow">▶</span>
								</span>
							</div>
							<div class="mt-1 truncate text-xs text-gray-600 dark:text-gray-300">{videoTitle(video)}</div>
						</button>
					{/each}
				</div>
			</DeckPanel>
		{/if}

		<details class="dk-panel vs-brief" data-video-brief>
			<summary class="dk-panel-head cursor-pointer select-none">
				<span class="dk-code">OUT</span>
				<span class="dk-panel-title">发出去的需求</span>
				<span class="min-w-0 flex-1 truncate text-2xs text-gray-500 dark:text-gray-400">按上面的选择自动写好</span>
			</summary>
			<pre class="vs-well m-3 max-h-80 overflow-auto whitespace-pre-wrap break-words p-3 text-xs leading-relaxed text-gray-700 dark:text-gray-300">{brief}</pre>
		</details>
	</form>
{:else}
	<div class="workspace-section space-y-4" data-video-library>
		<div class="flex flex-wrap items-center justify-between gap-2">
			<div class="text-lg font-semibold text-gray-900 dark:text-gray-100">视频库</div>
			<div class="text-xs text-gray-500 dark:text-gray-400">Hermes 对话和 runner 报告交付到服务器的视频会自动收进来；家里电脑渲染的成片留在电脑上（D:\HermesWork\视频），不在这里</div>
		</div>
		<div class="workspace-search">
			<svg class="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"
				><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg
			>
			<input bind:value={query} placeholder="按视频标题或文件名搜索…" aria-label="按视频标题或文件名搜索" class="flex-1 bg-transparent text-sm outline-none" data-video-search />
		</div>

		{#if libraryError}
			<p role="status" class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-xs text-amber-900 dark:text-amber-100" data-video-library-error>视频库暂时读不到，不能确定有没有匹配的视频。
				<button type="button" class="sc-opt" on:click={loadFirst} data-video-library-retry>重新读取</button>
			</p>
		{/if}
		{#if videos.length}
			<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-video-grid>
				{#each videos as video (video.id)}
					<div class="glass-item group p-1.5" data-video-card={video.id}>
						<button type="button" class="relative block aspect-video w-full overflow-hidden rounded-lg bg-gray-950" on:click={() => play(video)} aria-label="播放 {videoTitle(video)}">
							{#if videoPoster(video)}
								<img
									src={videoPoster(video)}
									alt=""
									loading="lazy"
									class="size-full {portraitIds[video.id] ? 'object-contain' : 'object-cover'}"
									data-video-cover={video.cover ? video.id : undefined}
									data-video-thumb={video.cover ? undefined : video.id}
									on:load={(e) => markPosterShape(video.id, e)}
									on:error={hideBroken}
								/>
							{/if}
							{#if video.coverStatus === 'generating'}
								<span class="absolute bottom-2 left-2 rounded-full bg-black/55 px-2 py-0.5 text-2xs text-white backdrop-blur" data-video-cover-drawing={video.id}>封面生成中…</span>
							{/if}
							<span class="absolute inset-0 grid place-items-center bg-black/10 transition group-hover:bg-black/25">
								<span class="grid size-10 place-items-center rounded-full bg-white/90 text-gray-900 shadow-lg transition group-hover:scale-105">▶</span>
							</span>
							<span class="absolute left-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-2xs font-medium text-white backdrop-blur">
								{makerLabel(video)}
							</span>
						</button>
						<div class="space-y-1 p-2">
							<div class="line-clamp-2 text-sm font-medium text-gray-800 dark:text-gray-100" title={video.name}>{videoTitle(video)}</div>
							<div class="flex items-center justify-between gap-2 text-xs text-gray-500">
								<span class="truncate">{dateLabel(video.createdAt)}{video.noteCount ? ` · 批注 ${video.noteCount}` : ''}{video.size ? ` · ${formatFileSize(video.size)}` : ''}</span>
								<span class="flex shrink-0 items-center gap-0.5">
									{#if video.chatId}
										<a href="/c/{encodeURIComponent(video.chatId)}" class="rounded-full px-2 py-0.5 hover:bg-gray-100 hover:text-gray-800 dark:hover:bg-gray-800 dark:hover:text-gray-200" title="打开做这个视频的对话" data-video-chat>对话</a>
									{:else if runSource(video)}
										<span class="rounded-full px-2 py-0.5" title="在 {runSource(video)} 发起的 {video.runner ?? ''} 运行 {video.runId}" data-video-run={video.runId}>{runSource(video)}</span>
									{/if}
									<button type="button" class="rounded-full px-2 py-0.5 hover:bg-gray-100 hover:text-gray-800 dark:hover:bg-gray-800 dark:hover:text-gray-200" title="头尾裁切或删掉中间一段" on:click={() => openTrim(video)} data-video-trim={video.id}>裁切</button>
									<a href={video.url} download={video.name} class="rounded-lg p-1 hover:bg-gray-100 hover:text-gray-800 dark:hover:bg-gray-800 dark:hover:text-gray-200" aria-label="下载" title="下载 {video.name}">
										<ArrowDownTray className="size-3.5" />
									</a>
									<button type="button" class="rounded-lg p-1 hover:bg-gray-100 hover:text-red-600 dark:hover:bg-gray-800 dark:hover:text-red-400" aria-label="删除视频" title="删除视频文件和封面（释放空间）" on:click={() => remove(video)} data-video-delete={video.id}>
										<GarbageBin className="size-3.5" />
									</button>
								</span>
							</div>
						</div>
					</div>
				{/each}
			</div>
			<LoadMore more={!!next} loading={loadingMore} onMore={loadMore} shown={videos.length} />
		{:else if !libraryError}
			<div class="workspace-empty-state">
				<div class="mx-auto flex size-14 items-center justify-center rounded-2xl bg-gray-100 text-gray-400 dark:bg-gray-800 dark:text-gray-500">
					<SidebarModeIcon mode="video" className="size-7" />
				</div>
				<div class="mt-4 text-base font-semibold text-gray-900 dark:text-gray-100">
					{libraryLoading || !libraryLoaded ? '正在读取…' : asked ? '没有找到匹配的视频' : '还没有视频'}
				</div>
				<div class="mt-2 text-sm text-gray-500 dark:text-gray-400">
					{libraryLoading || !libraryLoaded ? '' : asked ? '换个关键词试试' : '在工作台交给 Hermes 或 runner 做一个，或者在对话里让它们做；交付的视频会自动出现在这里。'}
				</div>
				{#if libraryLoaded && !libraryLoading && !asked}
					<button type="button" class="workspace-secondary-button mt-5 text-xs" on:click={() => setTab('workbench')}>去工作台</button>
				{/if}
			</div>
		{/if}
	</div>
{/if}

</div>

<Modal bind:show={showFlowSetting} size="md">
	<div class="flex flex-col gap-3 px-5 pb-5 pt-4 text-gray-800 dark:text-gray-100" data-video-flow-dialog>
		<div class="flex items-center justify-between gap-3">
			<div class="text-lg font-semibold">剧本流程</div>
			<button
				type="button"
				class="rounded-full p-1 text-gray-400 transition hover:text-gray-600 dark:hover:text-gray-200"
				aria-label="关闭"
				data-video-flow-close
				on:click={() => (showFlowSetting = false)}
			>
				<XMark className="size-4" />
			</button>
		</div>
		{#if showFlowSetting}
			<StudioFlowSetting kind="video" on:saved={(event) => useSavedFlow(event.detail)} />
		{/if}
	</div>
</Modal>

{#if playing}
	<Modal bind:show={playerOpen} size="3xl">
		<div class="space-y-3 p-1" data-video-player data-hunting={hunting ? 'true' : undefined}>
			<div class="flex items-center justify-between gap-2 px-1">
				<div class="min-w-0 truncate text-sm font-semibold text-gray-900 dark:text-gray-100">{videoTitle(playing)}</div>
				<button type="button" class="rounded-lg p-1 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800" aria-label="关闭" on:click={() => (playerOpen = false)}>
					<XMark className="size-4" />
				</button>
			</div>
			<div class:is-hunt={!!hunting}>
				<!-- svelte-ignore a11y-media-has-caption -->
				<video
					bind:this={player}
					src={playing.url}
					poster={videoPoster(playing) || undefined}
					controls
					controlslist={hunting ? 'nofullscreen' : undefined}
					autoplay
					playsinline
					class="max-h-[70vh] w-full rounded-xl bg-black"
					on:ended={watchedOut}
				/>
				{#if hunting && player}
					{#await import('$lib/components/orbit/VideoHunt.svelte') then { default: VideoHunt }}
						<VideoHunt
							owner={draftOwner}
							video={playing}
							task={hunting}
							{player}
							on:updated={(event) => taskUpdated(event.detail)}
							on:close={() => (hunting = null)}
						/>
					{:catch}
						<button type="button" class="workspace-secondary-button text-xs" on:click={() => (hunting = null)}>找茬没打开，直接看审片结果</button>
					{/await}
				{/if}
			</div>
			{#if !hunting}
			{#if capturedFrame}
				<div class="flex flex-wrap items-center gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-50/70 px-3 py-2 text-xs dark:bg-emerald-950/30" data-video-captured-frame>
					<img src={capturedFrame.url} alt="截取帧" class="size-10 rounded-lg object-cover ring-1 ring-black/10" />
					<span class="font-medium text-emerald-800 dark:text-emerald-200">
						已截取 {capturedFrame.stamp} 帧并存入生图图库
					</span>
					<div class="ml-auto flex flex-wrap items-center gap-1.5">
						<a class="workspace-secondary-button text-xs" href={capturedFrame.studioHref} data-video-frame-to-images>去生图作参考</a>
						<button
							type="button"
							class="workspace-secondary-button text-xs"
							on:click={() => {
								if (!capturedFrame || !playing) return;
								assetModalInitImage = { url: capturedFrame.url, fileId: capturedFrame.fileId, name: `${videoTitle(playing)}-${capturedFrame.stamp}.png` };
								assetModalInitDesc = `来自视频《${videoTitle(playing)}》${capturedFrame.stamp} 关键帧`;
								assetModalOpen = true;
							}}
						>存为资产卡</button>
					</div>
				</div>
			{/if}
			{#if huntOffered && playingTask}
				{#await import('$lib/components/orbit/HuntGate.svelte') then { default: HuntGate }}
					<HuntGate
						owner={draftOwner}
						round={huntId(playingTask)}
						count={playingTask.review?.findings.length ?? 0}
						on:open={() => (huntPassed = playingTask ? huntId(playingTask) : '')}
						on:hunt={() => (hunting = playingTask)}
					/>
				{:catch}<!-- an old page after an update -->{/await}
			{/if}
			{#key JSON.stringify([draftOwner, playing.id, playing.fileId])}
				<VideoReviewNotes
					owner={draftOwner}
					video={playing}
					{player}
					task={playingTask}
					folded={huntOffered}
					on:count={(event) => notesCounted(event.detail)}
					on:updated={(event) => taskUpdated(event.detail)}
				/>
				{#if $user?.role === 'admin' && playing.chatId}
					<VideoIdeaPlayback video={playing} />
				{/if}
			{/key}
			<div class="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-gray-500">
				<span>{playing.name}{playing.size ? ` · ${formatFileSize(playing.size)}` : ''} · {dateLabel(playing.createdAt)}{playing.runId ? ` · ${makerLabel(playing)} 运行 ${playing.runId}` : ''}{runSource(playing) ? `（${runSource(playing)} 发起）` : ''}</span>
				<span class="flex flex-wrap items-center gap-2">
					{#if playing.chatId}
						<a class="workspace-secondary-button text-xs" href="/c/{encodeURIComponent(playing.chatId)}">打开对话</a>
					{/if}
					{#if playing.cover}
						<a class="workspace-secondary-button text-xs" href={playing.cover} download="{playing.title || 'video'}-封面.jpg" data-video-cover-download>下载封面</a>
					{/if}
					<button
						type="button"
						class="workspace-secondary-button text-xs"
						disabled={capturingFrame}
						title="截取当前播放画面存入生图图库，可直接作参考图或资产卡"
						on:click={captureCurrentFrame}
						data-video-capture-frame
					>{capturingFrame ? '截帧中…' : '截当前帧'}</button>
					<button
						type="button"
						class="workspace-secondary-button text-xs"
						title="头尾裁切或删掉中间某段，后端 ffmpeg 生成新版"
						on:click={() => {
							if (!playing) return;
							const target = playing;
							playerOpen = false;
							openTrim(target);
						}}
						data-video-player-trim
					>裁切 / 删段</button>
					<button
						type="button"
						class="workspace-secondary-button text-xs"
						disabled={playing.coverStatus === 'generating' || redrawing === playing.id}
						title={playing.coverStatus === 'failed' && playing.coverError ? `上次失败：${playing.coverError}` : '按首帧重画封面（gpt-image，失败时 offiagy 兜底）'}
						on:click={() => playing && redrawCover(playing)}
						data-video-cover-redraw
						>{playing.coverStatus === 'generating' ? '封面生成中…' : playing.cover ? '重新生成封面' : '生成封面'}</button
					>
					<a class="workspace-secondary-button text-xs" href={playing.url} download={playing.name}>下载</a>
				</span>
			</div>
			{/if}
		</div>
	</Modal>
{/if}

<VideoTrimModal bind:show={trimOpen} video={trimTarget} on:trimmed={onVideoTrimmed} />

<AssetCardPickerModal
	bind:show={assetPickerOpen}
	cards={assetCards}
	selectedIds={selectedAssetCardIds}
	loading={assetCardsLoading}
	title="带入角色 / 风格资产卡到视频"
	on:confirm={(e) => (selectedAssetCardIds = e.detail.ids)}
	on:create={() => {
		assetModalInitImage = null;
		assetModalInitDesc = '';
		assetModalOpen = true;
	}}
/>

<AssetCardModal
	bind:show={assetModalOpen}
	editing={null}
	initialImage={assetModalInitImage}
	initialDescription={assetModalInitDesc}
	on:saved={onAssetCardSaved}
/>

<ConfirmDialog bind:show={discardOpen} title="丢弃本标签页的剧本草稿？" message="已上传的素材不会被删除。" confirmLabel="丢弃" onConfirm={discardDraft} />

<ConfirmDialog
	bind:show={ask.show}
	title={ask.title}
	message={ask.message}
	confirmLabel="删除"
	onConfirm={() => ask.run()}
/>

<style>
	/* 找茬: the button stays in sight under any video; beside it where there is room */
	.is-hunt video {
		max-height: 46vh;
	}
	.is-hunt {
		display: grid;
		gap: 0.75rem;
	}
	@media (min-width: 1024px) {
		.is-hunt {
			grid-template-columns: minmax(0, 1.7fr) minmax(20rem, 1fr);
			align-items: start;
		}
		.is-hunt video {
			max-height: 74vh;
		}
	}
	/* the launch pad: the two kinds as bays, the chain under them (the 协作台 launch pad's grammar) */
	.vs-modes {
		padding: 0.75rem 0.75rem 0;
	}
	.vs-mode {
		--wf-tone: var(--sc-hue);
	}
	.vs-flow {
		margin-top: 0.75rem;
		padding: 0.7rem 0.9rem 0.75rem;
	}
	/* the picked song: a disc and its name, like a track on a deck */
	.vs-track {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding: 0.6rem;
		border-radius: 0.75rem;
		border: 1px solid hsl(var(--sc-hue) / 0.3);
		background: linear-gradient(to top, hsl(var(--sc-hue) / 0.08), transparent 80%);
	}
	.vs-disc {
		position: relative;
		display: grid;
		width: 2.5rem;
		height: 2.5rem;
		flex: none;
		place-items: center;
		border-radius: 0.6rem;
		color: hsl(var(--sc-hue));
		background: hsl(var(--sc-hue) / 0.12);
		box-shadow: inset 0 0 0 1px hsl(var(--sc-hue) / 0.3);
	}
	.vs-drop {
		display: flex;
		width: 100%;
		align-items: center;
		gap: 0.75rem;
		padding: 0.75rem;
		border-radius: 0.75rem;
		border: 1px dashed hsl(var(--tm-line-strong));
		transition:
			border-color 0.15s ease,
			background 0.15s ease;
	}
	.vs-drop:hover {
		border-color: hsl(var(--sc-hue) / 0.55);
		background: hsl(var(--sc-hue) / 0.05);
	}
	.vs-drop-icon {
		display: grid;
		width: 2.25rem;
		height: 2.25rem;
		flex: none;
		place-items: center;
		border-radius: 0.6rem;
		font-size: 1.1rem;
		color: hsl(var(--sc-hue));
		background: hsl(var(--sc-hue) / 0.1);
	}
	.vs-brief > summary {
		list-style: none;
		border-bottom: 0;
	}
	.vs-brief > summary::-webkit-details-marker {
		display: none;
	}
	.vs-brief[open] > summary {
		border-bottom: 1px solid hsl(var(--tm-line));
	}
</style>
