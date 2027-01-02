/** 星牌秘境: who one meets on the way, and what they want. The pictures are the port's own. */
import { cards, relicOf, snacks } from './deck-data';
import { beginFight, choices, dice, gainCard, gainGold, gainRelic, gainSnack, rollRelic, setEvents, type Run } from './deck-engine';
import { pick } from './rand';

export interface Choice {
	label: string;
	hint: string;
	/** why it cannot be chosen now; nothing when it can */
	not?: (run: Run) => string | false;
	/** what came of it */
	go: (run: Run) => string;
}
export interface Story {
	id: string;
	name: string;
	art: string;
	text: string;
	choices: Choice[];
}
const poor = (n: number) => (run: Run) => run.gold < n && '金币不够';
const weakened = (n: number) => (run: Run) => run.hp <= n && '生命不够';
const lose = (run: Run, n: number) => void (run.hp = Math.max(1, run.hp - n));
const heal = (run: Run, n: number) => void (run.hp = Math.min(run.max, run.hp + n));
const relic = (run: Run, rares: number[]) => {
	const id = rollRelic(run, rares);
	if (!id) {
		gainGold(run, 60);
		return '60 金币';
	}
	gainRelic(run, id);
	return `「${relicOf(id).name}」`;
};
const offer = (run: Run, rare: number, by: number[], up = false) => {
	const from = run.pool.filter((id) => cards.some((c) => c.id === id && c.rare === rare && by.includes(c.by)));
	const id = pick(from.length ? from : run.pool, dice(run));
	gainCard(run, id, up);
	return `「${cards.find((c) => c.id === id)!.name}${up ? '+' : ''}」`;
};
const upSome = (run: Run, n: number) => {
	const names: string[] = [];
	for (let i = 0; i < n; i++) {
		const can = choices(run, 'up');
		if (!can.length) break;
		const one = pick(can, dice(run));
		one.up = true;
		names.push(`「${cards.find((c) => c.id === one.id)!.name}」`);
	}
	return names.length ? names.join('、') : '没有牌可以再升';
};
const leave = (text = '你摆摆手，继续赶路。'): Choice => ({ label: '走开', hint: '什么都不发生', go: () => text });

export const stories: Story[] = [
	{
		id: 'pudding', name: '三眼布丁', art: 'guest-0', text: '它三只眼睛一起盯着你的口袋：「我拿东西跟你换，不骗你，真的。」',
		choices: [
			{ label: '给它 50 金币', hint: '得一件宝物', not: poor(50), go: (run) => (gainGold(run, -50), `它从肚子里掏出了${relic(run, [1, 2])}。`) },
			{ label: '给它一份便当', hint: '少一份便当，回满生命', not: (run) => !run.snacks.length && '没带便当', go: (run) => (run.snacks.pop(), heal(run, run.max), '它吃完打了个嗝，你被暖得伤都好了。') },
			leave()
		]
	},
	{
		id: 'rabbit', name: '月兔小姐', art: 'guest-1', text: '她在捣药，头也不抬：「苦的那碗长本事，甜的那碗治伤。」',
		choices: [
			{ label: '喝苦的', hint: '掉 8 点生命，随机升级两张牌', not: weakened(8), go: (run) => (lose(run, 8), `苦得你跳了起来，顺便想通了：${upSome(run, 2)}。`) },
			{ label: '喝甜的', hint: '回 18 点生命', go: (run) => (heal(run, 18), '桂花味，伤口不疼了。') }
		]
	},
	{
		id: 'moss', name: '苔石爷爷', art: 'guest-4', text: '他横在路中间，慢慢地说：「年轻人……坐下……听个故事……」',
		choices: [
			{ label: '坐下听完', hint: '生命上限 +7', go: (run) => ((run.max += 7), (run.hp += 7), '故事讲了三个小时，站起来的时候觉得自己结实了一点。') },
			{ label: '绕过去', hint: '捡到 35 金币', go: (run) => (gainGold(run, 35), '绕路的草丛里有个旧钱袋。') }
		]
	},
	{
		id: 'frog', name: '呱老板', art: 'guest-7', text: '他把三只杯子扣在桌上，飞快地转：「猜中翻倍再加点，猜错归我。」',
		choices: [
			{ label: '押 40 金币', hint: '一半机会拿回 110', not: poor(40), go: (run) => (dice(run)() < 0.5 ? (gainGold(run, 70), '就是中间那只！他的脸更绿了。') : (gainGold(run, -40), '杯子底下什么也没有，连桌子都快没有了。')) },
			{ label: '掀翻桌子', hint: '得 60 金币，牌里多一个「漏洞」', go: (run) => (gainGold(run, 60), gainCard(run, 'z-bug'), '钱撒了一地，袖子里好像钻进了什么东西。') },
			leave('「不赌最聪明。」他居然点了点头。')
		]
	},
	{
		id: 'shade', name: '礼帽影子', art: 'guest-9', text: '「把你不想要的那张给我，」影子说，「我拿去垫桌脚。」',
		choices: [
			{ label: '给它一张牌', hint: '挑一张删掉', not: (run) => run.deck.length < 2 && '只剩一张牌了', go: (run) => ((run.ask = { what: 'drop', n: 1 }), '它把牌折了两折，消失在墙角。') },
			{ label: '跟它要点好处', hint: '掉 10 点生命，挑两张删掉', not: weakened(10), go: (run) => (lose(run, 10), (run.ask = { what: 'drop', n: 2 }), '冷风穿过胸口，包轻了不少。') },
			leave()
		]
	},
	{
		id: 'poet', name: '云朵诗人', art: 'guest-11', text: '「我写了一首很长的诗，」他递来一沓纸，「你可以抄，也可以只听最后一句。」',
		choices: [
			{ label: '全抄下来', hint: '得一张史诗牌，和一张「困惑」', go: (run) => (gainCard(run, 'z-fog'), `抄完头昏脑涨，但学会了${offer(run, 3, [run.hero, 3])}。`) },
			{ label: '只听最后一句', hint: '得一张稀有牌', go: (run) => `最后一句写得真好，你记住了${offer(run, 2, [run.hero, 3])}。` }
		]
	},
	{
		id: 'vending', name: '坏掉的贩卖机', art: 'foe-cyber-5', text: '灯一闪一闪，里面卡着两份便当。',
		choices: [
			{ label: '踢一脚', hint: '六成机会掉两份便当，不然砸到脚', go: (run) => { if (dice(run)() < 0.6) { const got = [0, 1].filter(() => gainSnack(run, pick(snacks, dice(run)).id)).length; return got ? `咣当，掉出来 ${got} 份。` : '掉出来了，可是包里装不下。'; } lose(run, 7); return '它纹丝不动，你的脚趾掉了 7 点生命。'; } },
			{ label: '投 30 金币', hint: '得一份便当', not: (run) => poor(30)(run) || (run.snacks.length >= 3 && '包里装不下'), go: (run) => (gainGold(run, -30), gainSnack(run, pick(snacks, dice(run)).id), '它居然好好地找了零，虽然是星星形状的。') },
			leave()
		]
	},
	{
		id: 'bottle', name: '漂流瓶', art: 'fish-bottle', text: '瓶子里有张纸条，还有什么东西在发光。',
		choices: [
			{ label: '打碎它', hint: '得 18 枚碎片，掉 4 点生命', not: weakened(4), go: (run) => ((run.shards += 18), lose(run, 4), '手划破了，碎片倒是真的星星做的。') },
			{ label: '读完再放回去', hint: '回 12 点生命', go: (run) => (heal(run, 12), '纸条上写着：别忘了给昨天的自己点赞。') }
		]
	},
	{
		id: 'clockwork', name: '往回拨的钟', art: 'rl-clock', text: '墙上的钟可以往回拨，旁边贴着：「后果自负。」',
		choices: [
			{ label: '拨回今天早上', hint: '回一半生命，牌里多一个「漏洞」', go: (run) => (heal(run, Math.round(run.max * 0.5)), gainCard(run, 'z-bug'), '伤没了，有件事也想不起来了。') },
			{ label: '拨到明天', hint: '掉 9 点生命，得一件宝物', not: weakened(9), go: (run) => (lose(run, 9), `一下子老了一天，手里多了${relic(run, [1, 2])}。`) },
			leave()
		]
	},
	{
		id: 'forge', name: '路边的工坊', art: 'bld-forge-0', text: '炉火还旺着，主人留了话：「随便用，别弄坏。」',
		choices: [
			{ label: '打磨一张牌', hint: '挑一张升级', not: (run) => !choices(run, 'up').length && '都升过了', go: (run) => ((run.ask = { what: 'up', n: 1 }), '火星溅了一身，值得。') },
			{ label: '把废料卖了', hint: '得 55 金币', go: (run) => (gainGold(run, 55), '主人回来大概会挠头。') }
		]
	},
	{
		id: 'twins', name: '两面镜子', art: 'rl-mirror', text: '你站在中间，左边和右边都有一个你，手里都拿着牌。',
		choices: [
			{ label: '跟左边的换', hint: '挑一张牌，多一张一样的', go: (run) => ((run.ask = { what: 'copy', n: 1 }), '他眨了眨眼，你没有。') },
			{ label: '打碎右边的', hint: '得 2 张随机普通牌', go: (run) => `碎片里映着${offer(run, 1, [run.hero, 3])}和${offer(run, 1, [run.hero, 3])}。` }
		]
	},
	{
		id: 'dragon', name: '小火龙', art: 'guest-10', text: '它叉着腰：「想过去？先跟我的朋友比划比划！」',
		choices: [
			{ label: '比就比', hint: '打一个精英，赢了有宝物', go: (run) => (beginFight(run, 'elite'), '') },
			{ label: '请它吃饭', hint: '少一份便当，生命上限 +9', not: (run) => !run.snacks.length && '没带便当', go: (run) => (run.snacks.pop(), (run.max += 9), (run.hp += 9), '它教了你一个喷火的呼吸法。你喷不出火，但气更长了。') },
			{ label: '钻狗洞', hint: '掉 6 点生命', go: (run) => (lose(run, 6), '蹭掉一层皮，面子也蹭掉了一点。') }
		]
	},
	{
		id: 'fountain', name: '许愿喷泉', art: 'deco-fountain', text: '水底铺满了别人的愿望。',
		choices: [
			{ label: '投 20 金币', hint: '也许有回音，也许没有', not: poor(20), go: (run) => { gainGold(run, -20); const roll = dice(run)(); return roll < 0.25 ? `水面亮了一下，浮起${relic(run, [1, 2])}。` : roll < 0.6 ? `水里漂来一张牌：${offer(run, 2, [run.hero, 3])}。` : roll < 0.8 ? (heal(run, 15), '水溅到身上，暖暖的，回了 15 点生命。') : '扑通。然后就没有然后了。'; } },
			{ label: '捞几枚走', hint: '得 45 金币，牌里多一张「灼伤」', go: (run) => (gainGold(run, 45), gainCard(run, 'z-ember'), '有一枚特别烫，甩不掉。') },
			leave('你许了个不花钱的愿。')
		]
	},
	{
		id: 'robot', name: '迷路的机器人', art: 'deco-robot', text: '「嘀。我找不到家了。嘀。能不能跟你走一段？」',
		choices: [
			{ label: '带上它', hint: '得 110 金币，牌里多一个「漏洞」', go: (run) => (gainGold(run, 110), gainCard(run, 'z-bug'), '它把存款都给了你，也把它的毛病给了你。') },
			{ label: '给它画张地图', hint: '随机升级一张牌', go: (run) => `画着画着，自己也清楚了：${upSome(run, 1)}。` }
		]
	},
	{
		id: 'bee', name: '蜂后', art: 'guest-18', text: '「蜜有的是，」她说，「看你拿什么来换。」',
		choices: [
			{ label: '用 12 点生命换', hint: '得一件史诗宝物', not: weakened(12), go: (run) => (lose(run, 12), `被蜇了一圈，换来${relic(run, [3])}。`) },
			{ label: '买一罐，60 金币', hint: '生命上限 +6，回 20 点', not: poor(60), go: (run) => (gainGold(run, -60), (run.max += 6), heal(run, 26), '甜到了骨头里。') },
			leave()
		]
	},
	{
		id: 'ghost', name: '图书馆的幽灵', art: 'guest-16', text: '她推了推眼镜：「借书证呢？没有的话，帮我整理一下书架也行。」',
		choices: [
			{ label: '帮她整理', hint: '挑一张删掉，再随机升级一张', not: (run) => run.deck.length < 2 && '只剩一张牌了', go: (run) => { const up = upSome(run, 1); run.ask = { what: 'drop', n: 1 }; return `书架整齐了，脑子也整齐了：${up}。`; } },
			{ label: '偷偷带走一本', hint: '得一张稀有牌，掉 5 点生命', not: weakened(5), go: (run) => (lose(run, 5), `被书咬了一口，学会了${offer(run, 2, [run.hero])}。`) }
		]
	},
	{
		id: 'terminal', name: '深夜终端', art: 'deco-arcade', text: '一台半夜还亮着屏的旧终端，光标在报错行旁一闪一闪：「要热修，还是回滚重来？」',
		choices: [
			{
				label: '手写热补丁',
				hint: '挑一张升级（带「航线补给」免扣血，否则掉 5 生命）',
				not: (run) => (!choices(run, 'up').length && '都升过了') || (run.boon !== 'task' && weakened(5)(run)),
				go: (run) => {
					if (run.boon !== 'task') lose(run, 5);
					run.ask = { what: 'up', n: 1 };
					return run.boon === 'task' ? '今天刚练过手，几行补丁无伤过测！' : '敲完最后一行，揉了揉发酸的手腕。';
				}
			},
			{
				label: '回滚并重铸',
				hint: '挑一张牌重铸成高一阶的新牌',
				not: (run) => !choices(run, 'morph').length && '没有可重铸的牌',
				go: (run) => ((run.ask = { what: 'morph', n: 1 }), '旧分支清干净，冒出了一个更好的点子。')
			},
			{ label: '先打个补丁走人', hint: '得一张「补丁」', go: (run) => (gainCard(run, 'n-patch'), '「补丁」收进口袋，有备无患。') }
		]
	},
	{
		id: 'prompts', name: '羊皮提示卷', art: 'deco-books', text: '桌面堆着一摞写满咒语的提示词草稿，最上面写着：「请一步步思考……」',
		choices: [
			{
				label: '精简提示词',
				hint: '挑一张删掉，得 30 金币',
				not: (run) => run.deck.length < 2 && '只剩一张牌了',
				go: (run) => (gainGold(run, 30), (run.ask = { what: 'drop', n: 1 }), '删掉废话之后，思路瞬间清爽了不少。')
			},
			{
				label: '套用思维链',
				hint: '随机升级 2 张牌，牌里多一张「困惑」',
				go: (run) => (gainCard(run, 'z-fog'), `多想了三层，顿悟了${upSome(run, 2)}，也多了一点小困惑。`)
			},
			{
				label: '抄一段顺手的',
				hint: '得一张稀有牌（带精答或圆桌祝福时自带升级）',
				go: (run) => {
					const upgraded = run.boon === 'ask' || run.boon === 'discuss';
					return `记下了最顺手的一段：${offer(run, 2, [run.hero, 3], upgraded)}。`;
				}
			}
		]
	},
	{
		id: 'router', name: '星门分岔口', art: 'deco-dish', text: '路由牌吱呀呀转个不停，三条光缆分别亮着快车道、深潜道和默认道。',
		choices: [
			{
				label: '切进快车道',
				hint: '得一张「深呼吸」（带热机通道再得 35 金币）',
				go: (run) => {
					gainCard(run, 'n-breath');
					if (run.boon === 'gateway') {
						gainGold(run, 35);
						return '线路全绿一路畅通！顺手领了 35 金币和一张「深呼吸」。';
					}
					return '切换成功，收获一张 0 费「深呼吸」。';
				}
			},
			{
				label: '走深度研究线',
				hint: '花 45 金币，得一件稀有或史诗宝物',
				not: poor(45),
				go: (run) => (gainGold(run, -45), `在深潜回廊的尽头找到了${relic(run, [2, 3])}。`)
			},
			{ label: '稳妥默认路由', hint: '回 14 点生命', go: (run) => (heal(run, 14), '零报错抵达下一站，顺带歇了口气。') }
		]
	},
	{
		id: 'gallery', name: '暗房灵光墙', art: 'icon-album', text: '暗房里挂着几张刚显影的星港画作，色彩正微微往外溢出光点。',
		choices: [
			{
				label: '临摹一张绝招',
				hint: '复制一张牌（带「灵感泼墨」免扣血，否则掉 6 生命）',
				not: (run) => (!choices(run, 'copy').length && '没有可复制的牌') || (run.boon !== 'draw' && weakened(6)(run)),
				go: (run) => {
					if (run.boon !== 'draw') lose(run, 6);
					run.ask = { what: 'copy', n: 1 };
					return run.boon === 'draw' ? '今天画过图，笔触一气呵成！' : '蘸着微光拓印出一张一模一样的牌。';
				}
			},
			{
				label: '把废片兑成颜料',
				hint: '得 50 金币和一份随机便当',
				go: (run) => {
					gainGold(run, 50);
					const got = gainSnack(run, pick(snacks, dice(run)).id);
					if (!got) {
						gainGold(run, 20);
						return '包里装不下便当，老板多补了 20 金币。';
					}
					return '换来 50 金币，还蹭到一份热腾腾的暗房夜宵。';
				}
			},
			{ label: '欣赏一会儿就走', hint: '回 10 点生命', go: (run) => (heal(run, 10), '看了几幅好画，精神好了不少。') }
		]
	}
];
setEvents(stories.map((s) => s.id));
export const storyOf = (id: string) => stories.find((s) => s.id === id) ?? stories[0];
/** Choose: what came of it is written down; the stop is over once it was read. */
export function choose(run: Run, i: number) {
	const room = run.room;
	if (room?.kind !== 'event' || room.said) return;
	const one = storyOf(room.id).choices[i];
	if (!one || one.not?.(run)) return;
	const said = one.go(run);
	if (run.room === room) room.said = said;
}
