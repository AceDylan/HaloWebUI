/**
 * 互动: what the partners do with each thing that stands in 星港建设. Everything that can be built,
 * bought or grown has an entry here; `acts.test.ts` fails for one that has none. So whoever adds a
 * decoration, a house or a building also says: how one uses it, how many at once, what the thing
 * itself does meanwhile, and what is said. Pictures of the stances: static/port/pose-<hero>-<stance>.webp
 */
import type { SoundName } from './sfx';

/** `in`: inside, not to be seen */
export type Stance = 'stand' | 'sit' | 'crouch' | 'hands' | 'sleep' | 'cheer' | 'strike' | 'in';
/** what the thing does while it is used (and a little of it always) */
export type Motion = 'wheel' | 'swing' | 'sails' | 'round' | 'lift' | 'rock' | 'hop' | 'pulse';
export type Fx = 'notes' | 'petals' | 'drops' | 'steam' | 'stars' | 'sparks' | 'hearts' | 'bubbles' | 'zzz' | 'cards' | 'confetti' | 'crumbs' | 'snow' | 'waves' | 'fish' | 'bees' | 'light';

export interface Seat {
	/** where the feet are, in parts of the picture's width and height from its top left corner; left
	 * out: on the ground beside it, turned to it */
	at?: [number, number];
	/** how large one is there, 1 as on the road */
	k?: number;
	stance?: Stance;
	/** looks to the left */
	left?: boolean;
	/** drawn behind the picture */
	back?: boolean;
}
export interface Act {
	/** on the button: 「荡秋千」 */
	name: string;
	/** how long, in seconds */
	secs: number;
	stance: Stance;
	seats: Seat[];
	move?: Motion;
	fx?: Fx;
	sound?: SoundName;
	/** how much more it is liked at night (below 1: less) */
	night?: number;
	/** one walks through it */
	through?: boolean;
	says: string[];
}

/** so many places on the ground around it */
const around = (n: number, stance?: Stance): Seat[] => Array.from({ length: n }, () => (stance ? { stance } : {}));
/** a house one goes into */
const inside = (n: number): Seat[] => around(n, 'in');

export const acts: Record<string, Act> = {
	// ---- buildings of the deck ----
	dock: { name: '检修飞船', secs: 9, stance: 'hands', seats: around(3), fx: 'sparks', sound: 'snap', says: ['起落架没问题，随时能飞。', '这颗螺丝松了半圈，拧好了。', '船底那道划痕，是上次擦着流星回来的。'] },
	aqua: { name: '喂鱼', secs: 9, stance: 'crouch', seats: around(4), fx: 'fish', sound: 'splash', says: ['那条胖的又来抢食了。', '它们认得你的脚步声。', '隔着玻璃，它朝我吐泡泡。'] },
	diner: { name: '吃顿好的', secs: 11, stance: 'in', seats: [...inside(3), { stance: 'hands' }], fx: 'steam', sound: 'coin', says: ['今天的招牌菜一定要点。', '再来一碗！', '香味把半条街的人都叫来了。'] },
	guard: { name: '打靶练习', secs: 8, stance: 'strike', seats: around(2), fx: 'light', sound: 'zap', says: ['十发全中。', '虫群敢来，我就敢打。', '炮塔的准星校好了。'] },
	forge: { name: '炼合金', secs: 10, stance: 'hands', seats: around(3), fx: 'sparks', sound: 'hit', says: ['火候到了，出炉！', '真任务带回来的料，成色就是好。', '离远点，火星会跳。'] },
	yard: { name: '打一局牌', secs: 11, stance: 'in', seats: [...inside(3), { stance: 'cheer' }], fx: 'cards', sound: 'snap', says: ['我这手牌，你猜。', '最后一张，赢了！', '刚才那步算你让我的。'] },
	dorm: { name: '回屋睡一觉', secs: 14, stance: 'in', seats: inside(4), fx: 'zzz', night: 5, says: ['十分钟后叫我。', '枕头被谁换成了星星形状的？', '晚安，灯给我留一盏。'] },
	scope: { name: '看星星', secs: 11, stance: 'hands', seats: around(3), fx: 'stars', sound: 'gem', night: 4, says: ['那颗会眨眼，真的。', '今晚能看见环。', '我认领了一颗，写的是你的名字。'] },
	cargo: { name: '搬货装船', secs: 9, stance: 'hands', seats: around(3), fx: 'light', sound: 'snap', says: ['这一箱写着「轻拿轻放」，很沉。', '定时的那班船，准点发。', '装满了，拉绳！'] },
	arena: { name: '切磋一场', secs: 9, stance: 'strike', seats: [{}, {}, { stance: 'cheer' }], fx: 'sparks', sound: 'hit', says: ['再来一局，刚才没站稳。', '点到为止啊！', '这招是跟你学的。'] },
	lab: { name: '调一瓶灵感', secs: 10, stance: 'hands', seats: around(3), fx: 'bubbles', sound: 'cast', says: ['加一滴月光试试。', '冒泡了，这是好兆头。', '配方我记在袖子上了。'] },

	// ---- houses of the city ----
	'city-tower': { name: '看指挥大屏', secs: 10, stance: 'hands', seats: around(4), fx: 'light', sound: 'gem', says: ['HaloWebUI 又长高了一截。', '大屏上这条线，是你今天走出来的。', '各就各位，信号良好。'] },
	'city-library': { name: '进去读书', secs: 13, stance: 'in', seats: inside(4), fx: 'stars', says: ['上次夹书签的那页还在。', '你写过的笔记，这里都有。', '小声点，有人在背单词。'] },
	'city-power': { name: '巡检能源核心', secs: 9, stance: 'hands', seats: around(3), fx: 'light', sound: 'zap', says: ['网关这会儿很稳。', '水晶亮一下，就是一次调用。', '别摸，会麻。'] },
	'city-plaza': { name: '在广场跳舞', secs: 10, stance: 'cheer', seats: around(5), fx: 'notes', sound: 'match', says: ['踩着拍子，一、二、三！', '钟一响，大家就都来了。', '你也来呀！'] },
	'city-studio': { name: '拍张照', secs: 8, stance: 'cheer', seats: [{}, {}, {}], fx: 'light', sound: 'snap', says: ['三、二、一，茄子！', '这张要洗出来贴墙上。', '左边脸比较上镜。'] },
	'city-port': { name: '卸货', secs: 9, stance: 'hands', seats: around(4), fx: 'drops', sound: 'splash', says: ['吊臂往左一点，停！', '海风里有股新地方的味道。', '这船是从很远的项目来的。'] },
	'city-radar': { name: '听星空电台', secs: 10, stance: 'hands', seats: around(3), fx: 'waves', sound: 'gem', night: 1.6, says: ['每台机器都在说「一切正常」。', '嘘，有信号。', '转到这个角度最清楚。'] },
	'city-lab': { name: '跟机器人做实验', secs: 10, stance: 'hands', seats: around(3), fx: 'bubbles', sound: 'cast', says: ['Hermes 说这个能跑通。', '齿轮要这样咬合，看。', '实验记录第一百二十七次。'] },

	// ---- decorations ----
	tulip: { name: '浇花', secs: 6, stance: 'crouch', seats: around(2), fx: 'drops', says: ['昨天还是花苞呢。', '喝饱水，快快长。', '这朵朝着你开。'] },
	tree: { name: '在树下乘凉', secs: 8, stance: 'sit', seats: around(2), fx: 'petals', says: ['罩子里的小树，四季都是绿的。', '听，叶子在说话。', '靠一会儿，就一会儿。'] },
	crates: { name: '坐在箱子上歇脚', secs: 8, stance: 'sit', seats: [{ at: [0.5, 0.62], k: 0.72 }, { stance: 'hands' }], move: 'hop', fx: 'crumbs', says: ['箱子里是什么？我也不知道。', '坐得高，看得远。', '数了数，少了一箱。'] },
	lamp: { name: '擦亮路灯', secs: 6, stance: 'hands', seats: around(1), move: 'pulse', fx: 'light', sound: 'gem', night: 1.8, says: ['好了，这一段不黑了。', '灯罩里进了颗小星星。', '给晚归的人留一盏。'] },
	bench: { name: '坐着聊天', secs: 12, stance: 'sit', seats: [{ at: [0.33, 0.9], k: 0.88 }, { at: [0.68, 0.92], k: 0.88, left: true }], fx: 'hearts', says: ['猫占了中间，我们往两边坐。', '今天风是甜的。', '坐着不说话，也挺好。'] },
	sakura: { name: '赏樱', secs: 9, stance: 'sit', seats: [{}, {}, { stance: 'cheer' }], fx: 'petals', says: ['接住一瓣，能许个小愿。', '落在你头上了，别动。', '花季每天都有，因为你种了它。'] },
	dish: { name: '收外星信号', secs: 7, stance: 'hands', seats: around(2), move: 'pulse', fx: 'waves', sound: 'zap', says: ['滋滋……有人在唱歌。', '它们问：你们吃了吗？', '信号满格。'] },
	fountain: { name: '许愿', secs: 8, stance: 'hands', seats: around(3), fx: 'drops', sound: 'splash', says: ['丢一枚星币，愿望要小声说。', '水花溅到鼻尖了。', '愿你今天的任务一次就过。'] },
	crystal: { name: '摸摸水晶', secs: 6, stance: 'crouch', seats: around(2), move: 'pulse', fx: 'stars', sound: 'gem', night: 1.5, says: ['凉凉的，里面有光在走。', '它认得谁常来。', '据说摸了会有灵感。'] },
	snack: { name: '买小吃', secs: 8, stance: 'hands', seats: around(3), fx: 'steam', sound: 'coin', says: ['要两份，一份给你。', '排队排队，一个一个来。', '这个酱是老板自己调的。'] },
	holo: { name: '转星球', secs: 7, stance: 'hands', seats: around(2), move: 'hop', fx: 'light', sound: 'gem', says: ['手一拨，就转到了夜的那半边。', '我们在这儿，小小一点。', '那片海还没有名字。'] },
	robot: { name: '跟机器人击掌', secs: 6, stance: 'cheer', seats: around(2), move: 'hop', fx: 'sparks', sound: 'match', says: ['它说：「垃圾已清，心情良好。」', '击掌！', '它绕着我转了一圈。'] },
	arch: { name: '从拱门下走过', secs: 5, stance: 'cheer', seats: [{ at: [0.5, 1], k: 0.9 }], fx: 'petals', through: true, says: ['走过去，就换一种心情。', '颜色落了一身。', '像是开场的样子。'] },
	balloon: { name: '坐热气球', secs: 14, stance: 'stand', seats: [{ at: [0.5, 0.82], k: 0.5, back: true }], move: 'lift', fx: 'stars', sound: 'cast', says: ['升起来了！城区好小一片。', '风往东，正好。', '我看见你的房间亮着灯。'] },
	star: { name: '跟雕像合影', secs: 6, stance: 'cheer', seats: around(3), fx: 'stars', sound: 'snap', says: ['学它的姿势，来！', '摸过的人，第二天代码不报错。', '金光闪闪的，晃眼。'] },
	wheel: { name: '坐摩天轮', secs: 16, stance: 'sit', seats: [{}, {}, {}, {}], move: 'wheel', fx: 'hearts', sound: 'match', night: 1.5, says: ['到最高点了，快看！', '这一格会晃，好玩。', '从上面看，你摆的路像一个字。'] },
	lantern: { name: '提灯笼', secs: 7, stance: 'hands', seats: around(2), move: 'pulse', fx: 'light', night: 3, says: ['灯一亮，影子都变软了。', '谜底是什么？我不告诉你。', '风大，护着点火。'] },
	snowman: { name: '堆雪人', secs: 8, stance: 'crouch', seats: around(2), fx: 'snow', says: ['给它加条围巾。', '雪球要滚得圆。', '它好像冲我眨眼了。'] },
	swing: { name: '荡秋千', secs: 13, stance: 'sit', seats: [{ at: [0.37, 1], k: 0.66 }, { at: [0.63, 1], k: 0.66, left: true }], move: 'swing', fx: 'petals', sound: 'cast', says: ['再高一点！', '风从裙边过去了。', '荡起来的时候，什么都能想明白。'] },
	tent: { name: '围着篝火', secs: 14, stance: 'sit', seats: [{ stance: 'sit' }, { stance: 'crouch' }, { stance: 'sleep' }], fx: 'sparks', night: 3.5, says: ['棉花糖快焦了，快翻面。', '讲个鬼故事？算了，讲个笑话。', '火光里，大家的脸都红红的。'] },
	pond: { name: '喂锦鲤', secs: 10, stance: 'crouch', seats: around(4), fx: 'fish', sound: 'splash', says: ['红的那条叫「一次过」。', '鱼群游过来了，别出声。', '手指碰到水，凉凉的。'] },
	arcade: { name: '打街机', secs: 12, stance: 'hands', seats: [{}, { stance: 'cheer' }], move: 'pulse', fx: 'light', sound: 'reel', says: ['破纪录了，快来看！', '差一点点，再投一个币。', '这关的头目会转弯。'] },
	piano: { name: '弹钢琴', secs: 14, stance: 'sit', seats: [{ at: [0.2, 1.04], k: 0.78 }, { stance: 'cheer' }, { stance: 'sit' }, { stance: 'cheer' }], fx: 'notes', sound: 'box', says: ['这首是写给今天的。', '弹错一个音，就当是即兴。', '大家都停下来听了。'] },
	rocketride: { name: '坐摇摇火箭', secs: 11, stance: 'sit', seats: [{ at: [0.5, 0.35], k: 0.72, back: true }], move: 'rock', fx: 'stars', sound: 'cast', says: ['五、四、三，咻——', '比真飞船还晃。', '再投一枚，再来一次！'] },
	tower: { name: '敲钟', secs: 7, stance: 'hands', seats: around(2), move: 'pulse', fx: 'notes', sound: 'bell', says: ['当——，整个星港都听见了。', '这一下，给刚交的那件任务。', '它比我准。'] },
	gate: { name: '试试星门', secs: 9, stance: 'cheer', seats: [{ at: [0.5, 0.98], k: 0.84 }, {}], move: 'pulse', fx: 'stars', sound: 'ult', says: ['那边也有一个我，朝我招手。', '进去之前，先想好回来的路。', '风是从另一颗星球吹来的。'] },
	ferris: { name: '骑独角兽', secs: 15, stance: 'sit', seats: [{}, {}, {}, {}], move: 'round', fx: 'notes', sound: 'box', says: ['我这匹跑在最前面！', '转一圈，音乐就换一首。', '水晶照得脸上都是彩虹。'] },
	dragon: { name: '跟龙说话', secs: 8, stance: 'hands', seats: around(3), move: 'pulse', fx: 'sparks', sound: 'boss', night: 1.5, says: ['它打了个喷嚏，灯更亮了。', '它说它守着这里，你放心。', '鳞片是暖的。'] },

	// ---- decorations that came over from 数字城市 ----
	palm: { name: '摘椰子', secs: 8, stance: 'cheer', seats: [{}, { stance: 'sit' }], fx: 'crumbs', says: ['掉下来一个，正好。', '插根吸管就能喝。', '树荫刚好够两个人。'] },
	cat: { name: '拜招财猫', secs: 6, stance: 'hands', seats: around(2), move: 'hop', fx: 'stars', sound: 'meow', says: ['它的左手刚才动了！', '星币星币快进来。', '摸摸耳朵，涨涨人气。'] },
	cart: { name: '吃热狗', secs: 8, stance: 'hands', seats: around(3), fx: 'steam', sound: 'coin', says: ['多挤点酱！', '刚出炉的，小心烫。', '边走边吃最香。'] },
	patch: { name: '拔萝卜', secs: 8, stance: 'crouch', seats: around(3), fx: 'crumbs', sound: 'snap', says: ['一、二、拔！', '这个南瓜比我脸大。', '晚上加个菜。'] },
	icecream: { name: '吃冰淇淋', secs: 9, stance: 'hands', seats: around(3), fx: 'snow', sound: 'coin', says: ['三个球，叠起来！', '化了化了，快吃。', '草莓味归我，剩下都归你。'] },
	beehive: { name: '采蜂蜜', secs: 8, stance: 'crouch', seats: around(2), fx: 'bees', says: ['慢慢来，别吓到它们。', '它们今天心情不错。', '蘸一点，甜到耳朵。'] },
	telescope: { name: '找星座', secs: 9, stance: 'hands', seats: around(2), fx: 'stars', sound: 'gem', night: 4, says: ['往左一点，就是补丁针。', '镜头里有颗没名字的。', '今晚云少。'] },
	books: { name: '坐在书堆上看书', secs: 11, stance: 'sit', seats: [{ at: [0.5, 0.5], k: 0.62 }, { stance: 'sit' }], fx: 'stars', says: ['看到第三章了，别剧透。', '书堆比椅子软。', '这页有你画的小人。'] },
	mushroom: { name: '钻进蘑菇屋', secs: 10, stance: 'in', seats: [...inside(2), { stance: 'crouch' }], fx: 'bubbles', says: ['里面比外面大，真的。', '下雨也不怕。', '门口要低头。'] },
	rocket: { name: '模仿发射', secs: 7, stance: 'cheer', seats: around(3), move: 'hop', fx: 'sparks', sound: 'boom', says: ['点火——升空！', '以后真的坐它去远征。', '倒数我来喊。'] },
	windmill: { name: '追风车', secs: 9, stance: 'cheer', seats: around(3), move: 'sails', fx: 'petals', sound: 'cast', says: ['风来了，转得好快！', '磨出来的面粉是甜的。', '把愿望写在叶片上。'] },
	lighthouse: { name: '点亮灯塔', secs: 9, stance: 'hands', seats: around(2), move: 'pulse', fx: 'light', sound: 'gem', night: 3, says: ['照见一艘回家的船。', '一圈十二秒，我数过。', '海那边也有人在看这束光。'] },
	carousel: { name: '坐旋转木马', secs: 14, stance: 'sit', seats: [{}, {}, {}, {}], move: 'round', fx: 'notes', sound: 'box', says: ['驾！', '转到你面前的时候，记得挥手。', '我挑了橘色鬃毛的那匹。'] },

	// ---- homes, out of 开荒 ----
	cabin: { name: '去小木屋串门', secs: 10, stance: 'in', seats: inside(2), fx: 'steam', night: 1.6, says: ['壁炉烧得正旺。', '主人煮了热可可。', '木头的味道真好闻。'] },
	cottage: { name: '去小楼做客', secs: 10, stance: 'in', seats: inside(2), fx: 'hearts', night: 1.6, says: ['窗台的花是新换的。', '进门要先夸沙发。', '留我吃饭，那就不客气了。'] },
	villa: { name: '逛别墅', secs: 11, stance: 'in', seats: inside(3), fx: 'stars', night: 1.6, says: ['这楼梯能滑下来。', '从二楼能看见整条街。', '蓝屋顶是照着天空刷的。'] },
	clock: { name: '等整点报时', secs: 9, stance: 'cheer', seats: [{}, {}, { stance: 'in' }], move: 'pulse', fx: 'notes', sound: 'bell', says: ['还有三秒，捂耳朵！', '它慢了一分钟，像我。', '报时的小人转出来了。'] },
	castle: { name: '参加舞会', secs: 13, stance: 'in', seats: [...inside(3), { stance: 'cheer' }], fx: 'confetti', sound: 'win', night: 2, says: ['公主今天是我。', '十二点前要回来哦。', '红毯一直铺到门口。'] },
	sky: { name: '去云上坐坐', secs: 13, stance: 'sit', seats: [{ at: [0.3, 0.98], k: 0.6 }, { at: [0.68, 0.98], k: 0.6, left: true }, { stance: 'in' }], move: 'hop', fx: 'stars', sound: 'ult', says: ['云是软的，还有点甜。', '从这里往下看，你在挥手。', '彩虹的那头就是我家。'] }
};
