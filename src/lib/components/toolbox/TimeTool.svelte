<script lang="ts">
	/** 日期时间: days between dates, dates ahead, timestamps and time zones, cron. */
	import { onDestroy } from 'svelte';
	import {
		MAX_SPAN,
		ZONES,
		addTo,
		between,
		clockText,
		cronRuns,
		dayLabel,
		dayText,
		fromNow,
		holidayOn,
		isWorkday,
		nextHoliday,
		parseDay,
		parseMoment,
		today,
		unknownYears,
		type Unit
	} from '$lib/utils/toolbox/dates';
	import { cronText } from '$lib/utils/schedule-text';
	import Seg from './Seg.svelte';
	import { copyText } from './shared';

	let mode: 'between' | 'add' | 'stamp' | 'cron' = 'between';
	const now0 = today();

	let from = dayText(now0);
	let to = dayText(nextHoliday(now0 + 86400000)?.from ?? now0 + 30 * 86400000);
	$: a = parseDay(from);
	$: b = parseDay(to);
	$: tooFar = a !== null && b !== null && Math.abs(a - b) > MAX_SPAN;
	$: span = a !== null && b !== null && !tooFar ? between(a, b) : null;
	$: length = span
		? [
				[span.years, '年'],
				[span.months, '个月'],
				[span.rem, '天']
			]
				.filter(([n]) => n)
				.map(([n, unit]) => `${n} ${unit}`)
				.join(' ')
		: '';

	let base = dayText(now0);
	let count: number | null = 30;
	let unit: Unit = 'day';
	$: start = parseDay(base);
	$: step = Math.trunc(Number(count) || 0);
	$: landed = start !== null && Math.abs(step) <= 20000 ? addTo(start, step, unit) : null;
	$: missing =
		mode === 'between' && a !== null && b !== null && !tooFar
			? unknownYears(a, b)
			: mode === 'add' && start !== null && landed !== null
				? unknownYears(start, landed)
				: [];
	const about = (day: number) => {
		const holiday = holidayOn(day);
		return holiday ? `${holiday.name}放假` : isWorkday(day) ? '要上班' : '周末';
	};

	const holiday = nextHoliday(now0);

	let now = Date.now();
	const clock = setInterval(() => (now = Date.now()), 1000);
	onDestroy(() => clearInterval(clock));
	let written = '';
	let zone = 'Asia/Shanghai';
	$: moment = written.trim() ? parseMoment(written, zone) : now;

	let cron = '0 9 * * 1-5';
	let cronZone = 'Asia/Shanghai';
	const plan = (text: string, where: string) => {
		try {
			return { runs: cronRuns(text, where, Date.now()), error: '' };
		} catch (e) {
			return { runs: [] as number[], error: (e as Error).message };
		}
	};
	$: planned = plan(cron, cronZone);
	const zoneOptions = ZONES.slice(0, 3).map((z) => ({ value: z.id, label: z.label }));
</script>

<div class="lk-page">
	<div class="tb-cols">
		<section class="workspace-section lk-sheet" aria-label="要算什么">
			<Seg
				label="要算什么"
				bind:value={mode}
				options={[
					{ value: 'between', label: '相差几天' },
					{ value: 'add', label: '往后推' },
					{ value: 'stamp', label: '时间戳' },
					{ value: 'cron', label: 'Cron' }
				]}
			/>
			{#if mode === 'between'}
				<div class="tb-options">
					<div class="tb-option is-grow">
						<label for="tb-a">从</label>
						<input id="tb-a" class="workspace-field" type="date" bind:value={from} />
					</div>
					<div class="tb-option is-grow">
						<label for="tb-b">到</label>
						<input id="tb-b" class="workspace-field" type="date" bind:value={to} />
					</div>
				</div>
				{#if holiday}
					<p class="lk-note">
						{holiday.from > now0
							? `下一个假期是${holiday.name}，还有 ${(holiday.from - now0) / 86400000} 天，放 ${holiday.days} 天。`
							: `${holiday.name}假期，还剩 ${(holiday.to - now0) / 86400000 + 1} 天。`}
					</p>
				{/if}
			{:else if mode === 'add'}
				<div class="tb-options">
					<div class="tb-option is-grow">
						<label for="tb-base">从</label>
						<input id="tb-base" class="workspace-field" type="date" bind:value={base} />
					</div>
					<div class="tb-option">
						<label for="tb-count">推多少</label>
						<input id="tb-count" class="workspace-field tb-num" type="number" bind:value={count} />
					</div>
					<div class="tb-option">
						<span>单位</span>
						<Seg
							label="单位"
							bind:value={unit}
							options={[
								{ value: 'day', label: '天' },
								{ value: 'work', label: '工作日' },
								{ value: 'week', label: '周' },
								{ value: 'month', label: '月' },
								{ value: 'year', label: '年' }
							]}
						/>
					</div>
				</div>
				<p class="lk-note">写负数就是往前推。</p>
			{:else if mode === 'stamp'}
				<div class="tb-options">
					<div class="tb-option is-wide">
						<label for="tb-moment">时间戳或时间</label>
						<input
							id="tb-moment"
							class="workspace-field tb-mono"
							placeholder="不填就是现在"
							autocomplete="off"
							bind:value={written}
						/>
					</div>
					<div class="tb-option">
						<span>没写时区时，按哪里的时间算</span>
						<Seg label="按哪里的时间算" bind:value={zone} options={zoneOptions} />
					</div>
				</div>
				<p class="lk-note">
					认得 1798675200、毫秒时间戳、2026-12-31 08:00 和 2026-12-31T00:00:00Z。
				</p>
			{:else}
				<div class="tb-options">
					<div class="tb-option is-wide">
						<label for="tb-cron">Cron 表达式</label>
						<input
							id="tb-cron"
							class="workspace-field tb-mono"
							autocomplete="off"
							spellcheck="false"
							bind:value={cron}
						/>
						<div class="tb-chips">
							{#each ['*/10 * * * *', '30 7 * * *', '0 9 * * 1-5', '0 3 1 * *'] as example}
								<button
									type="button"
									class="workspace-chip"
									aria-pressed={cron === example}
									on:click={() => (cron = example)}>{cronText(example)}</button
								>
							{/each}
						</div>
					</div>
					<div class="tb-option">
						<span>服务器在哪个时区</span>
						<Seg label="服务器时区" bind:value={cronZone} options={zoneOptions} />
					</div>
				</div>
				<p class="lk-note">五段依次是：分、时、日、月、星期。</p>
			{/if}
		</section>

		<section class="workspace-section lk-sheet" aria-label="结果" data-tool-time>
			{#if mode === 'between'}
				{#if span}
					<p class="lk-count">{span.days} 天</p>
					<dl class="tb-facts">
						{#if span.days > 30}
							<div class="tb-fact">
								<dt>也就是</dt>
								<dd>{length}</dd>
							</div>
						{/if}
						{#if span.days >= 7}
							<div class="tb-fact">
								<dt>按周算</dt>
								<dd>
									{Math.floor(span.days / 7)} 周{span.days % 7 ? `零 ${span.days % 7} 天` : ''}
								</dd>
							</div>
						{/if}
						<div class="tb-fact">
							<dt>首尾都算上</dt>
							<dd>{span.days + 1} 天</dd>
						</div>
						<div class="tb-fact">
							<dt>其中要上班</dt>
							<dd>{span.work} 天</dd>
						</div>
						<div class="tb-fact">
							<dt>其中休息</dt>
							<dd>{span.rest} 天</dd>
						</div>
					</dl>
				{:else}
					<p class="lk-note" role="status">{tooFar ? '最多算 200 年' : '选好两个日期'}</p>
				{/if}
			{:else if mode === 'add'}
				{#if landed !== null}
					<p class="lk-count">{dayLabel(landed)}</p>
					<dl class="tb-facts">
						<div class="tb-fact">
							<dt>这天</dt>
							<dd>{about(landed)}</dd>
						</div>
						<div class="tb-fact">
							<dt>距离今天</dt>
							<dd>
								{landed === now0
									? '就是今天'
									: `${Math.abs(landed - now0) / 86400000} 天${landed > now0 ? '后' : '前'}`}
							</dd>
						</div>
					</dl>
				{:else}
					<p class="lk-note" role="status">
						{start === null ? '选好开始的日期' : '数字太大了，最多 20000'}
					</p>
				{/if}
			{:else if mode === 'stamp'}
				{#if moment !== null}
					<dl class="tb-facts">
						{#each [{ label: '时间戳（秒）', value: String(Math.floor(moment / 1000)) }, { label: '时间戳（毫秒）', value: String(moment) }, ...ZONES.map( (z) => ({ label: z.label, value: clockText(moment ?? 0, z.id) }) ), { label: 'ISO', value: new Date(moment).toISOString() }] as row (row.label)}
							<div class="tb-fact">
								<dt>{row.label}</dt>
								<dd>
									<button
										type="button"
										class="tb-mono"
										title="点一下复制"
										on:click={() => copyText(row.value.replace(/ 周.$/, ''))}>{row.value}</button
									>
								</dd>
							</div>
						{/each}
						<div class="tb-fact">
							<dt>距离现在</dt>
							<dd>{fromNow(moment, now)}</dd>
						</div>
					</dl>
				{:else}
					<p class="tb-error" role="status">看不懂这个时间，请照输入框下面的例子写。</p>
				{/if}
			{:else if planned.error}
				<p class="tb-error" role="status">{planned.error}</p>
			{:else if !planned.runs.length}
				<p class="tb-error" role="status">这个时间永远不会到，比如 2 月 31 日。</p>
			{:else}
				{#if cronText(cron)}<p class="lk-title">{cronText(cron)}</p>{/if}
				<dl class="tb-facts">
					{#each planned.runs as run, i}
						<div class="tb-fact">
							<dt>{i ? `第 ${i + 1} 次` : '下一次'}</dt>
							<dd>
								{clockText(run, cronZone).replace(/:\d\d (周.)$/, ' $1')}
								{#if cronZone !== 'Asia/Shanghai'}
									<br /><span class="lk-note"
										>北京 {clockText(run, 'Asia/Shanghai').replace(/:\d\d (周.)$/, ' $1')}</span
									>
								{/if}
							</dd>
						</div>
					{/each}
				</dl>
			{/if}
			{#if missing.length && (mode === 'between' || mode === 'add')}
				<p class="lk-note">没有 {missing.join('、')} 年的放假安排，这部分只按周末算。</p>
			{/if}
		</section>
	</div>
</div>
