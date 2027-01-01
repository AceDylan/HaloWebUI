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
	page: 'chat' | 'studio' | 'discuss' | 'video' | 'answer' | 'teams';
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
	}
];
