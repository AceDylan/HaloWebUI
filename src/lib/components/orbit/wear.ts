/** What stars buy for HaloWebUI itself: how the ship of a running task looks, the frame round its
 * pilot, a pet riding along, the start screen, the sound when a task is done. Nothing here does
 * anything else. */
import type { OrbitSave } from '$lib/apis/hermes';
import { own, save } from './save';

export type WearKind = 'ship' | 'frame' | 'pet' | 'splash' | 'sound';
export interface Wear {
	id: string;
	kind: WearKind;
	name: string;
	/** 0: everyone has it */
	price: number;
	/** static/port/<art>.webp */
	art: string;
	/** frames: how much of the picture the hole takes */
	hole?: number;
	/** frames of the gallery's albums are not sold: a full page brings them */
	album?: string;
	/** sounds: the voice in sfx.ts */
	voice?: string;
	about?: string;
}

const ship = (n: number, name: string, price: number): Wear => ({ id: `ship-${n}`, kind: 'ship', name, price, art: `craft-${n}` });
const frame = (n: number, name: string, hole: number, more: Pick<Wear, 'price' | 'album'>): Wear => ({ id: `frame-${n}`, kind: 'frame', name, hole, art: `frame-${n}`, ...more });
const pet = (id: string, name: string, price: number): Wear => ({ id: `pet-${id}`, kind: 'pet', name, price, art: `pet-${id}` });

export const wears: Wear[] = [
	ship(0, '书页号', 0),
	ship(1, '白龙号', 0),
	ship(2, '夜猫号', 0),
	ship(5, '纸飞机', 300),
	ship(9, '西瓜船', 400),
	ship(6, '法棍号', 500),
	ship(7, '锦鲤号', 700),
	ship(4, '蓝鲸飞艇', 800),
	ship(3, '青锋飞剑', 900),
	ship(10, '火锅飞碟', 1000),
	ship(11, '樱灯画舫', 1100),
	ship(8, '银河列车', 1200),
	frame(1, '橘猫耳', 0.63, { price: 400 }),
	frame(0, '流星金环', 0.695, { price: 500 }),
	frame(2, '莲心', 0.61, { price: 600 }),
	frame(3, '发条', 0.67, { price: 600 }),
	frame(4, '剑与云', 0.63, { price: 0, album: 'sword' }),
	frame(5, '三花猫', 0.64, { price: 0, album: 'pets' }),
	frame(6, '绯绫', 0.665, { price: 0, album: 'people' }),
	frame(7, '松间雪', 0.61, { price: 0, album: 'land' }),
	frame(8, '机甲环', 0.636, { price: 0, album: 'mecha' }),
	frame(9, '文具环', 0.627, { price: 0, album: 'info' }),
	frame(10, '好吃环', 0.64, { price: 0, album: 'food' }),
	frame(11, '画室水晶', 0.67, { price: 0, album: 'art' }),
	pet('hamster', '团子仓鼠', 500),
	pet('cat', '铃铛橘猫', 600),
	pet('dog', '红领巾柴犬', 600),
	pet('rabbit', '胡萝卜白兔', 600),
	pet('penguin', '太空企鹅', 800),
	pet('dragon', '抱星小黑龙', 1500),
	{ id: 'splash-halo', kind: 'splash', name: '光环', price: 0, art: 'planet-0', about: '原来的样子' },
	{ id: 'splash-nap', kind: 'splash', name: '宠物守门', price: 300, art: 'pet-cat', about: '你的宠物蹲在光环上等你' },
	{ id: 'splash-cruise', kind: 'splash', name: '环星巡航', price: 400, art: 'craft-2', about: '你的飞船绕着光环飞' },
	{ id: 'sound-default', kind: 'sound', name: '原来的提示音', price: 0, art: 'icon-music' },
	{ id: 'sound-drop', kind: 'sound', name: '水滴', price: 200, art: 'icon-shrimp', voice: 'drop' },
	{ id: 'sound-chest', kind: 'sound', name: '开箱', price: 200, art: 'icon-chest', voice: 'chest' },
	{ id: 'sound-win', kind: 'sound', name: '凯旋号角', price: 300, art: 'icon-cup', voice: 'win' },
	{ id: 'sound-bell', kind: 'sound', name: '风铃', price: 300, art: 'icon-star', voice: 'bell' },
	{ id: 'sound-box', kind: 'sound', name: '八音盒', price: 400, art: 'icon-music', voice: 'box' },
	{ id: 'sound-meow', kind: 'sound', name: '喵一声', price: 500, art: 'pet-cat', voice: 'meow' }
];
const byId = new Map(wears.map((w) => [w.id, w]));
export const wearOf = (id: unknown) => byId.get(String(id));
export const frameOfAlbum = (album: string) => wears.find((w) => w.album === album);

export const ownsWear = (s: OrbitSave, w: Wear) => (!w.price && !w.album) || s.own.includes(`w.${w.id}`);
/** To be used inside `change`. */
export const giveWear = (s: OrbitSave, w: Wear) => own(s, `w.${w.id}`);

/** Ships and frames are each pilot's own; the rest is one for all. */
export const wearKey = (kind: WearKind, who: number) => (kind === 'ship' || kind === 'frame' ? `w.${kind}${who}` : `w.${kind}`);

export function wornOf(s: OrbitSave, kind: WearKind, who = 0): Wear | undefined {
	const worn = wearOf(s.pref[wearKey(kind, who)]);
	if (worn?.kind === kind && ownsWear(s, worn)) return worn;
	return kind === 'ship' ? wearOf(`ship-${who}`) : kind === 'splash' || kind === 'sound' ? wears.find((w) => w.kind === kind) : undefined;
}

/** The start screen and the notification sound know nothing of the save: app.html and
 * NotificationToast read these two. */
export const SPLASH_KEY = 'halo.wear.splash';
export const SOUND_KEY = 'halo.wear.sound';

export function splashOf(s: OrbitSave): string {
	const splash = wornOf(s, 'splash')?.id;
	if (splash === 'splash-cruise') return `cruise:${wornOf(s, 'ship', Number(s.pref.pilot) || 0)?.art}`;
	return splash === 'splash-nap' ? `nap:${wornOf(s, 'pet')?.art ?? 'pet-cat'}` : '';
}

save.subscribe((s) => {
	// not opened yet: what an earlier visit left stands
	if (!s.at) return;
	try {
		for (const [key, value] of [
			[SPLASH_KEY, splashOf(s)],
			[SOUND_KEY, wornOf(s, 'sound')?.voice ?? '']
		]) {
			if (value) localStorage.setItem(key, value);
			else localStorage.removeItem(key);
		}
	} catch {
		// No storage: the next start shows the default.
	}
});
