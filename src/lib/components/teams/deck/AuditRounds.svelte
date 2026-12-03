<script lang="ts">
	import './deck.css';
	import { runnerLabel } from '../model';
	import EngineMark from './EngineMark.svelte';
	import { runLine, type DeployAudit } from './deck';

	/**
	 * 交付前独立审查: who reviews (and, when it changed, who took over and why), on what, and the
	 * rounds — each one that did not pass was fixed and reviewed again — at a glance. Read off the
	 * deploy record (deployAuditOf); nothing about a round the record does not say.
	 */
	export let audit: DeployAudit;

	type Round = { n: number; state: 'fixed' | 'review' | 'fix' | 'pass' | 'fail' | 'wait' };
	$: total = Math.max(audit.rounds, audit.round);
	$: rounds = Array.from({ length: total }, (_, i): Round => {
		const n = i + 1;
		if (n < audit.round) return { n, state: 'fixed' };
		if (n > audit.round) return { n, state: 'wait' };
		if (audit.passed) return { n, state: 'pass' };
		if (audit.fixer) return { n, state: 'fix' };
		if (audit.state === 'failed' || audit.state === 'stopped') return { n, state: 'fail' };
		return { n, state: audit.state === 'active' ? 'review' : 'wait' };
	});
	const TEXT: Record<Round['state'], string> = {
		fixed: '未通过 · 已修复',
		review: '审查中',
		fix: '未通过 · 修复中',
		pass: '通过',
		fail: '未通过',
		wait: '—'
	};
	$: who = runLine(audit.runner, audit.model, audit.effort);
</script>

<div class="dk-audit" data-audit-rounds data-state={audit.state}>
	<div class="dk-audit-head">
		<span class="dk-code dk-code-dim">交付前独立审查</span>
		{#if audit.runner}
			<span class="dk-audit-who" data-audit-reviewer={audit.runner}><EngineMark runner={audit.runner} />{who}</span>
		{/if}
		{#if audit.rounds}<span class="dk-audit-max">最多 {audit.rounds} 轮</span>{/if}
	</div>
	{#if audit.round}
		<ol class="dk-audit-list" aria-label="审查轮次">
			{#each rounds as r (r.n)}
				<li data-audit-round={r.n} data-state={r.state}>
					<span class="dk-audit-n">第 {r.n} 轮</span>
					<span class="dk-audit-text"
						>{TEXT[r.state]}{#if r.state === 'fix' && audit.fixer}<span class="dk-audit-fixer"
								> · <EngineMark runner={audit.fixer} />{runnerLabel(audit.fixer)}</span
							>{/if}</span
					>
				</li>
			{/each}
		</ol>
	{/if}
	{#if audit.switches.length}
		<ul class="dk-audit-switches" aria-label="换人记录">
			{#each audit.switches as s, i (i)}
				<li data-audit-switch={s.what}><span aria-hidden="true">↪</span>{s.what ? `${s.what}：` : ''}{s.text}</li>
			{/each}
		</ul>
	{/if}
</div>
