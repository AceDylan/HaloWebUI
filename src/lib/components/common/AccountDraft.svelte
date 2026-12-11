<script lang="ts">
	/**
	 * 精答 / 讨论台: keep the unsent form in the account and pick it up on another device. Saving and
	 * loading are always a click; nothing here starts a run.
	 */
	import { onMount, onDestroy } from 'svelte';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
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

	type Ask = { title: string; message: string; label: string; run: () => void };
	let ask: Ask | null = null;
	let showAsk = false;
	const confirmThen = (next: Ask) => {
		ask = next;
		showAsk = true;
	};

	const fail = (err: unknown) => {
		if (!alive) return;
		// fetch rejects with a bare TypeError when the server was never reached
		notice = err instanceof TypeError ? '网络不稳，没能确认账号草稿' : formatError(err);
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
		} catch (err) {
			fail(err);
		} finally {
			busy = false;
		}
	};
	onMount(() => {
		void read();
	});
	onDestroy(() => {
		alive = false;
	});

	const change = async (write: () => Promise<string>) => {
		if (busy || blocked || !ready) return;
		busy = true;
		try {
			notice = await write();
			failed = false;
		} catch (err) {
			// A lost acknowledgement or another device may have changed the stored revision.
			ready = false;
			fail(err);
		} finally {
			busy = false;
		}
	};
	const save = () =>
		change(async () => {
			const draft = snapshot();
			saved = await saveDraft(localStorage.token, mode, draft, saved?.revision ?? null);
			linked = { revision: saved.revision, content: JSON.stringify(draft) };
			return '已保存，可在其他设备继续';
		});
	const forget = () =>
		change(async () => {
			if (saved) await forgetDraft(localStorage.token, mode, saved.revision);
			saved = null;
			return '已移除账号草稿';
		});

	const load = () => {
		if (!saved) return;
		restore(saved.draft, saved.missing_files);
		linked = { revision: saved.revision, content: JSON.stringify(snapshot()) };
		notice = saved.missing_files.length ? '已载入；请补传或移除失效附件' : '已载入账号草稿';
	};
	const resume = async () => {
		const before = JSON.stringify(snapshot());
		await read();
		if (!alive || failed || blocked) return;
		if (!saved) {
			notice = '这份账号草稿已移除';
			return;
		}
		if (before !== JSON.stringify(snapshot())) {
			notice = '你刚编辑了当前草稿，再点一次即可载入';
			return;
		}
		if (!hasContent) return load();
		confirmThen({
			title: '用账号草稿替换当前输入？',
			message: '现在填写的问题、附件和设置会被换掉。',
			label: '替换',
			run: load
		});
	};

	/** The saved draft was just sent: it is no longer unsent work. */
	export const clearSubmitted = async (payload: string) => {
		if (!saved || linked?.revision !== saved.revision || linked.content !== payload) return;
		try {
			await forgetDraft(localStorage.token, mode, saved.revision);
		} catch {
			/* Keep a newer version or an unconfirmed save for manual review. */
		}
	};
</script>

{#if notice || (ready && (hasContent || saved))}
	<div
		class="mt-2 flex flex-wrap items-center gap-2 px-1 text-xs text-gray-500 dark:text-gray-400"
		data-account-draft
	>
		{#if ready && saved}
			<button type="button" class="dc-chip" disabled={busy || blocked} on:click={resume}>继续账号草稿</button>
		{/if}
		{#if ready && hasContent}
			<button
				type="button"
				class="dc-chip"
				disabled={busy || blocked}
				title="把没发出的内容存进账号，换一台设备也能接着写；不会自动开始"
				on:click={() =>
					saved
						? confirmThen({
								title: '更新账号草稿？',
								message: '账号里原来那份会被现在的内容换掉。',
								label: '更新',
								run: save
							})
						: save()}>{saved ? '更新账号草稿' : '保存到账号'}</button
			>
		{/if}
		{#if ready && saved}
			<button
				type="button"
				class="dc-chip"
				disabled={busy || blocked}
				on:click={() =>
					confirmThen({
						title: '移除账号草稿？',
						message: '只移除账号里保存的那份，当前输入不受影响。',
						label: '移除',
						run: forget
					})}>移除账号草稿</button
			>
		{/if}
		{#if notice}<span role="status">{notice}</span>{/if}
		{#if !ready && failed}
			<button type="button" class="dc-chip" disabled={busy} on:click={read}>重新读取</button>
		{/if}
	</div>
{/if}

<ConfirmDialog
	bind:show={showAsk}
	title={ask?.title ?? ''}
	message={ask?.message ?? ''}
	confirmLabel={ask?.label ?? ''}
	on:confirm={() => ask?.run()}
/>
