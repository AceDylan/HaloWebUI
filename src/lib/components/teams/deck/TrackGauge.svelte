<script lang="ts">
	import './track.css';
	import type { TrackGauge } from './track';

	export let gauge: TrackGauge;

	$: pct = Math.round(gauge.ratio * 100);
	$: hasRead = !!(gauge.current || gauge.running || gauge.needs || gauge.failed);
	$: valueText = `航程 ${pct}%，完成 ${gauge.done}/${gauge.total}${gauge.current ? `，第 ${gauge.current} 波` : ''}`;
</script>

<div
	class="mt-gauge"
	role="progressbar"
	aria-label="任务航程"
	aria-valuemin={0}
	aria-valuemax={gauge.total}
	aria-valuenow={gauge.done}
	aria-valuetext={valueText}
	data-track-gauge
>
	<div class="mt-gauge-top">
		<span class="mt-gauge-pct" data-track-gauge-pct><small>航程</small><b>{pct}</b>%</span>
		{#if hasRead}
			<span class="mt-gauge-read">
				{#if gauge.current}<span data-track-gauge-wave>W{gauge.current}/{gauge.segments.length}</span>{/if}
				{#if gauge.running}<span data-track-gauge-count="running">运行 {gauge.running}</span>{/if}
				{#if gauge.needs}<span data-track-gauge-count="needs">待你 {gauge.needs}</span>{/if}
				{#if gauge.failed}<span data-track-gauge-count="failed">失败 {gauge.failed}</span>{/if}
			</span>
		{/if}
	</div>
	{#if gauge.segments.length}
		<span class="mt-gauge-bar" aria-hidden="true">
			{#each gauge.segments as s, i (s.index)}
				<i
					data-state={s.state}
					style="flex-grow:{s.weight}"
					title="W{i + 1} · {s.weight} 项"
					data-track-gauge-seg
				/>
			{/each}
		</span>
	{/if}
</div>
