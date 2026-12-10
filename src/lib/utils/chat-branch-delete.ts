// Deleting a message removes it with everything after it (`branch`), or one question with its answers
// (`turn`): the questions that followed move up to the message before it, so no reply ever ends up
// under a different question.
export type BranchNode = { id?: string; role?: string; parentId?: string | null; childrenIds?: string[]; done?: boolean };
export type BranchHistory = { messages: Record<string, BranchNode>; currentId?: string | null };
export type DeleteScope = 'branch' | 'turn';
export type DeletePreview = { root: string; ids: string[]; questions: number; running: boolean; scope?: DeleteScope };

export function previewBranch(history: BranchHistory, root: string): DeletePreview | null {
	const rows = history?.messages;
	if (!rows || !Object.prototype.hasOwnProperty.call(rows, root)) return null;
	const children = new Map<string, string[]>();
	for (const [id, row] of Object.entries(rows)) {
		if (typeof row.parentId !== 'string') continue;
		if (!children.has(row.parentId)) children.set(row.parentId, []);
		children.get(row.parentId)!.push(id);
	}
	const stack = [root], seen = new Set<string>();
	let questions = 0, running = false;
	while (stack.length) {
		const id = stack.pop()!;
		if (seen.has(id)) continue;
		seen.add(id);
		if (rows[id].role === 'user') questions++;
		if (rows[id].role === 'assistant' && rows[id].done === false) running = true;
		for (const child of children.get(id) ?? []) stack.push(child);
	}
	return {root, ids: [...seen].sort(), questions, running};
}

/** One question with its answers, when a later question follows it; null otherwise (the branch is the turn). */
export function previewTurn(history: BranchHistory, root: string): DeletePreview | null {
	const rows = history?.messages;
	if (!rows || !Object.prototype.hasOwnProperty.call(rows, root) || rows[root].role !== 'user') return null;
	const answers = Object.keys(rows).filter((id) => rows[id].parentId === root);
	if (answers.some((id) => rows[id].role !== 'assistant')) return null;
	const cut = new Set([root, ...answers]);
	if (!Object.keys(rows).some((id) => !cut.has(id) && cut.has(rows[id].parentId ?? ''))) return null;
	return {root, ids: [...cut].sort(), questions: 1, running: answers.some((id) => rows[id].done === false), scope: 'turn'};
}

export const previewDelete = (history: BranchHistory, root: string, scope: DeleteScope = 'branch') =>
	scope === 'turn' ? previewTurn(history, root) : previewBranch(history, root);

/** Temporary chats never touch the server. The server performs the same operation on its own current row. */
export function removeLocalBranch(history: BranchHistory, preview: DeletePreview): BranchHistory {
	const cut = new Set(preview.ids);
	const above = history.messages[preview.root].parentId ?? null;
	// What follows a removed turn takes its place (a whole branch leaves nothing behind it).
	const kept = Object.keys(history.messages).filter((id) => !cut.has(id) && cut.has(history.messages[id].parentId ?? ''));
	const messages: Record<string, BranchNode> = Object.fromEntries(Object.entries(history.messages)
		.filter(([id]) => !cut.has(id))
		.map(([id, node]) => {
			const moved = kept.includes(id) ? {...node, parentId: above} : node;
			return [id, moved.childrenIds?.some((child) => cut.has(child))
				? {...moved, childrenIds: moved.childrenIds.flatMap((child) => child === preview.root ? kept : cut.has(child) ? [] : [child])} : moved];
		}));
	let currentId = history.currentId ?? null;
	if (!currentId || !Object.prototype.hasOwnProperty.call(messages, currentId)) {
		const roots = Object.keys(messages).filter((id) => messages[id].parentId == null);
		currentId = above && messages[above] ? above : roots.at(-1) ?? null;
		const seen = new Set<string>();
		while (currentId && !seen.has(currentId)) {
			seen.add(currentId);
			const child: string | undefined = messages[currentId]?.childrenIds?.filter((id) => messages[id]?.parentId === currentId).at(-1);
			if (!child || seen.has(child)) break;
			currentId = child;
		}
	}
	return {...history, messages, currentId};
}
