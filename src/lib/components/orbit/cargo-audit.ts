/**
 * 星港货舱盘点师 (CargoAudit — Batch 7):
 * Turns `/workspace/files` ("我的文件") into a spacecraft cargo-bay inventory inspector:
 * visualizes file-type mix, detects oversized files, copies of one file, and unstarred AI works,
 * and rewards explicit user tidying (selecting/starring) with a daily-capped cargo-duty perk.
 * Never deletes or modifies files automatically.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { CARGO_COINS, marked, takePerk } from './perk';
import { add, num } from './save';

export type CargoCategory = 'image' | 'video' | 'audio' | 'document' | 'archive';

export interface CargoFileLike {
	id: string;
	name: string;
	original?: string;
	favorite?: boolean;
	size?: number | null;
	mime?: string;
	created?: number;
	generated?: boolean;
}

export interface CargoSlice {
	key: CargoCategory;
	label: string;
	count: number;
	bytes: number;
	pct: number;
}

export interface CargoAuditReport {
	loadedCount: number;
	totalCount: number;
	knownBytes: number;
	generatedCount: number;
	uploadedCount: number;
	favoriteCount: number;
	slices: CargoSlice[];
	largeFiles: CargoFileLike[];
	duplicateFiles: CargoFileLike[];
	unstarredGenerated: CargoFileLike[];
	statusBadge: string;
	summary: string;
}

export const LARGE_FILE_BYTES = 2 * 1024 * 1024; // 2 MB

const LABELS: Record<CargoCategory, string> = {
	image: '图片',
	video: '视频',
	audio: '音频',
	document: '文档',
	archive: '压缩包'
};

export function classifyCargoFile(file: CargoFileLike): CargoCategory {
	const mime = (file.mime || '').toLowerCase();
	const name = (file.name || file.original || '').toLowerCase();
	if (mime.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg|heic|heif|bmp)$/.test(name)) {
		return 'image';
	}
	if (mime.startsWith('video/') || /\.(mp4|mov|webm|mkv|avi)$/.test(name)) {
		return 'video';
	}
	if (mime.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|flac|aac)$/.test(name)) {
		return 'audio';
	}
	if (/(zip|tar|gzip|rar|7z|compressed)/.test(mime) || /\.(zip|tar|gz|tgz|rar|7z)$/.test(name)) {
		return 'archive';
	}
	return 'document';
}

export function formatCargoBytes(bytes: number): string {
	const n = Math.max(0, Number(bytes) || 0);
	if (n < 1024) return `${Math.round(n)} B`;
	if (n < 1024 * 1024) return `${Math.ceil(n / 1024)} KB`;
	if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
	return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function auditCargoFiles(
	files: readonly CargoFileLike[],
	totalCount?: number,
	totalBytes?: number
): CargoAuditReport {
	const list = Array.isArray(files) ? files : [];
	const counts: Record<CargoCategory, number> = {
		image: 0,
		video: 0,
		audio: 0,
		document: 0,
		archive: 0
	};
	const catBytes: Record<CargoCategory, number> = {
		image: 0,
		video: 0,
		audio: 0,
		document: 0,
		archive: 0
	};

	let generatedCount = 0;
	let uploadedCount = 0;
	let favoriteCount = 0;
	let loadedBytes = 0;
	const byName = new Map<string, CargoFileLike[]>();

	for (const f of list) {
		const cat = classifyCargoFile(f);
		counts[cat] += 1;
		const sz = typeof f.size === 'number' && Number.isFinite(f.size) && f.size > 0 ? f.size : 0;
		catBytes[cat] += sz;
		loadedBytes += sz;
		if (f.generated) generatedCount += 1;
		else uploadedCount += 1;
		if (f.favorite) favoriteCount += 1;

		// every picture of the studio is called generated-image: only the same size too is a copy
		const name = (f.name || '').trim().toLowerCase();
		const norm = name && f.size ? `${name}|${f.size}` : '';
		if (norm) {
			const bucket = byName.get(norm);
			if (bucket) bucket.push(f);
			else byName.set(norm, [f]);
		}
	}

	const denom = Math.max(1, list.length);
	const slices: CargoSlice[] = (['image', 'video', 'audio', 'document', 'archive'] as CargoCategory[])
		.filter((k) => counts[k] > 0)
		.map((key) => ({
			key,
			label: LABELS[key],
			count: counts[key],
			bytes: catBytes[key],
			pct: Math.round((counts[key] / denom) * 100)
		}))
		.sort((a, b) => b.count - a.count);

	const largeFiles = list
		.filter((f) => typeof f.size === 'number' && f.size >= LARGE_FILE_BYTES)
		.sort((a, b) => (b.size ?? 0) - (a.size ?? 0));

	const duplicateFiles: CargoFileLike[] = [];
	for (const group of byName.values()) {
		if (group.length >= 2) {
			for (const item of group) duplicateFiles.push(item);
		}
	}

	const unstarredGenerated = list
		.filter((f) => f.generated && !f.favorite)
		.sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
		.slice(0, 5);

	const clueParts: string[] = [];
	if (largeFiles.length) clueParts.push(`${largeFiles.length} 份大件（≥2MB）`);
	if (duplicateFiles.length) clueParts.push(`${duplicateFiles.length} 份重复件（名字和大小都一样）`);
	if (unstarredGenerated.length) clueParts.push(`${unstarredGenerated.length} 份待标星 AI 作品`);

	const statusBadge =
		!list.length
			? '空舱待命'
			: largeFiles.length > 0 || duplicateFiles.length > 0
				? '有盘点线索'
				: '货舱整齐';
	const summary = !list.length
		? '当前列表还没有文件，上传或生成作品后这里会实时统计货舱配比。'
		: clueParts.length
			? `本次扫到 ${clueParts.join(' · ')}，可点下方快捷选中或标星。`
			: '当前货舱没有大件堆积或重复件，结构很干净。';

	return {
		loadedCount: list.length,
		totalCount: typeof totalCount === 'number' && totalCount >= list.length ? totalCount : list.length,
		knownBytes: typeof totalBytes === 'number' && totalBytes > 0 ? totalBytes : loadedBytes,
		generatedCount,
		uploadedCount,
		favoriteCount,
		slices,
		largeFiles,
		duplicateFiles,
		unstarredGenerated,
		statusBadge,
		summary
	};
}

export const cargoAuditRewarded = (s: OrbitSave, dayKey: string) => marked(s, 'cargo', dayKey);

export function claimCargoAuditReward(
	s: OrbitSave,
	dayKey: string,
	touchedCount: number
): number {
	if (!dayKey) return 0;
	const fresh = !marked(s, 'cargo', dayKey);
	const paid = takePerk(s, 'cargo', dayKey, CARGO_COINS);
	if (fresh) {
		add(s, 'cargo.touched', Math.max(1, Math.round(touchedCount || 1)));
	}
	return paid;
}

export function cargoStatsOf(s: OrbitSave) {
	return {
		days: num(s, 'perk.cargo'),
		touched: num(s, 'cargo.touched')
	};
}

/** Estimate bytes reclaimable by keeping one copy of each exact name+size duplicate group. */
export function cargoRedundantBytes(files: readonly CargoFileLike[]): number {
	const groups = new Map<string, { count: number; size: number }>();
	for (const f of files ?? []) {
		const name = (f.name || '').trim().toLowerCase();
		const size = typeof f.size === 'number' && Number.isFinite(f.size) && f.size > 0 ? f.size : 0;
		if (!name || !size) continue;
		const key = `${name}|${size}`;
		const cur = groups.get(key);
		if (cur) cur.count += 1;
		else groups.set(key, { count: 1, size });
	}
	let total = 0;
	for (const g of groups.values()) {
		if (g.count >= 2) total += (g.count - 1) * g.size;
	}
	return total;
}

export function filesOfCargoCategory(
	files: readonly CargoFileLike[],
	category: CargoCategory
): CargoFileLike[] {
	return (files ?? []).filter((f) => classifyCargoFile(f) === category);
}

export interface CargoRank {
	days: number;
	touched: number;
	tier: number;
	title: string;
}

export function cargoRankOf(s: OrbitSave): CargoRank {
	const { days, touched } = cargoStatsOf(s);
	const tier = days >= 8 ? 3 : days >= 3 ? 2 : days >= 1 ? 1 : 0;
	const titles = ['新晋舱管', '整舱值班员', '资深理货官', '星港大舱长'];
	return { days, touched, tier, title: titles[tier] };
}
