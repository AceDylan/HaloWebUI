<script lang="ts">
	/**
	 * The star core's stage: still rings, a compass of ticks, two violet arcs and a few stars
	 * around whatever sits at its centre. Nothing in it moves. app.html draws the same stage
	 * inline for the splash (it has to: nothing else has loaded then); keep the two in step.
	 * The page using it decides when it shows (under html.halo-scifi), where and how big it is.
	 */
	export let className = '';
</script>

<svg class="sf-stage {className}" viewBox="-200 -200 400 400" aria-hidden="true" focusable="false">
	<circle class="sf-stage__r1" r="46" />
	<circle class="sf-stage__r2" r="78" />
	<path class="sf-stage__arc" d="M-78 0A78 78 0 0 1 0-78M78 0A78 78 0 0 1 0 78" />
	<circle class="sf-stage__r3" r="112" />
	<circle class="sf-stage__compass" r="132" />
	<path class="sf-stage__cross" d="M0-124V-146M0 124V146M-124 0H-146M124 0H146" />
	<circle class="sf-stage__r4" r="170" />
	<g class="sf-stage__stars">
		<circle cx="-150" cy="-92" r="1.3" />
		<circle cx="132" cy="-120" r="1" />
		<circle cx="166" cy="48" r="1.4" />
		<circle cx="-118" cy="128" r="1" />
		<circle cx="40" cy="-168" r="0.8" />
		<circle cx="-176" cy="22" r="0.9" />
		<circle cx="96" cy="150" r="1.1" />
		<circle cx="-60" cy="-150" r="0.7" opacity="0.6" />
		<circle cx="150" cy="-30" r="0.8" opacity="0.6" />
		<circle cx="-140" cy="-40" r="0.6" opacity="0.5" />
		<circle cx="20" cy="176" r="0.9" opacity="0.7" />
		<circle cx="-92" cy="70" r="0.6" opacity="0.5" />
	</g>
</svg>

<style>
	.sf-stage {
		overflow: visible;
		fill: none;
		stroke-width: 1;
	}
	.sf-stage__r1 {
		stroke: rgb(var(--halo-cyan-deep-rgb) / 0.32);
	}
	.sf-stage__r2 {
		stroke: rgb(var(--halo-cyan-deep-rgb) / 0.14);
	}
	.sf-stage__arc {
		stroke: rgb(124 58 237 / 0.45);
		stroke-width: 2;
		stroke-linecap: round;
	}
	.sf-stage__r3 {
		stroke: rgb(var(--halo-cyan-deep-rgb) / 0.2);
		stroke-dasharray: 2 6;
	}
	.sf-stage__compass {
		stroke: rgb(var(--halo-cyan-deep-rgb) / 0.2);
		stroke-width: 5;
		stroke-dasharray: 1 10.52;
	}
	.sf-stage__cross {
		stroke: rgb(var(--halo-cyan-deep-rgb) / 0.5);
		stroke-width: 1.5;
	}
	.sf-stage__r4 {
		stroke: rgb(124 58 237 / 0.1);
	}
	.sf-stage__stars {
		fill: rgb(var(--halo-cyan-deep-rgb) / 0.5);
		stroke: none;
	}
	:global(.dark) .sf-stage__r1 {
		stroke: rgb(var(--halo-cyan-neon-rgb) / 0.34);
	}
	:global(.dark) .sf-stage__r2 {
		stroke: rgb(var(--halo-cyan-neon-rgb) / 0.13);
	}
	:global(.dark) .sf-stage__arc {
		stroke: rgb(167 139 250 / 0.55);
	}
	:global(.dark) .sf-stage__r3 {
		stroke: rgb(var(--halo-cyan-neon-rgb) / 0.2);
	}
	:global(.dark) .sf-stage__compass {
		stroke: rgb(var(--halo-cyan-neon-rgb) / 0.22);
	}
	:global(.dark) .sf-stage__cross {
		stroke: rgb(var(--halo-cyan-neon-rgb) / 0.55);
	}
	:global(.dark) .sf-stage__r4 {
		stroke: rgb(167 139 250 / 0.1);
	}
	:global(.dark) .sf-stage__stars {
		fill: rgb(var(--halo-cyan-50-rgb));
	}
</style>
