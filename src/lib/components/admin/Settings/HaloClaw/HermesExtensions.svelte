<script lang="ts">
	// Hermes skills and plugins switched on and off, read only when opened (plugin extensions.py).
	// A skill switch applies on Hermes' next turn; a plugin switch when the gateway restarts (the
	// 「重启」 button above). The plugins carrying HaloWebUI and the run / vault guards have no switch.
	import { toast } from 'svelte-sonner';
	import {
		getHermesExtensions,
		switchHermesExtension,
		type HermesExtensions
	} from '$lib/apis/hermes';
	import { filterExtensions } from '$lib/utils/hermes-admin';
	import Switch from '$lib/components/common/Switch.svelte';
	import ChevronDown from '$lib/components/icons/ChevronDown.svelte';

	let open = false;
	let loading = false;
	let data: HermesExtensions | null = null;
	let error = '';
	let tab: 'skills' | 'plugins' = 'skills';
	let query = '';
	let busy: string | null = null;
	// Plugins switched since the page opened: they take effect on the next restart.
	let pendingRestart = new Set<string>();

	$: rows = data ? filterExtensions(tab === 'skills' ? data.skills : data.plugins, query) : [];
	$: offCount = data ? (tab === 'skills' ? data.skills : data.plugins).filter((r) => !r.enabled).length : 0;

	async function load() {
		loading = true;
		error = '';
		try {
			data = await getHermesExtensions(localStorage.token);
		} catch (e) {
			error = typeof e === 'string' && e ? e : '读不到 Hermes 的技能和插件';
		} finally {
			loading = false;
		}
	}

	async function toggle() {
		open = !open;
		if (open && data === null && !loading) await load();
	}

	async function onSwitch(kind: 'skills' | 'plugins', name: string, enabled: boolean) {
		if (busy) return;
		busy = `${kind}:${name}`;
		try {
			data = await switchHermesExtension(localStorage.token, kind, name, enabled);
			if (kind === 'plugins') {
				pendingRestart = new Set(pendingRestart).add(name);
				toast.success(`插件「${name}」已${enabled ? '启用' : '停用'}，重启网关后生效`);
			} else {
				toast.success(`技能「${name}」已${enabled ? '启用' : '停用'}，下一轮对话起生效`);
			}
		} catch (e) {
			toast.error(typeof e === 'string' && e ? e : '没能切换');
			data = { ...(data as HermesExtensions) }; // put the switch back
		} finally {
			busy = null;
		}
	}
</script>

<div class="glass-item px-4 py-3" data-hermes-extensions>
	<button
		type="button"
		class="flex w-full min-w-0 items-center gap-2 text-left text-sm font-medium"
		aria-expanded={open}
		on:click={toggle}
		data-hermes-extensions-toggle
	>
		<span>技能与插件</span>
		{#if data}
			<span class="text-xs font-normal text-gray-500"
				>{data.skills.length} 个技能 · {data.plugins.filter((p) => p.enabled).length} 个插件在用</span
			>
		{/if}
		<span class="flex-1"></span>
		<ChevronDown className="size-4 text-gray-400 transition-transform {open ? 'rotate-180' : ''}" />
	</button>

	{#if open}
		<div class="mt-3 space-y-2">
			{#if loading && !data}
				<div class="py-4 text-center text-sm text-gray-400">读取中…</div>
			{:else if error}
				<div class="flex flex-wrap items-center justify-between gap-2 text-sm text-gray-500" role="alert">
					<span class="min-w-0 break-words">{error}</span>
					<button type="button" class="hr-mini-btn" on:click={load}>重试</button>
				</div>
			{:else if data}
				<div class="flex flex-wrap items-center gap-2">
					<div class="halo-seg halo-seg-tabs inline-flex" role="group" aria-label="技能或插件">
						<button
							aria-pressed={tab === 'skills'}
							data-active={tab === 'skills' ? '' : undefined}
							on:click={() => (tab = 'skills')}>技能</button
						>
						<button
							aria-pressed={tab === 'plugins'}
							data-active={tab === 'plugins' ? '' : undefined}
							on:click={() => (tab = 'plugins')}>插件</button
						>
					</div>
					<input
						type="search"
						class="workspace-field min-w-0 flex-1 text-xs"
						placeholder="按名称或说明筛选…"
						aria-label="筛选技能或插件"
						bind:value={query}
					/>
				</div>
				<p class="text-xs text-gray-500">
					{#if tab === 'skills'}
						停用的技能 Hermes 不再加载，下一轮对话起生效{offCount ? `；现在停用 ${offCount} 个` : ''}。
					{:else}
						插件改动在 Hermes 网关重启后生效（上方「重启」）；承载 HaloWebUI 和守护任务、笔记库的插件不能在这里关。
					{/if}
				</p>
				{#if rows.length === 0}
					<div class="py-4 text-center text-sm text-gray-400">没有匹配的{tab === 'skills' ? '技能' : '插件'}</div>
				{:else}
					<div class="grid max-h-[60vh] grid-cols-1 gap-2 overflow-y-auto min-[600px]:grid-cols-2">
						{#each rows as row (row.name)}
							{@const switchable = tab === 'skills' || ('switchable' in row && row.switchable)}
							<div
								class="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-[var(--surface-border)] px-3 py-2"
								data-hermes-extension={row.name}
							>
								<div class="min-w-0">
									<div class="truncate text-sm font-medium">{row.name}</div>
									<div class="truncate text-xs text-gray-500" title={row.description}>
										{#if tab === 'skills' && 'category' in row && row.category}{row.category} · {/if}{#if tab === 'plugins' && pendingRestart.has(row.name)}待重启 · {/if}{row.description || '（无说明）'}
									</div>
								</div>
								{#if switchable}
									<Switch
										state={row.enabled}
										disabled={busy !== null}
										ariaLabel={`${row.name}：${row.enabled ? '停用' : '启用'}`}
										on:change={(e) => onSwitch(tab, row.name, e.detail)}
									/>
								{:else}
									<span class="shrink-0 text-xs text-gray-500">常开</span>
								{/if}
							</div>
						{/each}
					</div>
				{/if}
			{/if}
		</div>
	{/if}
</div>
