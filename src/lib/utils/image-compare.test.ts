import { describe, expect, it } from 'vitest';

import {
	buildCompareRequest,
	buildImageRequest,
	clearPendingCompareRun,
	compareFrameFor,
	compareFrameFromSettings,
	initialCompareModels,
	pendingCompareRunKey,
	readPendingCompareRuns,
	savePendingCompareRun,
	toggleCompareModel
} from './image-compare';
import { pendingImageRunKey, readPendingImageRun, savePendingImageRun, PENDING_RUN_MAX_AGE_MS } from './image-studio-run';

const gptImage = { id: 'gpt-image', provider: 'openai', size_mode: 'exact', supports_quality: true, supports_background: true };
const gemini = { id: 'gemini-image', provider: 'gemini', generation_mode: 'gemini_generate_content_image', size_mode: 'aspect_ratio' };
const offiagy = { id: 'offiagy-image', provider: 'offiagy', size_mode: 'exact' };
// a size-only route that cannot say a shape in words (no standard size for 故事版 / 宽屏)
const sizeOnly = { id: 'sd', provider: 'custom', size_mode: 'exact', source: 'personal', connection_index: 2 };

const memoryStorage = () => {
	const data = new Map<string, string>();
	return {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => void data.set(key, value),
		removeItem: (key: string) => void data.delete(key),
		key: (i: number) => [...data.keys()][i] ?? null,
		get length() {
			return data.size;
		},
		data
	};
};

const settings = {
	prompt: '雪山日出',
	references: [] as string[],
	n: 1,
	frame: {},
	aspectRatio: 'auto',
	resolution: '1k',
	steps: 0,
	negativePrompt: '',
	background: 'auto',
	quality: 'auto',
	gif: false
};

describe('buildImageRequest (the one request builder)', () => {
	it('sends what each model takes, as the single run always did', () => {
		expect(
			buildImageRequest('r1', 'm-img', gptImage, '', {
				...settings,
				references: ['/a', '/b'],
				n: 2,
				frame: { size: '1024x1536' },
				steps: 30,
				negativePrompt: 'blur',
				background: 'transparent',
				quality: 'high',
				gif: true
			})
		).toEqual({
			client_request_id: 'r1',
			prompt: '雪山日出',
			image_url: '/a',
			image_urls: ['/a', '/b'],
			model: 'm-img',
			size: '1024x1536',
			n: 2,
			background: 'transparent',
			quality: 'high',
			output_format: 'gif'
		});
		const native = buildImageRequest('r2', 'm-gem', gemini, '', { ...settings, frame: { size: '1024x1536' }, aspectRatio: '9:16', steps: 30, negativePrompt: 'blur' });
		expect(native).toMatchObject({ aspect_ratio: '9:16', steps: 30, negative_prompt: 'blur' });
		expect(native.size).toBeUndefined();
		const viaOffiagy = buildImageRequest('r3', 'offiagy-image', offiagy, '', { ...settings, background: 'transparent', negativePrompt: 'blur' });
		expect(viaOffiagy.background).toBeUndefined();
		expect(viaOffiagy.negative_prompt).toBeUndefined();
		expect(buildImageRequest('r4', '', sizeOnly, 'raw', settings)).toMatchObject({
			model: 'sd',
			credential_source: 'personal',
			connection_index: 2
		});
	});
});

describe('对比 frames', () => {
	it('turns a named frame into each model’s own request', () => {
		expect(compareFrameFor(gptImage, 'portrait')).toMatchObject({ frame: { size: '1024x1536' }, label: '竖版 2:3', note: '' });
		// gpt-image says a shape without a standard size in its prompt
		expect(compareFrameFor(gptImage, 'wide')).toMatchObject({ frame: { aspect_ratio: '16:9' }, note: '' });
		expect(compareFrameFor(gemini, 'wide')).toMatchObject({ frame: {}, aspectRatio: '16:9', note: '' });
		expect(compareFrameFor(gemini, 'portrait').aspectRatio).toBe('2:3');
		expect(compareFrameFor(gemini, 'auto')).toMatchObject({ frame: {}, aspectRatio: 'auto', label: '自动' });
		// no way to ask for it: 自动, and the cell says so
		expect(compareFrameFor(sizeOnly, 'story')).toMatchObject({ frame: {}, label: '自动', note: '没有故事版，用自动' });
	});

	it('a template’s size or ratio as a named frame; a custom size or unknown ratio is 自动; none is null', () => {
		expect(compareFrameFromSettings('1024x1536', undefined)).toBe('portrait');
		expect(compareFrameFromSettings(undefined, '16:9')).toBe('wide');
		expect(compareFrameFromSettings('1000x700', undefined)).toBe('auto');
		expect(compareFrameFromSettings(undefined, '21:9')).toBe('auto');
		expect(compareFrameFromSettings(undefined, undefined)).toBeNull();
		expect(compareFrameFromSettings('', ' ')).toBeNull();
	});

	it('one picture per model; a transparent background only where it is drawn', () => {
		const s = { prompt: '贴纸', references: ['/ref'], frame: 'wide' as const, transparent: true };
		const gpt = buildCompareRequest('a', 'm-img', gptImage, s);
		expect(gpt.payload).toMatchObject({ client_request_id: 'a', n: 1, background: 'transparent', aspect_ratio: '16:9', image_urls: ['/ref'] });
		expect(gpt.payload.output_format).toBeUndefined();
		expect(gpt.note).toBe('');
		const gem = buildCompareRequest('b', 'm-gem', gemini, s);
		expect(gem.payload).toMatchObject({ client_request_id: 'b', n: 1, aspect_ratio: '16:9', image_urls: ['/ref'] });
		expect(gem.payload.background).toBeUndefined();
		expect(gem.note).toBe('不出透明底');
		expect(gem.sizeLabel).toBe('宽屏 16:9');
	});

	it('starts with the current model, then the remembered ones, three at most; a fourth is not added', () => {
		expect(initialCompareModels('a', ['b', 'a', 'gone', 'c', 'd'], ['a', 'b', 'c', 'd'])).toEqual(['a', 'b', 'c']);
		expect(toggleCompareModel(['a', 'b', 'c'], 'd')).toEqual(['a', 'b', 'c']);
		expect(toggleCompareModel(['a', 'b', 'c'], 'b')).toEqual(['a', 'c']);
		expect(toggleCompareModel(['a'], 'b')).toEqual(['a', 'b']);
	});
});

describe('对比 receipts', () => {
	const run = (id: string, slot: number, startedAt = 1_000, ownerId = 'A', group = 'g1') => ({
		ownerId,
		id,
		startedAt,
		payload: { prompt: 'a cat', client_request_id: id },
		record: { prompt: 'a cat', model: 'm', size: '自动', parameters: {} },
		group: { id: group, slot }
	});

	it('orders two groups each together, by when the group started, then by place in the row', () => {
		const storage = memoryStorage();
		// g2 started first; a retried run of g1 started later than all of g2
		savePendingCompareRun(storage, run('g1-1', 1, 1_500, 'A', 'g1'));
		savePendingCompareRun(storage, run('g2-0', 0, 1_200, 'A', 'g2'));
		savePendingCompareRun(storage, run('g1-0', 0, 1_300, 'A', 'g1'));
		savePendingCompareRun(storage, run('g2-1', 1, 1_200, 'A', 'g2'));
		savePendingCompareRun(storage, run('g1-2', 2, 1_900, 'A', 'g1'));
		expect(readPendingCompareRuns(storage, 'A', 2_000).map((r) => r.id)).toEqual(['g2-0', 'g2-1', 'g1-0', 'g1-1', 'g1-2']);
		// same start: by group id
		const tied = memoryStorage();
		savePendingCompareRun(tied, run('b0', 0, 1_000, 'A', 'gb'));
		savePendingCompareRun(tied, run('a1', 1, 1_000, 'A', 'ga'));
		savePendingCompareRun(tied, run('b1', 1, 1_000, 'A', 'gb'));
		savePendingCompareRun(tied, run('a0', 0, 1_000, 'A', 'ga'));
		expect(readPendingCompareRuns(tied, 'A', 2_000).map((r) => r.id)).toEqual(['a0', 'a1', 'b0', 'b1']);
	});

	it('keeps one receipt per run, beside the single run’s own slot, which is still read as before', () => {
		const storage = memoryStorage();
		const single = { ...run('s1', 0), group: undefined };
		savePendingImageRun(storage, single);
		savePendingCompareRun(storage, run('c2', 1));
		savePendingCompareRun(storage, run('c1', 0));
		savePendingCompareRun(storage, run('other', 0, 1_000, 'B'));
		expect(readPendingImageRun(storage, 'A', 2_000)?.id).toBe('s1');
		expect(readPendingCompareRuns(storage, 'A', 2_000).map((r) => r.id)).toEqual(['c1', 'c2']);
		expect(storage.data.has(pendingImageRunKey('A'))).toBe(true);
		expect(storage.data.has(pendingCompareRunKey('A', 'c1'))).toBe(true);

		// one finishing clears only itself
		clearPendingCompareRun(storage, 'A', 'c1');
		expect(readPendingCompareRuns(storage, 'A', 2_000).map((r) => r.id)).toEqual(['c2']);
		expect(readPendingImageRun(storage, 'A', 2_000)?.id).toBe('s1');
	});

	it('drops an expired or malformed receipt, keeps an unconfirmed one, and never reads a run without a group', () => {
		const storage = memoryStorage();
		savePendingCompareRun(storage, run('old', 0));
		savePendingCompareRun(storage, { ...run('kept', 1), unconfirmed: true });
		storage.setItem(pendingCompareRunKey('A', 'bad'), '{not json');
		savePendingCompareRun(storage, { ...run('nogroup', 0), group: undefined });
		const later = 1_000 + PENDING_RUN_MAX_AGE_MS + 1;
		expect(readPendingCompareRuns(storage, 'A', later).map((r) => r.id)).toEqual(['kept']);
		expect(storage.data.has(pendingCompareRunKey('A', 'old'))).toBe(false);
		expect(storage.data.has(pendingCompareRunKey('A', 'bad'))).toBe(false);
		expect(storage.data.has(pendingCompareRunKey('A', 'nogroup'))).toBe(false);
	});
});
