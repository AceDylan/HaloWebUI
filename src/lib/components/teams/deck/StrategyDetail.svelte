<script lang="ts">
	import './deck.css';
	import { runnerLabel } from '../model';
	import EngineMark from './EngineMark.svelte';
	import { runLine, type WorkStrategy } from './deck';

	/**
	 * 策略细节: what a /work team was planned with — how review findings get fixed, the review
	 * before release, and who each step was set to (runner · model (effort), its backups, a step that
	 * pauses to ask) — the frozen strategy, not today's settings. Only what the data has: an older
	 * team's brief (no roles) shows its two lines and nothing more.
	 */
	export let strategy: WorkStrategy;
	/** the one-line flow too (where no pipeline strip draws it) */
	export let flow = false;
</script>

<div class="dk-strategy" data-strategy-detail>
	<dl class="dk-strategy-facts">
		{#if strategy.review}
			<div><dt>审修</dt><dd data-strategy-review>{strategy.review.text}</dd></div>
		{/if}
		{#if strategy.audit}
			<div>
				<dt>交付前</dt>
				<dd data-strategy-audit>
					<EngineMark runner={strategy.audit.runner} />{strategy.audit.text}
				</dd>
			</div>
		{/if}
		{#if flow && strategy.flow}
			<div><dt>流程</dt><dd class="dk-strategy-flow">{strategy.flow}</dd></div>
		{/if}
	</dl>
	{#if strategy.roles.length}
		<ul class="dk-strategy-roles" aria-label="每一步由谁做">
			{#each strategy.roles as role (role.key)}
				{@const line = runLine(role.runner, role.model, role.effort)}
				<li data-strategy-role={role.key}>
					<span class="dk-role-step">{role.label}</span>
					<span class="dk-role-run"
						><EngineMark runner={role.runner} /><span class="dk-role-text" title={line}>{line}</span>{#if role.pause}<span
								class="dk-pause-mark"
								title="不可用时暂停问你"
								data-strategy-pause
								><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M3.4 2.4v5.2M6.6 2.4v5.2" /></svg><span class="sr-only"
									>不可用时暂停问你</span
								></span
							>{:else if role.fallback.length}<span class="dk-role-alt"
								>不行换 {role.fallback.map((r) => runnerLabel(r)).join('、')}</span
							>{/if}</span
					>
				</li>
			{/each}
		</ul>
	{/if}
</div>
