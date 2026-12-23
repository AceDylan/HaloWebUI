<script lang="ts">
	import { getAllTags } from '$lib/apis/chats';
	import { tags } from '$lib/stores';
	import { getContext, createEventDispatcher, onMount, onDestroy, tick } from 'svelte';
	import { fade } from 'svelte/transition';
	import XMark from '$lib/components/icons/XMark.svelte';

	const dispatch = createEventDispatcher();
	const i18n = getContext('i18n');

	export let placeholder = '';
	export let value = '';
	export let showClearButton = false;
	export let uiStyle: 'flat' | 'card' = 'flat';
	export let autoFocus = false;
	export let dense = false;

	let inputElement: HTMLInputElement | null = null;

	$: shellClass =
		uiStyle === 'card'
			? 'flex w-full rounded-2xl bg-white/70 dark:bg-gray-900/45 border border-gray-200/60 dark:border-gray-800/60 shadow-sm focus-within:border-blue-400 dark:focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100/70 dark:focus-within:ring-blue-500/20 focus-within:shadow-md transition-all'
			: 'halo-search flex w-full';

	$: inputClass =
		uiStyle === 'card'
			? 'w-full rounded-r-2xl py-2 pl-2 pr-2 text-sm bg-transparent dark:text-gray-200 outline-hidden placeholder-gray-500 dark:placeholder-gray-500'
			: 'w-full rounded-r-lg py-[7px] pl-2 pr-2 text-xsm bg-transparent text-gray-900 dark:text-gray-100 outline-hidden placeholder-gray-500 dark:placeholder-gray-500';

	let selectedIdx = 0;

	let lastWord = '';
	$: lastWord = value ? value.split(' ').at(-1) : value;

	// Only filters the search endpoint understands; `model:` / `before:` /
	// `after:` used to be offered here and always came back empty.
	let options = [
		{
			name: 'tag:',
			description: $i18n.t('search for tags')
		}
	];
	let focused = false;
	let loading = false;

	let filteredOptions = options;
	$: filteredOptions = options.filter((option) => {
		return option.name.startsWith(lastWord);
	});

	let filteredTags = [];
	$: filteredTags = lastWord.startsWith('tag:')
		? [
				...$tags,
				{
					id: 'none',
					name: $i18n.t('Untagged')
				}
			].filter((tag) => {
				const tagName = lastWord.slice(4);
				if (tagName) {
					const tagId = tagName.replace(' ', '_').toLowerCase();

					if (tag.id !== tagId) {
						return tag.id.startsWith(tagId);
					} else {
						return false;
					}
				} else {
					return true;
				}
			})
		: [];

	const initTags = async () => {
		loading = true;
		await tags.set(await getAllTags(localStorage.token));
		loading = false;
	};

	const clearSearchInput = () => {
		value = '';
		dispatch('input');
	};

	const documentClickHandler = (e) => {
		const searchContainer = document.getElementById('search-container');
		const chatSearch = document.getElementById('chat-search');
		if (!searchContainer || !chatSearch) {
			return;
		}

		const target = e.target as HTMLElement | null;
		if (!target) {
			return;
		}

		if (!searchContainer.contains(target) && !chatSearch.contains(target)) {
			const targetId = target.id ?? '';
			if (targetId.startsWith('search-tag-') || targetId.startsWith('search-option-')) {
				return;
			}
			focused = false;
		}
	};

	onMount(() => {
		document.addEventListener('click', documentClickHandler);
		if (autoFocus) {
			inputElement?.focus();
			void tick().then(() => {
				inputElement?.focus();
			});
		}
	});

	onDestroy(() => {
		document.removeEventListener('click', documentClickHandler);
	});
</script>

<div
	class="px-2 {dense ? 'my-1' : 'mb-1.5 mt-2'} flex justify-center space-x-2 relative z-10"
	id="search-container"
>
	<div class={shellClass} id="chat-search">
		<div class="self-center pl-2.5 py-2 text-gray-400 dark:text-gray-500">
			<svg
				xmlns="http://www.w3.org/2000/svg"
				viewBox="0 0 20 20"
				fill="currentColor"
				class="w-4 h-4"
			>
				<path
					fill-rule="evenodd"
					d="M9 3.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2 9a7 7 0 1112.452 4.391l3.328 3.329a.75.75 0 11-1.06 1.06l-3.329-3.328A7 7 0 012 9z"
					clip-rule="evenodd"
				/>
			</svg>
		</div>

		<input
			bind:this={inputElement}
			class={inputClass}
			placeholder={placeholder ? placeholder : $i18n.t('Search')}
			bind:value
			on:input={() => {
				dispatch('input');
			}}
			on:focus={() => {
				focused = true;
				initTags();
			}}
			on:keydown={(e) => {
				if (e.key === 'Escape') {
					e.stopPropagation();
					focused = false;
					if (!value) {
						dispatch('escape');
					}
					return;
				}

				if (e.key === 'Enter') {
					if (filteredTags.length > 0) {
						const tagElement = document.getElementById(`search-tag-${selectedIdx}`);
						tagElement.click();
						return;
					}

					if (filteredOptions.length > 0) {
						const optionElement = document.getElementById(`search-option-${selectedIdx}`);
						optionElement.click();
						return;
					}
				}

				if (e.key === 'ArrowUp') {
					e.preventDefault();
					selectedIdx = Math.max(0, selectedIdx - 1);
				} else if (e.key === 'ArrowDown') {
					e.preventDefault();

					if (filteredTags.length > 0) {
						selectedIdx = Math.min(selectedIdx + 1, filteredTags.length - 1);
					} else {
						selectedIdx = Math.min(selectedIdx + 1, filteredOptions.length - 1);
					}
				} else {
					// if the user types something, reset to the top selection.
					selectedIdx = 0;
				}
			}}
		/>

		{#if showClearButton && value}
			<div class="self-center pr-2 pl-1 bg-transparent">
				<button
					class="p-1 rounded-md hover:bg-gray-200 dark:hover:bg-gray-700 transition text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
					on:click={clearSearchInput}
				>
					<XMark className="size-3.5" strokeWidth="2.5" />
				</button>
			</div>
		{/if}
	</div>

	{#if focused && (filteredOptions.length > 0 || filteredTags.length > 0)}
		<!-- svelte-ignore a11y-no-static-element-interactions -->
		<div
			class="halo-search-suggest absolute top-0 mt-8 left-0 right-1 border border-[var(--surface-border)] dark:border-gray-900 bg-[var(--sc-surface,#ffffff)] dark:bg-gray-950 rounded-lg z-10 shadow-lg"
			in:fade={{ duration: 50 }}
			on:mouseenter={() => {
				selectedIdx = null;
			}}
			on:mouseleave={() => {
				selectedIdx = 0;
			}}
		>
			<div class="px-2 py-2 text-xs group">
				{#if filteredTags.length > 0}
					<div class="px-1 font-medium dark:text-gray-300 text-gray-700 mb-1">{$i18n.t('Tags')}</div>

					<div class="max-h-60 overflow-auto">
						{#each filteredTags as tag, tagIdx}
							<button
								class=" px-1.5 py-0.5 flex gap-1 hover:bg-gray-100 dark:hover:bg-gray-900 w-full rounded {selectedIdx ===
								tagIdx
									? 'bg-gray-100 dark:bg-gray-900'
									: ''}"
								id="search-tag-{tagIdx}"
								on:click|stopPropagation={async () => {
									const words = value.split(' ');

									words.pop();
									words.push(`tag:${tag.id} `);

									value = words.join(' ');

									dispatch('input');
								}}
							>
								<div class="dark:text-gray-300 text-gray-700 font-medium line-clamp-1 shrink-0">
									{tag.name}
								</div>

								<div class=" text-gray-500 line-clamp-1">
									{tag.id}
								</div>
							</button>
						{/each}
					</div>
				{:else if filteredOptions.length > 0}
					<div class="px-1 font-medium dark:text-gray-300 text-gray-700 mb-1">
						{$i18n.t('Search options')}
					</div>

					<div class=" max-h-60 overflow-auto">
						{#each filteredOptions as option, optionIdx}
							<button
								class=" px-1.5 py-0.5 flex gap-1 hover:bg-gray-100 dark:hover:bg-gray-900 w-full rounded {selectedIdx ===
								optionIdx
									? 'bg-gray-100 dark:bg-gray-900'
									: ''}"
								id="search-option-{optionIdx}"
								on:click|stopPropagation={async () => {
									const words = value.split(' ');

									words.pop();
									words.push('tag:');

									value = words.join(' ');

									dispatch('input');
								}}
							>
								<div class="dark:text-gray-300 text-gray-700 font-medium">{option.name}</div>

								<div class=" text-gray-500 line-clamp-1">
									{option.description}
								</div>
							</button>
						{/each}
					</div>
				{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	:global(html:not(.dark)) #chat-search {
		border-radius: var(--sc-radius-control, 10px);
		background-color: var(--sc-surface, #ffffff);
		border: 1px solid var(--surface-border);
		box-shadow: 0 1px 2px oklch(0.2 0.03 268 / 0.03);
	}
	:global(html:not(.dark)) #chat-search:hover {
		border-color: var(--surface-border-strong);
	}
	:global(html:not(.dark)) #chat-search:focus-within {
		border-color: var(--halo-focus);
		box-shadow: 0 0 0 2px color-mix(in oklab, var(--halo-focus) 16%, transparent);
	}
</style>
