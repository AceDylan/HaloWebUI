// A filing retry contains finished rows, never a generation request or credential.
// Separate keys avoid overwriting another tab's finished batch.
import type { ImageStudioItemForm } from './image-studio-storage';

export type ImageArchive = { ownerId: string; runId: string; forms: ImageStudioItemForm[] };
const prefix = (owner: string) => 'halo.image-archive.v1:' + encodeURIComponent(owner) + ':';
const key = (entry: ImageArchive) => prefix(entry.ownerId) + encodeURIComponent(entry.runId);

export function rememberArchive(storage: Storage, entry: ImageArchive): boolean {
	try {
		storage.setItem(key(entry), JSON.stringify(entry));
		return true;
	} catch { return false; }
}

export function forgetArchive(storage: Storage, entry: ImageArchive) {
	try { storage.removeItem(key(entry)); } catch { /* An idempotent replay is safe. */ }
}

export function readArchives(storage: Storage, owner: string): ImageArchive[] {
	const entries: ImageArchive[] = [];
	if (!owner) return entries;
	try {
		for (let i = 0; i < storage.length; i++) {
			const name = storage.key(i);
			if (!name?.startsWith(prefix(owner))) continue;
			try {
				const entry = JSON.parse(storage.getItem(name) || 'null') as ImageArchive | null;
				if (entry?.ownerId === owner && typeof entry.runId === 'string' && entry.runId && key(entry) === name
					&& Array.isArray(entry.forms) && entry.forms.length >= 2
					&& entry.forms.every((r, i, rows) => r && r.data && (i === rows.length - 1
						? r.kind === 'history' && r.id === 'history_workbench_' + entry.runId
						: r.kind === 'gallery' && r.id === 'gallery_workbench_' + entry.runId + '_' + i))) entries.push(entry);
			} catch { /* A malformed entry doesn't hide other runs. */ }
		}
	} catch { /* The current page can still retry from memory. */ }
	return entries;
}
