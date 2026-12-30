// 有什么新变化 for family members. The changelog (CHANGELOG.md) is written for whoever runs the
// server and is shown to admins only; this is the short, plain list a member sees once after an
// update that changes something for them. Add a new entry on top when that happens: its id is
// what is remembered as seen (per account, in this browser), so each entry shows once.

export type FamilyNews = { id: string; title: string; items: string[] };

export const FAMILY_NEWS: FamilyNews[] = [
	{
		id: '2026-12-31-toolbox',
		title: '侧栏「链接」变成「工具」，多了 10 个小工具',
		items: [
			'图片：压到指定大小、把几张截图拼成长图、给证件照片加「仅供某某使用」的水印。',
			'日常：做 Wi-Fi 二维码、算两个日期差几天要上几天班、生成密码、整理复制来的文字。',
			'音乐：截一段歌存成 MP3，歌词和字幕互相转换。这些都在你的设备上处理，不会上传。'
		]
	},
	{
		id: '2026-12-30-check-pages',
		title: '选中一句就能核实，AI 做的小网页能收藏',
		items: [
			'在回答里选中一句话，点「核实」，会联网查证，告诉你属实、有出入还是查不到，并附上来源。',
			'让 AI 做的计算器、清单等网页，点网页右上角「⋯ → 收藏为小网页」就能留下来。',
			'收藏的小网页在「文件 → 小网页」里，点开就能用，勾选和填写的内容会记住。'
		]
	},
	{
		id: '2026-12-22-drafts-prompts',
		title: '草稿自动同步，任务模板并入提示词',
		items: [
			'较长的未发送内容会自动存到账号，换设备打开会提示载入，发完自动清理。',
			'旧任务模板已并入「提示词」，支持预设附件、执行方式和变量，不再记住模型。',
			'聊天顶部不再常驻草稿栏；个人提示词仅本人和管理员可见，附件仅本人可见。'
		]
	},
	{
		id: '2026-12-12-excerpts',
		title: '把对话整理成笔记或模板',
		items: [
			'在「对话目录」里筛选已收藏的回复，点「多选摘录」就能一起整理几条提问和回复。',
			'从「收藏」点「摘录」也能查看全文、改写、复制、下载 Markdown，或存成笔记和任务模板。',
			'新建工作区笔记仅本人和管理员可见。旧笔记保留原权限，作者可将全员可读的笔记设为私有。'
		]
	},
	{
		id: '2026-12-12-search',
		title: '找回复、查任务和选附件更方便了',
		items: [
			'在「对话目录」里搜提问和回复，点结果就能跳到原消息。全局搜索可以先选范围，还能展开更多对话。',
			'任务收件箱可以跨状态搜索和只看未读。刷新失败时，已读到的记录会留在屏幕上。',
			'在「我的文件」换关键词或筛选条件，之前选的文件会保留。编辑模板和草稿时也能从这里添加附件。'
		]
	},
	{
		id: '2026-12-12',
		title: '文件、模板和草稿更好找了',
		items: [
			'在「文件」里可以多选资料，带去对话、精答或讨论，确认后再发送。',
			'点放大镜就能查项目名、模板和对话草稿。点开结果可以先看内容。',
			'在「任务模板」里新建或编辑模板。聊天时点「草稿与模板」，就能直接带入当前对话。'
		]
	},
	{
		id: '2026-12-11',
		title: '这次更新有这些变化',
		items: [
			'回复出错时，错误下面直接有「重试」和「换个模型」按钮，网络断了也会说清楚。',
			'「设置 → 账号与通知」里可以管理记忆：开关、查看和删除 AI 记住的内容。',
			'同一页还能把 HaloWebUI 安装成手机或电脑上的 App，并看到自己最近 30 天的用量。',
			'忘记密码或丢了两步验证的手机，可以请管理员在「家庭成员」里帮你重设或关掉。',
			'视频做失败或停掉了，可以点「用同样需求再做」，需求和附件会自动填回去。',
			'定时任务页现在你也能打开，看到自己设置的协作定时。',
			'网络断开时会提示「网络断开了」，连上后自动重试，不用手动刷新。'
		]
	}
];

export const latestFamilyNews = (): FamilyNews | null => FAMILY_NEWS[0] ?? null;

const seenKey = (userId: string) => `halo.familyNews.seen.${userId}`;

type StorageLike = Pick<Storage, 'getItem' | 'setItem'> | null | undefined;

/** The entry to show this account now, or null when there is none or it was seen. */
export const unseenFamilyNews = (storage: StorageLike, userId: string | null | undefined): FamilyNews | null => {
	const latest = latestFamilyNews();
	if (!latest || !userId || !storage) return null;
	try {
		return storage.getItem(seenKey(userId)) === latest.id ? null : latest;
	} catch {
		return null;
	}
};

export const markFamilyNewsSeen = (storage: StorageLike, userId: string | null | undefined, id: string) => {
	if (!storage || !userId) return;
	try {
		storage.setItem(seenKey(userId), id);
	} catch {
		/* private mode: it shows again next time, which is harmless */
	}
};
