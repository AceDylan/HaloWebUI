<script lang="ts">
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';

	import { createEventDispatcher } from 'svelte';

	import { user } from '$lib/stores';
	import VaultNoteAction from '$lib/components/common/VaultNoteAction.svelte';
	import { saveVaultNote, type VaultSaveCategory } from '$lib/apis/vault';

	import {
		followUpTeamConclusion,
		getTeamsMeta,
		illustrateTeamConclusion,
		makeTeamConclusionCard,
		saveTeamConclusionToKnowledge,
		type ConclusionIllustration,
		type ImageTemplateRef,
		type Team,
		type VaultArchive
	} from '$lib/apis/teams';
	import { elapsed, now } from './clock';
	import { vaultArchiveKept, vaultArchivePending } from './model';
	import { handOff, HANDOFF_PATH } from '$lib/utils/handoff';
	import SidebarModeIcon from '$lib/components/layout/Sidebar/SidebarModeIcon.svelte';
	import type { ModeCard } from '$lib/apis/discussions';
	import { cardDesigning, cardHtml } from '$lib/components/discuss/model';
	import { cardFailureText } from '$lib/utils/html-card';

	/**
	 * What to do with a written conclusion: carry on in a chat (the one the team came from, or a
	 * new one that opens with the conclusion) or keep it: an admin into the Obsidian vault (as 精答 and
	 * 讨论台 do), anyone else into the 「协作结论」 knowledge base.
	 */
	export let teamId: string;
	export let vaultMode: Team['vault_mode'] = 'legacy';
	/** The lead's own Obsidian archive of the result: once written there is nothing left to press. */
	export let archive: VaultArchive | null | undefined = undefined;
	export let chatId: string | null = null;
	export let outputs: Team['outputs'] = undefined;
	/** The version on screen (its generated_at): saved / posted state is per version. */
	export let generatedAt: number | undefined = undefined;
	export let variant: 'panel' | 'page' = 'panel';
	/** The team's title and the conclusion on screen: what 「让几个模型讨论」 hands to 讨论台. */
	export let title = '';
	export let markdown = '';
	/** 「为结果配图」 as it stands (the conclusion entry's). */
	export let illustration: ConclusionIllustration | null | undefined = undefined;

	/** 「生成 HTML 卡片」 as it stands (this version's card). */
	export let card: ModeCard | null | undefined = undefined;

	const dispatch = createEventDispatcher<{ illustrate: ConclusionIllustration; card: ModeCard }>();
	let carding = false;
	$: cardBusy = carding || cardDesigning(card, $now);
	$: cardFailed = !cardBusy && (card?.status === 'failed' || card?.status === 'skipped');
	$: cardReady = !!cardHtml(card);

	const makeCard = async () => {
		if (cardBusy) return;
		carding = true;
		try {
			const out = await makeTeamConclusionCard(localStorage.token, teamId);
			dispatch('card', out.card);
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			carding = false;
		}
	};
	let opening = false;
	let picking = false;
	let drawing = false;
	let templates: ImageTemplateRef[] | null = null;
	let templateId = '';
	$: drawingNow = drawing || illustration?.status === 'generating';

	const pick = async () => {
		picking = !picking;
		if (!picking || templates) return;
		try {
			templates = (await getTeamsMeta(localStorage.token)).image_templates ?? [];
		} catch {
			templates = [];
		}
		// The all-round hand-drawn template first when the user has it.
		templateId = templates.find((t) => /万能|auto_style/.test(`${t.name} ${t.id}`))?.id ?? '';
	};

	const draw = async () => {
		if (drawingNow) return;
		drawing = true;
		try {
			const out = await illustrateTeamConclusion(localStorage.token, teamId, templateId || undefined);
			picking = false;
			dispatch('illustrate', out);
			toast.success('开始配图：负责人先提炼要点，再用 gpt-image 画，通常 1–3 分钟');
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			drawing = false;
		}
	};
	let saving = false;
	let knowledge: NonNullable<Team['outputs']>['knowledge'] = null;
	// The team record catches up after a save here; a newer version saved here is not undone by it.
	const follow = (o: Team['outputs']) => {
		if (o?.knowledge && (!knowledge || o.knowledge.generated_at >= knowledge.generated_at))
			knowledge = o.knowledge;
	};
	$: follow(outputs);
	$: saved = !!knowledge && !!generatedAt && knowledge.generated_at === generatedAt;
	$: posted = !!chatId && !!generatedAt && outputs?.chat_posted?.generated_at === generatedAt;

	const ask = async () => {
		if (opening) return;
		opening = true;
		try {
			const out = await followUpTeamConclusion(localStorage.token, teamId);
			if (out.busy) toast.info('这个对话正在回答别的问题，结论稍后会补进去');
			await goto(`/c/${out.chat_id}`);
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			opening = false;
		}
	};

	// A second opinion on the result: 讨论台 with the conclusion as background, and a way back here.
	const discuss = () => {
		let storage: Storage | null = null;
		try { storage = sessionStorage; } catch { /* private browsers can deny access */ }
		if (!handOff(storage, {
			to: 'discuss',
			text: `关于「${title || '这次协作'}」的结果：哪些地方站得住，哪些有问题、有风险，或有更好的做法？`,
			context: markdown,
			from: { kind: 'team', id: teamId, title }
		})) {
			toast.error('没能将结论带去讨论，已留在当前页。可以复制结论后手动发起讨论。');
			return;
		}
		goto(HANDOFF_PATH.discuss);
	};

	// 「存进笔记库」 (admin): one note per version and category; the key is shared with Telegram's button.
	const VAULT_CHOICES: Array<{ id: VaultSaveCategory; label: string }> = [
		{ id: 'knowledge', label: '知识库' },
		{ id: 'travel', label: '旅行' },
		{ id: 'video', label: '视频选题' },
		{ id: 'inbox', label: '收件箱' }
	];
	$: toVault = $user?.role === 'admin';
	let pickingVault = false;
	// Match the limit of deployed vault plugins; count Unicode code points, not UTF-16 units.
	$: vaultTooLong = [...markdown.trim()].length > 32000;
	// Saved for the version on screen only: a rewritten conclusion can be saved again.
	let vaultSaved: { path: string; version: number | undefined } | null = null;
	$: vaultPath = vaultSaved && vaultSaved.version === generatedAt ? vaultSaved.path : '';
	$: autoKept = vaultArchiveKept(archive, generatedAt);
	$: archiving = vaultArchivePending(archive);
	const saveToVault = async (category: VaultSaveCategory) => {
		if (saving || !markdown || vaultTooLong) return;
		const version = generatedAt;
		saving = true;
		try {
			const out = await saveVaultNote(localStorage.token, {
				title: title || '协作结论',
				content: markdown.trim(),
				category,
				source_kind: 'team',
				source_id: teamId,
				idempotency_key: `team:${teamId}:${generatedAt ?? 0}:${category}`
			});
			vaultSaved = { path: out.path, version };
			pickingVault = false;
			toast.success(out.action === 'deduped' ? `已在笔记库中：${out.path}` : `已存进笔记库：${out.path}`);
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}` || '存进笔记库失败，请稍后重试');
		} finally {
			saving = false;
		}
	};

	const save = async () => {
		if (saving || saved) return;
		saving = true;
		try {
			const out = await saveTeamConclusionToKnowledge(localStorage.token, teamId);
			knowledge = { id: out.knowledge_id, generated_at: out.generated_at };
			toast.success(
				out.replaced
					? `已更新「${out.knowledge_name}」里这份结论`
					: `已存入「${out.knowledge_name}」知识库`
			);
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			saving = false;
		}
	};
</script>

<section
	class="next mt-8 {variant === 'page' ? 'lg:ml-[15rem]' : ''}"
	aria-label="接下来"
	data-conclusion-next
>
	<h3 class="tm-eyebrow mb-3">接下来</h3>
	<div class="grid gap-2 {variant === 'page' ? 'sm:grid-cols-2' : ''}">
		<button
			type="button"
			class="tm-card tm-hover flex items-start gap-3 !rounded-xl px-3.5 py-3 text-left disabled:opacity-60"
			disabled={opening}
			on:click={ask}
			data-conclusion-ask
		>
			<span class="icon grid size-8 shrink-0 place-items-center rounded-lg" aria-hidden="true">
				<svg class="size-4" viewBox="0 0 16 16" fill="none"
					><path
						d="M2.75 4.25a1.5 1.5 0 0 1 1.5-1.5h7.5a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-2.75 2.5v-2.5h0a1.5 1.5 0 0 1-1.5-1.5v-5Z"
						stroke="currentColor"
						stroke-width="1.3"
						stroke-linejoin="round"
					/><path
						d="M5.5 6.25h5M5.5 8.25h3"
						stroke="currentColor"
						stroke-width="1.3"
						stroke-linecap="round"
					/></svg
				>
			</span>
			<span class="min-w-0 flex-1">
				<span class="block text-sm font-medium text-gray-900 dark:text-gray-100">
					{opening ? '正在打开对话…' : chatId ? '回到对话接着问' : '在对话里追问'}
				</span>
				<span class="mt-0.5 block text-xs leading-relaxed text-gray-500 dark:text-gray-400">
					{#if chatId}
						{posted
							? '结论已经发回发起它的对话，在那里接着问就行'
							: '把结论发回发起它的对话，在那里接着问'}
					{:else}
						开一个新对话，结论是第一条回复；Hermes 知道团队的工作目录，可以直接问产出文件
					{/if}
				</span>
			</span>
		</button>

		{#if markdown}
			<button
				type="button"
				class="tm-card tm-hover flex items-start gap-3 !rounded-xl px-3.5 py-3 text-left"
				on:click={discuss}
				data-conclusion-discuss
			>
				<span class="icon grid size-8 shrink-0 place-items-center rounded-lg" aria-hidden="true">
					<SidebarModeIcon mode="discuss" className="size-4" />
				</span>
				<span class="min-w-0 flex-1">
					<span class="block text-sm font-medium text-gray-900 dark:text-gray-100">带去讨论</span>
					<span class="mt-0.5 block text-xs leading-relaxed text-gray-500 dark:text-gray-400">
						跳到讨论台，只预填问题、这份结果作背景；你确认后几个模型才开始挑错、补漏，主持人给结论
					</span>
				</span>
			</button>
		{/if}

		{#if toVault && vaultMode && vaultMode !== 'legacy'}
			<p class="tm-card px-3.5 py-3 text-sm" role="note">本次协作{vaultMode === 'reference' ? '只引用个人笔记，不写回' : '不使用个人笔记库'}。</p>
		{:else if toVault && (autoKept || archiving)}
			<div
				class="tm-card flex flex-col gap-2 !rounded-xl px-3.5 py-3"
				data-conclusion-vault={autoKept ? 'auto' : 'pending'}
				role="status"
			>
				<div class="flex items-start gap-3">
					<span class="icon grid size-8 shrink-0 place-items-center rounded-lg {autoKept ? 'done' : ''}" aria-hidden="true">
						<svg class="size-4" viewBox="0 0 16 16" fill="none"
							><path
								d="M3.25 3.5A1.25 1.25 0 0 1 4.5 2.25h7a1.25 1.25 0 0 1 1.25 1.25v10.25L8 11l-4.75 2.75V3.5Z"
								stroke="currentColor"
								stroke-width="1.3"
								stroke-linejoin="round"
							/></svg
						>
					</span>
					<span class="min-w-0 flex-1">
						<span class="block text-sm font-medium text-gray-900 dark:text-gray-100">
							{autoKept ? '已自动存入笔记库' : '正在判断要不要存入笔记库…'}
						</span>
						<span class="mt-0.5 block break-all text-xs leading-relaxed text-gray-500 dark:text-gray-400">
							{autoKept ? archive?.path : '负责人会自动整理并写入，不用手动存；没写入时这里再给出按钮'}
						</span>
					</span>
				</div>
				{#if autoKept && archive?.path}<div class="flex flex-wrap items-center gap-2 pl-11"><VaultNoteAction path={archive.path} buttonClass="tm-btn-ghost" /></div>{/if}
			</div>
		{:else if toVault}
			<div class="tm-card flex flex-col gap-2 !rounded-xl px-3.5 py-3" data-conclusion-vault={vaultPath ? 'saved' : 'idle'}>
				<button
					type="button"
					class="flex items-start gap-3 text-left disabled:opacity-60"
					disabled={saving || !markdown || vaultTooLong}
					on:click={() => (pickingVault = !pickingVault)}
					aria-expanded={pickingVault}
				>
					<span class="icon grid size-8 shrink-0 place-items-center rounded-lg {vaultPath ? 'done' : ''}" aria-hidden="true">
						<svg class="size-4" viewBox="0 0 16 16" fill="none"
							><path
								d="M3.25 3.5A1.25 1.25 0 0 1 4.5 2.25h7a1.25 1.25 0 0 1 1.25 1.25v10.25L8 11l-4.75 2.75V3.5Z"
								stroke="currentColor"
								stroke-width="1.3"
								stroke-linejoin="round"
							/></svg
						>
					</span>
					<span class="min-w-0 flex-1">
						<span class="block text-sm font-medium text-gray-900 dark:text-gray-100">
							{saving ? '正在存入…' : vaultPath ? '已存进笔记库' : '存进笔记库'}
						</span>
						<span class="mt-0.5 block break-all text-xs leading-relaxed text-gray-500 dark:text-gray-400">
							{vaultTooLong ? '未写入：超过笔记库单篇 32,000 字符上限，请用结论顶部的「下载」保存完整 Markdown。' : vaultPath
								? `${vaultPath} · 可以再存到别的分类`
								: '写进 Obsidian 笔记库（先选分类），以后在任何对话里输入 # 就能引用'}
						</span>
					</span>
				</button>
				{#if vaultPath}<div class="flex flex-wrap items-center gap-2 pl-11"><VaultNoteAction path={vaultPath} buttonClass="tm-btn-ghost" /></div>{/if}
				{#if pickingVault && !vaultTooLong}
					<div class="flex flex-wrap items-center gap-2 pl-11" role="group" aria-label="选择存入的分类" data-vault-picker>
						{#each VAULT_CHOICES as item (item.id)}
							<button
								type="button"
								class="tm-btn-ghost !px-3 !py-1 !text-xs"
								disabled={saving}
								on:click={() => saveToVault(item.id)}
								data-vault-cat={item.id}>{item.label}</button
							>
						{/each}
					</div>
				{/if}
			</div>
		{:else if saved && knowledge}
			<a
				href="/workspace/knowledge/{knowledge.id}"
				class="tm-card tm-hover flex items-start gap-3 !rounded-xl px-3.5 py-3"
				data-conclusion-saved
			>
				<span
					class="icon done grid size-8 shrink-0 place-items-center rounded-lg"
					aria-hidden="true"
				>
					<svg class="size-4" viewBox="0 0 16 16" fill="none"
						><path
							d="m3.5 8.5 3 3 6-7"
							stroke="currentColor"
							stroke-width="1.7"
							stroke-linecap="round"
							stroke-linejoin="round"
						/></svg
					>
				</span>
				<span class="min-w-0 flex-1">
					<span class="block text-sm font-medium text-gray-900 dark:text-gray-100"
						>已存入「协作结论」</span
					>
					<span class="mt-0.5 block text-xs leading-relaxed text-gray-500 dark:text-gray-400">
						在任何对话里输入 # 就能引用它 · 打开知识库 →
					</span>
				</span>
			</a>
		{:else}
			<button
				type="button"
				class="tm-card tm-hover flex items-start gap-3 !rounded-xl px-3.5 py-3 text-left disabled:opacity-60"
				disabled={saving}
				on:click={save}
				data-conclusion-save
			>
				<span class="icon grid size-8 shrink-0 place-items-center rounded-lg" aria-hidden="true">
					<svg class="size-4" viewBox="0 0 16 16" fill="none"
						><path
							d="M3.25 3.5A1.25 1.25 0 0 1 4.5 2.25h7a1.25 1.25 0 0 1 1.25 1.25v10.25L8 11l-4.75 2.75V3.5Z"
							stroke="currentColor"
							stroke-width="1.3"
							stroke-linejoin="round"
						/></svg
					>
				</span>
				<span class="min-w-0 flex-1">
					<span class="block text-sm font-medium text-gray-900 dark:text-gray-100">
						{saving ? '正在存入…' : knowledge ? '更新知识库里的结论' : '存入知识库'}
					</span>
					<span class="mt-0.5 block text-xs leading-relaxed text-gray-500 dark:text-gray-400">
						{knowledge
							? '知识库里是上一版，换成现在这一版'
							: '存进你的「协作结论」知识库，以后在任何对话里输入 # 就能引用'}
					</span>
				</span>
			</button>
		{/if}
		{#if !cardReady}
			<button
				type="button"
				class="tm-card tm-hover flex items-start gap-3 !rounded-xl px-3.5 py-3 text-left disabled:opacity-60 {cardBusy
					? 'tm-live'
					: ''}"
				disabled={cardBusy}
				on:click={makeCard}
				data-conclusion-card-make={cardBusy ? 'designing' : cardFailed ? 'failed' : 'idle'}
			>
				<span class="icon grid size-8 shrink-0 place-items-center rounded-lg" aria-hidden="true">
					<svg class="size-4" viewBox="0 0 16 16" fill="none"
						><rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.6" stroke="currentColor" stroke-width="1.3" /><path
							d="M2.75 6h10.5M6.25 6v6.75"
							stroke="currentColor"
							stroke-width="1.3"
						/></svg
					>
				</span>
				<span class="min-w-0 flex-1">
					<span class="block text-sm font-medium text-gray-900 dark:text-gray-100">
						{#if cardBusy}
							<span class="tm-shimmer">正在生成 HTML 卡片</span>
						{:else if cardFailed}
							重新生成 HTML 卡片
						{:else}
							生成 HTML 卡片
						{/if}
					</span>
					<span class="mt-0.5 block text-xs leading-relaxed text-gray-500 dark:text-gray-400">
						{#if cardBusy}
							AGY 在按结果排版{card?.startedAt ? ` · 已 ${elapsed($now - card.startedAt / 1000)}` : ''}
						{:else if cardFailed}
							<span class="text-red-600 dark:text-red-300">上次没生成：{cardFailureText(card)}</span> · 可以再试一次
						{:else}
							AGY 把结果排成一张可视化卡片，放在结果最上面，结果发回的对话里也会有
						{/if}
					</span>
				</span>
			</button>
		{/if}
		<div
			class="tm-card flex flex-col gap-2 !rounded-xl px-3.5 py-3 {variant === 'page'
				? 'sm:col-span-2'
				: ''} {drawingNow ? 'tm-live' : ''}"
			data-conclusion-illustrate={illustration?.status ?? 'none'}
		>
			<button
				type="button"
				class="flex items-start gap-3 text-left disabled:opacity-60"
				disabled={drawingNow}
				on:click={pick}
				aria-expanded={picking}
			>
				<span class="icon grid size-8 shrink-0 place-items-center rounded-lg" aria-hidden="true">
					<svg class="size-4" viewBox="0 0 16 16" fill="none"
						><rect x="2.25" y="3" width="11.5" height="10" rx="1.6" stroke="currentColor" stroke-width="1.3" /><circle
							cx="6"
							cy="6.6"
							r="1.2"
							stroke="currentColor"
							stroke-width="1.2"
						/><path
							d="m2.75 11.5 3.2-2.9 2.3 2 2.1-1.7 2.9 2.6"
							stroke="currentColor"
							stroke-width="1.3"
							stroke-linejoin="round"
						/></svg
					>
				</span>
				<span class="min-w-0 flex-1">
					<span class="block text-sm font-medium text-gray-900 dark:text-gray-100">
						{#if drawingNow}
							<span class="tm-shimmer">正在为结果配图</span>
						{:else if illustration?.status === 'ready'}
							已配图 · 换个风格再画一张
						{:else}
							为结果配图
						{/if}
					</span>
					<span class="mt-0.5 block text-xs leading-relaxed text-gray-500 dark:text-gray-400">
						{#if drawingNow}
							{illustration?.by === 'auto' ? '结论写好了，自动配图 · ' : ''}{illustration?.template
								? `「${illustration.template}」· `
								: ''}{illustration?.step === 'draw'
								? 'gpt-image 在画图'
								: '负责人在提炼图上的要点'}{#if illustration?.started_at}
								· 已 {elapsed($now - illustration.started_at)}{/if}
						{:else if illustration?.status === 'failed'}
							<span class="text-red-600 dark:text-red-300">{illustration.error || '没画成'}</span> · 可以再试一次
						{:else if illustration?.status === 'ready'}
							图在结果的标题下面{illustration.template ? `（${illustration.template}）` : ''}，提示词也存在工作目录里
						{:else}
							用 gpt-image 把结果画成一张图，放在结果最上面，结果发回的对话里也会有；可以选模板风格
						{/if}
					</span>
				</span>
			</button>
			{#if picking && !drawingNow}
				<div class="flex flex-wrap items-center gap-2 pl-11" data-illustrate-picker>
					{#if templates === null}
						<span class="text-xs text-gray-400">正在读你的生图模板…</span>
					{:else}
						<label class="sr-only" for="illustrate-template-{teamId}">生图模板</label>
						<select
							id="illustrate-template-{teamId}"
							class="compact-select min-w-0 max-w-full flex-1 truncate rounded-lg border border-gray-200 bg-white py-1 pl-2 pr-7 text-xs text-gray-900 focus:border-sky-400 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
							bind:value={templateId}
						>
							<option value="">手绘信息图（Hermes 默认）</option>
							{#each templates as t (t.id)}
								<option value={t.id}>{t.name}{t.aspect ? ` · ${t.aspect}` : ''}</option>
							{/each}
						</select>
						<button
							type="button"
							class="tm-btn-primary !px-3 !py-1 !text-xs"
							disabled={drawing}
							on:click={draw}
							data-illustrate-start>{drawing ? '正在开始…' : '开始配图'}</button
						>
					{/if}
				</div>
			{/if}
		</div>
	</div>
</section>

<style>
	.icon {
		color: hsl(var(--tm-accent));
		background: hsl(var(--tm-accent) / 0.08);
	}
	.icon.done {
		color: rgb(5 150 105);
		background: rgb(16 185 129 / 0.1);
	}
</style>
