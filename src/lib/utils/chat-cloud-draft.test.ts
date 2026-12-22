import { describe, expect, it, vi } from 'vitest';
import type { SavedWork } from '$lib/apis/personal';
import {
	CLOUD_DRAFT_DEBOUNCE_MS,
	CLOUD_DRAFT_MAX_FILES,
	CLOUD_DRAFT_MAX_TEXT_LENGTH,
	canSync,
	createCloudDraftController,
	draftSignature,
	extractSyncableFiles,
	getDeviceId,
	isCloudDraftDismissed,
	markCloudDraftDismissed,
	restoreFilesFromSaved,
	shouldOfferRemoteDraft,
	toDraftValue,
	type CloudDraftSnapshot
} from './chat-cloud-draft';

const makeStorage = () => {
	const map = new Map<string, string>();
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => {
			map.set(key, value);
		}
	};
};

const makeSavedWork = (overrides: Partial<SavedWork> = {}): SavedWork => ({
	id: 'chat-1',
	title: '草稿标题',
	revision: 'rev-1',
	text: '这是一段超过三十个字的测试草稿正文，用来验证跨设备自动同步与恢复行为。',
	files: [],
	attachments: [],
	dispatch: '',
	models: ['model-a'],
	origin: 'chat-1',
	directory: '',
	delivery: '',
	device: '电脑',
	device_id: 'dev-other',
	auto: true,
	at: 1700000000,
	...overrides
});

const makeSnapshot = (overrides: Partial<CloudDraftSnapshot> = {}): CloudDraftSnapshot => ({
	text: '',
	files: [],
	models: ['model-a'],
	dispatch: '',
	origin: 'chat-1',
	device: '电脑',
	...overrides
});

const LONG_TEXT = '这是一段足够长且超过三十个字符的对话草稿，用于测试自动云端同步行为是否可靠。';

describe('chat-cloud-draft helpers', () => {
	it('persists and reuses a stable device id and falls back when storage throws', () => {
		const storage = makeStorage();
		const first = getDeviceId(storage);
		expect(first).toBeTruthy();
		expect(getDeviceId(storage)).toBe(first);

		const broken = {
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('blocked');
			}
		};
		const mem1 = getDeviceId(broken);
		const mem2 = getDeviceId(broken);
		expect(mem1).toBeTruthy();
		expect(mem1).toBe(mem2);
	});

	it('bounds dismissed revisions to 50 entries', () => {
		const storage = makeStorage();
		for (let i = 0; i < 55; i++) {
			markCloudDraftDismissed(`k-${i}`, `r-${i}`, storage);
		}
		expect(isCloudDraftDismissed('k-0', 'r-0', storage)).toBe(false);
		expect(isCloudDraftDismissed('k-4', 'r-4', storage)).toBe(false);
		expect(isCloudDraftDismissed('k-5', 'r-5', storage)).toBe(true);
		expect(isCloudDraftDismissed('k-54', 'r-54', storage)).toBe(true);
	});

	it('excludes knowledge collections, web/note refs, failed and uploading items from syncable files', () => {
		const files = [
			{ id: 'f1', type: 'file', status: 'uploaded' },
			{ id: 'img1', type: 'image', status: 'uploaded' },
			{ id: 'f1', type: 'file', status: 'uploaded' },
			{ id: 'kb1', type: 'collection', status: 'processed' },
			{ id: 'kb2', type: 'file', collection: true, status: 'processed' },
			{ id: 'web1', type: 'web', status: 'processed' },
			{ id: 'note1', type: 'vault_note', status: 'processed' },
			{ id: 'bad1', type: 'file', status: 'failed' }
		];
		expect(extractSyncableFiles(files)).toEqual({ ids: ['f1', 'img1'], uploading: false });
		expect(
			extractSyncableFiles([...files, { id: 'up1', type: 'file', status: 'uploading' }])
		).toEqual({ ids: ['f1', 'img1'], uploading: true });
	});

	it('builds draft payload with first non-empty line as title and fallback for attachments-only', () => {
		const textPayload = toDraftValue({
			...makeSnapshot({ text: '\n  第一行标题内容  \n第二行', files: [{ id: 'f1', type: 'file', status: 'uploaded' }] }),
			deviceId: 'dev-a'
		});
		expect(textPayload).toMatchObject({
			title: '第一行标题内容',
			files: ['f1'],
			device_id: 'dev-a',
			auto: true
		});

		const fileOnly = toDraftValue({
			...makeSnapshot({ text: '   ', files: [{ id: 'f1', type: 'file', status: 'uploaded' }] }),
			deviceId: 'dev-a'
		});
		expect(fileOnly.title).toBe('附件草稿');
	});

	it('enforces sync thresholds, limits, and allows shortening once linked', () => {
		expect(canSync({ text: '短内容', files: [], hasLinkedRow: false })).toBe(false);
		expect(canSync({ text: '短内容', files: [], hasLinkedRow: true })).toBe(true);
		expect(canSync({ text: LONG_TEXT, files: [], hasLinkedRow: false })).toBe(true);
		expect(
			canSync({
				text: '',
				files: [{ id: 'f1', type: 'file', status: 'uploaded' }],
				hasLinkedRow: false
			})
		).toBe(true);
		expect(
			canSync({
				text: LONG_TEXT,
				files: [{ id: 'f1', type: 'file', status: 'uploading' }],
				hasLinkedRow: true
			})
		).toBe(false);
		expect(
			canSync({
				text: 'a'.repeat(CLOUD_DRAFT_MAX_TEXT_LENGTH + 1),
				files: [],
				hasLinkedRow: true
			})
		).toBe(false);
		expect(
			canSync({
				text: LONG_TEXT,
				files: Array.from({ length: CLOUD_DRAFT_MAX_FILES + 1 }, (_, i) => ({
					id: `f-${i}`,
					type: 'file',
					status: 'uploaded'
				})),
				hasLinkedRow: true
			})
		).toBe(false);
	});

	it('restores attachments marked reused without itemId', () => {
		const restored = restoreFilesFromSaved([
			{ id: 'img-1', name: '图', original: 'a.png', mime: 'image/png', size: 120 },
			{ id: 'doc-1', name: '文档', original: 'b.pdf', mime: 'application/pdf', size: 500 }
		]);
		expect(restored).toEqual([
			{
				id: 'img-1',
				name: 'a.png',
				status: 'uploaded',
				reused: true,
				type: 'image',
				url: expect.stringContaining('/files/img-1/content'),
				size: 120
			},
			{
				id: 'doc-1',
				name: 'b.pdf',
				status: 'uploaded',
				reused: true,
				type: 'file',
				url: expect.stringContaining('/files/doc-1'),
				size: 500
			}
		]);
		expect('itemId' in restored[0]).toBe(false);
		expect('itemId' in restored[1]).toBe(false);
	});

	it('decides when to offer a remote draft', () => {
		const remote = makeSavedWork({ device_id: 'dev-a', text: LONG_TEXT });
		// Same device with empty local (e.g. new chat refreshed) -> offer
		expect(
			shouldOfferRemoteDraft({
				remote,
				localText: '',
				localFiles: [],
				deviceId: 'dev-a',
				isDismissed: () => false
			})
		).toBe(true);
		// Same device with different non-empty local -> no offer
		expect(
			shouldOfferRemoteDraft({
				remote,
				localText: '本地已有内容',
				localFiles: [],
				deviceId: 'dev-a',
				isDismissed: () => false
			})
		).toBe(false);
		// Different device (or legacy empty device_id) with non-empty local -> offer
		expect(
			shouldOfferRemoteDraft({
				remote: makeSavedWork({ device_id: '', text: LONG_TEXT }),
				localText: '本地已有内容',
				localFiles: [],
				deviceId: 'dev-a',
				isDismissed: () => false
			})
		).toBe(true);
		// Same signature -> no offer
		expect(draftSignature(LONG_TEXT, [])).toBe(draftSignature(LONG_TEXT, []));
		expect(
			shouldOfferRemoteDraft({
				remote,
				localText: LONG_TEXT,
				localFiles: [],
				deviceId: 'dev-b',
				isDismissed: () => false
			})
		).toBe(false);
		// Dismissed -> no offer
		expect(
			shouldOfferRemoteDraft({
				remote,
				localText: '',
				localFiles: [],
				deviceId: 'dev-b',
				isDismissed: () => true
			})
		).toBe(false);
	});
});

describe('createCloudDraftController', () => {
	const setup = () => {
		vi.useFakeTimers();
		const dismissed = new Map<string, string>();
		const load = vi.fn(async (): Promise<SavedWork | null> => null);
		const save = vi.fn(async () => ({ revision: 'rev-1' }));
		const remove = vi.fn(async () => true);
		const onOfferChange = vi.fn();
		const controller = createCloudDraftController({
			deviceId: 'dev-local',
			load,
			save,
			remove,
			isDismissed: (key, rev) => dismissed.get(key) === rev,
			markDismissed: (key, rev) => {
				dismissed.set(key, rev);
			},
			onOfferChange
		});
		return { controller, load, save, remove, onOfferChange, dismissed };
	};

	it('waits for an in-flight PUT and then deletes with the new revision on send', async () => {
		const { controller, save, remove } = setup();
		try {
			let resolvePut!: (res: { revision: string }) => void;
			save.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						resolvePut = resolve;
					})
			);

			await controller.open('new', makeSnapshot({ origin: '' }));
			controller.edit(makeSnapshot({ text: LONG_TEXT, origin: '' }));
			vi.advanceTimersByTime(CLOUD_DRAFT_DEBOUNCE_MS);
			await Promise.resolve();
			expect(save).toHaveBeenCalledTimes(1);

			// User hits send while PUT is still in flight, and chat immediately switches to new chatId
			const clearPromise = controller.clear();
			await controller.close({ flush: false });
			await controller.open('chat-99', makeSnapshot({ origin: 'chat-99' }));

			expect(remove).not.toHaveBeenCalled();
			resolvePut({ revision: 'rev-inflight' });
			await clearPromise;

			expect(remove).toHaveBeenCalledTimes(1);
			expect(remove).toHaveBeenCalledWith({ id: 'new', revision: 'rev-inflight' });
		} finally {
			vi.useRealTimers();
		}
	});

	it('flushes on close and never triggers DELETE when switching conversations', async () => {
		const { controller, save, remove } = setup();
		try {
			await controller.open('chat-1', makeSnapshot());
			controller.edit(makeSnapshot({ text: LONG_TEXT }));

			// Switch away before debounce elapses
			await controller.close({ flush: true });
			// Programmatic reset after close must not delete the cloud draft
			controller.edit(makeSnapshot({ text: '' }));
			await vi.runAllTimersAsync();

			expect(save).toHaveBeenCalledTimes(1);
			expect(remove).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it('pauses autosave while an unresolved offer banner is active, then resumes after dismiss', async () => {
		const { controller, load, save, onOfferChange } = setup();
		try {
			const remote = makeSavedWork({ id: 'new', revision: 'rev-other', device_id: 'dev-phone' });
			load.mockResolvedValueOnce(remote);

			await controller.open('new', makeSnapshot({ origin: '' }));
			expect(controller.getOffer()).toEqual(remote);
			expect(onOfferChange).toHaveBeenLastCalledWith(remote);

			// Typing while banner is shown must NOT overwrite device B's draft
			controller.edit(makeSnapshot({ text: LONG_TEXT + '新输入', origin: '' }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS * 2);
			expect(save).not.toHaveBeenCalled();

			// Dismiss banner -> does not PUT until user edits again, then overwrites with remote revision
			controller.dismiss(remote);
			expect(controller.getOffer()).toBeNull();
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).not.toHaveBeenCalled();

			controller.edit(makeSnapshot({ text: LONG_TEXT + '继续编辑', origin: '' }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(1);
			expect(save.mock.calls[0][2]).toBe('rev-other');
		} finally {
			vi.useRealTimers();
		}
	});

	it('retries once on 409 from the same device and does not loop on repeated 409', async () => {
		const { controller, load, save } = setup();
		try {
			await controller.open('chat-1', makeSnapshot());
			save
				.mockRejectedValueOnce({ status: 409 })
				.mockResolvedValueOnce({ revision: 'rev-3' });
			load.mockResolvedValueOnce(
				makeSavedWork({ id: 'chat-1', revision: 'rev-2', device_id: 'dev-local' })
			);

			controller.edit(makeSnapshot({ text: LONG_TEXT }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);

			expect(save).toHaveBeenCalledTimes(2);
			expect(save.mock.calls[1][2]).toBe('rev-2');
			expect(controller.getLinkedRow()).toEqual({ id: 'chat-1', revision: 'rev-3' });

			// Repeated 409 stops after one retry
			save.mockRejectedValue({ status: 409 });
			load.mockResolvedValueOnce(
				makeSavedWork({ id: 'chat-1', revision: 'rev-4', device_id: 'dev-local' })
			);
			controller.edit(makeSnapshot({ text: LONG_TEXT + '改动' }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(4);
		} finally {
			vi.useRealTimers();
		}
	});

	it('offers remote draft without overwriting on 409 from another device', async () => {
		const { controller, load, save } = setup();
		try {
			await controller.open('chat-1', makeSnapshot());
			const remote = makeSavedWork({
				id: 'chat-1',
				revision: 'rev-other',
				device_id: 'dev-phone',
				text: '另一台设备的更新内容'
			});
			save.mockRejectedValueOnce({ status: 409 });
			load.mockResolvedValueOnce(remote);

			controller.edit(makeSnapshot({ text: LONG_TEXT }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);

			expect(save).toHaveBeenCalledTimes(1);
			expect(controller.getOffer()).toEqual(remote);
		} finally {
			vi.useRealTimers();
		}
	});

	it('discards stale open() response after switching to another conversation', async () => {
		const { controller, load } = setup();
		try {
			let resolveFirst!: (row: SavedWork | null) => void;
			load
				.mockImplementationOnce(
					() =>
						new Promise((resolve) => {
							resolveFirst = resolve;
						})
				)
				.mockResolvedValueOnce(null);

			const firstOpen = controller.open('chat-1', makeSnapshot({ origin: 'chat-1' }));
			await controller.open('chat-2', makeSnapshot({ origin: 'chat-2' }));
			resolveFirst(makeSavedWork({ id: 'chat-1', device_id: 'dev-phone' }));
			await firstOpen;

			expect(controller.getOffer()).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it('continues syncing after an already-linked draft is shortened below 30 chars, and deletes when cleared', async () => {
		const { controller, save, remove } = setup();
		try {
			save
				.mockResolvedValueOnce({ revision: 'rev-1' })
				.mockResolvedValueOnce({ revision: 'rev-2' });

			await controller.open('chat-1', makeSnapshot());
			controller.edit(makeSnapshot({ text: LONG_TEXT }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(1);

			// Shorten to <30 chars -> still updates
			controller.edit(makeSnapshot({ text: '只剩几个字' }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(2);
			expect(save.mock.calls[1][1]).toMatchObject({ text: '只剩几个字' });

			// Clear completely -> deletes
			controller.edit(makeSnapshot({ text: '' }));
			await vi.runAllTimersAsync();
			expect(remove).toHaveBeenCalledWith({ id: 'chat-1', revision: 'rev-2' });
		} finally {
			vi.useRealTimers();
		}
	});

	it('does not auto-retry identical content after 400/413 and resumes once edited', async () => {
		const { controller, save } = setup();
		try {
			await controller.open('chat-1', makeSnapshot());
			save.mockRejectedValueOnce({ status: 400 }).mockResolvedValueOnce({ revision: 'rev-ok' });

			controller.edit(makeSnapshot({ text: LONG_TEXT }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(1);

			// Identical content -> no retry
			controller.edit(makeSnapshot({ text: LONG_TEXT }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(1);

			// Edited content -> retries and succeeds
			controller.edit(makeSnapshot({ text: LONG_TEXT + '更新' }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('never includes knowledge collection items in saved draft files', async () => {
		const { controller, save } = setup();
		try {
			await controller.open('chat-1', makeSnapshot());
			controller.edit(
				makeSnapshot({
					text: LONG_TEXT,
					files: [
						{ id: 'kb-1', type: 'collection', status: 'processed' },
						{ id: 'real-1', type: 'file', status: 'uploaded' }
					]
				})
			);
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(1);
			expect(save.mock.calls[0][1].files).toEqual(['real-1']);
		} finally {
			vi.useRealTimers();
		}
	});
});
