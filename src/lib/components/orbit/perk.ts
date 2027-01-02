/** What the plays woven into real work bring (蒙眼选, 找茬, 举牌, 抽查出处, 押一关, 补查, 辩论选边): a few coins,
 * once for each thing and only a few times a day, so that nobody presses for the coins' sake. */
import type { OrbitSave } from '$lib/apis/hermes';
import { hash } from './rand';
import { add, addToday, earn, today } from './save';

export type PerkKind =
	| 'hunt'
	| 'blind'
	| 'card'
	| 'check'
	| 'bet'
	| 'dig'
	| 'side'
	| 'bingo'
	| 'pmatch'
	| 'intel'
	| 'xrev'
	| 'tower'
	| 'inspect'
	| 'patrol'
	| 'quote'
	| 'clapper'
	| 'scout'
	| 'sort'
	| 'audit'
	| 'sweep'
	| 'medic'
	| 'forge'
	| 'vault'
	| 'source'
	| 'verify'
	| 'cargo'
	| 'craft'
	| 'debrief'
	| 'logbook'
	| 'prep'
	| 'chain'
	| 'digchat'
	| 'radio'
	| 'license'
	| 'deck'
	| 'errand'
	| 'memory'
	| 'drill'
	| 'quiz'
	| 'fleet'
	| 'mend'
	| 'daylog';

/** Marks live in the day's counters, which the save keeps for 14 days, as the crates' do; `own` has
 * one list for everything that was ever bought. Nothing older than this pays. */
export const PERK_DAYS = 13;
const A_DAY: Record<PerkKind, number> = {
	hunt: Infinity,
	blind: 3,
	card: 2,
	check: 2,
	bet: Infinity,
	dig: 3,
	side: 2,
	bingo: 3,
	pmatch: 3,
	intel: 3,
	xrev: 5,
	tower: 3,
	inspect: 3,
	patrol: 1,
	quote: 3,
	clapper: 2,
	scout: 3,
	sort: 3,
	audit: 3,
	sweep: 1,
	medic: 3,
	forge: 3,
	vault: 2,
	source: 3,
	verify: 3,
	cargo: 1,
	craft: 3,
	debrief: 3,
	logbook: 2,
	prep: 3,
	chain: 3,
	digchat: 2,
	radio: 2,
	license: 1,
	deck: 2,
	errand: 6,
	memory: 2,
	drill: 3,
	quiz: 3,
	fleet: 3,
	mend: 4,
	daylog: 1
};

export const BLIND_COINS = 30;
export const CARD_COINS = 40;
export const CHECK_COINS = 60;
export const DIG_COINS = 40;
export const SIDE_COINS = 30;
export const BET_COINS = { hit: 60, miss: 20 };
export const BINGO_COINS = 45;
export const PMATCH_COINS = 35;
export const INTEL_COINS = 40;
export const XREV_COINS = 25;
export const TOWER_COINS = 30;
export const INSPECT_COINS = 45;
export const PATROL_COINS = 35;
export const QUOTE_COINS = 35;
export const CLAPPER_COINS = 40;
export const SCOUT_COINS = 25;
export const SORT_COINS = 35;
export const AUDIT_COINS = 35;
export const SWEEP_COINS = 35;
export const MEDIC_COINS = 25;
export const FORGE_COINS = 25;
export const VAULT_COINS = 30;
export const SOURCE_COINS = 30;
export const VERIFY_COINS = 35;
export const CARGO_COINS = 35;
export const CRAFT_COINS = 30;
export const DEBRIEF_COINS = 45;
export const LOGBOOK_COINS = 30;
export const PREP_COINS = 30;
export const CHAIN_COINS = 25;
export const DIGCHAT_COINS = 30;
export const RADIO_COINS = 35;
export const LICENSE_COINS = 50;
export const DECK_COINS = 25;
export const ERRAND_COINS = 30;
export const MEMORY_COINS = 40;
export const DRILL_COINS = 30;
export const QUIZ_COINS = 30;
export const FLEET_COINS = 40;
export const MEND_COINS = 60;
export const DAYLOG_COINS = 40;

export const markOf = (kind: string, id: string) => `${kind}.${hash(id).toString(36)}`;
export const marked = (s: OrbitSave, kind: string, id: string) => Object.values(s.day).some((row) => row[markOf(kind, id)]);
/** To be used inside `change`. */
export const mark = (s: OrbitSave, kind: string, id: string) => {
	if (!marked(s, kind, id)) addToday(s, markOf(kind, id));
};
/** `at` in seconds: young enough that its mark is still kept. */
export const recent = (at: number | null | undefined, now = Date.now() / 1000) => !!at && at > now - PERK_DAYS * 86400;

/** What doing it now would bring. */
export const perkWorth = (s: OrbitSave, kind: PerkKind, id: string, coins: number) =>
	marked(s, kind, id) || today(s, `${kind}-n`) >= A_DAY[kind] ? 0 : coins;

/** How often more it brings something today; without an end for what each job has but once. */
export const leftToday = (s: OrbitSave, kind: PerkKind) => Math.max(0, A_DAY[kind] - today(s, `${kind}-n`));

/** To be used inside `change`: marks it done, and says what it brought. `perk.<kind>` counts them for
 * good, also when the day's coins are gone (not when it was worth none: passed over, not played);
 * 我的眼光 and the medals read it. */
export function takePerk(s: OrbitSave, kind: PerkKind, id: string, coins: number): number {
	const paid = perkWorth(s, kind, id, coins);
	if (coins && !marked(s, kind, id)) add(s, `perk.${kind}`);
	mark(s, kind, id);
	if (paid) {
		addToday(s, `${kind}-n`);
		earn(s, paid);
	}
	return paid;
}
