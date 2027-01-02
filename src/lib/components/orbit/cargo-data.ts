/**
 * 星际物流: every real scheduled task is a planet served by one line, and each time it has run a
 * ship has left for it. What was collected is a count of runs in the save, so what piled up while
 * away is the difference. One that did not go through lies halfway; what can be done about it is
 * in BlackBox.svelte, and only there a task is touched.
 */
import type { HermesJob, OrbitSave } from '$lib/apis/hermes';
import { scheduleOutcomes } from '$lib/components/workspace/schedule-outcomes';
import { hash } from './rand';
import { steady } from './base-data';
import { masterBonus } from './mastery';
import { docOf, num, today } from './save';

export interface Route {
	/** safe as a part of a key in the save */
	id: string;
	/** the task's name, or the planet's when there is no task */
	name: string;
	real: boolean;
	slot: number;
	/** hours between two runs, on average */
	hours: number;
	/** how often it has run, ever */
	done: number;
	on: boolean;
	late: boolean;
	running: boolean;
	last: number;
	next: number;
	when: string;
}
/** Pictures: static/port/planet-<n>.webp */
export const planets = ['林海星', '熔岩星', '碧波星', '糖霜星', '雪原星', '金沙星', '紫晶星', '寂静月', '齿轮星', '南瓜星', '夜城星', '蛋糕星'];
export const SECTORS = ['晨星区', '烈阳区', '晚霞区', '深空区'];
export const SLOTS = 16;
/** Twelve places on the outer ring, three to a sector; four more, one in each, further in. */
export const sectorOf = (slot: number) => (slot < 12 ? Math.floor(slot / 3) : slot - 12);
const onMap = (degrees: number, far: number) => {
	const a = ((degrees - 90) * Math.PI) / 180;
	return { x: 50 + Math.cos(a) * far, y: 50 + Math.sin(a) * far };
};
/** Where a slot lies on the map, in percent of it; the port is the middle. */
export const spotOf = (slot: number) => (slot < 12 ? onMap(slot * 30 + 15, 40) : onMap((slot - 12) * 90 + 30, 22));
export const relaySpot = (sector: number) => onMap(sector * 90 + 60, 21);

const time = (text: string | null | undefined) => (text ? Date.parse(text) || 0 : 0);
/** The last run did not go through, or what it found did not arrive. */
function lost(job: HermesJob) {
	const o = scheduleOutcomes(job);
	return o.execution === 'failed' || o.delivery === 'failed';
}
export function routesOf(jobs: HermesJob[], now = Date.now()): Route[] {
	const taken = new Set<number>();
	return [...jobs]
		.sort((a, b) => time(a.created_at) - time(b.created_at) || a.id.localeCompare(b.id))
		.slice(0, SLOTS)
		.map((job) => {
			const id = job.id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 32) || String(hash(job.id));
			// fill the outer ring first, the inner four are close to the port
			const [from, room] = taken.size < 12 ? [0, 12] : [12, SLOTS - 12];
			let slot = from + (hash(job.id) % room);
			while (taken.has(slot)) slot = from + ((slot - from + 1) % room);
			taken.add(slot);
			const done = Math.max(0, job.repeat?.completed ?? 0);
			const age = (now - time(job.created_at)) / 3600e3;
			const [last, next] = [time(job.last_run_at), time(job.next_run_at)];
			const gap = done > 2 && job.created_at ? age / done : next > last && last ? (next - last) / 3600e3 : 24;
			return {
				id,
				name: job.name || planets[slot % 12],
				real: true,
				slot,
				hours: Math.min(168, Math.max(0.25, gap)),
				done,
				on: job.enabled && job.state !== 'completed',
				late: job.last_status === 'error' || lost(job),
				running: job.state === 'running',
				last,
				next,
				when: job.schedule_display || job.schedule?.display || ''
			};
		});
}

/** Lines of the port itself, for an account without scheduled tasks: they leave by the clock. */
export function houseRoutes(now = Date.now()): Route[] {
	return [
		[0, 1],
		[3, 4],
		[5, 8],
		[10, 24]
	].map(([slot, hours]) => {
		const step = hours * 3600e3;
		const done = Math.floor(now / step);
		return { id: `house${slot}`, name: planets[slot], real: false, slot, hours, done, on: true, late: false, running: false, last: done * step, next: (done + 1) * step, when: hours === 24 ? '每天一班' : `每 ${hours} 小时一班` };
	});
}

// ---- what a line earns ----
/** Pictures: static/port/cargo-<van|freighter|whale>.webp */
export const ships = [
	{ art: 'van', name: '小货艇', mul: 1, coins: 0, alloy: 0 },
	{ art: 'freighter', name: '大货轮', mul: 1.5, coins: 900, alloy: 25 },
	{ art: 'whale', name: '鲸鱼号', mul: 2.2, coins: 3000, alloy: 70 }
];
export const LINE_MOST = 20;
export const lineCost = (level: number) => Math.round(150 * Math.pow(level + 1, 1.5) * Math.pow(1.08, Math.max(0, level - 5)));
export const RELAY_MOST = 3;
export const relayCost = (level: number) => 500 * (level + 1);
export const CELL_MOST = 12;
export const cellCost = (n: number) => 400 * (n + 1) * Math.max(1, n - 4);
export const POWER_EACH = 3;
export const KEEP_HOURS = 48;

export const lineLevel = (s: OrbitSave, id: string) => Math.min(LINE_MOST, num(s, `line.${id}`));
export const shipOf = (s: OrbitSave, id: string) => Math.min(ships.length - 1, num(s, `hauler.${id}`));
export const energyOf = (s: OrbitSave) => 4 + steady(num(s, 'lv.cargo')) + Math.min(CELL_MOST, num(s, 'cargo.cell'));

/** `doc.power`: a line's share of the port's energy, `id:2 id:1`; never more than there is. */
export function powerOf(s: OrbitSave, routes: Route[]): Record<string, number> {
	let left = energyOf(s);
	const out: Record<string, number> = {};
	for (const token of docOf(s, 'power').split(' ')) {
		const [id, n] = token.split(':');
		if (!routes.some((r) => r.id === id) || id in out) continue;
		out[id] = Math.min(left, POWER_EACH, Math.max(0, Math.floor(Number(n)) || 0));
		left -= out[id];
	}
	return out;
}
export const powerText = (power: Record<string, number>) => Object.entries(power).filter(([, n]) => n > 0).map(([id, n]) => `${id}:${n}`).join(' ');

/** A line that leaves more than once an hour takes two lanes. */
export const lanesOf = (r: Route) => (r.on ? (r.hours < 1 ? 2 : 1) : 0);
export interface Sector { name: string; load: number; room: number; relay: number; pace: number }
export function sectorsOf(s: OrbitSave, routes: Route[]): Sector[] {
	return SECTORS.map((name, i) => {
		const load = routes.filter((r) => sectorOf(r.slot) === i).reduce((n, r) => n + lanesOf(r), 0);
		const relay = Math.min(RELAY_MOST, num(s, `relay.${i}`));
		const room = 1 + relay;
		return { name, load, room, relay, pace: Math.max(0.4, 1 - Math.max(0, load - room) * 0.15) };
	});
}
/** What an open lane (the puzzle solved today) adds everywhere. */
export const CLEAR_BONUS = 0.25;
export function worthOf(
	s: OrbitSave,
	r: Route,
	power: Record<string, number>,
	sectors: Sector[],
	extraBonus = 0
): number {
	return (
		4 *
		Math.pow(r.hours, 0.85) *
		ships[shipOf(s, r.id)].mul *
		(1 + lineLevel(s, r.id) * 0.15) *
		(1 + (power[r.id] ?? 0) * 0.2) *
		sectors[sectorOf(r.slot)].pace *
		(1 + (today(s, 'pipe') > 0 ? CLEAR_BONUS : 0)) *
		(1 + masterBonus(s, 'cargo')) *
		(1 + Math.max(0, extraBonus))
	);
}
/** how many runs wait at most: two days of them, more with a bigger warehouse */
export const roomOf = (s: OrbitSave, r: Route) => Math.max(2, Math.ceil((KEEP_HOURS / r.hours) * (1 + num(s, 'lv.cargo') * 0.1)));
/** On the first visit a day of runs is already waiting. */
export const firstMark = (r: Route) => Math.max(1, r.done - Math.max(1, Math.round(24 / r.hours)));
export function waitingAt(s: OrbitSave, r: Route): number {
	const seen = num(s, `ship.${r.id}`);
	return seen ? Math.min(roomOf(s, r), Math.max(0, r.done - seen)) : 0;
}
/** 0 at the port … 1 at the planet, there and back between two runs */
export function wayOf(r: Route, now = Date.now()): { at: number; back: boolean } {
	// it lies where it broke down
	if (r.on && r.late && !r.running) return { at: 0.5, back: false };
	if (!r.on || !r.last || r.next <= r.last) return { at: 0, back: false };
	const t = Math.min(1, Math.max(0, (now - r.last) / (r.next - r.last)));
	return t < 0.5 ? { at: t * 2, back: false } : { at: 2 - t * 2, back: true };
}
export const PART_EACH = 40;
export const titles: Array<[number, string]> = [[0, '见习调度'], [50, '调度员'], [300, '港口经理'], [1000, '航线大亨'], [4000, '银河物流王']];
export const titleOf = (shipped: number) => titles.filter(([n]) => shipped >= n).at(-1)![1];
