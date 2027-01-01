/** 成就墙: medals for what was really done, anywhere in HaloWebUI, and a few for the games. Most have
 * four steps; some say nothing but a hint until they are won. Pictures: static/port/feat-<id>.webp */
import type { OrbitSave, OrbitTotals } from '$lib/apis/hermes';
import { species } from './fishing-data';
import type { Deeds } from './deeds';
import { atMost, earn, num, own } from './save';
import { STAMP_KINDS } from './stamps';
import { weeksTaken } from './weeks';

export interface FeatFacts {
	deeds: Deeds;
	totals: Partial<OrbitTotals>;
	save: OrbitSave;
	stamps: number;
	portLevel: number;
}
export interface Feat {
	id: string;
	name: string;
	/** what is counted; of a secret one, only a hint */
	about: string;
	unit: string;
	steps: number[];
	value: (f: FeatFacts) => number;
	/** needs background tasks, which only an admin has */
	crew?: true;
	secret?: true;
	/** its picture, when it is one of the port's own things */
	art?: string;
}

export const TIERS = ['铜', '银', '金', '彩'];
const STEP_COINS = [30, 80, 250, 800];
const SECRET_COINS = 150;

const sumOf = (s: OrbitSave, prefix: string) => Object.entries(s.n).reduce((sum, [key, n]) => sum + (key.startsWith(prefix) ? n : 0), 0);
export const artOf = (feat: Feat) => feat.art ?? `feat-${feat.id}`;
const has = (s: OrbitSave, prefix: string) => s.own.some((id) => id.startsWith(prefix));
const once = (yes: boolean) => (yes ? 1 : 0);

export const feats: Feat[] = [
	{ id: 'voyage', name: '满载而归', about: '后台任务做完', unit: '件', steps: [100, 500, 1000, 3000], value: (f) => f.deeds.total, crew: true },
	{ id: 'claude', name: '大副的书架', about: 'Claude 做完的任务', unit: '件', steps: [50, 200, 500, 1500], value: (f) => f.deeds.tasks[0], crew: true },
	{ id: 'codex', name: '机械师工具箱', about: 'Codex 做完的任务', unit: '件', steps: [50, 150, 400, 1000], value: (f) => f.deeds.tasks[1], crew: true },
	{ id: 'agy', name: '探险家的罗盘', about: 'AGY 做完的任务', unit: '件', steps: [50, 150, 400, 1000], value: (f) => f.deeds.tasks[2], crew: true },
	{ id: 'trio', name: '三星同辉', about: '三位队友同一天都交了报告', unit: '天', steps: [5, 30, 90, 200], value: (f) => f.deeds.trio, crew: true },
	{ id: 'day', name: '连轴转', about: '一天里做完的任务', unit: '件', steps: [10, 30, 60, 100], value: (f) => f.deeds.day, crew: true },
	{ id: 'streak', name: '不熄的火', about: '连续每天都有任务做完', unit: '天', steps: [7, 30, 60, 100], value: (f) => f.deeds.row, crew: true },
	{ id: 'week', name: '丰收周', about: '一周里做完的任务', unit: '件', steps: [50, 150, 250, 400], value: (f) => f.deeds.week, crew: true },
	{ id: 'long', name: '望远', about: '最久的一趟', unit: '分钟', steps: [30, 60, 120, 180], value: (f) => f.deeds.longest, crew: true },
	{ id: 'deep', name: '深挖', about: '一趟里做的动作', unit: '个', steps: [100, 200, 400, 800], value: (f) => f.deeds.work, crew: true },
	{ id: 'chat', name: '话匣子', about: '开过的对话', unit: '场', steps: [100, 1000, 2000, 5000], value: (f) => f.totals.chats ?? 0 },
	{ id: 'days', name: '老朋友', about: '来聊过的日子', unit: '天', steps: [30, 100, 200, 365], value: (f) => f.totals.days ?? 0 },
	{ id: 'paint', name: '小画家', about: '图库里的图', unit: '张', steps: [30, 100, 300, 1000], value: (f) => f.totals.pictures ?? 0 },
	{ id: 'album', name: '集卡人', about: '图库画册领过的整页', unit: '页', steps: [3, 15, 40, 100], value: (f) => sumOf(f.save, 'al.') },
	{ id: 'ask', name: '问得好', about: '用精答问过', unit: '次', steps: [10, 50, 150, 400], value: (f) => f.totals.asks ?? 0 },
	{ id: 'debate', name: '圆桌主持', about: '开过的讨论', unit: '场', steps: [5, 30, 100, 250], value: (f) => f.totals.discussions ?? 0 },
	{ id: 'team', name: '严丝合缝', about: '做完的协作', unit: '次', steps: [5, 30, 100, 200], value: (f) => f.totals.teams ?? 0 },
	{ id: 'file', name: '资料柜', about: '传过的文件', unit: '份', steps: [50, 500, 1500, 4000], value: (f) => f.totals.files ?? 0 },
	{ id: 'film', name: '开机', about: '做过的视频', unit: '条', steps: [1, 10, 30, 100], value: (f) => f.totals.films ?? 0 },
	{ id: 'auto', name: '交给你了', about: '让自动模式挑去处', unit: '次', steps: [10, 50, 200, 500], value: (f) => f.totals.autos ?? 0 },
	{ id: 'blind', name: '只看作品', about: '蒙着名字挑过', unit: '次', steps: [5, 30, 100, 300], value: (f) => num(f.save, 'perk.blind'), art: 'icon-mirror' },
	{ id: 'hunt', name: '火眼金睛', about: '和自动审片一起找到的问题', unit: '处', steps: [5, 30, 100, 300], value: (f) => num(f.save, 'hunt.hit'), art: 'bld-scope-0' },
	{ id: 'check', name: '刨根问底', about: '抽查过出处的精答', unit: '份', steps: [3, 20, 60, 200], value: (f) => num(f.save, 'perk.check'), art: 'icon-paper' },
	{ id: 'card', name: '边听边举牌', about: '举过牌又回看完的讨论', unit: '场', steps: [3, 15, 50, 150], value: (f) => num(f.save, 'perk.card'), art: 'icon-hand' },
	{ id: 'bet', name: '料事如神', about: '押中会被打回的那一关', unit: '次', steps: [1, 5, 20, 60], value: (f) => num(f.save, 'bet.hit'), art: 'icon-ticket' },
	{ id: 'stamps', name: '集邮家', about: '集到的邮票款式', unit: '款', steps: [6, 15, 30, STAMP_KINDS], value: (f) => f.stamps, crew: true },
	{ id: 'podium', name: '颁奖嘉宾', about: '出席每周颁奖', unit: '次', steps: [1, 4, 12, 52], value: (f) => weeksTaken(f.save), crew: true },
	{ id: 'port', name: '灯塔看守', about: '星港建筑等级加起来', unit: '级', steps: [3, 12, 32, 66], value: (f) => f.portLevel },
	{ id: 'angler', name: '钓鱼佬', about: '钓到过的鱼', unit: '种', steps: [8, 16, 26, species.length], value: (f) => species.filter((s) => num(f.save, `fish.${s.id}`) > 0).length },
	{ id: 'rich', name: '小金库', about: '挣过的星币', unit: '枚', steps: [1000, 5000, 20000, 80000], value: (f) => Math.floor(num(f.save, 'coin.in')) },
	{ id: 'daily', name: '三颗糖', about: '今日三件事全做完', unit: '天', steps: [1, 7, 30, 100], value: (f) => num(f.save, 'mission.days') },
	{ id: 'owl', name: '守夜人', about: '夜最深的时候，灯还亮着', unit: '', steps: [1], value: (f) => once(f.deeds.owl), crew: true, secret: true },
	{ id: 'dawn', name: '头班船', about: '比太阳早一点', unit: '', steps: [1], value: (f) => once(f.deeds.dawn), crew: true, secret: true },
	{ id: 'midnight', name: '零点的钟', about: '昨天和今天的缝里', unit: '', steps: [1], value: (f) => once(f.deeds.midnight), crew: true, secret: true },
	{ id: 'triple', name: '三连放', about: '三个人，一个小时', unit: '', steps: [1], value: (f) => once(f.deeds.triple), crew: true, secret: true },
	{ id: 'weekend', name: '假装在度假', about: '周末也没闲着', unit: '', steps: [1], value: (f) => once(f.deeds.weekend >= 20), crew: true, secret: true },
	{ id: 'lantern', name: '开年第一船', about: '一年只有一天', unit: '', steps: [1], value: (f) => once(f.deeds.newyear), crew: true, secret: true },
	{ id: 'cake', name: '半岁蛋糕', about: '从第一句话算起', unit: '', steps: [1], value: (f) => once((f.totals.age ?? 0) >= 182), secret: true },
	{ id: 'lucky', name: '闪光时刻', about: '水里有东西在发光', unit: '', steps: [1], value: (f) => once(Object.keys(f.save.n).some((key) => key.startsWith('shiny.'))), secret: true },
	{ id: 'paw', name: '有人陪了', about: '它会坐在飞船上', unit: '', steps: [1], value: (f) => once(has(f.save, 'w.pet-')), secret: true },
	{ id: 'moved', name: '听进去了', about: '另一边也有道理', unit: '', steps: [1], value: (f) => once(num(f.save, 'side.moved') > 0), secret: true, art: 'icon-orb' },
	{ id: 'rainbow', name: '瓶中彩虹', about: '摘下一枚彩色的奖章', unit: '', steps: [1], value: (f) => once(Object.keys(f.save.lo).some((key) => /^ft\..*\.3$/.test(key))), secret: true }
];

const markOf = (feat: Feat, step: number) => `ft.${feat.id}.${step}`;
export const coinsFor = (feat: Feat, step: number) => (feat.secret ? SECRET_COINS : STEP_COINS[step]);
/** How its rim looks: a secret one is golden at once. */
export const tierOf = (feat: Feat, step: number) => (feat.secret ? 2 : step);

export interface FeatRow {
	feat: Feat;
	value: number;
	/** how many steps are won; what was won once stays won */
	won: number;
	/** when the last of them was, seconds */
	at: number;
	/** steps whose coins were not fetched */
	waiting: number[];
}
/** `crew`: whether this account has background tasks. */
export function featRows(facts: FeatFacts, crew: boolean): FeatRow[] {
	return feats
		.filter((feat) => crew || !feat.crew)
		.map((feat) => {
			const value = feat.value(facts);
			const marked = feat.steps.filter((_, i) => facts.save.lo[markOf(feat, i)]).length;
			const won = Math.max(marked, feat.steps.filter((need) => value >= need).length);
			const waiting = feat.steps.map((_, i) => i).filter((i) => i < won && !facts.save.own.includes(markOf(feat, i)));
			return { feat, value, won, at: won ? (facts.save.lo[markOf(feat, won - 1)] ?? 0) : 0, waiting };
		});
}

export interface FeatNews {
	feat: Feat;
	step: number;
}
/** Steps won that nobody wrote down yet: to be told. */
export const freshFeats = (s: OrbitSave, rows: readonly FeatRow[]): FeatNews[] =>
	rows.flatMap(({ feat, won }) => feat.steps.slice(0, won).flatMap((_, step) => (s.lo[markOf(feat, step)] ? [] : [{ feat, step }])));
/** To be used inside `change`. */
export function noteFeats(s: OrbitSave, news: readonly FeatNews[], now = Date.now() / 1000) {
	for (const { feat, step } of news) atMost(s, markOf(feat, step), Math.floor(now));
}
/** To be used inside `change`: the coins of these medals, each step once. */
export function takeFeats(s: OrbitSave, rows: readonly FeatRow[]): number {
	let coins = 0;
	for (const { feat, waiting } of rows) {
		for (const step of waiting) {
			if (s.own.includes(markOf(feat, step))) continue;
			own(s, markOf(feat, step));
			atMost(s, markOf(feat, step), Math.floor(Date.now() / 1000));
			coins += coinsFor(feat, step);
		}
	}
	earn(s, coins);
	return coins;
}
export const waitingCoins = (rows: readonly FeatRow[]) => rows.reduce((sum, { feat, waiting }) => sum + waiting.reduce((n, step) => n + coinsFor(feat, step), 0), 0);
