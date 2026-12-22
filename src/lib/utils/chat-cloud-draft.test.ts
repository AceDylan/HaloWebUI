import { describe, expect, it, vi } from 'vitest';
import type { SavedWork } from '$lib/apis/personal';
import {
	CLOUD_DRAFT_DEBOUNCE_MS,
	CLOUD_DRAFT_MAX_FILES,
	CLOUD_DRAFT_MAX_TEXT_LENGTH,
	canSync,
	createCloudDraftController,
	draftSignature,
	draftSyncSignature,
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
		const load = vi.fn(async (...args: [string]): Promise<SavedWork | null> => {
			void args;
			return null;
		});
		const save = vi.fn(
			async (
				...args: [string, Partial<SavedWork>, string | null, { keepalive?: boolean }?]
			) => {
				void args;
				return { revision: 'rev-1' };
			}
		);
		const remove = vi.fn(async (...args: [Pick<SavedWork, 'id' | 'revision'>]) => {
			void args;
			return true;
		});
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

	it('waits for an in-flight close-flush PUT before reopening the same key and preserves the first draft', async () => {
		vi.useFakeTimers();
		try {
			const remoteStore = new Map<string, SavedWork>();
			let revSeq = 0;
			let resolveFirstPut!: () => void;
			const firstPutGate = new Promise<void>((resolve) => {
				resolveFirstPut = resolve;
			});
			const dismissed = new Map<string, string>();
			const load = vi.fn(async (key: string): Promise<SavedWork | null> => remoteStore.get(key) ?? null);
			const save = vi.fn(
				async (key: string, value: Partial<SavedWork>, expected: string | null) => {
					const callIndex = save.mock.calls.length;
					if (callIndex === 1) {
						await firstPutGate;
					}
					const current = remoteStore.get(key);
					if (current && expected !== current.revision) {
						throw { status: 409 };
					}
					const nextRev = `rev-${++revSeq}`;
					remoteStore.set(
						key,
						makeSavedWork({
							id: key,
							revision: nextRev,
							text: value.text ?? '',
							models: value.models ?? [],
							dispatch: value.dispatch ?? '',
							device_id: value.device_id ?? 'dev-local',
							origin: value.origin ?? ''
						})
					);
					return { revision: nextRev };
				}
			);
			const controller = createCloudDraftController({
				deviceId: 'dev-local',
				load,
				save,
				remove: vi.fn(async () => true),
				isDismissed: (key, rev) => dismissed.get(key) === rev,
				markDismissed: (key, rev) => {
					dismissed.set(key, rev);
				}
			});

			await controller.open('new', makeSnapshot({ origin: '' }));
			controller.edit(makeSnapshot({ text: LONG_TEXT + '第一份内容', origin: '' }));
			// Close and flush (starts a slow PUT); reopen the same key before the PUT finishes.
			const closePromise = controller.close({ flush: true });
			const reopenPromise = controller.open('new', makeSnapshot({ origin: '' }));
			// Even if the user starts typing while the slow PUT is still in flight, do not overwrite.
			controller.edit(makeSnapshot({ text: LONG_TEXT + '第二份输入', origin: '' }));

			expect(load).toHaveBeenCalledTimes(1); // Only the initial open; reopen waits for writeChain.
			resolveFirstPut();
			await closePromise;
			await reopenPromise;

			expect(controller.getOffer()?.text).toBe(LONG_TEXT + '第一份内容');
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS * 2);
			expect(save).toHaveBeenCalledTimes(1);
			expect(remoteStore.get('new')?.text).toBe(LONG_TEXT + '第一份内容');
		} finally {
			vi.useRealTimers();
		}
	});

	it('updates linked revision when dismissing an edited saved copy so later edits overwrite cleanly', async () => {
		const { controller, load, save } = setup();
		try {
			await controller.open('chat-1', makeSnapshot());
			const copyV1 = makeSavedWork({
				id: 'copy-uuid',
				revision: 'rev-1',
				origin: 'chat-1',
				text: LONG_TEXT
			});
			controller.apply(copyV1);

			// Another device edits the same saved copy to rev-2.
			const copyV2 = makeSavedWork({
				id: 'copy-uuid',
				revision: 'rev-2',
				origin: 'chat-1',
				device_id: 'dev-phone',
				text: LONG_TEXT + '手机端修改'
			});
			save.mockRejectedValueOnce({ status: 409 }).mockResolvedValueOnce({ revision: 'rev-3' });
			load.mockResolvedValueOnce(copyV2);

			controller.edit(makeSnapshot({ text: LONG_TEXT + '本地继续编辑' }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(1);
			expect(save.mock.calls[0][0]).toBe('copy-uuid');
			expect(save.mock.calls[0][2]).toBe('rev-1');
			expect(controller.getOffer()).toEqual(copyV2);

			// Dismiss the remote conflict on the copy and keep editing.
			controller.dismiss(copyV2);
			expect(controller.getOffer()).toBeNull();
			expect(controller.getLinkedRow()).toEqual({ id: 'copy-uuid', revision: 'rev-2' });

			controller.edit(makeSnapshot({ text: LONG_TEXT + '本地最终定稿' }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(2);
			expect(save.mock.calls[1][0]).toBe('copy-uuid');
			expect(save.mock.calls[1][2]).toBe('rev-2');
			expect(controller.getLinkedRow()).toEqual({ id: 'copy-uuid', revision: 'rev-3' });
		} finally {
			vi.useRealTimers();
		}
	});

	it('syncs model or dispatch changes even when text is unchanged, without extra writes on silent open or apply', async () => {
		const { controller, load, save } = setup();
		try {
			save
				.mockResolvedValueOnce({ revision: 'rev-1' })
				.mockResolvedValueOnce({ revision: 'rev-2' })
				.mockResolvedValueOnce({ revision: 'rev-3' });

			// 1. After initial save, changing dispatch or models alone triggers a new PUT.
			await controller.open('chat-1', makeSnapshot());
			controller.edit(makeSnapshot({ text: LONG_TEXT, models: ['model-a'], dispatch: '' }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(1);

			controller.edit(makeSnapshot({ text: LONG_TEXT, models: ['model-a'], dispatch: 'codex' }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(2);
			expect(save.mock.calls[1][1]).toMatchObject({ dispatch: 'codex', models: ['model-a'] });

			controller.edit(makeSnapshot({ text: LONG_TEXT, models: ['model-b'], dispatch: 'codex' }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(3);
			expect(save.mock.calls[2][1]).toMatchObject({ dispatch: 'codex', models: ['model-b'] });

			// 2. Silent link on open and apply() both record the full sync signature (no immediate extra PUT).
			save.mockClear();
			save.mockResolvedValue({ revision: 'rev-next' });
			const remoteSame = makeSavedWork({
				id: 'chat-2',
				revision: 'rev-10',
				text: LONG_TEXT,
				models: ['model-a'],
				dispatch: 'codex',
				device_id: 'dev-local'
			});
			load.mockResolvedValueOnce(remoteSame);
			await controller.open(
				'chat-2',
				makeSnapshot({ origin: 'chat-2', text: LONG_TEXT, models: ['model-a'], dispatch: 'codex' })
			);
			expect(controller.getOffer()).toBeNull();
			controller.edit(
				makeSnapshot({ origin: 'chat-2', text: LONG_TEXT, models: ['model-a'], dispatch: 'codex' })
			);
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).not.toHaveBeenCalled();

			// Banner offer still compares text + files only (different dispatch does not trigger banner).
			expect(
				shouldOfferRemoteDraft({
					remote: makeSavedWork({ text: LONG_TEXT, dispatch: 'codex', device_id: 'dev-phone' }),
					localText: LONG_TEXT,
					localFiles: [],
					deviceId: 'dev-local',
					isDismissed: () => false
				})
			).toBe(false);
			expect(draftSyncSignature(LONG_TEXT, [], ['model-a'], '')).not.toBe(
				draftSyncSignature(LONG_TEXT, [], ['model-a'], 'codex')
			);

			// apply() avoids immediate rewrite when snapshot matches, but syncs once dispatch changes.
			const appliedRow = makeSavedWork({
				id: 'chat-2',
				revision: 'rev-11',
				text: LONG_TEXT,
				models: ['model-a'],
				dispatch: 'answer',
				device_id: 'dev-phone'
			});
			controller.apply(appliedRow);
			controller.edit(
				makeSnapshot({ origin: 'chat-2', text: LONG_TEXT, models: ['model-a'], dispatch: 'answer' })
			);
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).not.toHaveBeenCalled();

			controller.edit(
				makeSnapshot({ origin: 'chat-2', text: LONG_TEXT, models: ['model-a'], dispatch: 'discuss' })
			);
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(1);
			expect(save.mock.calls[0][1]).toMatchObject({ dispatch: 'discuss' });
		} finally {
			vi.useRealTimers();
		}
	});

	it('forwards keepalive option when flushing on page hide', async () => {
		const { controller, save } = setup();
		try {
			await controller.open('chat-1', makeSnapshot());
			controller.edit(makeSnapshot({ text: LONG_TEXT }));
			await controller.flush({ keepalive: true });
			expect(save).toHaveBeenCalledTimes(1);
			expect(save.mock.calls[0][3]).toEqual({ keepalive: true });
		} finally {
			vi.useRealTimers();
		}
	});

	it('applies keepalive to small saveWork payloads and falls back for >60KB payloads', async () => {
		const { saveWork } = await import('$lib/apis/personal');
		const origFetch = globalThis.fetch;
		const globalRecord = globalThis as unknown as { localStorage?: unknown };
		const origStorage = globalRecord.localStorage;
		const mockFetch = vi.fn(async (...args: [RequestInfo | URL, RequestInit?]): Promise<Response> => {
			void args;
			return {
				ok: true,
				status: 200,
				headers: { get: () => 'application/json' },
				text: async () => JSON.stringify({ revision: 'rev-k' })
			} as unknown as Response;
		});
		globalThis.fetch = mockFetch as unknown as typeof fetch;
		globalRecord.localStorage = { token: 'tok-1' };
		try {
			await saveWork('chat', 'new', { text: '短草稿' }, null, { keepalive: true });
			expect(mockFetch).toHaveBeenCalledTimes(1);
			expect(mockFetch.mock.calls[0][1]?.keepalive).toBe(true);

			await saveWork('chat', 'new', { text: '中'.repeat(25000) }, null, { keepalive: true });
			expect(mockFetch).toHaveBeenCalledTimes(2);
			expect(mockFetch.mock.calls[1][1]?.keepalive).toBeUndefined();
		} finally {
			globalThis.fetch = origFetch;
			globalRecord.localStorage = origStorage;
		}
	});

	it('offers unseen same-device remote draft instead of overwriting when initial load failed', async () => {
		const { controller, load, save } = setup();
		try {
			const existing = makeSavedWork({
				id: 'new',
				revision: 'rev-old',
				device_id: 'dev-local',
				origin: '',
				text: LONG_TEXT + '上次没看完的旧草稿'
			});
			load.mockRejectedValueOnce(new Error('network blip')).mockResolvedValueOnce(existing);
			save.mockRejectedValueOnce({ status: 409 }).mockResolvedValueOnce({ revision: 'rev-new' });

			await controller.open('new', makeSnapshot({ origin: '' }));
			controller.edit(makeSnapshot({ text: LONG_TEXT + '新输入的内容', origin: '' }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);

			expect(save).toHaveBeenCalledTimes(1);
			expect(controller.getOffer()).toEqual(existing);

			// Once dismissed, subsequent edits overwrite cleanly with remote revision.
			controller.dismiss(existing);
			controller.edit(makeSnapshot({ text: LONG_TEXT + '确认覆盖的新内容', origin: '' }));
			await vi.advanceTimersByTimeAsync(CLOUD_DRAFT_DEBOUNCE_MS);
			expect(save).toHaveBeenCalledTimes(2);
			expect(save.mock.calls[1][2]).toBe('rev-old');
		} finally {
			vi.useRealTimers();
		}
	});

	it('does not overwrite an unseen same-device draft when leaving before initial load completes', async () => {
		const { controller, load, save } = setup();
		try {
			const existing = makeSavedWork({
				id: 'new',
				revision: 'rev-old',
				device_id: 'dev-local',
				origin: '',
				text: LONG_TEXT + '云端已有草稿'
			});
			let resolveInitialLoad!: (row: SavedWork | null) => void;
			load
				.mockImplementationOnce(
					() =>
						new Promise((resolve) => {
							resolveInitialLoad = resolve;
						})
				)
				.mockResolvedValueOnce(existing);
			save.mockRejectedValueOnce({ status: 409 });

			const openPromise = controller.open('new', makeSnapshot({ origin: '' }));
			controller.edit(makeSnapshot({ text: LONG_TEXT + '加载未完就离开', origin: '' }));
			await controller.close({ flush: true });

			resolveInitialLoad(existing);
			await openPromise;

			// Only the single optimistic PUT ran and stopped on 409; no overwrite retry.
			expect(save).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('shares the per-key write queue across separate controller instances', async () => {
		vi.useFakeTimers();
		try {
			const remoteStore = new Map<string, SavedWork>();
			let revSeq = 0;
			let resolveFirstPut!: () => void;
			const firstPutGate = new Promise<void>((resolve) => {
				resolveFirstPut = resolve;
			});
			const dismissed = new Map<string, string>();
			const load = vi.fn(async (key: string): Promise<SavedWork | null> => remoteStore.get(key) ?? null);
			const save = vi.fn(
				async (key: string, value: Partial<SavedWork>, expected: string | null) => {
					if (save.mock.calls.length === 1) {
						await firstPutGate;
					}
					const current = remoteStore.get(key);
					if (current && expected !== current.revision) {
						throw { status: 409 };
					}
					const nextRev = `rev-${++revSeq}`;
					remoteStore.set(
						key,
						makeSavedWork({
							id: key,
							revision: nextRev,
							text: value.text ?? '',
							models: value.models ?? [],
							dispatch: value.dispatch ?? '',
							device_id: value.device_id ?? 'dev-local',
							origin: value.origin ?? ''
						})
					);
					return { revision: nextRev };
				}
			);
			const makeController = () =>
				createCloudDraftController({
					deviceId: 'dev-local',
					load,
					save,
					remove: vi.fn(async () => true),
					isDismissed: (key, rev) => dismissed.get(key) === rev,
					markDismissed: (key, rev) => {
						dismissed.set(key, rev);
					}
				});

			const controllerA = makeController();
			const controllerB = makeController();

			await controllerA.open('new', makeSnapshot({ origin: '' }));
			controllerA.edit(makeSnapshot({ text: LONG_TEXT + '旧页面草稿', origin: '' }));
			const closeA = controllerA.close({ flush: true });

			// New Chat component instance opens 'new' before old instance's PUT finishes.
			const openB = controllerB.open('new', makeSnapshot({ origin: '' }));
			expect(load).toHaveBeenCalledTimes(1);

			resolveFirstPut();
			await closeA;
			await openB;

			expect(controllerB.getOffer()?.text).toBe(LONG_TEXT + '旧页面草稿');
			expect(remoteStore.get('new')?.text).toBe(LONG_TEXT + '旧页面草稿');
		} finally {
			vi.useRealTimers();
		}
	});
});
