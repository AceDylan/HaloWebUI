/**
 * 对比: one prompt drawn by several models at once in the image studio (2026-12-17). The user ran
 * the same words through gpt-image, gemini and offiagy one after another (43/17/50 s); now each
 * model gets its own run (own `client_request_id`, receipt, clock, failure and filing), all sent
 * together, shown side by side.
 *
 * Also the one place a request is put together for a model (`buildImageRequest`): the single
 * run and every model of a 对比 use it, so the two cannot drift apart.
 */
import type { ImageGenerationModel, ImageGenerationRequest } from '$lib/apis/images';
import { getBuiltinImageEngine, getNativeAspectRatioOptions, isOffiagyImageModel } from './image-generation';
import { isResumableImageRun, type PendingImageRun } from './image-studio-run';
import {
	IMAGE_FRAME_CUSTOM,
	getImageFramePreset,
	imageFrameFromSettings,
	type ImageFrameId
} from './workspace-image-generation';

/** At most this many models in one 对比. */
export const COMPARE_MAX_MODELS = 3;
export const COMPARE_MIN_MODELS = 2;

type ModelMeta = Pick<
	ImageGenerationModel,
	| 'id'
	| 'provider'
	| 'generation_mode'
	| 'size_mode'
	| 'supports_resolution'
	| 'supports_quality'
	| 'supports_background'
	| 'model_ref'
	| 'source'
	| 'connection_index'
>;

/** What a model takes, as the studio's 参数 shows it. */
export const imageModelTraits = (meta: Partial<ModelMeta> | null | undefined) => {
	const openai = getBuiltinImageEngine(meta) === 'openai';
	const offiagy = isOffiagyImageModel(meta);
	const resolution = Boolean(meta?.supports_resolution);
	// routes that take only a prompt (the shape said in words): no steps, no negative prompt
	const promptShape = openai || offiagy;
	return {
		/** Gemini, Grok: a ratio of their own (`aspect_ratio`), not a size. */
		native: Boolean(meta && (meta.size_mode === 'aspect_ratio' || meta.supports_resolution)),
		resolution,
		openai,
		offiagy,
		promptShape,
		steps: !resolution && !promptShape,
		quality: Boolean(meta?.supports_quality),
		/** Draws a transparent background when asked (gpt-image). */
		transparent: !offiagy && meta?.supports_background === true
	};
};

export type ImageRequestSettings = {
	prompt: string;
	references: readonly string[];
	n: number;
	/** For a model that takes a size: what the frame asks (a size, a ratio alone, or nothing). */
	frame: { size?: string; aspect_ratio?: string };
	/** For a model with its own ratios: the one picked ('auto' sends no preference). */
	aspectRatio: string;
	resolution: string;
	steps: number;
	negativePrompt: string;
	background: string;
	quality: string;
	gif: boolean;
};

/** The request for one model: what the settings ask, as far as that model takes it. */
export const buildImageRequest = (
	runId: string,
	value: string,
	meta: (Partial<ModelMeta> & { id?: string }) | null | undefined,
	rawId: string,
	s: ImageRequestSettings
): ImageGenerationRequest => {
	const t = imageModelTraits(meta);
	return {
		client_request_id: runId,
		prompt: s.prompt,
		...(s.references.length ? { image_url: s.references[0], image_urls: [...s.references] } : {}),
		model: value || meta?.id || rawId || undefined,
		model_ref: meta?.model_ref ?? undefined,
		size: t.native ? undefined : s.frame.size,
		aspect_ratio: t.native ? s.aspectRatio : s.frame.aspect_ratio,
		resolution: t.resolution ? s.resolution : undefined,
		steps: t.steps && s.steps > 0 ? s.steps : undefined,
		n: s.n,
		negative_prompt: t.promptShape ? undefined : s.negativePrompt.trim() || undefined,
		background: t.offiagy || s.background === 'auto' || s.background === 'custom' ? undefined : s.background,
		quality: t.quality && s.quality !== 'auto' ? s.quality : undefined,
		output_format: t.quality && s.gif ? 'gif' : undefined,
		credential_source: meta?.source === 'personal' || meta?.source === 'shared' ? meta.source : undefined,
		connection_index: meta?.connection_index ?? undefined
	};
};

type Tr = (zh: string, en: string) => string;
const zhOnly: Tr = (zh) => zh;

/**
 * One named frame (IMAGE_FRAME_PRESETS, 自动 included) as this model takes it: a size, a ratio in
 * the prompt, its own ratio — or 自动 with a word why, when the model has no such shape.
 */
export const compareFrameFor = (
	meta: Partial<ModelMeta> | null | undefined,
	frameId: ImageFrameId,
	tr: Tr = zhOnly
): { frame: { size?: string; aspect_ratio?: string }; aspectRatio: string; label: string; note: string } => {
	const preset = getImageFramePreset(frameId);
	const t = imageModelTraits(meta);
	const auto = tr('自动', 'Auto');
	if (!preset?.ratio) return { frame: {}, aspectRatio: 'auto', label: auto, note: '' };
	const label = `${tr(preset.labelZh, preset.labelEn)} ${preset.ratio}`;
	const unsupported = {
		frame: {},
		aspectRatio: 'auto',
		label: auto,
		note: tr(`没有${preset.labelZh}，用自动`, `No ${preset.labelEn.toLowerCase()} frame: auto`)
	};
	if (t.native) {
		return getNativeAspectRatioOptions(meta).some((option) => option.value === preset.ratio)
			? { frame: {}, aspectRatio: preset.ratio, label, note: '' }
			: unsupported;
	}
	if (preset.size) return { frame: { size: preset.size }, aspectRatio: 'auto', label, note: '' };
	// a ratio without a standard size is only said in a prompt-shape route's prompt
	if (t.promptShape) return { frame: { aspect_ratio: preset.ratio }, aspectRatio: 'auto', label, note: '' };
	return unsupported;
};

/**
 * The 对比 frame a template's size or ratio stands for: a named frame (by size, or by ratio for a
 * model's own ratios), 自动 for a custom size or a ratio no frame has; null when it brings none.
 */
export const compareFrameFromSettings = (size: unknown, aspectRatio: unknown): ImageFrameId | null => {
	if (!`${size ?? ''}`.trim() && !`${aspectRatio ?? ''}`.trim()) return null;
	const found = imageFrameFromSettings(size, aspectRatio);
	return found && found.frame !== IMAGE_FRAME_CUSTOM ? found.frame : 'auto';
};

export type CompareSettings = {
	prompt: string;
	references: readonly string[];
	frame: ImageFrameId;
	transparent: boolean;
	// what a template or a past run brought; each model takes what it can
	negativePrompt?: string;
	quality?: string;
	steps?: number;
	resolution?: string;
};

/** One model's request in a 对比: one picture, its frame, a transparent background if it draws one. */
export const buildCompareRequest = (
	runId: string,
	value: string,
	meta: (Partial<ModelMeta> & { id?: string }) | null | undefined,
	s: CompareSettings,
	tr: Tr = zhOnly
): { payload: ImageGenerationRequest; sizeLabel: string; note: string } => {
	const shape = compareFrameFor(meta, s.frame, tr);
	const t = imageModelTraits(meta);
	const notes = [shape.note];
	if (s.transparent && !t.transparent) notes.push(tr('不出透明底', 'No transparent background'));
	return {
		payload: buildImageRequest(runId, value, meta, meta?.id ?? '', {
			prompt: s.prompt,
			references: s.references,
			n: 1,
			frame: shape.frame,
			aspectRatio: shape.aspectRatio,
			resolution: s.resolution || '1k',
			steps: s.steps ?? 0,
			negativePrompt: s.negativePrompt ?? '',
			background: s.transparent && t.transparent ? 'transparent' : 'auto',
			quality: s.quality || 'auto',
			gif: false
		}),
		sizeLabel: shape.label,
		note: notes.filter(Boolean).join(' · ')
	};
};

/**
 * The models a 对比 starts with: the current one first, then the ones remembered, those still
 * offered, at most three.
 */
export const initialCompareModels = (current: string, remembered: readonly string[], offered: readonly string[]) => {
	const available = new Set(offered);
	return [...new Set([current, ...remembered])].filter((value) => value && available.has(value)).slice(0, COMPARE_MAX_MODELS);
};

/** Picks or drops a model; a fourth is not added. */
export const toggleCompareModel = (chosen: readonly string[], value: string): string[] =>
	chosen.includes(value)
		? chosen.filter((item) => item !== value)
		: chosen.length >= COMPARE_MAX_MODELS
			? [...chosen]
			: [...chosen, value];

// --- receipts: one key per run, so two tabs (or two models) never overwrite each other ---------
// A single run keeps its one slot (utils/image-studio-run.ts pendingImageRunKey, read as before).

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type ListableStorage = KeyValueStorage & Pick<Storage, 'key' | 'length'>;

const comparePrefix = (ownerId: string) => `workspace:image-studio:pending-runs:v3:${encodeURIComponent(ownerId)}:`;
export const pendingCompareRunKey = (ownerId: string, id: string) => comparePrefix(ownerId) + encodeURIComponent(id);

export const savePendingCompareRun = <P, R>(storage: KeyValueStorage, run: PendingImageRun<P, R>) => {
	try {
		if (run.ownerId && run.group) storage.setItem(pendingCompareRunKey(run.ownerId, run.id), JSON.stringify(run));
	} catch {
		// Full or blocked storage: the run still works, it just cannot be resumed after a reload.
	}
};

export const clearPendingCompareRun = (storage: KeyValueStorage, ownerId: string, id: string) => {
	try {
		if (ownerId && id) storage.removeItem(pendingCompareRunKey(ownerId, id));
	} catch {
		// Nothing to clear.
	}
};

/** Every 对比 run this account may still pick up, by group then place in the row. */
export const readPendingCompareRuns = <P, R>(
	storage: ListableStorage,
	ownerId: string,
	now: number = Date.now()
): PendingImageRun<P, R>[] => {
	const runs: PendingImageRun<P, R>[] = [];
	if (!ownerId) return runs;
	const prefix = comparePrefix(ownerId);
	const stale: string[] = [];
	try {
		for (let i = 0; i < storage.length; i++) {
			const name = storage.key(i);
			if (!name?.startsWith(prefix)) continue;
			try {
				const run = JSON.parse(storage.getItem(name) || 'null');
				if (
					isResumableImageRun(run, ownerId, now) &&
					run.group &&
					typeof run.group.id === 'string' &&
					typeof run.group.slot === 'number' &&
					name === pendingCompareRunKey(ownerId, run.id)
				)
					runs.push(run as PendingImageRun<P, R>);
				else stale.push(name);
			} catch {
				stale.push(name);
			}
		}
	} catch {
		// Unreadable storage: nothing to resume.
	}
	for (const name of stale) {
		try {
			storage.removeItem(name);
		} catch {
			// Left for the next read.
		}
	}
	// a group goes where its first run started (then by id), its runs by place in the row
	const firstStarted = new Map<string, number>();
	for (const run of runs)
		firstStarted.set(run.group!.id, Math.min(firstStarted.get(run.group!.id) ?? Infinity, run.startedAt));
	return runs.sort(
		(a, b) =>
			firstStarted.get(a.group!.id)! - firstStarted.get(b.group!.id)! ||
			(a.group!.id < b.group!.id ? -1 : a.group!.id > b.group!.id ? 1 : 0) ||
			a.group!.slot - b.group!.slot
	);
};

// --- the row on the page -----------------------------------------------------------------------

/** active: drawing; unknown: the answer could not be confirmed (not a failure, not drawn again). */
export type CompareCellState = 'active' | 'done' | 'failed' | 'unknown';

export type CompareCell<Run = PendingImageRun<ImageGenerationRequest, unknown>> = {
	run: Run;
	/** The model's option value (what is sent and what 「以后用它」 picks). */
	value: string;
	label: string;
	/** How the frame or background was taken for this model, when not as asked. */
	note: string;
	sizeLabel: string;
	/** width / height of the place; the real shape once drawn. */
	ratio: number;
	state: CompareCellState;
	images: { url: string; size?: string }[];
	error: string;
	hint: string;
	save: 'pending' | 'active' | 'done' | 'handled' | 'failed';
	startedAt: number;
	endedAt: number | null;
};

/** Seconds waited (drawing) or taken (finished); null when unknown. */
export const compareCellSeconds = (cell: Pick<CompareCell, 'state' | 'startedAt' | 'endedAt'>, now: number) =>
	cell.state === 'active'
		? Math.max(0, Math.floor((now - cell.startedAt) / 1000))
		: cell.endedAt
			? Math.max(0, Math.round((cell.endedAt - cell.startedAt) / 1000))
			: null;

/** A run's place before its picture is there: the shape it asked for, a square for 自动. */
export const requestRatio = (payload: Pick<ImageGenerationRequest, 'size' | 'aspect_ratio'>): number => {
	const size = String(payload.size ?? '').match(/^(\d+)\s*[x×*]\s*(\d+)$/i);
	if (size && +size[2]) return +size[1] / +size[2];
	const aspect = String(payload.aspect_ratio ?? '').match(/^(\d+(?:\.\d+)?)\s*[:：/]\s*(\d+(?:\.\d+)?)$/);
	if (aspect && +aspect[2]) return +aspect[1] / +aspect[2];
	return 1;
};
