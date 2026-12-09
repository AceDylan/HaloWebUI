import { expect, it } from 'vitest';
import type { VideoTask } from '$lib/apis/video-studio';
import { validIdeaPath, videoBacklink } from './video-idea';

const file = (fileId: string) => ({fileId, name:'a](https://outside)#.mp4', url:`/api/v1/files/${fileId}/content`});
const task = {
	ideaNote:'知识库/视频选题/园艺.md',chatId:'task-a',title:'春季',state:'done',
	videos:[file('v1'), file('v1'), file('v2'), {...file('v3'), url:'https://outside/'}, file('../else')]
} as VideoTask;

it('uses distinct filed versions and safely constructs links to the original task and actual files', () => {
	const md = videoBacklink(task,'https://halo.test');
	expect(md.match(/https:\/\/halo.test\/api\/v1\/files\/v1\/content/g)).toHaveLength(1);
	expect(md).toContain('https://halo.test/api/v1/files/v2/content');
	expect(md).toContain('https://halo.test/workspace/videos?task=task-a');
	expect(md).not.toContain('](https://outside)');
	expect(md).not.toMatch(/v3\/content|else\/content/);
});
it('does not turn failed jobs, PC-only paths or arbitrary note paths into back-links', () => {
	for (const p of ['/opt/vault/a.md', '知识库/视频选题/../a.md', '知识库/视频选题/.hidden.md', '其他/a.md']) expect(validIdeaPath(p)).toBe(false);
	for (const state of ['running','background','replied','failed','stopped'] as const)
		expect(videoBacklink({...task,state},'https://halo.test')).toBe('');
	expect(videoBacklink({...task,videos:[],pcVideos:['D:\\a.mp4']},'https://halo.test')).toBe('');
});
