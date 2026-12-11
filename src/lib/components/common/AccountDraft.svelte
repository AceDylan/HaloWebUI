<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { getDraft, saveDraft, forgetDraft, type SavedDraft } from '$lib/apis/mode-drafts';
	import { formatError } from '$lib/utils/format-error';
	import type { FormDraft, ModeForm } from '$lib/utils/mode-form-draft';

	export let mode: ModeForm;
	export let snapshot: () => FormDraft;
	export let restore: (draft: FormDraft, missing: string[]) => void;
	export let blocked = false;
	export let hasContent = false;
	let saved: SavedDraft | null = null;
	let linked: { revision: string; content: string } | null = null;
	let busy = false;
	let ready = false;
	let alive = true;
	let notice = '';
	let failed = false;
	const fail = (err: unknown) => {
		if (!alive) return;
		notice = formatError(err);
		failed = true;
	};
	const read = async () => {
		busy = true;
		try {
			const row = await getDraft(localStorage.token, mode);
			if (!alive) return;
			saved = row;
			ready = true;
			failed = false;
			notice = '';
		} catch (err) { fail(err); }
		finally { busy = false; }
	};
	onMount(() => { void read(); });
	onDestroy(() => { alive = false; });

	const change = async (remove: boolean) => {
		if (busy || blocked || !ready) return;
		if (remove && (!saved || !window.confirm('移除账号中保存的这份草稿？'))) return;
		if (!remove && saved && !window.confirm('用当前内容更新账号草稿？')) return;
		busy = true;
		try {
			if (remove && saved) {
				await forgetDraft(localStorage.token, mode, saved.revision);
				saved = null;
			} else {
				const draft = snapshot();
				saved = await saveDraft(localStorage.token, mode, draft, saved?.revision ?? null);
				linked = { revision: saved.revision, content: JSON.stringify(draft) };
			}
			notice = remove ? '已移除账号草稿' : '已保存，可在其他设备继续';
			failed = false;
		} catch (err) {
			// A lost acknowledgement or another device may have changed the stored revision.
			ready = false;
			fail(err);
		} finally { busy = false; }
	};

	const resume = async () => {
		const before = JSON.stringify(snapshot());
		await read();
		if (!alive || failed || blocked) return;
		if (!saved) { notice = '这份账号草稿已移除'; return; }
		if (before !== JSON.stringify(snapshot())) { notice = '你刚编辑了当前草稿，再点一次即可载入'; return; }
		if (hasContent && !window.confirm('用账号草稿替换当前输入？')) return;
		restore(saved.draft, saved.missing_files);
		linked = { revision: saved.revision, content: JSON.stringify(snapshot()) };
		notice = saved.missing_files.length ? '已载入；请补传或移除失效附件' : '已载入账号草稿';
	};

	export const clearSubmitted = async (payload: string) => {
		if (!saved || linked?.revision !== saved.revision || linked.content !== payload) return;
		try { await forgetDraft(localStorage.token, mode, saved.revision); }
		catch { /* Keep a newer version or an unconfirmed save for manual review. */ }
	};
</script>

<div class="mb-2 flex flex-wrap items-center gap-2 px-1 text-xs text-gray-600 dark:text-gray-400" data-account-draft>
	{#if ready && hasContent}
		<button class="dc-chip" type="button" disabled={busy || blocked} on:click={() => change(false)}>稍后继续 · 保存到账号</button>
	{/if}
	{#if ready && saved}
		<button class="dc-chip" type="button" disabled={busy || blocked} on:click={resume}>继续账号草稿</button>
		<button class="dc-chip" type="button" disabled={busy || blocked} on:click={() => change(true)}>移除账号草稿</button>
	{/if}
	{#if notice}<span role="status">{notice}</span>{/if}
	{#if !ready && failed}<button type="button" class="underline" disabled={busy} on:click={read}>重新读取账号草稿</button>{/if}
</div>
