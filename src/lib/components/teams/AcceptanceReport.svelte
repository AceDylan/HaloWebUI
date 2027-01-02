<script lang="ts">
	import { teamFileUrl, type Acceptance, type AcceptanceEvidence } from '$lib/apis/teams';
	import { leadNote } from '$lib/utils/prefill';
	import { acceptanceItems, acceptanceOpen, gradeNote, openItemsText, RESULT_WORD } from './acceptance';

	/** 逐项验收: one row per requirement — its result, and the test or screenshot behind it. */
	export let teamId: string;
	export let acceptance: Acceptance;

	$: items = acceptanceItems(acceptance);
	$: open = acceptanceOpen(acceptance);
	$: refills = acceptance.refills ?? [];
	$: online = acceptance.online;

	const isImage = (path = '') => /\.(png|jpe?g|webp|gif)$/i.test(path);
	// other files go with the worktree once the release cleaned it up; these are kept
	const kept = (e: AcceptanceEvidence) => !!e.path?.startsWith('.halo/evidence/') && isImage(e.path);
	let broken: Record<string, boolean> = {};
</script>

<div class="ar" data-acceptance-report>
	{#if acceptance.summary}<p class="ar-summary">{acceptance.summary}</p>{/if}
	<ul class="ar-list">
		{#each items as item}
			<li class="ar-item" data-result={item.result} data-grade={item.grade}>
				<span class="ar-mark" aria-hidden="true">{item.result === 'pass' ? '✓' : item.result === 'fail' ? '✕' : '–'}</span>
				<div class="ar-body">
					<p class="ar-head">
						<b>{item.title}</b>
						<span class="ar-result">{RESULT_WORD[item.result] ?? '未验证'}</span>
						{#if gradeNote(item)}<span class="ar-note">{gradeNote(item)}</span>{/if}
					</p>
					{#if item.detail}<p class="ar-detail">{item.detail}</p>{/if}
					{#each item.evidence ?? [] as proof}
						<div class="ar-proof" data-evidence={proof.kind}>
							{#if proof.text}<span>{proof.text}</span>{/if}
							{#if kept(proof)}
								<a href={teamFileUrl(teamId, proof.path ?? '')} target="_blank" rel="noopener noreferrer" data-evidence-image>
									{#if broken[proof.path ?? '']}看截图{:else}<img
											src={teamFileUrl(teamId, proof.path ?? '')}
											alt={proof.text || `${item.title}的截图`}
											loading="lazy"
											on:error={() => (broken = { ...broken, [proof.path ?? '']: true })}
										/>{/if}
								</a>
							{:else if proof.path}<code>{proof.path}</code>{/if}
						</div>
					{/each}
				</div>
			</li>
		{/each}
	</ul>
	{#if refills.length}
		<p class="ar-foot" data-acceptance-refills>
			验收发现缺口后已补做 {refills.length} 次：{refills.map((r) => (r.titles ?? []).join('、')).filter(Boolean).join('；')}
		</p>
	{/if}
	{#if online}
		<p class="ar-foot" data-acceptance-online={online.status}>
			{online.status === 'running'
				? '正在线上核验剩下的要求…'
				: online.status === 'failed'
					? `上线后核验没做成：${online.error ?? '原因未知'}`
					: online.failed || online.open
						? `上线后核验：${online.failed ?? 0} 项失败，${online.open ?? 0} 项没能核验`
						: '上线后核验：都通过'}
		</p>
	{/if}
	{#if open.length}
		<!-- into the box of 对负责人说 on the team's page, never sent by itself -->
		<a
			class="ar-open"
			href="/teams/{teamId}"
			on:click={() => leadNote.set({ id: teamId, text: openItemsText(acceptance) })}
			data-acceptance-open>还有 {open.length} 项没过，交给负责人补齐</a
		>
	{/if}
</div>

<style>
	.ar {
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 0.5rem;
		font-size: 12px;
		line-height: 1.6;
		color: hsl(var(--tm-ink) / 0.84);
	}
	.ar p {
		margin: 0;
	}
	.ar-open {
		width: fit-content;
		padding: 0.35rem 0.8rem;
		border-radius: 999px;
		box-shadow: inset 0 0 0 1px hsl(var(--tm-ink) / 0.2);
		font-weight: 600;
	}
	.ar-list {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, max(20rem, 45%)), 1fr));
		gap: 0.5rem 1.25rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.ar-item {
		--ar-tone: var(--tm-muted);
		display: flex;
		min-width: 0;
		gap: 0.5rem;
	}
	.ar-item[data-result='pass'] {
		--ar-tone: var(--tm-ok);
	}
	.ar-item[data-result='fail'] {
		--ar-tone: var(--tm-bad);
	}
	.ar-item[data-grade='unverified'] {
		--ar-tone: var(--tm-warn);
	}
	.ar-mark {
		display: grid;
		flex: none;
		width: 1.1rem;
		height: 1.1rem;
		margin-top: 0.08rem;
		place-items: center;
		border-radius: 999px;
		background: hsl(var(--ar-tone) / 0.14);
		font-size: 10px;
		font-weight: 700;
		color: hsl(var(--ar-tone));
	}
	.ar-body {
		min-width: 0;
		flex: 1;
		overflow-wrap: anywhere;
	}
	.ar-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0 0.45rem;
	}
	.ar-head > b {
		font-weight: 600;
		color: hsl(var(--tm-ink));
	}
	.ar-result {
		font-weight: 600;
		color: hsl(var(--tm-ink) / 0.84);
	}
	.ar-note,
	.ar-foot,
	.ar-proof {
		color: hsl(var(--tm-muted));
	}
	.ar-proof code {
		font-size: 11px;
	}
	.ar-proof img {
		display: block;
		max-width: min(100%, 13rem);
		max-height: 9rem;
		margin-top: 0.25rem;
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 8px;
		object-fit: cover;
		object-position: top;
	}
</style>
