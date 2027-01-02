<script lang="ts">
	// 真题擂台, in the hall of 小队演武. Every bout asks two models for real, so it says so first and
	// stops after a few a day; a bout already answered is kept on this device until it was judged.
	import { createEventDispatcher, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { createNewNote } from '$lib/apis/notes';
	import { generateOpenAIChatCompletion } from '$lib/apis/openai';
	import { getAsked } from '$lib/apis/prompts/use';
	import { config, models, settings, user } from '$lib/stores';
	import { copyToClipboard } from '$lib/utils';
	import { getModelRequestId } from '$lib/utils/chat-model-request';
	import { discussionSeatModels } from '$lib/utils/discussion-seats';
	import { formatError } from '$lib/utils/format-error';
	import { resolveModelSelectionId } from '$lib/utils/model-identity';
	import { saveUserSettingsPatch } from '$lib/utils/user-settings';
	import { arenaBoardOf, KIND_NAME, kindOf, settleBout, smartPairFor, spoken, verdictOf, type Bout } from './arena';
	import { blindOrder, shortOf, tasteOf } from './blind';
	import ChatBlindBar from './ChatBlindBar.svelte';
	import { leftToday } from './perk';
	import { buildArenaContinuePrompt, buildArenaNote, dispatchFromPort } from './port-ops';
	import { dayKey, hash } from './rand';
	import { change, keepRound, keptRound, save } from './save';
	import { play } from './sfx';
	import { portGo, sheetOpen } from './ui';

	const dispatch = createEventDispatcher<{ close: void }>();
	const NAMES = ['甲', '乙'];

	let asked: { text: string; at: number }[] | null = null;
	let questionMode: 'history' | 'custom' = 'history';
	let customQuestion = '';
	let trouble = '';
	let at = 0;
	let hand = 0;
	let one = '';
	let two = '';
	let pairHint = '';
	let fighting = false;
	let bout: Bout | null = keptRound<Bout>('quiz');
	let judged: number | 'tie' | null = null;
	let saving = false;
	let undoDefaultModels: string[] | null = null;
	let defaultNote = '';
	let savingNote = false;
	let savedNote: { id: string; boutId: string } | null = null;
	let noteError = '';
	let copiedBout = '';
	let alive = true;

	$: seats = discussionSeatModels($models, $config?.hermes_agent_model_ids).map((model) => ({ id: getModelRequestId(model), name: String(model.name || model.id) }));
	$: if (seats.length > 1 && !(one && two)) pickSeats();
	$: question = asked?.[at] ?? null;
	$: activeQuestionText = questionMode === 'custom' ? customQuestion.trim() : (question?.text ?? '').trim();
	$: left = leftToday($save, 'quiz');
	$: verdict = bout && judged !== null ? verdictOf($save, bout.kind) : null;
	$: best = verdict ? (seats.find((seat) => shortOf(seat.id) === verdict?.key) ?? null) : null;
	$: winnerSide = bout && typeof judged === 'number' ? (bout.sides[judged] ?? null) : null;
	$: winnerSeat = winnerSide ? (seats.find((seat) => seat.id === winnerSide.model) ?? null) : null;
	$: usual = resolveModelSelectionId($models, ($settings?.models ?? [])[0] ?? '');
	$: board = arenaBoardOf($save);
	$: hasBoard = board.some((row) => row.bouts > 0);

	function smartMatch() {
		if (!activeQuestionText || seats.length < 2) return;
		const pair = smartPairFor($save, kindOf(activeQuestionText), seats);
		if (!pair) return;
		[one, two] = pair;
		const n1 = seats.find((s) => s.id === one)?.name ?? one;
		const n2 = seats.find((s) => s.id === two)?.name ?? two;
		pairHint = `已智能配对：${n1} × ${n2}`;
		play('gem');
	}

	/** One's usual model against the one seen least so far. */
	function pickSeats() {
		const mine = resolveModelSelectionId($models, ($settings?.models ?? [])[0] ?? '');
		one = seats.find((seat) => seat.id === mine)?.id ?? seats[0].id;
		two = [...seats].filter((seat) => seat.id !== one).sort((a, b) => tasteOf($save, 'd', a.id).shown - tasteOf($save, 'd', b.id).shown)[0]?.id ?? '';
	}

	async function load() {
		trouble = '';
		asked = null;
		try {
			const found = await getAsked(localStorage.token, hash(`quiz.${dayKey()}`) + hand);
			if (!alive) return;
			asked = found;
			at = 0;
		} catch {
			if (alive) trouble = '没翻到你问过的题，等会儿再来';
		}
	}
	onMount(() => {
		if (!bout) void load();
		const off = sheetOpen(() => dispatch('close'));
		return () => {
			alive = false;
			off();
		};
	});
	function another() {
		play('tap');
		pairHint = '';
		if (asked && at < asked.length - 1) return void at++;
		hand++;
		void load();
	}

	async function fight() {
		const prompt = activeQuestionText;
		if (!prompt || fighting || !one || !two || one === two || !left) return;
		fighting = true;
		play('tap');
		const id = `${Date.now().toString(36)}.${hash(prompt).toString(36)}`;
		const pair = [one, two];
		const answers = await Promise.allSettled(
			pair.map((model) => generateOpenAIChatCompletion(localStorage.token, { stream: false, model, messages: [{ role: 'user', content: prompt }] }).then(spoken))
		);
		fighting = false;
		const texts = answers.map((answer) => (answer.status === 'fulfilled' ? answer.value : ''));
		const silent = texts.findIndex((text) => !text);
		if (silent >= 0) {
			const why = answers[silent];
			if (alive) toast.error(`有一位没答上来，这场不算${why.status === 'rejected' ? `：${formatError(why.reason)}` : ''}`);
			return;
		}
		const sides = blindOrder(id, 2).map((i) => ({ model: pair[i], label: seats.find((seat) => seat.id === pair[i])?.name ?? pair[i], text: texts[i] }));
		const made: Bout = { id, question: prompt, kind: kindOf(prompt), sides };
		keepRound('quiz', made);
		if (!alive) return;
		judged = null;
		savedNote = null;
		noteError = '';
		defaultNote = '';
		undoDefaultModels = null;
		bout = made;
		play('gem');
	}

	function judge(end: number | 'tie') {
		if (!bout || judged !== null) return;
		const done = bout;
		judged = end;
		keepRound('quiz', null);
		change((s) => {
			settleBout(s, done, end === 'tie' ? undefined : done.sides[end].model);
		});
	}
	function next() {
		bout = null;
		judged = null;
		savedNote = null;
		noteError = '';
		defaultNote = '';
		undoDefaultModels = null;
		if (questionMode === 'custom') {
			customQuestion = '';
			return;
		}
		if (asked) another();
		else void load();
	}

	async function adoptModel(target: { id: string; name: string }) {
		if (saving) return;
		saving = true;
		const before = $settings;
		const prev = Array.isArray(before?.models) ? [...before.models] : [];
		try {
			await saveUserSettingsPatch(localStorage.token, { models: [target.id] });
			settings.set({ ...before, models: [target.id] });
			undoDefaultModels = prev;
			defaultNote = `以后新对话默认用 ${target.name}`;
			toast.success(defaultNote);
			play('gem');
		} catch (error) {
			toast.error(formatError(error, '没换成，请稍后再试'));
			play('no');
		} finally {
			saving = false;
		}
	}
	async function undoAdopt() {
		if (saving || undoDefaultModels === null) return;
		saving = true;
		const before = $settings;
		const prev = undoDefaultModels;
		try {
			await saveUserSettingsPatch(localStorage.token, { models: prev });
			settings.set({ ...before, models: prev });
			undoDefaultModels = null;
			defaultNote = '已恢复原来的默认对话模型';
			play('snap');
		} catch (error) {
			toast.error(formatError(error, '没能撤回默认模型'));
		} finally {
			saving = false;
		}
	}
	const adopt = () => best && adoptModel(best);

	async function saveBoutNote() {
		if (!bout || judged === null || savingNote) return;
		savingNote = true;
		noteError = '';
		const doc = buildArenaNote(bout, judged);
		try {
			const created = await createNewNote(localStorage.token, {
				title: doc.title,
				content: doc.content,
				meta: { journal: false },
				access_control: {}
			});
			if (!created?.id) throw new Error('未收到笔记保存回执');
			savedNote = { id: created.id, boutId: bout.id };
			play('win');
		} catch (error) {
			noteError = formatError(error, '没存成笔记，请稍后再试');
			play('no');
		} finally {
			savingNote = false;
		}
	}

	async function copyBoutAnswer() {
		if (!bout || judged === null) return;
		const text =
			typeof judged === 'number' && bout.sides[judged]
				? bout.sides[judged].text
				: buildArenaNote(bout, judged).content;
		if (await copyToClipboard(text)) {
			copiedBout = bout.id;
			toast.success(typeof judged === 'number' ? '已复制胜者回答' : '已复制双方回答对比');
			play('snap');
		} else {
			toast.error('复制失败');
		}
	}

	function continueWithWinner() {
		if (!bout || typeof judged !== 'number' || !winnerSide) return;
		const text = buildArenaContinuePrompt(bout, judged);
		const model = winnerSide.model;
		play('tap');
		void dispatchFromPort(
			{ to: 'chat', text, models: [model], ownerId: $user?.id },
			{
				go: (href) => {
					dispatch('close');
					$portGo?.(href);
				}
			}
		);
	}

	function sendToDiscuss() {
		if (!bout) return;
		const text = bout.question;
		play('tap');
		void dispatchFromPort(
			{ to: 'discuss', text, ownerId: $user?.id },
			{
				go: (href) => {
					dispatch('close');
					$portGo?.(href);
				}
			}
		);
	}
	function keyed(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		e.preventDefault();
		dispatch('close');
	}
</script>

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div class="g-veil" on:keydown={keyed}><div class="g-sheet arena" role="dialog" aria-label="真题擂台" data-halo-arena>
	<button type="button" class="g-x close" aria-label="关闭" on:click={() => dispatch('close')}>×</button>
	<h3>真题擂台</h3>
	{#if bout}
		<p class="ask">{bout.question}</p>
		<div class="sides">
			{#each bout.sides as side, i}
				<section aria-label={`${NAMES[i]}的回答`} class:is-won={judged === i}>
					<b>{NAMES[i]}{#if judged !== null}<small>{side.label}</small>{/if}</b>
					<div class="words" data-halo-arena-side={i}>{side.text}</div>
					{#if judged === null}<button type="button" class="g-btn is-small is-gold" on:click={() => judge(i)}>{NAMES[i]}答得好</button>{/if}
				</section>
			{/each}
		</div>
		{#if judged === null}
			<div class="g-acts"><button type="button" class="g-btn is-small" on:click={() => judge('tie')}>差不多</button></div>
		{:else}
			<ChatBlindBar
				owner={$user?.id ?? ''}
				rowId={bout.id}
				items={bout.sides.map((side, i) => ({ id: String(i), model: side.model, label: side.label }))}
				pickedId={judged === 'tie' ? 'tie' : String(judged)}
			/>
			<div class="arena-real" data-halo-arena-real>
				<button
					type="button"
					class="g-btn is-small is-mint"
					disabled={savingNote}
					data-halo-arena-save-note
					on:click={() => void saveBoutNote()}
				>
					{savingNote ? '保存中…' : typeof judged === 'number' ? '存胜者回答为笔记' : '存双方对比为笔记'}
				</button>
				<button
					type="button"
					class="g-btn is-small"
					data-halo-arena-copy
					on:click={() => void copyBoutAnswer()}
				>
					{copiedBout === bout.id ? '已复制' : '复制回答'}
				</button>
				{#if winnerSide && $portGo}
					<button
						type="button"
						class="g-btn is-small is-sky"
						data-halo-arena-continue
						on:click={continueWithWinner}
					>
						用 {winnerSide.label} 继续聊 ›
					</button>
				{/if}
				{#if $portGo}
					<button
						type="button"
						class="g-btn is-small"
						data-halo-arena-discuss
						on:click={sendToDiscuss}
					>
						送去讨论台圆桌 ›
					</button>
				{/if}
				{#if winnerSeat && winnerSeat.id !== usual}
					<button
						type="button"
						class="g-btn is-small"
						disabled={saving}
						data-halo-arena-adopt-winner
						on:click={() => winnerSeat && void adoptModel(winnerSeat)}
					>
						{saving ? '切换中…' : `设 ${winnerSeat.name} 为默认`}
					</button>
				{/if}
			</div>
			{#if savedNote?.boutId === bout.id}
				<p class="arena-ok" role="status" data-halo-arena-saved={savedNote.id}>
					✓ 已存入工作区笔记
					{#if $portGo}
						<button
							type="button"
							class="arena-link"
							on:click={() => {
								const id = savedNote?.id;
								dispatch('close');
								if (id) $portGo?.(`/workspace/notes?item=${encodeURIComponent(id)}`);
							}}
						>
							去笔记页看看 ›
						</button>
					{/if}
				</p>
			{/if}
			{#if defaultNote}
				<p class="arena-ok" role="status" data-halo-arena-default-note>
					{defaultNote}
					{#if undoDefaultModels !== null}
						<button type="button" class="arena-link" disabled={saving} data-halo-arena-default-undo on:click={() => void undoAdopt()}>撤回</button>
					{/if}
				</p>
			{/if}
			{#if noteError}<p class="arena-err" role="alert">{noteError}</p>{/if}
			{#if verdict}
				<p data-halo-arena-verdict>
					{KIND_NAME[bout.kind]}，你多半挑 <b>{verdict.name}</b>：{verdict.bouts} 场里挑了它 {verdict.won} 次。
					{#if best && best.id !== usual}
						<button type="button" class="g-btn is-small" disabled={saving} on:click={adopt}>{saving ? '正在换…' : '设成默认'}</button>
						<small>默认对所有新对话都生效，不只这一类题。</small>
					{/if}
				</p>
			{/if}
			<div class="g-acts">
				{#if left}<button type="button" class="g-btn is-gold" on:click={next}>再来一场（今天还能打 {left} 场）</button>{/if}
				<button type="button" class="g-btn" on:click={() => dispatch('close')}>回训练场</button>
			</div>
		{/if}
	{:else}
		<p>挑历史提问或现场出题，让两位模型蒙眼同台作答，好回答能直接存笔记或带回聊天。</p>
		<div class="mode-pills" role="group" aria-label="出题方式">
			<button type="button" aria-pressed={questionMode === 'history'} data-halo-arena-mode="history" on:click={() => { questionMode = 'history'; play('tap'); }}>用历史提问</button>
			<button type="button" aria-pressed={questionMode === 'custom'} data-halo-arena-mode="custom" on:click={() => { questionMode = 'custom'; play('tap'); }}>自己出题开打</button>
		</div>
		{#if seats.length < 2}
			<p>能上场的模型不到两个。</p>
		{:else if questionMode === 'custom'}
			<textarea
				class="custom-q"
				rows="3"
				placeholder="写下你现在想测的真实问题，两位模型会蒙着名字各自作答…"
				aria-label="自定义盲战问题"
				data-halo-arena-custom-input
				bind:value={customQuestion}
			></textarea>
			{#if activeQuestionText}
				<small class="pair-hint">题型识别：{KIND_NAME[kindOf(activeQuestionText)]}</small>
			{/if}
			<div class="seats">
				<label>一位<select bind:value={one} disabled={fighting}>{#each seats as seat (seat.id)}<option value={seat.id}>{seat.name}</option>{/each}</select></label>
				<label>另一位<select bind:value={two} disabled={fighting}>{#each seats as seat (seat.id)}<option value={seat.id}>{seat.name}</option>{/each}</select></label>
			</div>
			<div class="g-acts">
				<button type="button" class="g-btn is-gold" data-halo-arena-fight disabled={fighting || !left || one === two || !activeQuestionText} on:click={fight}>
					{fighting ? '两位正在作答…' : left ? '开打' : '今天打够了，明天再来'}
				</button>
				<button type="button" class="g-btn is-small is-sky" data-halo-arena-smart disabled={fighting || !activeQuestionText || seats.length < 2} on:click={smartMatch}>智能配对</button>
			</div>
			{#if pairHint}<small class="pair-hint" data-halo-arena-hint>{pairHint}</small>{/if}
			<small>一场要真问两次模型，花两次回答的额度。今天还能打 {left} 场。</small>
		{:else if trouble}
			<p role="alert">{trouble}</p>
			<div class="g-acts"><button type="button" class="g-btn" on:click={load}>再翻一次</button></div>
		{:else if !asked}
			<p>正在翻你问过的题…</p>
		{:else if !question}
			<p>还没有合适的历史提问，可切换到「自己出题开打」直接盲战。</p>
		{:else}
			<p class="ask" data-halo-arena-question>{question.text}<small>{new Date(question.at * 1000).toLocaleDateString('zh-CN')} 问过 · {KIND_NAME[kindOf(question.text)]}</small></p>
			<div class="seats">
				<label>一位<select bind:value={one} disabled={fighting}>{#each seats as seat (seat.id)}<option value={seat.id}>{seat.name}</option>{/each}</select></label>
				<label>另一位<select bind:value={two} disabled={fighting}>{#each seats as seat (seat.id)}<option value={seat.id}>{seat.name}</option>{/each}</select></label>
			</div>
			<div class="g-acts">
				<button type="button" class="g-btn is-gold" data-halo-arena-fight disabled={fighting || !left || one === two} on:click={fight}>
					{fighting ? '两位正在作答…' : left ? '开打' : '今天打够了，明天再来'}
				</button>
				<button type="button" class="g-btn" disabled={fighting} on:click={another}>换一道</button>
				<button type="button" class="g-btn is-small is-sky" data-halo-arena-smart disabled={fighting || seats.length < 2} on:click={smartMatch}>智能配对</button>
			</div>
			{#if pairHint}<small class="pair-hint" data-halo-arena-hint>{pairHint}</small>{/if}
			<small>一场要真问两次模型，花两次回答的额度。今天还能打 {left} 场。</small>
			{#if hasBoard}
				<div class="board" data-halo-arena-board>
					<b>我的各题型战绩榜</b>
					<div class="board-rows">
						{#each board as row (row.kind)}
							<div class="board-row">
								<span>{row.label}</span>
								<small>{row.top ? `${row.top.name}（${row.top.rate}% · ${row.top.won}/${row.top.shown}）` : row.bouts ? `已打 ${row.bouts} 场` : '还没打过'}</small>
							</div>
						{/each}
					</div>
				</div>
			{/if}
		{/if}
	{/if}
</div></div>

<style>
	.arena .close {
		position: absolute;
		top: 10px;
		right: 10px;
	}
	.arena .ask {
		max-height: 24dvh;
		margin: 8px 0;
		padding: 10px 12px;
		overflow: auto;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
		text-align: left;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.arena .ask small {
		display: block;
		margin-top: 4px;
	}
	.sides,
	.seats {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
		gap: 10px;
		margin: 8px 0;
		text-align: left;
	}
	.sides section {
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
		padding: 10px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
	}
	.sides section.is-won {
		outline: 4px solid var(--gold);
	}
	.sides small {
		margin-left: 6px;
	}
	.words {
		max-height: 34dvh;
		overflow: auto;
		font-size: 13.5px;
		line-height: 1.6;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.seats label {
		display: grid;
		gap: 4px;
		font-weight: 700;
	}
	.seats select {
		min-height: 40px;
		padding: 0 10px;
		border: 3px solid var(--ink);
		border-radius: 12px;
		background: var(--paper);
		color: var(--ink);
	}
	.pair-hint {
		display: block;
		margin: 4px 0 2px;
		color: #0e6087;
		font-weight: 700;
	}
	.board {
		margin-top: 12px;
		padding: 9px 11px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: #fff6dc;
		text-align: left;
	}
	.board b {
		display: block;
		margin-bottom: 5px;
		font-size: 13.5px;
	}
	.board-rows {
		display: grid;
		gap: 4px;
	}
	.board-row {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		font-size: 12.5px;
	}
	.mode-pills {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 6px;
		margin: 8px 0;
	}
	.mode-pills button {
		min-height: 32px;
		padding: 0 12px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		color: var(--ink);
		font-size: 12.5px;
		font-weight: 800;
		cursor: pointer;
	}
	.mode-pills button[aria-pressed='true'] {
		background: var(--gold);
	}
	.custom-q {
		width: 100%;
		margin: 6px 0;
		padding: 9px 11px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		color: var(--ink);
		font-size: 13.5px;
		line-height: 1.5;
		resize: vertical;
	}
	.arena-real {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 7px;
		margin-top: 10px;
	}
	.arena-ok {
		margin: 6px 0 0;
		color: #1e6b43;
		font-size: 12.5px;
		font-weight: 750;
	}
	.arena-err {
		margin: 6px 0 0;
		color: #b42318;
		font-size: 12.5px;
		font-weight: 750;
	}
	.arena-link {
		margin-left: 6px;
		padding: 0 2px;
		border: 0;
		background: none;
		color: #2a1440;
		font-weight: 850;
		text-decoration: underline;
		cursor: pointer;
	}
</style>
