import { afterEach, describe, expect, it, vi } from 'vitest';

import { downloadImageFile, imageDownloadName, readImageDownload } from './image-download';

describe('imageDownloadName', () => {
	it('names a generated image after its caption with the real extension', () => {
		expect(imageDownloadName('/api/v1/files/abc/content', '日落 海边', 'image/png')).toBe(
			'日落 海边.png'
		);
		expect(imageDownloadName('/api/v1/files/abc/content?x=1', '', 'image/jpeg')).toBe('image.jpg');
		expect(imageDownloadName('data:image/webp;base64,AAAA', 'a/b:c', 'image/webp')).toBe(
			'a b c.webp'
		);
	});

	it("keeps the URL's own file name when it has one", () => {
		expect(imageDownloadName('https://x.test/img/cat%20one.jpeg', 'Cat', 'image/jpeg')).toBe(
			'cat one.jpeg'
		);
	});

	it('falls back to the given name and png, and trims long captions', () => {
		expect(imageDownloadName('blob:abc', '', '', 'generated-image-2')).toBe(
			'generated-image-2.png'
		);
		expect(imageDownloadName('/c', 'x'.repeat(100), 'image/svg+xml')).toBe(`${'x'.repeat(60)}.svg`);
	});
});

describe('fetch the original before saving', () => {
	afterEach(() => { vi.unstubAllGlobals(); });
	it.each([[401,'auth'],[403,'auth'],[404,'missing'],[502,'network']])('does not save HTTP %i', async (status,problem) => {
		vi.stubGlobal('fetch', async()=>new Response('error',{status:Number(status)}));
		await expect(downloadImageFile('/img')).rejects.toMatchObject({problem});
	});
	it.each(['text/html','application/json','application/octet-stream','image/png'])('rejects a 200 error document (%s) before any anchor click', async type => {
		vi.stubGlobal('fetch', async()=>new Response('<html>sign in</html>',{headers:{'Content-Type':type}}));
		await expect(downloadImageFile('/img')).rejects.toMatchObject({problem:'format'});
	});
	it('recognizes a generic binary image response without changing original bytes', async () => {
		const bytes=new Uint8Array([0x89,80,78,71,13,10,26,10,0,0]);
		vi.stubGlobal('fetch',async()=>new Response(bytes,{headers:{'Content-Type':'application/octet-stream'}}));
		const {blob,type}=await readImageDownload('/img');
		expect(type).toBe('image/png'); expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
	});
});
