import { toast } from 'svelte-sonner';
import { get, writable } from 'svelte/store';
import { copyToClipboard } from '$lib/utils/clipboard';

export const copyText = async (text: string, what = '') => {
	if (await copyToClipboard(text)) {
		toast.success(what ? `${what}已复制` : '已复制');
		madeResult();
	} else toast.error('复制失败，请选中文字手动复制');
};

/** A password on its way to 阅后即焚: in memory only, and handed over once. */
let secret = '';
export const handSecret = (text: string) => (secret = text);
export const takeSecret = () => {
	const text = secret;
	secret = '';
	return text;
};

// ---- what a tool made ----
/** the tool on screen ('' : none), and the last thing really taken out of it: saved, copied, sent on */
let open = '';
export const results = writable<{ tool: string; n: number } | null>(null);
export const madeResult = () => {
	if (open) results.update((last) => ({ tool: open, n: (last?.n ?? 0) + 1 }));
};

// ---- 送去下一站 ----
/** Where what a tool makes can go on to. */
export const STOPS: Record<string, string[]> = {
	image: ['watermark', 'stitch'],
	watermark: ['image', 'stitch'],
	stitch: ['image', 'watermark'],
	audio: ['lyrics']
};
export const STOP_TEXT: Record<string, string> = {
	image: '送去压缩',
	watermark: '送去加水印',
	stitch: '送去拼长图',
	lyrics: '送去对歌词'
};
/** Files on their way to a tool: in memory only, like everything here, and handed over once. */
let carried: { to: string; files: File[] } | null = null;
/** the tools these files went through, this one last; empty when one came here without any */
export const trail = writable<string[]>([]);
/** a saved line one is following */
export const plan = writable<string[] | null>(null);

export const handFiles = (from: string, to: string, files: File[]) => {
	carried = { to, files };
	trail.update((way) => (way.at(-1) === from ? [...way, to] : [from, to]));
};
export const takeFiles = (tool: string): File[] => {
	const files = carried?.to === tool ? carried.files : [];
	carried = null;
	return files;
};
/** Called by the page for the tool it shows. */
export const enterTool = (tool: string) => {
	if (tool === open) return;
	open = tool;
	if (get(trail).at(-1) !== tool) trail.set([]);
	if (!tool) plan.set(null);
};
/** The stop the line one is following has next, when one is still on it. */
export const plannedStop = (line: string[] | null, way: string[], from: string) => {
	const at = Math.max(1, way.length);
	return line?.[at - 1] === from ? (line[at] ?? '') : '';
};
