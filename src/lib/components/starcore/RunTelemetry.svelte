<script lang="ts">
	import '$lib/components/teams/teams.css';
	import './starcore.css';
	import type { TelemetryItem } from './run-model';

	/**
	 * A run's read-outs: 阶段, 当前动作, 用时 and whatever else it really has (来源, 席位, 轮次, tokens).
	 * Wide, one instrument band with the long line taking the rest of it; narrow, the long line gets
	 * its own row. A read-out without a value is not drawn. Styles: starcore.css (.sc-tel).
	 */
	export let items: TelemetryItem[] = [];
	export let label = '读数';

	$: shown = items.filter((item) => item && item.value !== '' && item.value !== null && item.value !== undefined);
</script>

{#if shown.length}
	<div class="sc-tel" data-sc-telemetry>
		<dl class="sc-tel-grid" aria-label={label}>
			{#each shown as item (item.key)}
				<div
					class="sc-cell"
					data-cell={item.key}
					data-wide={item.wide || undefined}
					data-num={item.num || undefined}
					data-live={item.live || undefined}
					data-tone={item.tone || undefined}
					title={item.title || null}
					{...item.attrs ?? {}}
				>
					<dt>{#if item.lamp}<i class="sc-lamp" data-tone={item.lamp} aria-hidden="true" />{/if}{item.label}</dt>{' '}<dd
						{...item.valueAttrs ?? {}}>{item.value}</dd
					>
				</div>
			{/each}
		</dl>
	</div>
{/if}
