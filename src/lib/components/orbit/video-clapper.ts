/**
 * 等片时想盯的地方 (part of 找茬审片): while a video is being made one writes down 1-4 things to
 * look at (字幕 / 音画 / 画面 / 配乐 / 片头 / 自定义). They lie next to the player when it is watched
 * (VideoHunt.svelte): one press marks the place with the reason. A film without 自动审片's list is
 * gone through on its card instead, and what has to change goes into 再改一版, never by itself.
 */
import { pilotOf } from './pilots';
import { syncedRows } from './synced';

export type CheckVerdict = 'pending' | 'ok' | 'fix';

export interface DirectorCheck {
	id: string;
	tag: string;
	label: string;
	verdict: CheckVerdict;
}

export interface ClapperPreset {
	id: string;
	tag: string;
	label: string;
}

export const MAX_DIRECTOR_CHECKS = 4;

export const CLAPPER_PRESETS: ClapperPreset[] = [
	{ id: 'sub', tag: '字幕', label: '字幕有无错字、漏字或断行遮挡' },
	{ id: 'sync', tag: '音画', label: '配音节奏与镜头切换是否对拍' },
	{ id: 'art', tag: '画面', label: '人物/物体有无穿帮或畸变' },
	{ id: 'bgm', tag: '配乐', label: '背景音乐音量是否盖过解说' },
	{ id: 'hook', tag: '片头', label: '前 3 秒是否抓人、标题位置清楚' },
	{ id: 'end', tag: '片尾', label: '结尾收束和封面风格是否一致' }
];

export interface ClapperStageInfo {
	take: string;
	sceneLabel: string;
	slateNote: string;
	pilotIdx: number;
	progressPct: number;
}

export interface VideoTaskLike {
	chatId: string;
	title?: string;
	state: string;
	maker?: string;
	round?: number;
	steps?: number;
	now?: string;
	review?: { findings: readonly unknown[] } | null;
}

const STORAGE_KEY = 'halo.orbit.clapper.v1';
const MAX_TASKS = 30;

export function clapperTaskKey(chatId: string, round = 0): string {
	return `${chatId}:r${round}`;
}

export function clapperStageOf(task: VideoTaskLike): ClapperStageInfo {
	const takeNum = Math.max(1, (task.round ?? 0) + 1);
	const take = `TAKE ${String(takeNum).padStart(2, '0')}`;
	const pilotIdx = pilotOf(task.maker || '');
	const now = (task.now || '').toLowerCase();

	if (task.state === 'done') {
		return { take, sceneLabel: '成片做好了', slateNote: '等片时想盯的地方，看一遍，要改的点一下', pilotIdx, progressPct: 100 };
	}
	if (task.state === 'replied') {
		return { take, sceneLabel: '小样定妆中', slateNote: '导演先看小样，确认风格再大场开拍', pilotIdx, progressPct: 45 };
	}
	if (task.state === 'failed' || task.state === 'stopped') {
		return { take, sceneLabel: '片场暂停', slateNote: '记下的几处还留着', pilotIdx, progressPct: 0 };
	}
	if (/审片|review|检查|核对/.test(now)) {
		return { take, sceneLabel: '后期审片室', slateNote: '正在自动巡检画面和音画同步', pilotIdx, progressPct: 88 };
	}
	if (/合成|剪辑|渲染|ffmpeg|remotion|导出/.test(now)) {
		return { take, sceneLabel: '主片剪辑渲染', slateNote: '镜头正在拼装压制，先记下一会儿想盯的地方', pilotIdx, progressPct: 72 };
	}
	if (/图|画面|分镜|小样|封面/.test(now)) {
		return { take, sceneLabel: '美术分镜拍摄', slateNote: '正在逐帧生成视觉素材', pilotIdx, progressPct: 52 };
	}
	if (/配音|语音|音频|音乐|bgm|卡点/.test(now)) {
		return { take, sceneLabel: '录音棚配音配乐', slateNote: '正在调声线、节奏与背景乐', pilotIdx, progressPct: 35 };
	}
	const stepBoost = Math.min(80, 18 + (task.steps ?? 0) * 3);
	return {
		take,
		sceneLabel: '剧本筹备开拍',
		slateNote: '趁还在做，先点 1 到 4 处一会儿想盯的地方',
		pilotIdx,
		progressPct: stepBoost
	};
}

interface StoredClapper {
	checks: DirectorCheck[];
	updatedAt: number;
}

const { read: readStore, write: writeStore } = syncedRows<StoredClapper>('play.clapper', STORAGE_KEY, MAX_TASKS, (row) => row.updatedAt);

export function loadClapperChecks(key: string): DirectorCheck[] {
	if (!key) return [];
	return readStore()[key]?.checks ?? [];
}

export function saveClapperChecks(key: string, checks: DirectorCheck[]) {
	if (!key) return;
	const map = readStore();
	map[key] = { checks: checks.slice(0, MAX_DIRECTOR_CHECKS), updatedAt: Date.now() };
	writeStore(map);
}

export function togglePresetCheck(checks: DirectorCheck[], preset: ClapperPreset): DirectorCheck[] {
	if (checks.some((c) => c.id === preset.id)) {
		return checks.filter((c) => c.id !== preset.id);
	}
	if (checks.length >= MAX_DIRECTOR_CHECKS) return checks;
	return [...checks, { id: preset.id, tag: preset.tag, label: preset.label, verdict: 'pending' }];
}

export function addCustomCheck(checks: DirectorCheck[], text: string): DirectorCheck[] {
	const clean = text.trim().slice(0, 60);
	if (!clean || checks.length >= MAX_DIRECTOR_CHECKS) return checks;
	if (checks.some((c) => c.label === clean)) return checks;
	const id = `custom-${Date.now().toString(36)}-${checks.length}`;
	return [...checks, { id, tag: '自定', label: clean, verdict: 'pending' }];
}

export function buildClapperRevision(title: string, checks: DirectorCheck[]): string {
	const fixes = checks.filter((c) => c.verdict === 'fix');
	if (!fixes.length) return '';
	const lines = fixes.map((c, i) => `${i + 1}. [${c.tag}] ${c.label}`);
	return `成片${title ? `「${title}」` : ''}验片发现以下 ${fixes.length} 处需要返工调整：\n${lines.join('\n')}`;
}

/** In the words of 找茬's own reasons where there is one, so that 常改的地方 counts it too. */
const AS_REASON: Record<string, string> = { sub: '字幕错', sync: '画面和旁白对不上', bgm: '声音不对' };
export const reasonOfCheck = (check: DirectorCheck) => AS_REASON[check.id] ?? check.label;
/** Those of one's own list that no mark is about. */
export const unmarked = (checks: readonly DirectorCheck[], marks: readonly { text: string }[]) =>
	checks.filter((check) => !marks.some((mark) => mark.text.includes(reasonOfCheck(check))));
