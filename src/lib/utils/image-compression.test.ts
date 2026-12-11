import { describe, expect, it } from 'vitest';

import {
	DEFAULT_PHOTO_MAX_EDGE,
	DEFAULT_PHOTO_MIN_BYTES,
	compressImageForUpload,
	imageCompressionPlan,
	shrinkTarget
} from './image-compression';

const SHRINK = {
	kind: 'shrink',
	maxEdge: DEFAULT_PHOTO_MAX_EDGE,
	minBytes: DEFAULT_PHOTO_MIN_BYTES
};

describe('imageCompressionPlan', () => {
	it('shrinks big photos when the person never touched the switch', () => {
		expect(imageCompressionPlan(undefined)).toEqual(SHRINK);
		expect(imageCompressionPlan({})).toEqual(SHRINK);
	});

	it('sends originals when the switch is off', () => {
		expect(imageCompressionPlan({ imageCompression: false })).toEqual({ kind: 'off' });
		expect(
			imageCompressionPlan({
				imageCompression: false,
				imageCompressionSize: { width: '800', height: '600' }
			})
		).toEqual({ kind: 'off' });
	});

	it('keeps a chosen size as before', () => {
		expect(
			imageCompressionPlan({
				imageCompression: true,
				imageCompressionSize: { width: '1920', height: '1080' }
			})
		).toEqual({ kind: 'resize', width: '1920', height: '1080' });
		expect(
			imageCompressionPlan({ imageCompression: true, imageCompressionSize: { width: '', height: 720 } })
		).toEqual({ kind: 'resize', width: null, height: 720 });
	});

	it('treats 自动 (on, no size) as the default shrink', () => {
		expect(
			imageCompressionPlan({ imageCompression: true, imageCompressionSize: { width: '', height: '' } })
		).toEqual(SHRINK);
		expect(
			imageCompressionPlan({ imageCompression: true, imageCompressionSize: { width: '0', height: null } })
		).toEqual(SHRINK);
	});

	it('honours the channel switch only in channels', () => {
		const settings = { imageCompressionInChannels: false };
		expect(imageCompressionPlan(settings, { channel: true })).toEqual({ kind: 'off' });
		expect(imageCompressionPlan(settings)).toEqual(SHRINK);
	});
});

describe('shrinkTarget', () => {
	const MB = 1024 * 1024;

	it('leaves light pictures alone, even a tall screenshot', () => {
		expect(shrinkTarget(1170, 2532, 800 * 1024, 2048, 1.5 * MB)).toBeNull();
		expect(shrinkTarget(2048, 1536, 1.5 * MB, 2048, 1.5 * MB)).toBeNull();
	});

	it('leaves a heavy scrolling screenshot alone: shrunk, its text could not be read', () => {
		expect(shrinkTarget(1080, 12000, 5 * MB, 2048, 1.5 * MB)).toBeNull();
		expect(shrinkTarget(9000, 1600, 5 * MB, 2048, 1.5 * MB)).toBeNull();
		// one phone screen is not a long picture
		expect(shrinkTarget(1440, 3200, 3 * MB, 2048, 1.5 * MB)).toEqual({ width: 922, height: 2048 });
	});

	it('brings a camera photo down to the long edge, keeping its shape', () => {
		expect(shrinkTarget(4080, 3060, 6 * MB, 2048, 1.5 * MB)).toEqual({ width: 2048, height: 1536 });
		expect(shrinkTarget(3060, 4080, 6 * MB, 2048, 1.5 * MB)).toEqual({ width: 1536, height: 2048 });
	});

	it('re-encodes a heavy picture that is already small enough in size', () => {
		expect(shrinkTarget(1600, 1200, 3 * MB, 2048, 1.5 * MB)).toEqual({ width: 1600, height: 1200 });
	});

	it('does nothing for an unreadable size', () => {
		expect(shrinkTarget(0, 0, 6 * MB, 2048, 1.5 * MB)).toBeNull();
	});
});

describe('compressImageForUpload', () => {
	it('returns the very same file when compression is off', async () => {
		const file = new File(['x'], 'a.png', { type: 'image/png' });
		expect(await compressImageForUpload(file, { kind: 'off' })).toBe(file);
	});

	it('falls back to the original when the picture cannot be redrawn', async () => {
		const file = new File(['not an image'], 'b.jpg', { type: 'image/jpeg' });
		expect(await compressImageForUpload(file, SHRINK as never)).toBe(file);
	});
});
