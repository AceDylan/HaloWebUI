/** What is chosen under 设置 of 星港建设, and how each choice is kept (`pref` of the save). */
import type { OrbitSave } from '$lib/apis/hermes';
import type { DeckTint, Look } from './base-draw';
import { hourOf, type Hour } from './fishing-data';
import type { Life } from './folk';

export interface Choice {
	key: string;
	name: string;
	/** what somebody says when it is changed */
	say: string;
	options: Array<[string, string]>;
}
/** The first option of each is what it is before one chooses. */
export const choices: Choice[] = [
	{ key: 'yard.people', name: '小人大小', say: '这样看得清我的脸吗？', options: [['m', '适中'], ['s', '小'], ['l', '大'], ['xl', '特大']] },
	{ key: 'yard.things', name: '设施大小', say: '一下子宽敞了。', options: [['m', '适中'], ['s', '精巧'], ['l', '加大']] },
	{ key: 'yard.life', name: '活动频率', say: '那我去找点事做。', options: [['usual', '平常'], ['calm', '悠闲'], ['busy', '热闹']] },
	{ key: 'yard.hour', name: '天色', say: '灯都跟着变了。', options: [['auto', '跟时间'], ['dawn', '清晨'], ['day', '白天'], ['dusk', '黄昏'], ['night', '夜晚']] },
	{ key: 'yard.deck', name: '地面颜色', say: '新地面，走起来都轻了。', options: [['cream', '奶油'], ['pink', '樱粉'], ['mint', '薄荷'], ['star', '星夜']] },
	{ key: 'yard.talk', name: '头顶气泡', say: '收到。', options: [['on', '显示'], ['off', '关掉']] },
	{ key: 'yard.pet', name: '宠物跟随', say: '它也听见了。', options: [['on', '跟着'], ['off', '留在家']] }
];
export const chosenOf = (save: OrbitSave, c: Choice): string => {
	const kept = String(save.pref[c.key] ?? '');
	return c.options.some(([id]) => id === kept) ? kept : c.options[0][0];
};
const at = (save: OrbitSave, key: string) => chosenOf(save, choices.find((c) => c.key === key)!);

const PEOPLE: Record<string, number> = { s: 0.84, m: 1, l: 1.25, xl: 1.55 };
const THINGS: Record<string, number> = { s: 0.84, m: 1, l: 1.18 };
export const lookOf = (save: OrbitSave): Look => ({
	people: PEOPLE[at(save, 'yard.people')],
	things: THINGS[at(save, 'yard.things')],
	deck: at(save, 'yard.deck') as DeckTint,
	talk: at(save, 'yard.talk') === 'on'
});
export const lifeOf = (save: OrbitSave) => at(save, 'yard.life') as Life;
export const petOut = (save: OrbitSave) => at(save, 'yard.pet') === 'on';
export const skyOf = (save: OrbitSave, now = new Date()): Hour => {
	const sky = at(save, 'yard.hour');
	return sky === 'auto' ? hourOf(now) : (sky as Hour);
};
