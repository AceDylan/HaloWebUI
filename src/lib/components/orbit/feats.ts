/** 成就墙: medals for what was really done, anywhere in HaloWebUI, and for the games. Most have
 * four to six steps; some say nothing but a hint until they are won. Pictures: static/port/feat-<id>.webp */
import type { OrbitSave, OrbitTotals } from '$lib/apis/hermes';
import { captainLevel } from './mastery';
import { cards as deckCards, relics } from './deck-data';
import { dishes, masteryOf } from './diner-data';
import { fishStars, KNOWN, species } from './fishing-data';
import type { Deeds } from './deeds';
import { fighters, gateStars, grownOf } from './gate-data';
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

export const TIERS = ['铜', '银', '金', '彩', '星辰', '传说'];
const STEP_COINS = [30, 80, 250, 800, 2000, 5000];
const SECRET_COINS = 150;

const sumOf = (s: OrbitSave, prefix: string) => Object.entries(s.n).reduce((sum, [key, n]) => sum + (key.startsWith(prefix) ? n : 0), 0);
export const artOf = (feat: Feat) => feat.art ?? `feat-${feat.id}`;
const has = (s: OrbitSave, prefix: string) => s.own.some((id) => id.startsWith(prefix));
const once = (yes: boolean) => (yes ? 1 : 0);
const kindsOf = (s: OrbitSave, prefix: string) => Object.keys(s.n).filter((key) => key.startsWith(prefix) && s.n[key] > 0).length;

export const feats: Feat[] = [
	{ id: 'voyage', name: '满载而归', about: '后台任务做完', unit: '件', steps: [100, 500, 1000, 3000, 10000, 30000], value: (f) => f.deeds.total, crew: true },
	{ id: 'claude', name: '大副的书架', about: 'Claude 做完的任务', unit: '件', steps: [50, 200, 500, 1500, 5000, 15000], value: (f) => f.deeds.tasks[0], crew: true },
	{ id: 'codex', name: '机械师工具箱', about: 'Codex 做完的任务', unit: '件', steps: [50, 150, 400, 1000, 3000, 10000], value: (f) => f.deeds.tasks[1], crew: true },
	{ id: 'agy', name: '探险家的罗盘', about: 'AGY 做完的任务', unit: '件', steps: [50, 150, 400, 1000, 3000, 10000], value: (f) => f.deeds.tasks[2], crew: true },
	{ id: 'trio', name: '三星同辉', about: '三位队友同一天都交了报告', unit: '天', steps: [5, 30, 90, 200, 365, 1000], value: (f) => f.deeds.trio, crew: true },
	{ id: 'day', name: '连轴转', about: '一天里做完的任务', unit: '件', steps: [10, 30, 60, 100, 150, 250], value: (f) => f.deeds.day, crew: true },
	{ id: 'streak', name: '不熄的火', about: '连续每天都有任务做完', unit: '天', steps: [7, 30, 60, 100, 200, 365], value: (f) => f.deeds.row, crew: true },
	{ id: 'week', name: '丰收周', about: '一周里做完的任务', unit: '件', steps: [50, 150, 250, 400, 600, 1000], value: (f) => f.deeds.week, crew: true },
	{ id: 'long', name: '望远', about: '最久的一趟', unit: '分钟', steps: [30, 60, 120, 180], value: (f) => f.deeds.longest, crew: true },
	{ id: 'deep', name: '深挖', about: '一趟里做的动作', unit: '个', steps: [100, 200, 400, 800], value: (f) => f.deeds.work, crew: true },
	{ id: 'chat', name: '话匣子', about: '开过的对话', unit: '场', steps: [100, 1000, 2000, 5000, 15000, 50000], value: (f) => f.totals.chats ?? 0 },
	{ id: 'days', name: '老朋友', about: '来聊过的日子', unit: '天', steps: [30, 100, 200, 365, 730, 1500], value: (f) => f.totals.days ?? 0 },
	{ id: 'paint', name: '小画家', about: '图库里的图', unit: '张', steps: [30, 100, 300, 1000, 3000, 10000], value: (f) => f.totals.pictures ?? 0 },
	{ id: 'album', name: '集卡人', about: '图库画册领过的整页', unit: '页', steps: [3, 15, 40, 100], value: (f) => sumOf(f.save, 'al.') },
	{ id: 'ask', name: '问得好', about: '用精答问过', unit: '次', steps: [10, 50, 150, 400, 1200, 4000], value: (f) => f.totals.asks ?? 0 },
	{ id: 'debate', name: '圆桌主持', about: '开过的讨论', unit: '场', steps: [5, 30, 100, 250, 600, 2000], value: (f) => f.totals.discussions ?? 0 },
	{ id: 'team', name: '严丝合缝', about: '做完的协作', unit: '次', steps: [5, 30, 100, 200, 600, 2000], value: (f) => f.totals.teams ?? 0 },
	{ id: 'file', name: '资料柜', about: '传过的文件', unit: '份', steps: [50, 500, 1500, 4000, 12000, 40000], value: (f) => f.totals.files ?? 0 },
	{ id: 'film', name: '开机', about: '做过的视频', unit: '条', steps: [1, 10, 30, 100, 300, 1000], value: (f) => f.totals.films ?? 0 },
	{ id: 'auto', name: '交给你了', about: '让自动模式挑去处', unit: '次', steps: [10, 50, 200, 500, 2000, 8000], value: (f) => f.totals.autos ?? 0 },
	{ id: 'blind', name: '只看作品', about: '蒙着名字挑过', unit: '次', steps: [5, 30, 100, 300, 1000, 3000], value: (f) => num(f.save, 'perk.blind'), art: 'icon-mirror' },
	{ id: 'hunt', name: '火眼金睛', about: '和自动审片一起找到的问题', unit: '处', steps: [5, 30, 100, 300, 1000, 3000], value: (f) => num(f.save, 'hunt.hit'), art: 'bld-scope-0' },
	{ id: 'check', name: '刨根问底', about: '抽查过出处的精答', unit: '份', steps: [3, 20, 60, 200, 600, 2000], value: (f) => num(f.save, 'perk.check'), art: 'icon-paper' },
	{ id: 'card', name: '边听边举牌', about: '举过牌又回看完的讨论', unit: '场', steps: [3, 15, 50, 150, 500, 1500], value: (f) => num(f.save, 'perk.card'), art: 'icon-hand' },
	{ id: 'bet', name: '料事如神', about: '押中会被打回的那一关', unit: '次', steps: [1, 5, 20, 60, 200, 600], value: (f) => num(f.save, 'bet.hit'), art: 'icon-ticket' },
	{ id: 'errand', name: '顺手的事', about: '玩的间歇办成的真事', unit: '件', steps: [5, 30, 100, 300, 1000, 3000], value: (f) => num(f.save, 'perk.errand'), art: 'icon-ticket' },
	{ id: 'stamps', name: '集邮家', about: '集到的邮票款式', unit: '款', steps: [6, 15, 30, STAMP_KINDS], value: (f) => f.stamps, crew: true },
	{ id: 'podium', name: '颁奖嘉宾', about: '出席每周颁奖', unit: '次', steps: [1, 4, 12, 52], value: (f) => weeksTaken(f.save), crew: true },
	{ id: 'port', name: '灯塔看守', about: '星港建筑等级加起来', unit: '级', steps: [3, 12, 32, 66, 120, 200], value: (f) => f.portLevel },
	{ id: 'angler', name: '钓鱼佬', about: '钓到过的鱼', unit: '种', steps: [8, 16, 26, 36, 54, species.length], value: (f) => species.filter((s) => num(f.save, `fish.${s.id}`) > 0).length },
	{ id: 'rich', name: '小金库', about: '挣过的星币', unit: '枚', steps: [1000, 5000, 20000, 80000, 400000, 2000000], value: (f) => Math.floor(num(f.save, 'coin.in')) },
	{ id: 'daily', name: '三颗糖', about: '今日三件事全做完', unit: '天', steps: [1, 7, 30, 100, 200, 365], value: (f) => num(f.save, 'mission.days') },
	// the games: long roads, for who stays
	{ id: 'captain', name: '星辰大海', about: '舰长手册的总等级', unit: '级', steps: [30, 100, 250, 450, 700, 1000], value: (f) => captainLevel(f.save), art: 'icon-hat' },
	{ id: 'climb', name: '一层一层来', about: '星牌秘境走过的层', unit: '层', steps: [30, 150, 600, 2000, 6000, 15000], value: (f) => num(f.save, 'dk.floors'), art: 'cardroom' },
	{ id: 'summit', name: '走到最上面', about: '打通星牌秘境', unit: '次', steps: [1, 5, 20, 60, 150, 400], value: (f) => num(f.save, 'dk.won'), art: 'rl-phoenix' },
	{ id: 'heat', name: '越险越想去', about: '通关过的最高危险', unit: '级', steps: [1, 4, 8, 12, 16, 20], value: (f) => num(f.save, 'dk.heat'), art: 'rl-sun' },
	{ id: 'handy', name: '牌都摸过', about: '打出过的牌', unit: '种', steps: [20, 45, 70, deckCards.filter((c) => c.kind !== 'curse').length], value: (f) => kindsOf(f.save, 'dk.c.'), art: 'dk-c-open' },
	{ id: 'relics', name: '口袋叮当响', about: '带着走过的宝物', unit: '种', steps: [6, 15, 25, relics.length], value: (f) => kindsOf(f.save, 'dk.r.'), art: 'rl-jar' },
	{ id: 'blow', name: '就这一下', about: '秘境里最狠的一击', unit: '点', steps: [25, 60, 120, 250, 500, 999], value: (f) => num(f.save, 'dk.blow'), art: 'dk-x-wrench' },
	{ id: 'catch', name: '风雨无阻', about: '钓上来的鱼', unit: '条', steps: [50, 300, 1500, 5000, 15000, 40000], value: (f) => sumOf(f.save, 'fish.') - num(f.save, 'fish.combo'), art: 'icon-rod' },
	{ id: 'familiar', name: '老相识', about: '图鉴里的鱼涨到的星', unit: '颗', steps: [40, 90, 160, 230, 300, species.length * KNOWN.length], value: (f) => fishStars(f.save), art: 'fish-oarfish' },
	{ id: 'glitter', name: '水里的星星', about: '钓到过闪光的鱼', unit: '种', steps: [2, 6, 15, 30, 50, species.length], value: (f) => kindsOf(f.save, 'shiny.'), art: 'icon-worm' },
	{ id: 'host', name: '座无虚席', about: '餐厅招待过的客人', unit: '位', steps: [200, 1000, 5000, 20000, 60000, 150000], value: (f) => num(f.save, 'dn.served'), art: 'kit-waiter' },
	{ id: 'chef', name: '招牌菜', about: '练到 10 级以上的菜', unit: '道', steps: [1, 6, 12, 20, dishes.length], value: (f) => dishes.filter((d) => masteryOf(num(f.save, `cook.${d.id}`)) >= 10).length, art: 'kit-chef' },
	{ id: 'market', name: '夜市之王', about: '开到的夜市等级', unit: '级', steps: [1, 4, 8, 12, 16, 20], value: (f) => num(f.save, 'dn.rush'), art: 'kit-bar' },
	{ id: 'combo', name: '一口气上菜', about: '餐厅最长的连击', unit: '连', steps: [8, 15, 25, 40, 60], value: (f) => num(f.save, 'dn.combo'), art: 'kit-fry' },
	{ id: 'harvest', name: '满天烟花', about: '远征里击落的敌人', unit: '只', steps: [3000, 20000, 100000, 400000, 1500000, 5000000], value: (f) => num(f.save, 'fly.kills'), art: 'ship-1' },
	{ id: 'bosses', name: '首领克星', about: '远征里打赢的首领', unit: '个', steps: [5, 30, 120, 400, 1000, 3000], value: (f) => num(f.save, 'fly.bosses'), art: 'boss-0' },
	{ id: 'routes', name: '星图点亮', about: '远征拿到的星星', unit: '颗', steps: [9, 30, 60, 110, 160, 210], value: (f) => sumOf(f.save, 'star'), art: 'icon-star' },
	{ id: 'deepsky', name: '无尽深空', about: '无尽模式撑得最久', unit: '秒', steps: [180, 420, 720, 1080, 1500, 2100], value: (f) => num(f.save, 'endless.time'), art: 'icon-comet' },
	{ id: 'wall', name: '寸步不让', about: '塔防挡住的波数', unit: '波', steps: [30, 200, 1000, 4000, 12000, 30000], value: (f) => num(f.save, 'td.waves'), art: 'tower-cannon' },
	{ id: 'forts', name: '处处设防', about: '塔防守住的星星', unit: '颗', steps: [6, 18, 30, 60, 90, 120], value: (f) => sumOf(f.save, 'td.star'), art: 'tower-tesla' },
	{ id: 'bout', name: '擂台常客', about: '小队演武赢过的轮数', unit: '轮', steps: [20, 150, 800, 3000, 10000, 25000], value: (f) => num(f.save, 'sq.wins'), art: 'squad-1' },
	{ id: 'league', name: '打上去的', about: '小队演武打过的段位', unit: '段', steps: [1, 3, 5, 7, 9, 10], value: (f) => num(f.save, 'sq.rank'), art: 'icon-cup' },
	{ id: 'freight', name: '货通星海', about: '送出的货', unit: '船', steps: [50, 500, 3000, 12000, 40000, 100000], value: (f) => num(f.save, 'cargo.sent'), art: 'cargo-whale' },
	{ id: 'pipes', name: '条条通', about: '接通的航线关卡', unit: '关', steps: [5, 20, 40, 60], value: (f) => num(f.save, 'pipe.level'), art: 'cargo-station' },
	{ id: 'stack', name: '叠叠高手', about: '叠叠寻宝过的关', unit: '关', steps: [5, 20, 60, 150, 300, 500], value: (f) => num(f.save, 'stack.level'), art: 'icon-chest' },
	{ id: 'jigsaw', name: '严丝合缝的图', about: '拼好的图', unit: '幅', steps: [3, 15, 60, 200, 600], value: (f) => sumOf(f.save, 'jig.'), art: 'icon-album' },
	{ id: 'brew', name: '坩埚不凉', about: '炼过的灵感配方', unit: '张', steps: [5, 40, 200, 800, 2500], value: (f) => num(f.save, 'brew'), art: 'icon-cauldron' },
	{ id: 'gates', name: '破门而入', about: '星门讨伐拿到的星星', unit: '颗', steps: [6, 40, 144, 300, 500, 720], value: (f) => gateStars(f.save), art: 'gateway' },
	{ id: 'faults', name: '故障克星', about: '讨伐过的故障首领', unit: '只', steps: [1, 7, 30, 100, 250, 600], value: (f) => num(f.save, 'gt.faults'), art: 'boss-fault-down' },
	{ id: 'corridor', name: '走不到头', about: '无尽回廊到过的层', unit: '层', steps: [5, 15, 30, 50, 75, 100], value: (f) => num(f.save, 'gt.tower'), art: 'bld-scope-1' },
	{ id: 'coach', name: '带得出去', about: '伙伴的等级加起来', unit: '级', steps: [30, 100, 250, 500, 800, 1200], value: (f) => fighters.reduce((n, one) => n + (num(f.save, `gt.x.${one.id}`) ? grownOf(f.save, one.id).level : 0), 0), art: 'icon-drill' },
	{ id: 'roster', name: '点名册', about: '伙伴真干活攒下的出勤分', unit: '分', steps: [200, 2000, 10000, 40000, 120000, 400000], value: (f) => sumOf(f.save, 'gt.duty.'), crew: true, art: 'icon-ticket' },
	{ id: 'foes', name: '见一个打一个', about: '任务战斗里打倒的怪', unit: '只', steps: [100, 1000, 5000, 20000, 60000, 150000], value: (f) => sumOf(f.save, 'foe.'), art: 'boss-quest-0' },
	{ id: 'heart', name: '住在一起', about: '三位驾驶员的好感加起来', unit: '点', steps: [10, 50, 150, 400, 1000], value: (f) => sumOf(f.save, 'heart.'), art: 'icon-heart' },
	{ id: 'garden', name: '越住越像家', about: '买过的装饰', unit: '件', steps: [10, 40, 100, 200, 400], value: (f) => sumOf(f.save, 'deco.'), art: 'deco-wheel' },
	{ id: 'combo_yard', name: '街区规划师', about: '星港建设点亮的街区组合', unit: '组', steps: [1, 3, 6, 8], value: (f) => f.save.own.filter((id) => id.startsWith('combo.')).length, art: 'bld-dock-1' },
	{ id: 'secret_brew', name: '炼金秘方师', about: '炼金锅发现的隐藏组合', unit: '个', steps: [1, 5, 12, 24], value: (f) => f.save.own.filter((id) => id.startsWith('secret.')).length, art: 'icon-cauldron' },
	{ id: 'work_plays', name: '边干边玩达人', about: '干活时玩过的嵌入式玩法', unit: '次', steps: [5, 30, 120, 400], value: (f) => sumOf(f.save, 'perk.'), art: 'icon-blueprint' },
	{ id: 'wardrobe_col', name: '星港收藏家', about: '收集到的装扮单品', unit: '件', steps: [3, 8, 16, 28], value: (f) => f.save.own.filter((id) => id.startsWith('w.')).length, art: 'icon-mirror' },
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

/** Non-secret medals closest to unlocking their next tier (>= 40% progress and no unclaimed wait). */
export function almostFeatsOf(rows: readonly FeatRow[], limit = 3): Array<{ row: FeatRow; next: number; pct: number }> {
	return rows
		.filter((r) => !r.feat.secret && r.won < r.feat.steps.length && !r.waiting.length)
		.map((row) => {
			const next = row.feat.steps[row.won];
			const pct = next > 0 ? Math.min(99, Math.round((row.value / next) * 100)) : 0;
			return { row, next, pct };
		})
		.filter((item) => item.pct >= 40)
		.sort((a, b) => b.pct - a.pct || a.next - a.row.value - (b.next - b.row.value))
		.slice(0, limit);
}
