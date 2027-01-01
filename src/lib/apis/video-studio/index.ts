import { WEBUI_API_BASE_URL } from '$lib/constants';
import { videoThumbUrl } from '$lib/utils/lazy-video';
import { parseJsonResponse } from '../response';

const VIDEO_STUDIO_API_BASE_URL = `${WEBUI_API_BASE_URL}/video-studio`;

/** The picture a video shows before it plays: its cover, else its first frame as a small JPEG
 * (utils/lazy-video). Tiles and players show this instead of buffering the video itself. */
export const videoPoster = (video: { cover?: string; fileId?: string }): string =>
	video.cover || (video.fileId ? videoThumbUrl(video.fileId) : '');

/** A video Hermes or a runner handed over (backend utils/video_library.py). */
export type LibraryVideo = {
	id: string;
	fileId: string;
	url: string;
	name: string;
	title: string;
	size: number;
	contentType: string;
	/** Hermes' own reply, or a runner's report. */
	origin: 'hermes' | 'runner';
	createdAt: number;
	/** The chat it came in, while that chat is still there. */
	chatId?: string;
	chatTitle?: string;
	/** The background run that made it (a runner's report): its id, runner, where it was
	 * started (telegram, api_server) and its task. */
	runId?: string;
	runner?: string;
	platform?: string;
	runTitle?: string;
	/** 视频封面 (backend utils/video_cover.py): gpt-image redraws the first frame once the video is
	 * in; `cover` is the picture (the players' poster) when `coverStatus` is ready. */
	cover?: string;
	coverStatus?: 'generating' | 'ready' | 'failed';
	coverError?: string;
	/** 时间码批注 on it (read with the video that is opened) */
	noteCount?: number;
};

const headers = (token: string) => ({ Accept: 'application/json', authorization: `Bearer ${token}` });

/** One page of the library, newest first (`next`: pass it as `before`, null at the end). */
export const getVideoPage = async (
	token: string,
	opts: { limit?: number; before?: string | null; q?: string; id?: string } = {}
): Promise<{ items: LibraryVideo[]; next: string | null }> => {
	const params = new URLSearchParams();
	if (opts.limit) params.set('limit', String(opts.limit));
	if (opts.before) params.set('before', opts.before);
	if (opts.id) params.set('item_id', opts.id);
	if (opts.q?.trim()) params.set('q', opts.q.trim());
	const res = await fetch(`${VIDEO_STUDIO_API_BASE_URL}/items?${params}`, {
		method: 'GET',
		headers: headers(token)
	}).then(parseJsonResponse<{ items: { id: string; data: LibraryVideo; created_at: number }[]; next: string | null }>);
	const items = (Array.isArray(res?.items) ? res.items : [])
		.filter((item) => item?.data?.url)
		.map((item) => ({ ...item.data, id: item.id, createdAt: item.data.createdAt || item.created_at * 1000 }));
	return { items, next: res?.next ?? null };
};

export type VideoCover = Pick<LibraryVideo, 'id' | 'cover' | 'coverStatus' | 'coverError'>;

export const getVideoCovers = async (token: string, ids: string[]): Promise<VideoCover[]> => {
	const rows: VideoCover[] = [];
	for (let i = 0; i < ids.length; i += 100) {
		const batch = await fetch(`${VIDEO_STUDIO_API_BASE_URL}/items/cover-status`, {
			method: 'POST', headers: jsonHeaders(token), body: JSON.stringify({ ids: ids.slice(i, i + 100) })
		}).then(parseJsonResponse<VideoCover[]>);
		rows.push(...batch);
	}
	return rows;
};

/** 时间码批注 of a video as every device shares them (backend utils/video_notes.py): `t` is when a note
 * was last changed (ms), `gone` the deleted ones, `checked` which of the changes asked for last time
 * were made. */
export type VideoNotesState = {
	rows: { id: string; at: number; text: string; t: number }[];
	gone: Record<string, number>;
	checked: Record<string, { ok: boolean; t: number }>;
};
export const getVideoNotes = async (token: string, id: string): Promise<VideoNotesState> =>
	fetch(`${VIDEO_STUDIO_API_BASE_URL}/items/${encodeURIComponent(id)}/notes`, { headers: headers(token) }).then(
		parseJsonResponse<VideoNotesState>
	);
/** Merged into what is kept; the whole comes back. */
export const putVideoNotes = async (token: string, id: string, notes: VideoNotesState): Promise<VideoNotesState> => {
	const body = JSON.stringify(notes);
	return fetch(`${VIDEO_STUDIO_API_BASE_URL}/items/${encodeURIComponent(id)}/notes`, {
		method: 'PUT',
		headers: jsonHeaders(token),
		body,
		// the last change still goes out when the page closes; a browser takes no more than 64 KB that way
		keepalive: body.length < 20_000
	}).then(parseJsonResponse<VideoNotesState>);
};

export type Deleted = { deleted: boolean | number; freed: number; videos?: number };

/** Takes a video out of the library; `files` also deletes the video file and its cover for good
 * (frees the space; the chat that showed it can no longer play it). */
export const deleteLibraryVideo = async (token: string, id: string, files = false): Promise<Deleted> =>
	fetch(`${VIDEO_STUDIO_API_BASE_URL}/items/${encodeURIComponent(id)}${files ? '?files=true' : ''}`, {
		method: 'DELETE',
		headers: headers(token)
	}).then(parseJsonResponse<Deleted>);

/** Deletes this specific MP3 upload. */
export const deleteMusicFile = async (token: string, id: string): Promise<Deleted> =>
	fetch(`${VIDEO_STUDIO_API_BASE_URL}/music/${encodeURIComponent(id)}`, {
		method: 'DELETE',
		headers: headers(token)
	}).then(parseJsonResponse<Deleted>);

/** 删除任务: the task's chat and the videos it made, files included (not while it is being made). */
export const deleteVideoTask = async (token: string, chatId: string): Promise<Deleted> =>
	fetch(`${VIDEO_STUDIO_API_BASE_URL}/tasks/${encodeURIComponent(chatId)}`, {
		method: 'DELETE',
		headers: headers(token)
	}).then(parseJsonResponse<Deleted>);

/** 重新生成封面: a new cover for one library video, drawn in the background (409 while one is). */
export const redrawVideoCover = async (token: string, id: string): Promise<LibraryVideo> => {
	const res = await fetch(`${VIDEO_STUDIO_API_BASE_URL}/items/${encodeURIComponent(id)}/cover`, {
		method: 'POST',
		headers: headers(token)
	}).then(parseJsonResponse<{ id: string; data: LibraryVideo; created_at: number }>);
	return { ...res.data, id: res.id, createdAt: res.data.createdAt || res.created_at * 1000 };
};

/** 裁切 / 删段: trims head/tail or removes middle sections on the server via ffmpeg,
 * producing a new library video while keeping the original intact. */
export const trimLibraryVideo = async (
	token: string,
	id: string,
	payload: { segments: { start: number; end: number; mute?: boolean }[]; title?: string }
): Promise<LibraryVideo> => {
	const res = await fetch(`${VIDEO_STUDIO_API_BASE_URL}/items/${encodeURIComponent(id)}/trim`, {
		method: 'POST',
		headers: jsonHeaders(token),
		body: JSON.stringify(payload)
	}).then(parseJsonResponse<{ id: string; data: LibraryVideo; created_at: number }>);
	return { ...res.data, id: res.id, createdAt: res.data.createdAt || res.created_at * 1000 };
};

/** 家里电脑 (生成位置): whether the home PC is on, as the host last saw it (every 30 s). */
export type PcState = 'ready' | 'off' | 'on-no-ssh' | 'on-untrusted' | 'on-wsl-hung' | 'unknown';
export type PcStatus = { state: PcState; checkedAt: number | null };

export const getPcStatus = async (token: string): Promise<PcStatus> => {
	const res = await fetch(`${VIDEO_STUDIO_API_BASE_URL}/pc`, { method: 'GET', headers: headers(token) }).then(
		parseJsonResponse<PcStatus>
	);
	return { state: res?.state ?? 'unknown', checkedAt: res?.checkedAt ?? null };
};

/** An MP3 the user uploaded before: background music the workbench can pick again. */
export type MusicFile = { id: string; name: string; size: number; createdAt: number };

/** The user's own MP3 uploads, newest first. */
export const getMusicFiles = async (token: string, limit = 12): Promise<MusicFile[]> => {
	const res = await fetch(`${VIDEO_STUDIO_API_BASE_URL}/music?limit=${limit}`, {
		method: 'GET',
		headers: headers(token)
	}).then(parseJsonResponse<MusicFile[]>);
	return Array.isArray(res) ? res.filter((m) => m?.id) : [];
};

export const getMusicPage = async (token: string, q = '', before: string | null = null) => {
	const params = new URLSearchParams({ limit: '24' });
	if (q.trim()) params.set('q', q.trim());
	if (before) params.set('before', before);
	return fetch(`${VIDEO_STUDIO_API_BASE_URL}/music/page?${params}`, { headers: headers(token) })
		.then(parseJsonResponse<{ items: MusicFile[]; next: string | null }>);
};

/** What a finished version was asked to change (再改一版), word for word, and the files it is. */
export type VideoAsked = { text: string; at: number; fileIds: string[] };
export type VideoFinding = { at: number; end: number; sure: boolean; text: string; version: string };

/** A video the workbench started (backend utils/video_tasks.py): its chat, as it stands now. */
export type VideoTask = {
	ideaNote?: string | null;
	id: string;
	chatId: string;
	messageId: string;
	stopRef?: string | null; // exact owner-scoped execution visible in this card
	title: string;
	/** Hermes, or the runner the brief named (codex, reclaude …). */
	maker: string;
	/** running: Hermes is at work · background: a runner makes it, its report comes back to
	 * the chat · done: the video is in the library · replied: answered without a video (it may
	 * be asking something) · failed · stopped */
	state: 'running' | 'background' | 'done' | 'replied' | 'failed' | 'stopped';
	/** What is happening now (or how it ended), one line. */
	now: string;
	/** The 提示词增强 the brief waited for: still going, done, or none. */
	prep: 'running' | 'done' | null;
	/** Tool calls Hermes made so far. */
	steps: number;
	startedAt: number;
	endedAt: number | null;
	videos: Pick<
		LibraryVideo,
		'id' | 'fileId' | 'url' | 'name' | 'title' | 'size' | 'contentType' | 'createdAt' | 'cover' | 'coverStatus'
	>[];
	/** Videos made on the home PC and left there (pc-video deliver): their Windows paths. */
	pcVideos?: string[];
	runner: { runId: string; agent: string; step?: number | null; startedAt?: number | null; activity?: string } | null;
	error: string;
	/** Where a stopped or failed task ended: the enhancement, Hermes' turn, or the runner. */
	endedIn: 'prep' | 'make' | 'runner' | null;
	/** 「用同样需求再做」: what was asked and its files, for the workbench to start from again. */
	again?: { idea: string; files: { id: string; name: string; type: string }[] };
	/** The rounds after the first (an answer, a sample changed, another version): 0 for the first.
	 * The task reads as its current round (`messageId`); `startedAt` is the task's own start. */
	round?: number;
	roundStartedAt?: number;
	/** The reply in the chat whose card stands for the current round (older ones show it too). */
	cardMessageId?: string;
	/** replied: what it waits for — sample (画面小样 to look at), question (a QUESTION), or null. */
	waiting?: 'sample' | 'question' | null;
	/** The QUESTION the round ended with (shortened). */
	question?: string;
	/** The 画面小样 shown: Windows paths on the home PC (opened there), or pictures here. */
	samples?: {
		paths: string[];
		images: { url: string; name: string }[];
		/** short sample clips (a poem's hardest motion) made on the server */
		videos?: { url: string; name: string }[];
		/** a poem's 「## 诗画对照」, plain lines ('' / absent: none) */
		table?: string;
	};
	/** done: what 自动审片 found in this round's video (null: it was not reviewed). `sure`: measured;
	 * otherwise a model's impression. `fileIds`: the library versions it is about. */
	review?: {
		findings: VideoFinding[];
		checked: string;
		fileIds: string[];
	} | null;
	/** done: what this version was asked to change (null: the first one, or asked in other words). */
	asked?: VideoAsked | null;
	/** The task shows 画面小样 first: sample (before the go-ahead) or batch (after it); null: no samples. */
	samplePhase?: 'sample' | 'batch' | null;
	/** background, but its runner is out of quota and goes on by itself once it resets
	 * (`resumeAt` such as "22:41" or "12-18 04:31"; '' when not known). */
	pause?: { resumeAt: string } | null;
	/** Present when the work can go on or be handed over: why it halted, whether the same runner
	 * can go on (`resume`), and the runners that can take it over (given by the server). */
	takeover?: {
		reason: 'quota' | 'failed' | 'stopped';
		resume: boolean;
		targets: { key: string; label: string }[];
	} | null;
	/** The runner this round took the work over from. */
	tookOverFrom?: string | null;
};

/** An answer from a task's card: approve (就按这个做), revise (按意见改小样), answer (回复问题),
 * again (再改一版, a finished task), resume (继续: the same runner goes on), handoff (换 X 接手,
 * with `target`). */
export type VideoReplyAction = 'approve' | 'revise' | 'answer' | 'again' | 'resume' | 'handoff';

const jsonHeaders = (token: string) => ({ ...headers(token), 'Content-Type': 'application/json' });

/** 开始制作: a new Hermes chat with the brief and its files, started on the server. */
export type VideoStartForm = {
	brief: string;
	idea_note?: string;
	idea: string;
	files: { id: string; name: string; type: string }[];
	maker: string;
	client_key: string;
};

export type VideoReceipt = { status: 'missing' | 'pending' } | { status: 'found'; task: VideoTask };

/** Pure lookup: reading a receipt must never start a task or run an enhancement. */
export const getVideoReceipt = (token: string, key: string): Promise<VideoReceipt> =>
	fetch(`${VIDEO_STUDIO_API_BASE_URL}/tasks/receipt?${new URLSearchParams({ client_key: key })}`, {
		method: 'GET', headers: headers(token), cache: 'no-store'
	}).then(parseJsonResponse<VideoReceipt>);

export const startVideoTask = async (token: string, form: VideoStartForm): Promise<VideoTask> => {
	const send = () =>
		fetch(`${VIDEO_STUDIO_API_BASE_URL}/tasks`, {
			method: 'POST',
			headers: jsonHeaders(token),
			body: JSON.stringify(form)
		});
	// A phone may lose the response while the server goes on: ask once more with the same key,
	// which gives back the task already started instead of a second one.
	const res = await send().catch(async () => {
		await new Promise((resolve) => setTimeout(resolve, 1500));
		return send();
	});
	return parseJsonResponse<VideoTask>(res);
};

/** The newest tasks, newest first. */
export const getVideoTasks = async (token: string, limit = 8): Promise<VideoTask[]> => {
	const res = await fetch(`${VIDEO_STUDIO_API_BASE_URL}/tasks?limit=${limit}`, {
		method: 'GET',
		headers: headers(token)
	}).then(parseJsonResponse<VideoTask[]>);
	return Array.isArray(res) ? res.filter((t) => t?.chatId) : [];
};

export const getVideoTaskPage = async (token: string, before: string | null = null): Promise<{ items: VideoTask[]; next: string | null }> => {
	const params = new URLSearchParams({ limit: '24' });
	if (before) params.set('before', before);
	const page = await fetch(`${VIDEO_STUDIO_API_BASE_URL}/tasks/page?${params}`, { headers: headers(token) })
		.then(parseJsonResponse<{ items: VideoTask[]; next: string | null }>);
	if (!Array.isArray(page?.items) || page.items.some(t => !t?.chatId || !t.state) ||
		(page.next !== null && typeof page.next !== 'string')) throw new Error('视频任务列表格式无效');
	return page;
};

/** One task (its chat's card). 404 once the chat is deleted. */
export const getVideoTask = async (token: string, chatId: string): Promise<VideoTask> =>
	fetch(`${VIDEO_STUDIO_API_BASE_URL}/tasks/${encodeURIComponent(chatId)}`, {
		method: 'GET',
		headers: headers(token)
	}).then(parseJsonResponse<VideoTask>);

/** Stops the Hermes turn at work on it, or the runner it handed the work to. */
export const stopVideoTask = async (token: string, chatId: string, expectedRef: string): Promise<VideoTask> =>
	fetch(`${VIDEO_STUDIO_API_BASE_URL}/tasks/${encodeURIComponent(chatId)}/stop`, {
		method: 'POST',
		headers: jsonHeaders(token),
		body: JSON.stringify({ expected_ref: expectedRef })
	}).then(parseJsonResponse<VideoTask>);

/** An answer from the task's card: the chat's next message (back to the runner's session when a
 * runner made the round); the task, now at its next round. 409 when the task moved on or is still
 * being made. The same `clientKey` again (a resend) gives the task back without a second round. */
export const replyVideoTask = async (
	token: string,
	chatId: string,
	form: { action: VideoReplyAction; text: string; expectedRef: string; clientKey: string; target?: string }
): Promise<VideoTask> => {
	const send = () =>
		fetch(`${VIDEO_STUDIO_API_BASE_URL}/tasks/${encodeURIComponent(chatId)}/reply`, {
			method: 'POST',
			headers: jsonHeaders(token),
			body: JSON.stringify({
				action: form.action,
				text: form.text,
				expected_ref: form.expectedRef,
				client_key: form.clientKey,
				...(form.target ? { target: form.target } : {})
			})
		});
	// a phone may lose the response while the server goes on: the same key again is the same answer
	const res = await send().catch(async () => {
		await new Promise((resolve) => setTimeout(resolve, 1500));
		return send();
	});
	return parseJsonResponse<VideoTask>(res);
};

/** Still moving: worth reading again. */
export const videoTaskLive = (task: VideoTask | null | undefined) =>
	task?.state === 'running' || task?.state === 'background';

/** A finished task whose video's cover is still being drawn (worth reading again shortly). */
export const videoTaskCovering = (task: VideoTask | null | undefined) =>
	!!task?.videos.some((v) => v.coverStatus === 'generating');
