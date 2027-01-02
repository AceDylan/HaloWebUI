/** 知识库探矿: one asks a knowledge base what one would really ask, and sees the passages that would be
 * handed to a model, each with the file it is from. What was found, and what was not, is kept, so that
 * the files that never help and the questions nothing answers can be seen before it is relied on. */
import { queryCollection } from '$lib/apis/retrieval';
import { hash } from './rand';
import { syncedRows } from './synced';

export interface Vein {
	text: string;
	file: string;
	name: string;
}
export interface Drill {
	at: number;
	/** the knowledge base, short */
	k: string;
	q: string;
	/** the files whose passages did answer, short; none: an empty hole */
	hit: string[];
}
export const QUESTION_MOST = 200;
const PASSAGES = 5;
const short = (id: string) => hash(id).toString(36);
const { read, write } = syncedRows<Drill>('play.drill', 'halo.orbit.drill.v1', 60, (row) => row.at);
const keyOf = (base: string, question: string) => `${short(base)}.${short(question.trim())}`;

interface Found {
	documents?: string[][];
	metadatas?: Array<Array<Record<string, unknown> | null>>;
}
export function veinsOf(found: Found | null, files: ReadonlyArray<{ id: string; name: string }>): Vein[] {
	const texts = found?.documents?.[0] ?? [];
	const metas = found?.metadatas?.[0] ?? [];
	return texts.flatMap((text, i) => {
		const meta = metas[i] ?? {};
		const file = String(meta.file_id ?? '');
		const name = files.find((one) => one.id === file)?.name ?? String(meta.name ?? meta.source ?? '不知道来自哪份');
		return text?.trim() ? [{ text: text.trim(), file, name }] : [];
	});
}
/** No chat model is asked: it is the same search that runs before one. */
export const drill = async (base: string, question: string, files: ReadonlyArray<{ id: string; name: string }>) =>
	veinsOf(await queryCollection(localStorage.token, [base], question.trim(), PASSAGES), files);

/** To be called with the save open. */
export const noteDrill = (base: string, question: string, hitFiles: readonly string[], now = Date.now()) =>
	write({ ...read(), [keyOf(base, question)]: { at: now, k: short(base), q: question.trim().slice(0, QUESTION_MOST), hit: [...new Set(hitFiles)].map(short) } });
export function dropDrill(base: string, question: string) {
	const rest = read();
	delete rest[keyOf(base, question)];
	write(rest);
}

export interface MineMap {
	asked: number;
	/** how often each file answered, by its id */
	hits: Record<string, number>;
	/** the questions nothing answered, the newest first */
	empty: string[];
}
export function mineMap(base: string, files: ReadonlyArray<{ id: string }>, rows: Record<string, Drill> = read()): MineMap {
	const mine = Object.values(rows).filter((row) => row.k === short(base)).sort((a, b) => b.at - a.at);
	return {
		asked: mine.length,
		hits: Object.fromEntries(files.map((file) => [file.id, mine.filter((row) => row.hit.includes(short(file.id))).length])),
		empty: mine.filter((row) => !row.hit.length).map((row) => row.q)
	};
}
/** After how many questions a file that never answered is worth a word. */
export const ENOUGH = 5;

export interface MineGrade {
	grade: 'S' | 'A' | 'B' | 'C';
	fileCoverage: number;
	hitRate: number;
	hitFiles: number;
	totalFiles: number;
	note: string;
}

/** Evaluate knowledge base retrieval health from recorded real drill sessions. */
export function mineGradeOf(map: MineMap, files: ReadonlyArray<{ id: string }>, game = true): MineGrade {
	const totalFiles = files.length;
	const hitFiles = files.filter((f) => (map.hits[f.id] ?? 0) > 0).length;
	const fileCoverage = totalFiles ? Math.round((hitFiles / totalFiles) * 100) : 0;
	const hitRate = map.asked ? Math.round(((map.asked - map.empty.length) / map.asked) * 100) : 0;
	const score = Math.round(hitRate * 0.65 + fileCoverage * 0.35);
	const grade: MineGrade['grade'] = score >= 85 ? 'S' : score >= 65 ? 'A' : score >= 40 ? 'B' : 'C';
	const note =
		hitRate < 50
			? game
				? '空掘较多，建议照缺料单补齐核心资料'
				: '未命中问题偏多，建议按缺失清单补充资料'
			: fileCoverage < 50 && totalFiles >= 3
				? game
					? '还有不少沉睡文件没试过，可点推荐问句测一测'
					: '还有不少文件未测到，可点推荐问题试问一下'
				: game
					? '命中稳、覆盖广，这块资料很靠谱'
					: '命中率与文件覆盖都不错，可直接用于检索';
	return { grade, fileCoverage, hitRate, hitFiles, totalFiles, note };
}

const cleanFileTitle = (name: string) =>
	name
		.replace(/\.[a-z0-9]{1,6}$/i, '')
		.replace(/^[\d_.-]{4,}\s*/, '')
		.replace(/[_-]+/g, ' ')
		.trim();

/** Zero-LLM suggested probe questions generated from untouched filenames so users can test cold docs in one tap. */
export function suggestDrillQuestions(
	files: ReadonlyArray<{ id: string; name: string }>,
	map: MineMap,
	limit = 3
): Array<{ fileId: string; fileName: string; question: string }> {
	const ordered = [
		...files.filter((f) => !(map.hits[f.id] ?? 0)),
		...files.filter((f) => (map.hits[f.id] ?? 0) > 0)
	];
	const out: Array<{ fileId: string; fileName: string; question: string }> = [];
	const seen = new Set<string>();
	for (const file of ordered) {
		if (out.length >= limit) break;
		const title = cleanFileTitle(file.name);
		if (title.length < 2) continue;
		const shortTitle = title.length > 18 ? `${title.slice(0, 18)}…` : title;
		const question = `《${shortTitle}》里有哪些关键要点或注意事项？`;
		if (seen.has(question)) continue;
		seen.add(question);
		out.push({ fileId: file.id, fileName: file.name, question });
	}
	return out;
}
