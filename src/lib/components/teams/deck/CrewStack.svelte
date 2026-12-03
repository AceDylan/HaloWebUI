<script lang="ts">
	import './deck.css';
	import TeamAvatar from '../TeamAvatar.svelte';
	import { avatarKind, runnerLabel, statusLabel } from '../model';

	/**
	 * The team's faces in one row — the lead first, then the members, each in the ring of its
	 * state when it is known — for a list row or a chat card. More than `max` end in 「+N」.
	 */
	export let members: { name: string; role?: string; status?: string | null; runner?: string | null }[] = [];
	export let lead: { status?: string | null } | null = null;
	export let max = 5;
	export let size = 20;

	$: shown = members.slice(0, max);
	$: more = members.length - shown.length;
	const say = (m: (typeof members)[number]) =>
		[m.name, m.role, m.runner ? runnerLabel(m.runner) : '', m.status ? statusLabel(m.status) : '']
			.filter(Boolean)
			.join(' · ');
</script>

<span class="dk-stack" data-crew-stack>
	{#if lead}
		<span class="dk-face" title="负责人{lead.status ? ` · ${statusLabel(lead.status)}` : ''}"
			><TeamAvatar kind="lead" status={lead.status ?? null} {size} /></span
		>
	{/if}
	{#each shown as m (m.name)}
		<span class="dk-face" title={say(m)}
			><TeamAvatar kind={avatarKind(m)} status={m.status ?? null} {size} /></span
		>
	{/each}
	{#if more > 0}<span class="dk-stack-more" title="还有 {more} 位成员">+{more}</span>{/if}
</span>
