<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import Modal from '$lib/components/common/Modal.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';
	import { imageThumbUrl } from '$lib/utils/image-studio-storage';
	import {
		ASSET_CARD_CATEGORIES,
		attachedCardImages,
		categoryLabel,
		type AssetCardCategory,
		type StudioAssetCard
	} from '$lib/utils/studio-assets';

	export let show = false;
	export let cards: StudioAssetCard[] = [];
	export let selectedIds: string[] = [];
	export let loading = false;
	export let title = '选择角色 / 风格资产卡';

	const dispatch = createEventDispatcher<{
		confirm: { ids: string[] };
		create: void;
	}>();

	let search = '';
	let categoryFilter: '' | AssetCardCategory = '';
	let draftIds = new Set<string>();
	let wasOpen = false;

	$: if (show && !wasOpen) {
		wasOpen = true;
		draftIds = new Set(selectedIds);
		search = '';
		categoryFilter = '';
	} else if (!show && wasOpen) {
		wasOpen = false;
	}

	$: filtered = cards.filter((card) => {
		if (categoryFilter && card.category !== categoryFilter) return false;
		const q = search.trim().toLowerCase();
		if (!q) return true;
		return (
			card.name.toLowerCase().includes(q) ||
			card.description.toLowerCase().includes(q) ||
			(card.voiceNote || '').toLowerCase().includes(q)
		);
	});

	const toggle = (id: string) => {
		const next = new Set(draftIds);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		draftIds = next;
	};

	const confirmSelection = () => {
		dispatch('confirm', { ids: Array.from(draftIds) });
		show = false;
	};
</script>

<Modal bind:show size="2xl">
	<div
		class="flex max-h-[85dvh] flex-col gap-3 px-5 pb-5 pt-4 text-gray-800 dark:text-gray-100"
		data-asset-card-picker
	>
		<div class="flex items-center justify-between gap-2">
			<div>
				<div class="text-base font-semibold">{title}</div>
				<div class="text-xs text-gray-500 dark:text-gray-400">
					选中的资产卡会自动带入参考图、固定设定与音色偏好；画风卡默认只带文字
				</div>
			</div>
			<button
				type="button"
				class="rounded-full p-1 text-gray-400 transition hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800 dark:hover:text-gray-200"
				aria-label="关闭"
				on:click={() => (show = false)}
			>
				<XMark className="size-4" />
			</button>
		</div>

		<div class="flex flex-wrap items-center gap-2">
			<input
				type="text"
				bind:value={search}
				placeholder="搜索名称或设定…"
				class="vs-well min-w-[160px] flex-1 px-3 py-1.5 text-sm"
			/>
			<div class="flex flex-wrap gap-1">
				<button
					type="button"
					class="sc-opt !min-h-7 !px-2.5 text-xs {categoryFilter === '' ? 'is-on' : ''}"
					on:click={() => (categoryFilter = '')}
				>
					全部
				</button>
				{#each ASSET_CARD_CATEGORIES as item (item.key)}
					<button
						type="button"
						class="sc-opt !min-h-7 !px-2.5 text-xs {categoryFilter === item.key ? 'is-on' : ''}"
						on:click={() => (categoryFilter = item.key)}
					>
						{item.label}
					</button>
				{/each}
			</div>
			<button
				type="button"
				class="workspace-secondary-button text-xs"
				data-asset-picker-create
				on:click={() => {
					show = false;
					dispatch('create');
				}}
			>
				+ 新建资产卡
			</button>
		</div>

		<div class="min-h-[160px] flex-1 overflow-y-auto pr-0.5">
			{#if loading}
				<div class="py-10 text-center text-sm text-gray-500">正在读取资产卡…</div>
			{:else if filtered.length === 0}
				<div class="py-10 text-center text-sm text-gray-500 dark:text-gray-400">
					{cards.length ? '没有匹配的资产卡' : '还没有资产卡，点右上角「+ 新建资产卡」或从图库保存一张吧'}
				</div>
			{:else}
				<div class="grid gap-2.5 sm:grid-cols-2">
					{#each filtered as card (card.id)}
						{@const picked = draftIds.has(card.id)}
						<button
							type="button"
							class="flex items-start gap-3 rounded-xl border p-2.5 text-left transition {picked
								? 'border-sky-500 bg-sky-50/70 ring-1 ring-sky-500/40 dark:border-sky-400 dark:bg-sky-950/30'
								: 'border-gray-200 hover:border-gray-300 dark:border-gray-800 dark:hover:border-gray-700'}"
							aria-pressed={picked}
							data-asset-pick-card={card.id}
							on:click={() => toggle(card.id)}
						>
							<div class="size-14 shrink-0 overflow-hidden rounded-lg bg-gray-100 dark:bg-gray-900">
								{#if card.images[0]?.url}
									<img
										src={imageThumbUrl(card.images[0].url)}
										alt={card.name}
										class="size-full object-cover"
									/>
								{:else}
									<div class="grid size-full place-items-center text-xs text-gray-400">
										{categoryLabel(card.category)}
									</div>
								{/if}
							</div>
							<div class="min-w-0 flex-1 space-y-1">
								<div class="flex items-center gap-1.5">
									<span class="truncate text-sm font-medium">{card.name}</span>
									<span class="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-600 dark:bg-gray-800 dark:text-gray-300">
										{categoryLabel(card.category)}
									</span>
								</div>
								{#if card.description}
									<p class="line-clamp-2 text-xs text-gray-500 dark:text-gray-400">
										{card.description}
									</p>
								{/if}
								<div class="flex flex-wrap gap-1.5 text-[11px] text-gray-500 dark:text-gray-400">
									{#if card.images.length}
										<span>{card.images.length} 张参考图{attachedCardImages(card).length ? '' : '（只带文字）'}</span>
									{/if}
									{#if card.voiceNote}
										<span class="truncate">· 音色：{card.voiceNote}</span>
									{/if}
								</div>
							</div>
						</button>
					{/each}
				</div>
			{/if}
		</div>

		<div class="flex items-center justify-between gap-2 pt-1 text-xs">
			<span class="text-gray-500 dark:text-gray-400">已选 {draftIds.size} 张资产卡</span>
			<div class="flex items-center gap-2">
				<button type="button" class="workspace-secondary-button text-xs" on:click={() => (show = false)}>
					取消
				</button>
				<button
					type="button"
					class="workspace-primary-button text-xs"
					data-asset-picker-confirm
					on:click={confirmSelection}
				>
					确认带入
				</button>
			</div>
		</div>
	</div>
</Modal>
