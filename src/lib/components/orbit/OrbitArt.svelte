<script lang="ts">
	export let kind: 'crew' | 'fish';
	export let id: string | number;
</script>

{#if kind === 'crew'}
	{#if id === 0}
		<svg viewBox="0 0 48 48" aria-hidden="true">
			<defs>
				<linearGradient id="cp0" x1="0" y1="0" x2="1" y2="1">
					<stop offset="0" stop-color="#fbbf24" />
					<stop offset="1" stop-color="#ea580c" />
				</linearGradient>
			</defs>
			<rect width="48" height="48" rx="14" fill="#1e1b2e" />
			<circle cx="24" cy="24" r="19" fill="none" stroke="#f59e0b" stroke-opacity=".28" stroke-width="1.2" />
			<path d="M12 13l5 10-4 2Z" fill="#f59e0b" />
			<path d="M36 13l-5 10 4 2Z" fill="#f59e0b" />
			<path d="M14 16l3.5 6.5-2.5 1Z" fill="#fef3c7" opacity=".7" />
			<path d="M34 16l-3.5 6.5 2.5 1Z" fill="#fef3c7" opacity=".7" />
			<path d="M12 22c0-5 5-8 12-8s12 3 12 8c0 8-5 14-12 15-7-1-12-7-12-15Z" fill="url(#cp0)" />
			<path d="M13 24c4 1 7 4 11 11 4-7 7-10 11-11-1 7-5 12-11 13-6-1-10-6-11-13Z" fill="#fff7ed" />
			<circle cx="19" cy="23.5" r="2" fill="#1f2937" />
			<circle cx="29" cy="23.5" r="2" fill="#1f2937" />
			<circle cx="19.6" cy="22.8" r=".7" fill="#fff" />
			<circle cx="29.6" cy="22.8" r=".7" fill="#fff" />
			<path d="M22.2 28.5h3.6L24 30.8Z" fill="#1f2937" />
		</svg>
	{:else if id === 1}
		<svg viewBox="0 0 48 48" aria-hidden="true">
			<defs>
				<linearGradient id="cp1" x1="0" y1="0" x2="1" y2="1">
					<stop offset="0" stop-color="#a5b4fc" />
					<stop offset="1" stop-color="#4f46e5" />
				</linearGradient>
			</defs>
			<rect width="48" height="48" rx="14" fill="#161b33" />
			<circle cx="24" cy="24" r="19" fill="none" stroke="#818cf8" stroke-opacity=".28" stroke-width="1.2" />
			<path d="M24 8v5" stroke="#a5b4fc" stroke-width="2" stroke-linecap="round" />
			<circle cx="24" cy="8" r="2.2" fill="#38bdf8" />
			<rect x="11" y="14" width="26" height="22" rx="8" fill="url(#cp1)" />
			<rect x="14.5" y="18.5" width="19" height="10.5" rx="5" fill="#0f172a" />
			<rect x="17.5" y="22" width="4.5" height="3.2" rx="1.6" fill="#38bdf8" />
			<rect x="26" y="22" width="4.5" height="3.2" rx="1.6" fill="#38bdf8" />
			<path d="M19 32.5h10" stroke="#e0e7ff" stroke-width="1.8" stroke-linecap="round" opacity=".8" />
			<rect x="8.5" y="21" width="2.5" height="8" rx="1.2" fill="#6366f1" />
			<rect x="37" y="21" width="2.5" height="8" rx="1.2" fill="#6366f1" />
		</svg>
	{:else}
		<svg viewBox="0 0 48 48" aria-hidden="true">
			<defs>
				<linearGradient id="cp2" x1="0" y1="0" x2="1" y2="1">
					<stop offset="0" stop-color="#5eead4" />
					<stop offset="1" stop-color="#0d9488" />
				</linearGradient>
			</defs>
			<rect width="48" height="48" rx="14" fill="#10222b" />
			<circle cx="24" cy="24" r="19" fill="none" stroke="#2dd4bf" stroke-opacity=".3" stroke-width="1.2" />
			<circle cx="24" cy="25" r="14.5" fill="none" stroke="#99f6e4" stroke-width="1.4" stroke-opacity=".45" />
			<path d="M14 14l4 7-5 2Z" fill="#2dd4bf" />
			<path d="M34 14l-4 7 5 2Z" fill="#2dd4bf" />
			<path d="M13 24c0-6 5-10 11-10s11 4 11 10-4.5 11-11 11-11-5-11-11Z" fill="url(#cp2)" />
			<ellipse cx="24" cy="27.5" rx="7.5" ry="5.5" fill="#ecfeff" opacity=".9" />
			<circle cx="19.2" cy="23" r="2" fill="#0f172a" />
			<circle cx="28.8" cy="23" r="2" fill="#0f172a" />
			<circle cx="19.8" cy="22.3" r=".7" fill="#fff" />
			<circle cx="29.4" cy="22.3" r=".7" fill="#fff" />
			<path d="M22.5 26.8h3L24 28.6Z" fill="#f472b6" />
			<path d="M14 27h-4M14.5 29.5l-4 1M34 27h4M33.5 29.5l4 1" stroke="#ccfbf1" stroke-width="1" stroke-linecap="round" opacity=".75" />
		</svg>
	{/if}
{:else}
	<svg viewBox="0 0 48 48" aria-hidden="true">
		{#if id === 'sunbream'}
			<path d="M10 24c5-11 18-13 27-3l8-6v18l-8-6c-9 10-22 8-27-3Z" fill="#fbbf24" />
			<path d="M16 24c5-6 13-6 19 0-6 6-14 6-19 0Z" fill="#fef08a" opacity=".75" />
			<path d="M22 12l5 4M26 12l4 4" stroke="#f59e0b" stroke-width="1.8" stroke-linecap="round" />
			<circle cx="17" cy="22.5" r="2" fill="#1e293b" />
			<circle cx="17.6" cy="22" r=".7" fill="#fff" />
		{:else if id === 'cometshrimp'}
			<path d="M16 29c-4-7 0-16 10-16 6 0 11 3 13 8-5-1-9 1-11 6-2 4-7 6-12 2Z" fill="#fb7185" />
			<path d="M24 14c2 3 2 7 0 10M29 15c2 2 2 6 0 9" stroke="#fecdd3" stroke-width="1.3" fill="none" />
			<path d="M38 20c4-3 7-2 9-4M38 23c4 0 7 2 9 1" stroke="#fda4af" stroke-width="1.3" fill="none" stroke-linecap="round" />
			<path d="M15 28l-7 3 3 4 5-4Z" fill="#f43f5e" />
			<circle cx="35" cy="18.5" r="1.7" fill="#0f172a" />
		{:else if id === 'puffer'}
			<circle cx="24" cy="25" r="12.5" fill="#facc15" />
			<circle cx="24" cy="28" r="8.5" fill="#fef9c3" opacity=".85" />
			<path d="M24 9v3M14 14l2 2M34 14l-2 2M10 25h3M35 25h3M15 36l2-2M33 36l-2-2" stroke="#eab308" stroke-width="2" stroke-linecap="round" />
			<circle cx="19" cy="22" r="2" fill="#0f172a" />
			<circle cx="29" cy="22" r="2" fill="#0f172a" />
			<circle cx="24" cy="27" r="1.8" fill="#d97706" />
		{:else if id === 'nebulasquid'}
			<path d="M24 8c8 0 12 7 10 16H14C12 15 16 8 24 8Z" fill="#c084fc" />
			<path d="M17 16c4-3 10-3 14 0" stroke="#f5d0fe" stroke-width="1.6" fill="none" stroke-linecap="round" />
			<path d="M16 24c-2 6-1 11-4 14M21 24c0 6-1 11 1 15M27 24c0 6 1 11-1 15M32 24c2 6 1 11 4 14" stroke="#a855f7" stroke-width="2.1" fill="none" stroke-linecap="round" />
			<circle cx="20" cy="21" r="1.8" fill="#0f172a" />
			<circle cx="28" cy="21" r="1.8" fill="#0f172a" />
		{:else if id === 'moonwhale'}
			<path d="M8 25c2-11 16-14 27-6 3 2 6-1 9-4 0 5-2 9-6 11-6 6-24 8-30-1Z" fill="#60a5fa" />
			<path d="M10 27c7 4 16 4 24 0-5 6-18 6-24 0Z" fill="#e0f2fe" />
			<path d="M18 14c-1-4-4-5-6-4M18 14c1-4 4-5 6-4" stroke="#bae6fd" stroke-width="1.6" fill="none" stroke-linecap="round" />
			<circle cx="15" cy="22.5" r="1.7" fill="#0f172a" />
			<circle cx="34" cy="14" r="2.2" fill="#fef08a" />
		{:else if id === 'miniufo'}
			<path d="M17 22c0-6 3-9 7-9s7 3 7 9Z" fill="#a7f3d0" />
			<ellipse cx="24" cy="23.5" rx="16" ry="5.2" fill="#10b981" />
			<ellipse cx="24" cy="22" rx="14" ry="3.5" fill="#6ee7b7" />
			<path d="M18 28.5l-5 11h22l-5-11Z" fill="#a7f3d0" opacity=".25" />
			<circle cx="15" cy="23.5" r="1.4" fill="#fef08a" />
			<circle cx="24" cy="24.5" r="1.4" fill="#fef08a" />
			<circle cx="33" cy="23.5" r="1.4" fill="#fef08a" />
		{:else if id === 'astrofox'}
			<circle cx="24" cy="23" r="14" fill="#1e293b" stroke="#93c5fd" stroke-width="1.8" />
			<path d="M16 14l3.5 6-3 1Z" fill="#fb923c" />
			<path d="M32 14l-3.5 6 3 1Z" fill="#fb923c" />
			<path d="M15 22c0-4 4-7 9-7s9 3 9 7c0 6-4 10-9 11-5-1-9-5-9-11Z" fill="#fb923c" />
			<path d="M16 24c3 1 5 3 8 8 3-5 5-7 8-8-1 5-4 8-8 9-4-1-7-4-8-9Z" fill="#fff7ed" />
			<circle cx="20.5" cy="22.5" r="1.6" fill="#0f172a" />
			<circle cx="27.5" cy="22.5" r="1.6" fill="#0f172a" />
			<rect x="17" y="34" width="14" height="5" rx="2.5" fill="#e2e8f0" />
		{:else if id === 'jelly'}
			<path d="M13 23c0-8 5-13 11-13s11 5 11 13c-3 2-7 1-11 1s-8 1-11-1Z" fill="#67e8f9" opacity=".88" />
			<path d="M17 18c3-3 11-3 14 0" stroke="#ecfeff" stroke-width="1.8" fill="none" stroke-linecap="round" />
			<path d="M17 24c-1 5 2 9 0 14M22 25c0 5-2 9 0 14M27 25c0 5 2 9 0 14M31 24c1 5-2 9 0 14" stroke="#22d3ee" stroke-width="1.6" fill="none" stroke-linecap="round" />
		{:else if id === 'seahorse'}
			<path d="M27 12c-5 0-8 4-7 9 1 4 5 5 5 9 0 3-2 5-5 5-2 0-3-2-2-3" fill="none" stroke="#4ade80" stroke-width="4.8" stroke-linecap="round" />
			<path d="M26 14h6l-1 3h-5Z" fill="#86efac" />
			<path d="M20 18l-4 3 4 3Z" fill="#22c55e" />
			<circle cx="25.5" cy="14.5" r="1.4" fill="#0f172a" />
		{:else if id === 'manta'}
			<path d="M24 11c5 5 11 9 18 11-7 4-13 7-18 12-5-5-11-8-18-12 7-2 13-6 18-11Z" fill="#818cf8" />
			<path d="M24 15c3 4 7 6 12 7-5 2-9 5-12 8-3-3-7-6-12-8 5-1 9-3 12-7Z" fill="#c7d2fe" opacity=".6" />
			<path d="M24 33v9" stroke="#6366f1" stroke-width="1.8" stroke-linecap="round" />
			<circle cx="21" cy="20" r="1.4" fill="#0f172a" />
			<circle cx="27" cy="20" r="1.4" fill="#0f172a" />
		{:else if id === 'bottle'}
			<g transform="rotate(-18 24 24)">
				<rect x="20" y="9" width="8" height="5" rx="1.5" fill="#d97706" />
				<path d="M19 14h10l3 5v15a4 4 0 0 1-4 4H20a4 4 0 0 1-4-4V19Z" fill="#bae6fd" fill-opacity=".35" stroke="#7dd3fc" stroke-width="1.6" />
				<rect x="20" y="21" width="8" height="12" rx="1.5" fill="#fef3c7" />
				<path d="M21.5 24.5h5M21.5 27.5h4" stroke="#b45309" stroke-width="1.2" stroke-linecap="round" />
			</g>
		{:else}
			<path d="M13 24c5-9 16-11 26-4-3 3-3 5 0 8-10 7-21 5-26-4Z" fill="#60a5fa" />
			<path d="M37 24l9-7v14Z" fill="#3b82f6" />
			<path d="M22 14c4-4 8-4 11 1Z" fill="#93c5fd" />
			<path d="M18 25c5 3 11 3 16 0" stroke="#dbeafe" stroke-width="1.6" fill="none" stroke-linecap="round" />
			<circle cx="19" cy="22.5" r="2" fill="#0f172a" />
			<circle cx="19.6" cy="22" r=".7" fill="#fff" />
		{/if}
	</svg>
{/if}
