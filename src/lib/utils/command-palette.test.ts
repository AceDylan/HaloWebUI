import { describe, expect, it } from 'vitest';
import { paletteItems } from './command-palette';
import { paletteDestinations } from './destinations';

const admin = { role: 'admin' };
const destinations = paletteDestinations(
	{ features: { enable_agent_teams: true, enable_image_generation: true } },
	admin,
	[]
);
const recent = [
	{ id: 'c1', title: '部署 HaloWebUI', kind: null },
	{ id: 'd1', title: '选数据库', kind: 'discuss' }
];
const models = [
	{ id: 'openai.gpt-chat', name: 'gpt-chat' },
	{ id: 'hermes-agent', name: 'Hermes' },
	{ id: 'secret', name: 'gpt-hidden', info: { meta: { hidden: true } } }
];
const base = { destinations, admin: true, recent, hits: null, models };

describe('paletteItems', () => {
	it('lists every place and the recent chats before anything is typed', () => {
		const items = paletteItems({ ...base, query: '' });
		const labels = items.filter((i) => i.section === '跳转').map((i) => i.label);
		expect(labels).toEqual(['新对话', '协作', '精答', '讨论', '生图', '视频', '日志', '助手', '提示词', '定时', '文件', '工具', '知识库', '技能', '助手工具', '函数', '任务收件箱', '收藏', '对话历史', '已归档的对话', '设置', '管理后台']);
		const hrefs = Object.fromEntries(items.map((i) => [i.label, i.href]));
		expect(hrefs['精答']).toBe('/answer');
		expect(hrefs['讨论']).toBe('/discuss');
		expect(hrefs['生图']).toBe('/workspace/images?tab=workbench');
		expect(hrefs['视频']).toBe('/workspace/videos');
		// the old names still find the workbenches that hold them
		const found = (query: string) => paletteItems({ ...base, query }).filter((i) => i.section === '跳转').map((i) => i.label);
		expect(found('图库')).toEqual(['生图']);
		expect(found('视频库')).toEqual(['视频']);
		expect(found('精答记录')).toEqual(['精答']);
		expect(found('讨论记录')).toEqual(['讨论']);
		expect(found('笔记')).toContain('日志');
		// 自动分流工作台 has no entry any more (the address still opens it)
		expect(items.some((i) => i.href?.startsWith('/auto'))).toBe(false);
		expect(items.filter((i) => i.section === '对话').map((i) => i.href)).toEqual(['/c/c1', '/discuss/d1']);
		expect(items.some((i) => i.section === '用模型开新对话')).toBe(false);
	});

	it('carries where an imported chat came from', () => {
		const items = paletteItems({
			...base,
			query: '',
			recent: [...recent, { id: 'tg1', title: '网关排障', kind: null, origin: 'telegram' }]
		});
		const chats = items.filter((i) => i.section === '对话');
		expect(chats.map((i) => i.origin)).toEqual([null, null, 'telegram']);
	});

	it('includes unimported remote sessions under 其他端会话 without duplicating chats', () => {
		const items = paletteItems({
			...base,
			query: '折叠屏',
			hits: [{ id: 'c-dup', title: '已导入的折叠屏', kind: null }],
			remoteSessions: [
				{ id: 'c-dup', source: 'telegram', title: '已导入的折叠屏', preview: 'dup', message_count: 2 },
				{ id: 'tg-2', source: 'telegram', title: 'X Fold6 回归', preview: '外屏和内屏', message_count: 5 }
			]
		});
		const remote = items.filter((i) => i.section === '其他端会话');
		expect(remote).toEqual([
			{
				id: 'remote:tg-2',
				section: '其他端会话',
				label: 'X Fold6 回归',
				hint: '外屏和内屏',
				sessionId: 'tg-2',
				source: 'telegram'
			}
		]);
	});

	it('narrows places, uses the server hits for chats, and offers matching models', () => {
		const items = paletteItems({
			...base,
			query: 'GPT',
			hits: [{ id: 'c9', title: '旧对话', snippet: '…gpt 的价格…', message_id: 'm3', kind: null }]
		});
		expect(items.filter((i) => i.section === '跳转')).toEqual([]);
		const chat = items.find((i) => i.section === '对话')!;
		expect(chat).toMatchObject({ href: '/c/c9', hint: '…gpt 的价格…', messageId: 'm3' });
		expect(items.filter((i) => i.section === '用模型开新对话').map((i) => i.label)).toEqual(['gpt-chat']);
		expect(items.find((i) => i.label === 'gpt-chat')!.href).toBe('/?models=openai.gpt-chat');
	});

	it('matches titles locally while the server is still searching, and finds places by name', () => {
		const items = paletteItems({ ...base, query: '定时' });
		expect(items.map((i) => i.label)).toEqual(['定时']);
		const chats = paletteItems({ ...base, query: '数据库' }).filter((i) => i.section === '对话');
		expect(chats.map((i) => i.href)).toEqual(['/discuss/d1']);
	});

	it('finds one small tool by what it is for', () => {
		const found = (query: string) => paletteItems({ ...base, query }).filter((i) => i.id.startsWith('tool:'));
		expect(found('')).toEqual([]);
		expect(found('wifi').map((i) => i.href)).toEqual(['/workspace/toolbox?tool=qr']);
		expect(found('时间戳').map((i) => i.label)).toEqual(['日期时间']);
		expect(found('水印').map((i) => i.label)).toEqual(['图片水印']);
	});

	it('keeps admin-only places from other users', () => {
		const user = { role: 'user', permissions: { workspace: { prompts: true } } };
		const items = paletteItems({
			...base,
			admin: false,
			destinations: paletteDestinations({ features: {} }, user, []),
			query: ''
		});
		const labels = items.filter((i) => i.section === '跳转').map((i) => i.label);
		expect(labels).not.toContain('定时');
		expect(labels).not.toContain('管理后台');
		expect(labels).not.toContain('协作');
		expect(labels).not.toContain('生图');
		expect(labels).toContain('提示词');
		expect(labels).toContain('精答');
	});

	it('lists 收藏 only when something is kept', () => {
		const labels = (bookmarks: boolean) =>
			paletteItems({ ...base, query: '', bookmarks })
				.filter((i) => i.section === '跳转')
				.map((i) => i.label);
		expect(labels(true)).toContain('收藏');
		expect(labels(false)).not.toContain('收藏');
		expect(labels(false)).toContain('已归档的对话');
	});
});
