<script lang="ts">
	import '$lib/components/teams/teams.css';
	import './starcore.css';
	import SidebarModeIcon from '$lib/components/layout/Sidebar/SidebarModeIcon.svelte';
	import type { RunKind } from './run-model';

	/**
	 * A mode's mark in its console: the same line icon as the mode bar and the sidebar, in a
	 * hexagon inside a ring of ticks. While the run works the ring lights up (and turns, for a
	 * fine pointer only); done it settles in the hue; failed it turns red. Decoration only.
	 */
	export let kind: RunKind;
	export let state: 'idle' | 'live' | 'done' | 'failed' = 'idle';
	export let size = 34;

	const ICON: Record<RunKind, string> = {
		answer: 'answer',
		discuss: 'discuss',
		team: 'teams',
		image: 'studio',
		video: 'video',
		auto: 'auto'
	};
</script>

<span class="sc-sigil" data-sc-kind={kind} data-state={state} style="--sc-size: {size}px" aria-hidden="true" data-sc-sigil>
	<svg class="sc-sigil-ring" viewBox="0 0 40 40">
		<circle class="sc-plate" cx="20" cy="20" r="19.5" />
		<circle cx="20" cy="20" r="18.5" stroke-width="2" stroke-dasharray="0.9 2.73" />
		<circle class="sc-arc" cx="20" cy="20" r="18.5" stroke-width="1.3" stroke-dasharray="19 97.2" stroke-linecap="round" />
	</svg>
	<svg class="sc-sigil-hex" viewBox="0 0 40 40">
		<path d="M20 7 L31.26 13.5 L31.26 26.5 L20 33 L8.74 26.5 L8.74 13.5 Z" />
	</svg>
	<SidebarModeIcon mode={ICON[kind]} className="sc-sigil-icon" />
</span>
