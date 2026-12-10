import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {describe, expect, it, vi} from 'vitest';
import {previewBranch, previewDelete, previewTurn, removeLocalBranch, type BranchHistory, type DeletePreview} from '$lib/utils/chat-branch-delete';

const source = readFileSync('src/lib/components/chat/Messages.svelte','utf8');
const handlers = source.slice(source.indexOf('const deleteMessage ='), source.indexOf('const triggerScroll'));
const js = ts.transpile(handlers, {target:ts.ScriptTarget.ES2022});
const tree = (): BranchHistory => ({
	currentId:'a2', messages:{
		q1:{role:'user',parentId:null,childrenIds:['a1','alt']},
		a1:{role:'assistant',parentId:'q1',childrenIds:['q2']},
		q2:{role:'user',parentId:'a1',childrenIds:['a2']},
		a2:{role:'assistant',parentId:'q2',childrenIds:[]},
		alt:{role:'assistant',parentId:'q1',childrenIds:[]}
	}
});
function setup(temp=false) {
	const ctx = {history:tree(), pendingBranch:null as null | {chatId:string;preview:DeletePreview},
		chatId:'chat1', readOnly:false, deletingBranch:false, branchDialogOpen:false,
		deleteChatBranch: vi.fn(), localStorage:{token:'fixture'}, $temporaryChatEnabled:temp,
		toast:{error:vi.fn()}, previewBranch, previewDelete, previewTurn, removeLocalBranch};
	const actions = new Function('ctx', 'with(ctx) {' + js + '; return {deleteMessage, confirmBranchDeletion}; }')(ctx) as {
		deleteMessage:(id:string)=>void; confirmBranchDeletion:()=>Promise<void>};
	return {ctx,...actions};
}

describe('message deletion from the real message controls', () => {
	it('previews the entire selected branch without touching it and retains parallel answers', async() => {
		const {ctx, deleteMessage, confirmBranchDeletion} = setup(true);
		deleteMessage('a1');
		expect(ctx.pendingBranch?.preview).toMatchObject({ids:['a1','a2','q2'],questions:1});
		expect(ctx.history.messages.q2).toBeDefined();
		await confirmBranchDeletion();
		expect(Object.keys(ctx.history.messages)).toEqual(['q1','alt']);
		expect(ctx.history.messages.q1.childrenIds).toEqual(['alt']);
		expect(ctx.history.messages.alt.parentId).toBe('q1');
		expect(ctx.history.currentId).toBe('alt');
		expect(ctx.deleteChatBranch).not.toHaveBeenCalled();
	});
	it('removing a sibling does not change the current branch; deleting the last answer returns to its question', () => {
		const t=tree(); const kept=removeLocalBranch(t,previewBranch(t,'alt')!);
		expect(kept.currentId).toBe('a2');
		const removed=removeLocalBranch(kept,previewBranch(kept,'a1')!);
		expect(removed.currentId).toBe('q1');
		expect(removed.messages.q1.childrenIds).toEqual([]);
		const empty=removeLocalBranch(removed,previewBranch(removed,'q1')!);
		expect(empty.currentId).toBeNull();
	});
	it('a question in the middle goes alone by default and the conversation after it stays', async() => {
		const {ctx, deleteMessage, confirmBranchDeletion}=setup();
		deleteMessage('q1');
		expect(ctx.pendingBranch?.preview).toMatchObject({ids:['a1','alt','q1'],questions:1,scope:'turn'});
		const kept=removeLocalBranch(ctx.history,ctx.pendingBranch!.preview);
		ctx.deleteChatBranch.mockResolvedValueOnce({chat:{history:kept}});
		await confirmBranchDeletion();
		expect(ctx.deleteChatBranch).toHaveBeenLastCalledWith('fixture','chat1','q1',['a1','alt','q1'],'turn');
		expect(ctx.history.messages).toEqual({
			q2:{role:'user',parentId:null,childrenIds:['a2']}, a2:{role:'assistant',parentId:'q2',childrenIds:[]}
		});
		expect(ctx.history.currentId).toBe('a2');
	});
	it('the last question has one scope only, and a removed turn keeps its place among its siblings', () => {
		const t=tree();
		expect(previewTurn(t,'q2')).toBeNull(); expect(previewTurn(t,'a1')).toBeNull();
		t.messages.a2.childrenIds=['q3','q3b'];
		t.messages.q3={role:'user',parentId:'a2',childrenIds:[]}; t.messages.q3b={role:'user',parentId:'a2',childrenIds:[]};
		t.messages.other={role:'user',parentId:'a1',childrenIds:[]}; t.messages.a1.childrenIds=['q2','other'];
		t.currentId='a2';
		const out=removeLocalBranch(t,previewTurn(t,'q2')!);
		expect(out.messages.a1.childrenIds).toEqual(['q3','q3b','other']);
		expect(out.messages.q3.parentId).toBe('a1'); expect(out.currentId).toBe('other');
	});
	it('keeps the original tree and dialog intact on failed save and retries only the confirmed ids',async() => {
		const {ctx, deleteMessage, confirmBranchDeletion}=setup(); const initial=structuredClone(ctx.history);
		deleteMessage('a1'); ctx.deleteChatBranch.mockRejectedValueOnce(new Error('offline'));
		await expect(confirmBranchDeletion()).rejects.toThrow('offline');
		expect(ctx.history).toEqual(initial); expect(ctx.branchDialogOpen).toBe(true);
		const accepted=removeLocalBranch(initial,ctx.pendingBranch!.preview);
		ctx.deleteChatBranch.mockResolvedValueOnce({chat:{history:accepted}});
		await confirmBranchDeletion();
		expect(ctx.deleteChatBranch).toHaveBeenLastCalledWith('fixture','chat1','a1',['a1','a2','q2'],undefined);
		expect(ctx.history).toEqual(accepted); expect(ctx.branchDialogOpen).toBe(false);
	});
	it('does not overwrite unrelated local edits or the selected sibling while waiting for a receipt', async()=>{
		const {ctx, deleteMessage, confirmBranchDeletion}=setup();
		deleteMessage('a1');
		const accepted=removeLocalBranch(ctx.history,ctx.pendingBranch!.preview);
		let release: (receipt: { chat: { history: BranchHistory } }) => void = () => {};
		ctx.deleteChatBranch.mockImplementation(() => new Promise((resolve) => {release=resolve}));
		const saving=confirmBranchDeletion();
		ctx.history.messages.extra={role:'user',parentId:'alt',childrenIds:[]};
		ctx.history.messages.alt.childrenIds=['extra'];
		ctx.history.currentId='extra';
		release({chat:{history:accepted}}); await saving;
		expect(ctx.history.currentId).toBe('extra');
		expect(ctx.history.messages.extra.parentId).toBe('alt'); expect(ctx.history.messages.a1).toBeUndefined();
	});
	it('refuses a changed or generating branch without saving and never opens in a read-only view', async()=>{
		const {ctx, deleteMessage, confirmBranchDeletion}=setup();
		ctx.readOnly=true; deleteMessage('a1'); expect(ctx.pendingBranch).toBeNull();
		ctx.readOnly=false; ctx.history.messages.a2.done=false; deleteMessage('a1'); expect(ctx.pendingBranch).toBeNull();
		ctx.history.messages.a2.done=true; deleteMessage('a1');
		ctx.history.messages.new={parentId:'a1',role:'user'};
		await expect(confirmBranchDeletion()).rejects.toThrow('Changed branch');
		expect(ctx.deleteChatBranch).not.toHaveBeenCalled(); expect(ctx.history.messages.a2).toBeDefined();
	});
});
