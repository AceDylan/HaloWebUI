<script lang="ts">
	import AnswerAttribution from '$lib/components/discuss/AnswerAttribution.svelte';
	import { goto } from '$app/navigation';
	import { onDestroy, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { chatId as currentChatId, pendingMessageReveal } from '$lib/stores';

	import '$lib/components/teams/teams.css';
	import '$lib/components/discuss/discuss.css';
	import '$lib/components/answer/answer.css';
	import {
		getAnswer,
		reportBackAnswer,
		retryAnswer,
		stopAnswer,
		type AnswerRun
	} from '$lib/apis/answers';
	import {
		concludeDiscussion,
		getDiscussion,
		reportBackDiscussion,
		resumeDiscussion,
		stopDiscussion,
		type DiscussAsk
	} from '$lib/apis/discussions';
	import StatusChip from '$lib/components/teams/StatusChip.svelte';
	import { elapsed, now } from '$lib/components/teams/clock';
	import ClarifyCard from '$lib/components/discuss/ClarifyCard.svelte';
	import SeatAvatar from '$lib/components/discuss/SeatAvatar.svelte';
	import RunConsole from '$lib/components/starcore/RunConsole.svelte';
	import RunSigil from '$lib/components/starcore/RunSigil.svelte';
	import {
		currentStep,
		reportStep,
		shortId,
		type RunStep,
		type RunTone,
		type TelemetryItem
	} from '$lib/components/starcore/run-model';
	import {
		answerActivity,
		answerWorked,
		castOfAnswer,
		retryLabel,
		runStepsOf as answerSteps,
		STATUS_LABEL as ANSWER_STATUS
	} from '$lib/components/answer/model';
	import {
		askActivity,
		askWorked,
		modeSpec,
		pictureElapsed,
		pictureState,
		pictureStep,
		resumeLabel,
		runStepsOf as askSteps,
		seatHue,
		turnStatusText,
		STATUS_LABEL as DISCUSS_STATUS
	} from '$lib/components/discuss/model';

	/**
	 * 派发方式「精答」/「讨论」 in the chat it was sent from: the run's 星核执行舱 (RunConsole), the same
	 * steps, read-outs and controls as on its page — who answers or sits at the table, the steps
	 * ending with the result back in this chat, what is happening right now and for how long, the
	 * answer as it streams, who is speaking — and once the answer / the conclusion is written, the
	 * way to it in this chat (it comes back as its own reply). Stopping it, and picking it up again
	 * where it stopped, happen right here.
	 */
	export let kind: 'answer' | 'discuss';
	/** The run's own chat (/answer/<id>, /discuss/<id>). */
	export let chatId: string;
	/** The chat around the card: whether the result is already in it, and where. */
	export let history: { messages?: Record<string, any> } | null = null;

	const POLL_MS = { answer: 2500, discuss: 4000 };
	const POLL_HIDDEN_MS = 30000;
	// right after the run ends the result is on its way into this chat
	const ARRIVING_MS = 45000;

	let run: AnswerRun | null = null;
	let ask: DiscussAsk | null = null;
	let report: { run_id: string; message_id?: string } | null = null;
	let error = '';
	let gone = false;
	let bringing = false;
	// 停止 / 从停下的地方继续 / 用已有发言写结论, without leaving the chat
	let acting: '' | 'stop' | 'resume' | 'conclude' = '';
	// a later question asked in the room itself: resume would pick that one up, not this one
	let lastAsk = true;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let destroyed = false;
	let clock = Date.now();

	// the kind's name in the header and status (精答 / 讨论), and the page it opens (精答 / 讨论台)
	$: kindLabel = kind === 'answer' ? '精答' : ask?.critique ? '挑毛病' : '讨论';
	$: label = kind === 'answer' ? '精答' : '讨论台';
	$: href = `/${kind}/${chatId}`;
	$: status = (kind === 'answer' ? run?.status : ask?.status) ?? '';
	$: live = ['routing', 'inspecting', 'researching', 'answering', 'running', 'concluding'].includes(status);
	$: done = status === 'done';
	// 结论配图: once the text is written its picture is drawn, and the result comes back with it
	$: picture = done ? (kind === 'answer' ? run?.illustration : ask?.illustration) : null;
	$: pictureNow = pictureState(picture, $now);
	$: drawing = pictureNow === 'generating';
	// still moving (polled): working, or written with its picture being drawn
	$: settled = gone || (!!status && !live && !drawing);
	$: ended = settled && !done && !gone;
	$: chip = drawing
		? 'running'
		: done
		? 'done'
		: live
			? 'running'
			: status === 'stopped'
				? 'stopped'
				: status
					? 'failed'
					: 'running';
	$: chipLabel = drawing
		? '配图中'
		: (kind === 'answer'
			? ANSWER_STATUS[status as keyof typeof ANSWER_STATUS]
			: DISCUSS_STATUS[status as keyof typeof DISCUSS_STATUS]) ?? kindLabel;
	$: question = (kind === 'answer' ? run?.question : ask?.question) ?? '';
	$: endedAt = (kind === 'answer' ? run?.endedAt : ask?.endedAt) ?? 0;

	// 精答: the assistant once the dispatcher picked it, and a glimpse of its answer as it streams
	$: assistant = run?.assistant ?? null;
	$: answerTail = (() => {
		const text = (run?.answer?.content ?? '').replace(/\s+/g, ' ').trim();
		return text.length > 160 ? `…${text.slice(-160)}` : text;
	})();
	$: sources = (kind === 'answer' ? run?.research : ask?.research)?.sources?.length ?? 0;

	// 讨论: the table, the round and who is speaking
	$: seats = ask?.seats ?? [];
	const lastTurn = (a: DiscussAsk | null, seatId: string) =>
		[...(a?.turns ?? [])].reverse().find((t) => t.seat === seatId) ?? null;
	$: seatState = (seatId: string) => {
		const turn = lastTurn(ask, seatId);
		if (!turn) return 'waiting';
		if (turn.status === 'streaming') return turn.thinking ? 'thinking' : 'streaming';
		return turn.status === 'done' ? 'done' : turn.status === 'error' ? 'error' : 'waiting';
	};
	$: seatText = (seatId: string) => {
		const turn = lastTurn(ask, seatId);
		if (!turn) return live ? '等待发言' : '';
		if (turn.status === 'done') return ask?.rounds && ask.rounds > 1 ? `第 ${turn.round} 轮已发言` : '已发言';
		return turnStatusText(turn, $now) || '';
	};
	$: cast =
		kind === 'answer'
			? castOfAnswer(run)
			: seats.map((seat) => ({ model: seat.model, name: seat.label, on: ['thinking', 'streaming'].includes(seatState(seat.id)) }));
	$: moderatorState =
		ask?.conclusion?.status === 'streaming'
			? ask.conclusion.thinking
				? 'thinking'
				: 'streaming'
			: ask?.conclusion?.status === 'done'
				? 'done'
				: ask?.conclusion?.status === 'error'
					? 'error'
					: 'waiting';
	$: failure = (kind === 'answer' ? run?.error : ask?.error) ?? '';
	// stopped or failed: why, in place of what it was doing
	$: pictureLine = drawing
		? `正在配图 · ${picture?.template ? `「${picture.template}」· ` : ''}${pictureStep(picture)}，画好后连图一起发回`
		: '';
	// what it is doing: the same sentence its page shows
	$: activity = kind === 'answer' ? answerActivity(run) : askActivity(ask);
	// ended: why (an error), or where it stopped — the same words its page uses
	$: nowLine = ended
		? status === 'error'
			? failure || chipLabel
			: status === 'interrupted'
				? `服务重启打断了这次${kind === 'answer' ? '回答' : '讨论'}`
				: `停在「${currentStep(steps)?.label ?? kindLabel}」`
		: drawing
			? pictureLine
			: activity;

	// what the header says under the question
	$: facts = (
		kind === 'answer'
			? [
					kindLabel,
					assistant
						? `${assistant.emoji ?? ''}${assistant.name}`
						: run
							? `调度 ${run.planner?.name ?? ''}`
							: '',
					sources ? `${sources} 个来源` : ''
				]
			: [
					kindLabel,
					ask && !ask.critique ? modeSpec(ask.mode).label : '',
					seats.length ? `${seats.length} 个模型` : '',
					ask?.critique ? '只找错误和遗漏' : ask?.rounds ? `${ask.rounds} 轮` : '',
					ask?.files?.length ? `${ask.files.length} 个文件` : ''
				]
	).filter(Boolean);

	// The result posted into this chat: the reply under its notice (run id "<kind>:<chat id>:…").
	const findResult = (h: typeof history, expected: string): string | null => {
		for (const m of Object.values(h?.messages ?? {})) {
			const runId = m?.hermes_notice?.run_id;
			if (
				m?.role === 'user' &&
				typeof runId === 'string' &&
				runId === expected &&
				m?.childrenIds?.[0]
			)
				return m.childrenIds[0];
		}
		return null;
	};
	$: currentRunId = (kind === 'answer' ? run?.id : ask?.id) ?? '';
	$: resultId = currentRunId
		? findResult(history, `${kind}:${chatId}:${currentRunId}`) ||
			(report?.run_id === currentRunId ? (report?.message_id ?? null) : null)
		: null;
	// 讨论: the conclusion is back while the participants still check it
	$: checking = !!resultId && kind === 'discuss' && status === 'concluding' && ask?.conclusion?.status === 'done';
	// the report back follows the picture (or follows the text when none is drawn)
	$: reportFrom = picture?.endedAt || endedAt;
	$: arriving = done && !drawing && !resultId && reportFrom > 0 && clock - reportFrom < ARRIVING_MS;

	// The steps — the same ones its page shows (answer/model, discuss/model runStepsOf) — ending
	// with the result back in this chat.
	$: baseSteps =
		kind === 'answer' ? (run ? answerSteps(run, $now) : []) : ask ? askSteps(ask, $now) : [];
	$: steps = baseSteps.length
		? [...baseSteps, reportStep({ delivered: !!resultId, ready: done && !drawing })]
		: ([] as RunStep[]);
	$: tone = (
		live || drawing
			? 'moving'
			: done
				? resultId
					? 'done'
					: 'arriving'
				: status === 'error'
					? 'attention'
					: ended
						? 'paused'
						: 'waiting'
	) as RunTone;
	$: stageLabel = drawing
		? '配图中'
		: done
			? resultId
				? '已发回'
				: arriving
					? '发回中'
					: '已写好'
			: ended
				? chipLabel
				: (currentStep(steps)?.label ?? chipLabel);
	// how long it worked: the parts' own times, so a run picked up again later does not count
	// the hours it sat stopped (its page shows the same figure)
	$: worked = kind === 'answer' ? answerWorked(run, $now) : askWorked(ask, $now);
	$: spent = drawing ? pictureElapsed(picture, $now) : live ? worked : null;
	$: took = !live && !drawing ? worked : null;
	$: telemetry = [
		{
			key: 'stage',
			label: '阶段',
			value: stageLabel,
			lamp: tone,
			tone: tone === 'attention' ? 'attention' : tone === 'paused' ? 'paused' : 'hue',
			valueAttrs: { 'data-mode-dispatch-stage-label': true }
		},
		{
			key: 'now',
			label: live || drawing ? '当前动作' : done ? '完成' : status === 'error' ? '原因' : '状态',
			value: nowLine,
			wide: true,
			live: live || drawing,
			...(ended ? { tone: status === 'error' ? 'attention' : 'paused' } : {}),
			valueAttrs: { 'data-mode-dispatch-line': true }
		},
		...(spent !== null || took !== null
			? [
					{
						key: 'clock',
						label: spent !== null ? (drawing ? '配图已用' : '已用') : '用时',
						value: elapsed(spent ?? took ?? 0),
						num: true,
						attrs: { 'data-mode-dispatch-clock': true }
					}
				]
			: [])
	] as TelemetryItem[];

	const jump = () => {
        if (resultId && $currentChatId) {
            if (history?.messages?.[resultId]) pendingMessageReveal.set({ chatId: $currentChatId, messageId: resultId });
            else goto(href);
        }
    };
	// 「重新同步结果」: it did not make it in by itself (the chat stayed busy, a restart).
	const bring = async () => {
		if (bringing) return;
		bringing = true;
		try {
			const out = await (kind === 'answer' ? reportBackAnswer : reportBackDiscussion)(
				localStorage.token,
				chatId
			);
			if (out.message_id) report = { run_id: (kind === 'answer' ? run?.id : ask?.id) ?? '', message_id: out.message_id };
			await load();
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			bringing = false;
		}
	};

	$: spoke = (ask?.turns ?? []).some((t) => t.status === 'done');
	$: canResume = ended && (kind === 'answer' || lastAsk);
	// the same words as the page's own button
	$: resumeText = kind === 'answer' ? retryLabel(run) : resumeLabel(status);
	const act = async (what: 'stop' | 'resume' | 'conclude') => {
		if (acting) return;
		acting = what;
		try {
			const token = localStorage.token;
			if (what === 'stop') {
				if (kind === 'answer' && run?.executionId) await stopAnswer(token, chatId, run.executionId);
				else if (kind === 'discuss' && ask?.executionId) await stopDiscussion(token, chatId, ask.id, ask.executionId);
				else throw new Error('缺少本次执行标识，请查看最新状态再停止');
			}
			else if (what === 'conclude') {
				if (!ask?.executionId) throw new Error('缺少本次执行标识，请刷新后再总结');
				await concludeDiscussion(token, chatId, ask.id, ask.executionId);
			}
			else if (kind === 'answer') await retryAnswer(token, chatId);
			else {
				if (!ask?.executionId) throw new Error('缺少本次执行标识，请刷新后再继续');
				await resumeDiscussion(token, chatId, ask.id, ask.executionId);
			}
			if (what !== 'stop') toast.success('已接着开始，结果照样发回这个对话');
			await load();
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
			if (what === 'stop' || kind === 'discuss') await load(); // re-read, never replay
		} finally {
			acting = '';
		}
	};
	const load = async () => {
		try {
			if (kind === 'answer') {
				const detail = await getAnswer(localStorage.token, chatId);
				run = detail.run;
				report = detail.report ?? null;
			} else {
				const detail = await getDiscussion(localStorage.token, chatId);
				report = detail.report ?? null;
				// the question sent from this chat (later questions are asked in the room itself)
				ask = detail.asks.find((a) => a.origin) ?? detail.asks[0] ?? null;
				lastAsk = !ask || detail.asks[detail.asks.length - 1]?.id === ask.id;
			}
			error = '';
		} catch (e) {
			if ((e as any)?.status === 404) {
				gone = true; // deleted on its page: nothing more to read
				return;
			}
			error = `${(e as any)?.message ?? e}`;
		}
		schedule();
	};

	const schedule = () => {
		if (timer) clearTimeout(timer);
		clock = Date.now();
		if (destroyed || gone) return;
		// settled: once more while the result is on its way, so 「正在发回」 turns into the button
		if (settled && (resultId || !done || !reportFrom || clock - reportFrom > 10 * 60 * 1000)) return;
		const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
		timer = setTimeout(load, hidden ? POLL_HIDDEN_MS : settled ? 5000 : POLL_MS[kind]);
	};

	// back on this tab: read again while it works, and after it stopped (it may have been
	// taken up again on its page meanwhile)
	const onVisibility = () => {
		if (document.visibilityState === 'visible' && (!settled || ended)) load();
	};

	onMount(() => {
		load();
		document.addEventListener('visibilitychange', onVisibility);
	});
	onDestroy(() => {
		destroyed = true;
		if (timer) clearTimeout(timer);
		if (typeof document !== 'undefined')
			document.removeEventListener('visibilitychange', onVisibility);
	});
</script>

<!-- not-prose: the chat's Markdown typography must not style the card (nor number its steps) -->
<div
	class="md-card not-prose my-2 max-w-2xl"
	data-teams-ui
	data-discuss-ui
	data-answer-ui
	data-mode-dispatch-card={kind}
	data-mode-dispatch-state={gone ? 'gone' : status || 'loading'}
>
	{#if gone}
		<div
			class="tm-card-quiet flex items-center gap-2.5 px-3.5 py-2.5 text-xs text-gray-500 dark:text-gray-400"
			data-mode-dispatch-gone
		>
			<RunSigil {kind} size={24} />
			这个{kind === 'answer' ? '精答' : '讨论'}已经删除了；对话和发回来的结果都还在。
		</div>
	{:else}
		<RunConsole
			{kind}
			variant="card"
			code={shortId(chatId)}
			title={question || kindLabel}
			{steps}
			{tone}
			telemetry={status ? telemetry : []}
			live={live || drawing}
			{cast}
			railLabel="{label}的进度"
			stageAttrs={{ 'data-mode-dispatch-stage': true, 'aria-label': `${label}的进度` }}
		>
			<svelte:fragment slot="status">
				{#if status}<StatusChip
						status={done && !drawing && !resultId ? 'waiting_deps' : chip}
						label={done && !drawing ? (resultId ? '已完成 · 已送达' : '已完成 · 待送达') : chipLabel}
						size="sm"
					/>{/if}
			</svelte:fragment>
			<svelte:fragment slot="facts">
				<div
					class="mt-0.5 flex min-w-0 items-center gap-1.5 text-2xs text-gray-500 dark:text-gray-400"
					data-mode-dispatch-facts
				>
					{#if kind === 'discuss' && seats.length}
						<span class="flex shrink-0 -space-x-1" aria-hidden="true">
							{#each seats.slice(0, 5) as seat, i (seat.id)}
								<SeatAvatar model={seat.model} name={seat.label} hue={seatHue(i)} state={seatState(seat.id)} size={14} />
							{/each}
						</span>
					{/if}
					<span class="truncate">{facts.join(' · ')}</span>
				</div>
				<AnswerAttribution {run} {ask} />
			</svelte:fragment>
			<a slot="aside" {href} class="tm-btn-ghost shrink-0 !text-xs" data-mode-dispatch-open
				>{live ? `在${label}看` : `打开${label}`} ↗</a
			>

			{#if !status}
				{#if error}
					<p class="text-xs text-amber-700 dark:text-amber-300">读不到{label}的进度：{error}</p>
				{:else}
					<div class="sc-well h-14 animate-pulse" aria-busy="true" />
				{/if}
			{/if}

			{#if kind === 'answer' && live && answerTail}
				<div class="sc-well text-xs leading-relaxed text-gray-600 dark:text-gray-300" data-mode-dispatch-preview>
					<!-- the newest words stay in view: three lines kept from the bottom up -->
					<div class="md-tail"><p>{answerTail}<span class="sc-caret" aria-hidden="true" /></p></div>
				</div>
			{/if}

			{#if kind === 'discuss' && seats.length && !done}
				<ul class="sc-well md-seats flex list-none flex-wrap gap-1.5" data-mode-dispatch-seats>
					{#each seats as seat, i (seat.id)}
						{@const state = seatState(seat.id)}
						<li
							class="md-seat inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-[3px] text-2xs"
							data-state={state}
							style="--seat-hue: {seatHue(i)}"
						>
							<span class="md-seat-dot size-1.5 shrink-0 rounded-full" aria-hidden="true" />
							<span class="truncate font-medium text-gray-700 dark:text-gray-200">{seat.label}</span>
							{#if seatText(seat.id)}<span class="shrink-0 text-gray-500 dark:text-gray-400">{seatText(seat.id)}</span>{/if}
						</li>
					{/each}
					{#if ask?.conclusion?.name || ask?.moderator?.name}
						<li
							class="md-seat inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-[3px] text-2xs"
							data-state={moderatorState}
							data-moderator
							style="--seat-hue: 250"
						>
							<span class="md-seat-dot size-1.5 shrink-0 rounded-full" aria-hidden="true" />
							<span class="truncate font-medium text-gray-700 dark:text-gray-200"
								>{ask?.conclusion?.name || ask?.moderator?.name}</span
							>
							<span class="shrink-0 text-gray-500 dark:text-gray-400"
								>{moderatorState === 'streaming' || moderatorState === 'thinking' ? '在写结论' : '主持'}</span
							>
						</li>
					{/if}
				</ul>
			{/if}

			{#if kind === 'discuss' && ask && !ask.critique && (live || ask.clarify?.questions?.length)}
				<ClarifyCard {chatId} {ask} withNote on:change={load} />
			{/if}

			<svelte:fragment slot="actions">
				{#if live && !drawing}
					<button
						type="button"
						class="tm-btn-ghost tm-btn-danger sc-stop !px-2.5 !py-1 !text-xs"
						disabled={!!acting}
						on:click={() => act('stop')}
						data-mode-dispatch-stop>{acting === 'stop' ? '停止中…' : '停止'}</button
					>
				{/if}
				{#if ended}
					<div
						class="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2 text-xs text-gray-500 dark:text-gray-400"
						data-mode-dispatch-failure
					>
						{#if canResume}
							<span class="min-w-0 flex-1 basis-40">结果照样发回这个对话。</span>
							{#if kind === 'discuss' && spoke}
								<button
									type="button"
									class="tm-btn-ghost !px-2.5 !py-1 !text-xs"
									disabled={!!acting}
									on:click={() => act('conclude')}
									data-mode-dispatch-conclude>{acting === 'conclude' ? '处理中…' : '用已有发言写结论'}</button
								>
							{/if}
							<button
								type="button"
								class="tm-btn-primary !px-2.5 !py-1 !text-xs"
								disabled={!!acting}
								on:click={() => act('resume')}
								data-mode-dispatch-resume>{acting === 'resume' ? '处理中…' : resumeText}</button
							>
						{:else}
							<span>讨论台里后来又问了别的问题，到讨论台接着处理。</span>
						{/if}
					</div>
				{/if}
			</svelte:fragment>

			<svelte:fragment slot="foot">
				{#if checking}
					<div
						class="wb-shell-foot flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-gray-600 dark:text-gray-300"
						data-mode-dispatch-checking
					>
						<span class="min-w-0 flex-1"
							><span class="font-medium text-gray-900 dark:text-gray-100">结论已发回</span>，参与者还在复核；有异议会补在结论下面。</span
						>
						<button type="button" class="tm-btn-ghost md-jump !px-2.5 !py-1 !text-xs" on:click={jump} data-mode-dispatch-jump
							>看结果 ↓</button
						>
					</div>
				{/if}
				{#if done}
					<div
						class="wb-shell-foot flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-gray-600 dark:text-gray-300"
						data-mode-dispatch-done
					>
						<span class="font-medium text-gray-900 dark:text-gray-100"
							>{kind === 'answer' ? '回答已写好' : '结论已写好'}</span
						>
						{#if drawing}
							<span class="flex min-w-0 flex-1 items-center gap-1.5" data-mode-dispatch-drawing
								><i class="sc-lamp" data-tone="moving" aria-hidden="true" />还在配图，画好后连图一起发回这个对话…</span
							>
						{:else if resultId}
							<span class="min-w-0 flex-1">已发回这个对话，可以接着追问。</span>
							<button
								type="button"
								class="tm-btn-ghost md-jump !px-2.5 !py-1 !text-xs"
								on:click={jump}
								data-mode-dispatch-jump>看结果 ↓</button
							>
						{:else if arriving}
							<span class="flex min-w-0 flex-1 items-center gap-1.5" data-mode-dispatch-arriving
								><i class="sc-lamp" data-tone="arriving" aria-hidden="true" />结果已生成，正在同步到对话…</span
							>
						{:else}
							<span class="min-w-0 flex-1">结果已生成，正在等待同步到对话。</span>
							<button
								type="button"
								class="tm-btn-ghost md-jump !px-2.5 !py-1 !text-xs disabled:opacity-60"
								disabled={bringing}
								on:click={bring}
								data-mode-dispatch-bring>{bringing ? '正在同步…' : '重新同步结果'}</button
							>
						{/if}
					</div>
				{/if}
				{#if status && error}
					<div class="wb-shell-foot text-xs text-amber-700 dark:text-amber-300">
						读不到{label}的最新进度：{error}
					</div>
				{/if}
			</svelte:fragment>
		</RunConsole>
	{/if}
</div>

<style>
	/* the answer as it streams: the newest three lines, kept from the bottom up */
	.md-tail {
		display: flex;
		flex-direction: column;
		justify-content: flex-end;
		max-height: calc(3 * 1.625em);
		overflow: hidden;
	}
	.md-tail p {
		margin: 0;
	}
	.md-seats {
		margin: 0;
	}

	/* who sits at the table and what each is doing */
	.md-seat {
		margin: 0;
		background: hsl(var(--tm-surface));
		border: 1px solid hsl(var(--tm-line));
		list-style: none;
	}
	.md-seat::marker {
		content: none;
	}
	.md-seat-dot {
		background: hsl(var(--tm-line-strong));
	}
	.md-seat[data-state='done'] .md-seat-dot {
		background: hsl(var(--seat-hue) 70% 55% / 0.85);
	}
	.md-seat[data-state='streaming'],
	.md-seat[data-state='thinking'] {
		border-color: hsl(var(--seat-hue) 80% 60% / 0.45);
		background: hsl(var(--seat-hue) 90% 60% / 0.08);
	}
	.md-seat[data-state='streaming'] .md-seat-dot,
	.md-seat[data-state='thinking'] .md-seat-dot {
		background: hsl(var(--seat-hue) 85% 58%);
		box-shadow: 0 0 6px hsl(var(--seat-hue) 85% 58% / 0.8);
	}
	.md-seat[data-state='error'] .md-seat-dot {
		background: hsl(var(--tm-bad));
	}
	.md-jump {
		color: hsl(var(--sc-hue));
		border-color: hsl(var(--sc-hue) / 0.3);
	}
	.md-jump:hover {
		color: hsl(var(--sc-hue));
		border-color: hsl(var(--sc-hue) / 0.55);
		background: hsl(var(--sc-hue) / 0.06);
	}
</style>
