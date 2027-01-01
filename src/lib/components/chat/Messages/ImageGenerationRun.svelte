<script lang="ts">
	import { getContext } from 'svelte';
	import { readable, type Readable } from 'svelte/store';
	import { user } from '$lib/stores';
	import { playOn } from '$lib/components/orbit/on';
	import '$lib/components/teams/teams.css';
	import { translateWithDefault } from '$lib/i18n';
	import { now } from '$lib/components/teams/clock';
	import RunConsole from '$lib/components/starcore/RunConsole.svelte';
	import RenderBay from '$lib/components/starcore/RenderBay.svelte';
	import StatusChip from '$lib/components/teams/StatusChip.svelte';
	import { shortId, type RunStep, type RunTone, type TelemetryItem } from '$lib/components/starcore/run-model';

	/**
	 * An image reply's pictures (派发 / 生图 in a chat), in the same slots as the image studio's
	 * render chamber (starcore RenderBay). When the reply carries the image task's own statuses
	 * (image_generation: created → waiting for the upstream → n of total drawn → done / failed),
	 * it is the image's console: 提交 → 渲染 with the real count, what it is doing and how long it
	 * has waited; without them (an older reply) only the slots, nothing made up.
	 */
	type Item = { state: 'rendering' | 'ready' | 'failed'; error?: string; [key: string]: any };
	export let items: Item[] = [];
	$: slotItems = live
		? items
		: // the reply is done: a place still empty never got its picture (not "still drawing")
			items.map((item) =>
				item.state === 'rendering'
					? { ...item, state: 'failed' as const, error: tr('这张图片没有返回。', 'This image did not come back.') }
					: item
			);
	/** The message's statusHistory (only its image_generation entries are read). */
	export let statuses: any[] = [];
	/** Still being drawn (the reply is not done). */
	export let live = false;
	export let messageId = '';
	/** The message this reply answers: the console's title. */
	export let prompt = '';
	/** When the reply began (epoch seconds): the wait while it draws. */
	export let startedAt: number | null = null;
	export let label = '';
	/** the model that draws */
	export let model = '';

	const i18n = (getContext('i18n') as Readable<any> | undefined) ?? readable({ t: (key: string) => key });
	const tr = (zh: string, en: string, options: Record<string, any> = {}) =>
		translateWithDefault($i18n, zh, en, options).replace(/\{\{(\w+)\}\}/g, (_, key) => String(options[key] ?? ''));

	$: runStatuses = (statuses ?? []).filter((s) => s && !s.hidden && s.action === 'image_generation');
	$: hasRun = runStatuses.length > 0;
	$: last = runStatuses.at(-1) ?? null;
	$: total = Math.max(1, Number(last?.total ?? last?.count) || items.length || 1);
	$: drawn = slotItems.filter((item) => item.state === 'ready').length;
	$: missed = slotItems.filter((item) => item.state === 'failed').length;
	$: cancelled = !live && last?.description === 'Image generation cancelled';
	$: outcome = live ? 'moving' : cancelled ? 'cancelled' : drawn === 0 ? 'failed' : missed ? 'partial' : 'done';
	$: tone = (
		outcome === 'moving' ? 'moving' : outcome === 'done' ? 'done' : outcome === 'cancelled' ? 'paused' : 'attention'
	) as RunTone;
	$: steps = [
		{ key: 'submit', label: tr('提交', 'Submit'), state: 'done' },
		{
			key: 'render',
			label: tr('渲染', 'Render'),
			state: live ? 'active' : cancelled ? 'stopped' : drawn === 0 ? 'failed' : 'done',
			...(total > 1 ? { meter: { done: drawn, total, ...(live ? { current: Math.min(total, drawn + 1) } : {}) } } : {}),
			...(!live && missed && drawn ? { note: tr('{{n}} 张没生成', '{{n}} not drawn', { n: missed }) } : {})
		}
	] as RunStep[];
	$: waited = live && startedAt ? Math.max(0, $now - startedAt) : null;
	// what it is doing, in the task's own words (translated)
	$: doing = last?.description ? $i18n.t(last.description, { count: last.count ?? drawn, total }) : '';
	$: telemetry = (
		live
			? [
					{ key: 'stage', label: tr('阶段', 'Stage'), value: tr('渲染', 'Render'), lamp: 'moving', tone: 'hue' },
					{ key: 'now', label: tr('当前动作', 'Now'), value: doing, wide: true, live: true },
					{ key: 'count', label: tr('张数', 'Images'), value: `${drawn}/${total}`, num: true },
					...(waited !== null
						? [{ key: 'clock', label: tr('已等', 'Waited'), value: `${Math.floor(waited)}s`, num: true, attrs: { 'data-image-run-clock': true } }]
						: [])
				]
			: []
	) as TelemetryItem[];
	$: chip =
		outcome === 'moving'
			? { status: 'running', label: tr('渲染中', 'Rendering') }
			: outcome === 'done'
				? { status: 'done', label: tr('已完成', 'Done') }
				: outcome === 'partial'
					? { status: 'failed', label: tr('{{n}}/{{t}} 张完成', '{{n}}/{{t}} done', { n: drawn, t: total }) }
					: outcome === 'cancelled'
						? { status: 'stopped', label: tr('已取消', 'Cancelled') }
						: { status: 'failed', label: tr('失败', 'Failed') };
</script>

<div class="not-prose my-2 max-w-2xl" data-teams-ui data-sc-kind="image" data-image-run={hasRun ? outcome : 'plain'}>
	{#if hasRun}
		<RunConsole
			kind="image"
			variant="card"
			code={shortId(messageId)}
			eyebrow={[tr('{{n}} 张', '{{n}} images', { n: total })]}
			title={prompt.replace(/\s+/g, ' ').trim() || tr('生图', 'Image')}
			{steps}
			{tone}
			{telemetry}
			{live}
			dense={!live}
			cast={model ? [{ model }] : []}
			railLabel={tr('生图的进度', 'Image progress')}
		>
			<span slot="status" class="inline-flex"><StatusChip status={chip.status} label={chip.label} size="sm" /></span>
			<RenderBay items={slotItems} {waited} develop={live} {label}>
				<svelte:fragment slot="cell" let:item let:index><slot name="cell" {item} {index} /></svelte:fragment>
				<svelte:fragment slot="actions" let:item let:index><slot name="actions" {item} {index} /></svelte:fragment>
			</RenderBay>
			{#if $playOn && $user?.id && live && prompt.trim()}
				{#await import('$lib/components/orbit/PromptForgeBar.svelte') then { default: PromptForgeBar }}
					<PromptForgeBar {messageId} {prompt} {live} owner={$user.id} />
				{:catch}<!-- optional play layer -->{/await}
			{/if}
			<slot name="footer" />
		</RunConsole>
	{:else}
		<RenderBay items={slotItems} develop={live} maxWidth={560} {label}>
			<svelte:fragment slot="cell" let:item let:index><slot name="cell" {item} {index} /></svelte:fragment>
			<svelte:fragment slot="actions" let:item let:index><slot name="actions" {item} {index} /></svelte:fragment>
		</RenderBay>
		<slot name="footer" />
	{/if}
</div>
