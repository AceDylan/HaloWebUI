<script lang="ts">
	// 「/work 策略」: the strategy editor (version 2) when the gateway has the strategy engine;
	// an older gateway (no `strategy` in its GET, e.g. the page deployed before the gateway
	// reloads) keeps the old /work workflow card and its save. Both drafts belong to
	// HermesRouting.svelte (loaded, diffed and saved with the rest, one save bar); the preset
	// being edited is bound too, so the route map and the save bar's list can open a preset.
	import { createEventDispatcher } from 'svelte';
	import type {
		HermesWorkConfigResponse,
		WorkPresetKey,
		WorkStrategy,
		WorkWorkflowConfig
	} from '$lib/apis/hermes';
	import { hasStrategy, type StrategyChangeItem } from '$lib/utils/work-strategy';
	import WorkWorkflowCard from './WorkWorkflowCard.svelte';
	import WorkStrategyEditor from './WorkStrategyEditor.svelte';
	import QuotaPolicyPanel from './QuotaPolicyPanel.svelte';

	export let response: HermesWorkConfigResponse | null = null;
	export let draft: WorkWorkflowConfig | null = null;
	export let strategy: WorkStrategy | null = null;
	export let error = '';
	export let disabled = false;
	export let retry: () => void;
	export let activePreset: WorkPresetKey = 'default';
	export let focus: { jump: string; n: number } | null = null;
	export let changes: StrategyChangeItem[] = [];
	export let saveError = '';
	export let changeHistory: (
		action: 'restore' | 'mark',
		id: string,
		revision: string
	) => Promise<void> = async () => {};
	export let rollback: () => Promise<void> = async () => {};

	const dispatch = createEventDispatcher<{ jump: { preset?: WorkPresetKey; jump: string } }>();
</script>

<div class="ws-quota"><QuotaPolicyPanel {disabled} /></div>
{#if response && strategy && hasStrategy(response)}
	<div data-jump="work-strategy">
		<WorkStrategyEditor
			{response}
			bind:draft={strategy}
			bind:activePreset
			{focus}
			{changes}
			{saveError}
			{disabled}
			{rollback}
			{changeHistory}
			on:jump={(e) => dispatch('jump', e.detail)}
		/>
	</div>
{:else}
	<div data-jump="work">
		<WorkWorkflowCard {response} bind:draft {error} {disabled} {retry} bind:activePreset />
	</div>
{/if}

<style>
	.ws-quota {
		margin-bottom: 1rem;
	}
</style>
