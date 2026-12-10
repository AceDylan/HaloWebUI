<script lang="ts">
	import { v4 as uuidv4 } from 'uuid';
	import {
		chats,
		config,
		settings,
		user as _user,
		mobile,
		currentChatPage,
		temporaryChatEnabled
	} from '$lib/stores';
	import { tick, getContext, onMount, createEventDispatcher } from 'svelte';
	const dispatch = createEventDispatcher();

	import { toast } from 'svelte-sonner';
	import { deleteChatBranch, getChatList, updateChatById } from '$lib/apis/chats';
	import { copyToClipboard, extractCurlyBraceWords } from '$lib/utils';

	import Message from './Messages/Message.svelte';
	import ConfirmDialog from '../common/ConfirmDialog.svelte';
	import { previewBranch, previewDelete, previewTurn, removeLocalBranch, type BranchHistory, type DeletePreview } from '$lib/utils/chat-branch-delete';
	import Loader from '../common/Loader.svelte';
	import Spinner from '../common/Spinner.svelte';

	import ChatPlaceholder from './ChatPlaceholder.svelte';

	const i18n = getContext('i18n');

	export let className = 'h-full flex pt-8';

	export let chatId = '';
	export let user = $_user;

	export let prompt;
	export let history = {};
	export let selectedModels;
	export let atSelectedModel;

	let messages = [];

	export let sendPrompt: Function;
	export let continueResponse: Function;
	export let regenerateResponse: Function;
	export let mergeResponses: Function;

	export let chatActionHandler: Function;
	export let submitMessage: Function = () => {};
	export let stopResponse: Function = async () => {};
	export let addMessages: Function = () => {};
	export let onBranchMessage: Function = () => {};
	export let branchingMessageId: string | null = null;
	export let branchSupported = false;

	export let readOnly = false;
	export let showAllMessages = false;
	export let forceExpandContent = false;
	export let initialMessagesCount = 20;
	export let messagesLoadStep = 20;
	export let deferOffscreenRendering = false;
	// A message the chat is opening at (search hit, bookmark): rendered even when
	// it is further up than the messages shown so far.
	export let revealMessageId: string | null = null;

	export let bottomPadding = false;
	export let autoScroll;

	let messagesCount = initialMessagesCount;
	let messagesLoading = false;
	let lastMessageWindowKey = '';

	$: {
		const messageWindowKey = `${chatId}:${initialMessagesCount}:${messagesLoadStep}:${showAllMessages}`;
		if (messageWindowKey !== lastMessageWindowKey) {
			lastMessageWindowKey = messageWindowKey;
			messagesCount = initialMessagesCount;
		}
	}

	$: if (revealMessageId && !showAllMessages && history?.messages?.[revealMessageId]) {
		let depth = 0;
		let message = history.currentId ? history.messages[history.currentId] : null;
		while (message && message.id !== revealMessageId) {
			depth += 1;
			message = message.parentId !== null ? history.messages[message.parentId] : null;
		}
		// One more above it, so it does not sit flush against the "load more" edge.
		if (message && depth + 2 > messagesCount) {
			messagesCount = depth + 2;
		}
	}

	const loadMoreMessages = async () => {
		const element = document.getElementById('messages-container');
		const previousScrollHeight = element?.scrollHeight ?? 0;
		const previousScrollTop = element?.scrollTop ?? 0;

		messagesLoading = true;
		messagesCount += messagesLoadStep;

		await tick();

		if (element) {
			element.scrollTop = previousScrollTop + (element.scrollHeight - previousScrollHeight);
		}

		messagesLoading = false;
	};

	$: if (history.currentId) {
		let _messages = [];

		let message = history.messages[history.currentId];
		while (message && (showAllMessages || _messages.length < messagesCount)) {
			_messages.unshift({ ...message });
			message = message.parentId !== null ? history.messages[message.parentId] : null;
		}

		messages = _messages;
	} else {
		messages = [];
	}

	$: if (autoScroll && bottomPadding) {
		(async () => {
			await tick();
			scrollToBottom();
		})();
	}

	const scrollToBottom = () => {
		const element = document.getElementById('messages-container');
		element.scrollTop = element.scrollHeight;
	};

	const updateChat = async () => {
		if (!$temporaryChatEnabled) {
			history = history;
			await tick();
			await updateChatById(localStorage.token, chatId, {
				history: history,
				messages: messages
			});

			currentChatPage.set(1);
			await chats.set(await getChatList(localStorage.token, $currentChatPage));
		}
	};

	const gotoMessage = async (message, idx) => {
		// Determine the correct sibling list (either parent's children or root messages)
		let siblings;
		if (message.parentId !== null) {
			siblings = history.messages[message.parentId].childrenIds;
		} else {
			siblings = Object.values(history.messages)
				.filter((msg) => msg.parentId === null)
				.map((msg) => msg.id);
		}

		// Clamp index to a valid range
		idx = Math.max(0, Math.min(idx, siblings.length - 1));

		let messageId = siblings[idx];

		// If we're navigating to a different message
		if (message.id !== messageId) {
			// Drill down to the deepest child of that branch
			let messageChildrenIds = history.messages[messageId].childrenIds;
			while (messageChildrenIds.length !== 0) {
				messageId = messageChildrenIds.at(-1);
				messageChildrenIds = history.messages[messageId].childrenIds;
			}

			history.currentId = messageId;
		}

		await tick();

		// Optional auto-scroll
		if ($settings?.scrollOnBranchChange ?? true) {
			const element = document.getElementById('messages-container');
			autoScroll = element.scrollHeight - element.scrollTop <= element.clientHeight + 50;

			setTimeout(() => {
				scrollToBottom();
			}, 100);
		}
	};

	const showPreviousMessage = async (message) => {
		if (message.parentId !== null) {
			let messageId =
				history.messages[message.parentId].childrenIds[
					Math.max(history.messages[message.parentId].childrenIds.indexOf(message.id) - 1, 0)
				];

			if (message.id !== messageId) {
				let messageChildrenIds = history.messages[messageId].childrenIds;

				while (messageChildrenIds.length !== 0) {
					messageId = messageChildrenIds.at(-1);
					messageChildrenIds = history.messages[messageId].childrenIds;
				}

				history.currentId = messageId;
			}
		} else {
			let childrenIds = Object.values(history.messages)
				.filter((message) => message.parentId === null)
				.map((message) => message.id);
			let messageId = childrenIds[Math.max(childrenIds.indexOf(message.id) - 1, 0)];

			if (message.id !== messageId) {
				let messageChildrenIds = history.messages[messageId].childrenIds;

				while (messageChildrenIds.length !== 0) {
					messageId = messageChildrenIds.at(-1);
					messageChildrenIds = history.messages[messageId].childrenIds;
				}

				history.currentId = messageId;
			}
		}

		await tick();

		if ($settings?.scrollOnBranchChange ?? true) {
			const element = document.getElementById('messages-container');
			autoScroll = element.scrollHeight - element.scrollTop <= element.clientHeight + 50;

			setTimeout(() => {
				scrollToBottom();
			}, 100);
		}
	};

	const showNextMessage = async (message) => {
		if (message.parentId !== null) {
			let messageId =
				history.messages[message.parentId].childrenIds[
					Math.min(
						history.messages[message.parentId].childrenIds.indexOf(message.id) + 1,
						history.messages[message.parentId].childrenIds.length - 1
					)
				];

			if (message.id !== messageId) {
				let messageChildrenIds = history.messages[messageId].childrenIds;

				while (messageChildrenIds.length !== 0) {
					messageId = messageChildrenIds.at(-1);
					messageChildrenIds = history.messages[messageId].childrenIds;
				}

				history.currentId = messageId;
			}
		} else {
			let childrenIds = Object.values(history.messages)
				.filter((message) => message.parentId === null)
				.map((message) => message.id);
			let messageId =
				childrenIds[Math.min(childrenIds.indexOf(message.id) + 1, childrenIds.length - 1)];

			if (message.id !== messageId) {
				let messageChildrenIds = history.messages[messageId].childrenIds;

				while (messageChildrenIds.length !== 0) {
					messageId = messageChildrenIds.at(-1);
					messageChildrenIds = history.messages[messageId].childrenIds;
				}

				history.currentId = messageId;
			}
		}

		await tick();

		if ($settings?.scrollOnBranchChange ?? true) {
			const element = document.getElementById('messages-container');
			autoScroll = element.scrollHeight - element.scrollTop <= element.clientHeight + 50;

			setTimeout(() => {
				scrollToBottom();
			}, 100);
		}
	};

	// A reply of the chat's latest turn is still being written.
	const replyRunning = () => {
		const current = history.currentId ? history.messages[history.currentId] : null;
		if (current?.role !== 'assistant') return false;
		const parent = current.parentId ? history.messages[current.parentId] : null;
		return (parent?.childrenIds ?? [current.id]).some((id) => {
			const reply = history.messages[id];
			return reply?.role === 'assistant' && reply.done !== true;
		});
	};

	const editMessage = async (messageId, content, submit = true, files = undefined) => {
		if (history.messages[messageId].role === 'user') {
			const hasEditedFiles = Array.isArray(files);
			const messageFiles = hasEditedFiles ? structuredClone(files) : history.messages[messageId].files;

			if (submit) {
				// The reply still running at the end of the chat is on the branch
				// this edit replaces: stop it first. Left running, a hermes task
				// went on executing out of sight next to the edited one.
				if (replyRunning()) {
					if (!(await stopResponse())) return false;
				}
				// New user message
				let userPrompt = content;
				let userMessageId = uuidv4();
				// An edited message is resent with the Hermes choices it was sent
				// with, as regenerating does: fixing a typo in a task handed to
				// reclaude must not turn it into a direct Hermes reply.
				const sentHermesOptions = history.messages[messageId].hermesOptions;

				let userMessage = {
					id: userMessageId,
					parentId: history.messages[messageId].parentId,
					childrenIds: [],
					role: 'user',
					content: userPrompt,
					...(Array.isArray(messageFiles) && messageFiles.length > 0
						? { files: structuredClone(messageFiles) }
						: {}),
					...(sentHermesOptions ? { hermesOptions: structuredClone(sentHermesOptions) } : {}),
					models: selectedModels,
					timestamp: Math.floor(Date.now() / 1000) // Unix epoch
				};

				let messageParentId = history.messages[messageId].parentId;

				if (messageParentId !== null) {
					history.messages[messageParentId].childrenIds = [
						...history.messages[messageParentId].childrenIds,
						userMessageId
					];
				}

				history.messages[userMessageId] = userMessage;
				history.currentId = userMessageId;

				await tick();
				await sendPrompt(history, userPrompt, userMessageId);
			} else {
				// Edit user message
				history.messages[messageId].content = content;
				if (hasEditedFiles) {
					if (messageFiles.length > 0) {
						history.messages[messageId].files = structuredClone(messageFiles);
					} else {
						delete history.messages[messageId].files;
					}
				}
				history.messages[messageId].editCount = (history.messages[messageId].editCount || 0) + 1;
				history.messages[messageId].lastEditAt = Math.floor(Date.now() / 1000);
				await updateChat();
			}
		} else {
			if (submit) {
				// New response message
				const responseMessageId = uuidv4();
				const message = history.messages[messageId];
				const parentId = message.parentId;

				const responseMessage = {
					...message,
					id: responseMessageId,
					parentId: parentId,
					childrenIds: [],
					files: undefined,
					content: content,
					timestamp: Math.floor(Date.now() / 1000) // Unix epoch
				};

				history.messages[responseMessageId] = responseMessage;
				history.currentId = responseMessageId;

				// Append messageId to childrenIds of parent message
				if (parentId !== null) {
					history.messages[parentId].childrenIds = [
						...history.messages[parentId].childrenIds,
						responseMessageId
					];
				}

				await updateChat();
			} else {
				// Edit response message
				history.messages[messageId].originalContent = history.messages[messageId].content;
				history.messages[messageId].content = content;
				history.messages[messageId].editCount = (history.messages[messageId].editCount || 0) + 1;
				history.messages[messageId].lastEditAt = Math.floor(Date.now() / 1000);
				await updateChat();
			}
		}
	};

	const actionMessage = async (actionId, message, event = null) => {
		await chatActionHandler(chatId, actionId, message.model, message.id, event);
	};

	const saveMessage = async (messageId, message) => {
		history.messages[messageId] = message;
		await updateChat();
	};

	let branchDialogOpen = false;
	let deletingBranch = false;
	// `turn`: this question can also go alone, keeping the conversation after it
	let pendingBranch: { chatId: string; preview: DeletePreview; turn?: DeletePreview | null; branch?: DeletePreview } | null = null;
	$: if (pendingBranch && pendingBranch.chatId !== chatId) {
		pendingBranch = null;
		branchDialogOpen = false;
	}

	// Buttons only request a preview. Changes are committed after confirming this exact set of ids.
	const deleteMessage = (id: string) => {
		if (readOnly || deletingBranch) return;
		const preview = previewBranch(history as BranchHistory, id);
		if (!preview) return;
		const turn = previewTurn(history as BranchHistory, id);
		if (turn ? turn.running : preview.running) { toast.error('分支中有正在生成的回复，请先停止或等待结束。'); return; }
		pendingBranch = { chatId, preview: turn ?? preview, turn, branch: preview };
		branchDialogOpen = true;
	};
	const confirmBranchDeletion = async () => {
		if (!pendingBranch || pendingBranch.chatId !== chatId || readOnly || deletingBranch) {
			throw new Error('No active confirmation');
		}
		const pending = pendingBranch;
		const fresh = previewDelete(history as BranchHistory, pending.preview.root, pending.preview.scope);
		if (!fresh || fresh.running || fresh.ids.length !== pending.preview.ids.length || fresh.ids.some((id,i) => id !== pending.preview.ids[i])) {
			branchDialogOpen = false;
			pendingBranch = null;
			toast.error('对话已改变，未删除任何消息；请重新选择并确认。');
			throw new Error('Changed branch');
		}
		deletingBranch = true;
		try {
			if (!$temporaryChatEnabled) {
				const receipt = (await deleteChatBranch(localStorage.token, pending.chatId, pending.preview.root, pending.preview.ids, pending.preview.scope)).chat.history;
				if (!receipt?.messages || pending.preview.ids.some((id) => receipt.messages[id])) throw new Error('未收到确认');
			}
			if (chatId === pending.chatId && pendingBranch === pending) {
				// A sibling may have streamed, or the reader switched branches during the request.
				// Apply only the confirmed deletion to this view, not an older whole-chat snapshot.
				const local = history as BranchHistory;
				const remaining = previewDelete(local, pending.preview.root, pending.preview.scope);
				if (remaining && pending.preview.ids.length === remaining.ids.length
					&& pending.preview.ids.every((id,i) => remaining.ids[i] === id)) {
					history = removeLocalBranch(local, pending.preview);
				} else if (local.messages[pending.preview.root]) {
					toast.info('删除已确认；本地分支随后发生变化，请刷新核对。');
				}
				branchDialogOpen = false;
				pendingBranch = null;
			}
		} catch (error) {
			if (chatId === pending.chatId) {
				const detail = error && typeof error === 'object' && 'detail' in error ? error.detail : null;
				toast.error(typeof detail === 'string' ? detail : '删除结果未确认；保留当前内容，请刷新核对后重试。');
			}
			throw error; // ConfirmDialog keeps the preview open for retry.
		} finally {
			deletingBranch = false;
		}
	};

	const triggerScroll = () => {
		if (autoScroll) {
			const element = document.getElementById('messages-container');
			autoScroll = element.scrollHeight - element.scrollTop <= element.clientHeight + 50;
			setTimeout(() => {
				scrollToBottom();
			}, 100);
		}
	};
</script>

{#if pendingBranch}
	<ConfirmDialog bind:show={branchDialogOpen}
		title={pendingBranch.turn ? '删除这条提问？' : pendingBranch.preview.ids.length === 1 ? '删除这条消息？' : '删除这条消息和后面的内容？'}
		confirmLabel={`删除 ${pendingBranch.preview.ids.length} 条消息`}
		closeOnConfirm={false} confirmDisabled={deletingBranch} cancelDisabled={deletingBranch}
		onConfirm={confirmBranchDeletion}>
		<div data-delete-branch-preview class="flex-1 space-y-3 text-sm leading-6 text-gray-500 dark:text-gray-400">
			{#if pendingBranch.turn && pendingBranch.branch}
				<div class="space-y-2" role="radiogroup" aria-label="删除范围">
					{#each [
						{ preview: pendingBranch.turn, label: '只删这一轮', note: `这条提问和它的回答，共 ${pendingBranch.turn.ids.length} 条；后面的对话保留` },
						{ preview: pendingBranch.branch, label: '连同后面的对话一起删除', note: `共 ${pendingBranch.branch.ids.length} 条（含 ${pendingBranch.branch.questions} 条提问）` }
					] as option (option.label)}
						{@const on = pendingBranch.preview === option.preview}
						<button type="button" role="radio" aria-checked={on} disabled={deletingBranch}
							class="flex w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition {on
								? 'border-gray-400 bg-gray-50 dark:border-gray-500 dark:bg-white/[0.06]'
								: 'border-gray-200 hover:bg-gray-50 dark:border-gray-800 dark:hover:bg-white/[0.04]'}"
							data-delete-scope={option.preview.scope ?? 'branch'}
							on:keydown={(event) => event.key === 'Enter' && event.stopPropagation()}
							on:click={() => pendingBranch && (pendingBranch = { ...pendingBranch, preview: option.preview })}>
							<span class="mt-1 grid size-4 shrink-0 place-items-center rounded-full border {on ? 'border-gray-900 dark:border-gray-100' : 'border-gray-300 dark:border-gray-600'}" aria-hidden="true">
								{#if on}<span class="size-2 rounded-full bg-gray-900 dark:bg-gray-100"></span>{/if}
							</span>
							<span class="min-w-0">
								<span class="block font-medium text-gray-900 dark:text-gray-100">{option.label}</span>
								<span class="block text-xs leading-5">{option.note}</span>
							</span>
						</button>
					{/each}
				</div>
				<p>其他分支不受影响。删除后不能恢复。</p>
			{:else if pendingBranch.preview.ids.length === 1}
				<p>删除后不能恢复。</p>
			{:else}
				<p>会删除这条消息和它后面的所有消息，共 {pendingBranch.preview.ids.length} 条（含 {pendingBranch.preview.questions} 条提问）。其他分支不受影响。删除后不能恢复。</p>
			{/if}
		</div>
	</ConfirmDialog>
{/if}

<div class={className}>
	{#if Object.keys(history?.messages ?? {}).length == 0}
		<ChatPlaceholder
			modelIds={selectedModels}
			{atSelectedModel}
			submitPrompt={async (p) => {
				let text = p;

				if (p.includes('{{CLIPBOARD}}')) {
					const clipboardText = await navigator.clipboard.readText().catch((err) => {
						toast.error($i18n.t('Failed to read clipboard contents'));
						return '{{CLIPBOARD}}';
					});

					text = p.replaceAll('{{CLIPBOARD}}', clipboardText);
				}

				prompt = text;
				await tick();
			}}
		/>
	{:else}
		<div class="w-full pt-2">
			{#key chatId}
				<div class="w-full">
					{#if messages.at(0)?.parentId !== null}
						<Loader
							on:visible={(e) => {
								console.log('visible');
								if (!messagesLoading) {
									loadMoreMessages();
								}
							}}
						>
							<div class="w-full flex justify-center py-1 text-xs animate-pulse items-center gap-2">
								<Spinner className=" size-4" />
								<div class=" ">Loading...</div>
							</div>
						</Loader>
					{/if}

					{#each messages as message, messageIdx (message.id)}
						<Message
							{chatId}
							bind:history
							messageId={message.id}
							idx={messageIdx}
							{user}
							{gotoMessage}
							{showPreviousMessage}
							{showNextMessage}
							{updateChat}
							{editMessage}
							{deleteMessage}
							{actionMessage}
							{saveMessage}
							{submitMessage}
							{regenerateResponse}
							{continueResponse}
							{mergeResponses}
							{addMessages}
							{onBranchMessage}
							{branchingMessageId}
							{branchSupported}
							{triggerScroll}
							{readOnly}
							{forceExpandContent}
							deferOffscreenRendering={deferOffscreenRendering && !showAllMessages}
						/>
					{/each}
				</div>
				<div class="pb-16" />
				{#if bottomPadding}
					<div class="  pb-6" />
				{/if}
			{/key}
		</div>
	{/if}
</div>
