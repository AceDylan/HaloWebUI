/** 讨伐修线路: behind every fault that stands in 星门讨伐 is one line of the gateway. Here it is found
 * again, tried, and put right with what the settings page has for it (ProviderVersions.svelte): another
 * model of the same family on this line, or the line further back. Each change says what it changes and
 * waits for a yes; what it was before is kept, so that it can be put back. */
import { gatewayVersions, type FaultKind, type ModelFault, type OrbitSave, type VersionRow, type VersionSnapshot } from '$lib/apis/hermes';
import { MEND_COINS, takePerk } from './perk';
import { addToday, change } from './save';
import { syncedRows } from './synced';

export interface Line {
	route: string;
	provider: string;
	key_name: string;
	source?: string;
	target: string | null;
	override: string | null;
	version: number;
	priority: number;
	manual: boolean;
	shared: string[];
	reason: string;
}
export interface Found {
	row: VersionRow;
	version: number;
	lines: Line[];
	line: Line;
}
/** What is to be done to it, settled before the fight and done after it. */
export type Mend =
	| { act: 'switch'; alias: string; route: string; provider: string; key: string; from: string; to: string; inherited: boolean }
	| { act: 'back'; alias: string; route: string; provider: string; key: string; from: number; to: number; shared: string[] };
export type Blame = Pick<ModelFault, 'kind' | 'model' | 'channel' | 'at'>;

/** What nothing here can help with, and why. */
export const beyondRepair: Partial<Record<FaultKind, string>> = {
	refuse: '多半是内容被拦了，不是线路的事，换个说法再试就行。',
	cut: '偶尔断一次不用管，总断的话去设置里换一条线路。',
	auth: '是密钥的事：要你自己去设置里把它填对，我不经手密钥。'
};
export const ROUTING_PAGE = '/settings/hermes?tab=models';

const same = (text: string) => text.toLowerCase().replace(/[\s_\-·/]+/g, '');
const ask = <T>(action: string, fields: Record<string, unknown> = {}) => gatewayVersions<T>(localStorage.token, action, fields);

export const aliasRow = (rows: readonly VersionRow[], model: string) => rows.find((row) => same(row.alias) === same(model)) ?? null;
/** The line a fault was seen on: by the name of its channel, which is the provider's in the gateway. */
export function lineFor(lines: readonly Line[], channel: string): Line | null {
	const name = same(channel);
	if (!name) return null;
	return lines.find((line) => same(line.provider) === name) ?? lines.find((line) => same(line.provider + line.key_name) === name) ?? lines.find((line) => name.startsWith(same(line.provider)) || same(line.provider).startsWith(name)) ?? null;
}
/** Null: the gateway has no entry of that name, or no line that goes by that channel (an automatic pool). */
export async function findLine(model: string, channel: string): Promise<Found | null> {
	const snap = await ask<VersionSnapshot>('list');
	const row = aliasRow(snap.rows, model);
	if (!row) return null;
	const { routes } = await ask<{ routes: Line[] }>('route_list', { alias: row.alias, version: snap.version });
	const line = lineFor(routes, channel);
	return line ? { row, version: snap.version, lines: routes, line } : null;
}
const on = (found: Found, line = found.line) => ({ alias: found.row.alias, version: found.version, route: line.route, route_version: line.version });

/** One very short request over this line alone. Throws what the gateway says when it does not go through. */
export const tryLine = (found: Found, target = found.line.target) => ask<{ ms?: number; catalog?: boolean }>('route_test', { ...on(found), target });
export const modelsOf = async (found: Found) => (await ask<{ models: string[] }>('route_models', on(found))).models.filter((name) => name !== found.line.target);

export const canMoveBack = (found: Found) => found.line.manual && found.lines.length > 1 && found.lines.some((line) => line.route !== found.line.route && line.priority >= found.line.priority) && lastPlace(found) <= 999;
/** One behind all the others. */
const lastPlace = (found: Found) => Math.max(...found.lines.map((line) => line.priority)) + 1;

export const planSwitch = (found: Found, to: string): Mend => ({ act: 'switch', alias: found.row.alias, route: found.line.route, provider: found.line.provider, key: found.line.key_name, from: found.line.target ?? '', to, inherited: !found.line.override });
export const planBack = (found: Found): Mend => ({ act: 'back', alias: found.row.alias, route: found.line.route, provider: found.line.provider, key: found.line.key_name, from: found.line.priority, to: lastPlace(found), shared: found.line.shared ?? [] });

/** From what to what, and who else goes this way. */
export function mendText(mend: Mend, source = ''): string {
	const line = `「${mend.provider} · ${mend.key}」`;
	if (mend.act === 'back') return `${line}的优先级从 ${mend.from} 改成 ${mend.to}，排到最后一个去试${mend.shared.length ? `。共用这把密钥的 ${mend.shared.join('、')} 也会跟着变` : ''}。`;
	return `${line}上的 ${mend.alias}，从 ${mend.from || '自定义规则'} 换成 ${mend.to}${source.endsWith('*') ? `。这条规则管着所有 ${source} 开头的请求，它们都会换` : ''}。所有用 ${mend.alias} 的地方都会跟着走。`;
}

/** Done on the line as it is now, not as it was read before the fight. */
export async function applyMend(mend: Mend): Promise<void> {
	const found = await again(mend);
	if (mend.act === 'back') await ask('route_priority', { ...on(found), expected_priority: mend.from, priority: mend.to });
	else await ask('route_switch', { ...on(found), target: mend.to });
}
export async function undoMend(mend: Mend): Promise<void> {
	const found = await again(mend);
	if (mend.act === 'back') await ask('route_priority', { ...on(found), expected_priority: mend.to, priority: mend.from });
	else if (mend.inherited && found.row.target) await ask('route_inherit', { ...on(found), target: found.row.target });
	else await ask('route_switch', { ...on(found), target: mend.from });
}
export async function again(mend: Mend): Promise<Found> {
	const snap = await ask<VersionSnapshot>('list');
	const row = aliasRow(snap.rows, mend.alias);
	const routes = row ? (await ask<{ routes: Line[] }>('route_list', { alias: row.alias, version: snap.version })).routes : [];
	const line = routes.find((one) => one.route === mend.route);
	if (!row || !line) throw new Error('这条线路刚才变过，重新侦察一次再动手');
	return { row, version: snap.version, lines: routes, line };
}

// ---- what was put right ----
export interface Fix {
	/** s, as the faults have it */
	at: number;
	mend: Mend;
	/** it answered afterwards */
	ok: boolean;
	/** the second reward, a day without it */
	held?: true;
}
const { read, write } = syncedRows<Fix>('gate.fix', 'halo.orbit.fix.v1', 12, (row) => row.at);
export const fixKey = (kind: FaultKind, model: string) => `${kind}.${model}`;
export const fixes = () => read();
const DAY = 86400;

/** Put right since it was last seen. */
export const fixedNow = (fault: Blame, all = fixes()) => {
	const fix = all[fixKey(fault.kind, fault.model)];
	return !!fix?.ok && fix.at >= fault.at;
};
/** To be called with the save open. */
export function noteFix(fault: Blame, mend: Mend, ok: boolean, now = Date.now() / 1000): number {
	const key = fixKey(fault.kind, fault.model);
	write({ ...read(), [key]: { at: Math.floor(now), mend, ok } });
	let coins = 0;
	if (ok)
		change((s) => {
			coins = takePerk(s, 'mend', `${key}:${fault.at}`, MEND_COINS);
			addToday(s, 'errand.done');
		});
	return coins;
}
export function forgetFix(fault: Blame) {
	const rest = read();
	delete rest[fixKey(fault.kind, fault.model)];
	write(rest);
}
/** A day on and it did not come back: once more something for it. */
export function heldFixes(faults: readonly Blame[], now = Date.now() / 1000): { names: string[]; coins: number } {
	const all = read();
	const names: string[] = [];
	let coins = 0;
	for (const [key, fix] of Object.entries(all)) {
		if (!fix.ok || fix.held || now - fix.at < DAY) continue;
		if (faults.some((fault) => fixKey(fault.kind, fault.model) === key && fault.at > fix.at)) continue;
		all[key] = { ...fix, held: true };
		names.push(fix.mend.alias);
		change((s: OrbitSave) => (coins += takePerk(s, 'mend', `${key}:${fix.at}:held`, MEND_COINS)));
	}
	if (names.length) write(all);
	return { names, coins };
}
