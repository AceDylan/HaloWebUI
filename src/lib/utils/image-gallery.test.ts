import { describe, expect, it } from 'vitest';

import { GALLERY_ORIGIN_FILTERS, closestRatio, galleryCaption, galleryOrigin } from './image-gallery';

describe('galleryCaption', () => {
	it('uses the title first', () => {
		expect(galleryCaption({ title: ' 海边小屋 ', prompt: 'a house by the sea', chatTitle: '对话' })).toBe('海边小屋');
	});

	it('takes the request of an edit turn, not its instructions', () => {
		const prompt =
			'这是图片编辑任务，不是从零生成。请保留参考图的构图、人物和光线，只改要求的部分。\n\n本轮修改：把背景换成夜晚的城市，\n加上霓虹灯';
		expect(galleryCaption({ prompt })).toBe('把背景换成夜晚的城市， 加上霓虹灯');
		// the last turn's request when the instructions say it twice
		expect(galleryCaption({ prompt: '这是图片编辑任务。本轮修改：甲\n本轮修改: 乙' })).toBe('乙');
	});

	it("names a template's prompt by its chat, else by what was put in it", () => {
		const prompt =
			'Create a new image from scratch.\n\n[System / Prompt]\n\nYou are an illustration assistant. Draw a hand-drawn infographic.\n\n标题：季度复盘要点\n副标题：三件事\n要点：\n- 收入增长';
		expect(galleryCaption({ prompt, chatTitle: '十二月周报' })).toBe('十二月周报');
		expect(galleryCaption({ prompt })).toBe('季度复盘要点');
		expect(
			galleryCaption({ prompt: '请把下面的内容画成一张手绘风格的信息图：一个醒目的标题。\n标题：上线清单' })
		).toBe('上线清单');
		expect(
			galleryCaption({ prompt: '[System / Prompt]\nYou are an illustration assistant.\n\n猫和狗在草地上' })
		).toBe('猫和狗在草地上');
	});

	it('shows any other prompt as it is, on one line', () => {
		expect(galleryCaption({ prompt: '  窗台上的猫\n 午后阳光 ', chatTitle: '对话标题' })).toBe('窗台上的猫 午后阳光');
		expect(galleryCaption({})).toBe('');
	});
});

describe('galleryOrigin', () => {
	it('tells Hermes, a team, a chat and the studio apart, in that order', () => {
		expect(galleryOrigin({ source: 'hermes', teamId: 't', chatId: 'c' })).toBe('hermes');
		expect(galleryOrigin({ teamId: 't', chatId: 'c' })).toBe('team');
		expect(galleryOrigin({ chatId: 'c' })).toBe('chat');
		expect(galleryOrigin({})).toBe('workbench');
		expect(GALLERY_ORIGIN_FILTERS.map((option) => option.zh)).toEqual(['全部', '工作台', '对话', 'Hermes', '协作']);
	});
});

describe('closestRatio', () => {
	const frames = ['1:1', '2:3', '9:16', '3:2', '16:9'];
	it('reads real pixels, ratios and labelled frames', () => {
		expect(closestRatio('1254x1254', frames)).toBe('1:1');
		expect(closestRatio('1024x1536', frames)).toBe('2:3');
		expect(closestRatio('720×1280', frames)).toBe('9:16');
		expect(closestRatio('宽屏 16:9', frames)).toBe('16:9');
	});

	it('says nothing for 自动 or a shape no option is close to', () => {
		expect(closestRatio('auto', frames)).toBeNull();
		expect(closestRatio('自动', frames)).toBeNull();
		expect(closestRatio('2000x1000', frames)).toBeNull();
	});
});
