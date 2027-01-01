<script lang="ts">
	// Mount-test host: a RunConsole with every slot filled, so the test can see where each goes.
	import RunConsole from '$lib/components/starcore/RunConsole.svelte';
	import type { RunKind, RunStep, RunTone, TelemetryItem } from '$lib/components/starcore/run-model';

	export let kind: RunKind = 'answer';
	export let variant: 'card' | 'page' = 'card';
	export let steps: RunStep[] = [];
	export let tone: RunTone = 'moving';
	export let telemetry: TelemetryItem[] = [];
	export let live = false;
	export let compact = false;
	export let cast: { model: string; name?: string; on?: boolean }[] = [];
</script>

<div data-teams-ui>
	<RunConsole
		{kind}
		{variant}
		code="#f515e9"
		eyebrow={['追问 1', '3 分钟前']}
		title="押金多久退？"
		{steps}
		{tone}
		{telemetry}
		{live}
		{compact}
		{cast}
		railLabel="精答的进度"
		stageAttrs={{ 'data-host-stage': true }}
		data-host-console
	>
		<span slot="status" data-host-status>回答中</span>
		<p slot="facts" data-host-facts>精答 · 合同审查</p>
		<a slot="aside" href="/answer/x" data-host-open>打开精答 ↗</a>
		<p data-host-body>正在写的回答</p>
		<button slot="actions" type="button" data-host-stop>停止</button>
		<div slot="foot" class="wb-shell-foot" data-host-foot>回答已写好</div>
	</RunConsole>
</div>
