// A merge preview, not a save. Compare the three normalized editor drafts, never
// raw gateway data with derived fields. Array order (e.g. runner fallbacks) matters.
import type { WorkStrategy } from '$lib/apis/hermes';

type Fields = Record<string, unknown>;
const object = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function rebaseStrategy(base: WorkStrategy, draft: WorkStrategy, latest: WorkStrategy) {
	const overlaps: string[] = [];
	function merge(a: unknown, b: unknown, c: unknown, path: string): unknown {
		if (same(a, b)) return c;
		if (same(a, c) || same(b, c)) return b;
		if (path === 'seats' && Array.isArray(a) && Array.isArray(b) && Array.isArray(c)) {
			const index = (rows: Fields[]) => new Map(rows.map((r) => [String(r.id), r]));
			const before = index(a),
				mine = index(b),
				theirs = index(c);
			// Keep server ordering; add locally-created seats in draft order.
			return Array.from(new Set([...theirs.keys(), ...mine.keys()]))
				.map((id) => merge(before.get(id), mine.get(id), theirs.get(id), `seats.${id}`))
				.filter((seat) => seat !== undefined);
		}
		if (object(a) && object(b) && object(c)) {
			// A seat reference vs a custom executor, or a different runner with its own
			// model, is an indivisible choice: never synthesize an invalid runner/model pair.
			if (
				!(
					('seat' in a || 'runner' in a) &&
					(b.runner !== a.runner || c.runner !== a.runner || b.seat !== a.seat || c.seat !== a.seat)
				)
			) {
				const out: Fields = {};
				for (const key of new Set([...Object.keys(a), ...Object.keys(b), ...Object.keys(c)])) {
					const value = merge(a[key], b[key], c[key], path ? `${path}.${key}` : key);
					if (value !== undefined) out[key] = value;
				}
				return out;
			}
		}
		// No silent overwrite. The conflict UI makes it explicit that overlapping groups
		// use the latest values; the local draft is untouched until the user chooses.
		overlaps.push(path);
		return c;
	}
	const merged = structuredClone(merge(base, draft, latest, '')) as WorkStrategy;
	return { merged, overlaps };
}
