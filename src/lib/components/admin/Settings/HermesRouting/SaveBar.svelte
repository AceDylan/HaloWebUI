<script lang="ts">
	// The page's one save bar, under every tab: how many unsaved changes there are (across all
	// tabs), a list of them grouped by tab where each line jumps back to where it was made, and
	// 放弃 / 保存并生效. Saving itself stays in HermesRouting.svelte.
	import { createEventDispatcher } from 'svelte';
	import { MEDIA_TIMEOUT_MAX, MEDIA_TIMEOUT_MIN } from '$lib/utils/hermes-routing';
	import { changesByTab, type HermesChangeItem } from '$lib/utils/hermes-routing-nav';

	export let items: HermesChangeItem[] = [];
	export let saving = false;
	export let conflict = false;
	export let workConflict = false;
	export let mediaTimeoutInvalid = false;

	const dispatch = createEventDispatcher<{
		save: void;
		discard: void;
		reload: void;
		jump: HermesChangeItem;
	}>();

	let open = false;
	let bar: HTMLElement;

	$: dirty = items.length > 0;
	$: groups = changesByTab(items);
	$: if (!dirty) open = false;

	const pick = (item: HermesChangeItem) => {
		open = false;
		dispatch('jump', item);
	};
	const closeOutside = (e: PointerEvent) => {
		if (open && bar && !bar.contains(e.target as Node)) open = false;
	};
</script>

<svelte:window
	on:pointerdown={closeOutside}
	on:keydown={(e) => {
		if (open && e.key === 'Escape') open = false;
	}}
/>

<div class="hr-bar" class:hr-bar-dirty={dirty || conflict} bind:this={bar} data-hermes-savebar>
	{#if open}
		<div class="hr-bar-pop" id="hr-bar-changes" role="dialog" aria-label="未保存的改动">
			<div class="hr-pop-head">
				<span>未保存的改动</span><span class="hr-pop-tip">点一条回到它的位置</span>
			</div>
			{#each groups as group (group.id)}
				<div class="hr-pop-group" data-change-group={group.id}>
					<div class="hr-pop-tab">
						{group.label}<span class="hr-pop-n">{group.items.length}</span>
					</div>
					{#each group.items as item, index (`${index}:${item.line}`)}
						<button
							type="button"
							class="hr-pop-item"
							data-change-jump={item.jump}
							on:click={() => pick(item)}>{item.line}</button
						>
					{/each}
				</div>
			{/each}
		</div>
	{/if}
	<div class="hr-bar-text">
		{#if conflict}
			<span class="hr-bar-alert">配置刚被别处改过</span>
			<button type="button" class="hr-link-text" on:click={() => dispatch('reload')}
				>重新读取</button
			>
		{:else if workConflict}
			<span class="hr-bar-alert">请先比较 /work 策略改动</span>
		{:else if mediaTimeoutInvalid}
			<span class="hr-bar-alert"
				>媒体识别超时需为 {MEDIA_TIMEOUT_MIN}–{MEDIA_TIMEOUT_MAX} 秒的整数</span
			>
		{:else if dirty}
			<button
				type="button"
				class="hr-bar-changes"
				aria-expanded={open}
				aria-controls="hr-bar-changes"
				title="看看改了哪些，点一条回到它的位置"
				on:click={() => (open = !open)}
			>
				<span class="hr-bar-count">{items.length} 处改动</span>
				<span class="hr-bar-list">{items.map((item) => item.line).join('；')}</span>
				<span class="hr-chev hr-chev-up" aria-hidden="true"></span>
			</button>
		{:else}
			<span class="hr-bar-idle">没有未保存的改动</span>
		{/if}
	</div>
	<button
		type="button"
		class="halo-wb-opt"
		disabled={!dirty || saving}
		on:click={() => dispatch('discard')}>放弃</button
	>
	<button
		type="button"
		class="workspace-primary-button hr-save"
		disabled={!dirty || saving || conflict || workConflict || mediaTimeoutInvalid}
		on:click={() => dispatch('save')}
	>
		{saving ? '保存中…' : '保存并生效'}
	</button>
</div>
