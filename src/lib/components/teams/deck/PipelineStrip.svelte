<script lang="ts">
	import { createEventDispatcher } from 'svelte';

	import './deck.css';
	import PipeStop from './PipeStop.svelte';
	import { currentNode, nodePosition, uniqueEngines, type PipeNode } from './deck';

	/**
	 * 流程链: the steps a run really goes through (规划 → 审阅 → 开发 → 审阅修复 → 独立审查 → 发布),
	 * each a dot that says its state, the engines that do it and who; the wire between two lights
	 * up once the step before is done, and carries a charge into the step at work. Only steps the
	 * data has are drawn. Wide, every step has its label; narrow (the width it needs grows with the
	 * labels), the dots only and one line on where it is. `interactive`: each step is a button
	 * (the workbench's stage filter) — clicking the picked one again clears it.
	 */
	export let nodes: PipeNode[] = [];
	export let size: 'md' | 'sm' | 'mini' = 'md';
	export let label = '流程';
	export let interactive = false;
	/** The picked step (a filter): the others step back. */
	export let picked: string | null = null;
	/** The attribute each step's button gets, set to its key (data-filter-stage). */
	export let hook: string | null = null;
	/** The summary line under the dots: only when narrow (auto), always (labels hidden), never. */
	export let summary: 'auto' | 'always' | 'never' = 'auto';
	/** The tooltip of a step: the tasks in it (default) — a picker says what a click does. */
	export let hint: ((node: PipeNode) => string) | null = null;

	const dispatch = createEventDispatcher<{ pick: string | null }>();

	const STATE_TEXT: Record<PipeNode['state'], string> = {
		done: '已完成',
		active: '进行中',
		waiting: '等你处理',
		failed: '出错',
		pending: '未开始',
		skipped: '已跳过',
		stopped: '已停止'
	};

	// the width the labels need (CJK about 12px a character, Latin about 7), in hundreds of px
	const textWidth = (text: string) =>
		[...(text ?? '')].reduce((w, ch) => w + (/[⺀-鿿豈-﫿＀-￯]/.test(ch) ? 12 : 6.8), 0);
	// a long label may be cut short; past that the strip falls back to its dots
	$: needed = nodes.reduce((sum, n) => sum + Math.min(Math.max(textWidth(n.label), 48), 90) + 26, 0);
	$: band = Math.max(1, Math.min(10, Math.ceil(needed / 100)));
	$: current = currentNode(nodes);
	$: position = nodePosition(nodes);
	$: tone = current?.state === 'waiting' ? 'user' : current?.state === 'failed' ? 'fail' : 'run';
	const pad = (n: number) => String(n).padStart(2, '0');
	const describe = (n: PipeNode) =>
		[n.label, STATE_TEXT[n.state], n.meter ? `${n.meter.done}/${n.meter.total}` : '', n.sub ?? '']
			.filter(Boolean)
			.join('，');
	const charge = (next: PipeNode | undefined) =>
		next?.state === 'active' ? 'run' : next?.state === 'waiting' ? 'user' : undefined;
	const pick = (key: string) => dispatch('pick', picked === key ? null : key);
</script>

{#if nodes.length}
	<div
		class="dk-pipe"
		data-size={size}
		data-band={band}
		data-tone={tone}
		data-summary={summary === 'auto' ? undefined : summary}
		data-filtering={picked ? '' : undefined}
		data-dk-pipe
	>
		<ol class="dk-pipe-list" aria-label={label}>
			{#each nodes as node, i (node.key)}
				{@const engines = uniqueEngines(node.engines ?? [])}
				<li
					class="dk-stop"
					data-state={node.state}
					data-pipe-node={node.key}
					data-current={node === current || undefined}
					data-picked={picked === node.key || undefined}
					aria-current={node.state === 'active' || node.state === 'waiting' ? 'step' : undefined}
				>
					{#if interactive}
						<button
							type="button"
							class="dk-stop-hit"
							title={hint ? hint(node) : node.title || describe(node)}
							aria-label={describe(node)}
							aria-pressed={picked === node.key}
							on:click={() => pick(node.key)}
							{...hook ? { [hook]: node.key } : {}}><PipeStop {node} {engines} /></button
						>
					{:else}
						<div
							class="dk-stop-hit"
							title={hint ? hint(node) : node.title || describe(node)}
							{...hook ? { [hook]: node.key } : {}}
						>
							<span class="sr-only">{describe(node)}</span><PipeStop {node} {engines} />
						</div>
					{/if}
					{#if i < nodes.length - 1}
						<span
							class="dk-wire"
							data-lit={node.state === 'done' || node.state === 'skipped' || undefined}
							data-charge={charge(nodes[i + 1])}
							aria-hidden="true"><i /><b /></span
						>
					{/if}
				</li>
			{/each}
		</ol>
		{#if summary !== 'never' && current}
			<p class="dk-pipe-sum" data-pipe-summary aria-hidden="true">
				{#if position.index === 0}
					<!-- nothing has started (a preview): the chain itself, step by step -->
					<span class="dk-pos">{pad(position.total)} 步</span>
					<span class="dk-sum-sub">{nodes.map((n) => n.label).join(' → ')}</span>
				{:else}
					<span class="dk-pos">{pad(position.index)}/{pad(position.total)}</span>
					<span class="dk-sum-label">{current.label}</span>
					{#if current.meter}<span class="dk-stop-meter">{current.meter.done}/{current.meter.total}</span>{/if}
					{#if current.sub}<span class="dk-sum-sub">{current.sub}</span>{/if}
				{/if}
			</p>
		{/if}
	</div>
{/if}
