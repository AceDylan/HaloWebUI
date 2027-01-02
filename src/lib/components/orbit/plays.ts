/** 我的眼光: every play that is woven into real work, where and when it comes up, and what one's own
 * eye has done in it so far. They appear only when a job gives the occasion, so this page is where
 * one finds out that they exist. */
import type { OrbitSave } from '$lib/apis/hermes';
import { num } from './save';
import type { PerkKind } from './perk';

export interface PlayOf {
	id: string;
	/** whose daily count it shares */
	kind: PerkKind;
	name: string;
	icon: string;
	/** when it comes up, and what one does */
	when: string;
	/** the page of it (a key of utils/destinations.ts, or 'chat' for home), and the address */
	page:
		| 'chat'
		| 'studio'
		| 'discuss'
		| 'video'
		| 'answer'
		| 'teams'
		| 'schedules'
		| 'toolbox'
		| 'files'
		| 'knowledge'
		| 'prompts';
	/** Where it can be met; empty: it comes up by itself in the work. */
	href: string;
	/** It lives in this dialog, not on a page. */
	open?: 'history' | 'inbox' | 'archived';
	/** what came of it so far; '' before the first time */
	told: (s: OrbitSave) => string;
}

const times = (s: OrbitSave, kind: PerkKind) => num(s, `perk.${kind}`);

export const plays: PlayOf[] = [
	{
		id: 'drill',
		kind: 'drill',
		name: '知识库探矿',
		icon: 'icon-drill',
		when: '打开一个知识库，写一句你真会问的，看它找出哪几段；哪份文件白传了、还缺什么资料，一眼看清。',
		page: 'knowledge',
		href: '/workspace/knowledge',
		told: (s) => (times(s, 'drill') ? `探过 ${times(s, 'drill')} 次` : '')
	},
	{
		id: 'memory-sort',
		kind: 'memory',
		name: '记忆盘点',
		icon: 'icon-chest',
		when: '设置的「记忆」里，把它记了很久的事一手五张看一遍：还对、过时了、很重要。',
		page: 'chat',
		href: '/settings/account',
		told: (s) => {
			const [kept, old] = [num(s, 'mem.kept'), num(s, 'mem.old')];
			return kept + old ? `看过 ${kept + old} 条，清掉 ${old} 条过时的` : '';
		}
	},
	{
		id: 'daylog',
		kind: 'daylog',
		name: '今天的航线',
		icon: 'planet-6',
		when: '晚上回星港，今天做完的事排成一条航线，点亮几颗就写成日志草稿。',
		page: 'schedules',
		href: '',
		told: (s) => (times(s, 'daylog') ? `写过 ${times(s, 'daylog')} 天` : '')
	},
	{
		id: 'errand',
		kind: 'errand',
		name: '真事卡',
		icon: 'icon-ticket',
		when: '玩到歇口气的时候，递来一件真等着你的小事：回一句话、挑一张图、归一条对话。',
		page: 'chat',
		href: '',
		told: (s) => (times(s, 'errand') ? `办过 ${times(s, 'errand')} 件` : '')
	},
	{
		id: 'blind-image',
		kind: 'blind',
		name: '蒙眼选图',
		icon: 'icon-mirror',
		when: '生图开着「对比」时，几张画先不写是谁画的，挑中再揭晓。',
		page: 'studio',
		href: '/workspace/images?tab=workbench',
		told: (s) => (num(s, 'blind.i') ? `挑过 ${num(s, 'blind.i')} 次` : '')
	},
	{
		id: 'blind-chat',
		kind: 'blind',
		name: '聊天蒙眼比',
		icon: 'icon-mirror',
		when: '几个模型一起回答，或打开「并排对比」时，点「蒙眼比」先遮住名字再挑。',
		page: 'chat',
		href: '/',
		told: (s) => (num(s, 'blind.c') ? `挑过 ${num(s, 'blind.c')} 次` : '')
	},
	{
		id: 'quiz',
		kind: 'quiz',
		name: '真题擂台',
		icon: 'squad-1',
		when: '小队演武的训练场里，拿你真问过的题考两个模型，蒙着名字挑；攒够几场就知道哪类题该用谁。',
		page: 'chat',
		href: '',
		told: (s) => (times(s, 'quiz') ? `打过 ${times(s, 'quiz')} 场` : '')
	},
	{
		id: 'blind-answer',
		kind: 'blind',
		name: '蒙眼挑答案',
		icon: 'icon-orb',
		when: '讨论选「各自回答」或「独立评审」，打开「蒙眼挑」，几份答案先叫甲、乙、丙。',
		page: 'discuss',
		href: '/discuss',
		told: (s) => (num(s, 'blind.d') ? `挑过 ${num(s, 'blind.d')} 次` : '')
	},
	{
		id: 'card',
		kind: 'card',
		name: '举牌当裁判',
		icon: 'icon-hand',
		when: '圆桌讨论和正反辩论进行时，对着发言举牌，下一位要先回应；结束后逐条回看。',
		page: 'discuss',
		href: '/discuss',
		told: (s) => (times(s, 'card') ? `回看过 ${times(s, 'card')} 场` : '')
	},
	{
		id: 'side',
		kind: 'side',
		name: '辩论先选边',
		icon: 'icon-table',
		when: '正反辩论开场时先说信哪边，听完再选一次。',
		page: 'discuss',
		href: '/discuss',
		told: (s) => (num(s, 'side.n') ? `选过 ${num(s, 'side.n')} 场，听完改主意 ${num(s, 'side.moved')} 场` : '')
	},
	{
		id: 'check',
		kind: 'check',
		name: '抽查出处',
		icon: 'icon-paper',
		when: '联网查过资料的精答写完后，抽几句和网页摘录对着看。',
		page: 'answer',
		href: '/answer',
		told: (s) => (times(s, 'check') ? `抽查过 ${times(s, 'check')} 份，揪出 ${num(s, 'check.no')} 句对不上` : '')
	},
	{
		id: 'dig',
		kind: 'dig',
		name: '点亮没查清的',
		icon: 'icon-star',
		when: '深度研究的报告写着「还没查清」时，挑一题补查，查清就点亮一颗星。',
		page: 'answer',
		href: '/answer',
		told: (s) => (times(s, 'dig') ? `点亮过 ${times(s, 'dig')} 颗` : '')
	},
	{
		id: 'hunt',
		kind: 'hunt',
		name: '找茬审片',
		icon: 'feat-film',
		when: '成片做好、自动审片找到问题时，自己先看一遍，觉得不对就按一下，再对答案。',
		page: 'video',
		href: '/workspace/videos?tab=library',
		told: (s) => (times(s, 'hunt') ? `审过 ${times(s, 'hunt')} 部，一起找到 ${num(s, 'hunt.hit')} 处，只有你看出来 ${num(s, 'hunt.mine')} 处` : '')
	},
	{
		id: 'bet',
		kind: 'bet',
		name: '押一关',
		icon: 'icon-ticket',
		when: '协作还有两关以上没打完时，押哪一关会被打回重做。',
		page: 'teams',
		href: '/teams',
		told: (s) => (times(s, 'bet') ? `押过 ${times(s, 'bet')} 次，押中 ${num(s, 'bet.hit')} 次` : '')
	},
	{
		id: 'bingo',
		kind: 'bingo',
		name: '任务验收宾果',
		icon: 'icon-blueprint',
		when: '后台任务交回报告后，照着你原来的要求逐条打勾，漏掉的一键带回去补。',
		page: 'chat',
		href: '',
		told: (s) =>
			times(s, 'bingo')
				? `核对过 ${times(s, 'bingo')} 份任务${num(s, 'bingo.caught') ? `，揪出 ${num(s, 'bingo.caught')} 项遗漏` : ''}`
				: ''
	},
	{
		id: 'xrev',
		kind: 'xrev',
		name: '交叉复核战绩',
		icon: 'icon-trophy',
		when: '让另一位助手复核报告后，说一声它有没有抓到真问题，给它记一笔战绩。',
		page: 'chat',
		href: '',
		told: (s) => (times(s, 'xrev') ? `评价过 ${times(s, 'xrev')} 次交叉复核` : '')
	},
	{
		id: 'pmatch',
		kind: 'pmatch',
		name: '图词连连看',
		icon: 'icon-album',
		when: '等图或逛图库时，拿自己以前的画玩配对、猜词、看局部认画。',
		page: 'studio',
		href: '/workspace/images?tab=workbench',
		told: (s) => (num(s, 'pmatch.rounds') ? `玩过 ${num(s, 'pmatch.rounds')} 局，赢了 ${num(s, 'pmatch.wins')} 局` : '')
	},
	{
		id: 'intel',
		kind: 'intel',
		name: '精答情报官',
		icon: 'icon-orb',
		when: '精答还在查网页时，先给 3 份资料贴标记，答完看它有没有用上。',
		page: 'answer',
		href: '/answer',
		told: (s) =>
			num(s, 'intel.runs')
				? `参与 ${num(s, 'intel.runs')} 次，标过 ${num(s, 'intel.picks')} 份资料（命中 ${num(s, 'intel.hits')} 份）`
				: ''
	},
	{
		id: 'auto-tower',
		kind: 'tower',
		name: '塔台预判',
		icon: 'icon-map',
		when: '自动分流还在想交给谁时，先猜一下；派错了就指一个对的，它会记住，同类的事下次少派错。',
		page: 'chat',
		href: '/auto',
		told: (s) =>
			num(s, 'tower.guess')
				? `预判 ${num(s, 'tower.guess')} 次（命中 ${num(s, 'tower.hit')} 次）`
				: times(s, 'tower')
					? `评价过 ${times(s, 'tower')} 次分流`
					: ''
	},
	{
		id: 'ship-inspect',
		kind: 'inspect',
		name: '验船安检',
		icon: 'icon-shield',
		when: '协作台看代码变更时，风险高的文件排在前面，逐个放行或标疑，标疑的合成一张返工单交给负责人。',
		page: 'teams',
		href: '/teams',
		told: (s) =>
			times(s, 'inspect')
				? `验船 ${times(s, 'inspect')} 次，检过 ${num(s, 'inspect.files')} 个文件${num(s, 'inspect.flagged') ? `（标疑 ${num(s, 'inspect.flagged')} 处）` : ''}`
				: ''
	},
	{
		id: 'cron-fleet',
		kind: 'fleet',
		name: '物流救船',
		icon: 'bld-cargo-0',
		when: '定时任务没跑成，船就停在半路：在定时任务页或星际物流里再发一船、先停航，或者派人去查。',
		page: 'schedules',
		href: '/workspace/schedules',
		told: (s) => (times(s, 'fleet') ? `救回 ${times(s, 'fleet')} 船` : times(s, 'patrol') ? `巡过 ${times(s, 'patrol')} 天` : '')
	},
	{
		id: 'quote-catch',
		kind: 'quote',
		name: '金句捕手',
		icon: 'icon-star',
		when: '讨论进行时押最多 3 条会写进结论的发言，结论出来看有没有相近的说法。',
		page: 'discuss',
		href: '/discuss',
		told: (s) =>
			times(s, 'quote')
				? `验真 ${times(s, 'quote')} 场，押过 ${num(s, 'quote.picks')} 条（对上 ${num(s, 'quote.hits')} 条）`
				: ''
	},
	{
		id: 'video-clapper',
		kind: 'clapper',
		name: '片场场记',
		icon: 'feat-film',
		when: '等视频时先记下想盯的地方，成片后逐项核对，不满意的合成返工意见。',
		page: 'video',
		href: '/workspace/videos',
		told: (s) =>
			times(s, 'clapper')
				? `导演验片 ${times(s, 'clapper')} 部${num(s, 'clapper.fixes') ? `，揪出 ${num(s, 'clapper.fixes')} 处返工` : ''}`
				: ''
	},
	{
		id: 'digest-scout',
		kind: 'scout',
		name: '情报拆包',
		icon: 'icon-paper',
		when: '链接要点出来后，挑 1–3 条最有用的，复制走或接着追问。',
		page: 'toolbox',
		href: '/workspace/links',
		told: (s) =>
			times(s, 'scout')
				? `拆包 ${times(s, 'scout')} 份，收进 ${num(s, 'scout.picks')} 条精选情报`
				: ''
	},
	{
		id: 'chat-sort',
		kind: 'sort',
		name: '对话分拣快闪赛',
		icon: 'icon-parcel',
		when: '在「全部对话」里把没归类的旧对话快速分进文件夹，分错能撤回。',
		page: 'chat',
		href: '',
		open: 'history',
		told: (s) =>
			num(s, 'sort.moved')
				? `已分拣 ${num(s, 'sort.moved')} 条对话（最高连击 x${num(s, 'sort.best') || 1}）`
				: ''
	},
	{
		id: 'plan-audit',
		kind: 'audit',
		name: '出征沙盘体检',
		icon: 'icon-blueprint',
		when: '协作台批准计划前先看一遍漏洞，比如没安排测试，一键写进修改意见。',
		page: 'teams',
		href: '/teams',
		told: (s) =>
			times(s, 'audit')
				? `战前点兵 ${times(s, 'audit')} 次${num(s, 'audit.flagged') ? `，揪出 ${num(s, 'audit.flagged')} 处隐患` : ''}`
				: ''
	},
	{
		id: 'inbox-sweep',
		kind: 'sweep',
		name: '舰桥清舱值班',
		icon: 'icon-crate',
		when: '任务收件箱里有事等你时，把待处理和没看的都清完，每天能领一次。',
		page: 'chat',
		href: '',
		open: 'inbox',
		told: (s) => (times(s, 'sweep') ? `累计清舱值班 ${times(s, 'sweep')} 天` : '')
	},
	{
		id: 'fault-doctor',
		kind: 'medic',
		name: '星舰急诊室',
		icon: 'icon-hammer',
		when: 'Hermes 回复中断时，说明大概是什么原因、先点哪个按钮最稳。',
		page: 'chat',
		href: '',
		told: (s) => (times(s, 'medic') ? `完成急诊排障 ${times(s, 'medic')} 次` : '')
	},
	{
		id: 'prompt-forge',
		kind: 'forge',
		name: '暗房配方预热',
		icon: 'icon-cauldron',
		when: '等图时挑几张牌拼提示词，或在灵感库拆一次三选一盲盒。',
		page: 'studio',
		href: '/workspace/images?tab=workbench',
		told: (s) => (times(s, 'forge') ? `调配配方 / 拆盲盒 ${times(s, 'forge')} 次` : '')
	},
	{
		id: 'memory-vault',
		kind: 'vault',
		name: '记忆舱安全换舱',
		icon: 'icon-battery',
		when: '长对话快装满时，点「总结后在新对话继续」，不丢前面聊的。',
		page: 'chat',
		href: '',
		told: (s) => (times(s, 'vault') ? `安全换舱续航 ${times(s, 'vault')} 次` : '')
	},
	{
		id: 'web-scout',
		kind: 'source',
		name: '联网信源雷达',
		icon: 'cargo-beacon',
		when: '展开联网来源时，看哪些是官方、哪些要留意，把存疑的拿去追问。',
		page: 'chat',
		href: '',
		told: (s) =>
			times(s, 'source')
				? `质检 ${times(s, 'source')} 组信源（采信 ${num(s, 'source.trusted')} · 存疑 ${num(s, 'source.doubted')}）`
				: ''
	},
	{
		id: 'selection-verify',
		kind: 'verify',
		name: '选句证物官',
		icon: 'icon-glass',
		when: '选中一句话核实完，盖个章记下真假，要改的一键填进输入框。',
		page: 'chat',
		href: '',
		told: (s) =>
			times(s, 'verify')
				? `核验 ${times(s, 'verify')} 处选句${num(s, 'verify.bugs') ? `，揪出 ${num(s, 'verify.bugs')} 处偏差` : ''}`
				: ''
	},
	{
		id: 'cargo-audit',
		kind: 'cargo',
		name: '星港货舱盘点师',
		icon: 'bld-cargo-0',
		when: '在「我的文件」里找出占地方的大文件和重名文件，顺手整理。',
		page: 'files',
		href: '/workspace/files',
		told: (s) =>
			times(s, 'cargo')
				? `货舱盘点 ${times(s, 'cargo')} 天，整理过 ${num(s, 'cargo.touched')} 份文件`
				: ''
	},
	{
		id: 'toolbox-craft',
		kind: 'craft',
		name: '星港维修工坊',
		icon: 'bld-forge-0',
		when: '小工具做完一步，文件直接送去下一个工具；走过三站能存成流水线，下次照着走。',
		page: 'toolbox',
		href: '/workspace/toolbox',
		told: (s) =>
			times(s, 'craft')
				? `工坊加工 ${times(s, 'craft')} 次${num(s, 'craft.saved_kb') ? `，累计减重 ${num(s, 'craft.saved_kb')} KB` : ''}`
				: ''
	},
	{
		id: 'mission-debrief',
		kind: 'debrief',
		name: '远征结案授勋台',
		icon: 'feat-podium',
		when: '协作任务交付后给出 S/A/B/C 评级，选一位 MVP，没达标的合成清单。',
		page: 'teams',
		href: '/teams',
		told: (s) =>
			times(s, 'debrief')
				? `结案授勋 ${times(s, 'debrief')} 次${num(s, 'debrief.s') ? `（S 级 ${num(s, 'debrief.s')} 次）` : ''}`
				: ''
	},
	{
		id: 'voyage-log',
		kind: 'logbook',
		name: '航线黑匣子',
		icon: 'icon-book',
		when: '在长对话的「对话目录」里，一键跳到报告、长回答和代码。',
		page: 'chat',
		href: '',
		told: (s) =>
			times(s, 'logbook')
				? `归档 ${times(s, 'logbook')} 条长对话，定位 ${num(s, 'logbook.jumps')} 个高能航点`
				: ''
	},
	{
		id: 'prep-polish',
		kind: 'prep',
		name: '剧本与配方打磨台',
		icon: 'icon-mix',
		when: '生图或视频工作台增强完提示词，说一声用不用，记下你的采纳率。',
		page: 'studio',
		href: '/workspace/images?tab=workbench',
		told: (s) =>
			times(s, 'prep')
				? `评价过 ${times(s, 'prep')} 次增强（直接采纳 ${num(s, 'prep.accept')} 次）`
				: ''
	},
	{
		id: 'tool-chain',
		kind: 'chain',
		name: '机舱工具连招仪',
		icon: 'icon-bolt',
		when: '展开一串工具调用时，看成功了几步，出错的一键填进输入框让它补做。',
		page: 'chat',
		href: '',
		told: (s) =>
			times(s, 'chain')
				? `带去排查过 ${times(s, 'chain')} 轮出错的工具链`
				: ''
	},
	{
		id: 'archive-dig',
		kind: 'digchat',
		name: '尘封星库考古台',
		icon: 'icon-chest',
		when: '在「已归档对话」里随手挖一条旧对话，重温或放回列表。',
		page: 'chat',
		href: '',
		open: 'archived',
		told: (s) =>
			times(s, 'digchat')
				? `考古 ${times(s, 'digchat')} 次旧对话${num(s, 'digchat.recalled') ? `，召回 ${num(s, 'digchat.recalled')} 条` : ''}`
				: ''
	},
	{
		id: 'radio-deck',
		kind: 'radio',
		name: '星际无线电对讲舱',
		icon: 'icon-mic',
		when: '挂断后倒带一次，理出说定了什么、要做什么、还没说完的；要做的能直接派出去或记进日志。',
		page: 'chat',
		href: '/',
		told: (s) =>
			times(s, 'radio')
				? `通联 ${times(s, 'radio')} 次，共聊 ${num(s, 'radio.turns')} 轮${num(s, 'radio.jobs') ? ` · 派活 ${num(s, 'radio.jobs')} 件` : ''}`
				: ''
	},
	{
		id: 'pilot-license',
		kind: 'license',
		name: '星舰驾驶执照月报',
		icon: 'feat-voyage',
		when: '在设置的「我的用量」里，看近 30 天用量换来的执照等级。',
		page: 'chat',
		href: '/settings/account',
		told: (s) =>
			num(s, 'license.max_lv')
				? `看过 ${s.own.filter((id) => id.startsWith('lic.')).length || 1} 个月的执照（最高 Lv.${num(s, 'license.max_lv')}）`
				: ''
	},
	{
		id: 'prompt-deck',
		kind: 'deck',
		name: '指令卡组工坊',
		icon: 'icon-pack',
		when: '在「提示词」页把常说的话铸成提示词，抽到的牌直接打进新对话；一个月没用的放到待回炉。',
		page: 'prompts',
		href: '/workspace/prompts',
		told: (s) =>
			times(s, 'deck')
				? `出牌 ${times(s, 'deck')} 次${num(s, 'deck.cast') ? ` · 铸成 ${num(s, 'deck.cast')} 张` : ''}`
				: ''
	}
];
