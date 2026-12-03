<script lang="ts">
	import './deck.css';
	import { runnerLabel } from '../model';
	import { ENGINE_NAME, engineOf } from './deck';

	/**
	 * 引擎徽记: which engine family runs it — Claude (CL), Codex (CX), AGY (AG), Hermes (H) — in
	 * the family's colour, the same marks as the swimlane heads. `named` spells the family out
	 * (「CX Codex」); `badge` hangs it on an avatar's lower right. Nothing for an unknown runner.
	 */
	export let runner: string | null | undefined;
	export let size: 'xs' | 'sm' = 'xs';
	export let named = false;
	export let badge = false;

	const CODE: Record<string, string> = { claude: 'CL', codex: 'CX', gemini: 'AG', hermes: 'H' };
	$: family = engineOf(runner);
	$: code = CODE[family] ?? (runner ?? '').slice(0, 2).toUpperCase();
	$: name = ENGINE_NAME[family] || runnerLabel(runner);
</script>

{#if runner}
	<span
		class="dk-engine"
		data-engine={family}
		data-size={size}
		data-badge={badge || undefined}
		data-engine-runner={runner}
		title="由 {runnerLabel(runner)} 执行"
		>{code}{#if named}<span class="dk-engine-name">{name}</span>{/if}</span
	>
{/if}
