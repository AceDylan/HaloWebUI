import type { VideoTask } from '$lib/apis/video-studio';

// Mirrors the vault archive's video category. This is an identifier, never a host path.
export const IDEA_FOLDER = '知识库/视频选题/';
export const validIdeaPath = (p: unknown): p is string =>
	typeof p === 'string' && p.length <= 1024 && p.startsWith(IDEA_FOLDER) && p.endsWith('.md') &&
	![...p].some((c) => c === '\\' || c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) && p.split('/').every(s => s && !s.startsWith('.'));

const label = (s: string) => s.replace(/\s+/g, ' ').replace(/[\\[\]*_`()#<>!|~]/g, '\\$&');
const id = /^[A-Za-z0-9_-]{1,128}$/;

/** A private, copyable backlink; use only the file URL the authenticated library actually filed. */
export const videoBacklink = (task: VideoTask, origin: string): string => {
	if (!validIdeaPath(task.ideaNote) || task.state !== 'done' || !id.test(task.chatId)) return '';
	const seen = new Set<string>();
	const links: string[] = [];
	for (const v of task.videos) {
		if (!id.test(v.fileId || '') || v.url !== `/api/v1/files/${v.fileId}/content` || seen.has(v.fileId)) continue;
		seen.add(v.fileId);
		links.push(`- 成片 [${label(v.name || '视频')}](${origin}${v.url}) · 文件 ID：${v.fileId}`);
	}
	if (!links.length) return ''; // PC paths and unfiled or failed reports are not playable links.
	return [`### ${label(task.title || '视频制作')}`,
		`[制作对话与提交的需求](${origin}/c/${task.chatId}) · [制作任务](${origin}/workspace/videos?task=${task.chatId})`,
		...links].join('\n');
};
