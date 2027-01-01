<script lang="ts">
	// What one can do about a runner that is still working. 补充 / 马上改 / 换人 only fill the input:
	// nothing happens to the run until the message is sent.
	import { DropdownMenu } from 'bits-ui';
	import { onDestroy } from 'svelte';
	import Dropdown from '$lib/components/common/Dropdown.svelte';
	import type { HermesBackgroundRun } from '$lib/apis/hermes';
	import { artUrl } from '$lib/components/orbit/art';
	import { runnerSideChat } from '$lib/stores';
	import { hermesHandoffRunners, hermesHandoffText } from '$lib/utils/hermes';
	import { backgroundRunnerLabel as runnerLabel, createRunStopper } from '$lib/utils/runner-stop';
	import { flyAndScale } from '$lib/utils/transitions';
	import { askRunner, composeCommand } from './runner-actions';

	export let run: HermesBackgroundRun;
	/** the buttons of the fight over it (orbit/Battle.svelte), else the strip's own */
	export let game = false;

	// First press arms the button ("确认停止"), a second one within 5 s stops it.
	let armed: string | null = null;
	let stopping: string | null = null;
	const stopper = createRunStopper((state) => ({ armed, stopping } = state));
	onDestroy(() => stopper.dispose());

	let choosing = false;
	$: name = runnerLabel(run.agent);
	$: look = game
		? 'b-btn'
		: 'halo-runner__stop shrink-0 rounded-full px-3 py-1 text-xs font-medium transition max-sm:px-3.5 max-sm:py-2';
</script>

<button
	type="button"
	class={look}
	data-halo-background-runner-ask={run.run_id}
	title="在旁边问这个任务的事，不影响它执行"
	aria-label={`旁聊 ${name} 的任务，不影响执行`}
	aria-expanded={$runnerSideChat?.run_id === run.run_id}
	on:click={() => askRunner(run)}
>
	{#if game}<img src={artUrl('icon-mic')} alt="" />{/if}旁聊
</button>
<button
	type="button"
	class={look}
	data-halo-background-runner-add={run.run_id}
	title="补充要求，这一轮跑完自动接着做，不用停"
	aria-label={`给 ${name} 补充要求`}
	on:click={() => composeCommand(`/${run.agent} 补充`)}
>
	{#if game}<img src={artUrl('icon-crate')} alt="" />{/if}补充
</button>
<button
	type="button"
	class={look}
	data-halo-background-runner-redirect={run.run_id}
	title="马上改方向：停下这一轮，在同一个会话里按新要求接着做，已经做过的不丢"
	aria-label={`让 ${name} 马上按新要求改`}
	on:click={() => composeCommand(`/${run.agent} 改`)}
>
	{#if game}<img src={artUrl('icon-turn')} alt="" />{/if}马上改
</button>
<Dropdown bind:show={choosing} side="top" align="end">
	<button
		type="button"
		class={look}
		data-halo-background-runner-handoff={run.run_id}
		title="换一个 runner 接着做：带上你的原话、已有的结果和日志"
		aria-label={`换人接手 ${name} 的任务`}
		aria-haspopup="menu"
		aria-expanded={choosing}
	>
		{#if game}<img src={artUrl('icon-mix')} alt="" />换人{:else}换人<span class="max-sm:hidden">接手</span>{/if}
	</button>

	<div slot="content">
		<DropdownMenu.Content
			class="z-50 w-56 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-gray-300/30 bg-white px-1.5 py-1.5 shadow-lg dark:border-gray-700/50 dark:bg-gray-850 dark:text-white"
			sideOffset={8}
			side="top"
			align="end"
			transition={flyAndScale}
		>
			<div class="px-3 pt-1.5 pb-1 text-2xs text-gray-500 dark:text-gray-400">
				选好后填进输入框，发送才会停下 {name} 并换人
			</div>
			{#each hermesHandoffRunners(run.agent) as runner (runner)}
				<DropdownMenu.Item
					class="flex min-h-10 cursor-pointer items-center rounded-xl px-3 py-2 text-sm hover:bg-gray-50 data-[highlighted]:bg-gray-50 dark:hover:bg-gray-800 dark:data-[highlighted]:bg-gray-800"
					on:click={() => {
						choosing = false;
						composeCommand(hermesHandoffText(runner, run.run_id));
					}}
				>
					<span data-halo-background-runner-handoff-to={runner}>{runnerLabel(runner)}</span>
				</DropdownMenu.Item>
			{/each}
		</DropdownMenu.Content>
	</div>
</Dropdown>
<button
	type="button"
	class="{look} {game ? 'is-stop' : 'disabled:opacity-60'}"
	class:is-armed={armed === run.run_id}
	disabled={stopping === run.run_id}
	data-halo-background-runner-stop={run.run_id}
	aria-label={armed === run.run_id ? `确认停止 ${name}` : `停止 ${name}`}
	on:click={() => stopper.press(run)}
>
	{#if game}<img src={artUrl('icon-anchor')} alt="" />{/if}{stopping === run.run_id ? '停止中…' : armed === run.run_id ? '确认停止' : '停止'}
</button>

<style>
	/* The Fold's outer screen: all five in one row. */
	@media (max-width: 380px) {
		.halo-runner__stop {
			padding-inline: 0.6rem;
		}
	}
	/* The Fold's inner screen is wider than max-sm and still tapped. */
	@media (hover: none) and (pointer: coarse) {
		.halo-runner__stop {
			min-height: 2.25rem;
		}
	}
</style>
