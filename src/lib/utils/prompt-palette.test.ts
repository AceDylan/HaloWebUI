import { describe, expect, it } from 'vitest';
import { promptPalette } from './prompt-palette';

describe('promptPalette', () => {
	it('reads a card written one colour per line', () => {
		expect(
			promptPalette(
				'仙侠女剑客御剑飞行。\n\n色卡\n- 云海天青 #9fc6d8：远景云层，约 55%\n- **破晓暖金**：#E8B765，发丝轮廓光，约 8%\n3. 玄铁剑身（#2A3440）：剑与靴\n色值只用于上色，不画色块和色号'
			)
		).toEqual([
			{ hex: '#9FC6D8', role: '云海天青' },
			{ hex: '#E8B765', role: '破晓暖金' },
			{ hex: '#2A3440', role: '玄铁剑身' }
		]);
	});

	it('reads a card written on one line', () => {
		expect(promptPalette('色卡：主色 #7CB6E8、辅助色 #8AA0E3、暗部色 #1B2752')).toEqual([
			{ hex: '#7CB6E8', role: '主色' },
			{ hex: '#8AA0E3', role: '辅助色' },
			{ hex: '#1B2752', role: '暗部色' }
		]);
	});

	it('shows each colour once, and a colour without a short role by its value alone', () => {
		expect(
			promptPalette('#112233 和 #112233\n这是一句很长很长的没有停顿的画面描述一直写到色号 #445566')
		).toEqual([
			{ hex: '#112233', role: '' },
			{ hex: '#445566', role: '' }
		]);
	});

	it('finds nothing in a prompt without colour values', () => {
		expect(promptPalette('第 #123456789 号作品，#猫 #abc')).toEqual([]);
		expect(promptPalette(null)).toEqual([]);
	});
});
