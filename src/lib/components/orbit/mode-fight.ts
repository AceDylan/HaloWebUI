/** 精答 / 讨论 / 生图 … as a fight: every step of the run is one foe, the last one the big one. All
 * of it is read off the steps and read-outs its console already has (starcore/run-model.ts). */
import { currentStep, type RunKind, type RunStep, type TelemetryItem } from '$lib/components/starcore/run-model';
import { type Blow, FAILED_COLOR, type FightView, foeAt, skyOf } from './battle';
import { hash } from './rand';

/** who works on it (static/port/squad-<n>) and what is thrown */
const CAST: Record<RunKind, { who: Array<[number, string]>; icon: string; color: string }> = {
	answer: { who: [[9, '研究员']], icon: 'icon-paper', color: '#6fd9ff' },
	discuss: { who: [[8, '主持'], [7, '正方'], [9, '反方']], icon: 'icon-mic', color: '#c3aaff' },
	image: { who: [[5, '画师']], icon: 'icon-star', color: '#ff95c5' },
	video: { who: [[10, '剪辑']], icon: 'icon-rocket', color: '#ffb94a' },
	team: { who: [[0, '规划'], [1, '开发'], [3, '审阅']], icon: 'icon-hammer', color: '#9bee78' },
	auto: { who: [[8, '调度']], icon: 'icon-orb', color: '#fff0bd' }
};

const indexOf = (steps: RunStep[]) => Math.max(0, steps.indexOf(currentStep(steps) as RunStep));
const over = (s: RunStep) => s.state === 'done' || s.state === 'skipped';

export const castOf = (kind: RunKind, steps: RunStep[]) => {
	const { who } = CAST[kind];
	const on = indexOf(steps) % who.length;
	return who.map(([n, name], i) => ({ art: `squad-${n}`, name, state: i === on ? ('on' as const) : ('ok' as const) }));
};

export function modeView(kind: RunKind, seed: string, steps: RunStep[]): FightView {
	const at = indexOf(steps);
	const step = steps[at];
	const foe = foeAt(seed, at, steps.length > 1 && at === steps.length - 1);
	return {
		key: `${seed}:${at}`,
		foe,
		sky: skyOf(foe, at),
		planet: (hash(seed) + at * 5) % 12,
		life: steps.map((s) => (over(s) ? CAST[kind].color : s.state === 'failed' ? FAILED_COLOR : null)),
		title: `第 ${at + 1} / ${steps.length} 步 · ${step?.label ?? ''}`,
		left: step?.meter ? `${step.meter.done} / ${step.meter.total}` : ''
	};
}

const short = (text: string) => (text.length > 14 ? `${text.slice(0, 13)}…` : text);
/** What happened between two looks at the same run: steps that got done, else news of the one at work. */
export function modeBlows(kind: RunKind, seed: string, before: RunStep[], after: RunStep[]): Blow[] {
	const was = new Map(before.map((s) => [s.key, s]));
	const done = after.filter((s) => s.state === 'done' && was.has(s.key) && was.get(s.key)?.state !== 'done');
	const { icon, color } = CAST[kind];
	const view = modeView(kind, seed, after);
	const blow = { icon, color, failed: false, view };
	if (done.length)
		return [{ ...blow, tag: '', before: modeView(kind, seed, before), fell: `${done[done.length - 1].label} 好了` }];
	const now = after[indexOf(after)];
	const then = was.get(now?.key ?? '');
	if (now?.state !== 'active' || then?.state !== 'active') return [];
	if (now.note === then.note && now.meter?.done === then.meter?.done) return [];
	return [{ ...blow, tag: now.note && now.note !== then.note ? short(now.note) : '', before: view }];
}

/** What whoever works says: the long read-out (当前动作), else the step's own note. */
export const modeSays = (steps: RunStep[], telemetry: TelemetryItem[]) => {
	const step = steps[indexOf(steps)];
	return telemetry.find((t) => t.wide && t.value)?.value || step?.note || (step ? `正在${step.label}` : '');
};
