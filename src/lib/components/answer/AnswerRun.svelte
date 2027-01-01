<script lang="ts">
	import UnsentHandoff from '$lib/components/common/UnsentHandoff.svelte';
	import { stopNotice } from '$lib/utils/mode-stop';
	import AnswerAttribution from '$lib/components/discuss/AnswerAttribution.svelte';
	import AutoRouteNotice from '$lib/components/auto/AutoRouteNotice.svelte';
	import { WEBUI_API_BASE_URL } from '$lib/constants';
	import { onDestroy, onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { fade, fly, slide } from 'svelte/transition';
	import { toast } from 'svelte-sonner';

	import '$lib/components/teams/teams.css';
	import '$lib/components/discuss/discuss.css';
	import './answer.css';
	import { chatId as currentChatId, config, mobile, models, pendingMessageReveal, showSidebar, socket, user, WEBUI_NAME } from '$lib/stores';
	import {
		confirmAnswer,
		deleteAnswer,
		digAnswer,
		getAnswer,
		makeAnswerCard,
		makeAnswerPicture,
		reportBackAnswer,
		retryAnswer,
		revertAnswerUpgrade,
		stopAnswer,
		type AnswerDetail,
		type AnswerRun,
		type DeepQuestion
	} from '$lib/apis/answers';
	import { refreshModels } from '$lib/services/models';
	import { answerContinuation, citationEvidence } from '$lib/components/discuss/citation-handoff';
	import { saveVaultNote, type VaultSaveCategory } from '$lib/apis/vault';
	import { copyToClipboard } from '$lib/utils';
	import { handOff, HANDOFF_PATH } from '$lib/utils/handoff';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import SpeakButton from '$lib/components/common/SpeakButton.svelte';
	import { hasSpokenContent } from '$lib/utils/speech-text';
	import MenuLines from '$lib/components/icons/MenuLines.svelte';
	import { elapsed, now, timeAgo } from '$lib/components/teams/clock';
	import StatusChip from '$lib/components/teams/StatusChip.svelte';
	import RunConsole from '$lib/components/starcore/RunConsole.svelte';
	import ClampText from '$lib/components/starcore/ClampText.svelte';
	import { trackHeight } from '$lib/components/starcore/track-height';
	import { currentStep, reportStep, shortId, type RunTone, type TelemetryItem } from '$lib/components/starcore/run-model';
	import ResearchPanel from '$lib/components/discuss/ResearchPanel.svelte';
	import MemoriesPanel from '$lib/components/discuss/MemoriesPanel.svelte';
	import VaultNotesPanel from '$lib/components/discuss/VaultNotesPanel.svelte';
	import LocalInspectPanel from '$lib/components/discuss/LocalInspectPanel.svelte';
	import ConclusionPicture from '$lib/components/discuss/ConclusionPicture.svelte';
	import ConclusionBody from '$lib/components/discuss/ConclusionBody.svelte';
	import FinishChips from '$lib/components/discuss/FinishChips.svelte';
	import { artUrl } from '$lib/components/orbit/art';
	import { playOn } from '$lib/components/orbit/on';
	import { beaconsFromAnswerRun } from '$lib/components/orbit/beacon-map';
	import BeaconRadar from '$lib/components/orbit/BeaconRadar.svelte';
	import { loadIntelPicks, saveIntelPicks, type IntelPick } from '$lib/components/orbit/intel-officer';
	import FigureCheck from './FigureCheck.svelte';
	import { pickChecks, verdictsOf, type Verdict } from './source-check';
	import { cardDesigning, linkCitations, modelById, pictureStep, retryText, seconds, tokens } from '$lib/components/discuss/model';
	import AssistantAvatar from './AssistantAvatar.svelte';
	import DeepDig from './DeepDig.svelte';
	import DeepPanel from './DeepPanel.svelte';
	import DeepQuestions from './DeepQuestions.svelte';
	import type { HeadingItem } from '$lib/utils/headings';
	import {
		ACTION_LABEL,
		actionSentence,
		answerActivity,
		answerWorked,
		applyEvent,
		castOfAnswer,
		cutOffLine,
		isConfirming,
		isDrawing,
		isLive,
		questionTitle,
		retryLabel,
		runStepsOf,
		statusLabel,
		type AnswerEvent
	} from './model';

	/** One 精答: the dispatcher picking (or writing) an assistant, then its answer, streaming. */
	export let chatId: string;

	let detail: AnswerDetail | null = null;
	let run: AnswerRun | null = null;
	let loadError = '';
	let stopWatch: { executionId: string; message: string } | null = null;
	let busy = false;
	let showMenu = false;
	let showDelete = false;
	let showPrompt = false;
	let reloadTimer: ReturnType<typeof setTimeout> | null = null;
	let pollTimer: ReturnType<typeof setInterval> | null = null;
	let boundSocket: any = null;
	let modelsRefreshedFor = '';
	// the floating dock's height: the scroller keeps that much room under the last lines
	let dockHeight = 0;

	// The 「在「助手」里编辑」 link opens the assistant manager: only for those who may open it.
	$: mayManageAssistants =
		$user?.role === 'admin' ||
		!!($user?.permissions as { workspace?: { models?: boolean } } | undefined)?.workspace?.models;
	$: delivered = Boolean(run?.origin?.chatId && run.status === 'done' && detail?.report?.run_id === run.id && detail.report?.message_id);
	$: awaitingDelivery = Boolean(run?.origin?.chatId && run.status === 'done' && !delivered);
	$: deliveryLabel = delivered ? '已完成 · 已送达' : awaitingDelivery ? '已完成 · 待送达' : '';

	$: title = detail?.title ?? '精答';
	$: liveNow = !!run && isLive(run.status);
	// answered, the picture still being drawn (结论配图): not quite finished yet
	$: drawing = isDrawing(run, $now);
	// the run's 星核执行舱: the same steps, read-outs and controls as its card in a chat; sent from
	// a chat, it ends with the result back in that chat, as the card does
	$: steps = run
		? [
				...runStepsOf(run, $now),
				...(run.origin?.chatId ? [reportStep({ delivered, ready: run.status === 'done' && !drawing })] : [])
			]
		: [];
	// 深度研究: its questions are listed and wait for the user
	$: deep = run?.deep ?? null;
	$: confirming = isConfirming(run);
	// 补查 of one question: the finished report stays as it is until that is done
	$: digging = run?.status === 'done' && deep?.dig?.status === 'running';
	// the text was changed since it went to that chat
	$: outdated = delivered && !digging && (deep?.digs?.length ?? 0) > (detail?.report?.edition ?? 0);
	$: ended = !!run && !liveNow && run.status !== 'done' && !confirming;
	// the result going back to the chat it came from: on its way for a while after it was written
	$: reportFrom = run?.illustration?.endedAt || run?.endedAt || 0;
	$: arriving = awaitingDelivery && !drawing && reportFrom > 0 && $now * 1000 - reportFrom < 45000;
	$: tone = (
		liveNow || drawing
			? 'moving'
			: run?.status === 'done'
				? awaitingDelivery
					? 'arriving'
					: 'done'
				: run?.status === 'error'
					? 'attention'
					: ended
						? 'paused'
						: 'waiting'
	) as RunTone;
	$: statusText = run ? (digging ? '补查中' : drawing ? '已答完 · 配图中' : deliveryLabel || statusLabel(run.status, deep)) : '';
	$: chipStatus = liveNow || drawing || digging ? 'running' : confirming ? 'waiting_user' : awaitingDelivery ? 'waiting_deps' : run?.status === 'done' ? 'done' : run?.status === 'error' ? 'failed' : 'stopped';
	$: stageLabel = !run
		? ''
		: drawing
			? '配图中'
			: run.status === 'done'
				? run.origin?.chatId
					? delivered
						? '已发回'
						: arriving
							? '发回中'
							: '待发回'
					: statusLabel(run.status, deep)
				: liveNow
					? (currentStep(steps)?.label ?? statusLabel(run.status, deep))
					: statusLabel(run.status, deep);
	$: nowLine = !run
		? ''
		: ended
			? run.status === 'error'
				? run.error || '出错'
				: run.status === 'interrupted'
					? cutOffLine(run, $now)
					: `停在「${currentStep(steps)?.label ?? '精答'}」`
			: drawing
				? `正在配图 · ${run.illustration?.template ? `「${run.illustration.template}」· ` : ''}${pictureStep(run.illustration)}`
				: answerActivity(run);
	// how long it worked: its parts' own times (a run answered again later keeps its first start;
	// the card in its chat shows this same figure)
	$: worked = answerWorked(run, $now);
	$: decider = run?.plan?.decider ?? null;
	$: telemetry = (
		run
			? [
					{
						key: 'stage',
						label: '阶段',
						value: stageLabel,
						lamp: tone,
						tone: tone === 'attention' ? 'attention' : tone === 'paused' ? 'paused' : 'hue'
					},
					{
						key: 'now',
						label: liveNow || drawing ? '当前动作' : run.status === 'done' ? '完成' : run.status === 'error' ? '原因' : '状态',
						value: nowLine,
						wide: true,
						live: liveNow || drawing,
						...(ended ? { tone: tone === 'attention' ? 'attention' : 'paused' } : {}),
						valueAttrs: { 'data-answer-now': true }
					},
					{ key: 'planner', label: '调度', value: run.planner?.name ?? '' },
					...(decider
						? [
								{
									key: 'decider',
									label: '辅助决策',
									value: `${decider.name}${decider.fallback ? '（未采用）' : '（参考意见）'}`,
									title: decider.fallback ? `没用上：${decider.reason ?? ''}` : '',
									attrs: { 'data-decision-note': true, 'data-fallback': decider.fallback ? 'true' : 'false' }
								}
							]
						: []),
					{ key: 'assistant', label: deep ? '执笔' : '助手', value: assistant?.name ?? '' },
					{ key: 'sources', label: '来源', value: sources.length ? String(sources.length) : '', num: true },
					...(worked !== null
						? [{ key: 'clock', label: liveNow ? '已用' : '用时', value: elapsed(worked), num: true, attrs: { 'data-answer-clock': true } }]
						: []),
					{ key: 'tokens', label: 'tokens', value: tokens(answer?.usage?.total_tokens), num: true }
				]
			: []
	) as TelemetryItem[];
	$: assistant = run?.assistant ?? null;
	$: answer = run?.answer ?? null;
	// a report is written while it can still go on: what it cites is linked all along
	$: sources = run?.research?.status === 'done' || deep ? (run?.research?.sources ?? []) : [];
	$: answerState = (answer?.status === 'streaming' ? (answer.thinking && !answer.content ? 'thinking' : 'streaming') : (answer?.status ?? 'waiting')) as
		| 'thinking'
		| 'streaming'
		| 'waiting'
		| 'done'
		| 'error'
		| 'stopped';
	$: took = seconds(answer?.startedAt, answer?.endedAt);
	$: retrying = answer?.retry ? retryText(answer.retry, $now) : '';
	$: canRetry = ended;
	// the report's contents: its sections, once there are a few
	let headings: HeadingItem[] = [];
	$: contents = deep ? headings.filter((h) => h.depth === 2) : [];
	const toSection = (id: string) => {
		const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
		document.getElementById(id)?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
	};
	// 精答情报官: persisted tagged sources for the current answer run
	let intelPicks: IntelPick[] = [];
	let intelLoadedKey = '';
	$: intelRunKey = run?.id ? `ans:${run.id}` : '';
	$: if (intelRunKey && intelRunKey !== intelLoadedKey) {
		intelLoadedKey = intelRunKey;
		intelPicks = loadIntelPicks(intelRunKey);
	}
	function updateIntelPicks(next: IntelPick[]) {
		intelPicks = next;
		if (intelRunKey) saveIntelPicks(intelRunKey, next);
	}
	// 抽查出处: three sentences of the finished answer, beside the pages they cite
	$: dug = deep?.digs ?? [];
	$: checkKey = [run?.id ?? '', answer?.endedAt ?? run?.executionId ?? '', ...(dug.length ? [dug.length] : [])].join(':');
	$: checks = answerState === 'done' && run?.status === 'done' && !liveNow ? pickChecks(answer?.content ?? '', sources, checkKey) : [];
	let checking = false;
	let checked: Verdict[] = [];
	// said here or on another device, whichever got further
	$: saidElsewhere = detail?.check?.key === checkKey ? detail.check.verdicts : [];
	$: checked = checks.length ? [verdictsOf(checkKey), saidElsewhere].sort((a, b) => b.length - a.length)[0] : [];
	$: checkLabel = !checked.length
		? '抽查 3 句'
		: checked.length < checks.length
			? `抽查 3 句 · 还有 ${checks.length - checked.length} 句`
			: `抽查过 3 句${checked.includes('no') ? ` · ${checked.filter((v) => v === 'no').length} 句对不上` : ''}`;
	$: canRevert = !!assistant && assistant.action === 'update' && !assistant.reverted && !liveNow;
	$: teamsEnabled = !!$config?.features?.enable_agent_teams;
	$: studioAllowed = !!$config?.features?.enable_image_generation && ($user?.role === 'admin' || !!($user as any)?.permissions?.features?.image_generation);
	$: knownAssistant = assistant?.saved ? modelById($models as any[], assistant.id) : undefined;
	$: canSpeakAnswer =
		Boolean(answer?.content) &&
		answerState === 'done' &&
		run?.status === 'done' &&
		!liveNow &&
		(!$user || $user.role === 'admin' || ($user.permissions?.chat?.tts ?? true)) &&
		hasSpokenContent(answer?.content ?? '');

	// A new or upgraded assistant is not in the app's model list yet: fetch it once, so the chat
	// (and the model menu) know it when the user follows up.
	$: if (assistant?.saved && (assistant.action === 'create' || assistant.action === 'update') && modelsRefreshedFor !== `${assistant.id}:${assistant.action}`) {
		modelsRefreshedFor = `${assistant.id}:${assistant.action}`;
		if (assistant.action === 'update' || !knownAssistant) {
			refreshModels(localStorage.token, { force: true, reason: 'answer-desk' }).catch(() => {});
		}
	}

	// ---- data ---------------------------------------------------------------------------------

	const load = async () => {
		try {
			const res = await getAnswer(localStorage.token, chatId);
			detail = res;
			run = res.run;
			loadError = '';
			if (!res.running || res.run?.executionId !== stopWatch?.executionId) stopWatch = null;
		} catch (e: any) {
			if (e?.status === 404) stopWatch = null;
			if (!stopWatch) loadError = e?.status === 404 ? '这条精答不存在或已删除' : e?.message || '加载失败';
		}
	};

	const scheduleReload = (delay = 400) => {
		if (reloadTimer) clearTimeout(reloadTimer);
		reloadTimer = setTimeout(() => {
			reloadTimer = null;
			load();
		}, delay);
	};

	const onChatEvent = (event: any) => {
		if (event?.chat_id !== chatId || event?.data?.type !== 'answer') return;
		if (event.data.data?.kind === 'delivery') {
			scheduleReload(0);
			return;
		}
		const data = event.data.data as AnswerEvent;
		if (data.kind === 'meta') {
			if (detail) detail = { ...detail, title: data.title ?? detail.title, folder_id: data.folderId ?? detail.folder_id };
			return;
		}
		const result = applyEvent(run, data);
		run = result.run;
		if (result.stale) scheduleReload();
		if (data.kind === 'end') scheduleReload(800);
	};

	const bindSocket = (s: any) => {
		if (boundSocket === s) return;
		boundSocket?.off?.('connect', onVisible);
		boundSocket?.off?.('chat-events', onChatEvent);
		boundSocket = s;
		boundSocket?.on?.('connect', onVisible);
		boundSocket?.on?.('chat-events', onChatEvent);
	};
	$: bindSocket($socket);

	function onVisible() {
		if (!document.hidden) load();
	}

	// ---- actions ------------------------------------------------------------------------------

	const act = async (fn: () => Promise<AnswerDetail>, ok?: string) => {
		if (busy) return;
		busy = true;
		try {
			const res = await fn();
			detail = res;
			run = res.run;
			if (ok) toast.success(ok);
		} catch (e: any) {
			toast.error(e?.message || '操作失败');
		} finally {
			busy = false;
		}
	};
	const stop = async () => {
		if (busy) return;
		const executionId = run?.executionId;
		busy = true;
		try {
			if (!executionId) {
				toast.warning('缺少本次执行标识，请刷新后再停止');
				await load();
				return;
			}
			const res = await stopAnswer(localStorage.token, chatId, executionId);
			if (run?.executionId !== executionId) {
				await load();
				return;
			}
			detail = res;
			run = res.run;
			// 「停止」 of a 补查 ends that, not the report
			const dig = digging ? res.run?.deep?.dig : null;
			const notice = stopNotice(res, dig ? dig.status : res.run?.status);
			stopWatch = notice.pending ? { executionId, message: notice.message } : null;
			if (notice.stopped) toast.success(notice.message);
			else toast.info(notice.message);
		} catch (e: unknown) {
			const status = e && typeof e === 'object' && 'status' in e ? e.status : undefined;
			if (status === 409 || status === 422) {
				toast.warning('精答已变化，请查看最新状态再决定是否停止');
				stopWatch = null;
				await load();
			} else if (executionId) {
				stopWatch = { executionId, message: '尚未确认停止，正在核对状态' };
				toast.warning(stopWatch.message);
			}
		} finally {
			busy = false;
		}
	};
	// 「看结果」: the reply it became in the chat it was sent from
	const openResult = () => {
		const origin = run?.origin?.chatId;
		if (!origin) return;
		if (detail?.report?.message_id) pendingMessageReveal.set({ chatId: origin, messageId: detail.report.message_id });
		goto(`/c/${origin}`);
	};
	// 「重新同步结果」: it did not make it into that chat by itself (the chat stayed busy, a restart)
	let bringing = false;
	const bring = async () => {
		if (bringing) return;
		bringing = true;
		try {
			await reportBackAnswer(localStorage.token, chatId);
			await load();
		} catch (e: any) {
			toast.error(e?.message || '同步失败');
		} finally {
			bringing = false;
		}
	};
	const confirm = async (questions: string[]) => {
		await act(() => confirmAnswer(localStorage.token, chatId, questions));
		if (run && !isConfirming(run)) {
			try {
				sessionStorage.removeItem(`halo.deep-questions.${chatId}`);
			} catch {
				// storage unavailable
			}
		}
	};
	const dig = (question: string) => act(() => digAnswer(localStorage.token, chatId, question));
	$: sectionOf = (q: DeepQuestion) => contents.find((h) => h.text === questionTitle(q));
	const retry = () => act(() => retryAnswer(localStorage.token, chatId));
	const revert = () => act(() => revertAnswerUpgrade(localStorage.token, chatId), `已撤销对「${assistant?.name}」的升级`);
	// 「生成 HTML 卡片」 / 「生成配图」: only when asked for; the run's state events carry them on
	const makeCard = async () => {
		const out = await makeAnswerCard(localStorage.token, chatId);
		// unless the state event of a newer step got here first
		if (run && (run.card?.startedAt ?? 0) <= (out.card.startedAt ?? 0)) run = { ...run, card: out.card };
	};
	const makePicture = async (wish?: string) => {
		run = (await makeAnswerPicture(localStorage.token, chatId, wish)).run;
	};
	const saveToVault = async (category: VaultSaveCategory, confirmRevision?: string) => {
		if (!run?.answer.content) throw new Error('还没有可保存的结论');
		return saveVaultNote(localStorage.token, {
			title: (title || run.question.slice(0, 80) || '精答结论').slice(0, 200),
			content: run.answer.content,
			category,
			question: run.question,
			source_kind: 'answer',
			source_id: chatId,
			evidence: citationEvidence(run.answer.content, run.research?.sources, run.notes),
			illustration_url: run.illustration?.status === 'ready' ? (run.illustration.url ?? '') : '',
			archive_protocol: 3,
			confirm_revision: confirmRevision,
			idempotency_key: `answer:${chatId}:${category}`
		});
	};

	const copyAnswer = async () => {
		showMenu = false;
		if (!run?.answer.content) return;
		if (await copyToClipboard(run.answer.content)) toast.success('已复制回答');
		else toast.error('复制失败，可以选中回答手动复制');
	};
	const remove = async () => {
		try {
			await deleteAnswer(localStorage.token, chatId);
			toast.success('已删除');
			goto('/answer');
		} catch (e: any) {
			toast.error(e?.message || '删除失败');
		}
	};

	// 「接下来」: follow up in the chat (it is one), or hand the answer to the other modes
	let unsentHandoff = '';
	const leaveHandoff = (entry: Parameters<typeof handOff>[1]) => {
		let ok = false;
		try { ok = handOff(sessionStorage, entry); } catch { /* storage can be disabled */ }
		if (!ok) { unsentHandoff = [entry.text, entry.context].filter(Boolean).join('\n\n') || '交接未保存'; return; }
		unsentHandoff = '';
		goto(HANDOFF_PATH[entry.to]);
	};
	const toMode = (to: 'discuss' | 'teams' | 'studio') => {
		if (!run) return;
		const from = { kind: 'answer' as const, id: chatId, title };
		const gist = (run.answer.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 600);
		leaveHandoff({
			to,
			...(to === 'studio' ? { text: `一张清晰的说明图，讲清「${title || run.question}」：${gist}`, context: '' } : answerContinuation(run, to, from)),
			from
		});
	};

	onMount(async () => {
		currentChatId.set(chatId);
		await load();
		document.addEventListener('visibilitychange', onVisible);
		// the socket carries every token; this only catches up when it is down or a tab slept
		pollTimer = setInterval(() => {
			if (!document.hidden && (stopWatch || ((liveNow || digging || awaitingDelivery) && !$socket?.connected))) load();
		}, 3000);
	});
	onDestroy(() => {
		boundSocket?.off?.('connect', onVisible);
		boundSocket?.off?.('chat-events', onChatEvent);
		if (reloadTimer) clearTimeout(reloadTimer);
		if (pollTimer) clearInterval(pollTimer);
		if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
		if ($currentChatId === chatId) currentChatId.set('');
	});
</script>

<svelte:head><title>{title} · 精答 | {$WEBUI_NAME}</title></svelte:head>

<div class="tm-ambient relative flex h-screen max-h-[100dvh] w-full flex-col" data-teams-ui data-discuss-ui data-answer-ui data-answer-run={chatId}>
	<nav class="flex min-w-0 items-center gap-1.5 px-3 pt-2 pb-1">
		<div class="{$mobile ? '' : 'hidden'} flex flex-none items-center">
			<button class="rounded-xl p-1.5 hover:bg-gray-100 dark:hover:bg-gray-850" on:click={() => showSidebar.set(!$showSidebar)} aria-label="切换侧栏"
				><MenuLines /></button
			>
		</div>
		<a href="/answer" class="halo-crumb shrink-0 px-1 hover:text-gray-900 dark:hover:text-white">精答</a>
		<span class="shrink-0 text-gray-300 dark:text-gray-700" aria-hidden="true">/</span>
		<span class="min-w-0 truncate text-sm font-medium text-gray-800 dark:text-gray-100" data-answer-title>{title}</span>
		<div class="relative ml-auto shrink-0">
			<button
				type="button"
				class="rounded-xl p-1.5 text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-850"
				aria-label="更多"
				aria-expanded={showMenu}
				on:click={() => (showMenu = !showMenu)}
				><svg class="size-4" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"
					><circle cx="3.5" cy="8" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="12.5" cy="8" r="1.3" /></svg
				></button
			>
			{#if showMenu}
				<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
				<div class="fixed inset-0 z-30" on:click={() => (showMenu = false)} />
				<div class="tm-card absolute right-0 z-40 mt-1 flex w-44 flex-col p-1 text-sm" transition:fly={{ y: -4, duration: 140 }} role="menu">
					<button
						type="button"
						role="menuitem"
						class="rounded-lg px-3 py-2 text-left hover:bg-gray-500/10 disabled:opacity-40"
						disabled={!run?.answer.content}
						on:click={copyAnswer}>复制回答</button
					>
					<a role="menuitem" class="rounded-lg px-3 py-2 text-left hover:bg-gray-500/10" href="/c/{chatId}">在对话里打开</a>
					<button
						type="button"
						role="menuitem"
						class="rounded-lg px-3 py-2 text-left text-red-600 hover:bg-red-500/10 dark:text-red-400"
						on:click={() => {
							showMenu = false;
							showDelete = true;
						}}>删除</button
					>
				</div>
			{/if}
		</div>
	</nav>

	<UnsentHandoff bind:text={unsentHandoff} />
	<div class="tm-scroll flex-1 overflow-y-auto px-4" style="padding-bottom: {Math.max(96, dockHeight + 24)}px">
		<div class="mx-auto flex max-w-3xl flex-col gap-6 pt-4 sm:pt-8">
			{#if loadError}
				<div class="flex flex-col items-center gap-3 py-24 text-center">
					<p class="text-sm text-gray-500 dark:text-gray-400">{loadError}</p>
					<a href="/answer" class="tm-btn-ghost">回到精答</a>
				</div>
			{:else if !run}
				<div class="flex flex-col gap-4" aria-busy="true">
					<div class="h-7 w-2/3 animate-pulse rounded-lg bg-gray-500/10" />
					<div class="tm-card h-24 animate-pulse opacity-60" />
					<div class="tm-card h-40 animate-pulse opacity-60" />
				</div>
			{:else}
				<AutoRouteNotice mode="answer" targetId={chatId} />
				<RunConsole
					kind="answer"
					variant="page"
					code={shortId(chatId)}
					eyebrow={[timeAgo(Math.floor(run.startedAt / 1000), $now)]}
					{steps}
					{tone}
					{telemetry}
					live={liveNow || drawing}
					cast={castOfAnswer(run)}
					railLabel="精答的进度"
					railHook="data-answer-stage"
					railAttrs={{ 'data-answer-stages': true }}
					data-answer-console
				>
					<svelte:fragment slot="title">
						<div class="min-w-0 flex-1">
							<ClampText
								text={run.question}
								lines={2}
								class="dc-question whitespace-pre-wrap text-[19px] font-semibold leading-snug text-gray-950 sm:text-[22px] dark:text-white"
								data-answer-question
							/>
						</div>
					</svelte:fragment>
					<span slot="status" class="inline-flex" data-answer-status={drawing ? 'drawing' : run.status}
						><StatusChip status={chipStatus} label={(stopWatch && stopWatch.executionId === run?.executionId ? stopWatch.message : '') || statusText} size="sm" /></span
					>
					<svelte:fragment slot="facts">
						{#if run.context?.text || run.origin?.chatId || run.files?.length}
					<div class="mt-2 flex flex-col gap-2">
						{#if run.context?.text}
							<details class="dc-context text-xs text-gray-500 dark:text-gray-400" data-answer-context>
								<summary class="inline-flex cursor-pointer items-center gap-1 rounded-full hover:text-gray-800 dark:hover:text-gray-200">
									背景：{run.context.title ? `对话「${run.context.title}」` : '之前的对话'}
								</summary>
								<div class="sc-well mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap leading-relaxed">{run.context.text}</div>
								{#if run.context.chatId}
									<a href="/c/{run.context.chatId}" class="mt-1 inline-block hover:underline">回到那个对话 →</a>
								{/if}
							</details>
						{:else if run.origin?.chatId}
							<a href="/c/{run.origin.chatId}" class="dc-context w-fit text-xs text-gray-500 hover:underline dark:text-gray-400" data-answer-origin
								>从对话里交来的，答完会发回去 · 回到那个对话 →</a
							>
						{/if}
						{#if run.files?.length}
							<div class="flex flex-wrap items-center gap-2" data-answer-files>
								{#each run.files as f (f.id)}
									{#if f.type === 'image'}
										<a href="{WEBUI_API_BASE_URL}/files/{f.id}/content" target="_blank" rel="noopener noreferrer" title={f.name}
											><img
												src="{WEBUI_API_BASE_URL}/files/{f.id}/content"
												alt={f.name}
												loading="lazy"
												class="size-14 rounded-xl object-cover ring-1 ring-gray-200/70 dark:ring-white/10"
											/></a
										>
									{:else}
										<a href="{WEBUI_API_BASE_URL}/files/{f.id}/content" target="_blank" rel="noopener noreferrer" class="dc-chip max-w-[16rem]" title={f.name}
											><svg class="size-3.5 shrink-0" viewBox="0 0 16 16" fill="none" aria-hidden="true"
												><path d="M4 1.8h5l3 3v9.4H4z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" /><path
													d="M9 1.8v3h3"
													stroke="currentColor"
													stroke-width="1.2"
													stroke-linejoin="round"
												/></svg
											><span class="truncate">{f.name}</span></a
										>
									{/if}
								{/each}
							</div>
						{/if}
					</div>
						{/if}
					</svelte:fragment>

					<!-- the run's controls, where its card in a chat has them -->
					<svelte:fragment slot="actions">
						{#if liveNow}
							<button type="button" class="tm-btn-ghost tm-btn-danger sc-stop" disabled={busy} on:click={stop} data-answer-stop>停止</button>
						{:else if ended}
							<!-- why it ended is the read-out above (as on its card); here, picking it up -->
							<div
								class="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2 text-xs text-gray-500 dark:text-gray-400"
								data-answer-failure={run.status}
							>
								<span class="min-w-0 flex-1 basis-40"
									>{deep
										? deep.confirmed
											? '查到的和写好的都留着，会从断开的地方接着做。'
											: '还没拆好小问题。'
										: run.origin?.chatId
											? '接着答完，结果照样发回原对话。'
											: '可以用同一个助手接着答。'}</span
								>
								{#if canRetry}
									<button type="button" class="tm-btn-primary shrink-0 !px-3 !py-1.5 !text-xs" disabled={busy} on:click={retry} data-answer-retry>
										{retryLabel(run)}
									</button>
								{/if}
							</div>
						{:else if run.status === 'done' && run.origin?.chatId}
							<div
								class="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-xs text-gray-600 dark:text-gray-300"
								data-answer-delivery={delivered ? 'done' : drawing ? 'drawing' : arriving ? 'arriving' : 'waiting'}
							>
								{#if drawing}
									<span class="flex min-w-0 flex-1 items-center gap-1.5"
										><i class="sc-lamp" data-tone="moving" aria-hidden="true" />还在配图，画好后连图一起发回原对话…</span
									>
								{:else if delivered}
									{#if outdated}
										<span class="min-w-0 flex-1" data-answer-outdated>报告之后又补查过，原对话里还是旧的一份。</span>
										<button
											type="button"
											class="tm-btn-ghost ad-jump !px-2.5 !py-1 !text-xs disabled:opacity-60"
											disabled={bringing}
											on:click={bring}
											data-answer-bring>{bringing ? '正在同步…' : '把新的发过去'}</button
										>
									{:else}
										<span class="min-w-0 flex-1">已发回原对话，可以在那里接着追问。</span>
									{/if}
									<button type="button" class="tm-btn-ghost ad-jump !px-2.5 !py-1 !text-xs" on:click={openResult} data-answer-open-result
										>到原对话看结果 →</button
									>
								{:else if arriving}
									<span class="flex min-w-0 flex-1 items-center gap-1.5"
										><i class="sc-lamp" data-tone="arriving" aria-hidden="true" />结果已生成，正在同步到原对话…</span
									>
								{:else}
									<span class="min-w-0 flex-1">结果已生成，还没同步到原对话。</span>
									<button
										type="button"
										class="tm-btn-ghost ad-jump !px-2.5 !py-1 !text-xs disabled:opacity-60"
										disabled={bringing}
										on:click={bring}
										data-answer-bring>{bringing ? '正在同步…' : '重新同步结果'}</button
									>
								{/if}
							</div>
						{/if}
					</svelte:fragment>
				</RunConsole>

				{#if confirming}
					<DeepQuestions {chatId} {run} {busy} onConfirm={confirm} />
				{/if}
				{#if assistant && !(deep && assistant.action === 'direct')}
					<section class="ad-assistant flex flex-col gap-3 p-4 pl-5" data-action={assistant.action} data-answer-assistant={assistant.action}>
						<div class="flex items-start gap-3">
							<AssistantAvatar
								id={assistant.id}
								name={assistant.name}
								emoji={assistant.emoji ?? ''}
								size={36}
								state={answerState === 'done' ? 'done' : liveNow ? 'streaming' : 'idle'}
							/>
							<div class="min-w-0 flex-1">
								<div class="flex flex-wrap items-center gap-2">
									<span class="text-[15px] font-semibold text-gray-900 dark:text-white" data-answer-assistant-name>{assistant.name}</span>
									<span class="ad-badge">{ACTION_LABEL[assistant.action] ?? assistant.action}</span>
									{#if assistant.reverted}<span class="ad-badge !text-gray-500" style="--ad-tone: var(--tm-muted)">已撤销升级</span>{/if}
									{#if assistant.baseName && assistant.action !== 'direct'}
										<span class="text-2xs text-gray-500 dark:text-gray-500">底座 {assistant.baseName}</span>
									{/if}
								</div>
								{#if assistant.description}
									<p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{assistant.description}</p>
								{/if}
							</div>
						</div>
						<div class="flex flex-col gap-1 text-xsm leading-relaxed text-gray-700 dark:text-gray-300">
							<p data-answer-reason>
								<span class="text-gray-400 dark:text-gray-500">{actionSentence(assistant.action, assistant.name)}：</span>{deep
									? '由它写这份报告'
									: run.plan.reason || (run.plan.status === 'error' ? '调度没成功，直接回答' : '')}
							</p>
							{#if run.plan.change && (assistant.action === 'create' || assistant.action === 'update' || assistant.action === 'temporary')}
								<p class="text-xs text-gray-500 dark:text-gray-400" data-answer-change>
									<span aria-hidden="true">＋</span>
									{run.plan.change}
								</p>
							{/if}
							{#if run.plan.note}
								<p class="text-xs text-amber-600 dark:text-amber-300">{run.plan.note}</p>
							{/if}
							{#if run.plan.status === 'error' && run.plan.error}
								<p class="text-xs text-amber-600 dark:text-amber-300" title={run.plan.error}>调度出错：{run.plan.error}</p>
							{/if}
						</div>
						{#if assistant.system || canRevert || (assistant.saved && assistant.action !== 'direct' && mayManageAssistants)}
							<div class="flex flex-wrap items-center gap-1.5">
								{#if assistant.system}
									<button type="button" class="dc-chip" aria-expanded={showPrompt} on:click={() => (showPrompt = !showPrompt)} data-answer-show-prompt
										>{showPrompt ? '收起设定' : assistant.action === 'update' ? '看看升级后的设定' : '看看它的设定'}</button
									>
								{/if}
								{#if canRevert}
									<button type="button" class="dc-chip" disabled={busy} on:click={revert} data-answer-revert>撤销这次升级</button>
								{/if}
								{#if assistant.saved && assistant.action !== 'direct' && mayManageAssistants}
									<a class="dc-chip" href="/workspace/models/edit?id={encodeURIComponent(assistant.id)}" data-answer-edit>在「助手」里编辑</a>
								{/if}
							</div>
							{#if showPrompt && assistant.system}
								<div class="ad-prompt text-gray-700 dark:text-gray-300" transition:slide={{ duration: 180 }} data-answer-prompt>{assistant.system}</div>
							{/if}
						{/if}
					</section>
				{/if}

				<MemoriesPanel memories={run.memories ?? []} readers="回答的助手看到了" form="新建精答时" />
				<VaultNotesPanel notes={run.notes ?? []} />
				<LocalInspectPanel inspect={run.localInspect} />
				{#if deep?.confirmed}
					<DeepPanel {run} {deep} live={liveNow} enableIntel={$playOn} {intelPicks} onIntelChange={updateIntelPicks} />
					{#if run.plan.note && assistant?.action === 'direct'}
						<p class="-mt-3 px-1 text-xs text-amber-600 dark:text-amber-300">{run.plan.note}</p>
					{/if}
				{:else if run.research || ($playOn && liveNow && run.status === 'researching')}
					{#if $playOn && liveNow}
						{@const liveBeacons = beaconsFromAnswerRun(run, liveNow)}
						{#if liveBeacons.length}
							<BeaconRadar beacons={liveBeacons} live={true} enableIntel={true} {intelPicks} onIntelChange={updateIntelPicks} />
						{/if}
					{/if}
					{#if run.research}
						<ResearchPanel research={run.research} />
					{/if}
				{/if}
				{#if deep && run.status === 'done'}
					<DeepDig
						{run}
						{deep}
						{busy}
						owner={$user?.id ?? ''}
						hasSection={sectionOf}
						on:dig={(e) => dig(e.detail)}
						on:stop={stop}
						on:show={(e) => toSection(sectionOf(e.detail)?.id ?? '')}
					/>
				{/if}
				{#if checks.length}
					<button type="button" class="dc-chip -mt-3 min-h-10 w-fit" on:click={() => (checking = true)} data-answer-check-open>{checkLabel}</button>
				{/if}

				{#if deep ? answer?.content || run.status === 'answering' : assistant || answer?.content}
					<section
						class="dc-conclusion"
						data-state={answerState}
						aria-busy={answerState === 'streaming'}
						data-answer-answer={answerState}
						in:fade={{ duration: 200 }}
					>
						<header class="flex flex-wrap items-center gap-2.5 px-5 pt-4 pb-1">
							<div class="min-w-0 flex-1">
								<div class="tm-eyebrow">{deep ? '报告' : '回答'}</div>
								<div class="truncate text-xs text-gray-500 dark:text-gray-400">
									{assistant?.name ?? ''}
									{#if retrying}
										· {retrying}
									{:else if answerState === 'thinking'}
										· 思考中…
									{:else if answerState === 'streaming'}
										· {deep ? '正在写报告…' : '正在回答…'}
									{:else if answerState === 'waiting' && liveNow}
										· {run.status === 'inspecting' ? '等本机只读取证完成' : run.status === 'researching' ? '等资料查完' : '准备中'}
									{:else if answerState === 'done'}
										{[
											took !== null ? `作答用时 ${took}s` : '',
											answer?.usage?.total_tokens ? `${tokens(answer.usage.total_tokens)} tokens` : '',
											drawing ? '正在配图…' : '',
											cardDesigning(run.card, $now) ? '正在排版卡片…' : ''
										]
											.filter(Boolean)
											.map((s) => ` · ${s}`)
											.join('')}
									{:else if answerState === 'error'}
										· 没答完：{answer?.error}
									{:else if answerState === 'stopped'}
										· 被停止
									{/if}
								</div>
							</div>
							{#if answer?.content && answerState === 'done' && run.status === 'done' && !liveNow && !digging}
								<FinishChips
									card={run.card}
									illustration={run.illustration}
									pictureAllowed={studioAllowed}
									onCard={makeCard}
									onPicture={makePicture}
									vaultAllowed={$user?.role === 'admin'}
									onSaveVault={saveToVault}
								/>
							{/if}
							{#if canSpeakAnswer && run && answer?.content}
								<SpeakButton
									speechId="answer:{run.id}"
									content={answer.content}
									className="dc-chip max-md:min-h-10 max-md:min-w-10 [@media(hover:none)_and_(pointer:coarse)]:min-h-10 [@media(hover:none)_and_(pointer:coarse)]:min-w-10"
									iconClassName="size-3.5"
								/>
							{/if}
							{#if answer?.content && answerState !== 'streaming'}
								<button type="button" class="dc-chip" on:click={copyAnswer} data-answer-copy>复制</button>
							{/if}
						</header>
						<div class="px-5 pb-2"><AnswerAttribution {run} /></div>
						<div class="px-5 pb-5" data-answer-body>
							{#if answer?.content}
								{#if answerState === 'done'}
									<ConclusionPicture illustration={run.illustration} alt={title} redraw={studioAllowed ? makePicture : null} />
								{/if}
								{#if contents.length > 1}
									<nav class="ad-toc" aria-label="报告目录" data-deep-toc>
										{#each contents as h, i (h.id)}
											<button type="button" class="dc-chip" title={h.text} on:click={() => toSection(h.id)}
												><span class="tm-num text-gray-400">{i + 1}</span><span class="min-w-0 truncate">{h.text}</span></button
											>
										{/each}
									</nav>
								{/if}
								<ConclusionBody
									bind:headings
									id="ad-answer-{run.id}"
									content={linkCitations(answer.content, sources)}
									card={answerState === 'done' ? run.card : null}
								/>
							{:else if liveNow}
								<div class="flex flex-col gap-2 pt-2" style="--dc-hue: 226">
									<div class="dc-skeleton w-full" />
									<div class="dc-skeleton w-11/12" />
									<div class="dc-skeleton w-2/3" />
								</div>
							{:else}
								<p class="pt-1 text-sm text-gray-500 dark:text-gray-500">没有回答</p>
							{/if}
							{#if answer?.content && answerState === 'done' && run.status === 'done' && !liveNow && !digging && sources.length}
								{#key checkKey}
									<FigureCheck content={answer.content} {sources} {chatId} owner={$user?.id ?? ''} fetchMore={!!deep} />
								{/key}
								{#if $playOn && intelPicks.length > 0 && intelRunKey}
									{#await import('$lib/components/orbit/IntelOfficer.svelte') then { default: IntelOfficer }}
										<IntelOfficer
											runKey={intelRunKey}
											{chatId}
											owner={$user?.id ?? ''}
											picks={intelPicks}
											{sources}
											answerContent={answer.content}
										/>
									{:catch}<!-- an old page after an update -->{/await}
								{/if}
							{/if}
							{#if checks.length && $playOn}
								<button type="button" class="ad-check" on:click={() => (checking = true)} data-answer-check-card>
									<img src={artUrl('icon-paper')} alt="" />
									<span><b>{checked.length < checks.length ? '抽查 3 句，看看出处对不对得上' : checkLabel}</b><small>{checked.length < checks.length ? '左边是它写的，右边是网页摘录，不用额度' : '点开再看一遍小结'}</small></span>
								</button>
							{/if}
						</div>
					</section>
				{/if}

			{/if}
		</div>
	</div>

	{#if run?.status === 'done'}
		<div class="dc-dock-wrap pointer-events-none absolute inset-x-0 bottom-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-[max(1.25rem,env(safe-area-inset-bottom))]" data-answer-dock use:trackHeight={(h) => (dockHeight = h)}>
			<div class="pointer-events-auto mx-auto flex max-w-3xl flex-wrap items-center justify-center gap-2">
				{#if run.status === 'done'}
					<a class="tm-btn-primary" href="/c/{chatId}" data-answer-followup transition:fade={{ duration: 150 }}>
						{detail?.followups ? `回到对话（已追问 ${detail.followups} 次）` : '到对话里继续追问'}
						<svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
							><path d="M3 8h9.5M8.5 4l4 4-4 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg
						>
					</a>
					<button type="button" class="dc-chip" on:click={() => toMode('discuss')} title="跳到讨论台，只预填问题（这次回答作背景），你确认后才开始" data-answer-to-discuss
						>带去讨论</button
					>
					{#if teamsEnabled}
						<button type="button" class="dc-chip" on:click={() => toMode('teams')} title="跳到协作台，只预填目标（这次回答作背景），你确认后才开始" data-answer-to-teams>带去协作</button>
					{/if}
					{#if studioAllowed}
						<button type="button" class="dc-chip" on:click={() => toMode('studio')} title="跳到生图工作台，只预填一张说明图的画面，你确认后才生成" data-answer-to-studio
							>带去生图</button
						>
					{/if}
					<a class="dc-chip" href="/answer" data-answer-new>再问一个</a>
				{/if}
			</div>
		</div>
	{/if}
</div>

{#if checking && checks.length}
	{#await import('./SourceCheck.svelte') then { default: SourceCheck }}
		<SourceCheck
			bind:show={checking}
			items={checks}
			verdicts={checked}
			runKey={checkKey}
			{chatId}
			owner={$user?.id ?? ''}
			endedAt={dug[dug.length - 1]?.at ?? run?.endedAt}
			fetchMore={!!deep}
			on:change={(event) => {
				if (detail) detail = { ...detail, check: { key: checkKey, verdicts: event.detail, at: Date.now() } };
				checked = event.detail;
			}}
		/>
	{:catch}<!-- an old page after an update -->{/await}
{/if}

<ConfirmDialog
	bind:show={showDelete}
	title="删除这条精答？"
	message={`「${title}」和之后在对话里的追问都会删除（它也是一个对话，会一起从侧栏消失）。用到的助手不受影响。`}
	confirmLabel="删除"
	on:confirm={remove}
/>
