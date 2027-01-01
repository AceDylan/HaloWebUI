<script lang="ts">
	import { afterUpdate, createEventDispatcher, onDestroy, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';

	import type { DiscussCard, DiscussSeat, DiscussTurn, ResearchSource } from '$lib/apis/discussions';
	import { copyToClipboard } from '$lib/utils';
	import ReportMarkdown from '$lib/components/teams/ReportMarkdown.svelte';
	import { now } from '$lib/components/teams/clock';
	import SeatAvatar from './SeatAvatar.svelte';
	import { CARDS } from './cards';
	import { STANCE_LABEL, linkCitations, seconds, tokens, turnStatusText } from './model';

	/** One seat's turn in one round. */
	export let turn: DiscussTurn;
	export let seat: DiscussSeat | undefined;
	export let hue = 226;
	/** The research notes, to link [n] citations. */
	export let sources: ResearchSource[] = [];
	/** Offer 重试 on a failed / stopped turn (only once the question has settled). */
	export let canRetry = false;
	export let retrying = false;
	/** 举牌: the cards can be raised at this turn now */
	export let canRaise = false;
	/** the ones that were, and who answers them */
	export let raised: { card: DiscussCard; by: 'next' | 'moderator' }[] = [];
	export let raising = false;
	/** 蒙眼挑: this answer can be picked as the best one */
	export let canPick = false;
	/** …and was */
	export let picked = false;
	/** 独立评审: who the letters in this reviewer's words stand for */
	export let aliases = '';
	/** 金句捕手: pin this finished turn as a standout argument before conclusion */
	export let canCatch = false;
	export let caught = false;
	export let catchFull = false;

	const dispatch = createEventDispatcher<{ retry: string; raise: DiscussCard; pick: void; catch: void }>();

	// Streaming text repaints at most every 120 ms: five cards re-rendering Markdown on every
	// socket batch is heavy on phones.
	let shown = turn.content;
	let paintTimer: ReturnType<typeof setTimeout> | null = null;
	const paint = (content: string, streaming: boolean) => {
		if (!streaming) {
			if (paintTimer) clearTimeout(paintTimer);
			paintTimer = null;
			shown = content;
			return;
		}
		if (paintTimer) return;
		paintTimer = setTimeout(() => {
			paintTimer = null;
			shown = turn.content;
		}, 120);
	};
	$: paint(turn.content, turn.status === 'streaming');
	$: rendered = linkCitations(shown, sources);

	let body: HTMLDivElement;
	let expanded = false;
	let long = false;
	let follow = true;

	$: live = turn.status === 'streaming';
	$: ringState = (
		turn.status === 'streaming' ? (turn.thinking && !turn.content ? 'thinking' : 'streaming') : turn.status
	) as any;
	$: statusText = turnStatusText(turn, turn.retry ? $now : undefined);
	$: took = seconds(turn.startedAt, turn.endedAt);
	$: used = tokens(turn.usage?.completion_tokens ?? turn.usage?.total_tokens);
	$: showRole = !!seat?.role && !seat.label.includes(seat.role);

	const LONG_PX = 300;
	afterUpdate(() => {
		if (body && live && follow) body.scrollTop = body.scrollHeight;
	});
	// The Markdown renderer arrives asynchronously, so measure whenever the content's size
	// changes, not just after this card updates.
	let inner: HTMLDivElement;
	let observer: ResizeObserver | null = null;
	const measure = () => {
		if (inner && !live) long = inner.scrollHeight > LONG_PX;
	};
	onMount(() => {
		if (typeof ResizeObserver !== 'undefined' && inner) {
			observer = new ResizeObserver(measure);
			observer.observe(inner);
		}
		measure();
	});
	onDestroy(() => {
		observer?.disconnect();
		if (paintTimer) clearTimeout(paintTimer);
	});
	$: if (!live && inner) measure();

	const onScroll = () => {
		if (!live || !body) return;
		follow = body.scrollHeight - body.scrollTop - body.clientHeight < 48;
	};

	const copy = async () => {
		if (await copyToClipboard(turn.content)) toast.success('已复制这段发言');
		else toast.error('复制失败，可以选中正文手动复制');
	};

</script>

<article
	class="dc-turn"
	data-state={turn.status}
	style="--dc-hue: {hue}"
	data-discuss-turn={turn.id}
	aria-busy={live}
>
	<header class="flex items-center gap-2.5 px-3.5 pt-3 pb-2">
		<SeatAvatar model={seat?.model ?? ''} name={seat?.label ?? ''} {hue} state={ringState} size={24} />
		<div class="min-w-0 flex-1">
			<div class="flex min-w-0 items-center gap-1.5">
				<span class="truncate text-xsm font-semibold text-gray-900 dark:text-gray-100"
					>{seat?.label ?? turn.seat}</span
				>
				{#if showRole}
					<span
						class="dc-seat-color shrink-0 rounded-full px-1.5 py-px text-2xs font-medium"
						style="background: hsl({hue} 85% 58% / 0.1)">{seat?.role}</span
					>
				{/if}
				{#if picked}<span class="dc-picked" data-discuss-picked>你挑的</span>{/if}
				{#if turn.stance && turn.status === 'done'}
					<span
						class="shrink-0 rounded-full bg-gray-500/10 px-1.5 py-px text-2xs font-medium {turn.stance.kind === 'disagree'
							? 'text-red-600 dark:text-red-300'
							: turn.stance.kind === 'partial'
								? 'text-amber-600 dark:text-amber-300'
								: 'text-gray-600 dark:text-gray-300'}"
						title={turn.stance.text || STANCE_LABEL[turn.stance.kind]}
						data-discuss-stance={turn.stance.kind}>{STANCE_LABEL[turn.stance.kind]}</span
					>
				{/if}
			</div>
		</div>
		<span class="shrink-0 text-2xs text-gray-500 tabular-nums dark:text-gray-500">
			{#if statusText}
				{statusText}
			{:else}
				{[took !== null ? `${took}s` : '', used ? `${used} tokens` : ''].filter(Boolean).join(' · ')}
			{/if}
		</span>
	</header>

	<div
		bind:this={body}
		class="dc-turn-body px-3.5 pb-3"
		data-live={live}
		data-clamped={!live && long && !expanded}
		on:scroll={onScroll}
	>
		<div bind:this={inner}>
		{#if turn.imagesDropped}
			<p class="mb-1.5 text-2xs text-amber-600 dark:text-amber-300" data-discuss-images-dropped>这个模型没能看图，按文字讨论</p>
		{/if}
		{#if aliases}<p class="mb-1.5 text-2xs leading-relaxed text-gray-500 dark:text-gray-400" data-discuss-aliases>{aliases}</p>{/if}
		{#if turn.retry && turn.status === 'waiting'}
			<p class="mb-1.5 text-2xs leading-relaxed text-amber-600 dark:text-amber-300" title={turn.retry.error ?? ''} data-discuss-retry-wait={turn.id}>
				{statusText}，会自动接着说
			</p>
		{/if}
		{#if turn.status === 'waiting' || (turn.status === 'streaming' && !turn.content)}
			<div class="flex flex-col gap-2 pt-1" style="--dc-hue: {hue}" aria-label={statusText}>
				<div class="dc-skeleton w-11/12" />
				<div class="dc-skeleton w-4/5" />
				<div class="dc-skeleton w-2/3" />
			</div>
		{:else if turn.status === 'error' && !turn.content}
			<p class="rounded-lg bg-red-500/5 px-2.5 py-2 text-xs leading-relaxed text-red-700 dark:text-red-300">
				{turn.error || '这一轮没有发言'}
			</p>
			{#if canRetry}
				<button type="button" class="dc-chip mt-2" disabled={retrying} on:click={() => dispatch('retry', turn.id)} data-discuss-retry={turn.id}
					>{retrying ? '重试中…' : '重试这位'}</button
				>
			{/if}
		{:else}
			<ReportMarkdown id="dc-{turn.id}" content={rendered} />
			{#if turn.lookup?.query}
				<p class="mt-1.5 text-2xs text-gray-500 dark:text-gray-500" data-discuss-turn-lookup={turn.lookup.status ?? 'waiting'}>
					申请补查：{turn.lookup.query}{turn.lookup.status === 'done'
						? ` · 新增 ${turn.lookup.added ?? 0} 个来源`
						: turn.lookup.status === 'running'
							? ' · 查找中…'
							: turn.lookup.status === 'skipped'
								? ' · 本轮补查已满'
								: turn.lookup.status === 'empty'
									? ' · 没有新资料'
									: ''}
				</p>
			{/if}
			{#if turn.status === 'stopped'}
				<p class="mt-1 text-2xs text-gray-500">（被停止，发言不完整）</p>
			{:else if turn.status === 'error'}
				<p class="mt-1 text-2xs text-red-600 dark:text-red-300">（中途出错：{turn.error}）</p>
			{/if}
			{#if canRetry && (turn.status === 'stopped' || turn.status === 'error')}
				<button type="button" class="dc-chip mt-2" disabled={retrying} on:click={() => dispatch('retry', turn.id)} data-discuss-retry={turn.id}
					>{retrying ? '重试中…' : '重说这一段'}</button
				>
			{/if}
		{/if}
		</div>
	</div>

	{#if (turn.status === 'done' && turn.content) || canRaise || raised.length}
		<footer class="flex flex-wrap items-center gap-1 px-2.5 pb-2">
			{#if long && !live}
				<button
					type="button"
					class="rounded-lg px-2 py-1 text-[11.5px] font-medium text-gray-500 hover:bg-gray-500/10 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-100"
					on:click={() => (expanded = !expanded)}
					aria-expanded={expanded}>{expanded ? '收起' : '展开全部'}</button
				>
			{/if}
			{#each CARDS as { card, label } (card)}
				{@const up = raised.some((one) => one.card === card)}
				{#if up || canRaise}
					<button
						type="button"
						class="dc-raise"
						aria-pressed={up}
						disabled={up || raising}
						title={up ? '' : '马上交给下一轮的发言和主持人'}
						on:click={() => dispatch('raise', card)}
						data-discuss-raise={card}>{up ? '✓ ' : ''}{label}</button
					>
				{/if}
			{/each}
			{#if canCatch || caught}
				<button
					type="button"
					class="dc-raise {caught ? '!border-amber-400/70 !bg-amber-400/20 !text-amber-800 dark:!text-amber-200' : ''}"
					aria-pressed={caught}
					disabled={!caught && catchFull}
					title={caught ? '取消押这条金句' : catchFull ? '最多押 3 条金句' : '押这条观点会被主持人采纳进结论'}
					on:click={() => dispatch('catch')}
					data-discuss-catch={turn.id}>{caught ? '★ 已押金句' : '⭐ 押金句'}</button
				>
			{/if}
			{#if turn.status === 'done' && turn.content}
				<button
					type="button"
					class="ml-auto rounded-lg px-2 py-1 text-[11.5px] text-gray-400 hover:bg-gray-500/10 hover:text-gray-700 dark:hover:text-gray-200"
					on:click={copy}
					aria-label="复制 {seat?.label ?? ''} 的发言">复制</button
				>
			{/if}
			{#if raised.length}
				<p class="w-full px-1 text-2xs text-gray-500 dark:text-gray-400" data-discuss-raised role="status">
					{raised.some((one) => one.by === 'next') ? '已交给下一轮，主持人也会看到' : '主持人会在结论里回应'}
				</p>
			{/if}
			{#if canPick}
				<button type="button" class="dc-pick" on:click={() => dispatch('pick')} data-discuss-pick={turn.seat}>挑这个</button>
			{/if}
		</footer>
	{/if}
</article>
