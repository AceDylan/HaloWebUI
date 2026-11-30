<script lang="ts">
	import { onMount } from 'svelte';
	import { targetAutoRoute, MODE_LABEL, type AutoMode, type AutoRoute } from '$lib/apis/auto';
	/**
	 * On a 精答 / 讨论 / 协作 page that 自动分流 chose: why it was chosen, and the way back — to the
	 * chat it came from (its result goes back there), else to its record on the 自动分流 page.
	 */
	export let mode: AutoMode;
	export let targetId: string;
	let row: AutoRoute | null = null;
	onMount(() => {
		targetAutoRoute(localStorage.token, mode, targetId)
			.then((r) => (row = r))
			.catch(() => {});
	});
	$: back = row?.origin_chat_id
		? { href: `/c/${row.origin_chat_id}`, label: '回到原对话' }
		: row
			? { href: `/auto?request=${encodeURIComponent(row.id)}`, label: '分流记录' }
			: null;
</script>

{#if row}
	<!-- wide: label · reason · link on one line; narrow (a phone, a split screen): the reason
	     drops under the label and the link under it, on the right, instead of three thin columns -->
	<aside
		class="mb-3 flex flex-wrap items-start gap-x-3 gap-y-1.5 rounded-xl border border-teal-500/20 bg-teal-500/5 px-4 py-2.5 text-sm"
		data-auto-notice
	>
		<span
			class="mt-0.5 shrink-0 rounded-full bg-teal-500/10 px-2 py-0.5 text-[11px] font-medium text-teal-700 dark:text-teal-300"
			>{row.degraded ? '临时改用' : '自动 →'}
			{MODE_LABEL[mode]}{row.read_only ? '（只读）' : ''}</span
		>
		<p class="min-w-0 flex-1 basis-[15rem] text-xs leading-5 text-gray-600 dark:text-gray-300">
			{row.reason || '按问题选择了这种处理方式'}
		</p>
		{#if back}<a
				class="ml-auto shrink-0 text-xs font-medium text-teal-700 hover:underline dark:text-teal-300"
				href={back.href}
				data-auto-notice-back>{back.label} →</a
			>{/if}
	</aside>
{/if}
