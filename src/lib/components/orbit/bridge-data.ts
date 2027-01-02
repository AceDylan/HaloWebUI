/** 舰桥值班: what may land on the captain's desk. One card at a time, one of two answers, and four
 * gauges that end the watch at either end. A card is written short: who says it, what, and for each
 * answer the words and what it does ('f-8 m+5 +later@4 =ending', see `read`). */
import type { HeroId } from './heroes';

export type Gauge = 'f' | 'm' | 'h' | 'n';
export const gauges: Array<{ id: Gauge; name: string; art: string; color: string }> = [
	{ id: 'f', name: '燃料', art: 'icon-battery', color: '#55bdff' },
	{ id: 'm', name: '士气', art: 'icon-heart', color: '#ff7d9c' },
	{ id: 'h', name: '船体', art: 'icon-armor', color: '#46d39a' },
	{ id: 'n', name: '名声', art: 'icon-cup', color: '#ffc83d' }
];

export interface Answer {
	say: string;
	by: Record<Gauge, number>;
	/** a card that comes up some cards later */
	later?: { id: string; in: number };
	end?: EndingId;
}
/** Who speaks: '*' one of the partners on duty today, a partner (only comes while on duty), or a thing. */
export interface Card {
	id: string;
	by: '*' | HeroId | { art: string; name: string };
	/** what is shown while a partner speaks of it; nothing: the partner */
	art?: string;
	pose?: 'sit' | 'crouch' | 'hands' | 'sleep';
	text: string;
	left: Answer;
	right: Answer;
	/** only by another card's `later` */
	chained?: true;
	/** answered this many cards in all before it turns up */
	after: number;
}

const WORD = /^(?:([fmhn])([+-]\d+)|\+([a-z0-9]+)@(\d+)|=([a-z]+))$/;
export function read(say: string, what: string): Answer {
	const out: Answer = { say, by: { f: 0, m: 0, h: 0, n: 0 } };
	for (const word of what.split(' ').filter(Boolean)) {
		const hit = WORD.exec(word);
		if (!hit) throw new Error(`舰桥的牌写错了：${word}`);
		if (hit[1]) out.by[hit[1] as Gauge] = Number(hit[2]);
		else if (hit[3]) out.later = { id: hit[3], in: Number(hit[4]) };
		else out.end = hit[5] as EndingId;
	}
	return out;
}
type Side = [say: string, what: string];
const card = (after: number) => (id: string, by: Card['by'], text: string, left: Side, right: Side, more: Partial<Card> = {}): Card => ({ id, by, text, left: read(...left), right: read(...right), after, ...more });
const thing = (art: string, name: string) => ({ art: `be-${art}`, name });
const fault = (kind: string, name: string) => ({ art: `boss-fault-${kind}`, name });
const then = { chained: true } as const;
const shows = (art: string) => ({ art: `be-${art}` });

const first = card(0);
const second = card(60);
const third = card(180);
const last = card(400);
/** From when on each set of cards turns up. */
export const PACKS = [0, 60, 180, 400];

export const cards: Card[] = [
	// ---- things that come by ----
	first('coffee', thing('coffee', '咖啡机'), '我今天出了 96 杯。再来一杯，我就要写回忆录了。', ['让它歇着', 'm-10 h+5'], ['再来一杯', 'm+8 h-8']),
	first('vacuum', thing('vacuum', '扫地机器人'), '舰桥我扫了三遍，没人夸我。', ['下次一定夸', 'm-6 h+5'], ['给它戴顶王冠', 'm+7 n-4 +king@5']),
	first('king', thing('vacuum', '扫地机陛下'), '本王宣布：地毯是领土，拖鞋是叛军。', ['请陛下回去充电', 'm-8 f-4'], ['拖鞋上缴国库', 'm+5 n+6 +palace@6'], then),
	first('palace', thing('vacuum', '扫地机陛下'), '本王要修一座宫殿，材料从船壳上拆。', ['驳回', 'm-9 h+6'], ['准奏', 'h-16 n+10'], then),
	first('mail', thing('mail', '信堆'), '我又倒了。压在最底下那封还是去年的。', ['全部归档', 'm+6 n-9'], ['一封封回', 'f-6 n+9']),
	first('beacon', thing('beacon', '信号舱'), '滴，滴滴，滴。翻译过来是：有人吗，我好无聊。', ['装没听见', 'm-4 n-5 f+6'], ['陪它聊会儿', 'f-4 n+8 m+4']),
	first('meteor', thing('meteor', '流星群'), '我们就路过！就蹭一下！', ['开盾硬扛', 'f-10 h+4'], ['让它们蹭', 'h-13 m+6']),
	first('engine', thing('engine', '三号引擎'), '我没坏，我只是在用咳嗽表达情绪。', ['停机检修', 'h+10 n-6 f+5'], ['拍两下接着飞', 'h-10 n+7']),
	first('vending', thing('vending', '自动售货机'), '我辞职了。我要去看海。', ['追！', 'f-6 m+6'], ['祝它前程似锦', 'm-9 n+7 +postcard@7']),
	first('postcard', thing('vending', '自动售货机'), '海很好看。随信寄上三十瓶汽水，路上摇过了。', ['全船干杯', 'm+11 h-8'], ['卖给隔壁船', 'f+11 m-5'], then),
	first('cake', thing('cake', '生日蛋糕'), '我在控制台上站了一早上。到底谁过生日？', ['算我的', 'm+9 f-5'], ['当早饭分了', 'm+5 h-6 n-3']),
	first('trader', thing('trader', '浮空货郎'), '清仓！买一送一！送的那个会叫！', ['买', 'f-7 m+8'], ['只看不买', 'm-5 n-4 f+6']),
	first('customs', thing('customs', '章鱼关务员'), '八枚章，八个窗口，全是我。请从第一个窗口重新排队。', ['老实排队', 'f-7 n+7'], ['请它喝茶', 'm+5 n-9']),
	first('police', thing('police', '星际交警'), '您超速了，0.3 倍光速。还有，转向灯坏了三年。', ['交罚款', 'f-5 h+6'], ['说是引力拉的', 'n-11 m+5']),
	first('pod', thing('pod', '逃生舱'), '有人把我当卧室了。里面有睡衣、零食，和一只袜子。', ['清空它', 'h+8 m-10'], ['再加条毯子', 'm+7 h-8']),
	first('plant', thing('plant', '食人花'), '我饿了。放心，我只吃文件。', ['喂它旧文件', 'n-6 h+7 +plant2@5'], ['给它浇水', 'm+5 f-5']),
	first('plant2', thing('plant', '食人花'), '旧文件没味道。有没有今天的？', ['把报表给它', 'n-11 m+9'], ['没有了', 'h-8 m+2 +plant3@6'], then),
	first('plant3', thing('plant', '食人花'), '我开花了。闻起来像年终总结。', ['摆在门口', 'n+9 m-6'], ['剪下来泡茶', 'm+9 h-5'], then),
	first('hamster', thing('hamster', '仓鼠'), '吱。（它说它跑得比三号引擎快。）', ['让它试试', 'f+14 h-7 +wages@6'], ['给它放假', 'm+5 f-5']),
	first('wages', thing('hamster', '仓鼠'), '吱吱吱。（它要五险一金，外加葵花籽。）', ['签合同', 'f-6 m+6 n+4'], ['只给葵花籽', 'f+8 m-10'], then),
	first('button', '*', '控制台上多了一个红按钮。说明书只写了两个字：别按。', ['不按', 'm-6 h+4'], ['按', 'h-7 n+5 +pink@3'], shows('button')),
	first('pink', '*', '按完以后，全船的灯都变成了粉色。没人知道怎么变回来。', ['找人修', 'f-7 h+5'], ['粉色挺好', 'm+7 n-7 +blue@5'], { ...then, pose: 'hands' }),
	first('blue', '*', '红按钮旁边又长出一个蓝按钮。', ['贴胶带封上', 'h+9 m-6'], ['两个一起按', 'f+15 h-12'], { ...then, ...shows('button') }),
	// ---- what the crew reports ----
	first('box', '*', '一只宝箱被气球吊着飘过去了。它看起来也很意外。', ['打下来', 'f-7 h+6 m+3'], ['挥手送它', 'n+6 f-3 m-5'], shows('chest')),
	first('icecream', '*', '前方那颗行星是冰淇淋做的。导航问：算绕行，还是算午饭？', ['绕行', 'f-7 h+5'], ['算午饭', 'm+11 h-9'], shows('icecream')),
	first('pigeon', '*', '天线里住进了几只鸽子。信号变差了，鸽子很开心。', ['请它们搬家', 'm-8 n+8'], ['替它们交房租', 'f-4 m+6 n-6'], shows('dish')),
	first('karaoke', '*', '有人提议今晚办 K 歌之夜。提议的人已经在唱了。', ['关麦', 'm-11 f+8'], ['给他和声', 'm+10 n-8'], shows('karaoke')),
	first('bubble', '*', '我们被一个泡泡包住了。里面很安静，就是有点滑。', ['戳破', 'h-9 n+6'], ['就这么飘着', 'f+11 n-8 m+3'], shows('bubble')),
	first('wanted', '*', '这张通缉令上的剪影，是不是有点像你？赏金还挺高。', ['撕掉', 'n-8 h+5'], ['在旁边签名', 'n+11 h-8'], shows('wanted')),
	first('pizza', '*', '一盒披萨自己飞过来了。没人点过。', ['吃', 'm+9 h-7'], ['原路退回', 'n+7 m-9'], shows('pizza')),
	first('leave', '*', '我想请半天假。理由那栏我填了「宇宙很大」。', ['不批', 'm-11 h+7'], ['批', 'm+9 h-7'], { pose: 'sit' }),
	first('heat', '*', '一半人说冷，一半人说热，还有一个人说饿。', ['开暖气', 'f-9 m+5'], ['开饭', 'f-5 m+6 h-4']),
	first('meeting', '*', '要不要开个会，讨论一下会议太多的问题？', ['开', 'm-10 n+8'], ['不开', 'm+6 n-7']),
	first('backup', '*', '备份做好了，备份的备份也做了。要给我也备一份吗？', ['要', 'h+11 f-6'], ['你是限量版', 'm+7 h-6']),
	first('paper', '*', '星际晚报想采访你，标题都写好了：《舰长为什么不睡觉》。', ['接受采访', 'n+10 m-7'], ['回去睡觉', 'm+6 n-9']),
	first('lights', '*', '关掉一半的灯，能省三天燃料。就是半夜上厕所要靠记忆。', ['关', 'f+14 m-9'], ['亮着吧', 'f-7 m+6']),
	first('drill', '*', '消防演习提前通知了。于是大家提前跑光了。', ['重来一次', 'm-8 h+10'], ['算演习成功', 'm+6 h-9']),
	first('paint', '*', '船身掉漆了。底下露出来的，是上一任舰长画的大头贴。', ['补漆', 'f-5 h+8'], ['留着', 'n+7 h-7']),
	first('screws', '*', '修完船，多出来三颗螺丝。', ['拆开重装', 'f-8 h+10'], ['装进抽屉', 'h-11 m+6'], { pose: 'crouch' }),
	first('parcel', '*', '隔壁船的快递送到我们这儿了。盒子在动。', ['给他们送去', 'f-6 n+8'], ['先打开看看', 'm+6 n-9']),
	first('bet', '*', '我跟引擎室打赌说你会同意。赌注是下个月的碗谁洗。', ['不同意', 'm-8 h+6'], ['同意', 'm+7 f-6'], { pose: 'hands' }),
	first('motto', '*', '该换口号了。现在这句是「应该没问题」。', ['改成「肯定没问题」', 'n+7 h-7'], ['就用现在这句', 'm+5 n-6']),
	first('checkup', '*', '体检结果出来了：缺觉，缺觉，缺觉，仙人掌正常。', ['给仙人掌发奖', 'n+7 m-7'], ['全体补觉', 'm+10 n-8'], { pose: 'sleep' }),
	first('overtime', '*', '今晚要不要冲一冲？夜宵我已经写进预算了。', ['明天再说', 'm+6 n-8'], ['冲', 'n+9 m-9 f-4'], { pose: 'hands' }),
	first('race', '*', '隔壁船约我们比谁先到。输的人叫对方一声前辈。', ['装没听见', 'f+8 n-9'], ['比', 'f-10 n+10']),
	first('wages2', '*', '这个月的工资发下来了，是一袋土豆。', ['拿土豆发电', 'f+14 m-9'], ['全船炖土豆', 'm+8 f-4']),
	first('shortcut', '*', '前面有条捷径。地图上写的是「捷径（据说）」。', ['绕远路', 'f-9 h+5'], ['走捷径', 'f+12 h-12']),
	// ---- faults, in person ----
	first('limit', fault('limit', '限流门神'), '慢一点，慢一点。一分钟只许过三句话。', ['排队', 'f+8 m-9'], ['换条线', 'f-8 n+7']),
	first('slow', fault('slow', '超时巨像'), '我……正……在……加……载……', ['等它说完', 'm-9 n+7'], ['替它说完', 'm+6 n-8']),
	first('cut', fault('cut', '断线章鱼'), '舰长，是这样的，我们必须立刻——', ['请它从头再说', 'm-7 n+7'], ['自己编个结尾', 'n-9 m+6']),
	// ---- each in their own way ----
	first('claude', 'claude', '这次的计划写好了，一共四十页。第一页是目录的目录。', ['全看', 'm-7 h+11'], ['只看第一页', 'h-8 m+5']),
	first('codex', 'codex', '我重构了咖啡机。现在它没有 BUG，也没有咖啡。', ['改回去', 'm+7 h-7'], ['先合并再说', 'm-11 h+8'], { pose: 'crouch' }),
	first('agy', 'agy', '我能一口气飞到明天早上！谁来拦我一下？', ['坐下喝水', 'f+9 m-7'], ['飞', 'f-11 n+9'], { pose: 'hands' }),
	first('hermes', 'hermes', '二十封信，十九封是广告，还有一封是我写的。', ['先看广告', 'm-8 f+10'], ['看你那封', 'm+8 f-4']),
	first('gpt', 'gpt', '致辞我备了三版：正式的、更正式的、带表情的。', ['更正式的', 'n+8 m-9'], ['带表情的', 'm+7 n-7']),
	first('deepseek', 'deepseek', '我想了四分钟，结论是：先吃饭。', ['再想四分钟', 'n+8 f-5'], ['有道理', 'm+7 f-4'], { pose: 'sit' }),
	first('gemini', 'gemini', '我同时盯着十二块屏幕。其中一块是微波炉。', ['专心开船', 'h+8 m-8'], ['微波炉里有什么', 'm+6 h-7']),
	first('glm', 'glm', '会议纪要我整理好了。会议还没开。', ['照着开一遍', 'm-9 n+7'], ['那就不开了', 'm+8 n-7']),
	first('grok', 'grok', '我给隔壁船起了个外号。他们听见了。', ['去道歉', 'n+8 m-7'], ['再起一个', 'm+8 n-12'], { pose: 'hands' }),
	first('kimi', 'kimi', '这本手册三十万字，我读完了。第一句是：请勿阅读。', ['全员背诵', 'm-12 h+12'], ['照第一句办', 'm+5 h-7'], { pose: 'sit' }),
	first('mistral', 'mistral', '午休延长到四点，这是我们那边的传统。', ['只延到两点', 'm-7 n+7'], ['入乡随俗', 'm+10 n-8'], { pose: 'sleep' }),
	first('qwen', 'qwen', '我会一百种话。刚才用第九十三种骂了引擎一句，它好了。', ['再骂两句', 'h+9 n-7'], ['替我道歉', 'm+5 h-7']),
	first('minimax', 'minimax', '我把警报声写成了副歌。现在警报一响，大家都跟着唱。', ['换回来', 'h+7 m-9'], ['单曲循环', 'm+9 h-9']),
	first('image', 'image', '我把船身画成了鲸鱼。导航台现在把我们当鲸鱼。', ['刷回原样', 'f-5 h+7'], ['发出一声鲸鸣', 'n+8 h-6 m+3']),
	first('index', 'index', '您要的东西在第 47 个抽屉。抽屉一共 46 个。', ['再找一遍', 'f-4 h+6'], ['加装一个抽屉', 'h-7 m+6']),
	first('jev', 'jev', '我替您决定了，先左后右。您的反对意见，我也替您驳回了。', ['听你的', 'h+7 m-7'], ['抛硬币', 'm+5 n-7']),
	first('halo', 'halo', '走廊的灯坏了一盏。我先顶一下。（它真的在发光。）', ['快换灯泡', 'f-4 h+8'], ['别动，挺好看', 'm+7 h-5'], { pose: 'hands' }),
	// ---- a whale ----
	first('whale', '*', '有只小星鲸跟了我们三天。它以为我们是它妈妈。', ['劝它回去', 'm-9 f+7'], ['起名叫汤圆', 'm+7 f-4 +whale2@4'], shows('whale')),
	first('whale2', '*', '汤圆饿了。它一顿吃半箱燃料，吃完会打嗝，嗝是星星。', ['少喂一点', 'm-7 f-4'], ['管饱', 'f-11 m+6 +whale3@4'], { ...then, ...shows('whale') }),
	first('whale3', '*', '汤圆一夜长到和船一样大。它想把船顶在头上玩。', ['不行', 'h+6 m-8'], ['顶就顶', 'h-9 n+9 +whale4@4'], { ...then, ...shows('whale') }),
	first('whale4', thing('whale', '星鲸妈妈'), '谢谢你们照看它。我要带它去看银河的源头，背上还有空座。', ['挥手告别', 'n+8 m+6'], ['坐上去', '=whale'], then),
	// ---- a cat ----
	first('cat', thing('stowaway', '偷渡猫'), '喵。（箱子上写着「螺丝」，里面是猫。）', ['下一站放它下去', 'm-9 h+5'], ['登记成船员', 'm+7 h-5 +cat2@4']),
	first('cat2', thing('stowaway', '船员猫'), '喵。（它坐在你的椅子上，没有要起来的意思。）', ['请它起来', 'm-5 h-5'], ['我站着', 'm+7 n-7 +cat3@4'], then),
	first('cat3', thing('stowaway', '船员猫'), '喵。（它踩了三个按钮，航程居然变短了。）', ['纯属巧合', 'n+6 m-6'], ['听它指挥', 'f+12 n-6 +cat4@4'], then),
	first('cat4', thing('stowaway', '船员猫'), '喵。（它把舰长帽扒拉到自己头上，看着你。）', ['拿回帽子', 'n+8 m-9'], ['舰长好', '=cat'], then),
	// ---- pirates ----
	first('pirate', thing('pirate', '糖果海盗'), '打劫！把糖交出来！没有糖？那……借袋盐也行。', ['开炮', 'f-5 h-5 n+7'], ['借它一袋盐', 'm+5 n-6 +pirate2@4']),
	first('pirate2', thing('pirate', '糖果海盗'), '来还盐。利息是一面旗，挂上它，别人见你们都绕着走。', ['不挂', 'n+7 m-5'], ['挂', 'h+9 n-11 +pirate3@4'], then),
	first('pirate3', thing('pirate', '糖果海盗'), '下周有场大买卖：去抢一颗没人要的月亮。缺个开船的。', ['不去', 'n+7 m-7'], ['算我一个', 'f-8 m+8 +pirate4@4'], then),
	first('pirate4', thing('pirate', '糖果海盗'), '月亮到手了。兄弟们投了票，想让你来当头儿。', ['我还有班要值', 'n+7 f-5'], ['扬帆', '=pirate'], then),

	// ---- from the sixtieth card on ----
	second('ghost', thing('ghost', '幽灵船'), '呜——请问，二手船票能退吗？', ['不能', 'm-6 n-5 h+5'], ['陪它找客服', 'f-5 n+6 +ghost2@5']),
	second('ghost2', thing('ghost', '幽灵船'), '客服说要本人到场。我说我就是本人，他们不信。', ['帮它填表', 'f-4 n+8 +ghost3@5'], ['没忍住笑', 'm+8 n-9'], then),
	second('ghost3', thing('ghost', '幽灵船'), '票退了！按三百年前的价。请你们吃饭，别嫌钱旧。', ['收下心意', 'm+7 n+4 f-5'], ['拿去补船', 'h+12 n-7'], then),
	second('mirror', thing('mirror', '镜中舰长'), '我这边的你比较能干。要不要换五分钟？', ['不换', 'm-6 h+6'], ['换', 'n+8 h-9 +mirror2@5']),
	second('mirror2', thing('mirror', '镜中舰长'), '你那边的零食真好吃。能再待五分钟吗？', ['到点了', 'm+6 n-7'], ['随便吃', 'f-7 m+7'], then),
	second('choir', thing('choir', '外星合唱团'), '我们会唱一首歌，一共四百段。', ['只听副歌', 'n-7 m+5'], ['从第一段开始', 'm+6 n+8 f-8']),
	second('refuse', fault('refuse', '拒答封印'), '抱歉，这个我不能回答。（你还没开口。）', ['那不问了', 'm-7 f+8'], ['换个说法再问', 'f-5 n+8']),
	second('window', '*', '窗外有人在敲玻璃。提醒一下，我们在真空里。', ['拉上窗帘', 'm-7 h+6'], ['开窗问问', 'h-12 n+8']),
	second('speech', '*', '新来的实习生问：舰长平时都做些什么？全舰桥都安静了。', ['「主持大局」', 'n+8 m-7'], ['「左右横跳」', 'm+8 n-8'], { pose: 'sit' }),
	second('potato', '*', '上次那袋土豆发芽了。现在它是一片田。', ['铲掉', 'h+8 m-8'], ['封它为农场', 'm+6 h-7 f+5'], { pose: 'crouch' }),
	second('letter', '*', '捞上来一个瓶子。信上写着：「接班的舰长，仙人掌别浇太多水。」', ['放回去', 'n+5 m-6'], ['回一封', 'm+6 f-5 +letter2@4'], { art: 'bend-letter' }),
	second('letter2', '*', '回信来了：「你怎么知道我最怕周一？」落款是十年以后。', ['当恶作剧', 'n+6 m-6'], ['再问一句', 'm+5 n-5 +letter3@4'], { ...then, art: 'bend-letter' }),
	second('letter3', '*', '这一封只有一行：「别走左边那条航线，右边有惊喜。」', ['走左边', 'f-4 h-8 n+5'], ['走右边', 'f+7 m+5 +letter4@3'], { ...then, art: 'bend-letter' }),
	second('letter4', '*', '右边什么都没有。只有一个空瓶子、一支笔，和今天的日期。', ['带走当纪念', 'm+6 n-4'], ['坐下来写信', '=letter'], { ...then, art: 'bend-letter' }),

	// ---- from the hundred and eightieth on ----
	third('princess', thing('princess', '离家出走的公主'), '本宫离家出走，预算是三块糖。你们收留吗？', ['送她回家', 'n+9 m-7'], ['收留一晚', 'm+6 f-6 +king2@4']),
	third('king2', thing('princess', '离家出走的公主'), '父王来电，问我安不安全，顺便问你们 WiFi 密码。', ['说没有网', 'n-12 m+5'], ['告诉他', 'n+7 f-6 +fleet@5'], then),
	third('fleet', thing('princess', '离家出走的公主'), '父王派了一整支舰队来接我。他们说，想吃了晚饭再走。', ['一人一个馒头', 'n-7 m+5 f-3'], ['加桌子', 'f-11 n+11'], then),
	third('map', '*', '旧星图上有个红叉，旁边写着：不是这里。', ['不去', 'm-7 f+7'], ['就去看看', 'f-9 m+6 +map2@3'], shows('map')),
	third('map2', '*', '到了。这儿立着一块牌子：往左两光年。', ['回家', 'm-8 f+8'], ['往左', 'f-8 m+4 +map3@3'], { ...then, ...shows('map') }),
	third('map3', '*', '挖出来一个铁盒。里面是另一张星图，和一张停车罚单。', ['把罚单交了', 'f-4 n+9'], ['裱起来挂墙上', 'm+8 n-5'], { ...then, ...shows('map') }),
	third('auth', fault('auth', '锁眼守卫'), '请出示钥匙。这一把、上一把，还有没发的那一把。', ['翻箱倒柜', 'f-6 h+7'], ['从窗户进', 'h-10 m+5']),
	third('down', fault('down', '宕机机房'), '（它没有说话。它已经很久没有说话了。）', ['重启', 'f-8 h+9'], ['陪它坐一会儿', 'm+6 n-7']),
	third('statue', '*', '有人想给你立一座雕像，问你要哪个姿势。', ['开会打瞌睡那个', 'm+8 n-7'], ['手指远方那个', 'n+10 m-8'], { pose: 'hands' }),
	third('hole', thing('blackhole', '害羞的黑洞'), '别看我……我一紧张就会吸东西。', ['绕开', 'f-7 h+5'], ['夸它好看', 'm+5 h-6 +hole2@4']),
	third('hole2', thing('blackhole', '害羞的黑洞'), '从来没有人夸过我。这是我攒的光，送你。', ['不能收', 'n+7 m-6'], ['收下', 'f+14 h-7 +hole3@4'], then),
	third('hole3', thing('blackhole', '害羞的黑洞'), '我里面其实很整齐。要不要进来坐坐？拖鞋都备好了。', ['改天', 'm-6 n+6'], ['先伸一只手', 'h-10 m+7 +hole4@4'], then),
	third('hole4', thing('blackhole', '害羞的黑洞'), '水烧开了。进来以后时间走得慢，茶不会凉。', ['还要值班', 'h+7 n+5'], ['打扰了', '=hole'], then),

	// ---- from the four hundredth on ----
	last('loop', thing('clock', '融化的钟'), '现在是九点。刚才也是九点。待会儿还是九点。', ['换电池', 'f-4 h+6'], ['盯着它看', 'm-7 n+6 +loop2@3']),
	last('loop2', '*', '你上次也是这么回答的。……咦，哪个上次？', ['别闹', 'm-7 h+5'], ['上次我怎么说的', 'm+5 n-6 +loop3@3'], then),
	last('loop3', '*', '舰桥上多了一张便条，是你的字：「下一张，选右边。」', ['偏不', 'm+6 h-7'], ['知道了', 'h+5 m-3 +loop4@1'], then),
	last('loop4', thing('clock', '融化的钟'), '你找到缝了。推一下，今天就会变成明天。', ['推', 'f+9 h+6 n+4'], ['今天挺好', '=loop'], then),
	last('retire', '*', '上一任舰长回来了，说只是路过，已经在你椅子上坐了一小时。', ['请教几句', 'n+8 m-7'], ['也给排个班', 'm+7 f-5'], { pose: 'sit' }),
	last('book', '*', '你的值班日志出版了。销量三本，两本是你自己买的。', ['办签售会', 'n+8 f-7'], ['再写第二本', 'm+6 n-7']),
	last('quiet', '*', '报告舰长：今天什么事都没有。大家都很不安。', ['拉一次警报', 'h+9 m-9'], ['享受一下', 'm+8 h-7'], { pose: 'sleep' })
];
const byId = new Map(cards.map((c) => [c.id, c]));
export const cardOf = (id: string) => byId.get(id);

export type EndingId = 'dark' | 'blaze' | 'leave' | 'party' | 'scrap' | 'shell' | 'dust' | 'statue' | 'whale' | 'cat' | 'letter' | 'hole' | 'pirate' | 'loop' | 'dawn' | 'scale';
export interface Ending {
	id: EndingId;
	name: string;
	text: string;
	/** how one comes to it, told of those not seen yet */
	hint: string;
	/** a gauge at one of its ends */
	edge?: [Gauge, 0 | 100];
}
export const endings: Ending[] = [
	{ id: 'dawn', name: '平安交班', text: '天亮了。你把钥匙交给下一班，说了句「没什么大事」。', hint: '值满三十张，自己交班' },
	{ id: 'scale', name: '四平八稳', text: '四根指针全停在正中间。交班记录上只有一个字：稳。', hint: '交班时四项都在 40 到 60 之间' },
	{ id: 'dark', name: '漆黑一片', text: '最后一滴燃料用来点了根蜡烛。气氛倒是不错。', hint: '燃料用光', edge: ['f', 0] },
	{ id: 'blaze', name: '刹不住了', text: '油箱满得往外冒，船自己跑了起来。下一站：不知道。', hint: '燃料爆满', edge: ['f', 100] },
	{ id: 'leave', name: '集体请假', text: '椅子上贴满了假条，最上面那张是仙人掌的。', hint: '士气见底', edge: ['m', 0] },
	{ id: 'party', name: '开成派对', text: '没人记得在值班。灯球转了一夜，船也转了一夜。', hint: '士气太高', edge: ['m', 100] },
	{ id: 'scrap', name: '只剩零件', text: '好消息是螺丝都找到了。坏消息是船没了。', hint: '船体散架', edge: ['h', 0] },
	{ id: 'shell', name: '铁桶一只', text: '装甲加到最后，连门也焊上了。很安全，就是出不去。', hint: '船体太厚', edge: ['h', 100] },
	{ id: 'dust', name: '无人问津', text: '通讯器安静得能听见蜘蛛结网。蜘蛛倒是很敬业。', hint: '名声没了', edge: ['n', 0] },
	{ id: 'statue', name: '被立成像', text: '名声太大，船被请进了博物馆。你也在展品里。', hint: '名声太大', edge: ['n', 100] },
	{ id: 'whale', name: '骑鲸远行', text: '汤圆打了个嗝，整条银河亮了一下。', hint: '养大一只小家伙' },
	{ id: 'cat', name: '猫舰长', text: '喵。（本舰一切正常，罐头除外。）', hint: '有一位船员想当舰长' },
	{ id: 'pirate', name: '改行当海盗', text: '第一道命令：所有的糖，平分。', hint: '借出去一袋盐' },
	{ id: 'letter', name: '写信的人', text: '「接班的舰长，仙人掌别浇太多水。」你把瓶子扔了出去。', hint: '和一只瓶子通信' },
	{ id: 'hole', name: '去黑洞喝茶', text: '茶真的没凉。出来的时候，外面已经是下周。', hint: '夸夸一位害羞的邻居' },
	{ id: 'loop', name: '又是今天', text: '现在是九点。刚才也是九点。这样也挺好。', hint: '和一口钟较劲' }
];
export const endingOf = (id: EndingId) => endings.find((e) => e.id === id)!;
export const endingArt = (id: EndingId) => `bend-${id}`;

export type GearId = 'lens' | 'tea' | 'toolbox' | 'jar' | 'sticky' | 'cactus' | 'anchor' | 'dice';
export interface Gear {
	id: GearId;
	name: string;
	art: string;
	text: string;
	/** endings seen before it lies in the drawer */
	after: number;
}
export const GEAR_MOST = 2;
export const gear: Gear[] = [
	{ id: 'lens', name: '放大镜', art: 'rl-lens', text: '预告里看得出是涨还是跌', after: 1 },
	{ id: 'tea', name: '热茶', art: 'rl-tea', text: '士气少掉四分之一', after: 2 },
	{ id: 'toolbox', name: '工具箱', art: 'rl-toolbox', text: '船体少掉四分之一', after: 3 },
	{ id: 'jar', name: '萤火虫罐', art: 'rl-jar', text: '燃料少掉四分之一', after: 4 },
	{ id: 'sticky', name: '便利贴', art: 'rl-sticky', text: '名声少掉四分之一', after: 5 },
	{ id: 'cactus', name: '仙人掌', art: 'rl-cactus', text: '头一回有一项见底，替你撑住', after: 7 },
	{ id: 'anchor', name: '小锚', art: 'rl-anchor', text: '头一回有一项爆满，替你拉住', after: 9 },
	{ id: 'dice', name: '骰子', art: 'rl-dice', text: '一班能换掉三张牌', after: 12 }
];
export const gearOf = (id: GearId) => gear.find((g) => g.id === id)!;
