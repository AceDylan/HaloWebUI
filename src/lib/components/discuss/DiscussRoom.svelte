<script lang="ts">
	import { storeRepeatSeats } from '$lib/utils/mode-form-draft';
	import UnsentHandoff from '$lib/components/common/UnsentHandoff.svelte';
	import { stopNotice } from '$lib/utils/mode-stop';
	import AutoRouteNotice from '$lib/components/auto/AutoRouteNotice.svelte';
	import { afterUpdate, onDestroy, onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { fade, fly } from 'svelte/transition';
	import { toast } from 'svelte-sonner';

	import '$lib/components/teams/teams.css';
	import './discuss.css';
	import { chatId as currentChatId, config, mobile, models, pendingMessageReveal, showSidebar, socket, user, WEBUI_NAME } from '$lib/stores';
	import {
		askDiscussion,
		concludeDiscussion,
		continueDiscussion,
		deleteDiscussion,
		getDiscussion,
		interjectDiscussion,
		reportBackDiscussion,
		resumeDiscussion,
		retryDiscussionTurn,
		stopDiscussion,
		undoSeatAssistant,
		type DiscussAsk,
		type DiscussCard,
		type DiscussSideNote,
		type DiscussTurn,
		makeDiscussionCard,
		makeDiscussionPicture,
		pickDiscussionAnswer,
		type Discussion
	} from '$lib/apis/discussions';
	import { copyToClipboard } from '$lib/utils';
	import { saveVaultNote, type VaultSaveCategory } from '$lib/apis/vault';
	import { WEBUI_API_BASE_URL } from '$lib/constants';
	import { isHermesAgentModel } from '$lib/utils/hermes';
	import { handOff, HANDOFF_PATH } from '$lib/utils/handoff';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import MenuLines from '$lib/components/icons/MenuLines.svelte';
	import { elapsed, now, timeAgo } from '$lib/components/teams/clock';
	import StatusChip from '$lib/components/teams/StatusChip.svelte';
	import RunConsole from '$lib/components/starcore/RunConsole.svelte';
	import ClampText from '$lib/components/starcore/ClampText.svelte';
	import { trackHeight } from '$lib/components/starcore/track-height';
	import { currentStep, reportStep, shortId, type RunStep, type RunTone, type TelemetryItem } from '$lib/components/starcore/run-model';
	import ClarifyCard from './ClarifyCard.svelte';
	import ConclusionCard from './ConclusionCard.svelte';
	import MemoriesPanel from './MemoriesPanel.svelte';
	import ResearchPanel from './ResearchPanel.svelte';
	import { citationEvidence, discussionDraft, discussionTeamDraft } from './citation-handoff';
	import VaultNotesPanel from './VaultNotesPanel.svelte';
	import LocalInspectPanel from './LocalInspectPanel.svelte';
	import SeatAssistants from './SeatAssistants.svelte';
	import SeatAvatar from './SeatAvatar.svelte';
	import TurnCard from './TurnCard.svelte';
	import { playOn } from '$lib/components/orbit/on';
	import {
		extractKeySnippet,
		loadCaughtQuotes,
		MAX_CAUGHT_QUOTES,
		toggleCaughtQuote,
		type CaughtQuote
	} from '$lib/components/orbit/quote-catch';
	import { canPick, coverAsk, isCovered } from './blind-table';
	import { aliasesOf, aliasLine } from './review-table';
	import { hasSides } from '$lib/components/orbit/debate';
	import ReviewScores from './ReviewScores.svelte';
	import { MAX_NOTES, answeredBy, cardable, cardsOpen, cardText, raisedAt } from './cards';
	import {
		applyEvent,
		askActivity,
		askWorked,
		discussionMarkdown,
		adaptText,
		hermesHandoffPrompt,
		isLive,
		modelRef,
		modeSpec,
		pictureState,
		pictureStep,
		resumeLabel as resumeText,
		roundsOf,
		runStepsOf,
		seatHue,
		seatIndex,
		STATUS_LABEL,
		tokens,
		type DiscussEvent
	} from './model';

	/** One discussion: every question asked in it, its rounds and the moderator's conclusions. */
	export let chatId: string;

	let discussion: Discussion | null = null;
	let asks: DiscussAsk[] = [];
	let loadError = '';
	let stopWatch: { executionId: string; message: string } | null = null;
	let input = '';
	let heldFollowup = false;
	$: if (!input) heldFollowup = false;
	let busy = false;
	let scroller: HTMLDivElement;
	let follow = true;
	let width = 1280;
	let showDelete = false;
	let showMenu = false;
	let showHermes = false;
	let hermesPrompt = '';
	let reloadTimer: ReturnType<typeof setTimeout> | null = null;
	let pollTimer: ReturnType<typeof setInterval> | null = null;
	let boundSocket: any = null;
	let inputEl: HTMLTextAreaElement;
	// the floating dock's height: the scroller keeps that much room under the last lines
	let dockHeight = 0;
	let caughtMap: Record<string, CaughtQuote[]> = {};

	$: if ($playOn && $user?.id && asks.length) {
		let dirty = false;
		const next = { ...caughtMap };
		for (const a of asks) {
			if (!(a.id in next)) {
				next[a.id] = loadCaughtQuotes(a.id);
				dirty = true;
			}
		}
		if (dirty) caughtMap = next;
	}

	const toggleQuote = (ask: DiscussAsk, turn: DiscussTurn, seatLabel: string) => {
		const next = toggleCaughtQuote(ask.id, {
			turnId: turn.id,
			seatId: turn.seat,
			seatLabel,
			round: turn.round,
			snippet: extractKeySnippet(turn.content),
			at: Date.now()
		});
		caughtMap = { ...caughtMap, [ask.id]: next };
	};

	const removeQuote = (askId: string, turnId: string) => {
		const cur = caughtMap[askId] ?? [];
		const target = cur.find((q) => q.turnId === turnId);
		if (!target) return;
		const next = toggleCaughtQuote(askId, target);
		caughtMap = { ...caughtMap, [askId]: next };
	};

	const fillFollowup = (prompt: string) => {
		input = prompt;
		void tick().then(() => inputEl?.focus());
	};

	$: title = discussion?.title ?? '讨论';
	$: last = asks[asks.length - 1] ?? null;
	// the chat the discussion was sent from: its question's conclusion goes back there by itself, a
	// later question's when 「发回原对话」 is pressed
	$: sentFrom = asks.find((a) => a.origin?.chatId)?.origin?.chatId ?? '';
	$: sendable = Boolean(sentFrom && last && !last.origin?.chatId && last.status === 'done' && last.conclusion?.status === 'done');
	$: outcomes = discussion?.outcomes ?? {};
	$: sent = Boolean(last && last.status === 'done' && discussion?.report?.run_id === last.id && discussion.report?.message_id);
	$: delivered = Boolean(last?.origin?.chatId && sent);
	$: awaitingDelivery = Boolean(last?.origin?.chatId && last.status === 'done' && !delivered);
	$: deliveryLabel = delivered ? '已完成 · 已送达' : awaitingDelivery ? '已完成 · 待送达' : '';

	// 蒙眼挑: what is shown of a question whose names are still covered is a copy without them
	$: picks = discussion?.picks ?? {};
	$: sides = discussion?.sides ?? {};
	$: hidden = new Set($playOn ? asks.filter((a) => isCovered(a, !!picks[a.id])).map((a) => a.id) : []);
	$: shownAsks = hidden.size ? asks.map((a) => (hidden.has(a.id) ? coverAsk(a) : a)) : asks;

	$: liveNow = !!last && isLive(last.status);
	$: concluding = last?.status === 'concluding';
	// concluded, the picture still being drawn (结论配图): not quite finished yet
	$: drawing = last?.status === 'done' && pictureState(last.illustration, $now) === 'generating';
	$: hasSpoken = !!last?.turns?.some((t) => t.status === 'done');
	$: settled = !!last && !liveNow;
	$: canConclude = settled && hasSpoken && last?.conclusion?.status !== 'done';
	$: canContinue = settled && hasSpoken && last?.mode !== 'review' && !last?.critique;
	// a question that failed, was stopped or cut off picks up where it was
	$: canResume = settled && ['error', 'stopped', 'interrupted'].includes(last?.status ?? '');
	$: resumeLabel = resumeText(last?.status);
	$: hermes = (($models ?? []) as any[]).find((m) => isHermesAgentModel(m, $config?.hermes_agent_model_ids));
	$: canHandOff = !!hermes && last?.conclusion?.status === 'done';

	const cols = (n: number, w: number) => (w >= 1280 ? (n === 4 ? 2 : Math.min(n, 3)) : Math.min(n, 2));

	// ---- each question's 星核执行舱 (the same steps, read-outs and controls as its card in a chat) --

	const drawingOf = (ask: DiscussAsk, at: number) => ask.status === 'done' && pictureState(ask.illustration, at) === 'generating';
	// the result of a question sent from a chat going back there (the report is about the last one)
	$: reportFrom = last?.illustration?.endedAt || last?.endedAt || 0;
	$: arriving = awaitingDelivery && !drawing && reportFrom > 0 && $now * 1000 - reportFrom < 45000;
	$: stepsOf = (ask: DiscussAsk, isLast: boolean, at: number): RunStep[] => [
		...runStepsOf(ask, at),
		...(isLast && ask.origin?.chatId ? [reportStep({ delivered, ready: ask.status === 'done' && !drawingOf(ask, at) })] : [])
	];
	$: toneOf = (ask: DiscussAsk, isLast: boolean, at: number): RunTone =>
		isLive(ask.status) || drawingOf(ask, at)
			? 'moving'
			: ask.status === 'done'
				? isLast && awaitingDelivery
					? 'arriving'
					: 'done'
				: ask.status === 'error'
					? 'attention'
					: 'paused';
	$: chipOf = (ask: DiscussAsk, isLast: boolean, at: number) =>
		isLive(ask.status) || drawingOf(ask, at)
			? 'running'
			: ask.status === 'done'
				? isLast && awaitingDelivery
					? 'waiting_deps'
					: 'done'
				: ask.status === 'error'
					? 'failed'
					: 'stopped';
	$: statusOf = (ask: DiscussAsk, isLast: boolean, at: number) =>
		drawingOf(ask, at) ? '已有结论 · 配图中' : (isLast && deliveryLabel) || STATUS_LABEL[ask.status] || ask.status;
	$: telemetryOf = (ask: DiscussAsk, isLast: boolean, steps: RunStep[], at: number): TelemetryItem[] => {
		const working = isLive(ask.status);
		const drawn = drawingOf(ask, at);
		const tone = toneOf(ask, isLast, at);
		const stage = drawn
			? '配图中'
			: ask.status === 'done'
				? isLast && ask.origin?.chatId
					? delivered
						? '已发回'
						: arriving
							? '发回中'
							: '待发回'
					: '已有结论'
				: working
					? (currentStep(steps)?.label ?? STATUS_LABEL[ask.status])
					: STATUS_LABEL[ask.status] || ask.status;
		const line =
			!working && ask.status !== 'done'
				? ask.status === 'error'
					? ask.error || '主持人没有写出结论'
					: ask.status === 'interrupted'
						? '服务重启打断了这次讨论'
						: `停在「${currentStep(steps)?.label ?? '讨论'}」`
				: drawn
					? `正在配图 · ${ask.illustration?.template ? `「${ask.illustration.template}」· ` : ''}${pictureStep(ask.illustration)}`
					: askActivity(ask);
		const worked = askWorked(ask, at);
		const sources = ask.research?.sources?.length ?? 0;
		return [
			{ key: 'stage', label: '阶段', value: stage, lamp: tone, tone: tone === 'attention' ? 'attention' : tone === 'paused' ? 'paused' : 'hue' },
			{
				key: 'now',
				label: working || drawn ? '当前动作' : ask.status === 'done' ? '完成' : ask.status === 'error' ? '原因' : '状态',
				value: line,
				wide: true,
				live: working || drawn,
				...(tone === 'attention' || tone === 'paused' ? { tone } : {}),
				valueAttrs: { 'data-discuss-now': true }
			},
			{ key: 'mode', label: '方式', value: ask.planning && !ask.seats.length ? '主持人安排中' : modeSpec(ask.mode).label },
			{ key: 'moderator', label: '主持', value: ask.moderator?.name ?? '' },
			{ key: 'seats', label: '席位', value: ask.seats.length ? String(ask.seats.length) : '', num: true },
			{
				key: 'rounds',
				label: '轮次',
				value: ask.rounds ? (working && ask.round ? `${Math.min(ask.round, ask.rounds)}/${ask.rounds}` : String(ask.rounds)) : '',
				num: true
			},
			{ key: 'sources', label: '来源', value: sources ? String(sources) : '', num: true },
			...(worked !== null
				? [{ key: 'clock', label: working ? '已用' : '用时', value: elapsed(worked), num: true, attrs: { 'data-discuss-clock': true } }]
				: []),
			{ key: 'tokens', label: 'tokens', value: tokens(ask.usage?.total_tokens), num: true }
		];
	};

	// Earlier questions keep their console folded to the rail's one line until asked for; the
	// page stays where it was when one opens or closes.
	let openedConsoles = new Set<string>();
	const keepPlace = async (anchor: EventTarget | null, change: () => void) => {
		const el = anchor && typeof (anchor as HTMLElement).getBoundingClientRect === 'function' ? (anchor as HTMLElement) : null;
		const before = el?.getBoundingClientRect?.().top;
		change();
		await tick();
		const after = el?.isConnected ? el.getBoundingClientRect?.().top : undefined;
		if (scroller && typeof before === 'number' && typeof after === 'number') scroller.scrollTop += after - before;
	};
	const toggleConsole = (id: string, e: Event) =>
		keepPlace(e.currentTarget, () => {
			openedConsoles.has(id) ? openedConsoles.delete(id) : openedConsoles.add(id);
			openedConsoles = openedConsoles;
		});

	// ---- data ---------------------------------------------------------------------------------

	const load = async () => {
		try {
			const res = await getDiscussion(localStorage.token, chatId);
			discussion = res;
			asks = res.asks;
			loadError = '';
			if (!res.running || res.asks.at(-1)?.executionId !== stopWatch?.executionId) stopWatch = null;
		} catch (e: any) {
			if (e?.status === 404) stopWatch = null;
			if (!stopWatch) loadError = e?.status === 404 ? '这个讨论不存在或已删除' : e?.message || '加载失败';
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
		if (event?.chat_id !== chatId || event?.data?.type !== 'discuss') return;
		if (event.data.data?.kind === 'delivery') {
			scheduleReload(0);
			return;
		}
		const data = event.data.data as DiscussEvent;
		if (data.kind === 'meta') {
			if (discussion) discussion = { ...discussion, title: data.title ?? discussion.title, folder_id: data.folderId ?? discussion.folder_id };
			return;
		}
		const result = applyEvent(asks, data);
		asks = result.asks;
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

	const run = async (fn: () => Promise<any>, ok?: string) => {
		if (busy) return;
		busy = true;
		try {
			const res = await fn();
			if (res?.asks) {
				discussion = res;
				asks = res.asks;
			}
			if (ok) toast.success(ok);
			return res;
		} catch (e: any) {
			toast.error(e?.message || '操作失败');
			if (e?.status === 409 || e?.status === 422) await load();
		} finally {
			busy = false;
		}
	};

	// 「生成 HTML 卡片」 / 「生成配图」 of a conclusion: only when asked for; the state events carry them on
	const setAsk = (next: DiscussAsk) => {
		asks = asks.map((a) => (a.id === next.id ? next : a));
	};
	const finishFor = (ask: DiscussAsk) => ({
		pictureAllowed: studioAllowed,
		vaultAllowed: $user?.role === 'admin',
		saveVault: async (category: VaultSaveCategory, confirmRevision?: string) => {
			if (!ask.conclusion?.content) throw new Error('还没有可保存的结论');
			return saveVaultNote(localStorage.token, {
				title: ask.question?.slice(0, 80) || title || '讨论台结论',
				content: ask.conclusion.content,
				category,
				question: ask.question,
				source_kind: 'discuss',
				source_id: `${chatId}:${ask.id}`,
				evidence: citationEvidence(ask.conclusion.content, ask.research?.sources, ask.notes),
				illustration_url: ask.illustration?.status === 'ready' ? (ask.illustration.url ?? '') : '',
				archive_protocol: 3,
				confirm_revision: confirmRevision,
				idempotency_key: `discuss:${chatId}:${ask.id}:${category}`
			});
		},
		card: async () => {
			const out = await makeDiscussionCard(localStorage.token, chatId, ask.id);
			const now = asks.find((a) => a.id === ask.id) ?? ask;
			// unless the state event of a newer step got here first
			if ((now.card?.startedAt ?? 0) <= (out.card.startedAt ?? 0)) setAsk({ ...now, card: out.card });
		},
		picture: async (wish?: string) => {
			setAsk((await makeDiscussionPicture(localStorage.token, chatId, ask.id, wish)).ask);
		}
	});

	const submit = async () => {
		const draft = input;
		const text = draft.trim();
		if (!text || busy) return;
		if (liveNow) {
			if (concluding || heldFollowup) return;
			const target = last;
			if (!target?.executionId) { await load(); return; }
			const executionId = target.executionId;
			const res = await run(() => interjectDiscussion(localStorage.token, chatId, text, target.id, executionId), '已插话：下一轮的发言和主持人都会看到');
			if (res && input === draft) input = '';
			return;
		}
		heldFollowup = true;
		const res = await run(() => askDiscussion(localStorage.token, chatId, text, undefined, last?.id));
		if (!res) {
			await load(); // keep the draft; never silently turn a rejected follow-up into an interjection
			return;
		}
		if (input === draft) input = '';
		follow = true;
		await tick();
		scrollToBottom();
	};

	// 举牌: one press under a turn, sent at once (there is hardly a pause between two rounds)
	let raising = '';
	const raise = async (target: DiscussAsk, turn: DiscussTurn, card: DiscussCard) => {
		if (raising || !target.executionId) return;
		raising = turn.id;
		const text = cardText(target, turn, card);
		// 圆桌讨论 skips round 2 when everyone agrees after round 1, unless there is something to answer
		const keepsRound =
			target.mode === 'roundtable' && target.round === 1 && target.rounds > 1 && !target.interjections.some((note) => note.afterRound >= 1);
		try {
			const { interjections } = await interjectDiscussion(localStorage.token, chatId, text, target.id, target.executionId, { turnId: turn.id, card });
			const held = asks.find((a) => a.id === target.id);
			if (interjections && held) setAsk({ ...held, interjections });
			if (keepsRound) toast.info('已交给下一轮。大家意见一致时本来会省掉第二轮，你举了牌就照常开，会多用一轮的额度');
		} catch (e: unknown) {
			const error = e as { status?: number; message?: string };
			if (error?.status === 409) {
				// too late for this question: kept as a follow-up, sent only if one wants to
				const line = text.replace('请在下一轮先', '请先').replace('请在结论里', '请');
				input = input.trim() ? `${input.trimEnd()}\n${line}` : line;
				heldFollowup = true;
				toast.info('来不及交给下一轮了，这句话放进了追问框，要不要发由你定');
				await load();
				await tick();
				resizeInput();
			} else toast.error(error?.message || '没送出去，请再按一次');
		} finally {
			raising = '';
		}
	};

	const noteSide = (askId: string, note: DiscussSideNote) => {
		if (discussion) discussion = { ...discussion, sides: { ...sides, [askId]: note } };
	};
	// 蒙眼挑: one pick for each question, on every device; not being able to keep it must not keep
	// the conclusion away
	let picking = false;
	const pickAnswer = async (askId: string, pick: string) => {
		if (picking) return;
		picking = true;
		let note = { pick, at: Date.now() };
		try {
			note = await pickDiscussionAnswer(localStorage.token, chatId, askId, pick);
		} catch {
			toast.warning('这次没存上，换个设备打开会再问一遍');
		} finally {
			picking = false;
		}
		// nothing jumps: what is on screen stays where it is, the names come out
		watched = watched.add(askId);
		if (discussion) discussion = { ...discussion, picks: { ...picks, [askId]: note } };
	};

	const stop = async (target: DiscussAsk) => {
		if (busy) return;
		busy = true;
		const executionId = target.executionId;
		try {
			if (!executionId) {
				toast.warning('缺少本次执行标识，请刷新后再停止');
				await load();
				return;
			}
			const res = await stopDiscussion(localStorage.token, chatId, target.id, executionId);
			if (last?.id !== target.id || last?.executionId !== executionId) {
				await load();
				return;
			}
			discussion = res;
			asks = res.asks;
			const notice = stopNotice(res, res.asks.at(-1)?.status);
			stopWatch = notice.pending ? { executionId, message: notice.message } : null;
			if (notice.stopped) toast.success(notice.message);
			else toast.info(notice.message);
		} catch (e: unknown) {
			// Refresh without ever replaying the stop against the replacement.
			const status = e && typeof e === 'object' && 'status' in e ? e.status : undefined;
			if (status === 409 || status === 422) {
				stopWatch = null;
				toast.warning('讨论已变化，请查看最新状态再决定是否停止');
				await load();
			} else if (executionId) {
				stopWatch = { executionId, message: '尚未确认停止，正在核对状态' };
				toast.warning(stopWatch.message);
			}
		} finally {
			busy = false;
		}
	};
	// 「看结果」: the reply the conclusion became in the chat it was sent from
	const openResult = () => {
		const origin = last?.origin?.chatId || sentFrom;
		if (!origin) return;
		if (discussion?.report?.message_id) pendingMessageReveal.set({ chatId: origin, messageId: discussion.report.message_id });
		goto(`/c/${origin}`);
	};
	// 「重新同步结果」: it did not make it into that chat by itself (the chat stayed busy, a restart)
	let bringing = false;
	const bring = async (askId?: string) => {
		if (bringing) return;
		bringing = true;
		try {
			await (askId ? reportBackDiscussion(localStorage.token, chatId, askId) : reportBackDiscussion(localStorage.token, chatId));
			await load();
		} catch (e: any) {
			toast.error(e?.message || '同步失败');
		} finally {
			bringing = false;
		}
	};
	let retrying = '';
	// Earlier questions show their question and conclusion; their turns fold away until asked for.
	let openedAsks = new Set<string>();
	// A question that is finished when the page opens it: the conclusion first, what was said folded
	// under it. One that finishes while it is on screen keeps its place (nothing jumps).
	let watched = new Set<string>();
	$: if (last && isLive(last.status) && !watched.has(last.id)) watched = watched.add(last.id);
	const toggleAsk = (id: string, e?: Event) =>
		keepPlace(e?.currentTarget ?? null, () => {
			openedAsks.has(id) ? openedAsks.delete(id) : openedAsks.add(id);
			openedAsks = openedAsks;
		});
	const retry = async (turnId: string) => {
		retrying = turnId;
		await run(() => retryDiscussionTurn(localStorage.token, chatId, turnId));
		retrying = '';
	};
	const forShownAsk = (action: typeof concludeDiscussion) => {
		const target = last;
		if (!target?.executionId) { toast.warning('缺少本次执行标识，请刷新后再操作'); return load(); }
		const executionId = target.executionId;
		return run(() => action(localStorage.token, chatId, target.id, executionId));
	};
	const conclude = () => forShownAsk(concludeDiscussion);
	const undoAssistant = (seat: string) =>
		run(() => undoSeatAssistant(localStorage.token, chatId, seat), '已撤销这次升级，助手恢复到之前的设定');
	const resume = async () => {
		const res = await forShownAsk(resumeDiscussion);
		if (res) {
			follow = true;
			await tick();
			scrollToBottom();
		}
	};
	const more = async () => {
		const res = await forShownAsk(continueDiscussion);
		if (res) {
			follow = true;
			await tick();
			scrollToBottom();
		}
	};

	const copyAll = async () => {
		showMenu = false;
		if (await copyToClipboard(discussionMarkdown(title, shownAsks))) toast.success('已复制整个讨论（Markdown）');
		else toast.error('复制失败，可以在菜单里下载 Markdown 文件');
	};

	const downloadAll = () => {
		showMenu = false;
		const a = document.createElement('a');
		const url = URL.createObjectURL(new Blob([discussionMarkdown(title, shownAsks)], { type: 'text/markdown;charset=utf-8' }));
		a.href = url;
		a.download = `${(title || '讨论').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 100) || '讨论'}.md`;
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	};

	const remove = async () => {
		try {
			await deleteDiscussion(localStorage.token, chatId);
			toast.success('已删除');
			goto('/discuss');
		} catch (e: any) {
			toast.error(e?.message || '删除失败');
		}
	};

	const openHermes = () => {
		if (!last) return;
		hermesPrompt = hermesHandoffPrompt(last);
		showHermes = true;
	};
	$: teamsEnabled = !!$config?.features?.enable_agent_teams;
	// 「带去新对话」: a new chat with the conclusion in its composer (not sent), and a way back here
	// in what it says. 「带去协作」: a team goal with the conclusion as background (not started).
	let unsentHandoff = '';
	const leaveHandoff = (entry: Parameters<typeof handOff>[1]) => {
		let ok = false;
		try { ok = handOff(sessionStorage, entry); } catch { /* storage can be disabled */ }
		if (!ok) { unsentHandoff = [entry.text, entry.context].filter(Boolean).join('\n\n') || '交接未保存'; return; }
		unsentHandoff = '';
		goto(HANDOFF_PATH[entry.to]);
	};
	const continueInChat = () => {
		if (!last) return;
		leaveHandoff({
			to: 'chat',
			text: discussionDraft(last, 'chat'),
			from: { kind: 'discuss', id: chatId, title }
		});
	};
	const toTeams = () => {
		if (!last) return;
		const from = { kind: 'discuss' as const, id: chatId, title };
		leaveHandoff({
			to: 'teams', ...discussionTeamDraft(last, from), from
		});
	};
	$: studioAllowed =
		!!$config?.features?.enable_image_generation &&
		($user?.role === 'admin' || !!($user as any)?.permissions?.features?.image_generation);
	// 「带去精答深挖」: the question again, for the best-suited assistant with the conclusion as
	// background. 「带去生图」: the image studio with the conclusion as its brief. All only prefill.
	const toAnswer = () => {
		if (!last) return;
		leaveHandoff({
			to: 'answer',
			text: last.question,
			context: discussionDraft(last, 'answer'),
			from: { kind: 'discuss', id: chatId, title }
		});
	};
	const toStudio = () => {
		if (!last) return;
		const gist = last.conclusion.content.replace(/\s+/g, ' ').trim().slice(0, 600);
		leaveHandoff({
			to: 'studio',
			text: `一张清晰的信息图，讲清「${title || last.question}」的结论：${gist}`,
			from: { kind: 'discuss', id: chatId, title }
		});
	};
	const sendToHermes = () => {
		if (!hermes || !hermesPrompt.trim()) return;
		showHermes = false;
		goto(`/?models=${encodeURIComponent(modelRef(hermes))}&q=${encodeURIComponent(hermesPrompt.trim())}`);
	};

	const newWithSeats = () => {
		const setup = discussion?.setup;
		const seats = setup?.seats?.length ? setup.seats : (last?.seats ?? []);
		if (!seats.length) return;
		if (!storeRepeatSeats($user?.id || '', chatId, {seats, mode:setup?.mode ?? last?.mode,
			rounds:setup?.rounds, moderator:setup?.moderator?.model, autoMatch:setup?.autoMatch, research:setup?.research})) {
			toast.error('没能保存席位，仍在当前讨论'); return;
		}
		goto('/discuss?repeat=' + encodeURIComponent(chatId));
	};

	// ---- scrolling ----------------------------------------------------------------------------

	const scrollToBottom = () => {
		if (scroller) scroller.scrollTop = scroller.scrollHeight;
	};
	const onScroll = () => {
		if (!scroller) return;
		follow = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 160;
	};
	afterUpdate(() => {
		if (liveNow && follow) scrollToBottom();
	});

	const resizeInput = () => {
		if (!inputEl) return;
		inputEl.style.height = 'auto';
		inputEl.style.height = `${Math.min(inputEl.scrollHeight, 160)}px`;
	};

	onMount(async () => {
		currentChatId.set(chatId);
		await load();
		await tick();
		if (window.location.hash === '#follow-up') {
			scrollToBottom();
			inputEl?.focus();
		} else if (liveNow) scrollToBottom();
		document.addEventListener('visibilitychange', onVisible);
		// the socket carries every token; this only catches up when it is down or a tab slept
		pollTimer = setInterval(() => {
			if (!document.hidden && (stopWatch || ((liveNow || awaitingDelivery) && !$socket?.connected))) load();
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

<svelte:head><title>{title} · 讨论台 | {$WEBUI_NAME}</title></svelte:head>
<svelte:window bind:innerWidth={width} />

<div class="tm-ambient relative flex h-screen max-h-[100dvh] w-full flex-col" data-teams-ui data-discuss-ui data-discuss-room={chatId}>
	<nav class="flex min-w-0 items-center gap-1.5 px-3 pt-2 pb-1">
		<div class="{$mobile ? '' : 'hidden'} flex flex-none items-center">
			<button class="rounded-xl p-1.5 hover:bg-gray-100 dark:hover:bg-gray-850" on:click={() => showSidebar.set(!$showSidebar)} aria-label="切换侧栏"
				><MenuLines /></button
			>
		</div>
		<a href="/discuss" class="halo-crumb shrink-0 px-1 hover:text-gray-900 dark:hover:text-white">讨论台</a>
		<span class="shrink-0 text-gray-300 dark:text-gray-700" aria-hidden="true">/</span>
		<span class="min-w-0 truncate text-sm font-medium text-gray-800 dark:text-gray-100" data-discuss-title>{title}</span>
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
				<div
					class="tm-card absolute right-0 z-40 mt-1 flex w-44 flex-col p-1 text-sm"
					transition:fly={{ y: -4, duration: 140 }}
					role="menu"
				>
					<button type="button" role="menuitem" class="rounded-lg px-3 py-2 text-left hover:bg-gray-500/10" on:click={copyAll}>复制整个讨论</button>
					<button type="button" role="menuitem" class="rounded-lg px-3 py-2 text-left hover:bg-gray-500/10" on:click={downloadAll}>下载 Markdown 文件</button>
					<button type="button" role="menuitem" class="rounded-lg px-3 py-2 text-left hover:bg-gray-500/10" on:click={newWithSeats}>用这些席位开新讨论</button>
					<button
						type="button"
						role="menuitem"
						class="rounded-lg px-3 py-2 text-left text-red-600 hover:bg-red-500/10 dark:text-red-400"
						on:click={() => {
							showMenu = false;
							showDelete = true;
						}}>删除讨论</button
					>
				</div>
			{/if}
		</div>
	</nav>

	<UnsentHandoff bind:text={unsentHandoff} />
	<div bind:this={scroller} class="tm-scroll flex-1 overflow-y-auto px-4" style="padding-bottom: {Math.max(192, dockHeight + 24)}px" on:scroll={onScroll}>
		<div class="mx-auto flex max-w-5xl flex-col gap-12 pt-4 sm:pt-8">
			{#if loadError}
				<div class="flex flex-col items-center gap-3 py-24 text-center">
					<p class="text-sm text-gray-500 dark:text-gray-400">{loadError}</p>
					<a href="/discuss" class="tm-btn-ghost">回到讨论台</a>
				</div>
			{:else if !discussion}
				<div class="flex flex-col gap-4" aria-busy="true">
					<div class="h-7 w-2/3 animate-pulse rounded-lg bg-gray-500/10" />
					<div class="grid gap-3 md:grid-cols-2">
						<div class="tm-card h-40 animate-pulse opacity-60" />
						<div class="tm-card h-40 animate-pulse opacity-60" />
					</div>
				</div>
			{:else}
				<AutoRouteNotice mode="discuss" targetId={chatId} />
				{#each shownAsks as ask, ai (ask.id)}
					{@const spec = modeSpec(ask.mode)}
					{@const rounds = roundsOf(ask)}
					{@const maxRound = rounds.length ? rounds[rounds.length - 1].round : 0}
					{@const isLast = ai === asks.length - 1}
					{@const folded = !isLast && !openedConsoles.has(ask.id)}
					{@const askSteps = stepsOf(ask, isLast, $now)}
					{@const concluded = ask.status === 'done' && !watched.has(ask.id) && !hidden.has(ask.id)}
					{@const conclusionProps = {
						ask,
						next:
							isLast && settled
								? {
										chat: continueInChat,
										answer: toAnswer,
										team: teamsEnabled ? toTeams : null,
										studio: studioAllowed ? toStudio : null,
										hermes: canHandOff ? openHermes : null
									}
								: null,
						rewrite: isLast && canConclude ? conclude : null,
						finish: ask.status === 'done' ? finishFor(ask) : null,
						outcome: outcomes[ask.id] ?? null,
						busy
					}}
					<section class="flex flex-col gap-5" data-discuss-ask={ask.id} in:fade={{ duration: 200 }}>
						<RunConsole
							kind="discuss"
							variant="page"
							code={shortId(chatId)}
							eyebrow={[ai === 0 ? '问题' : `追问 ${ai}`, timeAgo(Math.floor(ask.startedAt / 1000), $now)]}
							steps={askSteps}
							tone={toneOf(ask, isLast, $now)}
							telemetry={telemetryOf(ask, isLast, askSteps, $now)}
							live={isLive(ask.status) || drawingOf(ask, $now)}
							compact={folded}
							cast={ask.seats.map((seat) => ({
								model: seat.model,
								name: seat.label,
								on: ask.turns.some((turn) => turn.seat === seat.id && turn.status === 'streaming')
							}))}
							railLabel={ai === 0 ? '讨论的进度' : `追问 ${ai} 的进度`}
							data-discuss-console={ask.id}
						>
							<svelte:fragment slot="title">
								<div class="min-w-0 flex-1">
									<ClampText
										text={ask.question}
										lines={2}
										class="dc-question whitespace-pre-wrap text-[19px] font-semibold leading-snug text-gray-950 sm:text-[22px] dark:text-white"
										data-discuss-question
									/>
								</div>
							</svelte:fragment>
							<svelte:fragment slot="status">
								{#if isLast}
									<span class="inline-flex" data-discuss-status={drawing ? 'drawing' : ask.status}
										><StatusChip status={chipOf(ask, isLast, $now)} label={(stopWatch && stopWatch.executionId === ask.executionId ? stopWatch.message : null) || statusOf(ask, isLast, $now)} size="sm" /></span
									>
								{:else}
									<StatusChip status={chipOf(ask, isLast, $now)} label={statusOf(ask, isLast, $now)} size="sm" />
								{/if}
							</svelte:fragment>
							<svelte:fragment slot="facts">
								{#if !folded && (ask.files?.length || ask.critique?.text || ask.context?.text || ask.origin?.chatId)}
									<div class="mt-2 flex flex-col gap-2">
										{#if ask.files?.length}
											<div class="flex flex-wrap items-center gap-2" data-discuss-files>
												{#each ask.files as f (f.id)}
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
																><path d="M4 1.8h5l3 3v9.4H4z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" /><path d="M9 1.8v3h3" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" /></svg
															><span class="truncate">{f.name}</span></a
														>
													{/if}
												{/each}
											</div>
										{/if}
										{#if ask.critique?.text}
											<details class="dc-context text-xs text-gray-500 dark:text-gray-400" data-discuss-critique>
												<summary class="inline-flex cursor-pointer items-center gap-1 rounded-full hover:text-gray-800 dark:hover:text-gray-200"
													>被挑的回答{ask.critique.model ? `（${ask.critique.model}）` : ''}</summary
												>
												<div class="sc-well mt-1.5 max-h-64 overflow-y-auto whitespace-pre-wrap leading-relaxed">{ask.critique.text}</div>
											</details>
										{/if}
										{#if ask.context?.text}
											<details class="dc-context text-xs text-gray-500 dark:text-gray-400" data-discuss-context>
												<summary class="inline-flex cursor-pointer items-center gap-1 rounded-full hover:text-gray-800 dark:hover:text-gray-200">
													<svg class="size-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
														><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg
													>
													背景：{ask.context.title ? `对话「${ask.context.title}」` : '之前的对话'}
												</summary>
												<div class="sc-well mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap leading-relaxed">{ask.context.text}</div>
												{#if ask.context.chatId}
													<a href="/c/{ask.context.chatId}" class="mt-1 inline-block hover:underline" data-discuss-context-link>回到那个对话 →</a>
												{/if}
											</details>
										{:else if ask.origin?.chatId}
											<a href="/c/{ask.origin.chatId}" class="dc-context w-fit text-xs text-gray-500 hover:underline dark:text-gray-400" data-discuss-origin
												>从对话里交来的，结论会发回去 · 回到那个对话 →</a
											>
										{/if}
									</div>
								{/if}
							</svelte:fragment>
							<svelte:fragment slot="aside">
								{#if !isLast}
									<button
										type="button"
										class="tm-btn-ghost !text-xs"
										aria-expanded={!folded}
										on:click={(e) => toggleConsole(ask.id, e)}
										data-discuss-console-toggle={ask.id}>{folded ? '展开详情' : '收起详情'}</button
									>
								{/if}
							</svelte:fragment>

							{#if ask.seats.length}
								<div class="sc-well flex flex-wrap gap-1.5" data-discuss-seats>
									{#each ask.seats as seat, si (seat.id)}
										{@const speaking = ask.turns.find((t) => t.seat === seat.id && t.status === 'streaming')}
										{@const latest = [...ask.turns].reverse().find((t) => t.seat === seat.id)}
										<span class="dc-chip !bg-transparent !py-1 !pl-1" data-discuss-seat-chip={seat.id}>
											<SeatAvatar
												model={seat.model}
												name={seat.label}
												hue={hidden.has(ask.id) ? 226 : seatHue(si)}
												state={speaking ? (speaking.thinking && !speaking.content ? 'thinking' : 'streaming') : latest?.status === 'error' ? 'error' : latest ? 'done' : 'waiting'}
												size={18}
											/>
											<span class="font-medium text-gray-800 dark:text-gray-100">{seat.label}</span>
											{#if seat.role && !seat.label.includes(seat.role)}
												<span style="color: hsl({seatHue(si)} 70% 52%)">{seat.role}</span>
											{/if}
											{#if seat.assistant_choice?.name && seat.assistant_choice.action !== 'generic'}
												<span class="text-gray-500 dark:text-gray-400">· {seat.assistant_choice.name}</span>
											{/if}
										</span>
									{/each}
								</div>
							{/if}

							<!-- the question's controls, where its card in a chat has them -->
							<svelte:fragment slot="actions">
								{#if isLast && liveNow}
									<button type="button" class="tm-btn-ghost tm-btn-danger sc-stop" disabled={busy} on:click={() => stop(ask)} data-discuss-console-stop>停止</button>
								{:else if ask.status === 'error' || ask.status === 'interrupted' || ask.status === 'stopped'}
									<!-- why it ended is the read-out above (as on its card); here, picking it up -->
									<div
										class="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2 text-xs text-gray-500 dark:text-gray-400"
										data-discuss-failure={ask.status}
									>
										<span class="min-w-0 flex-1 basis-40"
											>{!isLast
												? '后来又问了别的问题；要接着处理，在最新的问题上操作。'
												: ask.origin?.chatId
													? '接着讨论完，结论照样发回原对话。'
													: '可以从停下的地方接着讨论，或用已有发言写结论。'}</span
										>
										{#if isLast && canConclude}
											<button type="button" class="tm-btn-ghost shrink-0 !text-xs" disabled={busy} on:click={conclude} data-discuss-conclude-inline>
												用已有发言写结论
											</button>
										{/if}
										{#if isLast && canResume}
											<button type="button" class="tm-btn-primary shrink-0 !px-3 !py-1.5 !text-xs" disabled={busy} on:click={resume} data-discuss-resume-inline>
												{resumeLabel}
											</button>
										{/if}
									</div>
								{:else if isLast && sendable}
									<div
										class="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-xs text-gray-600 dark:text-gray-300"
										data-discuss-send={sent ? 'done' : 'ready'}
									>
										{#if sent}
											<span class="min-w-0 flex-1">这次的结论也发回原对话了。</span>
											<button type="button" class="tm-btn-ghost dc-jump !px-2.5 !py-1 !text-xs" on:click={openResult} data-discuss-open-result
												>到原对话看结果 →</button
											>
										{:else}
											<span class="min-w-0 flex-1">追问的结论只在讨论台，原对话里看不到。</span>
											<button
												type="button"
												class="tm-btn-ghost dc-jump !px-2.5 !py-1 !text-xs disabled:opacity-60"
												disabled={bringing}
												on:click={() => bring(ask.id)}
												data-discuss-send-back>{bringing ? '正在发回…' : '发回原对话'}</button
											>
										{/if}
									</div>
								{:else if isLast && ask.status === 'done' && ask.origin?.chatId}
									<div
										class="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-xs text-gray-600 dark:text-gray-300"
										data-discuss-delivery={delivered ? 'done' : drawing ? 'drawing' : arriving ? 'arriving' : 'waiting'}
									>
										{#if drawing}
											<span class="flex min-w-0 flex-1 items-center gap-1.5"
												><i class="sc-lamp" data-tone="moving" aria-hidden="true" />还在配图，画好后连图一起发回原对话…</span
											>
										{:else if delivered}
											<span class="min-w-0 flex-1">结论已发回原对话，可以在那里接着追问。</span>
											<button type="button" class="tm-btn-ghost dc-jump !px-2.5 !py-1 !text-xs" on:click={openResult} data-discuss-open-result
												>到原对话看结果 →</button
											>
										{:else if arriving}
											<span class="flex min-w-0 flex-1 items-center gap-1.5"
												><i class="sc-lamp" data-tone="arriving" aria-hidden="true" />结论已写好，正在同步到原对话…</span
											>
										{:else}
											<span class="min-w-0 flex-1">结论已写好，还没同步到原对话。</span>
											<button
												type="button"
												class="tm-btn-ghost dc-jump !px-2.5 !py-1 !text-xs disabled:opacity-60"
												disabled={bringing}
												on:click={() => bring()}
												data-discuss-bring>{bringing ? '正在同步…' : '重新同步结果'}</button
											>
										{/if}
									</div>
								{/if}
							</svelte:fragment>
						</RunConsole>
						{#if !folded}
							<ClarifyCard {chatId} {ask} />
						{/if}
						{#if !concluded && $playOn && $user?.id && hasSides(ask)}
							{#await import('$lib/components/orbit/DebateSide.svelte') then { default: DebateSide }}
								<DebateSide {ask} {chatId} owner={$user.id} note={sides[ask.id]} onNote={(note) => noteSide(ask.id, note)} />
							{:catch}<!-- an old page after an update -->{/await}
						{/if}
						{#if concluded}
							<ConclusionCard {...conclusionProps} />
							<ReviewScores {ask} />
							{#if $playOn && $user?.id && (caughtMap[ask.id]?.length ?? 0) > 0}
								{#await import('$lib/components/orbit/QuoteCatchBar.svelte') then { default: QuoteCatchBar }}
									<QuoteCatchBar
										askId={ask.id}
										quotes={caughtMap[ask.id] ?? []}
										concluded={true}
										conclusionText={ask.conclusion?.content ?? ''}
										owner={$user.id}
										onFollowup={fillFollowup}
									/>
								{:catch}<!-- optional play layer -->{/await}
							{/if}
							{#if $playOn && $user?.id && hasSides(ask) && sides[ask.id]}
								{#await import('$lib/components/orbit/DebateSide.svelte') then { default: DebateSide }}
									<DebateSide {ask} {chatId} owner={$user.id} note={sides[ask.id]} onNote={(note) => noteSide(ask.id, note)} />
								{:catch}<!-- an old page after an update -->{/await}
							{/if}
							{#if $playOn && $user?.id && ask.blind && picks[ask.id] && !hidden.has(ask.id)}
								{#await import('$lib/components/orbit/BlindVote.svelte') then { default: BlindVote }}
									<BlindVote {ask} owner={$user.id} note={picks[ask.id]} />
								{:catch}<!-- an old page after an update -->{/await}
							{/if}
							{#if ask.conclusion?.status === 'done' && (ask.interjections ?? []).some((note) => note.card)}
								{#await import('./CardReview.svelte') then { default: CardReview }}
									<CardReview {ask} owner={$user?.id ?? ''} />
								{:catch}<!-- an old page after an update -->{/await}
							{/if}
							{#if adaptText(ask.adapt)}
								<p class="text-[11.5px] text-gray-500 dark:text-gray-400" data-discuss-adapt={ask.adapt?.kind}>{adaptText(ask.adapt)}</p>
							{/if}
						{/if}
						{#if !folded}
							<SeatAssistants {ask} undoable={isLast && !liveNow} {busy} on:undo={(e) => undoAssistant(e.detail)} />
						{/if}

						<MemoriesPanel memories={ask.memories ?? []} />
						<VaultNotesPanel notes={ask.notes ?? []} />
						<LocalInspectPanel inspect={ask.localInspect} />
						{#if ask.research}
							<ResearchPanel research={ask.research} />
						{/if}

						{#if ((!isLast && !hidden.has(ask.id)) || concluded) && !openedAsks.has(ask.id)}
							<button
								type="button"
								class="dc-chip w-fit"
								on:click={(e) => toggleAsk(ask.id, e)}
								data-discuss-unfold={ask.id}
							>
								看讨论过程：{rounds.length} 轮 · {ask.turns.length} 段发言{#if ask.turns.some((t) => t.status === 'error')} · 有没说完的{/if}
							</button>
						{:else}
						{#if (!isLast && !hidden.has(ask.id)) || concluded}
							<button type="button" class="dc-chip w-fit" on:click={(e) => toggleAsk(ask.id, e)}>收起发言</button>
						{/if}
						{#if !concluded && ask.conclusion?.status !== 'done' && $playOn && $user?.id && (caughtMap[ask.id]?.length ?? 0) > 0}
							{#await import('$lib/components/orbit/QuoteCatchBar.svelte') then { default: QuoteCatchBar }}
								<QuoteCatchBar
									askId={ask.id}
									quotes={caughtMap[ask.id] ?? []}
									concluded={false}
									owner={$user.id}
									onRemove={(turnId) => removeQuote(ask.id, turnId)}
								/>
							{:catch}<!-- optional play layer -->{/await}
						{/if}
						{#each rounds as { round, turns } (round)}
							{@const doneCount = turns.filter((t) => t.status === 'done').length}
							<div class="flex flex-col gap-3" data-discuss-round={round}>
								<div class="dc-round-head">
									<span class="tm-eyebrow">第 {round} 轮</span>
									<span class="text-xs text-gray-600 dark:text-gray-300">{spec.roundName(round, ask.rounds)}</span>
									<span class="tm-num text-2xs text-gray-500">{doneCount}/{turns.length}</span>
								</div>
								<div class="dc-round-grid" style="--dc-cols: {cols(turns.length, width)}">
									{#each turns as turn (turn.id)}
										{@const si = seatIndex(ask.seats, turn.seat)}
										{@const askQuotes = caughtMap[ask.id] ?? []}
										{@const turnCaught = askQuotes.some((q) => q.turnId === turn.id)}
										<TurnCard
											{turn}
											seat={ask.seats[si]}
											hue={hidden.has(ask.id) ? 226 : seatHue(si)}
											canPick={hidden.has(ask.id) && turn.status === 'done' && canPick(ask)}
											aliases={aliasLine(aliasesOf(ask, turn))}
											picked={round === 1 && !hidden.has(ask.id) && $playOn && picks[ask.id]?.pick === turn.seat}
											on:pick={() => pickAnswer(ask.id, turn.seat)}
											canCatch={$playOn && !!$user?.id && ask.conclusion?.status !== 'done' && !hidden.has(ask.id) && turn.status === 'done' && Boolean(turn.content?.trim())}
											caught={turnCaught}
											catchFull={askQuotes.length >= MAX_CAUGHT_QUOTES}
											on:catch={() => toggleQuote(ask, turn, ask.seats[si]?.label ?? turn.seat)}
											sources={ask.research?.status === 'done' ? ask.research.sources : []}
											canRetry={ai === asks.length - 1 && settled}
											retrying={retrying === turn.id}
											canRaise={isLast && cardsOpen(ask) && cardable(turn) && (ask.interjections ?? []).length < MAX_NOTES}
											raised={raisedAt(ask, turn.id).map((note) => ({ card: note.card ?? 'doubt', by: answeredBy(ask, note.afterRound) }))}
											raising={!!raising}
											on:raise={(e) => raise(ask, turn, e.detail)}
											on:retry={(e) => retry(e.detail)}
										/>
									{/each}
								</div>
								{#each ask.interjections.filter((x) => x.afterRound === round) as note}
									<div class="flex justify-end">
										<p class="max-w-[85%] rounded-2xl rounded-br-md bg-gray-900 px-3.5 py-2 text-xsm text-white dark:bg-gray-100 dark:text-gray-900">
											<span class="mr-1 opacity-60">{note.card ? '你举牌' : '你插话'}</span>{note.text}
										</p>
									</div>
								{/each}
								{#if round === 1 && ask.glance?.points?.length}
									<div class="dc-section px-4 py-3" data-kind="disagree" data-discuss-glance>
										<div class="mb-1 text-[12.5px] font-semibold text-gray-800 dark:text-gray-100">主持人看出的分歧，第二轮只谈这些</div>
										<ol class="list-decimal pl-5 text-xsm leading-relaxed text-gray-700 dark:text-gray-200">
											{#each ask.glance.points as point}<li>{point}</li>{/each}
										</ol>
									</div>
								{/if}
							</div>
						{/each}

						{/if}

						{#if ask.status === 'running' && ask.seats.length}
							{#each Array.from({ length: Math.max(0, ask.rounds - maxRound) }, (_, k) => maxRound + k + 1) as round}
								<div class="dc-round-head opacity-50">
									<span class="tm-eyebrow">第 {round} 轮</span>
									<span class="text-xs text-gray-500">{spec.roundName(round, ask.rounds)} · {hidden.has(ask.id) && ask.round >= round ? '挑完再看' : '等上一轮说完'}</span>
								</div>
							{/each}
						{/if}

						{#if hidden.has(ask.id)}
							<div class="dc-blind" data-discuss-blind={canPick(ask) ? 'ready' : 'waiting'}>
								{#if canPick(ask)}
									<p>
										<b>哪个回答最好？</b>在那一段下面点「挑这个」，名字就出来。{ask.conclusion?.status === 'done' ? '结论已经写好，挑完就能看。' : ''}
									</p>
								{:else}
									<p><b>名字先盖着</b>都答完以后，挑一个你觉得最好的，再看是谁写的。</p>
								{/if}
								<div class="dc-blind-go">
									{#if canPick(ask)}
										<button type="button" disabled={picking} on:click={() => pickAnswer(ask.id, 'tie')} data-discuss-blind-tie>分不出</button>
									{/if}
									<button type="button" disabled={picking} on:click={() => pickAnswer(ask.id, 'peek')} data-discuss-blind-peek
										>{ask.conclusion?.status === 'done' ? '直接看结论' : '直接看名字'}</button
									>
								</div>
							</div>
						{:else if !concluded}
							{#if $playOn && $user?.id && ask.blind && picks[ask.id] && !hidden.has(ask.id)}
								{#await import('$lib/components/orbit/BlindVote.svelte') then { default: BlindVote }}
									<BlindVote {ask} owner={$user.id} note={picks[ask.id]} />
								{:catch}<!-- an old page after an update -->{/await}
							{/if}
							{#if adaptText(ask.adapt)}
								<p class="text-center text-[11.5px] text-gray-500 dark:text-gray-400" data-discuss-adapt={ask.adapt?.kind}>
									{adaptText(ask.adapt)}
								</p>
							{/if}

							<ReviewScores {ask} />
							<ConclusionCard {...conclusionProps} />
							{#if ask.conclusion?.status === 'done' && $playOn && $user?.id && (caughtMap[ask.id]?.length ?? 0) > 0}
								{#await import('$lib/components/orbit/QuoteCatchBar.svelte') then { default: QuoteCatchBar }}
									<QuoteCatchBar
										askId={ask.id}
										quotes={caughtMap[ask.id] ?? []}
										concluded={true}
										conclusionText={ask.conclusion?.content ?? ''}
										owner={$user.id}
										onFollowup={fillFollowup}
									/>
								{:catch}<!-- optional play layer -->{/await}
							{/if}
							{#if ask.conclusion?.status === 'done' && (ask.interjections ?? []).some((note) => note.card)}
								{#await import('./CardReview.svelte') then { default: CardReview }}
									<CardReview {ask} owner={$user?.id ?? ''} />
								{:catch}<!-- an old page after an update -->{/await}
							{/if}
						{/if}

					</section>
				{/each}
			{/if}
		</div>
	</div>

	{#if discussion}
		<div class="dc-dock-wrap pointer-events-none absolute inset-x-0 bottom-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-[max(1.25rem,env(safe-area-inset-bottom))]" data-discuss-dock use:trackHeight={(h) => (dockHeight = h)}>
			<div class="pointer-events-auto mx-auto flex max-w-3xl flex-col gap-2">
				{#if settled && (canResume || canConclude || canContinue)}
					<div class="flex flex-wrap justify-center gap-1.5" transition:fade={{ duration: 150 }}>
						{#if canResume}
							<button type="button" class="dc-chip !text-gray-900 dark:!text-white" disabled={busy} on:click={resume} data-discuss-resume>
								{resumeLabel}
							</button>
						{/if}
						{#if canConclude}
							<button type="button" class="dc-chip" disabled={busy} on:click={conclude} data-discuss-conclude>
								让主持人直接总结
							</button>
						{/if}
						{#if canContinue}
							<button type="button" class="dc-chip" disabled={busy} on:click={more} data-discuss-continue>
								再讨论一轮
							</button>
						{/if}
					</div>
				{/if}
				<form class="dc-dock relative flex items-end gap-2 p-2 pl-4" on:submit|preventDefault={submit} data-scifi-conduit>
					<textarea
						id="follow-up"
						bind:this={inputEl}
						bind:value={input}
						rows="1"
						maxlength={liveNow && !heldFollowup ? 1000 : 8000}
						disabled={concluding}
						class="tm-scroll max-h-40 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[14px] leading-relaxed text-gray-900 outline-none placeholder:text-gray-400 disabled:opacity-60 dark:text-gray-100 dark:placeholder:text-gray-500"
						placeholder={heldFollowup && liveNow ? '追问草稿已保留，等当前讨论结束后可发送' : concluding
							? '主持人正在写结论…'
							: liveNow
								? '插话：补充信息或要求，下一轮的发言会看到'
								: '追问：接着这个讨论继续问'}
						on:input={resizeInput}
						on:keydown={(e) => {
							if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !$mobile) {
								e.preventDefault();
								submit();
							}
						}}
						data-discuss-input
					/>
					{#if liveNow}
						<button
							type="button"
							class="tm-btn-ghost shrink-0 !px-3"
							disabled={busy}
							on:click={() => last && stop(last)}
							aria-label="停止讨论"
							data-discuss-stop
							><span class="size-2.5 rounded-[2px] bg-current" aria-hidden="true" />停止</button
						>
					{/if}
					<button type="submit" class="tm-btn-primary shrink-0 !px-3.5" disabled={busy || !input.trim() || concluding || (heldFollowup && liveNow)} data-discuss-send>
						{liveNow && !heldFollowup ? '插话' : '追问'}
					</button>
				</form>
			</div>
		</div>
	{/if}
</div>

{#if showHermes}
	<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
	<div class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 backdrop-blur-sm" transition:fade={{ duration: 150 }} on:click|self={() => (showHermes = false)}>
		<div class="tm-card flex w-full max-w-xl flex-col gap-3 p-5" data-teams-ui role="dialog" aria-modal="true" aria-label="交给 Hermes 核查">
			<div>
				<h3 class="tm-display text-base font-semibold text-gray-900 dark:text-white">交给 Hermes 核查</h3>
				<p class="mt-1 text-xs leading-relaxed text-gray-500 dark:text-gray-400">
					会新开一个和 Hermes 的对话并发送下面这段话。Hermes 能联网、读文件、跑工具，核查一次可能要几分钟。可以先改改再发。
				</p>
			</div>
			<textarea
				bind:value={hermesPrompt}
				rows="10"
				class="tm-scroll w-full resize-y rounded-xl border border-gray-200/70 bg-transparent p-3 text-xsm leading-relaxed text-gray-800 outline-none focus:border-blue-400/60 dark:border-gray-700/60 dark:text-gray-100"
			/>
			<div class="flex justify-end gap-2">
				<button type="button" class="tm-btn-ghost" on:click={() => (showHermes = false)}>取消</button>
				<button type="button" class="tm-btn-primary" disabled={!hermesPrompt.trim()} on:click={sendToHermes} data-discuss-send-hermes>发送给 Hermes</button>
			</div>
		</div>
	</div>
{/if}

<ConfirmDialog
	bind:show={showDelete}
	title="删除这个讨论？"
	message={`「${title}」和其中所有发言、结论都会删除（它也是一个对话，会一起从侧栏消失）。`}
	confirmLabel="删除"
	on:confirm={remove}
/>
