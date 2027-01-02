/**
 * 星港大厅：汇总今日 HaloWebUI 真活在各玩法房间点亮的联动增益（Work Pulse），
 * 以及大厅穿戴宠物的真活上下文互动与每日首次轻抚彩蛋。纯函数（无 DOM）。
 */
import type { OrbitCrew, OrbitSave, TodayCounts } from '$lib/apis/hermes';
import { SPARK_KEY, workSparkOf } from './alchemy-mastery';
import { availableBoonsOf } from './deck-boons';
import { activeTidesOf } from './fishing-tide';
import { addToday, earn, today } from './save';
import { starterToolOf } from './squad-data';
import { unlockedTowerSupports } from './tower-synergy';
import type { Place } from './ui';
import { unlockedVoyageContracts } from './voyage-synergy';
import type { Wear } from './wear';

export interface WorkPulseItem {
	id: string;
	place: Place;
	label: string;
	detail: string;
	art: string;
}

export interface WorkPulseInput {
	save: OrbitSave;
	todayCounts: Partial<TodayCounts> | null | undefined;
	runningTasks: number;
	runningWork: number;
	crewBook: OrbitCrew | null;
	onDutyCount: number;
}

const DUTY_TEAM = 4;

export function workPulsesOf(input: WorkPulseInput): WorkPulseItem[] {
	const { save, todayCounts, runningTasks, runningWork, crewBook, onDutyCount } = input;
	const gatewayCallsToday = Object.values(crewBook?.calls?.today ?? {}).reduce((sum, row) => sum + (row.n ?? 0), 0);
	const out: WorkPulseItem[] = [];

	const boons = availableBoonsOf({
		today: todayCounts,
		runningTasks,
		crewBook
	});
	if (boons.length) {
		out.push({
			id: 'deck',
			place: 'deck',
			label: `秘境祝愿 ×${boons.length}`,
			detail: `已解锁「${boons[0].name}」${boons.length > 1 ? `等 ${boons.length} 项开局祝愿` : ''}`,
			art: 'bld-yard-1'
		});
	}

	const tool = starterToolOf({
		asks: todayCounts?.ask,
		tasks: todayCounts?.task,
		runningTasks,
		discussions: todayCounts?.discuss,
		papers: todayCounts?.paper,
		draws: (todayCounts?.draw ?? 0) + (todayCounts?.redraw ?? 0)
	});
	if (tool) {
		out.push({
			id: 'squad',
			place: 'squad',
			label: '演武赠装备',
			detail: `开局白送工作台装备「${tool.name}」`,
			art: 'squad-1'
		});
	}

	const tides = activeTidesOf({
		runningTasks,
		runningWork,
		today: todayCounts,
		crewBook
	});
	if (tides.length) {
		out.push({
			id: 'fishing',
			place: 'fishing',
			label: tides.length > 1 ? `${tides.length} 股星海潮汐` : tides[0].name,
			detail: tides.map((t) => t.name).join(' / '),
			art: 'fish-bluefin'
		});
	}

	const supports = unlockedTowerSupports(todayCounts, runningTasks, gatewayCallsToday);
	if (supports.length) {
		out.push({
			id: 'tower',
			place: 'tower',
			label: '塔防支援',
			detail: `可带「${supports[0].name}」${supports.length > 1 ? `等 ${supports.length} 项` : ''}`,
			art: 'tower-cannon'
		});
	}

	const contracts = unlockedVoyageContracts(todayCounts, runningTasks, gatewayCallsToday);
	if (contracts.length) {
		out.push({
			id: 'voyage',
			place: 'voyage',
			label: '远征契约',
			detail: `可带「${contracts[0].name}」${contracts.length > 1 ? `等 ${contracts.length} 项` : ''}`,
			art: 'ship-0'
		});
	}

	const spark = workSparkOf(todayCounts, today(save, SPARK_KEY) > 0);
	if (spark.available) {
		out.push({
			id: 'alchemy',
			place: 'alchemy',
			label: '炼金火种',
			detail: `来自今日${spark.source}，本锅 +10 分 +15 粉`,
			art: 'icon-cauldron'
		});
	}

	// the team bond 全员在岗 (gate-synergy.ts) asks for four
	if (onDutyCount >= DUTY_TEAM) {
		out.push({
			id: 'gate',
			place: 'gate',
			label: '全员在岗',
			detail: `${onDutyCount} 位在岗，挑 4 位去讨伐：攻击 +7%，开场能量 +12`,
			art: 'boss-fault-limit'
		});
	}

	return out;
}

// ---- 大厅装扮宠物互动 ----
export const PET_PAT_KEY = 'pet.pat';
export const PET_PAT_COINS = 20;

const PET_LINES: Record<string, string[]> = {
	'pet-hamster': ['腮帮子里替你攒着小星币呢，啾！', '转完一圈滚轮，港口也暖烘烘的。'],
	'pet-cat': ['喵呜，今天也来甲板晒会儿太阳吧。', '呼噜呼噜…顺手帮你把码头巡完啦。'],
	'pet-dog': ['汪！有新补给船靠岸我第一个摇尾巴！', '红领巾系好了，随时陪你出航！'],
	'pet-rabbit': ['竖起长耳朵听着呢，有活做完马上告诉你！', '嚼一口胡萝卜，今天灵感肯定超好。'],
	'pet-penguin': ['摇摇摆摆巡港中，今天潮水很稳喔！', '太空帽戴正啦，要去海边甩两杆吗？'],
	'pet-dragon': ['怀里这颗小星星，借你照亮今天的航线。', '呼出一小口暖气，星港炉灶不用点啦！']
};

export function petGreetingOf(
	pet: Wear,
	todayCounts: Partial<TodayCounts> | null | undefined,
	runningTasks: number,
	onDutyCount: number,
	step = 0
): string {
	const t = todayCounts ?? {};
	const contextLines: string[] = [];
	if (runningTasks > 0) contextLines.push(`后台还有 ${runningTasks} 艘任务船在飞呢，我蹲这儿替你守码头！`);
	if ((t.draw ?? 0) + (t.redraw ?? 0) > 0) contextLines.push('闻到画室的颜料香啦！今天新画的图，我都偷偷看过了。');
	if ((t.ask ?? 0) + (t.discuss ?? 0) > 0) contextLines.push('今天问答和圆桌聊得好热闹，秘境和塔防都给你备好支援啦。');
	if ((t.task ?? 0) > 0) contextLines.push('今天真任务收工漂亮，演武工具箱和秘境祝愿都亮灯了！');
	if (onDutyCount >= 2) contextLines.push(`现在有 ${onDutyCount} 位伙伴在岗值班${onDutyCount >= DUTY_TEAM ? '，带 4 位去讨伐能凑全员在岗羁绊！' : '，港里好热闹！'}`);
	const pool = [...contextLines, ...(PET_LINES[pet.id] ?? ['今天也要开心逛星港呀！'])];
	return pool[Math.abs(step) % pool.length];
}

/** To be called inside `change`. Awards daily first-pat bonus once per day. */
export function patPet(s: OrbitSave): number {
	if (today(s, PET_PAT_KEY) > 0) return 0;
	addToday(s, PET_PAT_KEY);
	earn(s, PET_PAT_COINS);
	return PET_PAT_COINS;
}
