// Sending a picture run from the image studio and picking it up again: one picture request or one
// model of a 对比, under the same rules.
//
//   verify whose token this is → keep a receipt → send (or read the receipt) → file the result
//
// A fresh run POSTs once. Reconnects and page reloads read its receipt, and POST again (same id)
// only when the server proves the request never arrived (utils/image-studio-run.ts); an answer
// nobody can confirm is no failure and keeps its receipt. The page shows what happens
// (`RunScreen`) and owns the gallery and history lists.
import { getSessionUser } from '$lib/apis/auths';
import { fileImageGeneration, titleImageStudioItems } from '$lib/apis/image-studio';
import {
	imageGenerations,
	joinImageGeneration,
	type ImageGenerationRequest
} from '$lib/apis/images';
import { forgetArchive, rememberArchive, type ImageArchive } from '$lib/utils/image-archive-outbox';
import { clearPendingCompareRun, savePendingCompareRun } from '$lib/utils/image-compare';
import {
	clearPendingImageRun,
	CONNECTION_LOST,
	isImageRunHandedOver,
	RECEIPT_UNKNOWN,
	requestImageRun,
	savePendingImageRun,
	trackImageRun,
	type PendingImageRun
} from '$lib/utils/image-studio-run';
import {
	toImageStudioItemForms,
	type GalleryImage,
	type GenerationHistory
} from '$lib/utils/image-studio-storage';

export type GeneratedImage = {
	url: string;
	// WxH the upstream really drew (routers/images.py reads it from the stored file);
	// the cch gpt-image route keeps the ratio but not the requested pixels.
	size?: string;
};
export type RunRecord = Pick<
	GenerationHistory,
	'prompt' | 'negativePrompt' | 'model' | 'parameters'
> & {
	size: string;
};
export type StudioRun = PendingImageRun<ImageGenerationRequest, RunRecord>;
/** done: filed now; handled: another tab or an earlier try had filed it. */
export type FilingState = 'done' | 'handled' | 'failed';
type FilingResult = Awaited<ReturnType<typeof fileImageGeneration>>;

// Never persist a credential with the pending request.
export type RunSession = { ownerId: string; token: string };

/** The page as a run needs it. Everything is read when it is used, never kept. */
export type ImageRunsPage = {
	/** The account this page was opened with, and the one signed in now (live, even after unmount). */
	owner: () => string;
	signedIn: () => string | undefined;
	/** This page is gone; its runs go on. */
	gone: () => boolean;
	/** Called before a filing is sent; the result merges it into the gallery and history. */
	filing: () => (result: FilingResult, archive: ImageArchive) => void;
	titled: (ids: string[], title: string, album?: string | null) => void;
	archives: () => ImageArchive[];
	setArchives: (archives: ImageArchive[]) => void;
	/** The browser could not keep the filing retry: leaving the page would lose it. */
	warnUnkept: () => void;
	filingFailed: () => void;
};

/** What the page shows of one run, in the order it happens. */
export type RunScreen = {
	/** The account is confirmed and the receipt kept; the request goes out next. */
	begin: () => void;
	drawn: (images: GeneratedImage[]) => void;
	/** null: the account changed meanwhile. */
	filed: (save: FilingState | null) => Promise<void> | void;
	/** The answer had no picture. */
	empty: () => void;
	/** Returns the text the history keeps. */
	failed: (error: unknown) => string;
	/** No confirmed outcome: never a failure, never sent again by itself. */
	waiting: (run: StudioRun) => void;
	/** Whose run this is could not be confirmed; nothing was sent. */
	unverified: () => void;
	settled?: () => void;
};

export const galleryImagesOf = (run: StudioRun, images: GeneratedImage[]): GalleryImage[] => {
	const { record } = run;
	const now = Date.now();
	return images.map((img, i) => ({
		id: `gallery_workbench_${run.id}_${i}`,
		url: img.url,
		prompt: record.prompt,
		negativePrompt: record.negativePrompt,
		model: record.model,
		size: img.size || record.parameters?.size || record.size,
		createdAt: now,
		// a 对比 can be put together again from the gallery (backend utils/image_compares.py)
		...(run.group ? { compare: { row: run.group.id, slot: run.group.slot, model: String(record.parameters?.modelId ?? run.payload.model ?? '') } } : {})
	}));
};

export const historyEntryOf = (
	run: StudioRun,
	status: 'success' | 'failed',
	images?: string[],
	error?: string
): GenerationHistory => ({
	id: `history_workbench_${run.id}`,
	prompt: run.record.prompt,
	negativePrompt: run.record.negativePrompt,
	model: run.record.model,
	parameters: run.record.parameters,
	status,
	images,
	error,
	createdAt: run.startedAt,
	completedAt: Date.now()
});

export const createImageRuns = (page: ImageRunsPage) => {
	const authChanged = Symbol('image-run-auth-changed');
	let verified: RunSession | null = null;

	const sessionFor = (ownerId: string): RunSession => ({ ownerId, token: localStorage.token });
	/** The page, the signed-in account and the stored token are still the ones of this session. */
	const same = (s: RunSession) =>
		Boolean(
			s.ownerId &&
				s.token &&
				s.ownerId === page.owner() &&
				s.ownerId === page.signedIn() &&
				s.token === localStorage.token
		);
	/** This page is gone and the run was taken up by the page opened again: that one says it. */
	const quiet = (ownerId: string, id: string) => page.gone() && isImageRunHandedOver(ownerId, id);

	// Verify the token's owner once per mounted session so a stale tab cannot pair A's form/store
	// with B's freshly changed token.
	const verify = async (session: RunSession) => {
		if (verified && verified.token === session.token && verified.ownerId === session.ownerId)
			return;
		const account = await getSessionUser(session.token, 'omit');
		if (
			!account ||
			typeof account !== 'object' ||
			!('id' in account) ||
			account.id !== session.ownerId ||
			!same(session)
		)
			throw authChanged;
		verified = session;
	};

	const fileArchive = async (
		session: RunSession,
		entry: ImageArchive,
		status: 'success' | 'failed'
	): Promise<FilingState> => {
		if (!same(session) || session.ownerId !== entry.ownerId) return 'failed';
		const { forms, runId } = entry;
		const others = () => page.archives().filter((a) => a.runId !== runId);
		const merge = page.filing();
		try {
			const result = await fileImageGeneration(session.token, runId, forms);
			if (!same(session)) return 'failed';
			merge(result, entry);
			if (result.created && status === 'success') {
				void titleImageStudioItems(
					session.token,
					result.items.map((item) => item.id)
				)
					.then(({ ids, title, album }) => {
						if (same(session)) page.titled(ids, title, album);
					})
					.catch(() => {
						/* Filing is already complete; a title is optional. */
					});
			}
			if (status === 'success') {
				forgetArchive(localStorage, entry);
				page.setArchives(others());
			}
			return result.created ? 'done' : 'handled';
		} catch {
			if (same(session)) {
				if (status === 'success') page.setArchives([...others(), entry]);
				if (!quiet(entry.ownerId, runId)) page.filingFailed();
			}
			return 'failed';
		}
	};

	// Only the tab that wins the server's durable run claim requests a title.
	// Every tab displays the server rows, not its unstarred (possibly deleted) draft.
	const file = async (
		session: RunSession,
		run: StudioRun,
		status: 'success' | 'failed',
		images?: GeneratedImage[],
		error?: string
	): Promise<FilingState> => {
		if (!same(session)) return 'failed';
		const urls = images?.length ? images.map((img) => img.url) : undefined;
		const forms = [
			...toImageStudioItemForms('gallery', galleryImagesOf(run, images ?? [])),
			...toImageStudioItemForms('history', [historyEntryOf(run, status, urls, error)])
		];
		const entry: ImageArchive = { ownerId: session.ownerId, runId: run.id, forms };
		if (status === 'success') {
			if (!rememberArchive(localStorage, entry) && !quiet(session.ownerId, run.id))
				page.warnUnkept();
			// Once the output exists, a refresh must never take the generation/rejoin path.
			clearPendingImageRun(localStorage, run.ownerId, run.id);
			clearPendingCompareRun(localStorage, run.ownerId, run.id);
		}
		return fileArchive(session, entry, status);
	};

	/** File a finished run whose filing failed. Throws when the account cannot be confirmed. */
	const fileAgain = async (session: RunSession, entry: ImageArchive) => {
		await verify(session);
		return fileArchive(session, entry, 'success');
	};

	/** Send a run, or (`resume`) ask the server what became of it. Never throws. */
	const execute = async (run: StudioRun, resume: boolean, screen: RunScreen) => {
		const session = sessionFor(run.ownerId);
		// a model of a 对比 keeps its receipt beside the others of its row
		const [keepReceipt, clearReceipt] = run.group
			? [savePendingCompareRun, clearPendingCompareRun]
			: [savePendingImageRun, clearPendingImageRun];

		const perform = async () => {
			let waiting = false;
			try {
				const images: GeneratedImage[] | null = await requestImageRun({
					resume,
					join: () => joinImageGeneration(session.token, run.id, run.startedAt),
					send: () => imageGenerations(session.token, run.payload),
					check: () => {
						if (!same(session)) throw authChanged;
					}
				});
				if (!same(session)) return;
				if (images?.length) {
					screen.drawn(images);
					const save = await file(session, run, 'success', images);
					await screen.filed(same(session) ? save : null);
				} else {
					screen.empty();
					await file(session, run, 'failed', undefined, 'Empty response');
				}
			} catch (error) {
				if (!same(session) || error === authChanged) return;
				if (error === CONNECTION_LOST || error === RECEIPT_UNKNOWN) {
					waiting = true;
					const kept = { ...run, unconfirmed: true };
					keepReceipt(localStorage, kept);
					screen.waiting(kept);
					return;
				}
				await file(session, run, 'failed', undefined, screen.failed(error));
			} finally {
				if (!waiting && same(session)) clearReceipt(localStorage, run.ownerId, run.id);
				screen.settled?.();
			}
		};

		try {
			await trackImageRun(run.ownerId, run.id, async () => {
				await verify(session);
				if (!same(session)) return;
				keepReceipt(localStorage, resume ? run : { ...run, unconfirmed: true });
				screen.begin();
				await perform();
			});
		} catch {
			if (same(session)) screen.unverified();
		}
	};

	return { sessionFor, same, quiet, fileAgain, execute };
};
