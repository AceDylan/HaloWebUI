import { WEBUI_API_BASE_URL } from '$lib/constants';
import type { PersonalFile, SavedWork } from '$lib/apis/personal';
import type { PromptAttachment } from '$lib/apis/prompts';

export const DEVICE_ID_STORAGE_KEY = 'halo.device_id.v1';
export const DISMISSED_DRAFTS_STORAGE_KEY = 'halo.cloud_draft.dismissed.v1';
export const CLOUD_DRAFT_DEBOUNCE_MS = 4000;
export const CLOUD_DRAFT_MIN_TEXT_LENGTH = 30;
export const CLOUD_DRAFT_MAX_TEXT_LENGTH = 64000;
export const CLOUD_DRAFT_MAX_FILES = 8;
export const MAX_DISMISSED_DRAFTS = 50;

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'> | null | undefined;

export interface RestoredComposerFile {
	id: string;
	name: string;
	status: 'uploaded';
	reused: true;
	type: 'image' | 'file';
	url: string;
	size?: number;
}

export interface CloudDraftSnapshot {
	text: string;
	files: unknown[];
	models: string[];
	dispatch: string;
	origin: string;
	device: string;
}

export interface CloudDraftSaveOptions {
	keepalive?: boolean;
}

export interface CloudDraftControllerDeps {
	deviceId: string;
	load: (key: string) => Promise<SavedWork | null>;
	save: (
		key: string,
		value: Partial<SavedWork>,
		expected: string | null,
		options?: CloudDraftSaveOptions
	) => Promise<{ revision: string }>;
	remove: (row: Pick<SavedWork, 'id' | 'revision'>) => Promise<boolean>;
	isDismissed: (key: string, revision: string) => boolean;
	markDismissed: (key: string, revision: string) => void;
	onOfferChange?: (offer: SavedWork | null) => void;
	debounceMs?: number;
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (handle: unknown) => void;
}

let memoryDeviceId = '';

const generateFallbackId = () => {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID();
	}
	return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

const defaultStorage = (): StorageLike =>
	typeof localStorage !== 'undefined' ? localStorage : null;

export const getDeviceId = (storage: StorageLike = defaultStorage()): string => {
	if (storage) {
		try {
			const existing = storage.getItem(DEVICE_ID_STORAGE_KEY)?.trim();
			if (existing) return existing;
			const created = generateFallbackId();
			storage.setItem(DEVICE_ID_STORAGE_KEY, created);
			return created;
		} catch {
			// Fall back to in-memory device id when storage is unavailable.
		}
	}
	memoryDeviceId ||= generateFallbackId();
	return memoryDeviceId;
};

const readDismissedMap = (storage: StorageLike): Record<string, string> => {
	if (!storage) return {};
	try {
		const raw = storage.getItem(DISMISSED_DRAFTS_STORAGE_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		const result: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed)) {
			if (typeof k === 'string' && typeof v === 'string' && k && v) {
				result[k] = v;
			}
		}
		return result;
	} catch {
		return {};
	}
};

export const isCloudDraftDismissed = (
	key: string,
	revision: string,
	storage: StorageLike = defaultStorage()
): boolean => {
	if (!key || !revision) return false;
	const map = readDismissedMap(storage);
	return map[key] === revision;
};

export const markCloudDraftDismissed = (
	key: string,
	revision: string,
	storage: StorageLike = defaultStorage()
): void => {
	if (!storage || !key || !revision) return;
	try {
		const map = readDismissedMap(storage);
		delete map[key];
		map[key] = revision;
		const entries = Object.entries(map);
		const trimmed =
			entries.length > MAX_DISMISSED_DRAFTS
				? Object.fromEntries(entries.slice(entries.length - MAX_DISMISSED_DRAFTS))
				: map;
		storage.setItem(DISMISSED_DRAFTS_STORAGE_KEY, JSON.stringify(trimmed));
	} catch {
		// Ignore private-mode / quota errors.
	}
};

export const extractSyncableFiles = (
	files: unknown[] | null | undefined
): { ids: string[]; uploading: boolean } => {
	const seen = new Set<string>();
	const ids: string[] = [];
	let uploading = false;

	for (const item of files ?? []) {
		if (!item || typeof item !== 'object') continue;
		const file = item as Record<string, unknown>;
		if (file.status === 'uploading') {
			uploading = true;
			continue;
		}
		if (file.status === 'failed' || file.error) continue;
		if (file.collection || file.type === 'collection') continue;
		if (file.type !== 'file' && file.type !== 'image') continue;
		const id = typeof file.id === 'string' ? file.id.trim() : '';
		if (!id || seen.has(id)) continue;
		seen.add(id);
		ids.push(id);
	}

	return { ids, uploading };
};

export const hasSyncableDraftContent = (
	text: string | null | undefined,
	files: unknown[] | null | undefined
): boolean => {
	if ((text ?? '').trim().length > 0) return true;
	return extractSyncableFiles(files).ids.length > 0;
};

export const toDraftValue = ({
	text,
	files,
	models,
	dispatch,
	origin,
	device,
	deviceId
}: CloudDraftSnapshot & { deviceId: string }): Partial<SavedWork> => {
	const { ids } = extractSyncableFiles(files);
	const firstNonEmptyLine =
		(text ?? '')
			.split(/\r?\n/)
			.map((line) => line.trim())
			.find(Boolean) ?? '';
	const title = firstNonEmptyLine.slice(0, 50) || '附件草稿';
	const cleanModels = (models ?? []).filter(
		(model): model is string => typeof model === 'string' && model.trim() !== ''
	);

	return {
		title,
		text: text ?? '',
		files: ids,
		models: cleanModels,
		dispatch: dispatch ?? '',
		origin: origin ?? '',
		device: device || '电脑',
		device_id: deviceId,
		auto: true
	};
};

export const canSync = ({
	text,
	files,
	hasLinkedRow = false
}: {
	text: string;
	files: unknown[];
	hasLinkedRow?: boolean;
}): boolean => {
	const body = text ?? '';
	const { ids, uploading } = extractSyncableFiles(files);
	if (uploading) return false;
	if (body.length > CLOUD_DRAFT_MAX_TEXT_LENGTH) return false;
	if (ids.length > CLOUD_DRAFT_MAX_FILES) return false;
	const trimmedLen = body.trim().length;
	if (trimmedLen === 0 && ids.length === 0) return false;
	if (hasLinkedRow) return true;
	return trimmedLen >= CLOUD_DRAFT_MIN_TEXT_LENGTH || ids.length >= 1;
};

const normalizeModelsForSignature = (
	models: readonly string[] | null | undefined
): string[] =>
	(models ?? []).filter((model): model is string => typeof model === 'string' && model.trim() !== '');

export const draftSignature = (
	text: string | null | undefined,
	fileIds: readonly string[] | null | undefined
): string => {
	const normalizedText = (text ?? '').replace(/\r\n/g, '\n').trim();
	const normalizedFiles = (fileIds ?? []).filter(Boolean);
	return JSON.stringify([normalizedText, normalizedFiles]);
};

export const draftSyncSignature = (
	text: string | null | undefined,
	fileIds: readonly string[] | null | undefined,
	models: readonly string[] | null | undefined,
	dispatch: string | null | undefined
): string => {
	const normalizedText = (text ?? '').replace(/\r\n/g, '\n').trim();
	const normalizedFiles = (fileIds ?? []).filter(Boolean);
	const normalizedModels = normalizeModelsForSignature(models);
	const normalizedDispatch = (dispatch ?? '').trim();
	return JSON.stringify([normalizedText, normalizedFiles, normalizedModels, normalizedDispatch]);
};

const remoteFileIds = (remote: SavedWork): string[] =>
	Array.isArray(remote.attachments) && remote.attachments.length > 0
		? remote.attachments.map((a) => a.id)
		: Array.isArray(remote.files) && !Array.isArray(remote.attachments)
			? remote.files
			: [];

const remoteSignature = (remote: SavedWork): string =>
	draftSignature(remote.text, remoteFileIds(remote));

const remoteSyncSignature = (remote: SavedWork): string =>
	draftSyncSignature(remote.text, remoteFileIds(remote), remote.models, remote.dispatch);

export const shouldOfferRemoteDraft = ({
	remote,
	localText,
	localFiles,
	initialLocalHasContent,
	deviceId,
	isDismissed
}: {
	remote: SavedWork | null | undefined;
	localText: string;
	localFiles: unknown[];
	initialLocalHasContent?: boolean;
	deviceId: string;
	isDismissed: (revision: string) => boolean;
}): boolean => {
	if (!remote || !remote.revision) return false;
	const remoteHasUsableContent =
		Boolean((remote.text ?? '').trim()) ||
		(Array.isArray(remote.attachments) ? remote.attachments.length > 0 : (remote.files?.length ?? 0) > 0);
	if (!remoteHasUsableContent) return false;
	if (isDismissed(remote.revision)) return false;

	const localIds = extractSyncableFiles(localFiles).ids;
	const localHasContent =
		initialLocalHasContent ?? (Boolean((localText ?? '').trim()) || localIds.length > 0);
	if (remoteSignature(remote) === draftSignature(localText, localIds)) return false;

	if (!localHasContent) return true;
	return (remote.device_id ?? '') !== deviceId;
};

export const restoreFilesFromSaved = (
	attachments: Array<
		Pick<PersonalFile | PromptAttachment, 'id' | 'original'> & {
			name?: string;
			mime?: string;
			size?: number | null;
		}
	>
): RestoredComposerFile[] =>
	(attachments ?? [])
		.filter((file) => Boolean(file?.id))
		.map((file) => {
			const isImage = (file.mime ?? '').startsWith('image/');
			return {
				id: file.id,
				name: file.original || file.name || file.id,
				status: 'uploaded',
				reused: true,
				type: isImage ? 'image' : 'file',
				url: `${WEBUI_API_BASE_URL}/files/${encodeURIComponent(file.id)}${isImage ? '/content' : ''}`,
				...(file.size != null ? { size: file.size } : {})
			};
		});

const getErrorStatus = (error: unknown): number | null => {
	if (!error || typeof error !== 'object') return null;
	const status = (error as { status?: unknown }).status;
	return typeof status === 'number' ? status : null;
};

const NON_RETRYABLE_STATUSES = new Set([400, 401, 403, 413]);
const sharedKeyWrites = new Map<string, { chain: Promise<void>; pending: number }>();

interface SessionContext {
	id: number;
	key: string;
	loadToken: number;
	openCompleted: boolean;
	initialLoadSucceeded: boolean;
	openReady: Promise<void>;
	finishOpen: () => void;
	linkedRow: { id: string; revision: string } | null;
	hadContent: boolean;
	clearRequested: boolean;
	lastSavedSignature: string | null;
	blockedSignature: string | null;
	latestSnapshot: CloudDraftSnapshot;
}

export interface CloudDraftController {
	open: (key: string, local: CloudDraftSnapshot) => Promise<void>;
	edit: (snapshot: CloudDraftSnapshot) => void;
	clear: () => Promise<void>;
	apply: (row: SavedWork, appliedSnapshot?: CloudDraftSnapshot) => void;
	dismiss: (row: SavedWork) => void;
	presentOffer: (row: SavedWork) => void;
	flush: (options?: CloudDraftSaveOptions) => Promise<void>;
	close: (options?: { flush?: boolean; keepalive?: boolean }) => Promise<void>;
	getOffer: () => SavedWork | null;
	getLinkedRow: () => { id: string; revision: string } | null;
}

export const createCloudDraftController = (deps: CloudDraftControllerDeps): CloudDraftController => {
	const debounceMs = deps.debounceMs ?? CLOUD_DRAFT_DEBOUNCE_MS;
	const scheduleTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
	const cancelTimer =
		deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));

	let nextSessionId = 0;
	let activeSession: SessionContext | null = null;
	let offer: SavedWork | null = null;
	let saveTimer: unknown = null;
	let pendingSave: { session: SessionContext; snapshot: CloudDraftSnapshot } | null = null;

	const setOffer = (next: SavedWork | null) => {
		if (offer === next) return;
		offer = next;
		deps.onOfferChange?.(next);
	};

	const clearPendingTimer = () => {
		if (saveTimer !== null) {
			cancelTimer(saveTimer);
			saveTimer = null;
		}
		pendingSave = null;
	};

	const enqueueWrite = (writeKey: string, task: () => Promise<void>): Promise<void> => {
		const entry = sharedKeyWrites.get(writeKey) ?? { chain: Promise.resolve(), pending: 0 };
		entry.pending++;
		const wrapped = async () => {
			try {
				await task();
			} finally {
				entry.pending--;
				if (entry.pending === 0 && sharedKeyWrites.get(writeKey) === entry) {
					sharedKeyWrites.delete(writeKey);
				}
			}
		};
		const next = entry.chain.then(wrapped, wrapped);
		entry.chain = next.catch(() => undefined);
		sharedKeyWrites.set(writeKey, entry);
		return next;
	};

	const runSaveTask = (
		session: SessionContext,
		snapshot: CloudDraftSnapshot,
		options?: CloudDraftSaveOptions
	): Promise<void> =>
		enqueueWrite(session.linkedRow?.id ?? session.key, async () => {
			if (activeSession === session && !session.openCompleted) {
				await session.openReady;
			}
			if (session.clearRequested) return;
			const isActive = activeSession === session;
			if (isActive && offer !== null) return;

			if (
				!canSync({
					text: snapshot.text,
					files: snapshot.files,
					hasLinkedRow: session.linkedRow !== null
				})
			) {
				return;
			}

			const { ids } = extractSyncableFiles(snapshot.files);
			const sig = draftSyncSignature(snapshot.text, ids, snapshot.models, snapshot.dispatch);
			if (sig === session.blockedSignature || sig === session.lastSavedSignature) {
				return;
			}

			const targetId = session.linkedRow?.id ?? session.key;
			const value = toDraftValue({ ...snapshot, deviceId: deps.deviceId });

			const attemptSave = async (
				expectedRevision: string | null,
				allowRetry: boolean
			): Promise<void> => {
				try {
					const res = options?.keepalive
						? await deps.save(targetId, value, expectedRevision, { keepalive: true })
						: await deps.save(targetId, value, expectedRevision);
					if (res?.revision) {
						session.initialLoadSucceeded = true;
						session.linkedRow = { id: targetId, revision: res.revision };
						session.lastSavedSignature = sig;
						session.blockedSignature = null;
					}
				} catch (error) {
					const status = getErrorStatus(error);
					if (status !== null && NON_RETRYABLE_STATUSES.has(status)) {
						session.blockedSignature = sig;
						return;
					}
					if (status === 409) {
						if (session.clearRequested) return;
						let remote: SavedWork | null = null;
						try {
							remote = await deps.load(targetId);
						} catch {
							return;
						}
						if (session.clearRequested) return;
						if (!remote) {
							session.initialLoadSucceeded = true;
							session.linkedRow = null;
							if (allowRetry) {
								await attemptSave(null, false);
							}
							return;
						}
						const sameDevice =
							Boolean(remote.device_id) && remote.device_id === deps.deviceId;
						if (sameDevice) {
							const remoteHasUnseenContent =
								!session.initialLoadSucceeded &&
								!deps.isDismissed(targetId, remote.revision) &&
								(Boolean((remote.text ?? '').trim()) || remoteFileIds(remote).length > 0) &&
								remoteSignature(remote) !== draftSignature(snapshot.text, ids);
							if (!remoteHasUnseenContent) {
								session.linkedRow = { id: remote.id, revision: remote.revision };
								if (allowRetry) {
									await attemptSave(remote.revision, false);
								}
								return;
							}
						}
						// Another device wrote a newer version, or this session never loaded an
						// existing draft: keep local text untouched and show banner if still active.
						if (activeSession === session) {
							clearPendingTimer();
							setOffer(remote);
						}
					}
					// Network / 5xx errors are silently ignored; next edit retries.
				}
			};

			await attemptSave(session.linkedRow?.revision ?? null, true);
		});

	const runDeleteTask = (session: SessionContext): Promise<void> =>
		enqueueWrite(session.linkedRow?.id ?? session.key, async () => {
			if (!session.clearRequested) return;
			const row = session.linkedRow;
			if (!row) return;
			try {
				await deps.remove(row);
				session.linkedRow = null;
				session.lastSavedSignature = null;
			} catch {
				// 409 means another device wrote a newer version; network errors stay silent.
			}
		});

	const open = async (key: string, local: CloudDraftSnapshot): Promise<void> => {
		clearPendingTimer();
		setOffer(null);
		activeSession?.finishOpen();

		let resolveOpenReady!: () => void;
		const openReady = new Promise<void>((resolve) => {
			resolveOpenReady = resolve;
		});
		const initialLocalHasContent = hasSyncableDraftContent(local.text, local.files);

		const session: SessionContext = {
			id: ++nextSessionId,
			key,
			loadToken: 1,
			openCompleted: false,
			initialLoadSucceeded: false,
			openReady,
			finishOpen: () => {
				if (!session.openCompleted) {
					session.openCompleted = true;
					resolveOpenReady();
				}
			},
			linkedRow: null,
			hadContent: initialLocalHasContent,
			clearRequested: false,
			lastSavedSignature: null,
			blockedSignature: null,
			latestSnapshot: local
		};
		activeSession = session;
		const myLoadToken = session.loadToken;

		try {
			const inFlight = sharedKeyWrites.get(key);
			if (inFlight && inFlight.pending > 0) {
				await inFlight.chain;
				if (
					activeSession !== session ||
					session.loadToken !== myLoadToken ||
					session.clearRequested
				) {
					return;
				}
			}

			let remote: SavedWork | null = null;
			try {
				remote = await deps.load(key);
			} catch {
				return;
			}

			if (activeSession !== session || session.loadToken !== myLoadToken || session.clearRequested) {
				return;
			}
			session.initialLoadSucceeded = true;
			if (!remote) return;

			const shouldOffer = shouldOfferRemoteDraft({
				remote,
				localText: session.latestSnapshot.text,
				localFiles: session.latestSnapshot.files,
				initialLocalHasContent,
				deviceId: deps.deviceId,
				isDismissed: (rev) => deps.isDismissed(key, rev)
			});

			if (shouldOffer) {
				clearPendingTimer();
				setOffer(remote);
			} else {
				session.linkedRow = { id: remote.id, revision: remote.revision };
				session.lastSavedSignature = remoteSyncSignature(remote);
			}
		} finally {
			session.finishOpen();
		}
	};

	const clear = (): Promise<void> => {
		const session = activeSession;
		if (!session) return Promise.resolve();

		clearPendingTimer();
		if (offer !== null && session.linkedRow === null) {
			// Unresolved offer from another device: never delete their draft.
			session.hadContent = false;
			return Promise.resolve();
		}

		session.hadContent = false;
		session.clearRequested = true;
		session.lastSavedSignature = null;
		session.blockedSignature = null;
		return runDeleteTask(session);
	};

	const edit = (snapshot: CloudDraftSnapshot): void => {
		const session = activeSession;
		if (!session) return;

		session.latestSnapshot = snapshot;
		const { ids, uploading } = extractSyncableFiles(snapshot.files);
		const hasContent = Boolean((snapshot.text ?? '').trim()) || ids.length > 0;

		if (offer !== null) {
			if (hasContent) session.hadContent = true;
			return;
		}

		if (hasContent) {
			session.hadContent = true;
			session.clearRequested = false;

			if (
				!canSync({
					text: snapshot.text,
					files: snapshot.files,
					hasLinkedRow: session.linkedRow !== null
				})
			) {
				clearPendingTimer();
				return;
			}

			const sig = draftSyncSignature(snapshot.text, ids, snapshot.models, snapshot.dispatch);
			if (sig === session.blockedSignature || sig === session.lastSavedSignature) {
				clearPendingTimer();
				return;
			}

			clearPendingTimer();
			pendingSave = { session, snapshot };
			saveTimer = scheduleTimer(() => {
				const task = pendingSave;
				saveTimer = null;
				pendingSave = null;
				if (!task || activeSession !== task.session) return;
				void runSaveTask(task.session, task.snapshot);
			}, debounceMs);
			return;
		}

		// Empty composer (and nothing uploading): only delete if this open session had content.
		if (!uploading && session.hadContent) {
			void clear();
		}
	};

	const apply = (row: SavedWork, appliedSnapshot?: CloudDraftSnapshot): void => {
		const session = activeSession;
		setOffer(null);
		clearPendingTimer();
		if (!session) return;

		session.loadToken++;
		session.initialLoadSucceeded = true;
		session.finishOpen();
		session.linkedRow = { id: row.id, revision: row.revision };
		session.clearRequested = false;
		session.blockedSignature = null;
		if (appliedSnapshot) {
			session.latestSnapshot = appliedSnapshot;
			const { ids } = extractSyncableFiles(appliedSnapshot.files);
			session.hadContent = Boolean((appliedSnapshot.text ?? '').trim()) || ids.length > 0;
			session.lastSavedSignature = draftSyncSignature(
				appliedSnapshot.text,
				ids,
				appliedSnapshot.models,
				appliedSnapshot.dispatch
			);
		} else {
			session.hadContent =
				Boolean((row.text ?? '').trim()) ||
				(row.attachments?.length ?? 0) > 0 ||
				(row.files?.length ?? 0) > 0;
			session.lastSavedSignature = remoteSyncSignature(row);
		}
	};

	const dismiss = (row: SavedWork): void => {
		const session = activeSession;
		setOffer(null);
		clearPendingTimer();
		if (!session) return;

		session.loadToken++;
		session.initialLoadSucceeded = true;
		session.finishOpen();
		deps.markDismissed(row.id === session.key ? session.key : row.id, row.revision);
		if (row.id === session.key || row.id === session.linkedRow?.id) {
			session.linkedRow = { id: row.id, revision: row.revision };
			session.lastSavedSignature = null;
		}
		session.blockedSignature = null;
	};

	const presentOffer = (row: SavedWork): void => {
		const session = activeSession;
		if (!session) return;
		session.loadToken++;
		session.finishOpen();
		clearPendingTimer();
		setOffer(row);
	};

	const flush = (options?: CloudDraftSaveOptions): Promise<void> => {
		const task = pendingSave;
		if (!task || activeSession !== task.session || offer !== null || task.session.clearRequested) {
			return Promise.resolve();
		}
		clearPendingTimer();
		return runSaveTask(task.session, task.snapshot, options);
	};

	const close = (options: { flush?: boolean; keepalive?: boolean } = {}): Promise<void> => {
		const session = activeSession;
		if (!session) return Promise.resolve();

		let pendingPromise: Promise<void> = Promise.resolve();
		if (
			options.flush &&
			offer === null &&
			pendingSave &&
			pendingSave.session === session &&
			!session.clearRequested
		) {
			const snapshot = pendingSave.snapshot;
			clearPendingTimer();
			pendingPromise = runSaveTask(
				session,
				snapshot,
				options.keepalive ? { keepalive: true } : undefined
			);
		} else {
			clearPendingTimer();
		}

		activeSession = null;
		session.finishOpen();
		setOffer(null);
		return pendingPromise;
	};

	return {
		open,
		edit,
		clear,
		apply,
		dismiss,
		presentOffer,
		flush,
		close,
		getOffer: () => offer,
		getLinkedRow: () => activeSession?.linkedRow ?? null
	};
};
