<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import { afterNavigate } from '$app/navigation';
	import { page } from '$app/stores';
	import { config, models, modelsStatus, user } from '$lib/stores';
	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import SidebarModeIcon from './SidebarModeIcon.svelte';
	import {
		isAt,
		knownModels,
		libraryDestinations,
		type Destination
	} from '$lib/utils/destinations';
	import { computeSidePopoverPosition } from '$lib/utils/sidebar-layout';

	/**
	 * 资料库: the workbenches — 精答, 讨论, 生图 (图库 is its tab), 视频 (视频库 is its tab), 日志 — and what
	 * is kept for reuse — 助手 (my assistants | built-in templates), 提示词, (admins) 定时, Hermes'
	 * scheduled jobs. Equal tiles, four or five a row, in the open sidebar; one popover trigger in
	 * the rail.
	 */
	export let compact = false;
	export let dense = false;
	export let iconButtonClass = '';
	export let onNavigate: () => void = () => {};
	export let onOpen: () => void = () => {};

	$: path = $page?.url?.pathname ?? '';
	$: links = libraryDestinations($config, $user, knownModels($models, $modelsStatus)).map((link) => ({
		...link,
		active: isAt(link, path)
	}));
	$: anyActive = links.some((link) => link.active);
	// Two rows: the workbenches, then the rest below. Five a row still keep three characters whole
	// in a 260px sidebar.
	$: columns = links.length > 8 ? 5 : Math.min(links.length, 4);

	let popoverOpen = false;
	let triggerEl: HTMLButtonElement | null = null;
	let popoverEl: HTMLDivElement | null = null;
	let popoverLeft = 68;
	let popoverTop = 240;
	let listenersBound = false;

	const shortSubtitle = (link: Destination): string => {
		const idx = link.title.indexOf('：');
		return idx >= 0 ? link.title.slice(idx + 1) : link.title;
	};

	function portalToBody(node: HTMLElement) {
		document.body.appendChild(node);
		return {
			destroy() {
				node.remove();
			}
		};
	}

	const updatePopoverPosition = () => {
		if (!triggerEl || typeof window === 'undefined') return;
		const rect = triggerEl.getBoundingClientRect();
		const panelWidth = popoverEl?.offsetWidth || 216;
		const panelHeight = popoverEl?.offsetHeight || links.length * 54 + 34;
		const pos = computeSidePopoverPosition(
			rect,
			{ width: panelWidth, height: panelHeight },
			{ width: window.innerWidth, height: window.innerHeight }
		);
		popoverLeft = pos.left;
		popoverTop = pos.top;
	};

	const handleOutsideEvent = (event: Event) => {
		const target = event.target as Node | null;
		if (!target) return;
		if (triggerEl?.contains(target) || popoverEl?.contains(target)) {
			return;
		}
		closePopover();
	};

	const menuItems = (): HTMLElement[] =>
		Array.from(popoverEl?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

	const handleKeyDown = (event: KeyboardEvent) => {
		if (event.key === 'Escape' || event.key === 'Tab') {
			// The menu lives at the end of <body>; Tab would walk out of the page
			// instead of back to the rail, so close and return focus to the trigger.
			event.preventDefault();
			event.stopPropagation();
			closePopover();
			triggerEl?.focus();
			return;
		}
		if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
		const items = menuItems();
		if (!items.length) return;
		event.preventDefault();
		const current = items.indexOf(document.activeElement as HTMLElement);
		const next =
			event.key === 'Home'
				? 0
				: event.key === 'End'
					? items.length - 1
					: event.key === 'ArrowDown'
						? (current + 1) % items.length
						: (current - 1 + items.length) % items.length;
		items[next]?.focus();
	};

	const handleResize = () => {
		closePopover();
	};

	const bindGlobalListeners = (bind: boolean) => {
		if (typeof window === 'undefined') return;
		if (bind === listenersBound) return;
		listenersBound = bind;
		const fn = (bind ? window.addEventListener : window.removeEventListener).bind(window);
		fn('pointerdown', handleOutsideEvent, true);
		fn('click', handleOutsideEvent, true);
		fn('keydown', handleKeyDown);
		fn('resize', handleResize);
	};

	const closePopover = () => {
		if (!popoverOpen && !listenersBound) return;
		popoverOpen = false;
		bindGlobalListeners(false);
	};

	const togglePopover = async () => {
		if (popoverOpen) {
			closePopover();
			return;
		}
		onOpen();
		popoverOpen = true;
		updatePopoverPosition();
		bindGlobalListeners(true);
		await tick();
		if (popoverOpen) {
			updatePopoverPosition();
			const items = menuItems();
			(items.find((item) => item.getAttribute('aria-current') === 'page') ?? items[0])?.focus();
		}
	};

	$: if ((!compact || links.length <= 1) && popoverOpen) {
		closePopover();
	}

	if (typeof afterNavigate === 'function') {
		afterNavigate(() => {
			closePopover();
		});
	}

	onDestroy(() => {
		bindGlobalListeners(false);
	});
</script>

{#if compact}
	{#if links.length === 1}
		{@const link = links[0]}
		<Tooltip content={link.title}>
			<a
				class={iconButtonClass}
				href={link.href}
				aria-label={link.title}
				aria-current={link.active ? 'page' : undefined}
				draggable="false"
				on:click={onNavigate}
				data-sidebar-library={link.key}
			>
				<SidebarModeIcon mode={link.key} />
			</a>
		</Tooltip>
	{:else if links.length > 1}
		<Tooltip content={`资料库（${links.map((l) => l.label).join(' / ')}）`}>
			<button
				bind:this={triggerEl}
				type="button"
				class="{iconButtonClass} relative"
				aria-haspopup="menu"
				aria-expanded={popoverOpen}
				aria-current={anyActive ? 'page' : undefined}
				aria-label={`资料库（${links.map((l) => l.label).join('、')}）`}
				data-sidebar-library-trigger
				on:click={togglePopover}
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.85"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="size-5"
					aria-hidden="true"
				>
					<rect x="3" y="3" width="7.5" height="7.5" rx="2" />
					<rect x="13.5" y="3" width="7.5" height="7.5" rx="2" />
					<rect x="3" y="13.5" width="7.5" height="7.5" rx="2" />
					<rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" />
				</svg>
			</button>
		</Tooltip>

		{#if popoverOpen}
			<div
				use:portalToBody
				bind:this={popoverEl}
				role="menu"
				aria-label="资料库"
				data-sidebar-library-popover
				class="halo-rail-popover fixed z-[70] w-[216px] rounded-2xl p-1.5"
				style="left: {popoverLeft}px; top: {popoverTop}px;"
			>
				<div class="px-2.5 pt-1 pb-1 text-2xs font-medium text-gray-500 dark:text-gray-500">
					资料库
				</div>
				<div class="flex flex-col gap-0.5">
					{#each links as link (link.key)}
						<a
							role="menuitem"
							href={link.href}
							data-sidebar-library={link.key}
							aria-current={link.active ? 'page' : undefined}
							draggable="false"
							class="halo-rail-popover__item flex items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition"
							class:is-active={link.active}
							on:click={() => {
								closePopover();
								onNavigate();
							}}
						>
							<span class="mt-0.5 shrink-0 text-gray-500 dark:text-gray-400">
								<SidebarModeIcon mode={link.key} className="size-4" />
							</span>
							<span class="min-w-0 flex-1">
								<span
									class="block text-xsm font-medium leading-tight text-gray-800 dark:text-gray-100"
									data-sidebar-library-label
								>
									{link.label}
								</span>
								<span class="mt-0.5 block truncate text-2xs text-gray-500 dark:text-gray-400">
									{shortSubtitle(link)}
								</span>
							</span>
						</a>
					{/each}
				</div>
			</div>
		{/if}
	{/if}
{:else if links.length}
	<!-- Equal tiles, icon over label, in two rows (few share one row). -->
	<div
		class="{dense ? 'mb-1' : 'mb-1.5'} grid gap-1 px-2 text-gray-700 dark:text-gray-200"
		style="grid-template-columns: repeat({columns}, minmax(0, 1fr))"
		role="group"
		aria-label="资料库"
		data-sidebar-library-row
		data-dense={dense ? 'true' : undefined}
	>
		{#each links as link (link.key)}
			<a
				class="halo-mode-tile relative flex min-w-0 flex-col items-center rounded-xl border border-transparent px-0.5 font-medium transition hover:bg-gray-100/90 dark:hover:bg-gray-850 {dense
					? 'gap-0.5 pt-1.5 pb-1 text-2xs leading-tight'
					: 'gap-1 pt-2 pb-1.5 text-[11.5px]'}"
				class:is-active={link.active}
				data-accent={link.key}
				href={link.href}
				title={link.title}
				aria-current={link.active ? 'page' : undefined}
				draggable="false"
				on:click={onNavigate}
				data-sidebar-library={link.key}
			>
				<SidebarModeIcon
					mode={link.key}
					className="halo-mode-tile__icon {dense ? 'size-4' : 'size-[17px]'}"
				/>
				<span class="max-w-full truncate whitespace-nowrap" data-sidebar-library-label
					>{link.label}</span
				>
			</a>
		{/each}
	</div>
{/if}

<style>
	.halo-mode-tile {
		--tile-hue: 215;
	}
	.halo-mode-tile[data-accent='answer'] {
		--tile-hue: 200;
	}
	.halo-mode-tile[data-accent='discuss'] {
		--tile-hue: 252;
	}
	.halo-mode-tile[data-accent='studio'] {
		--tile-hue: 342;
	}
	.halo-mode-tile[data-accent='video'] {
		--tile-hue: 288;
	}
	.halo-mode-tile[data-accent='journal'] {
		--tile-hue: 145;
	}
	.halo-mode-tile[data-accent='assistants'] {
		--tile-hue: 168;
	}
	.halo-mode-tile[data-accent='schedules'] {
		--tile-hue: 32;
	}
	.halo-mode-tile:hover :global(.halo-mode-tile__icon),
	.halo-mode-tile.is-active :global(.halo-mode-tile__icon) {
		color: hsl(var(--tile-hue) 78% 46%);
	}
	:global(.dark) .halo-mode-tile:hover :global(.halo-mode-tile__icon),
	:global(.dark) .halo-mode-tile.is-active :global(.halo-mode-tile__icon) {
		color: hsl(var(--tile-hue) 88% 72%);
	}
	.halo-mode-tile.is-active {
		background: hsl(var(--tile-hue) 85% 56% / 0.1);
		border-color: hsl(var(--tile-hue) 80% 52% / 0.22);
	}
	:global(.dark) .halo-mode-tile.is-active {
		background: hsl(var(--tile-hue) 85% 60% / 0.14);
		border-color: hsl(var(--tile-hue) 85% 68% / 0.24);
	}
	/* touch: a taller target */
	@media (pointer: coarse) {
		.halo-mode-tile {
			padding-top: 0.5rem;
			padding-bottom: 0.4375rem;
		}
	}
</style>
