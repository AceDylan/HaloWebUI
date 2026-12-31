<script lang="ts">
	import { toast } from 'svelte-sonner';

	import { tick, getContext, onMount, createEventDispatcher } from 'svelte';
	const dispatch = createEventDispatcher();
	const i18n = getContext('i18n');

	import { settings } from '$lib/stores';
	import { copyToClipboard } from '$lib/utils';

	import { parseHermesRunNotice } from '$lib/utils/hermes';

	import HermesRunNotice from './HermesRunNotice.svelte';
	import MultiResponseMessages from './MultiResponseMessages.svelte';
	import ResponseMessage from './ResponseMessage.svelte';
	import UserMessage from './UserMessage.svelte';

	export let chatId;
	export let idx = 0;

	export let history;
	export let messageId;

	export let user;

	export let gotoMessage;
	export let showPreviousMessage;
	export let showNextMessage;
	export let updateChat;

	export let editMessage;
	export let saveMessage;
	export let deleteMessage;
	export let actionMessage;
	export let submitMessage;

	export let regenerateResponse;
	export let continueResponse;
	export let mergeResponses;

	export let addMessages;
	export let onBranchMessage: Function = () => {};
	export let branchingMessageId: string | null = null;
	export let branchSupported = false;
	export let triggerScroll;
	export let readOnly = false;
	export let forceExpandContent = false;
	export let deferOffscreenRendering = false;

	$: runNotice = parseHermesRunNotice(history.messages[messageId]);
</script>

<!-- pt-1/-mt-1: content-visibility clips painting to this box, and the avatar's halo
     reaches 3.5px above the message; the padding gives it room without moving anything. -->
<!-- The initial scroll needs the real height of the newest reply. For older messages,
     remember the measured height when the selection overlay closes and containment
     resumes. Falling back to 900px there clamps scrollTop inside a long reply. -->
<div
	class="halo-message flex flex-col justify-between px-4 sm:px-8 pt-1 -mt-1 mb-3 w-full {($settings?.widescreenMode ?? null)
		? 'max-w-full'
		: 'max-w-5xl'} mx-auto rounded-lg group"
	style={deferOffscreenRendering && messageId !== history.currentId
		? 'content-visibility: auto; contain-intrinsic-size: 0 auto 900px;'
		: ''}
>
	{#if history.messages[messageId]}
		{#if runNotice}
			<HermesRunNotice
				notice={runNotice}
				content={history.messages[messageId].content ?? ''}
				report={history.messages[history.messages[messageId].childrenIds?.[0]]?.content ?? ''}
			/>
		{:else if history.messages[messageId].role === 'user'}
			<UserMessage
				{user}
				{history}
				{messageId}
				isFirstMessage={idx === 0}
				siblings={history.messages[messageId].parentId !== null
					? (history.messages[history.messages[messageId].parentId]?.childrenIds ?? [])
					: (Object.values(history.messages)
							.filter((message) => message.parentId === null)
							.map((message) => message.id) ?? [])}
				{gotoMessage}
				{showPreviousMessage}
				{showNextMessage}
				{editMessage}
				{deleteMessage}
				{onBranchMessage}
				{branchingMessageId}
				{branchSupported}
				{readOnly}
			/>
		{:else if history.messages[messageId]?.discussion?.enabled === true || (history.messages[history.messages[messageId].parentId]?.models?.length ?? 1) === 1}
			<ResponseMessage
				{chatId}
				{history}
				{messageId}
				isLastMessage={messageId === history.currentId}
				siblings={history.messages[history.messages[messageId].parentId]?.childrenIds ?? []}
				{gotoMessage}
				{showPreviousMessage}
				{showNextMessage}
				{updateChat}
				{editMessage}
				{saveMessage}
				{actionMessage}
				{submitMessage}
				{deleteMessage}
				{continueResponse}
				{regenerateResponse}
				{addMessages}
				{onBranchMessage}
				{branchingMessageId}
				{branchSupported}
				{readOnly}
				{forceExpandContent}
			/>
		{:else}
			<MultiResponseMessages
				bind:history
				{chatId}
				{messageId}
				isLastMessage={messageId === history?.currentId}
				{updateChat}
				{editMessage}
				{saveMessage}
				{actionMessage}
				{submitMessage}
				{deleteMessage}
				{continueResponse}
				{regenerateResponse}
				{mergeResponses}
				{triggerScroll}
				{addMessages}
				{onBranchMessage}
				{branchingMessageId}
				{branchSupported}
				{readOnly}
				{forceExpandContent}
			/>
		{/if}
	{/if}
</div>

<style>
	/* what opens on selected text (提问 / 解释 / 核实) reaches past a short message, and on a phone
	   is fixed to the screen: the containment would cut it off, so it is lifted while one is open */
	:global(.halo-message:has([data-halo-selection-float])) {
		content-visibility: visible !important;
	}
</style>
