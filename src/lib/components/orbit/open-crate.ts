import { crateOfRun, crateOpened, takeCrates } from './orbit';
import { change, freshSave, save } from './save';
import { buzz, play, setMuted } from './sfx';
import { getPackedTakeout, settleTakeoutInSave, type TakeoutSettlement } from './takeout-data';
import { loadVoyages, voyages } from './voyages';
import { get } from 'svelte/store';

const WAIT_MS = 2500;

/** Opens the crate a run brought: under its report (ReportCrate) or right after the fight
 * (BattleEnd), whichever is pressed first. `opened`: false when another device was faster. */
export async function openCrate(run: { id: string; agent: string; at: number }): Promise<{ opened: boolean; takeout: TakeoutSettlement | null }> {
	setMuted(get(save).pref.mute === true);
	play('tap');
	// another device may have opened it, and the log may know this run only now
	const parcel = crateOfRun(get(voyages), run).parcel;
	await Promise.race([
		Promise.all([freshSave(), parcel ? loadVoyages() : null, new Promise((done) => setTimeout(done, 420))]),
		new Promise((done) => setTimeout(done, WAIT_MS))
	]);
	const mine = crateOfRun(get(voyages), run);
	if (crateOpened(get(save), mine.id)) return { opened: false, takeout: null };
	const packed = getPackedTakeout(run.id) ?? getPackedTakeout(mine.id);
	let takeout: TakeoutSettlement | null = null;
	change((s) => {
		takeCrates(s, [mine]);
		if (packed && !packed.settled) takeout = settleTakeoutInSave(s, packed);
	});
	play('chest');
	buzz(40);
	return { opened: true, takeout };
}
