<script lang="ts">
	import type { Writable } from 'svelte/store';
	import { getContext, onMount } from 'svelte';
	import { getSmartSearchUsage, type SmartSearchUsage } from '$lib/apis/retrieval';
	import { translateWithDefault } from '$lib/i18n';

	const i18n: Writable<any> = getContext('i18n');
	const tr = (key: string, defaultValue: string) =>
		translateWithDefault($i18n, key, defaultValue);

	const PROVIDER_NAMES: Record<string, string> = {
		direct: '本机直抓',
		cache: '缓存',
		tavily: 'Tavily',
		firecrawl: 'Firecrawl',
		jina: 'Jina',
		baidu: '百度搜索',
		'baidu-ai': '百度 AI 搜索',
		zhihu: '知乎全网搜索',
		'baidu-trending': '百度热搜',
		langsearch: 'LangSearch',
		zhipu: '智谱',
		'zhipu-mcp': '智谱 MCP',
		'zhipu-mcp-reader': '智谱 MCP 读页',
		exa: 'Exa',
		gemini: 'Gemini（谷歌）',
		context7: 'Context7',
		anysearch: 'AnySearch',
		'xai-responses': '主搜索（模型）'
	};
	// Sources that cost nothing per call.
	const FREE_PROVIDERS = new Set(['direct', 'cache', 'langsearch', 'jina']);
	const ORIGIN_NAMES: Record<string, string> = {
		halowebui: 'HaloWebUI',
		hermes: 'Hermes',
		answer: '精答',
		discuss: '讨论台',
		studio: '工作台',
		haloclaw: '消息网关',
		runner: '终端任务',
		cli: '手动'
	};
	const TIER_NAMES: Record<string, string> = {
		quick: '极速',
		standard: '标准',
		deep: '深度',
		research: '研究',
		report: '深度研究'
	};
	const WEAK_NAMES: Record<string, string> = {
		'mostly failing': '多数失败',
		slow: '太慢',
		'its pages can rarely be read': '搜到的网页多数读不了'
	};

	let usage: SmartSearchUsage | null = null;
	let loading = false;
	let error = '';

	const load = async (live = false) => {
		loading = true;
		error = '';
		try {
			usage = await getSmartSearchUsage(localStorage.token, live);
		} catch (err) {
			error = typeof err === 'string' ? err : tr('读取用量失败', 'Could not read usage');
		} finally {
			loading = false;
		}
	};

	$: rows = usage
		? Object.entries(usage.providers)
				.filter(([, entry]) => entry.today || entry.month || entry.window)
				.sort(([, a], [, b]) => (b.window?.calls ?? 0) - (a.window?.calls ?? 0))
		: [];
	$: allowances = usage
		? Object.entries(usage.providers).filter(([, entry]) => entry.free_allowance)
		: [];
	$: freeReads = usage?.free_page_reads ?? {};
	$: freePages = (freeReads.direct ?? 0) + (freeReads.cache ?? 0);
	$: origins = Object.entries(usage?.origins ?? {}).sort(([, a], [, b]) => b - a);

	$: questions = usage?.questions ?? {};
	$: questionRows = questions.total
		? [
				{ key: 'total', name: tr('全部', 'All'), stats: questions.total },
				...Object.entries(questions.origins ?? {})
					.sort(([, a], [, b]) => b.questions - a.questions)
					.map(([origin, stats]) => ({
						key: `origin-${origin}`,
						name: originName(origin),
						stats
					})),
				...Object.keys(TIER_NAMES)
					.filter((tier) => questions.tiers?.[tier])
					.map((tier) => ({
						key: `tier-${tier}`,
						name: `${TIER_NAMES[tier]}${tr('档', '')}`,
						stats: questions.tiers![tier]
					}))
			]
		: [];
	$: weakProviders = Object.entries(usage?.scores ?? {}).filter(([, entry]) => entry.weak);

	// In the per-question table HaloWebUI's other callers have rows of their own.
	const originName = (origin: string): string =>
		origin === 'halowebui' ? tr('普通对话', 'Chat') : (ORIGIN_NAMES[origin] ?? origin);
	const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;
	const hostOf = (url: string): string => {
		try {
			return new URL(url).hostname.replace(/^www\./, '');
		} catch {
			return url;
		}
	};
	const clock = (at: number): string =>
		new Date(at * 1000).toLocaleString('zh-CN', {
			month: 'numeric',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});

	const allowanceUsed = (provider: string, used: number): string => {
		const live = usage?.live?.[provider];
		if (live && typeof live.used === 'number' && typeof live.limit === 'number') {
			return `${live.used} / ${live.limit}（${tr('服务商实时', 'live')}）`;
		}
		return `${tr('本机记账约', 'about')} ${Math.round(used * 10) / 10}`;
	};

	onMount(() => load(false));
</script>

<div class="space-y-2 rounded-xl border border-gray-100 p-3 dark:border-gray-800">
	<div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
		<div class="text-xs font-medium text-gray-600 dark:text-gray-300">
			{tr('Smart Search 用量', 'Smart Search usage')}
			{#if usage?.today}
				<span class="font-normal text-gray-400">· {tr('今天', 'today')} {usage.today}（{tr('北京时间', 'Beijing time')}）</span>
			{/if}
		</div>
		<button
			type="button"
			class="shrink-0 text-xs text-gray-500 underline-offset-2 hover:underline disabled:opacity-50 dark:text-gray-400"
			disabled={loading}
			on:click={() => load(true)}
		>
			{loading ? tr('读取中…', 'Loading…') : tr('查服务商剩余额度', 'Check remaining credits')}
		</button>
	</div>

	{#if error}
		<div class="text-xs text-red-600 dark:text-red-500">{error}</div>
	{:else if usage && !usage.available}
		<div class="text-xs text-gray-500">{tr('用量账本不可写，暂时没有记录。', 'The usage ledger is not writable yet.')}</div>
	{:else if usage && rows.length === 0}
		<div class="text-xs text-gray-500">{tr('还没有搜索记录。', 'No searches recorded yet.')}</div>
	{:else if rows.length > 0}
		<div class="overflow-x-auto">
			<table class="w-full text-xs tabular-nums" data-halo-table="compact">
				<thead class="whitespace-nowrap text-gray-400">
					<tr>
						<th class="py-1 pr-2 text-left font-normal">{tr('来源', 'Source')}</th>
						<th class="px-1.5 py-1 text-right font-normal">{tr('今天', 'Today')}</th>
						<th class="px-1.5 py-1 text-right font-normal">{tr('本月', 'Month')}</th>
						<th class="hidden px-1.5 py-1 text-right font-normal sm:table-cell">{tr('7天出错', 'Errors 7d')}</th>
						<th class="hidden py-1 pl-1.5 text-right font-normal sm:table-cell">{tr('平均耗时', 'Avg')}</th>
					</tr>
				</thead>
				<tbody class="text-gray-600 dark:text-gray-300">
					{#each rows as [provider, entry] (provider)}
						<tr>
							<td class="py-0.5 pr-2">
								<div class="whitespace-nowrap">{PROVIDER_NAMES[provider] ?? provider}</div>
								{#if FREE_PROVIDERS.has(provider)}
									<div class="text-2xs leading-tight text-gray-500">{tr('免费', 'free')}</div>
								{:else if entry.paid_unit}
									<div class="text-2xs leading-tight text-gray-500">{entry.paid_unit}</div>
								{/if}
							</td>
							<td class="whitespace-nowrap px-1.5 py-0.5 text-right">{entry.today?.calls ?? 0}</td>
							<td class="whitespace-nowrap px-1.5 py-0.5 text-right">{entry.month?.calls ?? 0}</td>
							<td class="hidden whitespace-nowrap px-1.5 py-0.5 text-right sm:table-cell">
								{entry.window?.errors ?? 0}
							</td>
							<td class="hidden whitespace-nowrap py-0.5 pl-1.5 text-right sm:table-cell">
								{entry.window?.avg_ms ? `${(entry.window.avg_ms / 1000).toFixed(1)}s` : '—'}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}

	{#if allowances.length > 0}
		<div class="space-y-0.5 text-xs text-gray-500 dark:text-gray-400">
			{#each allowances as [provider, entry] (provider)}
				{#if entry.free_allowance}
					<div>
						{PROVIDER_NAMES[provider] ?? provider}：{entry.free_allowance.period === 'day'
							? tr('每天', 'per day')
							: tr('每月', 'per month')}
						{tr('免费', 'free')}
						{entry.free_allowance.allowance}，{tr('已用', 'used')}
						{allowanceUsed(provider, entry.free_allowance.used_here)}{#if entry.free_allowance.runs_out}，<span
								class="text-amber-600 dark:text-amber-400"
								>{tr('照这个速度用到', 'runs out on')} {entry.free_allowance.runs_out}</span
							>{/if}
					</div>
				{/if}
			{/each}
		</div>
	{/if}

	{#if usage && Object.keys(usage.exhausted ?? {}).length > 0}
		<div class="text-xs text-amber-600 dark:text-amber-400">
			{tr('额度用完、今天先跳过：', 'Out of quota, skipped today: ')}
			{Object.keys(usage.exhausted)
				.map((provider) => PROVIDER_NAMES[provider] ?? provider)
				.join('、')}
		</div>
	{/if}

	{#if weakProviders.length > 0}
		<div class="text-xs text-amber-600 dark:text-amber-400">
			{tr('最近表现差、已排到后面：', 'Doing badly lately, tried last: ')}
			{weakProviders
				.map(
					([provider, entry]) =>
						`${PROVIDER_NAMES[provider] ?? provider}（${WEAK_NAMES[entry.weak ?? ''] ?? entry.weak}）`
				)
				.join('、')}
		</div>
	{/if}

	{#if questionRows.length > 0}
		<div class="border-t border-gray-100 pt-2 dark:border-gray-800">
			<div class="text-xs font-medium text-gray-600 dark:text-gray-300">
				{tr('按问题统计', 'By question')}
				<span class="font-normal text-gray-400">
					· {tr('近 7 天', '7 days')}{#if questions.total?.calls_per_question !== undefined}，{tr(
							'每个问题平均调用搜索服务',
							'provider calls per question'
						)}
						{questions.total.calls_per_question}
						{tr('次', '')}{/if}
				</span>
			</div>
			<div class="overflow-x-auto">
				<table class="w-full text-xs tabular-nums" data-halo-table="compact">
					<thead class="whitespace-nowrap text-gray-400">
						<tr>
							<th class="py-1 pr-2 text-left font-normal">{tr('入口 / 档位', 'Caller / tier')}</th>
							<th class="px-1.5 py-1 text-right font-normal">{tr('问题', 'Questions')}</th>
							<th class="px-1.5 py-1 text-right font-normal">{tr('平均', 'Avg')}</th>
							<th class="px-1.5 py-1 text-right font-normal">{tr('最慢一成', 'P90')}</th>
							<th class="hidden px-1.5 py-1 text-right font-normal sm:table-cell"
								>{tr('找网页 / 读网页', 'Find / read')}</th
							>
							<th class="px-1.5 py-1 text-right font-normal">{tr('页数', 'Pages')}</th>
							<th class="hidden py-1 pl-1.5 text-right font-normal sm:table-cell"
								>{tr('没读够', 'Short')}</th
							>
						</tr>
					</thead>
					<tbody class="text-gray-600 dark:text-gray-300">
						{#each questionRows as { key, name, stats } (key)}
							<tr>
								<td class="whitespace-nowrap py-0.5 pr-2">{name}</td>
								<td class="px-1.5 py-0.5 text-right">{stats.questions}</td>
								<td class="px-1.5 py-0.5 text-right">{seconds(stats.avg_ms)}</td>
								<td class="px-1.5 py-0.5 text-right">{seconds(stats.p90_ms)}</td>
								<td class="hidden whitespace-nowrap px-1.5 py-0.5 text-right sm:table-cell"
									>{seconds(stats.discovery_ms)} / {seconds(stats.fetch_ms)}</td
								>
								<td class="px-1.5 py-0.5 text-right">{stats.avg_pages}</td>
								<td class="hidden py-0.5 pl-1.5 text-right sm:table-cell">{stats.cut}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			{#if (questions.recent ?? []).length > 0}
				<details class="mt-1 text-xs text-gray-600 dark:text-gray-300">
					<summary class="cursor-pointer select-none py-1 text-gray-500 dark:text-gray-400">
						{tr('最近的问题用了哪些来源', 'Sources behind the last questions')}
					</summary>
					<ul class="space-y-2 pt-1">
						{#each questions.recent ?? [] as entry (`${entry.at}-${entry.queries[0]}`)}
							<li class="min-w-0">
								<div class="break-words">{entry.queries.join('；')}</div>
								<div class="text-2xs text-gray-500">
									{clock(entry.at)} · {originName(entry.origin)}{entry.tier
										? ` · ${TIER_NAMES[entry.tier] ?? entry.tier}`
										: ''} · {seconds(entry.elapsed_ms)} · {entry.pages}
									{tr('页', 'pages')}{entry.cut === 'deadline'
										? ` · ${tr('到时间截止', 'stopped at the deadline')}`
										: ''}{entry.providers.length
										? ` · ${entry.providers.map((name) => PROVIDER_NAMES[name] ?? name).join('、')}`
										: ''}
								</div>
								<div class="flex flex-wrap gap-x-2 text-2xs">
									{#each entry.sources as url (url)}
										<a
											href={url}
											target="_blank"
											rel="noopener noreferrer"
											class="max-w-full truncate text-gray-500 underline-offset-2 hover:underline dark:text-gray-400"
											title={url}>{hostOf(url)}</a
										>
									{/each}
								</div>
							</li>
						{/each}
					</ul>
				</details>
			{/if}
		</div>
	{/if}

	{#if freePages > 0 || origins.length > 0}
		<div class="text-xs text-gray-500">
			{#if freePages > 0}
				{tr('近 7 天免费读到网页', 'Pages read for free (7d)')}
				{freePages}
				{tr('页', '')}{#if usage?.cache_hit_rate !== undefined}（{tr('缓存命中', 'cache hits')}
					{Math.round(usage.cache_hit_rate * 100)}%）{/if}
			{/if}
			{#if origins.length > 0}
				<!-- calls per caller, not pages: say so, or "Hermes 78" reads as 78 pages -->
				{freePages > 0 ? '·' : ''}
				{tr('近 7 天调用次数', 'Calls (7d)')}：{origins
					.map(([origin, count]) => `${ORIGIN_NAMES[origin] ?? origin} ${count}`)
					.join('，')}
			{/if}
		</div>
	{/if}
</div>
