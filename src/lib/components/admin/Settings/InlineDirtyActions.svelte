<script lang="ts">
	import { createEventDispatcher, getContext } from 'svelte';
	import type { Writable } from 'svelte/store';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import Tooltip from '$lib/components/common/Tooltip.svelte';

	const i18n: Writable<any> = getContext('i18n');
	const dispatch = createEventDispatcher();

	export let dirty = false;
	export let saving = false;
	export let disabled = false;
	export let saveAsSubmit = true;
	export let align = 'end';
	export let forceShow = false;
	export let secondaryActionLabel = '';
	export let secondaryActionTooltip = '';
	export let secondaryActionDisabled = false;

	const dirtyLabelClass =
		'inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium leading-none text-rose-600 dark:text-rose-300';
	const dirtyDotClass = 'mt-[0.5px] h-1.5 w-1.5 shrink-0 rounded-full bg-rose-400 dark:bg-rose-300';
	const buttonsClass = 'flex flex-wrap items-center gap-2.5';
	// The Halo buttons (halo.css; the primary is the energy button under the sci-fi layer).
	const resetButtonClass = 'halo-button halo-button--secondary min-w-[80px]';
	const secondaryButtonClass = 'halo-button halo-button--secondary min-w-[80px]';
	const saveButtonClass = 'halo-button halo-button--primary min-w-[80px]';
</script>

{#if dirty || forceShow}
	<div
		class={`flex flex-wrap items-center gap-2.5 ${align === 'end' ? 'justify-end' : ''}`}
		data-no-toggle
		on:click|stopPropagation
		on:keydown|stopPropagation
	>
		{#if dirty}
			<span class={dirtyLabelClass}>
				<span class={dirtyDotClass}></span>
				{$i18n.t('Unsaved')}
			</span>
		{/if}

		<div class={buttonsClass}>
			{#if dirty}
				<button
					type="button"
					class={resetButtonClass}
					disabled={disabled || saving}
					on:click={() => dispatch('reset')}
				>
					{$i18n.t('Reset')}
				</button>
			{/if}

			{#if secondaryActionLabel}
				<Tooltip content={secondaryActionTooltip} placement="top">
					<button
						type="button"
						class={secondaryButtonClass}
						disabled={disabled || saving || secondaryActionDisabled}
						on:click={() => dispatch('secondary')}
					>
						{$i18n.t(secondaryActionLabel)}
					</button>
				</Tooltip>
			{/if}

			<button
				type={saveAsSubmit ? 'submit' : 'button'}
				class={saveButtonClass}
				disabled={disabled || saving}
				on:click={() => {
					if (!saveAsSubmit) {
						dispatch('save');
					}
				}}
			>
				{#if saving}
					<Spinner className="size-3.5" />
					{$i18n.t('Saving...')}
				{:else}
					{$i18n.t('Save')}
				{/if}
			</button>
		</div>
	</div>
{/if}
