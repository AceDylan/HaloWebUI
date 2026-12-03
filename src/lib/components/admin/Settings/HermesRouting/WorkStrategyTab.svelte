<script lang="ts">
	// 「/work 策略」: for now the existing /work workflow card, moved here as it was. The /work
	// strategy editor replaces it in this tab. Its config and draft belong to
	// HermesRouting.svelte (loaded, diffed and saved with the rest, one save bar); the preset
	// being edited is bound too, so the route map and the save bar's list can open a preset.
	import type {
		HermesWorkConfigResponse,
		WorkPresetKey,
		WorkWorkflowConfig
	} from '$lib/apis/hermes';
	import WorkWorkflowCard from './WorkWorkflowCard.svelte';

	export let response: HermesWorkConfigResponse | null = null;
	export let draft: WorkWorkflowConfig | null = null;
	export let error = '';
	export let disabled = false;
	export let retry: () => void;
	export let activePreset: WorkPresetKey = 'default';
</script>

<div data-jump="work">
	<WorkWorkflowCard {response} bind:draft {error} {disabled} {retry} bind:activePreset />
</div>
