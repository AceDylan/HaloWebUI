<script lang="ts">
	import { getContext, onDestroy } from 'svelte';
	import type { Writable } from 'svelte/store';
	import type { i18n as I18n } from 'i18next';
	import { toast } from 'svelte-sonner';
	import { models, config, user } from '$lib/stores';
	import { deleteSharedChatById, getChatById, shareChatById } from '$lib/apis/chats';
	import { copyToClipboard } from '$lib/utils';
	import { findModelByIdentity } from '$lib/utils/model-identity';

	import Modal from '../common/Modal.svelte';
	import HaloDialogHeader from '$lib/components/common/HaloDialogHeader.svelte';
	import Link from '../icons/Link.svelte';

	export let chatId: string;
	export let show = false;

	const i18n = getContext<Writable<I18n>>('i18n');
	type ChatRecord = { id: string; share_id?: string | null; chat: { models: string[] } };
	const isRecord = (value: unknown): value is Record<string, unknown> =>
		value !== null && typeof value === 'object' && !Array.isArray(value);
	const readRecord = (value: unknown): ChatRecord | null => {
		if (!isRecord(value) || typeof value.id !== 'string' || !isRecord(value.chat)) return null;
		const shareId = value.share_id;
		if (shareId != null && typeof shareId !== 'string') return null;
		const models = Array.isArray(value.chat.models)
			? value.chat.models.filter((model): model is string => typeof model === 'string')
			: [];
		return { id: value.id, share_id: shareId, chat: { ...value.chat, models } };
	};
	let chat: ChatRecord | null = null;
	let shareUrl = '';
	let state: 'idle' | 'loading' | 'copying' | 'saving' | 'revoking' = 'idle';
	let notice = '';
	let needsReload = false;
	let generation = 0;
	// Closing the modal does not cancel an already dispatched write. On reopening the
	// same chat, wait for that request before reading its snapshot or offering another write.
	const mutations = new Map<string, Promise<unknown>>();
	const active = (g: number, id: string) => g === generation && show && chatId === id;
	const urlOf = (id: string) => new URL('/s/' + encodeURIComponent(id), window.location.href).href;

	async function load(open: boolean, id: string) {
		const g = ++generation;
		chat = null;
		shareUrl = '';
		notice = '';
		needsReload = false;
		state = 'idle';
		if (!open || !id) return;
		state = 'loading';
		try {
			await mutations.get(id)?.catch(() => {});
			if (!active(g, id)) return;
			const found = readRecord(await getChatById(localStorage.token, id));
			if (!active(g, id)) return;
			if (!found || found.id !== id) throw new Error();
			chat = found;
			shareUrl = found.share_id ? urlOf(found.share_id) : '';
		} catch {
			if (active(g, id)) {
				needsReload = true;
				notice = 'Could not confirm the shared link. Check its status before trying again.';
			}
		} finally {
			if (active(g, id)) state = 'idle';
		}
	}

	async function copy(url: string, g: number, id: string) {
		state = 'copying';
		const ok = await copyToClipboard(url).catch(() => false);
		if (!active(g, id)) return;
		if (ok) {
			notice = '';
			toast.success($i18n.t('Copied shared chat URL to clipboard!'));
		} else {
			notice = 'The link is active, but copying failed. Select it to copy manually or try copying again.';
		}
		state = 'idle';
	}

	async function change(kind: 'share' | 'revoke') {
		if (!chat || state !== 'idle' || needsReload) return;
		const g = generation;
		const id = chatId;
		state = kind === 'revoke' ? 'revoking' : 'saving';
		notice = '';
		const request = kind === 'revoke' ? deleteSharedChatById(localStorage.token, id) : shareChatById(localStorage.token, id);
		mutations.set(id, request);
		try {
			const result = await request;
			if (!active(g, id)) return;
			if (kind === 'revoke') {
				if (result !== true) throw new Error();
				shareUrl = '';
				chat = { ...chat, share_id: null };
				notice = 'Shared link revoked.';
			} else {
				if (!isRecord(result) || typeof result.id !== 'string' || !result.id) throw new Error();
				shareUrl = urlOf(result.id);
				chat = { ...chat, share_id: result.id };
				await copy(shareUrl, g, id);
			}
		} catch {
			if (active(g, id)) {
				needsReload = true;
				notice = 'Could not confirm the shared link. Check its status before trying again.';
			}
		} finally {
			if (mutations.get(id) === request) mutations.delete(id);
			if (active(g, id)) state = 'idle';
		}
	}

	function copyOrCreate() {
		if (state !== 'idle' || needsReload) return;
		if (shareUrl) void copy(shareUrl, generation, chatId);
		else void change('share');
	}

	const shareChat = async () => {
		if (!chat) return;
		const _chat = chat.chat;

		toast.success($i18n.t('Redirecting you to Open WebUI Community'));
		const url = 'https://openwebui.com';
		// const url = 'http://localhost:5173';

		const tab = await window.open(`${url}/chats/upload`, '_blank');
		window.addEventListener(
			'message',
			(event) => {
				if (!tab || event.origin !== url || event.source !== tab) return;
				if (event.data === 'loaded') {
					tab.postMessage(
						JSON.stringify({
							chat: _chat,
							models: _chat.models
								.map((id) => findModelByIdentity($models, id))
								.filter(Boolean)
						}),
						url
					);
				}
			},
			false
		);
	};

	$: void load(show, chatId);
	onDestroy(() => { generation++; });
</script>

<Modal bind:show size="md">
	<HaloDialogHeader onClose={() => (show = false)}>{$i18n.t('Share Chat')}</HaloDialogHeader>
	<div class="px-5 pt-4 pb-5 text-sm text-gray-600 dark:text-gray-300">
		{#if state === 'loading'}<p role="status" class="text-gray-500 dark:text-gray-400">{$i18n.t('Loading...')}</p>{/if}
		{#if notice}<p class="mb-3 rounded-xl bg-gray-50 px-3 py-2 text-xs leading-5 text-gray-700 ring-1 ring-gray-200/70 dark:bg-white/[0.04] dark:text-gray-200 dark:ring-white/10" role="status" data-share-notice>{$i18n.t(notice)}</p>{/if}
		{#if needsReload}
			<button type="button" class="halo-button halo-button--secondary" on:click={() => load(show, chatId)}>{$i18n.t('Retry')}</button>
		{:else if chat}
			<p class="leading-6">{$i18n.t("Messages you send after creating your link won't be shared. Anyone with the link can read this chat without signing in, and nothing else.")}</p>
			{#if shareUrl}
				<label class="mt-3 block">
					<span class="text-xs text-gray-500 dark:text-gray-400">{$i18n.t('Shared link')}</span>
					<input class="halo-input mt-1 w-full" type="text" readonly value={shareUrl}
						on:focus={(event) => event.currentTarget.select()} data-share-url />
				</label>
			{/if}
			<div class="mt-4 flex flex-wrap justify-end gap-2">
				{#if shareUrl}
					<button type="button" class="halo-button halo-button--ghost" disabled={state !== 'idle'} data-share-revoke
						on:click={() => change('revoke')}>{$i18n.t('delete this link')}</button>
					<button type="button" class="halo-button halo-button--secondary" disabled={state !== 'idle'} data-share-update
						on:click={() => change('share')}>{$i18n.t('Update and Copy Link')}</button>
				{/if}
				{#if $config?.features.enable_community_sharing && $user?.role === 'admin'}
					<button type="button" class="halo-button halo-button--secondary" disabled={state !== 'idle'}
						on:click={() => { shareChat(); show = false; }}>{$i18n.t('Share to Open WebUI Community')}</button>
				{/if}
				<button type="button" class="halo-button halo-button--primary flex items-center gap-1"
					id="copy-and-share-chat-button" disabled={state !== 'idle'} on:click={copyOrCreate}>
					<Link />{$i18n.t(shareUrl ? 'Copy Link' : 'Create and Copy Link')}
				</button>
			</div>
		{/if}
	</div>
</Modal>
