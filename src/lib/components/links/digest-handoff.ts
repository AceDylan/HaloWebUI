// 链接要点 → a chat: 「接着问」 takes the key points and what they were made from along as one
// attached file (an article is far longer than a message box holds), and 「派 runner 细看」 leaves
// the task for a runner in the box. Neither is sent: the person adds the question, or picks another
// runner, first.

import type { LinkDigestJob } from '$lib/apis/links';

export const digestWithSource = (job: LinkDigestJob): string =>
	job.text.trim() + (job.url ? `\n\n来源：${job.url}` : '');

export const digestTitle = (job: LinkDigestJob): string => job.title || job.source || '链接要点';

/** The attachment: the points, then the original when there is one (a video has none). */
export const digestFile = (job: LinkDigestJob, material: string): File => {
	const title = digestTitle(job).slice(0, 80);
	const name = title.replace(/[\\/:*?"<>|#%\s]+/g, ' ').trim().slice(0, 60) || '链接要点';
	const original = material.trim() ? `\n\n## 原文\n\n${material.trim()}` : '';
	return new File([`# ${title}\n\n${digestWithSource(job)}${original}\n`], `${name}.md`, {
		type: 'text/markdown'
	});
};

export const digestQuestion = (job: LinkDigestJob): string =>
	`《${digestTitle(job).slice(0, 80)}》的内容在附件里。我想问：`;

export const repoTask = (repo: string): string =>
	`/codex https://github.com/${repo} 读一下源码，对我目前的服务有没有值得借鉴的`;
