<script lang="ts">
	// 默认生图模型: the user's own, kept on the server; saved on change. An admin's choice is also
	// sent to Hermes (Telegram / QQ / 协作台配图 / 视频关键帧 draw with the same engine).
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';
	import {
		getImageDefaultModel,
		setImageDefaultModel,
		syncImageDefaultModelToHermes,
		type ImageDefaultModelCandidate,
		type ImageDefaultModelState
	} from '$lib/apis/image-default-model';

	const DEFAULT = '';
	const ENGINE_NAMES: Record<string, string> = {
		'gpt-image': 'gpt-image',
		google: 'Google（Gemini 图片）',
		offiagy: 'offiagy'
	};

	let state: ImageDefaultModelState | null = null;
	let value = DEFAULT;
	let saving = false;
	let loadError = '';

	const label = (c: ImageDefaultModelCandidate) =>
		c.name + (c.connection ? ` · ${c.connection}` : '');

	// the model an unset default draws with is listed once, as 默认 (not again on its own)
	$: defaultModel = state?.candidates.find((c) => c.id === state?.default_id);
	$: defaultLabel = defaultModel ? label(defaultModel) : 'gpt-image';
	$: options = [
		{ value: DEFAULT, label: `${defaultLabel}（默认）` },
		// a stored model that is gone stays listed, so the user sees what is set
		...(state?.model && !state.candidates.some((c) => c.id === state?.model)
			? [{ value: state.model, label: `${state.name ?? state.model}（已不可用）` }]
			: []),
		...(state?.candidates ?? [])
			.filter((c) => c.id !== state?.default_id)
			.map((c) => ({ value: c.id, label: label(c) }))
	];
	// a stored model that is the default's own reads as the default
	const shown = (s: ImageDefaultModelState) =>
		s.model && s.model !== s.default_id ? s.model : DEFAULT;

	const engineText = (engine?: string, model?: string) =>
		engine === 'google' && model
			? `Google（${model}）`
			: (ENGINE_NAMES[engine ?? ''] ?? engine ?? '');

	$: hermes = state?.hermes;
	$: wanted = state?.hermes_wanted;
	$: hermesInSync =
		!!hermes &&
		!hermes.error &&
		hermes.engine === wanted?.engine &&
		(wanted?.engine !== 'google' || hermes.google_model === wanted?.google_model);
	// the chosen model has no Hermes route of its own (Hermes then stays on gpt-image)
	$: hermesNoRoute = !!state?.model && wanted?.same_model === false;

	const load = async () => {
		try {
			state = await getImageDefaultModel(localStorage.token);
			value = shown(state);
			loadError = '';
		} catch (error) {
			loadError = `${error instanceof Error ? error.message : error}`;
		}
	};

	const hermesNote = (next: ImageDefaultModelState) =>
		next.hermes?.error ? `；同步到 Hermes 失败：${next.hermes.error}` : '';

	const save = async (next: string) => {
		if (saving || !state || next === shown(state)) return;
		saving = true;
		try {
			state = await setImageDefaultModel(localStorage.token, next || null);
			value = shown(state);
			const text = next
				? `默认生图模型改为 ${state.name ?? next}${hermesNote(state)}`
				: `已恢复默认：${defaultLabel}${hermesNote(state)}`;
			if (state.hermes?.error) toast.warning(text);
			else toast.success(text);
		} catch (error) {
			value = shown(state);
			toast.error(`${error instanceof Error ? error.message : error}`);
		} finally {
			saving = false;
		}
	};

	const resync = async () => {
		if (saving) return;
		saving = true;
		try {
			state = await syncImageDefaultModelToHermes(localStorage.token);
			if (state.hermes?.error) toast.error(`同步到 Hermes 失败：${state.hermes.error}`);
			else toast.success('已同步到 Hermes');
		} catch (error) {
			toast.error(`${error instanceof Error ? error.message : error}`);
		} finally {
			saving = false;
		}
	};

	onMount(load);
</script>

<section class="glass-section p-5" data-image-default-model-setting>
	<div class="glass-item p-4 space-y-3">
		<div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
			<div class="space-y-1">
				<div class="text-sm font-medium">默认生图模型</div>
				<div class="text-xs leading-5 text-gray-500 dark:text-gray-400">
					没有手动选模型时用它出图：对话里让模型画图、文字模型开「图片生成」、结论配图、视频封面，生图工作台打开时也先选它；Hermes（Telegram
					/
					QQ、协作台配图、视频关键帧）同步使用。你在工作台手动选的、直接用生图模型对话、或在对话里点名要哪个模型时不受影响。只有
					gpt-image 能出动图，要动图时仍用 gpt-image。
				</div>
			</div>
			<div class="flex w-full min-w-0 items-center gap-2 self-start sm:w-auto sm:shrink-0">
				<HaloSelect
					bind:value
					{options}
					className="min-w-0 flex-1 sm:w-72 sm:flex-none"
					searchEnabled={true}
					searchPlaceholder="搜索模型"
					noResultsText="没有可用的生图模型"
					disabled={saving || !state}
					on:change={(event) => save(event.detail.value)}
				/>
				{#if value !== DEFAULT}
					<button
						type="button"
						class="shrink-0 rounded-lg px-2 py-1 text-xs text-gray-500 hover:bg-gray-500/10 hover:text-gray-800 disabled:opacity-50 dark:text-gray-400 dark:hover:text-gray-100"
						disabled={saving}
						data-image-default-model-reset
						on:click={() => save(DEFAULT)}>恢复默认</button
					>
				{/if}
			</div>
		</div>
		{#if state?.model && state.available === false}
			<p class="text-xs text-amber-600 dark:text-amber-400" data-image-default-model-unavailable>
				已设置的模型现在不可用（被删除、停用或没有权限），没手动选模型的出图会失败；请换一个或恢复默认。
			</p>
		{/if}
		{#if hermes}
			<div
				class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400"
				data-image-default-model-hermes
			>
				{#if hermes.error}
					<span class="text-amber-600 dark:text-amber-400">读取 Hermes 失败：{hermes.error}</span>
				{:else}
					<span>Hermes 当前：{engineText(hermes.engine, hermes.google_model)}</span>
					{#if !hermesInSync && wanted}
						<span class="text-amber-600 dark:text-amber-400"
							>与这里不一致（应为 {engineText(wanted.engine, wanted.google_model)}）</span
						>
					{/if}
				{/if}
				{#if hermes.error || !hermesInSync}
					<button
						type="button"
						class="rounded-lg px-2 py-0.5 text-xs text-gray-600 hover:bg-gray-500/10 hover:text-gray-900 disabled:opacity-50 dark:text-gray-300 dark:hover:text-gray-100"
						disabled={saving}
						data-image-default-model-resync
						on:click={resync}>同步到 Hermes</button
					>
				{/if}
			</div>
			{#if hermesNoRoute}
				<p class="text-xs text-gray-500 dark:text-gray-400">
					Hermes 没有这个模型的线路，Telegram / QQ 里仍用 gpt-image。
				</p>
			{/if}
		{/if}
		{#if loadError}
			<p class="text-xs text-amber-600 dark:text-amber-400">读取设置失败：{loadError}</p>
		{/if}
	</div>
</section>
