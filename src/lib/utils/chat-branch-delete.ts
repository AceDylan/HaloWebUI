// Deleting a non-leaf explicitly removes that branch. No surviving question or reply is reparented.
export type BranchNode = { id?: string; role?: string; parentId?: string | null; childrenIds?: string[]; done?: boolean };
export type BranchHistory = { messages: Record<string, BranchNode>; currentId?: string | null };
export type DeletePreview = { root: string; ids: string[]; questions: number; running: boolean };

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

/** Temporary chats never touch the server. The server performs the same operation on its own current row. */
export function removeLocalBranch(history: BranchHistory, preview: DeletePreview): BranchHistory {
	const cut = new Set(preview.ids);
	const messages: Record<string, BranchNode> = Object.fromEntries(Object.entries(history.messages)
		.filter(([id]) => !cut.has(id))
		.map(([id, node]) => [id, node.childrenIds?.some((child) => cut.has(child))
			? {...node, childrenIds: node.childrenIds.filter((child) => !cut.has(child))} : node]));
	let currentId = history.currentId ?? null;
	if (!currentId || !Object.prototype.hasOwnProperty.call(messages, currentId)) {
		const parent = history.messages[preview.root].parentId;
		const roots = Object.keys(messages).filter((id) => messages[id].parentId == null);
		currentId = parent && messages[parent] ? parent : roots.at(-1) ?? null;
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
