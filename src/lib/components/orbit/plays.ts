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
		| 'prompts';
	href: string;
	/** what came of it so far; '' before the first time */
	told: (s: OrbitSave) => string;
}

const times = (s: OrbitSave, kind: PerkKind) => num(s, `perk.${kind}`);

export const plays: PlayOf[] = [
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
		when: '普通对话多模型同问或打开「并排对比」时，点「蒙眼比」遮住模型名挑出更好的一版。',
		page: 'chat',
		href: '/',
		told: (s) => (num(s, 'blind.c') ? `挑过 ${num(s, 'blind.c')} 次` : '')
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
		when: '后台任务报告回来后，把原要求和勾选建议变成验收卡逐项核对，漏做一键带回补充。',
		page: 'chat',
		href: '/',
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
		when: '一位船员复核另一位船员的报告后，一键评价是否抓到硬伤，累计审稿功勋。',
		page: 'chat',
		href: '/',
		told: (s) => (times(s, 'xrev') ? `评价过 ${times(s, 'xrev')} 次交叉复核` : '')
	},
	{
		id: 'pmatch',
		kind: 'pmatch',
		name: '图词连连看',
		icon: 'icon-album',
		when: '生图暗房等待或图库寻宝里，用自己的历史作品和提示词玩配对、遮词或局部找图。',
		page: 'studio',
		href: '/workspace/images?tab=workbench',
		told: (s) => (num(s, 'pmatch.rounds') ? `玩过 ${num(s, 'pmatch.rounds')} 局，赢了 ${num(s, 'pmatch.wins')} 局` : '')
	},
	{
		id: 'intel',
		kind: 'intel',
		name: '精答情报官',
		icon: 'icon-orb',
		when: '精答探测网页信标时贴 3 枚情报标记，答完揭晓引用命中并可直接拿存疑资料追问。',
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
		when: '自动分流判去向时先猜会派给谁，落地揭晓默契并评价派得准不准。',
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
		when: '协作台看代码变更时自动标出高风险文件，逐个盖章放行或标疑并汇总返工单。',
		page: 'teams',
		href: '/teams',
		told: (s) =>
			times(s, 'inspect')
				? `验船 ${times(s, 'inspect')} 次，检过 ${num(s, 'inspect.files')} 个文件${num(s, 'inspect.flagged') ? `（标疑 ${num(s, 'inspect.flagged')} 处）` : ''}`
				: ''
	},
	{
		id: 'cron-fleet',
		kind: 'patrol',
		name: '巡航巡检',
		icon: 'bld-cargo-0',
		when: '定时任务台查看舰队出勤率与航线勋章，故障航线一键生成排查单，每天打卡一次。',
		page: 'schedules',
		href: '/workspace/schedules',
		told: (s) => (times(s, 'patrol') ? `累计巡舱 ${times(s, 'patrol')} 天` : '')
	},
	{
		id: 'quote-catch',
		kind: 'quote',
		name: '金句捕手',
		icon: 'icon-star',
		when: '多模型讨论进行中押最多 3 条发言进结论，主持写完自动验真，漏掉的一键填追问。',
		page: 'discuss',
		href: '/discuss',
		told: (s) =>
			times(s, 'quote')
				? `验真 ${times(s, 'quote')} 场，押过 ${num(s, 'quote.picks')} 条（采纳 ${num(s, 'quote.hits')} 条）`
				: ''
	},
	{
		id: 'video-clapper',
		kind: 'clapper',
		name: '片场场记',
		icon: 'feat-film',
		when: '视频生成等待时在场记板预埋审片关注点，成片后逐项核对并一键汇总返工意见。',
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
		when: '链接要点解析时看 4 阶破译进度，出完要点顺手挑 1–3 条核心干货复制或接着追问。',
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
		when: '在「全部对话」弹窗里把未归类的旧对话按提示一键分拣进文件夹，支持连击与撤回。',
		page: 'chat',
		href: '/',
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
		when: '协作台批准计划前自动扫出缺测试、单点过载或未审查等盲区，一键带入重规划意见。',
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
		when: '在任务收件箱里把待处理和未读结果清零，每天可领一次舰桥清舱值班奖。',
		page: 'chat',
		href: '/',
		told: (s) => (times(s, 'sweep') ? `累计清舱值班 ${times(s, 'sweep')} 天` : '')
	},
	{
		id: 'fault-doctor',
		kind: 'medic',
		name: '星舰急诊室',
		icon: 'icon-hammer',
		when: 'Hermes 后台回复报错中断时自动诊断病因、指明最稳恢复按钮，动手抢修给排障补贴。',
		page: 'chat',
		href: '/',
		told: (s) => (times(s, 'medic') ? `完成急诊排障 ${times(s, 'medic')} 次` : '')
	},
	{
		id: 'prompt-forge',
		kind: 'forge',
		name: '暗房配方预热',
		icon: 'icon-cauldron',
		when: '聊天生图等待期挑手牌拼增强提示词，或在灵感库拆三选一灵感盲盒直接带进工作台。',
		page: 'studio',
		href: '/workspace/images?tab=workbench',
		told: (s) => (times(s, 'forge') ? `调配配方 / 拆盲盒 ${times(s, 'forge')} 次` : '')
	},
	{
		id: 'memory-vault',
		kind: 'vault',
		name: '记忆舱安全换舱',
		icon: 'icon-battery',
		when: '长对话上下文快满时在仪表盘查看舱压等级，高压区点击「总结后在新对话继续」领安全换舱奖。',
		page: 'chat',
		href: '/',
		told: (s) => (times(s, 'vault') ? `安全换舱续航 ${times(s, 'vault')} 次` : '')
	},
	{
		id: 'web-scout',
		kind: 'source',
		name: '联网信源雷达',
		icon: 'cargo-beacon',
		when: '普通对话联网搜索展开来源时按域名分舱评级，标出采信或存疑并一键生成核查追问。',
		page: 'chat',
		href: '/',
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
		when: '划词核实或追问时看 4 阶取证进度，完成后盖章判定并可一键复制修正追问。',
		page: 'chat',
		href: '/',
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
		when: '在「我的文件」查看货舱配比与大件/同名线索，手动选中或收藏整理后打卡领每日盘点奖。',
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
		when: '在工具箱使用 12 件小工具点亮工坊图鉴，图片压缩还能统计累计减重燃料与最高压缩率。',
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
		when: '协作台交付报告页自动评定 S/A/B/C 结案评级，选本场 MVP 并汇总未达标项领结案星币。',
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
		when: '在长对话「对话目录」一键跳到报告、长答或代码高能航点，摘录归档领黑匣子星币。',
		page: 'chat',
		href: '/',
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
		when: '生图或视频工作台运行「需求/提示词增强」时看工序进度，完成后评价是否采纳并统计采纳率。',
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
		when: '对话里展开多步工具调用时查看动作构成与成功率，异常步骤一键复制排查单并签收日志。',
		page: 'chat',
		href: '/',
		told: (s) =>
			times(s, 'chain')
				? `签收 ${times(s, 'chain')} 轮工具链，累计核对 ${num(s, 'chain.steps')} 步操作`
				: ''
	},
	{
		id: 'archive-dig',
		kind: 'digchat',
		name: '尘封星库考古台',
		icon: 'icon-chest',
		when: '在「已归档对话」弹窗盲挖一条旧记忆，一键跳转重温或手动召回列表领考古星币。',
		page: 'chat',
		href: '/',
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
		when: '实时语音通话中实时展示频段与信号格，结束后一键复制通联纪要并签收通联日志。',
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
		when: '在设置「我的用量」把近 30 天回复、Token 和主力座驾评成舰长执照，每月签注领津贴。',
		page: 'chat',
		href: '/settings/account',
		told: (s) =>
			times(s, 'license')
				? `签注过 ${times(s, 'license')} 个月执照（最高 Lv.${num(s, 'license.max_lv') || 1}）`
				: ''
	},
	{
		id: 'prompt-deck',
		kind: 'deck',
		name: '指令卡组工坊',
		icon: 'icon-pack',
		when: '在「提示词」页查看卡组变量与配装度，手气抽一卡快速复制试跑（空库自带精选模板）。',
		page: 'prompts',
		href: '/workspace/prompts',
		told: (s) =>
			times(s, 'deck')
				? `工坊抽卡试跑 ${times(s, 'deck')} 次`
				: ''
	}
];
