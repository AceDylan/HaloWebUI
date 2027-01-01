<script lang="ts">
	// 并排对比: two answers side by side, each with the question it answered. Opened from an
	// answer's toolbar (its versions) or its 更多 menu (any answer in the chat). Reading only by
	// default; when 游戏点缀 is on, 「蒙眼比」 hides model names until a pick is made, records the
	// result in 星港「我的眼光」, and offers a one-tap switch to the winning branch.
	import { Columns2, EyeOff, X } from 'lucide-svelte';
	import Modal from '$lib/components/common/Modal.svelte';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';
	import ContentRenderer from './ContentRenderer.svelte';
	import {
		branchAnswers,
		chatAnswers,
		comparisonPair,
		currentPath,
		type BranchAnswer,
		type CompareHistory,
		type CompareMessage
	} from '$lib/utils/branch-compare';
	import { models, user } from '$lib/stores';
	import { buildModelIdentityLookup } from '$lib/utils/model-identity';
	import { getModelChatDisplayName } from '$lib/utils/model-display';
	import { playOn } from '$lib/components/orbit/on';
	import { blindOrder } from '$lib/components/orbit/blind';
	import type { BlindChoiceItem } from '$lib/components/orbit/blind';
	import ChatBlindBar from '$lib/components/orbit/ChatBlindBar.svelte';

	export let history: CompareHistory;
	export let messageId: string;
	export let show = false;
	export let onSelectBranch: ((messageId: string) => void) | null = null;

	type Side = 'left' | 'right';

	const branches = branchAnswers(history, messageId);
	const allAnswers = chatAnswers(history);
	const onShownBranch = currentPath(history);
	// Only this question's versions when it has several, else every answer in the chat.
	let includeAll = branches.length < 2;
	let leftId = '';
	let rightId = '';
	[leftId, rightId] = comparisonPair(includeAll ? allAnswers : branches, messageId);

	// 蒙眼比 state (opt-in toggle so normal comparison keeps its exact layout and tests)
	let blindActive = false;
	let blindPick: string | 'tie' | 'peek' | null = null;
	let blindSwitched = false;

	$: answers = includeAll ? allAnswers : branches;
	$: modelById = buildModelIdentityLookup($models ?? []).byId;
	const modelName = (message: CompareMessage) => {
		const model = modelById.get(message.model ?? '');
		return model ? getModelChatDisplayName(model) : message.modelName || message.model || '回答';
	};
	const excerpt = (text = '', max = 40) => {
		const line = text.replace(/\s+/g, ' ').trim();
		return line.length > max ? `${line.slice(0, max)}…` : line || '（没有文字）';
	};
	const sourcesFor = (message: CompareMessage): unknown => message.sources ?? message.citations ?? [];

	// The question only goes into the picker when the candidates answer different questions.
	$: samePrompt = new Set(answers.map((a) => a.prompt?.id)).size <= 1;
	$: options = answers.map((a, index) => ({
		value: a.message.id,
		label: `${includeAll ? '' : '版本 '}${index + 1} · ${modelName(a.message)}`,
		description: samePrompt ? undefined : excerpt(a.prompt?.content as string),
		badge: isShown(a.message.id) ? '当前' : undefined
	}));
	$: rawPair = [
		answers.find((a) => a.message.id === leftId),
		answers.find((a) => a.message.id === rightId)
	] as [BranchAnswer | undefined, BranchAnswer | undefined];
	$: pairKey = [leftId, rightId].filter(Boolean).sort().join('|');
	$: order = blindActive && rawPair[0] && rawPair[1] ? blindOrder(`cmp:${pairKey}`, 2) : [0, 1];
	$: picked = {
		left: rawPair[order[0]],
		right: rawPair[order[1]]
	} as Record<Side, BranchAnswer | undefined>;

	$: canBlind =
		$playOn &&
		Boolean(rawPair[0] && rawPair[1]) &&
		rawPair[0]?.message.id !== rawPair[1]?.message.id &&
		rawPair[0]?.message.done !== false &&
		rawPair[1]?.message.done !== false;
	$: masked = blindActive && blindPick === null;
	$: blindItems = ([picked.left, picked.right].filter(Boolean) as BranchAnswer[]).map(
		(entry): BlindChoiceItem => ({
			id: entry.message.id,
			model: entry.message.model || entry.message.modelName || entry.message.id,
			label: modelName(entry.message)
		})
	);

	// 当前 / 两边不同 tell versions of one question apart; across the whole chat every answer
	// on the shown path is "current" and every question differs, so they say nothing there.
	$: isShown = (id: string) => !includeAll && onShownBranch.has(id);
	$: promptsDiffer = !includeAll && picked.left?.prompt?.id !== picked.right?.prompt?.id;

	const resetBlind = () => {
		blindActive = false;
		blindPick = null;
		blindSwitched = false;
	};
	const setScope = (all: boolean) => {
		if (all === includeAll) return;
		includeAll = all;
		resetBlind();
		[leftId, rightId] = comparisonPair(all ? allAnswers : branches, messageId);
	};
	// Picking the other side's answer swaps the two, so both sides never show the same one.
	const choose = (side: Side, id: string) => {
		resetBlind();
		if (side === 'left') {
			if (id === rightId) rightId = leftId;
			leftId = id;
		} else {
			if (id === leftId) leftId = rightId;
			rightId = id;
		}
	};
	const toggleBlind = () => {
		if (blindActive) {
			resetBlind();
		} else if (canBlind) {
			blindActive = true;
			blindPick = null;
			blindSwitched = false;
		}
	};
	const voteBlind = (choice: string | 'tie' | 'peek') => {
		blindPick = choice;
		blindSwitched = false;
	};
	const switchToWinner = (winnerId: string) => {
		if (!onSelectBranch) return;
		onSelectBranch(winnerId);
		blindSwitched = true;
	};

	const sides: { side: Side; mark: string; blindMark: string }[] = [
		{ side: 'left', mark: 'A', blindMark: '甲' },
		{ side: 'right', mark: 'B', blindMark: '乙' }
	];
	const panel =
		'flex min-w-0 flex-col overflow-hidden rounded-2xl border border-gray-100/90 bg-white/70 shadow-sm shadow-gray-900/[0.04] dark:border-gray-800/70 dark:bg-gray-900/60 dark:shadow-black/30';
</script>

<Modal bind:show size="xl">
	<div class="flex flex-col" data-halo-branch-comparison>
		<div class="flex items-start gap-3 px-5 pb-3 pt-5">
			<div class="glass-icon-badge shrink-0">
				<Columns2 class="size-[18px]" strokeWidth={1.75} />
			</div>
			<div class="min-w-0 flex-1">
				<h2 class="text-base font-semibold text-gray-900 dark:text-gray-100">并排对比</h2>
				<p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
					{#if masked}
						先遮住模型名挑出更好的一版，选完立刻揭晓并记入「我的眼光」。
					{:else}
						只是对照着看，对话里显示的版本不会变。
					{/if}
				</p>
			</div>
			{#if canBlind}
				<button
					type="button"
					class="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition {blindActive
						? 'border-amber-500/60 bg-amber-100 text-amber-950 dark:bg-amber-900/40 dark:text-amber-200'
						: 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-850 dark:text-gray-200 dark:hover:bg-gray-800'}"
					aria-pressed={blindActive}
					data-halo-compare-blind
					on:click={toggleBlind}
				>
					<EyeOff class="size-3.5" strokeWidth={2} />
					<span>{blindActive ? '退出蒙眼比' : '蒙眼比'}</span>
				</button>
			{/if}
			<button type="button" class="halo-icon-btn -mr-1" aria-label="关闭" on:click={() => (show = false)}>
				<X class="size-4" strokeWidth={2} />
			</button>
		</div>

		{#if !masked}
			{#if branches.length > 1 && allAnswers.length > branches.length}
				<div class="px-5 pb-3">
					<div class="halo-seg halo-seg-tabs inline-flex" role="group" aria-label="对比范围">
						<button
							type="button"
							class="flex items-center"
							aria-pressed={!includeAll}
							data-active={!includeAll ? '' : undefined}
							data-compare-scope="branch"
							on:click={() => setScope(false)}
							>这个问题的版本 <span class="tabular-nums text-gray-400">{branches.length}</span></button
						>
						<button
							type="button"
							class="flex items-center"
							aria-pressed={includeAll}
							data-active={includeAll ? '' : undefined}
							data-compare-scope="all"
							on:click={() => setScope(true)}
							>整个对话 <span class="tabular-nums text-gray-400">{allAnswers.length}</span></button
						>
					</div>
				</div>
			{:else if includeAll}
				<p class="px-5 pb-3 text-xs text-gray-500 dark:text-gray-400">
					这条回答没有其他版本，可以和对话里的任意一条回答对比，包括精答和讨论结论。
				</p>
			{/if}
		{/if}

		<div class="grid gap-3 px-5 pb-5 md:grid-cols-2">
			{#each sides as { side, mark, blindMark } (side)}
				{@const answer = picked[side]}
				<section class={panel} data-halo-compare-side={side}>
					<div
						class="flex items-center gap-2 border-b border-gray-100 px-3 py-2.5 dark:border-white/[0.06]"
					>
						<span
							class="flex size-6 shrink-0 items-center justify-center rounded-lg text-2xs font-semibold {masked
								? 'bg-amber-400 text-[#2a1440]'
								: 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900'}"
							aria-hidden="true">{masked ? blindMark : mark}</span
						>
						{#if masked}
							<div class="min-w-0 flex-1 text-xs font-semibold text-gray-700 dark:text-gray-200" data-halo-compare-masked={blindMark}>
								回答{blindMark}（模型名已遮住）
							</div>
						{:else}
							<div class="min-w-0 flex-1">
								<HaloSelect
									value={side === 'left' ? leftId : rightId}
									{options}
									className="h-9 w-full max-w-none"
									matchTriggerMinWidth={false}
									on:change={(e) => choose(side, e.detail.value)}
								/>
							</div>
							{#if answer && isShown(answer.message.id)}
								<span class="halo-chip shrink-0" title="对话里正显示这个版本">当前</span>
							{/if}
						{/if}
					</div>
					<div class="max-h-[62vh] overflow-y-auto px-4 py-3">
						{#if answer}
							<div
								class="mb-3 rounded-xl bg-gray-50 px-3 py-2 text-xsm text-gray-600 dark:bg-white/[0.03] dark:text-gray-300 {promptsDiffer
									? 'border-l-2 border-[var(--halo-ion)]'
									: ''}"
								data-halo-compare-prompt
							>
								<div class="mb-0.5 text-2xs font-medium text-gray-500 dark:text-gray-500">
									{promptsDiffer ? '问题 · 两边不同' : '问题'}
								</div>
								<div class="line-clamp-6 whitespace-pre-wrap">
									{answer.prompt?.content || '（问题没有文字内容）'}
								</div>
							</div>
							{#if answer.message.done === false}
								<p class="mb-2 text-xs text-gray-500">这个回答还在生成</p>
							{/if}
							<ContentRenderer
								id={`compare-${side}-${answer.message.id}`}
								content={answer.message.content ?? ''}
								{history}
								sources={sourcesFor(answer.message)}
								floatingButtons={false}
								forceExpand={true}
								autoOpenArtifacts={false}
							/>
						{/if}
					</div>
					{#if answer}
						<div
							class="flex items-center gap-2 border-t border-gray-100 px-3 py-2 text-2xs text-gray-500 dark:border-white/[0.06] dark:text-gray-500"
						>
							{#if !masked}
								<span class="halo-chip max-w-[60%] truncate">{modelName(answer.message)}</span>
							{/if}
							<span class="tabular-nums">{(answer.message.content ?? '').length} 字</span>
							{#if masked}
								<button
									type="button"
									class="ml-auto min-h-8 rounded-lg bg-[#ffc83d] px-3 py-1 text-xs font-bold text-[#2a1440] shadow-[inset_0_0_0_1.5px_#2a1440]"
									data-halo-compare-pick={blindMark}
									on:click={() => voteBlind(answer.message.id)}
								>
									挑回答{blindMark}
								</button>
							{/if}
						</div>
					{/if}
				</section>
			{/each}
		</div>

		{#if masked}
			<div class="flex flex-wrap items-center justify-end gap-2 px-5 pb-5" data-halo-compare-blind-actions>
				<button
					type="button"
					class="min-h-9 rounded-xl border border-gray-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200"
					data-halo-compare-pick="tie"
					on:click={() => voteBlind('tie')}
				>
					分不出高下
				</button>
				<button
					type="button"
					class="min-h-9 rounded-xl px-3 py-1.5 text-xs text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-850"
					data-halo-compare-pick="peek"
					on:click={() => voteBlind('peek')}
				>
					直接看名字
				</button>
			</div>
		{:else if blindActive && blindPick !== null}
			<div class="px-5 pb-5">
				<ChatBlindBar
					owner={$user?.id ?? ''}
					rowId={`cmp:${pairKey}`}
					items={blindItems}
					pickedId={blindPick}
					switched={blindSwitched || (blindPick !== 'tie' && blindPick !== 'peek' && isShown(blindPick))}
					onSwitch={onSelectBranch ? switchToWinner : null}
				/>
			</div>
		{/if}
	</div>
</Modal>
