<script lang="ts">
	/**
	 * 视频工作台 (/workspace/videos). The workbench writes a brief — what you want, how it should be
	 * made (做法), frame, length, narration, subtitles, Douyin viral packaging, reference files — and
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
	import { toast } from 'svelte-sonner';
	import { afterNavigate, replaceState } from '$app/navigation';

	import { config, models } from '$lib/stores';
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
		videoPoster,
		getVideoTask,
		getVideoTasks,
		startVideoTask,
		stopVideoTask,
		videoTaskCovering,
		videoTaskLive,
		type LibraryVideo,
		type MusicFile,
		type PcState,
		type PcStatus,
		type VideoTask
	} from '$lib/apis/video-studio';
	import { uploadFileReliably } from '$lib/utils/reliable-upload';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import { isHermesAgentModel } from '$lib/utils/hermes';
	import { formatFileSize } from '$lib/utils';
	import { HANDOFF_TEXT_MAX, takeHandoff, type HandoffOrigin } from '$lib/utils/handoff';
	import {
		cancelStudioPrep,
		getStudioPrep,
		startStudioPrep,
		type StudioPrepJob,
		type StudioPrepResult
	} from '$lib/apis/studio-prep';
	import { normalizePrepOptions, prepErrorText, waitForPrep, type PrepOptions } from '$lib/utils/studio-prep';
	import {
		DOUYIN_TEMPLATES,
		JIZURA_STYLES,
		SPLIT_LAYOUTS,
		VIDEO_CREATIVES,
		VIDEO_FRAMES,
		VIDEO_HOOKS,
		VIDEO_LENGTHS,
		VIDEO_MAKERS,
		VIDEO_PACES,
		VIDEO_KINDS,
		MV_THEMES,
		MV_VISUALS,
		MV_LYRICS_MAX,
		VIDEO_PLACES,
		VIDEO_RECIPES,
		VIDEO_VOICES,
		MUSIC_MAX_SECONDS,
		MUSIC_MAX_BYTES,
		attachmentKind,
		clockLabel,
		fitVideoBrief,
		musicFileProblem,
		musicSetsLength,
		normalizeVideoSettings,
		resolveMvStyleLabel,
		resolveSplitDirection,
		videoSettingsText,
		videoPrepIdea,
		type DouyinTemplate,
		type VideoSettings
	} from '$lib/utils/video-brief';
	import { clearModeDraft, setModeDraft } from '$lib/components/scifi/mode-relay';
	import { VIDEO_STYLES, pickVideoStyle } from '$lib/utils/video-styles';
	import VideoStylePicker from './VideoStylePicker.svelte';
	import VideoTaskCard from './VideoTaskCard.svelte';
	import HandoffBack from '$lib/components/common/HandoffBack.svelte';
	import LoadMore from '$lib/components/common/LoadMore.svelte';
	import Modal from '$lib/components/common/Modal.svelte';
	import UploadProgress from '$lib/components/common/UploadProgress.svelte';
	import StudioPrepPanel from '$lib/components/common/StudioPrepPanel.svelte';
	import Sparkles from '$lib/components/icons/Sparkles.svelte';
	import SidebarModeIcon from '$lib/components/layout/Sidebar/SidebarModeIcon.svelte';
	import GarbageBin from '$lib/components/icons/GarbageBin.svelte';
	import ArrowDownTray from '$lib/components/icons/ArrowDownTray.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';

	const SETTINGS_KEY = 'halo.videoStudio.settings';
	const PREP_KEY = 'halo.videoStudio.prep';
	// the enhancement going on in this tab, read again after a visit elsewhere
	const PREP_JOB_KEY = 'halo.videoStudio.prepJob';
	const MAX_ATTACHMENTS = 8;
	const PAGE = 24;

	type Tab = 'workbench' | 'library';
	let tab: Tab = 'workbench';

	// ---- workbench -----------------------------------------------------------------------------
	let idea = '';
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

	// ---- 提示词增强 ------------------------------------------------------------------------------
	let prepOptions: PrepOptions = normalizePrepOptions(null);
	let prepJob: StudioPrepJob | null = null;
	// the last enhancement while its text is in the box: what it brought, the words before it
	let prepared: { result: StudioPrepResult; original: string; model: string; fingerprint: string } | null = null;
	let prepStarting = false;
	let destroyed = false;
	$: preparing = prepStarting || prepJob?.status === 'running';
	$: if (prepared && !idea.trim()) prepared = null;
	// a newer pick wins over an older upload or length reading still going
	let musicPick = 0;
	const fileUrl = (id: string) => `${WEBUI_API_BASE_URL}/files/${encodeURIComponent(id)}/content`;

	$: hermes = (($models ?? []) as any[]).find((m) => isHermesAgentModel(m, $config?.hermes_agent_model_ids)) ?? null;
	let modelsChecked = false;
	$: uploading = attachments.some((a) => a.uploading);
	$: musicReady = music && !music.uploading && music.id ? music : null;
	// MP3 做 MV: the song is the video (JIZURA / Remotion on the home PC); its lyrics, when the user has them
	$: isMv = settings.kind === 'mv';
	let lyrics = '';
	// an MV is always as long as its song
	const setKind = (kind: VideoSettings['kind']) =>
		(settings = { ...settings, kind, ...(kind === 'mv' ? { musicFit: 'full' as const } : {}) });

	// One-click animation-first recipe: updates settings without clobbering user's typed idea.
	const applyTemplate = (tpl: DouyinTemplate) => {
		settings = {
			...settings,
			...tpl.patch,
			...(music ? { musicFit: 'trim' as const } : {})
		};
		toast.success(`已套用「${tpl.label}」动画配方`);
	};
	$: activeTemplate = !isMv
		? DOUYIN_TEMPLATES.find(
				(t) =>
					settings.douyin === !!t.patch.douyin &&
					settings.frame === t.patch.frame &&
					settings.recipe === t.patch.recipe &&
					settings.style === t.patch.style &&
					settings.hook === t.patch.hook
			) ?? null
		: null;
	const fillSample = (sample: string) => {
		idea = sample;
		ideaBox?.focus();
	};

	// the music is listed as music, not again as an attachment (a file handed over from a chat)
	$: ready = attachments.filter((a) => !a.uploading && a.id && a.id !== musicReady?.id);
	$: musicTooLong = !!music?.seconds && music.seconds > MUSIC_MAX_SECONDS;
	$: followsMusic = musicSetsLength(music, settings.musicFit);
	$: prepSettings = {
		...settings,
		attachments: ready.map((a) => ({ name: a.name, kind: a.kind })),
		music: musicReady ? { name: musicReady.name, seconds: musicReady.seconds } : null,
		// 自动选择 reads the user's own words, so an enhanced draft keeps the style it was made for
		styleTopic: prepared?.original || (isMv ? `${idea} ${musicReady?.name ?? ''}` : idea)
	};
	$: stylePick = pickVideoStyle(prepSettings.styleTopic, prepSettings);
	$: prepFingerprint = JSON.stringify([videoSettingsText(prepSettings), ready.map((a) => a.id), musicReady?.id]);
	$: prepStale = !!prepared && prepared.fingerprint !== prepFingerprint;
	$: hasReference = ready.some((a) => a.kind === 'image' || a.kind === 'video');
	$: styleProblem = settings.style === 'reference' && !hasReference
		? '请先添加参考图片或视频'
		: settings.style === 'custom' && !settings.customStyle.trim() ? '请先填写自定义风格' : '';
	$: briefOptions = {
		...prepSettings,
		...(isMv ? { musicFit: 'full' as const, lyrics } : {}),
		prep: prepared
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
	$: sentFiles = [
		...ready.map((a) => ({ id: a.id, name: a.name, type: a.kind === 'image' ? 'image' : 'file' })),
		...(musicReady ? [{ id: musicReady.id, name: musicReady.name, type: 'file' }] : [])
	];
	$: lengthSummary = followsMusic
		? `跟音乐${music?.seconds ? ` ${clockLabel(music.seconds)}` : ''}`
		: `约 ${settings.seconds} 秒`;
	$: recipe = VIDEO_RECIPES.find((r) => r.key === settings.recipe) ?? VIDEO_RECIPES[0];
	$: maker = VIDEO_MAKERS.find((m) => m.key === settings.maker) ?? VIDEO_MAKERS[0];
	$: place = VIDEO_PLACES.find((p) => p.key === settings.place) ?? VIDEO_PLACES[0];
	$: activeHook = VIDEO_HOOKS.find((h) => h.key === settings.hook) ?? VIDEO_HOOKS[0];
	$: activePace = VIDEO_PACES.find((p) => p.key === settings.pace) ?? VIDEO_PACES[0];
	$: activeCreative = VIDEO_CREATIVES.find((c) => c.key === settings.creative) ?? VIDEO_CREATIVES[0];
	$: activeMvVisual = MV_VISUALS.find((v) => v.key === settings.mvVisual) ?? MV_VISUALS[0];
	$: activeMvTheme = MV_THEMES.find((t) => t.key === settings.mvTheme) ?? MV_THEMES[0];
	$: activeJizuraStyle = JIZURA_STYLES.find((s) => s.key === settings.jizuraStyle) ?? JIZURA_STYLES[0];
	$: resolvedSplitDir = resolveSplitDirection(settings.splitLayout, settings.frame);
	$: resolvedStyleLabel = isMv
		? resolveMvStyleLabel({
				style: settings.style,
				styleTopic: prepSettings.styleTopic,
				idea,
				attachments: prepSettings.attachments
			})
		: settings.style === 'reference'
			? '跟随参考'
			: settings.style === 'custom'
				? '自定义风格'
				: (VIDEO_STYLES.find((s) => s.key === (settings.style === 'auto' ? stylePick.key : settings.style))?.label ?? '日漫卡通');
	$: activeVoiceLabel = VIDEO_VOICES.find((v) => v.key === settings.voice)?.label ?? '配音';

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
	const PC_LABEL: Record<PcState, string> = {
		ready: '在线',
		off: '已关机',
		'on-no-ssh': '开机了但连不上',
		'on-untrusted': '开机了但未信任',
		'on-wsl-hung': 'WSL 无响应',
		unknown: '状态未知'
	};
	const pcAgo = (ms: number | null) => {
		if (!ms) return '';
		const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
		return s < 60 ? `${s} 秒前检测` : `${Math.round(s / 60)} 分钟前检测`;
	};
	$: blocked = !hermes
		? modelsChecked
			? '没有可用的 Hermes 模型：视频由 Hermes 或 runner 制作'
			: '正在读取模型…'
		: preparing
			? '正在增强需求…'
		: uploading
			? '附件还在上传'
			: music?.uploading
				? (isMv ? '歌曲还在上传' : '背景音乐还在上传')
				: isMv && !musicReady
				? '先选一首 MP3'
				: !isMv && !idea.trim()
				? '先写下想要的视频'
				: styleProblem || (brief.length > HANDOFF_TEXT_MAX ? '需求较长，请精简后再制作' : '');

	const saveSettings = () => {
		try {
			localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
		} catch {
			/* private mode: the choices just are not remembered */
		}
	};

	const setPrepOption = (patch: Partial<PrepOptions>) => {
		prepOptions = { ...prepOptions, ...patch };
		try {
			localStorage.setItem(PREP_KEY, JSON.stringify(prepOptions));
		} catch {
			/* not remembered */
		}
	};

	const rememberJob = (id: string | null, original = '', fingerprint = '') => {
		try {
			if (id) sessionStorage.setItem(PREP_JOB_KEY, JSON.stringify({ id, original, fingerprint }));
			else sessionStorage.removeItem(PREP_JOB_KEY);
		} catch {
			/* not resumed after a visit elsewhere */
		}
	};

	/** The job read until it ends; its text into the box when it is done. Returns how it ended
	 * ('stopped': cancelled here, or the page went away). */
	const followPrep = async (job: StudioPrepJob, original: string, fingerprint: string): Promise<'done' | 'failed' | 'stopped'> => {
		prepJob = job;
		const ended = await waitForPrep(localStorage.token, job, {
			onUpdate: (current) => {
				if (prepJob?.id === job.id) prepJob = current;
			},
			stopped: () => destroyed || prepJob?.id !== job.id
		});
		if (destroyed) return 'stopped';
		rememberJob(null);
		if (prepJob?.id !== job.id || ended.status === 'cancelled') return 'stopped';
		if (ended.status === 'done' && ended.result) {
			prepared = { result: ended.result, original, model: ended.model, fingerprint };
			idea = ended.result.idea;
			prepJob = null;
			return 'done';
		}
		prepJob = ended;
		return 'failed';
	};

	const runPrep = async (): Promise<'done' | 'failed' | 'stopped'> => {
		const original = prepared?.original || idea.trim();
		const requestIdea = videoPrepIdea(idea, briefOptions.prep);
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
				deeper: prepOptions.deeper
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
		if (preparing || starting || !idea.trim()) return;
		if (styleProblem) { toast.error(styleProblem); return; }
		if ((await runPrep()) === 'failed' && prepJob?.error) toast.error(prepJob.error);
	};

	const cancelPrep = () => {
		const job = prepJob;
		prepJob = null;
		rememberJob(null);
		if (job?.id) void cancelStudioPrep(localStorage.token, job.id).catch(() => {});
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
	const readAudio = (src: string, ms = 15_000): Promise<{ playable: boolean; seconds: number | null }> =>
		new Promise((resolve) => {
			if (typeof Audio === 'undefined') return resolve({ playable: true, seconds: null });
			const audio = new Audio();
			let settled = false;
			const done = (playable: boolean) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				const seconds = playable && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null;
				audio.onloadedmetadata = null;
				audio.onerror = null;
				audio.removeAttribute('src');
				audio.load?.();
				resolve({ playable, seconds });
			};
			const timer = setTimeout(() => done(false), ms);
			audio.preload = 'metadata';
			audio.onloadedmetadata = () => done(true);
			audio.onerror = () => done(false);
			audio.src = src;
		});

	const dropMusic = () => {
		musicPick += 1;
		if (music?.url.startsWith('blob:')) URL.revokeObjectURL(music.url);
		music = null;
	};

	/** A new MP3 from the computer: checked (MP3 by name, type and first bytes, ≤ 100 MB, plays in
	 * the browser), then uploaded as is for Hermes to read on the host. */
	const uploadMusic = async (file: File | null | undefined) => {
		if (!file) return;
		const head = new Uint8Array(await file.slice(0, 4).arrayBuffer().catch(() => new ArrayBuffer(0)));
		const problem = musicFileProblem(file, head);
		if (problem) {
			toast.error(problem);
			return;
		}
		const local = URL.createObjectURL(file);
		const { playable, seconds } = await readAudio(local);
		if (!playable) {
			URL.revokeObjectURL(local);
			toast.error(`「${file.name}」放不出来，换一个 MP3 试试`);
			return;
		}
		dropMusic();
		const pick = musicPick;
		const item: Music = { key: pick, id: '', name: file.name, size: file.size, seconds, url: local, uploading: true, progress: 0 };
		music = item;
		try {
			const { file: stored } = await uploadFileReliably(localStorage.token, file, {
				process: false,
				onProgress: ({ percent }) => {
					if (pick !== musicPick || item.progress === percent) return;
					item.progress = percent;
					music = item;
				}
			});
			if (!stored?.id) throw new Error('upload failed');
			if (pick !== musicPick) return; // removed or replaced meanwhile
			item.id = stored.id;
			item.uploading = false;
			delete item.progress;
			music = item;
			recentMusic = [
				{ id: stored.id, name: file.name, size: file.size, createdAt: Date.now() },
				...recentMusic.filter((m) => m.id !== stored.id)
			];
		} catch (error) {
			console.warn('video studio music upload failed', error);
			if (pick !== musicPick) return;
			dropMusic();
			toast.error(`「${file.name}」上传失败`);
		}
	};

	/** An MP3 uploaded before: let the rendered <audio> player read its metadata directly so the
	 * browser never opens two concurrent range requests for the same URL (which hits Chromium's
	 * 20 s HTTP cache lock timeout and makes a second probe time out). */
	const pickMusic = (picked: MusicFile) => {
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
	const start = async () => {
		if (blocked || !hermes || starting) return;
		saveSettings();
		// Capture one request: edits while the start call is in flight belong to the next video.
		const snapshot = { ...briefOptions, idea };
		// this click's key: a resend of its request (a phone losing the response) is the same task
		const clickKey = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
		const snapshotFiles = sentFiles;
		// an MV is made from the song and its lyrics: nothing to enhance
		const needsPrep = !isMv && prepOptions.enhance && (!prepared || prepStale);
		const requestIdea = videoPrepIdea(idea, snapshot.prep);
		if (needsPrep && requestIdea.length > 6000) { toast.error('需求较长，请精简后再增强'); return; }
		if (fitVideoBrief({ ...snapshot, prepJob: needsPrep ? 'a'.repeat(32) : null }, HANDOFF_TEXT_MAX).length > HANDOFF_TEXT_MAX) {
			toast.error('需求较长，请精简后再制作'); return;
		}
		starting = true;
		try {
			// the enhancement starts on the server and the brief goes out at once: the chat's turn
			// waits for it (nobody has to stay here); the video is made from the words as written
			// when it fails
			let prepJobId: string | null = null;
			if (needsPrep) {
				try {
					prepJobId = (
						await startStudioPrep(localStorage.token, {
							kind: 'video',
							idea: requestIdea,
							settings: videoSettingsText(snapshot),
							research: prepOptions.research,
							deeper: prepOptions.deeper
						})
					).id;
				} catch (error) {
					toast.warning(`${prepErrorText(error)}，按原文制作`);
				}
			}
			// the chat is written and its Hermes turn started on the server: the video is followed
			// here (制作任务) and in the chat alike
			const task = await startVideoTask(localStorage.token, {
				brief: fitVideoBrief({ ...snapshot, prepJob: prepJobId }, HANDOFF_TEXT_MAX),
				idea: (snapshot.prep?.original || snapshot.idea).trim(),
				files: snapshotFiles,
				maker: snapshot.maker,
				client_key: clickKey
			});
			if (destroyed) return;
			tasks = [task, ...tasks.filter((t) => t.chatId !== task.chatId)];
			watchTasks();
			// what was started is in the list now: the box is free for the next video (the
			// settings and the music stay)
			if (idea === snapshot.idea) {
				idea = '';
				prepared = null;
			}
			if (isMv && lyrics === (snapshot as { lyrics?: string }).lyrics) lyrics = '';
			const sentIds = new Set(snapshotFiles.map((f) => f.id));
			attachments.forEach((a) => sentIds.has(a.id) && a.preview?.startsWith('blob:') && URL.revokeObjectURL(a.preview));
			attachments = attachments.filter((a) => !sentIds.has(a.id));
			toast.success('已开始制作：进度在「制作任务」里，也可以打开对话看');
			await tick();
			document
				.querySelector(`[data-video-task="${task.chatId}"]`)
				?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
		} catch (error) {
			toast.error(`没能开始制作：${(error as any)?.detail ?? (error as Error)?.message ?? error}`);
		} finally {
			starting = false;
		}
	};

	// ---- 制作任务: the videos started here, followed to the end -----------------------------------
	const TASKS_SHOWN = 6;
	let tasks: VideoTask[] = [];
	let tasksTimer: ReturnType<typeof setTimeout> | null = null;
	let stoppingTask = '';
	// ?task=<chat id>: the chat's card led here; that task is shown with a ring
	let focusTask = '';
	let showTaskHistory = false;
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

	const loadTasks = async () => {
		try {
			const list = await getVideoTasks(localStorage.token, TASKS_SHOWN);
			// the task the chat led to stays in view even when it is older than the list
			const focused =
				focusTask && !list.some((t) => t.chatId === focusTask)
					? await getVideoTask(localStorage.token, focusTask).catch(() => null)
					: null;
			if (destroyed) return;
			const finished = list.filter((t) => t.state === 'done' && tasks.some((o) => o.chatId === t.chatId && o.state !== 'done'));
			tasks = focused ? [...list, focused] : list;
			// a video that just came in belongs in the library too
			if (finished.length && libraryLoaded) void refreshCovers(true);
			else if (libraryLoaded && list.some((t) => t.videos.some((v) => videos.some((o) => o.id === v.id && o.coverStatus !== v.coverStatus))))
				void refreshCovers();
		} catch (error) {
			console.warn('video tasks unavailable', error);
		}
		watchTasks();
	};

	const stopTask = async (task: VideoTask) => {
		if (stoppingTask) return;
		stoppingTask = task.chatId;
		try {
			const stopped = await stopVideoTask(localStorage.token, task.chatId);
			tasks = tasks.map((t) => (t.chatId === stopped.chatId ? stopped : t));
		} catch (error) {
			toast.error(`${(error as any)?.detail ?? (error as Error)?.message ?? error}`);
		} finally {
			stoppingTask = '';
		}
		watchTasks();
	};

	// back on this tab: refresh live tasks and throttled PC status
	const onVisibility = () => {
		if (document.visibilityState !== 'visible') return;
		if (tasks.some(videoTaskLive)) void loadTasks();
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
	let query = '';
	let asked = '';
	let searchTimer: ReturnType<typeof setTimeout> | null = null;
	let playing: LibraryVideo | null = null;
	let playerOpen = false;
	// Track portrait (9:16 Douyin) video posters so their big titles are never cropped in 16:9 tiles
	let portraitIds: Record<string, boolean> = {};
	const markPosterShape = (id: string, event: Event) => {
		const img = event.currentTarget as HTMLImageElement | null;
		if (img && img.naturalHeight > img.naturalWidth * 1.05 && !portraitIds[id]) {
			portraitIds = { ...portraitIds, [id]: true };
		}
	};
	$: if (!playerOpen) playing = null;
	const play = (video: LibraryVideo) => {
		playing = video;
		playerOpen = true;
	};

	const loadFirst = async () => {
		const q = query.trim();
		asked = q;
		try {
			const page = await getVideoPage(localStorage.token, { limit: PAGE, q });
			if (asked !== q) return; // a newer search went out meanwhile
			videos = page.items;
			next = page.next;
		} catch (error) {
			console.warn('video library unavailable', error);
			toast.error('视频库读取失败');
		} finally {
			libraryLoaded = true;
		}
	};

	// 封面: a cover being drawn shows up on its own (the newest videos, the first page)
	let coversTimer: ReturnType<typeof setTimeout> | null = null;
	const refreshCovers = async (includeNew = false) => {
		const q = asked;
		try {
			const page = await getVideoPage(localStorage.token, { limit: PAGE, q });
			if (asked !== q || destroyed) return;
			const fresh = new Map(page.items.map((v) => [v.id, v]));
			if (includeNew) {
				if (!videos.some((v) => fresh.has(v.id))) next = page.next;
				videos = [...page.items, ...videos.filter((v) => !fresh.has(v.id))];
			} else videos = videos.map((v) => {
				const f = fresh.get(v.id);
				return f ? { ...v, cover: f.cover, coverStatus: f.coverStatus, coverError: f.coverError } : v;
			});
			if (playing) playing = videos.find((v) => v.id === playing?.id) ?? playing;
		} catch (error) {
			console.warn('video covers unavailable', error);
		}
		watchCovers();
	};
	const watchCovers = () => {
		if (coversTimer) clearTimeout(coversTimer);
		coversTimer = null;
		if (!destroyed && videos.some((v) => v.coverStatus === 'generating')) coversTimer = setTimeout(refreshCovers, 8000);
	};
	$: drawingCovers = videos.some((v) => v.coverStatus === 'generating');
	$: drawingCovers, watchCovers();

	let redrawing = '';
	const redrawCover = async (video: LibraryVideo) => {
		if (redrawing) return;
		redrawing = video.id;
		try {
			const row = await redrawVideoCover(localStorage.token, video.id);
			videos = videos.map((v) => (v.id === row.id ? { ...v, coverStatus: row.coverStatus, coverError: '' } : v));
			if (playing?.id === row.id) playing = { ...playing, coverStatus: row.coverStatus, coverError: '' };
			toast.success('正在用 gpt-image 生成封面，约 1–2 分钟');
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
		confirmThen('删除这首音乐', `彻底删除上传的「${m.name}」（${formatFileSize(m.size)}，同名同大小的重复上传一起删），删除后不能恢复。`, async () => {
			try {
				const res = await deleteMusicFile(localStorage.token, m.id);
				recentMusic = recentMusic.filter((r) => !(r.id === m.id || (r.name === m.name && r.size === m.size)));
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

	// The sidebar's 视频库 followed while this page is open: SvelteKit keeps the page, so onMount
	// does not read the address again.
	afterNavigate(({ from, to }) => {
		if (!from || !to || from.url.pathname !== to.url.pathname) return;
		tab = to.url.searchParams.get('tab') === 'library' ? 'library' : 'workbench';
	});

	onMount(async () => {
		try {
			settings = normalizeVideoSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null'));
		} catch {
			settings = normalizeVideoSettings(null);
		}
		try {
			prepOptions = normalizePrepOptions(JSON.parse(localStorage.getItem(PREP_KEY) ?? 'null'));
		} catch {
			prepOptions = normalizePrepOptions(null);
		}
		void refreshPcStatus(true);
		const landing = new URL(window.location.href).searchParams;
		if (landing.get('tab') === 'library') tab = 'library';
		const asked = landing.get('task') ?? '';
		focusTask = /^[\w-]{1,128}$/.test(asked) ? asked : '';
		document.addEventListener('visibilitychange', onVisibility);
		void loadTasks().then(async () => {
			if (!focusTask || destroyed) return;
			await tick();
			document.querySelector(`[data-video-task="${focusTask}"]`)?.scrollIntoView?.({ block: 'center' });
		});

		// Work handed over from a chat or another mode (the dock, 「交给…」): the draft is the idea,
		// its files the attachments, its conversation background the brief keeps.
		const incoming = takeHandoff(typeof sessionStorage === 'undefined' ? null : sessionStorage, 'video');
		if (incoming) {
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
		} else {
			// an enhancement started here before a visit elsewhere: its result comes into the box
			// (the video is not started by itself: the attachments did not stay)
			void resumePrep();
		}

		void loadFirst();
		getMusicFiles(localStorage.token)
			.then((list) => (recentMusic = list))
			.catch((error) => console.warn('earlier music unavailable', error));
		if (($models ?? []).length === 0) await ensureModels(localStorage.token, { reason: 'video-studio' }).catch(() => {});
		modelsChecked = true;
		if (tab === 'workbench') ideaBox?.focus();
	});

	const resumePrep = async () => {
		let saved: { id?: string; original?: string; fingerprint?: string } | null = null;
		try {
			saved = JSON.parse(sessionStorage.getItem(PREP_JOB_KEY) ?? 'null');
		} catch {
			saved = null;
		}
		if (!saved?.id) return;
		try {
			const job = await getStudioPrep(localStorage.token, saved.id);
			if (!idea.trim()) idea = saved.original || job.idea;
			// a job saved without its settings snapshot is taken as made for the settings on screen
			await followPrep(job, saved.original || job.idea, saved.fingerprint || prepFingerprint);
		} catch {
			rememberJob(null);
		}
	};

	afterUpdate(() =>
		setModeDraft('video', idea, { from: origin, files: sentFiles })
	);
	onDestroy(() => {
		destroyed = true;
		if (tasksTimer) clearTimeout(tasksTimer);
		if (coversTimer) clearTimeout(coversTimer);
		if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
		clearModeDraft('video');
		if (searchTimer) clearTimeout(searchTimer);
		attachments.forEach((a) => a.preview?.startsWith('blob:') && URL.revokeObjectURL(a.preview));
		if (music?.url.startsWith('blob:')) URL.revokeObjectURL(music.url);
	});

	const chip =
		'rounded-full border px-2.5 py-1 text-xs font-medium transition disabled:opacity-50 border-gray-200/70 bg-white/80 text-gray-600 hover:border-gray-300 hover:text-gray-900 dark:border-gray-700/60 dark:bg-white/[0.03] dark:text-gray-300 dark:hover:border-gray-600 dark:hover:text-white';
	const chipOn =
		'rounded-full border px-2.5 py-1 text-xs font-medium transition border-gray-900 bg-gray-900 text-white dark:border-white dark:bg-white dark:text-gray-900';
</script>

{#if origin}
	<div class="mb-2 flex" data-video-origin>
		<HandoffBack {origin} className="-ml-2.5" />
	</div>
{/if}

<div class="mb-4 flex flex-wrap items-center justify-between gap-3">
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

	{#if tab === 'workbench'}
		<div class="grid w-full grid-cols-2 gap-1.5 sm:w-auto sm:min-w-[20rem]" role="radiogroup" aria-label="视频类型" data-video-kinds>
			{#each VIDEO_KINDS as k (k.key)}
				<button
					type="button"
					role="radio"
					aria-checked={settings.kind === k.key}
					class="min-w-0 rounded-xl border px-3 py-2 text-left transition {settings.kind === k.key
						? 'border-gray-900 bg-gray-900 text-white shadow-sm dark:border-white dark:bg-white dark:text-gray-900'
						: 'border-gray-200/70 bg-white/70 text-gray-700 hover:border-gray-300 dark:border-gray-700/60 dark:bg-white/[0.03] dark:text-gray-200 dark:hover:border-gray-600'}"
					on:click={() => setKind(k.key)}
					data-video-kind={k.key}
				>
					<div class="truncate text-xs font-semibold sm:text-sm">{k.label}</div>
					<div class="truncate text-[10.5px] opacity-70">{k.sub}</div>
				</button>
			{/each}
		</div>
	{/if}
</div>

{#if tab === 'workbench'}
	{#if !isMv}
		<div class="mb-4 glass-item p-3 space-y-2" data-video-douyin-templates>
			<div class="flex flex-wrap items-center justify-between gap-2">
				<div class="flex items-center gap-2">
					<span class="inline-flex items-center rounded-full bg-indigo-500/15 px-2 py-0.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-300">多风格动画</span>
					<span class="text-xs font-semibold text-gray-900 dark:text-gray-100">一键动画配方</span>
				</div>
				<span class="text-[11px] text-gray-500 dark:text-gray-400">拒绝纯文字动效 · 配好贴合字幕的动画画风、分屏 JIZURA 与 9:16 抖音优化</span>
			</div>
			<div class="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
				{#each DOUYIN_TEMPLATES as tpl (tpl.key)}
					{@const active = activeTemplate?.key === tpl.key}
					<button
						type="button"
						class="min-w-0 rounded-xl border px-2.5 py-2 text-left transition {active
							? 'border-indigo-500 bg-indigo-50/90 text-gray-900 ring-1 ring-indigo-500/30 dark:border-indigo-400 dark:bg-indigo-950/35 dark:text-white'
							: 'border-gray-200/70 bg-white/75 text-gray-700 hover:border-gray-300 hover:bg-white dark:border-gray-700/60 dark:bg-white/[0.03] dark:text-gray-200 dark:hover:border-gray-500'}"
						aria-pressed={active}
						on:click={() => applyTemplate(tpl)}
						data-video-template={tpl.key}
					>
						<div class="flex items-center justify-between gap-1">
							<span class="truncate text-xs font-semibold">{tpl.label}</span>
							<span class="shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-medium {active
								? 'bg-indigo-600 text-white'
								: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300'}">{tpl.badge}</span>
						</div>
						<div class="mt-0.5 truncate text-[10.5px] text-gray-500 dark:text-gray-400">{tpl.sub}</div>
					</button>
				{/each}
			</div>
		</div>
	{/if}

	<form
		class="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)] lg:items-start"
		on:submit|preventDefault={start}
		data-video-workbench
	>
		<section class="flex min-w-0 flex-col gap-4">
			<!-- svelte-ignore a11y-no-static-element-interactions -->
			<div
				class="glass-item relative p-4 space-y-3"
				data-scifi-conduit
				on:dragover={(event) => {
					if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
				}}
				on:drop={(event) => {
					if (!event.dataTransfer?.files?.length) return;
					event.preventDefault();
					void addFiles(event.dataTransfer.files);
				}}
			>
				<div class="flex items-center justify-between gap-2">
					<div class="text-sm font-semibold text-gray-900 dark:text-gray-100">{isMv ? '歌名和想要的感觉' : '想要什么样的视频'}</div>
					{#if idea.trim() && !isMv}
						<span class="flex shrink-0 items-center gap-1">
							<button
								type="button"
								class="inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-xs text-gray-600 transition hover:bg-gray-100 hover:text-gray-900 disabled:opacity-50 dark:text-gray-300 dark:hover:bg-gray-800 dark:hover:text-white"
								disabled={preparing}
								title="用 gpt-chat 把需求写完整（需要时先联网查资料、先交给精答或讨论），改写后的需求放回这里"
								on:click={enhance}
								data-video-enhance
							>
								<Sparkles className="size-3.5" strokeWidth="2" />
								<span>{prepared ? '再增强' : '增强'}</span>
							</button>
							<button
								type="button"
								class="h-8 rounded-full px-2.5 text-xs text-gray-500 transition hover:bg-gray-100 hover:text-gray-800 disabled:opacity-50 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200"
								disabled={preparing}
								on:click={() => {
									idea = '';
									prepared = null;
									ideaBox?.focus();
								}}>清空</button
							>
						</span>
					{/if}
				</div>
				<textarea
					bind:this={ideaBox}
					bind:value={idea}
					readonly={preparing}
					rows="6"
					on:keydown={onKeydown}
					on:paste={(event) => {
						const files = Array.from(event.clipboardData?.files ?? []);
						if (!files.length) return;
						event.preventDefault();
						void addFiles(files);
					}}
					placeholder={isMv
						? '可选 · 歌名、歌手、画面意境……例如：《夏日回响》，晴空海风少年感，上半屏日漫卡通 + 下半屏 JIZURA 动效'
						: '写主题、画面故事或想传达的内容……例如：45 秒日漫卡通动画讲“改掉拖延症的一天”，用生活化卡通角色演活心理变化'}
					class="min-h-[8.5rem] max-h-[60vh] w-full resize-y rounded-xl border border-gray-200/60 bg-white/85 p-3 text-base leading-6 text-gray-900 outline-none placeholder:text-gray-400 sm:text-sm dark:border-gray-700/50 dark:bg-gray-900/70 dark:text-gray-100 dark:placeholder:text-gray-500"
					data-video-idea
				/>

				{#if !isMv && !idea.trim()}
					<div class="flex flex-wrap items-center gap-1.5 text-[11px]" data-video-idea-starters>
						<span class="text-gray-400 dark:text-gray-500">灵感示例：</span>
						{#if activeTemplate}
							<button
								type="button"
								class="rounded-full border border-rose-200 bg-rose-50/70 px-2.5 py-0.5 text-rose-700 transition hover:bg-rose-100 dark:border-rose-800/60 dark:bg-rose-950/30 dark:text-rose-300 dark:hover:bg-rose-950/60"
								on:click={() => fillSample(activeTemplate.sample)}
							>填入「{activeTemplate.label}」示例</button>
						{/if}
						{#each DOUYIN_TEMPLATES.slice(0, 3) as t (t.key)}
							{#if !activeTemplate || activeTemplate.key !== t.key}
								<button
									type="button"
									class="rounded-full border border-gray-200/80 px-2.5 py-0.5 text-gray-500 transition hover:border-gray-300 hover:text-gray-800 dark:border-gray-700/70 dark:text-gray-400 dark:hover:border-gray-500 dark:hover:text-gray-200"
									on:click={() => {
										applyTemplate(t);
										fillSample(t.sample);
									}}
								>{t.label}示例</button>
							{/if}
						{/each}
					</div>
				{/if}

				{#if prepStale}
					<p class="text-xs text-amber-700 dark:text-amber-300" role="status" data-video-prep-stale>制作设置已变更，文字修改已保留。{prepOptions.enhance ? '开始制作时会按新设置重新增强。' : '自动增强已关闭，制作者将按新设置调整旧草稿；也可点“再增强”预览。'}</p>
				{/if}

				{#if isMv}
					<div class="space-y-1.5" data-video-lyrics-box>
						<div class="flex items-center justify-between gap-2 text-xs text-gray-500 dark:text-gray-400">
							<span class="font-medium">歌词（可选）</span>
							<span>{lyrics.length}/{MV_LYRICS_MAX}</span>
						</div>
						<textarea
							bind:value={lyrics}
							rows="6"
							maxlength={MV_LYRICS_MAX}
							placeholder="一行一句；带 [00:12.30] 时间的 LRC 最准。不贴也行：会先识别歌词并和人声对齐，拿不准的词会先问你"
							class="max-h-[50vh] w-full resize-y rounded-xl border border-gray-200/60 bg-white/85 p-3 text-sm leading-6 text-gray-900 outline-none placeholder:text-gray-400 dark:border-gray-700/50 dark:bg-gray-900/70 dark:text-gray-100 dark:placeholder:text-gray-500"
							data-video-lyrics
						/>
					</div>
				{/if}

				<StudioPrepPanel
					job={prepJob}
					result={prepared?.result ?? null}
					model={prepared?.model ?? ''}
					onCancel={cancelPrep}
					onUndo={undoPrep}
				/>

				<div class="flex flex-wrap items-center gap-2" data-video-attachments>
					{#each attachments as item (item.key)}
						<div class="relative shrink-0" title={item.name}>
							{#if item.kind === 'image' && item.preview}
								<img src={item.preview} alt={item.name} class="size-14 rounded-xl object-cover ring-1 ring-gray-200/70 dark:ring-white/10" />
							{:else}
								<div class="flex h-14 w-24 flex-col items-center justify-center gap-0.5 rounded-xl bg-gray-100 px-1.5 text-gray-500 ring-1 ring-gray-200/70 dark:bg-gray-800 dark:text-gray-400 dark:ring-white/10">
									<span class="text-[10px] font-semibold uppercase tracking-wide">{item.kind === 'video' ? '视频' : item.kind === 'audio' ? '音频' : '文件'}</span>
									<span class="w-full truncate text-center text-[10px]">{item.name}</span>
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
					{#if attachments.length < MAX_ATTACHMENTS}
						<button
							type="button"
							class="inline-flex items-center gap-1.5 rounded-full border border-dashed border-gray-300 px-3 py-1.5 text-xs text-gray-600 transition hover:border-gray-400 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
							on:click={() => fileInput?.click()}
							data-video-add-file
						>
							<span aria-hidden="true">＋</span> 添加参考附件
						</button>
					{/if}
					<span class="text-xs text-gray-500 dark:text-gray-400">
						{uploading
							? '上传中…'
							: attachments.length
								? '执行者会先看这些再动手'
								: isMv
									? '可选 · LRC / SRT 歌词文件（歌曲在下面单独选）'
									: '可选 · 参考爆款视频、图片素材或脚本，可粘贴或拖进来'}
					</span>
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
				</div>
			</div>

			<!-- svelte-ignore a11y-no-static-element-interactions -->
			<div
				class="glass-item p-4 space-y-3"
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
				<div class="flex items-start justify-between gap-2">
					<div class="min-w-0">
						<div class="text-sm font-semibold text-gray-900 dark:text-gray-100">{isMv ? '歌曲' : '背景音乐'}</div>
						<div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
							{isMv ? '必选 · 成片和这首歌一样长，画面跟着节拍和歌词走' : '可选 · 先选热门 BGM，转场卡在鼓点与高潮上'}
						</div>
					</div>
					{#if music}
						<span class="flex shrink-0 items-center gap-1">
							<button type="button" class="h-8 rounded-full px-2.5 text-xs text-gray-500 transition hover:bg-gray-100 hover:text-gray-800 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200" on:click={() => musicInput?.click()} data-video-music-replace>更换</button>
							<button type="button" class="h-8 rounded-full px-2.5 text-xs text-gray-500 transition hover:bg-gray-100 hover:text-red-600 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-red-400" on:click={dropMusic} data-video-music-remove>移除</button>
						</span>
					{/if}
				</div>

				{#if music}
					{@const key = music.key}
					<div class="flex items-center gap-3 rounded-xl bg-gray-50 p-2.5 ring-1 ring-gray-200/70 dark:bg-gray-900/60 dark:ring-white/10" data-video-music-picked={music.id || 'uploading'}>
						<span class="relative grid size-10 shrink-0 place-items-center rounded-lg bg-gray-900 text-white dark:bg-white dark:text-gray-900" aria-hidden="true">
							<svg class="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></svg>
							{#if music.uploading}
								<UploadProgress progress={music.progress} className="absolute inset-0 rounded-lg bg-black/55 text-white pointer-events-none" ringClassName="size-8" />
							{/if}
						</span>
						<div class="min-w-0 flex-1">
							<div class="truncate text-sm font-medium text-gray-800 dark:text-gray-100" title={music.name}>{music.name}</div>
							<div class="text-xs text-gray-500 dark:text-gray-400">
								{music.seconds ? clockLabel(music.seconds) : music.reading ? '读取时长…' : 'MP3'}{music.size ? ` · ${formatFileSize(music.size)}` : ''}{music.uploading ? ' · 上传中' : ''}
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
					<p class="text-xs leading-relaxed text-gray-500 dark:text-gray-400" data-video-music-hint>
						{musicTooLong
							? `音乐超过 ${MUSIC_MAX_SECONDS / 60} 分钟，按右边选的时长从开头截取`
							: followsMusic
								? '成片和这首音乐一样长，转场卡在节拍上；交付前核验成片里确实是这首音乐'
								: `成片约 ${settings.seconds} 秒，音乐从开头截取、结尾淡出${music.seconds && music.seconds < settings.seconds ? '；音乐比视频短，会循环' : ''}`}
					</p>
					{/if}
				{:else}
					<div class="flex flex-wrap items-center gap-2">
						<button
							type="button"
							class="inline-flex items-center gap-1.5 rounded-full border border-dashed border-gray-300 px-3 py-1.5 text-xs text-gray-600 transition hover:border-gray-400 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
							on:click={() => musicInput?.click()}
							data-video-music-upload
						>
							<span aria-hidden="true">＋</span> 上传 MP3
						</button>
						<span class="text-xs text-gray-500 dark:text-gray-400">MP3，最大 {MUSIC_MAX_BYTES / 1024 / 1024} MB，可拖进来</span>
					</div>
					{#if recentMusic.length}
						<div class="space-y-1.5" data-video-music-recent>
							<div class="text-xs font-medium text-gray-500 dark:text-gray-400">用以前上传的</div>
							<div class="flex flex-wrap gap-1.5">
								{#each recentMusic.slice(0, 6) as m (m.id)}
									<span class="inline-flex max-w-[16rem] items-center rounded-full border border-gray-200/70 bg-white/80 dark:border-gray-700/60 dark:bg-white/[0.03]">
										<button type="button" class="min-w-0 truncate py-1.5 pl-3 pr-1 text-xs font-medium text-gray-600 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white" title={m.name} on:click={() => pickMusic(m)} data-video-music-pick={m.id}>♪ {m.name}</button>
										<button type="button" class="shrink-0 rounded-full px-2 py-1.5 text-gray-400 hover:text-red-600 dark:hover:text-red-400" aria-label="删除 {m.name}" title="删除这首音乐（文件一起删）" on:click={() => removeMusic(m)} data-video-music-delete={m.id}>×</button>
									</span>
								{/each}
							</div>
						</div>
					{/if}
				{/if}
				<input
					bind:this={musicInput}
					type="file"
					accept=".mp3,audio/mpeg"
					hidden
					on:change={(event) => {
						const input = event.currentTarget;
						void uploadMusic(input.files?.[0]);
						input.value = '';
					}}
					data-video-music-input
				/>
			</div>

			<!-- Launch bar with live summary pills -->
			<div class="glass-item p-3.5 space-y-2.5" data-video-launch>
				<div class="flex flex-wrap items-center gap-1.5 text-[11px]">
					<span class="rounded-full bg-gray-100 px-2 py-0.5 font-medium text-gray-700 dark:bg-gray-800 dark:text-gray-200">{settings.frame}</span>
					{#if !isMv}
						<span class="rounded-full bg-gray-100 px-2 py-0.5 font-medium text-gray-700 dark:bg-gray-800 dark:text-gray-200">{lengthSummary}</span>
						<span class="rounded-full bg-indigo-500/12 px-2 py-0.5 font-medium text-indigo-700 dark:text-indigo-300">{recipe.label} · {resolvedStyleLabel}</span>
						{#if settings.recipe !== 'footage' && settings.creative && settings.creative !== 'auto'}
							<span class="rounded-full bg-amber-500/12 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300">编排 · {activeCreative.label}</span>
						{/if}
						{#if settings.recipe === 'split-jizura' || (settings.recipe !== 'footage' && settings.jizuraAccent)}
							<span class="rounded-full bg-violet-500/12 px-2 py-0.5 font-medium text-violet-700 dark:text-violet-300">
								JIZURA · {settings.recipe === 'split-jizura' ? (resolvedSplitDir === 'tb' ? '上下分屏' : '左右分屏') : activeMvTheme.label}
							</span>
						{/if}
						{#if settings.douyin}
							<span class="rounded-full bg-rose-500/12 px-2 py-0.5 font-medium text-rose-700 dark:text-rose-300">抖音动画 · {activeHook.label}</span>
						{/if}
						<span class="rounded-full bg-emerald-500/12 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">{activePace.label}</span>
						<span class="rounded-full bg-gray-100 px-2 py-0.5 text-gray-600 dark:bg-gray-800 dark:text-gray-300">{activeVoiceLabel}</span>
					{:else}
						<span class="rounded-full bg-indigo-500/12 px-2 py-0.5 font-medium text-indigo-700 dark:text-indigo-300">{activeMvVisual.label}</span>
						<span class="rounded-full bg-violet-500/12 px-2 py-0.5 font-medium text-violet-700 dark:text-violet-300">{resolvedStyleLabel} × JIZURA({activeMvTheme.label})</span>
					{/if}
					<span class="rounded-full bg-gray-100 px-2 py-0.5 text-gray-600 dark:bg-gray-800 dark:text-gray-300">{maker.label} · {place.label}</span>
				</div>
				<div class="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
					<span class="text-xs text-gray-500 dark:text-gray-400" data-video-status data-video-blocked={blocked || undefined}>
						{blocked ||
							(isMv
								? `交给 ${maker.label} · ${activeMvVisual.label}（${resolvedStyleLabel} × ${activeMvTheme.label}）· 跟歌一样长 · ${place.label}渲染，同时记成一个对话`
								: `交给 ${maker.label} · ${recipe.label}（${resolvedStyleLabel}）· ${lengthSummary}${musicReady ? ' · 配乐已定' : ''} · ${place.label}渲染，在这里${prepOptions.enhance && (!prepared || prepStale) ? '先增强需求再' : ''}制作，同时记成一个对话`)}
					</span>
					<button type="submit" class="workspace-primary-button w-full shrink-0 sm:w-auto sm:min-w-36" disabled={!!blocked || starting} title={blocked} data-video-start>
						<SidebarModeIcon mode="video" className="size-4" />
						<span>{preparing ? '增强中…' : starting ? '发出中…' : '开始制作'}</span>
					</button>
				</div>
			</div>

			{#if tasks.length}
				<div class="glass-item p-4 space-y-3" data-video-tasks>
					<div class="flex items-center justify-between gap-2">
						<div class="text-sm font-semibold text-gray-900 dark:text-gray-100">制作任务</div>
						<span class="text-xs text-gray-500 dark:text-gray-400">可以离开这页，做好后自动进视频库</span>
					</div>
					{#each visibleTasks as task (task.chatId)}
						<VideoTaskCard
							{task}
							where="studio"
							stopping={stoppingTask === task.chatId}
							highlight={task.chatId === focusTask}
							on:stop={(event) => stopTask(event.detail)}
							deleting={deletingTask === task.chatId}
							on:delete={(event) => removeTask(event.detail)}
						/>
					{/each}
					{#if historyTasks.length}
						<div class="flex flex-wrap items-center justify-between gap-2">
							<button
								type="button"
								class="rounded-lg py-1 text-xs text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100"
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
								{#each historyTasks as task (task.chatId)}
									<VideoTaskCard {task} where="studio" deleting={deletingTask === task.chatId} on:delete={(event) => removeTask(event.detail)} />
								{/each}
							{/if}
						</div>
					{/if}
				</div>
			{/if}

			{#if videos.length}
				<div class="glass-item p-4 space-y-3" data-video-recent>
					<div class="flex items-center justify-between">
						<div class="text-sm font-semibold text-gray-900 dark:text-gray-100">最近做好的</div>
						<button type="button" class="text-xs text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200" on:click={() => setTab('library')}>全部视频 →</button>
					</div>
					<div class="grid grid-cols-2 gap-2 sm:grid-cols-3">
						{#each videos.slice(0, 3) as video (video.id)}
							<button type="button" class="group min-w-0 text-left" on:click={() => play(video)}>
								<div class="relative aspect-video overflow-hidden rounded-lg bg-gray-950">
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
				</div>
			{/if}
		</section>

		<section class="flex min-w-0 flex-col gap-3.5" data-video-settings>
			<!-- Card 1: Douyin Viral Engine + Core Output Spec -->
			<div class="glass-item p-4 space-y-3.5">
				{#if !isMv}
					<div class="space-y-2 rounded-xl border p-3 transition {settings.douyin
						? 'border-rose-300/70 bg-rose-50/40 dark:border-rose-500/35 dark:bg-rose-950/20'
						: 'border-gray-200/70 bg-gray-50/40 dark:border-gray-700/60 dark:bg-white/[0.02]'}" data-video-douyin-panel>
						<div class="flex items-center justify-between gap-2">
							<div class="min-w-0">
								<div class="flex items-center gap-1.5 text-sm font-semibold text-gray-900 dark:text-gray-100">
									<span>抖音爆款优化</span>
									{#if settings.douyin && settings.frame === '9:16'}
										<span class="rounded-full bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-600 dark:text-rose-300">9:16 安全区已保护</span>
									{/if}
								</div>
								<p class="text-[11px] text-gray-500 dark:text-gray-400">
									{settings.douyin
										? '0.5 秒双钩子 · 1.5–3 秒快切 · 内容塞满无冷场 · 9:16 安全区 · 有字幕不堆文字动效'
										: '已关闭：按所选节奏制作多风格动画'}
								</p>
							</div>
							<button
								type="button"
								role="switch"
								aria-checked={settings.douyin}
								class="shrink-0 rounded-full border px-3 py-1 text-xs font-semibold transition {settings.douyin
									? 'border-rose-600 bg-rose-600 text-white dark:border-rose-500 dark:bg-rose-500'
									: 'border-gray-300 bg-white text-gray-600 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300'}"
								on:click={() => (settings = { ...settings, douyin: !settings.douyin })}
								data-video-douyin-toggle
							>{settings.douyin ? '已开启' : '未开启'}</button>
						</div>

						{#if settings.douyin}
							<div class="space-y-1.5 pt-1">
								<div class="text-[11px] font-medium text-gray-600 dark:text-gray-300">前 3 秒开场钩子</div>
								<div class="flex flex-wrap gap-1.5" data-video-hooks>
									{#each VIDEO_HOOKS as h (h.key)}
										<button
											type="button"
											class={settings.hook === h.key ? chipOn : chip}
											aria-pressed={settings.hook === h.key}
											title={h.sub}
											on:click={() => (settings = { ...settings, hook: h.key })}
											data-video-hook={h.key}
										>{h.label}</button>
									{/each}
								</div>
								<p class="text-[11px] leading-relaxed text-gray-500 dark:text-gray-400">{activeHook.sub} · {activeHook.guide}</p>
							</div>
						{/if}
					</div>

					<div class="space-y-1.5" data-video-paces>
						<div class="flex flex-wrap items-center justify-between gap-2">
							<span class="text-xs font-medium text-gray-500 dark:text-gray-400">节奏与内容密度</span>
							<span class="text-[11px] text-gray-500 dark:text-gray-400">{activePace.sub}</span>
						</div>
						<div class="flex flex-wrap gap-1.5">
							{#each VIDEO_PACES as p (p.key)}
								<button
									type="button"
									class={(settings.pace ?? 'fast') === p.key ? chipOn : chip}
									aria-pressed={(settings.pace ?? 'fast') === p.key}
									title={p.sub}
									on:click={() => (settings = { ...settings, pace: p.key })}
									data-video-pace={p.key}
								>{p.label}</button>
							{/each}
						</div>
					</div>
				{/if}

				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-1.5">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400">画幅</div>
						<div class="flex flex-wrap gap-1.5">
							{#each VIDEO_FRAMES as f (f.key)}
								<button type="button" class={settings.frame === f.key ? chipOn : chip} on:click={() => (settings = { ...settings, frame: f.key })} title={f.size} data-video-frame={f.key}>
									{f.label} {f.key}{#if f.tag}<span class="ml-1 opacity-75">· {f.tag}</span>{/if}
								</button>
							{/each}
						</div>
					</div>
					{#if !isMv}
					<div class="space-y-1.5">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400">
							时长{followsMusic ? ` · 跟背景音乐${music?.seconds ? `（${clockLabel(music.seconds)}）` : ''}` : ''}
						</div>
						<div class="flex flex-wrap gap-1.5">
							<button
								type="button"
								class={followsMusic ? chipOn : chip}
								disabled={musicTooLong}
								title={music ? '' : '上传一首 MP3，成片和它一样长（适合把 MP3 做成 MP4）'}
								on:click={followMusic}
								data-video-length="music"
							>
								跟随音乐{music?.seconds ? `（${clockLabel(music.seconds)}）` : ''}
							</button>
							{#each VIDEO_LENGTHS as s}
								<button type="button" class={settings.seconds === s && !followsMusic ? chipOn : chip} on:click={() => setLength(s)} data-video-length={s}>
									{s >= 60 ? `${s / 60} 分钟` : `${s} 秒`}
								</button>
							{/each}
						</div>
					</div>
					<div class="space-y-1.5">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400">配音</div>
						<div class="flex flex-wrap gap-1.5">
							{#each VIDEO_VOICES as v (v.key)}
								<button type="button" class={settings.voice === v.key ? chipOn : chip} on:click={() => (settings = { ...settings, voice: v.key })} data-video-voice={v.key || 'none'}>
									{v.label}
								</button>
							{/each}
						</div>
					</div>
					<div class="space-y-1.5">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400">字幕</div>
						<div class="flex flex-wrap gap-1.5">
							<button type="button" class={settings.subtitles ? chipOn : chip} on:click={() => (settings = { ...settings, subtitles: true })} data-video-subtitles="on">烧录字幕</button>
							<button type="button" class={!settings.subtitles ? chipOn : chip} on:click={() => (settings = { ...settings, subtitles: false })} data-video-subtitles="off">不要字幕</button>
						</div>
						{#if settings.subtitles}
							<p class="text-[10.5px] leading-relaxed text-gray-500 dark:text-gray-400">已有字幕：画面专注贴合字幕的动画演绎，不堆砌文字动效</p>
						{/if}
					</div>
					{/if}
				</div>
			</div>

			<!-- Card 2: Creative Direction (Recipe + Animation Styles + PC JIZURA / MV Split-Screen & Styles) -->
			<div class="glass-item p-4 space-y-4">
				{#if isMv}
					<div class="space-y-2" data-video-mv-visuals>
						<div class="flex items-center justify-between gap-2">
							<div class="text-sm font-semibold text-gray-900 dark:text-gray-100">MV 布局形式</div>
							<span class="text-[11px] text-gray-500 dark:text-gray-400">拒绝纯文字 PV · 卡通动画与动效结合</span>
						</div>
						<div class="grid gap-2 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
							{#each MV_VISUALS as v (v.key)}
								<button
									type="button"
									class="rounded-xl border px-3 py-2 text-left transition {settings.mvVisual === v.key
										? 'border-gray-900 bg-gray-900 text-white dark:border-white dark:bg-white dark:text-gray-900'
										: 'border-gray-200/70 bg-white/70 text-gray-700 hover:border-gray-300 dark:border-gray-700/60 dark:bg-white/[0.03] dark:text-gray-200 dark:hover:border-gray-600'}"
									aria-pressed={settings.mvVisual === v.key}
									on:click={() => (settings = { ...settings, mvVisual: v.key })}
									data-video-mv-visual={v.key}
								>
									<div class="flex items-center justify-between gap-1">
										<span class="text-xs font-semibold sm:text-sm">{v.label}</span>
										{#if v.tag}
											<span class="shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-medium {settings.mvVisual === v.key
												? 'bg-white/20 text-white dark:bg-gray-900/15 dark:text-gray-900'
												: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-300'}">{v.tag}</span>
										{/if}
									</div>
									<div class="mt-0.5 text-[11px] opacity-75">{v.sub}</div>
								</button>
							{/each}
						</div>
					</div>

					<VideoStylePicker
						title="卡通 / 动画画风"
						mvMode={true}
						value={settings.style}
						custom={settings.customStyle}
						appearance={settings.appearance}
						recipe="explainer"
						onAppearance={(appearance) => (settings = { ...settings, appearance })}
						disabled={preparing || starting}
						{hasReference}
						pick={stylePick}
						onChange={(style, customStyle) => (settings = { ...settings, style, customStyle })}
					/>

					<div class="space-y-3 rounded-xl border border-violet-200/70 bg-violet-50/35 p-3 dark:border-violet-500/30 dark:bg-violet-950/20" data-video-mv-themes>
						<div class="flex flex-wrap items-center justify-between gap-2">
							<div class="text-sm font-semibold text-gray-900 dark:text-gray-100">PC JIZURA 动效风格</div>
							<span class="text-[11px] text-violet-700 dark:text-violet-300">
								{settings.mvVisual === 'animated' ? '用于片头/间奏/高潮动效联动' : '用于动效半屏（27 种风格）'}
							</span>
						</div>
						<div class="space-y-1.5">
							<div class="text-[11px] font-medium text-gray-600 dark:text-gray-300">动效基调（--theme）</div>
							<div class="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
								{#each MV_THEMES as t (t.key)}
									<button
										type="button"
										class="rounded-xl border px-2.5 py-1.5 text-left transition {settings.mvTheme === t.key
											? 'border-gray-900 bg-gray-900 text-white dark:border-white dark:bg-white dark:text-gray-900'
											: 'border-gray-200/70 bg-white/80 text-gray-700 hover:border-gray-300 dark:border-gray-700/60 dark:bg-white/[0.03] dark:text-gray-200 dark:hover:border-gray-600'}"
										aria-pressed={settings.mvTheme === t.key}
										on:click={() => (settings = { ...settings, mvTheme: t.key })}
										data-video-mv-theme={t.key}
									>
										<div class="text-xs font-semibold">{t.label}</div>
										<div class="truncate text-[10px] opacity-70">{t.sub}</div>
									</button>
								{/each}
							</div>
						</div>
						<div class="space-y-1.5" data-video-jizura-styles>
							<div class="text-[11px] font-medium text-gray-600 dark:text-gray-300">JIZURA 视觉皮肤（--style，可选）</div>
							<div class="flex flex-wrap gap-1.5">
								{#each JIZURA_STYLES as js (js.key)}
									<button
										type="button"
										class={settings.jizuraStyle === js.key ? chipOn : chip}
										aria-pressed={settings.jizuraStyle === js.key}
										title={js.sub}
										on:click={() => (settings = { ...settings, jizuraStyle: js.key })}
										data-video-jizura-style={js.key}
									>{js.label}</button>
								{/each}
							</div>
							<p class="text-[11px] leading-relaxed text-gray-500 dark:text-gray-400">
								{activeJizuraStyle.sub}；{settings.mvVisual === 'animated'
									? '全屏动画为主，高潮和间奏可融合家里电脑 JIZURA 动效'
									: '一半贴歌词卡通动画（Remotion），一半 PC JIZURA 动效层（PC 关机自动回落 Remotion 同等动效）'}，不配音、不另加生硬字幕条，封面在第 0 帧。
							</p>
						</div>
					</div>
				{:else}
					<div class="space-y-2">
						<div class="text-sm font-semibold text-gray-900 dark:text-gray-100">做法</div>
						<div class="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-3">
							{#each VIDEO_RECIPES as r (r.key)}
								<button
									type="button"
									class="rounded-xl border px-2.5 py-2 text-left transition {settings.recipe === r.key
										? 'border-gray-900 bg-gray-900 text-white dark:border-white dark:bg-white dark:text-gray-900'
										: 'border-gray-200/70 bg-white/70 text-gray-700 hover:border-gray-300 dark:border-gray-700/60 dark:bg-white/[0.03] dark:text-gray-200 dark:hover:border-gray-600'}"
									aria-pressed={settings.recipe === r.key}
									on:click={() => (settings = { ...settings, recipe: r.key })}
									data-video-recipe={r.key}
								>
									<div class="text-xs font-semibold sm:text-sm">{r.label}</div>
									<div class="truncate text-[10.5px] opacity-70">{r.sub}</div>
								</button>
							{/each}
						</div>
						<p class="text-xs leading-relaxed text-gray-500 dark:text-gray-400">{recipe.hint}</p>
					</div>

					{#if settings.recipe !== 'footage'}
						<div class="space-y-1.5" data-video-creatives>
							<div class="flex flex-wrap items-center justify-between gap-2">
								<span class="text-xs font-medium text-gray-600 dark:text-gray-300">动画编排手法</span>
								<span class="text-[11px] text-gray-500 dark:text-gray-400">决定视觉隐喻、节奏反差与创意转场</span>
							</div>
							<div class="flex flex-wrap gap-1.5">
								{#each VIDEO_CREATIVES as c (c.key)}
									<button
										type="button"
										class={(settings.creative ?? 'auto') === c.key ? chipOn : chip}
										aria-pressed={(settings.creative ?? 'auto') === c.key}
										title={c.sub}
										on:click={() => (settings = { ...settings, creative: c.key })}
										data-video-creative={c.key}
									>{c.label}</button>
								{/each}
							</div>
							<p class="text-[11px] leading-relaxed text-gray-500 dark:text-gray-400">{activeCreative.sub} · {activeCreative.short}</p>
						</div>
					{/if}

					{#if settings.recipe === 'split-jizura'}
						<div class="space-y-3 rounded-xl border border-violet-200/70 bg-violet-50/35 p-3 dark:border-violet-500/30 dark:bg-violet-950/20" data-video-jizura-panel>
							<div class="flex flex-wrap items-center justify-between gap-2">
								<span class="text-xs font-semibold text-gray-900 dark:text-gray-100">分屏布局与 PC JIZURA 动效</span>
								<span class="text-[11px] text-violet-700 dark:text-violet-300">一半卡通动画 + 一半 JIZURA</span>
							</div>
							<div class="space-y-1.5">
								<div class="text-[11px] font-medium text-gray-600 dark:text-gray-300">分屏方向</div>
								<div class="flex flex-wrap gap-1.5" data-video-split-layouts>
									{#each SPLIT_LAYOUTS as l (l.key)}
										<button
											type="button"
											class={settings.splitLayout === l.key ? chipOn : chip}
											aria-pressed={settings.splitLayout === l.key}
											title={l.sub}
											on:click={() => (settings = { ...settings, splitLayout: l.key })}
											data-video-split-layout={l.key}
										>{l.label}</button>
									{/each}
								</div>
							</div>
							<div class="space-y-1.5">
								<div class="text-[11px] font-medium text-gray-600 dark:text-gray-300">JIZURA 动效基调</div>
								<div class="flex flex-wrap gap-1.5">
									{#each MV_THEMES as t (t.key)}
										<button
											type="button"
											class={settings.mvTheme === t.key ? chipOn : chip}
											aria-pressed={settings.mvTheme === t.key}
											title={t.sub}
											on:click={() => (settings = { ...settings, mvTheme: t.key })}
											data-video-mv-theme={t.key}
										>{t.label}</button>
									{/each}
								</div>
							</div>
							<div class="space-y-1.5" data-video-jizura-styles>
								<div class="text-[11px] font-medium text-gray-600 dark:text-gray-300">JIZURA 视觉皮肤</div>
								<div class="flex flex-wrap gap-1.5">
									{#each JIZURA_STYLES as js (js.key)}
										<button
											type="button"
											class={settings.jizuraStyle === js.key ? chipOn : chip}
											aria-pressed={settings.jizuraStyle === js.key}
											title={js.sub}
											on:click={() => (settings = { ...settings, jizuraStyle: js.key })}
											data-video-jizura-style={js.key}
										>{js.label}</button>
									{/each}
								</div>
							</div>
						</div>
					{:else if settings.recipe !== 'footage'}
						<div class="space-y-2 rounded-xl border border-gray-200/75 bg-gray-50/50 p-3 dark:border-gray-700/60 dark:bg-white/[0.02]" data-video-jizura-accent-panel>
							<div class="flex items-center justify-between gap-2">
								<div class="min-w-0">
									<div class="text-xs font-semibold text-gray-900 dark:text-gray-100">PC JIZURA 动效加持</div>
									<p class="text-[11px] text-gray-500 dark:text-gray-400">
										{settings.jizuraAccent
											? '片头转场与高潮可融合家里电脑 JIZURA（27 种风格），主体保持全动画'
											: '仅使用 Remotion 动画渲染'}
									</p>
								</div>
								<button
									type="button"
									role="switch"
									aria-checked={settings.jizuraAccent}
									class="shrink-0 rounded-full border px-2.5 py-1 text-xs font-medium transition {settings.jizuraAccent
										? 'border-violet-600 bg-violet-600 text-white dark:border-violet-500 dark:bg-violet-500'
										: 'border-gray-300 bg-white text-gray-600 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300'}"
									on:click={() => (settings = { ...settings, jizuraAccent: !settings.jizuraAccent })}
									data-video-jizura-accent
								>{settings.jizuraAccent ? '已开启' : '未开启'}</button>
							</div>
							{#if settings.jizuraAccent}
								<div class="flex flex-wrap gap-1.5 pt-0.5">
									{#each MV_THEMES as t (t.key)}
										<button
											type="button"
											class={settings.mvTheme === t.key ? chipOn : chip}
											aria-pressed={settings.mvTheme === t.key}
											title={t.sub}
											on:click={() => (settings = { ...settings, mvTheme: t.key })}
											data-video-mv-theme={t.key}
										>{t.label}</button>
									{/each}
								</div>
							{/if}
						</div>
					{/if}

					<VideoStylePicker
						title="动画画风"
						value={settings.style}
						custom={settings.customStyle}
						appearance={settings.appearance}
						recipe={settings.recipe}
						onAppearance={(appearance) => (settings = { ...settings, appearance })}
						disabled={preparing || starting}
						{hasReference}
						pick={stylePick}
						onChange={(style, customStyle) => (settings = { ...settings, style, customStyle })}
					/>
				{/if}
			</div>

			<!-- Card 3: Execution Pipeline (Enhancement, Maker, Render Location) -->
			<div class="glass-item p-4 space-y-3.5" data-video-pipeline>
				<div class="flex flex-wrap items-center justify-between gap-2">
					<div class="text-sm font-semibold text-gray-900 dark:text-gray-100">制作管线</div>
					{#if pc}
						<button
							type="button"
							class="flex min-w-0 items-center gap-1.5 rounded-full px-1.5 py-0.5 text-[11px] text-gray-500 transition hover:bg-gray-100 hover:text-gray-800 disabled:opacity-60 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200"
							title={pc.checkedAt ? `${new Date(pc.checkedAt).toLocaleString()} 检测；点击刷新状态` : '点击刷新家里电脑状态'}
							disabled={pcRefreshing}
							on:click={() => void refreshPcStatus(true)}
							data-pc-status={pc.state}
						>
							<span
								class="size-1.5 shrink-0 rounded-full {pc.state === 'ready'
									? 'bg-emerald-500'
									: pc.state === 'off' || pc.state === 'unknown'
										? 'bg-gray-400'
										: 'bg-amber-500'}"
								aria-hidden="true"
							/>
							<span class="truncate">家里电脑{PC_LABEL[pc.state]}{pcAgo(pc.checkedAt) ? ` · ${pcAgo(pc.checkedAt)}` : ''}</span>
						</button>
					{/if}
				</div>

				{#if !isMv}
					<div class="space-y-1.5" data-video-prep-options>
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400">提示词增强</div>
						<div class="flex flex-wrap gap-1.5">
							<button type="button" class={prepOptions.enhance ? chipOn : chip} aria-pressed={prepOptions.enhance} on:click={() => setPrepOption({ enhance: !prepOptions.enhance })} data-video-prep="enhance">
								开始前自动增强
							</button>
							<button type="button" class={prepOptions.research ? chipOn : chip} aria-pressed={prepOptions.research} on:click={() => setPrepOption({ research: !prepOptions.research })} data-video-prep="research">
								联网搜索
							</button>
							<button type="button" class={prepOptions.deeper ? chipOn : chip} aria-pressed={prepOptions.deeper} on:click={() => setPrepOption({ deeper: !prepOptions.deeper })} data-video-prep="deeper">
								需要时先精答 / 讨论
							</button>
						</div>
						<p class="text-[11px] leading-relaxed text-gray-500 dark:text-gray-400">
							gpt-chat 以动画导演视角构思视觉隐喻、变速节奏与创意转场，需要时自动联网查证并拆好分镜；点完开始制作即可离开。{prepOptions.enhance
								? ''
								: '已关自动增强：可点需求框右上「增强」先预览改写。'}
						</p>
					</div>
				{/if}

				<div class="space-y-1.5">
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400">谁来做</div>
					<div class="grid grid-cols-3 gap-1.5 sm:grid-cols-4 lg:grid-cols-3 xl:grid-cols-4">
						{#each VIDEO_MAKERS as m (m.key)}
							<button
								type="button"
								class="min-w-0 rounded-xl border px-2 py-1.5 text-left transition {settings.maker === m.key
									? 'border-gray-900 bg-gray-900 text-white dark:border-white dark:bg-white dark:text-gray-900'
									: 'border-gray-200/70 bg-white/70 text-gray-700 hover:border-gray-300 dark:border-gray-700/60 dark:bg-white/[0.03] dark:text-gray-200 dark:hover:border-gray-600'}"
								aria-pressed={settings.maker === m.key}
								on:click={() => (settings = { ...settings, maker: m.key })}
								data-video-maker={m.key || 'hermes'}
							>
								<div class="truncate text-xs font-semibold">{m.label}</div>
								<div class="truncate text-[10px] opacity-70">{m.sub}</div>
							</button>
						{/each}
					</div>
					<p class="text-[11px] leading-relaxed text-gray-500 dark:text-gray-400">
						{settings.maker
							? `消息前加 /${settings.maker}，由 ${maker.label} 在后台独占制作，做完把成片和报告发回对话。`
							: 'Hermes 自己用视频技能制作，过程和成片都在对话里。'}
					</p>
				</div>

				<div class="space-y-1.5">
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400">生成位置</div>
					<div class="grid grid-cols-2 gap-1.5">
						{#each VIDEO_PLACES as p (p.key)}
							<button
								type="button"
								class="min-w-0 rounded-xl border px-2.5 py-1.5 text-left transition {settings.place === p.key
									? 'border-gray-900 bg-gray-900 text-white dark:border-white dark:bg-white dark:text-gray-900'
									: 'border-gray-200/70 bg-white/70 text-gray-700 hover:border-gray-300 dark:border-gray-700/60 dark:bg-white/[0.03] dark:text-gray-200 dark:hover:border-gray-600'}"
								aria-pressed={settings.place === p.key}
								on:click={() => (settings = { ...settings, place: p.key })}
								data-video-place={p.key}
							>
								<div class="truncate text-xs font-semibold">{p.label}</div>
								<div class="truncate text-[10.5px] opacity-70">{p.sub}</div>
							</button>
						{/each}
					</div>
					<p class="text-[11px] leading-relaxed text-gray-500 dark:text-gray-400">
						{settings.place === 'pc'
							? pc?.state === 'on-wsl-hung'
								? '家里电脑已开机但 WSL 无响应：将自动改在服务器渲染（渲染后可用 pc-video sync-to-pc 传到电脑 D 盘；需在电脑上运行 wsl --shutdown 或重启恢复 WSL）。'
								: pc && pc.state !== 'ready' && pc.state !== 'unknown'
									? '家里电脑现在不在线：会自动改在服务器渲染，成片回到这里（歌词 MV 要等电脑开机）。'
									: '画面渲染和合成放到家里电脑（快约 4 倍），成片存在电脑的 D:\\HermesWork\\视频\\；电脑关机或 WSL 无响应时自动改在服务器做。'
							: '全部在服务器上渲染，不用家里电脑。'}
					</p>
				</div>
			</div>

			<details class="glass-item p-4 group" data-video-brief>
				<summary class="cursor-pointer select-none text-sm font-semibold text-gray-900 dark:text-gray-100">
					发出去的需求
					<span class="ml-1 text-xs font-normal text-gray-500 dark:text-gray-400">（按上面的选择自动写好）</span>
				</summary>
				<pre class="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-gray-50 p-3 text-xs leading-relaxed text-gray-700 dark:bg-gray-900/70 dark:text-gray-300">{brief}</pre>
			</details>
		</section>
	</form>
{:else}
	<div class="workspace-section space-y-4" data-video-library>
		<div class="flex flex-wrap items-center justify-between gap-2">
			<div class="text-lg font-semibold text-gray-900 dark:text-gray-100">视频库</div>
			<div class="text-xs text-gray-500 dark:text-gray-400">Hermes 对话和 runner 报告交付的视频都会自动收进来</div>
		</div>
		<div class="workspace-search">
			<svg class="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"
				><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg
			>
			<input bind:value={query} placeholder="按文件名搜索…" class="flex-1 bg-transparent text-sm outline-none" data-video-search />
		</div>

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
								<span class="absolute bottom-2 left-2 rounded-full bg-black/55 px-2 py-0.5 text-[10.5px] text-white backdrop-blur" data-video-cover-drawing={video.id}>封面生成中…</span>
							{/if}
							<span class="absolute inset-0 grid place-items-center bg-black/10 transition group-hover:bg-black/25">
								<span class="grid size-10 place-items-center rounded-full bg-white/90 text-gray-900 shadow-lg transition group-hover:scale-105">▶</span>
							</span>
							<span class="absolute left-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-[10.5px] font-medium text-white backdrop-blur">
								{makerLabel(video)}
							</span>
						</button>
						<div class="space-y-1 p-2">
							<div class="line-clamp-2 text-sm font-medium text-gray-800 dark:text-gray-100" title={video.name}>{videoTitle(video)}</div>
							<div class="flex items-center justify-between gap-2 text-xs text-gray-500">
								<span class="truncate">{dateLabel(video.createdAt)}{video.size ? ` · ${formatFileSize(video.size)}` : ''}</span>
								<span class="flex shrink-0 items-center gap-0.5">
									{#if video.chatId}
										<a href="/c/{encodeURIComponent(video.chatId)}" class="rounded-full px-2 py-0.5 hover:bg-gray-100 hover:text-gray-800 dark:hover:bg-gray-800 dark:hover:text-gray-200" title="打开做这个视频的对话" data-video-chat>对话</a>
									{:else if runSource(video)}
										<span class="rounded-full px-2 py-0.5" title="在 {runSource(video)} 发起的 {video.runner ?? ''} 运行 {video.runId}" data-video-run={video.runId}>{runSource(video)}</span>
									{/if}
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
		{:else}
			<div class="workspace-empty-state">
				<div class="mx-auto flex size-14 items-center justify-center rounded-2xl bg-gray-100 text-gray-400 dark:bg-gray-800 dark:text-gray-500">
					<SidebarModeIcon mode="video" className="size-7" />
				</div>
				<div class="mt-4 text-base font-semibold text-gray-900 dark:text-gray-100">
					{!libraryLoaded ? '正在读取…' : asked ? '没有找到匹配的视频' : '还没有视频'}
				</div>
				<div class="mt-2 text-sm text-gray-500 dark:text-gray-400">
					{asked ? '换个关键词试试' : '在工作台交给 Hermes 或 runner 做一个，或者在对话里让它们做；交付的视频会自动出现在这里。'}
				</div>
				{#if libraryLoaded && !asked}
					<button type="button" class="workspace-secondary-button mt-5 text-xs" on:click={() => setTab('workbench')}>去工作台</button>
				{/if}
			</div>
		{/if}
	</div>
{/if}

{#if playing}
	<Modal bind:show={playerOpen} size="3xl">
		<div class="space-y-3 p-1" data-video-player>
			<div class="flex items-center justify-between gap-2 px-1">
				<div class="min-w-0 truncate text-sm font-semibold text-gray-900 dark:text-gray-100">{videoTitle(playing)}</div>
				<button type="button" class="rounded-lg p-1 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800" aria-label="关闭" on:click={() => (playerOpen = false)}>
					<XMark className="size-4" />
				</button>
			</div>
			<!-- svelte-ignore a11y-media-has-caption -->
			<video src={playing.url} poster={videoPoster(playing) || undefined} controls autoplay playsinline class="max-h-[70vh] w-full rounded-xl bg-black" />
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
						disabled={playing.coverStatus === 'generating' || redrawing === playing.id}
						title={playing.coverStatus === 'failed' && playing.coverError ? `上次失败：${playing.coverError}` : '用 gpt-image 按首帧重画封面'}
						on:click={() => playing && redrawCover(playing)}
						data-video-cover-redraw
						>{playing.coverStatus === 'generating' ? '封面生成中…' : playing.cover ? '重新生成封面' : '生成封面'}</button
					>
					<a class="workspace-secondary-button text-xs" href={playing.url} download={playing.name}>下载</a>
				</span>
			</div>
		</div>
	</Modal>
{/if}

<ConfirmDialog
	bind:show={ask.show}
	title={ask.title}
	message={ask.message}
	confirmLabel="删除"
	onConfirm={() => ask.run()}
/>
