<script lang="ts">
	// The newest ERROR entries of Hermes' errors.log, read only when opened (no polling). Hermes
	// redacts them; the same message back to back is one row with a count. Opened by itself when
	// the page is reached with #hermes-errors (the 「看报错」 chip on 「Hermes 模型」).
	import { onMount, tick } from 'svelte';
	import { getHermesRecentErrors, type HermesErrorEntry } from '$lib/apis/hermes';
	import { HERMES_ERRORS_ANCHOR as ANCHOR } from '$lib/utils/hermes-admin';
	import ChevronDown from '$lib/components/icons/ChevronDown.svelte';

	let open = false;
	let loading = false;
	let entries: HermesErrorEntry[] | null = null;
	let error = '';
	let el: HTMLElement;

	async function load() {
		loading = true;
		error = '';
		try {
			entries = await getHermesRecentErrors(localStorage.token);
		} catch (e) {
			error = typeof e === 'string' && e ? e : '读不到 Hermes 日志';
		} finally {
			loading = false;
		}
	}

	async function toggle() {
		open = !open;
		if (open && entries === null && !loading) await load();
	}

	onMount(async () => {
		if (window.location.hash !== `#${ANCHOR}`) return;
		open = true;
		await tick();
		el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
		await load();
	});
</script>

<div bind:this={el} id={ANCHOR} class="glass-item scroll-mt-4 px-4 py-3" data-hermes-errors>
	<div class="flex items-center justify-between gap-3">
		<button
			type="button"
			class="flex min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium"
			aria-expanded={open}
			on:click={toggle}
			data-hermes-errors-toggle
		>
			<span>最近报错</span>
			{#if entries?.length}
				<span class="text-xs font-normal text-gray-400">{entries.length} 条</span>
			{/if}
			<ChevronDown
				className="size-4 text-gray-400 transition-transform {open ? 'rotate-180' : ''}"
			/>
		</button>
		{#if open}
			<button
				type="button"
				class="shrink-0 px-3 py-1 text-xs font-medium rounded-full border border-[var(--surface-border-strong)] text-gray-700 hover:bg-gray-50 dark:text-gray-200 dark:hover:bg-white/5 transition disabled:opacity-50"
				disabled={loading}
				on:click={load}
				data-hermes-errors-refresh
			>
				{loading ? '读取中…' : '刷新'}
			</button>
		{/if}
	</div>

	{#if open}
		<div class="mt-3 space-y-2 text-xs">
			{#if error}
				<p class="break-words text-gray-500 dark:text-gray-400" role="alert">
					{error}。网关不在时这里读不到，在服务器上看
					<code>journalctl --user -u hermes-gateway -n 100</code> 或
					<code>~/.hermes/logs/errors.log</code>。
				</p>
			{:else if entries === null}
				<p class="text-gray-400">读取中…</p>
			{:else if !entries.length}
				<p class="text-gray-400" data-hermes-errors-empty>最近没有报错（只看 ERROR 级别）。</p>
			{:else}
				<ol class="space-y-2" data-hermes-errors-list>
					{#each entries as entry, i (i)}
						<li class="min-w-0 border-l-2 pl-3 {entry.level === 'CRITICAL'
								? 'border-red-500'
								: 'border-amber-400'}">
							<div class="flex flex-wrap items-center gap-x-2 text-gray-400">
								<span class="tabular-nums">{entry.at}</span>
								<span class="min-w-0 truncate">{entry.logger}</span>
								{#if entry.count > 1}<span>× {entry.count}</span>{/if}
							</div>
							<div class="break-words text-gray-700 dark:text-gray-200">{entry.message}</div>
							{#if entry.detail}
								<div class="break-words font-mono text-[11px] text-gray-500 dark:text-gray-400">
									{entry.detail}
								</div>
							{/if}
						</li>
					{/each}
				</ol>
				<p class="text-gray-400">
					来自 ~/.hermes/logs/errors.log 的最近 ERROR，已脱敏；更早的或 WARNING 请在服务器上看。
				</p>
			{/if}
		</div>
	{/if}
</div>
