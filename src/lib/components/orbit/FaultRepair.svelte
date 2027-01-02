<script lang="ts">
	// 侦察与修线路, for one fault of 星门讨伐: try the line for real, choose the weapon (each is a real
	// way to put it right), and after the fight do it, with a yes, and try the line once more.
	import { createEventDispatcher, onMount } from 'svelte';
	import { formatError } from '$lib/utils/format-error';
	import { artUrl } from './art';
	import { faultNames } from './crew-live';
	import { again, applyMend, beyondRepair, canMoveBack, findLine, mendText, modelsOf, noteFix, forgetFix, planBack, planSwitch, ROUTING_PAGE, tryLine, undoMend, type Blame, type Found, type Mend } from './gate-repair';
	import { buzz, play } from './sfx';
	import { portGo, sheetOpen } from './ui';

	export let fault: Blame;
	/** the plan taken along into the fight that was just won */
	export let plan: Mend | null = null;
	/** it was beaten already: what is chosen can be done at once */
	export let beaten = false;

	const dispatch = createEventDispatcher<{ close: void; fight: Mend | null; fixed: void }>();

	let found: Found | null = null;
	let looked = false;
	let heard = '';
	let well: boolean | null = null;
	let models: string[] = [];
	let chosen: Mend | null = plan;
	let confirming = !!plan && beaten;
	let busy = '';
	let trouble = '';
	let done: { text: string; ok: boolean; coins: number } | null = null;
	let undone = false;

	const why = beyondRepair[fault.kind];
	const say = (error: unknown) => formatError(error, '没连上网关');

	onMount(() => {
		if (!why && !confirming) void look();
		return sheetOpen(() => busy || dispatch('close'));
	});
	async function run(label: string, work: () => Promise<void>) {
		if (busy) return;
		busy = label;
		trouble = '';
		try {
			await work();
		} catch (error) {
			trouble = say(error);
			play('no');
		} finally {
			busy = '';
		}
	}
	/** Which line it was; nothing is sent over it yet. */
	const look = () =>
		run('正在找是哪条线路…', async () => {
			found = await findLine(fault.model, fault.channel);
			looked = true;
		});
	const scout = () =>
		run('正在用一句很短的话试它…', async () => {
			if (!found) return;
			try {
				const { ms, catalog } = await tryLine(found);
				well = true;
				heard = catalog ? '目录里有这个型号（画图的线路只查目录，不真画）' : `通了，${ms ?? 0} 毫秒`;
			} catch (error) {
				well = false;
				heard = say(error);
			}
			play(well ? 'snap' : 'no');
		});
	const readModels = () =>
		run('正在问它还有哪些型号…', async () => {
			if (!found) return;
			models = await modelsOf(found);
			if (!models.length) trouble = '上游没列出别的型号';
		});
	const mend = () =>
		run('正在改，改完再试一次…', async () => {
			if (!chosen) return;
			await applyMend(chosen);
			let ok = true;
			let text = '改好了';
			try {
				const now = await again(chosen);
				// further back in the row it is still there; what counts is that the entry answers
				const line = chosen.act === 'back' ? [...now.lines].sort((a, b) => a.priority - b.priority)[0] : now.line;
				const { ms, catalog } = await tryLine({ ...now, line });
				text = catalog ? '改好了，目录里有这个型号' : `改好了，再试一次通了，${ms ?? 0} 毫秒`;
			} catch (error) {
				ok = false;
				text = `改了，可是再试还是不通：${say(error)}`;
			}
			const coins = noteFix(fault, chosen, ok);
			done = { ok, text, coins };
			play(ok ? 'win' : 'lose');
			if (ok) buzz(40);
			dispatch('fixed');
		});
	const putBack = () =>
		run('正在改回去…', async () => {
			if (!chosen) return;
			await undoMend(chosen);
			forgetFix(fault);
			undone = true;
			dispatch('fixed');
		});
	function settings() {
		dispatch('close');
		$portGo?.(ROUTING_PAGE);
	}
</script>

<div class="g-veil"><div class="g-sheet repair" role="dialog" aria-label="修线路" data-halo-repair={fault.kind}>
	<div class="head"><img src={artUrl(`boss-fault-${fault.kind}`)} alt="" /><div><h3>{faultNames[fault.kind].name}</h3><small>{fault.model}{fault.channel ? ` · ${fault.channel}` : ''}：{faultNames[fault.kind].what}</small></div></div>

	{#if why}
		<p>{why}</p>
	{:else if done}
		<p role="status" class:bad={!done.ok && !undone}>{undone ? '改回原来的样子了。' : done.text}</p>
		{#if done.coins && !undone}<p class="gain"><img src={artUrl('icon-coin')} alt="星币" />+{done.coins}<small>一天没再犯，再给一份</small></p>{/if}
	{:else if confirming && chosen}
		<p>改之前再看一眼：</p>
		<p class="sure">{mendText(chosen, found?.line.source)}</p>
	{:else if looked && !found}
		<p>认不出是哪条线路：可能是自动池里的，或者入口改过名字。去设置里能看到全部线路。</p>
	{:else if found}
		<p class="line"><b>{found.line.provider} · {found.line.key_name}</b><small>{found.row.alias} → {found.line.target ?? '自定义规则'}{found.lines.length > 1 ? ` · 一共 ${found.lines.length} 条线路` : ' · 只有这一条线路'}</small></p>
		{#if found.line.reason}
			<p>{found.line.reason}，这条只能去设置里看。</p>
		{:else}
			<div class="step">
				<button type="button" class="g-btn is-small is-sky" disabled={!!busy || !found.line.target} on:click={scout} data-halo-repair-scout>先侦察一下</button>
				{#if heard}<span class:bad={well === false} role="status">{heard}</span>{:else}<small>真发一句很短的话，看它通不通</small>{/if}
			</div>
			<p class="ask">挑一件武器</p>
			<div class="arms">
				<button type="button" aria-pressed={chosen?.act === 'switch'} disabled={!!busy} on:click={readModels} data-halo-repair-switch><b>换型号</b><small>{chosen?.act === 'switch' ? `换成 ${chosen.to}` : '同一条线路，换一个同系列的'}</small></button>
				<button type="button" aria-pressed={chosen?.act === 'back'} disabled={!!busy || !canMoveBack(found)} on:click={() => { if (found) chosen = planBack(found); models = []; play('snap'); }} data-halo-repair-back><b>往后排</b><small>{canMoveBack(found) ? '先试别的线路，它垫底' : found.lines.length > 1 ? '已经在最后了' : '没有别的线路可以顶上'}</small></button>
				<button type="button" aria-pressed={!chosen} disabled={!!busy} on:click={() => { chosen = null; models = []; play('snap'); }}><b>先看着</b><small>只打一场，线路不动</small></button>
			</div>
			{#if models.length}
				<div class="models">{#each models.slice(0, 24) as name (name)}<button type="button" aria-pressed={chosen?.act === 'switch' && chosen.to === name} on:click={() => { if (found) chosen = planSwitch(found, name); play('tap'); }}>{name}</button>{/each}</div>
			{/if}
		{/if}
	{/if}

	{#if busy}<p role="status"><small>{busy}</small></p>{/if}
	{#if trouble}<p class="bad" role="alert">{trouble}</p>{/if}

	<div class="g-acts">
		{#if done}
			<button type="button" class="g-btn is-gold" on:click={() => dispatch('close')}>好</button>
			{#if !undone}<button type="button" class="g-btn is-small" disabled={!!busy} on:click={putBack} data-halo-repair-undo>改回去</button>{/if}
		{:else if confirming}
			<button type="button" class="g-btn is-gold" disabled={!!busy} on:click={mend} data-halo-repair-sure>确定改</button>
			<button type="button" class="g-btn" disabled={!!busy} on:click={() => dispatch('close')}>先不改</button>
		{:else if why || (looked && (!found || found.line.reason)) || (trouble && !found)}
			<button type="button" class="g-btn is-small" on:click={settings}>去设置看线路</button>
			{#if !beaten}<button type="button" class="g-btn is-coral" on:click={() => dispatch('fight', null)}>只打一场</button>{/if}
			<button type="button" class="g-btn" on:click={() => dispatch('close')}>好</button>
		{:else if found}
			{#if beaten}<button type="button" class="g-btn is-gold" disabled={!chosen || !!busy} on:click={() => { confirming = true; play('tap'); }} data-halo-repair-go>动手修</button>
			{:else}<button type="button" class="g-btn is-coral" disabled={!!busy} on:click={() => dispatch('fight', chosen)} data-halo-repair-fight>{chosen ? '带上它去讨伐' : '去讨伐'}</button>{/if}
			<button type="button" class="g-btn" on:click={() => dispatch('close')}>先不管</button>
		{:else}
			<button type="button" class="g-btn" on:click={() => dispatch('close')}>先不管</button>
		{/if}
	</div>
</div></div>

<style>
	.repair {
		text-align: left;
	}
	.head {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.head img {
		flex: none;
		width: 56px;
	}
	.repair h3 {
		margin: 0;
		font-size: 18px;
	}
	.repair p {
		overflow-wrap: anywhere;
	}
	.line b,
	.line small {
		display: block;
	}
	.step {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		margin: 8px 0;
	}
	.repair .ask {
		margin-top: 10px;
		font-weight: 800;
	}
	.arms {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;
	}
	.arms button,
	.models button {
		min-width: 0;
		padding: 8px;
		border: 2px solid var(--ink);
		border-radius: 13px;
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		text-align: left;
		overflow-wrap: anywhere;
		cursor: pointer;
	}
	.arms button:disabled {
		opacity: 0.5;
	}
	.arms b,
	.arms small {
		display: block;
	}
	.arms button[aria-pressed='true'],
	.models button[aria-pressed='true'] {
		background: #ffe9a8;
	}
	.models {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		max-height: 150px;
		margin-top: 8px;
		overflow: auto;
	}
	.models button {
		padding: 5px 10px;
		font-size: 12.5px;
	}
	.repair .sure {
		padding: 9px 11px;
		border-radius: 12px;
		background: #ffe9a8;
		font-weight: 700;
	}
	.bad {
		color: #b3261e;
		font-weight: 700;
	}
	.gain {
		display: flex;
		align-items: center;
		gap: 5px;
		font-weight: 800;
	}
	.gain img {
		width: 22px;
	}
	@media (max-width: 420px) {
		.arms {
			grid-template-columns: 1fr;
		}
	}
</style>
