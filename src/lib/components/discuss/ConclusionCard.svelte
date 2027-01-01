<script lang="ts">
	import AnswerAttribution from '$lib/components/discuss/AnswerAttribution.svelte';
	import { toast } from 'svelte-sonner';

	import type { DiscussAsk, DiscussOutcomeNote } from '$lib/apis/discussions';
	import type { VaultSaveCategory } from '$lib/apis/vault';
	import { copyToClipboard } from '$lib/utils';
	import { user } from '$lib/stores';
	import SpeakButton from '$lib/components/common/SpeakButton.svelte';
	import { hasSpokenContent } from '$lib/utils/speech-text';
	import ReportMarkdown from '$lib/components/teams/ReportMarkdown.svelte';
	import { now } from '$lib/components/teams/clock';
	import ConclusionBody from './ConclusionBody.svelte';
	import ConclusionPicture from './ConclusionPicture.svelte';
	import FinishChips from './FinishChips.svelte';
	import SeatAvatar from './SeatAvatar.svelte';
	import {
		cardDesigning,
		cardHtml,
		domainOf,
		outcomeText,
		linkCitations,
		parseSections,
		pictureState,
		retryText,
		sectionKind,
		seconds,
		signoffText,
		tokens,
		WINNER
	} from './model';

	/** The moderator's conclusion of one question: the answer first, then agreements,
	 *  disagreements, positions and next steps as separate panels. */
	export let ask: DiscussAsk;
	/** 「接下来」 under the latest conclusion: carry it into a chat, a team, or Hermes. */
	export let next: {
		chat?: () => void;
		answer?: (() => void) | null;
		team?: (() => void) | null;
		studio?: (() => void) | null;
		hermes?: (() => void) | null;
	} | null = null;
	/** 「重写结论」 on a conclusion that failed (only once the question has settled). */
	export let rewrite: (() => void) | null = null;
	export let busy = false;
	/** 「后来怎么样」 of this conclusion, once the user said. */
	export let outcome: DiscussOutcomeNote | null = null;
	/** 「生成 HTML 卡片」 / 「生成配图」 for this finished conclusion (nothing makes them on its own). */
	export let finish: {
		card: () => Promise<unknown>;
		picture: (wish?: string) => Promise<unknown>;
		pictureAllowed: boolean;
		vaultAllowed?: boolean;
		saveVault?: ((category: VaultSaveCategory, confirmRevision?: string) => Promise<{ path: string; label?: string; action?: string; confirmation?: string; uncertain?: boolean }>) | null;
	} | null = null;

	let more = false;

	$: redraw = finish?.pictureAllowed ? finish.picture : null;

	$: conclusion = ask.conclusion;
	$: sources = ask.research?.status === 'done' ? ask.research.sources : [];
	$: cite = (md: string) => linkCitations(md, sources);
	$: state = conclusion.status;
	$: sections = state === 'done' ? parseSections(conclusion.content) : [];
	$: answer = sections.length ? sections[0] : null;
	// 挑毛病: its first part is one of three findings (哪里错了), read under its own title
	$: titled = Boolean(ask.critique && answer?.title);
	$: rest = sections.slice(1).map((s, i) => ({ ...s, kind: sectionKind(s.title, i + 1) }));
	$: pair = rest.filter((s) => s.kind === 'agree' || s.kind === 'disagree');
	$: others = rest.filter((s) => s.kind !== 'agree' && s.kind !== 'disagree');
	$: took = seconds(conclusion.startedAt, conclusion.endedAt);
	$: total = ask.usage?.total_tokens;
	$: waiting = state === 'waiting' && ask.status !== 'concluding';
	$: drawing = state === 'done' && pictureState(ask.illustration, $now) === 'generating';
	// 结论卡片: once designed it stands for the whole conclusion (「显示原文」 has the sections' text)
	$: carded = state === 'done' && Boolean(cardHtml(ask.card));
	$: designing = state === 'done' && cardDesigning(ask.card, $now);
	// the retry of either is behind 「更多」: say here that it did not work
	$: unmade = [
		state === 'done' && !designing && ask.card?.status === 'failed' ? '卡片没生成，可在「更多」里重试' : '',
		state === 'done' && pictureState(ask.illustration, $now) === 'failed' ? '配图没画成，可在「更多」里重试' : ''
	];
	$: won = state === 'done' && conclusion.winner ? WINNER[conclusion.winner] : '';
	$: checked = state === 'done' ? signoffText(ask.signoff) : '';
	// a stand-in seat writes it when the moderator cannot
	$: writer = conclusion.standIn ? { model: conclusion.model, name: conclusion.name } : ask.moderator;
	$: retrying = conclusion.retry ? retryText(conclusion.retry, $now) : '';
	$: ringState = (
		state === 'streaming' ? (conclusion.thinking && !conclusion.content ? 'thinking' : 'streaming') : state
	) as 'thinking' | 'streaming' | 'waiting' | 'done' | 'error' | 'stopped';

	$: canSpeakConclusion =
		Boolean(conclusion.content) &&
		state === 'done' &&
		(!$user || $user.role === 'admin' || ($user.permissions?.chat?.tts ?? true)) &&
		hasSpokenContent(conclusion.content ?? '');

	const MARK: Record<string, string> = { agree: '✓', disagree: '≠', positions: '◎', next: '→', check: '!', other: '·' };

	const copy = async () => {
		if (await copyToClipboard(conclusion.content)) toast.success('已复制结论');
		else toast.error('复制失败，可以选中正文手动复制');
	};
</script>

{#if waiting}
	<div
		class="flex items-center gap-3 rounded-2xl border border-dashed border-gray-300/70 px-4 py-3 text-xs text-gray-500 dark:border-gray-700/70 dark:text-gray-500"
		data-discuss-conclusion="waiting"
	>
		<SeatAvatar model={ask.moderator.model} name={ask.moderator.name} hue={268} state="waiting" size={20} />
		{#if ask.status === 'running'}
			所有人发言后，主持人 {ask.moderator.name} 会在这里写结论
		{:else}
			还没有结论{ask.turns.some((t) => t.status === 'done') ? '——可以让主持人根据已有发言直接总结' : ''}
		{/if}
	</div>
{:else}
	<section
		class="dc-conclusion"
		data-state={state}
		aria-busy={state === 'streaming'}
		data-discuss-conclusion={state}
	>
		<header class="flex flex-wrap items-center gap-2.5 px-5 pt-4 pb-1">
			<SeatAvatar
				model={writer.model}
				name={writer.name}
				hue={268}
				state={ringState}
				size={24}
			/>
			<div class="min-w-0 flex-1">
				<div class="tm-eyebrow">{ask.critique ? '挑出来的问题' : '主持人结论'}{#if won}<span class="ml-1.5 normal-case text-gray-800 dark:text-gray-100" data-discuss-winner={conclusion.winner}>{won}</span>{/if}</div>
				<div class="truncate text-xs text-gray-500 dark:text-gray-400">
					{writer.name}{conclusion.standIn ? ' 代写' : ''}
					{#if retrying}
						· {retrying}
					{:else if state === 'streaming'}
						· {conclusion.thinking && !conclusion.content ? '思考中…' : '正在写结论…'}
					{:else if state === 'done'}
						{[took !== null ? `用时 ${took}s` : '', total ? `本问共 ${tokens(total)} tokens` : '', checked, outcomeText(outcome, conclusion.endedAt), drawing ? '正在配图…' : '', designing ? '正在排版卡片…' : '', ...unmade]
							.filter(Boolean)
							.map((s) => ` · ${s}`)
							.join('')}
					{:else if state === 'error'}
						· 没写完：{conclusion.error}
					{:else if state === 'stopped'}
						· 被停止
					{/if}
				</div>
			</div>
			{#if finish && state === 'done' && conclusion.content}
				<FinishChips
					show="save"
					onCard={finish.card}
					onPicture={finish.picture}
					vaultAllowed={Boolean(finish.vaultAllowed)}
					onSaveVault={finish.saveVault ?? null}
				/>
			{/if}
			{#if conclusion.content && state !== 'streaming'}
				<button
					type="button"
					class="dc-chip"
					on:click={copy}
					data-discuss-copy-conclusion>复制</button
				>
			{/if}
		</header>
		<div class="px-5 pb-2"><AnswerAttribution {ask} /></div>

		<div class="px-5 pb-5">
			{#if conclusion.standIn}
				<p class="mb-1.5 text-2xs text-amber-600 dark:text-amber-300" title={conclusion.standIn.error ?? ''} data-discuss-stand-in>
					主持人 {conclusion.standIn.for} 暂时写不了（{conclusion.standIn.reason}），由 {conclusion.name} 代写
				</p>
			{/if}
			{#if conclusion.imagesDropped}
				<p class="mb-1.5 text-2xs text-amber-600 dark:text-amber-300" data-discuss-images-dropped>主持人没能看图，按文字总结</p>
			{/if}
			{#if state === 'error' && rewrite}
				<button type="button" class="dc-chip mb-2" disabled={busy} on:click={rewrite} data-discuss-rewrite>重写结论</button>
			{/if}
			{#if carded}
				<ConclusionPicture illustration={ask.illustration} alt={ask.question.slice(0, 40)} {redraw} />
				<ConclusionBody id="dc-conclusion-{ask.id}" content={cite(conclusion.content)} card={ask.card} />
			{:else if state === 'streaming' || !answer}
				{#if state === 'done'}
					<ConclusionPicture illustration={ask.illustration} alt={ask.question.slice(0, 40)} {redraw} />
				{/if}
				{#if conclusion.content}
					<ReportMarkdown id="dc-conclusion-{ask.id}" content={cite(conclusion.content)} />
				{:else if state === 'streaming' || state === 'waiting'}
					<div class="flex flex-col gap-2 pt-2" style="--dc-hue: 268">
						<div class="dc-skeleton w-full" />
						<div class="dc-skeleton w-11/12" />
						<div class="dc-skeleton w-3/4" />
					</div>
				{/if}
			{:else}
				{#if answer.title}
					<h3 class={titled ? 'mb-1 mt-1 text-[12.5px] font-semibold text-gray-800 dark:text-gray-100' : 'sr-only'}>{answer.title}</h3>
				{/if}
				<ConclusionPicture illustration={ask.illustration} alt={ask.question.slice(0, 40)} {redraw} />
				<div data-discuss-answer>
					<ReportMarkdown id="dc-answer-{ask.id}" content={cite(answer.body)} />
				</div>

				{#if pair.length}
					<div class="mt-4 grid items-start gap-3 {pair.length > 1 ? 'md:grid-cols-2' : ''}">
						{#each pair as section, i (section.title + i)}
							<div class="dc-section px-4 py-3" data-kind={section.kind}>
								<div class="mb-1 flex items-center gap-1.5 text-[12.5px] font-semibold text-gray-800 dark:text-gray-100">
									<span class="dc-section-mark" aria-hidden="true">{MARK[section.kind]}</span>
									{section.title}
								</div>
								<ReportMarkdown id="dc-{section.kind}-{ask.id}" content={cite(section.body)} />
							</div>
						{/each}
					</div>
				{/if}
				{#each others as section, i (section.title + i)}
					<div class="dc-section mt-3 px-4 py-3" data-kind={section.kind}>
						<div class="mb-1 flex items-center gap-1.5 text-[12.5px] font-semibold text-gray-800 dark:text-gray-100">
							<span class="dc-section-mark" aria-hidden="true">{MARK[section.kind]}</span>
							{section.title}
						</div>
						<ReportMarkdown id="dc-{section.kind}-{i}-{ask.id}" content={cite(section.body)} />
					</div>
				{/each}
			{/if}

			{#if sources.length && state === 'done'}
				<div class="mt-4 flex flex-wrap items-center gap-1.5 text-2xs text-gray-500" data-discuss-conclusion-sources>
					<span>来源</span>
					{#each sources as source (source.n)}
						<a href={source.url} target="_blank" rel="noopener noreferrer" class="dc-chip !py-0.5 max-w-[14rem] truncate" title={source.title}
							><span class="tm-num">[{source.n}]</span> {domainOf(source.url)}</a
						>
					{/each}
				</div>
			{/if}

			{#if state === 'done' && (next || finish || canSpeakConclusion)}
				<!-- 存笔记, 复制 and 带去协作 stay in sight; what is used now and then waits behind 「更多」 -->
				<div class="mt-4 flex flex-wrap items-center gap-1.5 border-t border-gray-100 pt-3 dark:border-gray-800/70" data-discuss-next>
					{#if next?.team}
						<button type="button" class="dc-chip" on:click={next.team} data-discuss-to-team title="跳到协作台，只预填目标（结论作背景），你确认后才开始">带去协作</button>
					{/if}
					<button
						type="button"
						class="dc-chip"
						aria-expanded={more}
						aria-controls="dc-more-{ask.id}"
						on:click={() => (more = !more)}
						data-discuss-more>{more ? '收起' : '更多'}</button
					>
					{#if more}
						<div id="dc-more-{ask.id}" class="flex w-full flex-wrap items-center gap-1.5 pt-1" data-discuss-more-panel>
							{#if next?.chat}
								<button type="button" class="dc-chip" on:click={next.chat} data-discuss-to-chat title="跳到新对话，只把结论放进输入框，不会自动发送">带去新对话</button>
							{/if}
							{#if next?.answer}
								<button type="button" class="dc-chip" on:click={next.answer} data-discuss-to-answer title="跳到精答页，只预填问题（结论作背景），你确认后才开始">带去精答深挖</button>
							{/if}
							{#if next?.studio}
								<button type="button" class="dc-chip" on:click={next.studio} data-discuss-to-studio title="跳到生图工作台，只预填画面说明，你确认后才生成">带去生图</button>
							{/if}
							{#if next?.hermes}
								<button type="button" class="dc-chip" on:click={next.hermes} data-discuss-hermes title="Hermes 联网核查结论里的说法">交给 Hermes 核查</button>
							{/if}
							{#if finish && conclusion.content}
								<FinishChips
									show="make"
									card={ask.card}
									illustration={ask.illustration}
									pictureAllowed={finish.pictureAllowed}
									onCard={finish.card}
									onPicture={finish.picture}
								/>
							{/if}
							{#if canSpeakConclusion}
								<SpeakButton
									speechId="discuss:{ask.id}"
									content={conclusion.content}
									className="dc-chip max-md:min-h-10 max-md:min-w-10 [@media(hover:none)_and_(pointer:coarse)]:min-h-10 [@media(hover:none)_and_(pointer:coarse)]:min-w-10"
									iconClassName="size-3.5"
								/>
							{/if}
						</div>
					{/if}
				</div>
			{/if}

			{#if ask.previousConclusions?.length && state !== 'streaming'}
				<details class="mt-4 text-sm">
					<summary class="cursor-pointer text-xs text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-100">
						上一版结论（{ask.previousConclusions.length}）
					</summary>
					{#each [...ask.previousConclusions].reverse() as old, i (i)}
						<div class="dc-section mt-2 px-4 py-3 opacity-80">
							<ReportMarkdown id="dc-old-{ask.id}-{i}" content={old.content} />
						</div>
					{/each}
				</details>
			{/if}
		</div>
	</section>
{/if}
