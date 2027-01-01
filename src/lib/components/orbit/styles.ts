/** 战斗风格: how the scene of running work looks (Battle.svelte). The rules (battle.ts, mode-fight.ts,
 * raid.ts) know one world, 星海; `dress` puts what they say into another. Every kind of work has a
 * world of its own, and each can be given any other.
 * Pictures: static/port/bg-<id>, foe-<id>-<0…5>, boss-<id>-<0…1>, it-<id>-<thing>.webp */
import type { OrbitSave } from '$lib/apis/hermes';
import type { BeatKind, Blow, FightView, Foe } from './battle';
import { BOSS_NAMES, FOE_NAMES } from './voyage-names';

export type StyleId = 'space' | 'quest' | 'pixel' | 'deep' | 'academy' | 'cyber' | 'yokai' | 'toon';
/** how a blow travels: thrown, a leap and a cut, called down from above, a straight ray, hopping */
export type Move = 'throw' | 'cut' | 'call' | 'ray' | 'hop';
export interface BattleStyle {
	id: StyleId;
	name: string;
	about: string;
	/** what a level is called: 第 3 关 */
	unit: string;
	move: Move;
	foes: readonly string[];
	bosses: readonly string[];
	/** its light: the cut, the ray, the circle */
	light: string;
}

export const styles: BattleStyle[] = [
	{ id: 'space', name: '星海远航', about: '开着飞船，一路打过星球', unit: '关', move: 'throw', light: '#ffe27a', foes: FOE_NAMES, bosses: BOSS_NAMES },
	{ id: 'quest', name: '勇者王国', about: '草原、城堡和恶龙，跳上去砍一刀', unit: '关', move: 'cut', light: '#fff3b0', foes: ['哥布林 Bug', '毒蘑菇依赖', '石头遗留代码', '假宝箱接口', '咬线小狼', '骷髅旧版本'], bosses: ['红莲巨龙', '需求魔王'] },
	{ id: 'pixel', name: '像素街机', about: '人和怪都变成小方块，一蹦一蹦地打', unit: '层', move: 'hop', light: '#7dffb0', foes: ['果冻幽灵', '南瓜炸锅', '炸毛小鸡', '仙人掌报错', '方块挡路君', '横走螃蟹'], bosses: ['刺背龟王', '街机魔盒'] },
	{ id: 'deep', name: '深海寻宝', about: '潜到海底，绕过珊瑚找答案', unit: '层', move: 'throw', light: '#8ff0ff', foes: ['鼓气河豚', '提灯鮟鱇', '茶壶寄居蟹', '独眼章鱼', '漏电鳗', '吐舌蚌'], bosses: ['深渊巨怪', '驮庙老龟'] },
	{ id: 'academy', name: '魔法学院', about: '半夜的图书馆，念咒从天上砸', unit: '课', move: 'call', light: '#c9a6ff', foes: ['咬人课本', '墨水幽灵', '十万个为什么', '臭脸蜡烛', '歪镜猫头鹰', '沸腾坩埚'], bosses: ['锁链巨典', '水晶棋后'] },
	{ id: 'cyber', name: '霓虹都市', about: '雨夜街头，一束激光打过去', unit: '区', move: 'ray', light: '#4df3ff', foes: ['红眼哨兵', '乱码病毒', '带刀扫地机', '弹窗幽灵', '插头机械鼠', '暴走贩卖机'], bosses: ['防火墙巨像', '霓虹机械蛇'] },
	{ id: 'yokai', name: '百鬼夜行', about: '灯笼街上的妖怪，拔刀就是一闪', unit: '夜', move: 'cut', light: '#ffb3c9', foes: ['独脚伞妖', '长舌灯笼', '叶子狸猫', '狐面鬼火', '黄瓜河童', '怒目达摩'], bosses: ['赤鬼', '九尾金狐'] },
	{ id: 'toon', name: '纸片童话', about: '剪纸和蜡笔搭的绘本，道具从天上掉', unit: '页', move: 'call', light: '#ffd84d', foes: ['墨渍怪', '废纸团子', '断头蜡笔兵', '橡皮大嘴', '打结毛线', '胶水史莱姆'], bosses: ['折纸巨龙', '剪刀蟹王'] }
];
const byId = new Map(styles.map((s) => [s.id, s]));
export const styleOf = (id: unknown): BattleStyle => byId.get(id as StyleId) ?? styles[0];

/** Everything in HaloWebUI that works for a while, and the world it starts with. */
export type Module = 'task' | 'chat' | 'answer' | 'discuss' | 'image' | 'video' | 'team' | 'auto' | 'cron' | 'link' | 'files';
export const modules: Array<{ id: Module; name: string; style: StyleId; /** where it is */ href: string }> = [
	{ id: 'task', name: '后台任务', style: 'space', href: '/' },
	{ id: 'chat', name: '普通对话', style: 'academy', href: '/' },
	{ id: 'answer', name: '精答', style: 'deep', href: '/answer' },
	{ id: 'discuss', name: '讨论台', style: 'yokai', href: '/discuss' },
	{ id: 'image', name: '生图', style: 'toon', href: '/workspace/images' },
	{ id: 'video', name: '视频', style: 'cyber', href: '/workspace/videos' },
	{ id: 'team', name: '协作台', style: 'quest', href: '/teams' },
	{ id: 'auto', name: '自动分流', style: 'pixel', href: '/auto' },
	{ id: 'cron', name: '定时任务', style: 'cyber', href: '/workspace/schedules' },
	{ id: 'link', name: '链接速看', style: 'deep', href: '/workspace/links' },
	{ id: 'files', name: '知识库', style: 'academy', href: '/workspace/knowledge' }
];
const startOf = new Map(modules.map((m) => [m.id, m.style]));
export const styleKey = (module: Module) => `st.${module}`;
export const styleFor = (s: OrbitSave, module: Module): BattleStyle => {
	const chosen = s.pref[styleKey(module)];
	return styleOf(byId.has(chosen as StyleId) ? chosen : startOf.get(module));
};
export const nextStyle = (now: StyleId): StyleId => styles[(styles.findIndex((s) => s.id === now) + 1) % styles.length].id;

const kindOf = (foe: Foe) => (foe.boss ? 'boss' : 'foe');
const placeOf = (foe: Foe) => Number(foe.art.split('-').pop()) || 0;
/** One of 星海's as the one that stands there in another world. */
export function foeIn(style: BattleStyle, foe: Foe): Foe {
	if (style.id === 'space') return foe;
	const names = foe.boss ? style.bosses : style.foes;
	const i = placeOf(foe) % names.length;
	return { art: `${kindOf(foe)}-${style.id}-${i}`, name: names[i], boss: foe.boss };
}
/** How 图鉴 counts it: foe.<style>.<f|b><n> */
export const foeKey = (style: BattleStyle, foe: Foe) => `foe.${style.id}.${foe.boss ? 'b' : 'f'}${placeOf(foe)}`;
export const dexOf = (style: BattleStyle) =>
	[...style.foes.map((name, i) => ({ name, i, boss: false })), ...style.bosses.map((name, i) => ({ name, i, boss: true }))].map(({ name, i, boss }) => {
		const art = `${boss ? 'boss' : 'foe'}-${style.id === 'space' ? '' : `${style.id}-`}${i}`;
		return { name, boss, art, key: `foe.${style.id}.${boss ? 'b' : 'f'}${i}` };
	});

const say = (style: BattleStyle, text: string) => text.replace(/^(第 \d+(?: \/ \d+)?) 关/, `$1 ${style.unit}`);
export function dress(view: FightView, style: BattleStyle): FightView {
	if (style.id === 'space') return { ...view, style };
	const foe = foeIn(style, view.foe);
	return { ...view, style, foe, title: say(style, view.title.replace(view.foe.name, foe.name)) };
}

const THING: Record<BeatKind, string> = { scout: 'scout', forge: 'forge', test: 'test', ship: 'ship', web: 'web', other: 'other' };
/** what is thrown there for a kind of step; the chest and the shield that go with it */
export const thingIn = (style: BattleStyle, kind: BeatKind | 'chest' | 'shield', space: string) => (style.id === 'space' ? space : `it-${style.id}-${THING[kind as BeatKind] ?? kind}`);
export const dressBlow = (blow: Blow, style: BattleStyle): Blow => ({
	...blow,
	icon: thingIn(style, blow.kind, blow.icon),
	before: dress(blow.before, style),
	view: dress(blow.view, style),
	fell: blow.fell && say(style, blow.fell)
});
