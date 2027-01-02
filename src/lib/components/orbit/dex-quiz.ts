/**
 * 战斗图鉴：每日认怪试炼（纯本地确定性出题，零模型调用）。
 * 答对立领星币并顺手点亮该怪物图鉴见闻，让图鉴从静态列表变成每天可玩的百科小挑战。
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { dayKey, hash, seeded, shuffle } from './rand';
import { addToday, atLeast, earn, today } from './save';
import { dexOf, styles } from './styles';

export const DEX_QUIZ_KEY = 'dex.quiz';
export const DEX_QUIZ_COINS = 80;

export interface DexQuizTarget {
	name: string;
	art: string;
	key: string;
	boss: boolean;
	styleId: string;
	styleName: string;
	styleAbout: string;
}

export interface DexQuiz {
	day: string;
	target: DexQuizTarget;
	options: string[];
}

export function dailyDexQuiz(day = dayKey()): DexQuiz {
	const pool: DexQuizTarget[] = styles.flatMap((style) =>
		dexOf(style).map((foe) => ({
			name: foe.name,
			art: foe.art,
			key: foe.key,
			boss: foe.boss,
			styleId: style.id,
			styleName: style.name,
			styleAbout: style.about
		}))
	);
	const rand = seeded(hash(`dex.quiz.${day}`));
	const target = pool[Math.floor(rand() * pool.length)];
	const sameWorld = pool.filter((f) => f.styleId === target.styleId && f.name !== target.name);
	const otherWorlds = pool.filter((f) => f.styleId !== target.styleId && f.name !== target.name);
	const decoys = [
		...shuffle(sameWorld, rand).slice(0, 2),
		...shuffle(otherWorlds, rand)
	]
		.map((f) => f.name)
		.filter((name, idx, arr) => name !== target.name && arr.indexOf(name) === idx)
		.slice(0, 3);
	return {
		day,
		target,
		options: shuffle([target.name, ...decoys], rand)
	};
}

export const dexQuizDone = (s: OrbitSave): boolean => today(s, DEX_QUIZ_KEY) > 0;

/** To be called inside `change`. Awards coins and unlocks the target foe in dex once per day. */
export function submitDexQuiz(s: OrbitSave, quiz: DexQuiz, picked: string): { correct: boolean; coins: number } {
	if (picked !== quiz.target.name) return { correct: false, coins: 0 };
	if (today(s, DEX_QUIZ_KEY) > 0) return { correct: true, coins: 0 };
	addToday(s, DEX_QUIZ_KEY);
	earn(s, DEX_QUIZ_COINS);
	atLeast(s, quiz.target.key, 1);
	return { correct: true, coins: DEX_QUIZ_COINS };
}
