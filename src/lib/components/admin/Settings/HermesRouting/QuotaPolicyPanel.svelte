<script lang="ts">
	// 「额度处理」: what 协作台 does when an account runs out of quota, for every workflow (自由协作,
	// 默认 / 快速 / 深度工作流, the review and repair before a release). Kept apart from each step's
	// 「自动切备用 / 暂停问我」, which stays for a runner that cannot work for another reason. A
	// change here is saved by itself and applies at once, to teams at work too, so it has no part
	// in the page's save bar.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import {
		getHermesQuotaPolicy,
		saveHermesQuotaPolicy,
		type HermesQuotaPolicy,
		type HermesQuotaPolicyResponse
	} from '$lib/apis/hermes';

	export let disabled = false;

	type Key = keyof HermesQuotaPolicy;
	type Row = { key: Key; label: string; hint: string; kind: 'pick' | 'switch' };
	const ROWS: Row[] = [
		{ key: 'exhausted', kind: 'pick', label: '额度耗尽', hint: '5 小时、每日、周额度用完时。启动前、执行中、恢复时间长短都一样' },
		{ key: 'model_exhausted', kind: 'pick', label: '模型专属额度耗尽', hint: '账号还能用，只是当前模型的额度没了' },
		{ key: 'switch_model', kind: 'switch', label: '自动更换模型', hint: '开了以后，Runner 会自己降到别的模型接着做' },
		{ key: 'switch_runner', kind: 'switch', label: '自动更换 Runner', hint: '只管额度受限的情况；关着时备用顺序留给你手动选' },
		{ key: 'resume', kind: 'pick', label: '等待恢复后续跑', hint: '恢复前会先重新检查额度，再接着原来的会话做' },
		{ key: 'recheck_minutes', kind: 'pick', label: '定期检查间隔', hint: '不知道什么时候恢复时，多久看一次' },
		{ key: 'handoff', kind: 'switch', label: '换人交接摘要', hint: '换 Runner 时写好需求、进度、改动和测试结果' }
	];

	let data: HermesQuotaPolicyResponse | null = null;
	let error = '';
	let missing = false;
	let saving: Key | 'reset' | '' = '';

	const load = async () => {
		error = '';
		missing = false;
		try {
			data = await getHermesQuotaPolicy(localStorage.token);
		} catch (e) {
			missing = (e as { status?: number })?.status === 404;
			error = `${(e as Error)?.message ?? e}`;
		}
	};
	const save = async (key: Key | 'reset', change: Partial<HermesQuotaPolicy>) => {
		if (!data || saving) return;
		saving = key;
		try {
			data = await saveHermesQuotaPolicy(localStorage.token, change, data.revision);
			toast.success(key === 'reset' ? '额度处理已恢复默认，立即生效' : '已保存，立即生效');
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
			// changed elsewhere meanwhile: show what is saved now
			await load();
		} finally {
			saving = '';
		}
	};
	$: policy = data?.policy;
	$: changed = !!data && JSON.stringify(data.policy) !== JSON.stringify(data.defaults);
	const isDefault = (d: HermesQuotaPolicyResponse, key: Key) => d.policy[key] === d.defaults[key];

	onMount(load);
</script>

<section class="glass-item hr-card ws-card qp" data-quota-policy data-jump="work-quota">
	<header class="hr-card-head">
		<div class="hr-card-heading">
			<h3 class="hr-card-title">额度处理</h3>
			<p class="hr-card-hint">
				Runner 额度用完时怎么办，对自由协作、三档工作流和发布审查都一样。改了立即生效，不用点保存。
			</p>
		</div>
		{#if changed}
			<button
				type="button"
				class="hr-mini-btn"
				disabled={disabled || !!saving}
				on:click={() => data && save('reset', data.defaults)}
				data-quota-policy-reset>恢复默认</button
			>
		{/if}
	</header>
	{#if policy && data}
		<ul class="qp-rows">
			{#each ROWS as row (row.key)}
				<li class="qp-row" data-quota-policy-row={row.key} data-busy={saving === row.key || undefined}>
					<div class="qp-text">
						<span class="qp-name"
							>{row.label}{#if !isDefault(data, row.key)}<span class="hr-tag">已改</span>{/if}</span
						>
						<span class="qp-hint">{row.hint}</span>
					</div>
					{#if row.kind === 'switch'}
						<button
							type="button"
							class="qp-switch"
							role="switch"
							aria-checked={!!policy[row.key]}
							aria-label={row.label}
							disabled={disabled || !!saving}
							on:click={() => policy && save(row.key, { [row.key]: !policy[row.key] })}
							><span class="qp-knob" aria-hidden="true"></span><span class="qp-on"
								>{policy[row.key] ? '开启' : '关闭'}</span
							></button
						>
					{:else}
						<div class="ws-seg qp-seg" role="radiogroup" aria-label={row.label}>
							{#each data.options[row.key] ?? [] as option (option.value)}
								<button
									type="button"
									class="halo-wb-opt ws-seg-opt"
									role="radio"
									aria-checked={policy[row.key] === option.value}
									disabled={disabled || !!saving}
									data-value={option.value}
									on:click={() =>
										policy && policy[row.key] !== option.value && save(row.key, { [row.key]: option.value })}
									>{option.label}</button
								>
							{/each}
						</div>
					{/if}
				</li>
			{/each}
			{#each data.fixed as row (row.key)}
				<li class="qp-row qp-fixed" data-quota-policy-fixed={row.key}>
					<div class="qp-text">
						<span class="qp-name">{row.label}</span>
						{#if row.hint}<span class="qp-hint">{row.hint}</span>{/if}
					</div>
					<span class="qp-value">{row.value}</span>
				</li>
			{/each}
		</ul>
	{:else if error}
		<p class="qp-error" role="alert">
			{missing ? 'Hermes 上的协作台插件还没更新，更新后这里才能设置。' : `读不到额度处理策略：${error}`}
			<button type="button" class="hr-mini-btn" on:click={load}>重试</button>
		</p>
	{:else}
		<div class="qp-loading" aria-busy="true"></div>
	{/if}
</section>

<style>
	.qp-rows {
		display: flex;
		flex-direction: column;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.qp-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.4rem 1rem;
		padding: 0.6rem 0;
		border-top: 1px solid var(--hr-line, rgb(127 127 127 / 0.18));
	}
	.qp-row:first-child {
		border-top: 0;
	}
	.qp-row[data-busy] {
		opacity: 0.6;
	}
	.qp-text {
		display: flex;
		flex: 1 1 14rem;
		flex-direction: column;
		min-width: 0;
	}
	.qp-name {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		font-size: 0.8125rem;
		font-weight: 600;
	}
	.qp-hint {
		font-size: 0.75rem;
		line-height: 1.5;
		color: var(--hr-ink-3);
	}
	.qp-value {
		font-size: 0.75rem;
		color: var(--hr-ink-2);
	}
	.qp-switch {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 2.25rem;
		font-size: 0.75rem;
	}
	.qp-knob {
		position: relative;
		width: 2.25rem;
		height: 1.25rem;
		border-radius: 999px;
		background: rgb(127 127 127 / 0.35);
		transition: background 0.15s ease;
	}
	.qp-knob::after {
		content: '';
		position: absolute;
		top: 0.15rem;
		left: 0.15rem;
		width: 0.95rem;
		height: 0.95rem;
		border-radius: 999px;
		background: #fff;
		box-shadow: 0 1px 2px rgb(0 0 0 / 0.25);
		transition: transform 0.15s ease;
	}
	.qp-switch[aria-checked='true'] .qp-knob {
		background: rgb(16 150 104);
	}
	.qp-switch[aria-checked='true'] .qp-knob::after {
		transform: translateX(1rem);
	}
	.qp-switch:disabled {
		opacity: 0.55;
	}
	.qp-error {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.8125rem;
	}
	.qp-loading {
		height: 6rem;
		border-radius: 0.6rem;
		background: rgb(127 127 127 / 0.08);
	}
	@media (prefers-reduced-motion: reduce) {
		.qp-knob,
		.qp-knob::after {
			transition: none;
		}
	}
</style>
