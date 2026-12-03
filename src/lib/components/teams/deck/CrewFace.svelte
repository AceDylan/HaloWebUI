<script lang="ts">
	import TeamAvatar from '../TeamAvatar.svelte';
	import type { AvatarKind } from '../model';
	import EngineMark from './EngineMark.svelte';
	import type { CrewTone } from './deck';

	/** What a crew card shows (CrewCard decides whether it is a button): the face in its state
	 *  ring with the engine's mark, name and role, who runs it on what, and what it does now. */
	export let name: string;
	export let role = '';
	export let kind: AvatarKind = 'generic';
	export let status: string | null = null;
	export let size = 34;
	export let runner: string | null | undefined = null;
	export let emoji = '';
	export let run = '';
	export let moved = false;
	export let now = '';
	export let mark = '';
	export let clock = '';
	export let tone: CrewTone = 'idle';
</script>

<span class="dk-crew-avatar">
	<TeamAvatar {kind} {status} {size} />
	<EngineMark {runner} badge />
</span>
<span class="dk-crew-id">
	<span class="dk-crew-name">{emoji ? `${emoji} ` : ''}{name}</span>
	{#if moved}<span class="dk-crew-moved" data-crew-moved>改派</span>{/if}
</span>
{#if role}<span class="dk-crew-role" data-crew-role>{role}</span>{/if}
{#if run}
	<span class="dk-crew-run" data-crew-run><span class="dk-run-text">{run}</span></span>
{/if}
{#if now}
	<span class="dk-crew-now" data-crew-now
		>{#if mark}<span class="dk-now-mark" aria-hidden="true">{mark}</span>{/if}<span
			class="dk-now-text {tone === 'run' ? 'tm-caret' : ''}">{now}</span
		>{#if clock}<span class="dk-now-clock">{clock}</span>{/if}</span
	>
{/if}
