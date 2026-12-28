<script lang="ts">
	import { goto } from '$app/navigation';
	import { onMount, tick } from 'svelte';
	import { config, models, modelsStatus, user, workActivity } from '$lib/stores';
	import { canUseHermes, knownModels } from '$lib/utils/destinations';
	import { handOff, HANDOFF_PATH } from '$lib/utils/handoff';
	import SidebarModeIcon from '$lib/components/layout/Sidebar/SidebarModeIcon.svelte';
	import { carries, MODE_LABEL, modeDraft, modeLive, type ModeKey } from './mode-relay';

	/**
	 * The dock at the top of every mode page: the chat and its modes side by side, the one you are
	 * in lit, a live count where work is under way. Switching while you are writing takes what you
	 * wrote along (and the background it came with), so the same question can be asked another
	 * way without typing it again. With nothing written it is a plain link.
	 *
	 * 自动 (/auto) has no station of its own any more (the composer's 方式 picks it): it shows only
	 * on that page, which the address and the routing records still open.
	 */
	export let current: ModeKey;

	// A phone's top bar is narrower than the dock: it scrolls sideways (fading at the edge with
	// more behind it), and opens with the current station in view.
	let rail: HTMLDivElement;
	onMount(async () => {
		await tick();
		const here = rail?.querySelector<HTMLElement>('.is-current');
		if (!rail || !here || typeof here.offsetLeft !== 'number' || rail.scrollWidth <= rail.clientWidth) return;
		rail.scrollLeft = Math.max(0, here.offsetLeft - (rail.clientWidth - here.offsetWidth) / 2);
	});

	$: studioAllowed =
		!!$config?.features?.enable_image_generation &&
		($user?.role === 'admin' || !!($user as any)?.permissions?.features?.image_generation);
	// 协作 and 视频 need Hermes: hidden from an account without it (the page you are on still shows).
	$: hermesOk = canUseHermes($config, $user, knownModels($models, $modelsStatus));
	$: stations = (
		[
			{ key: 'chat', label: '对话', hint: '和一个模型直接聊', show: true },
			{
				key: 'auto',
				label: '自动',
				hint: '按问题选择 Hermes、精答、讨论或协作',
				show: current === 'auto'
			},
			{ key: 'answer', label: '精答', hint: '按问题挑最合适的助手来答', show: true },
			{ key: 'discuss', label: '讨论', hint: '几个模型讨论，主持人给结论', show: true },
			{
				key: 'teams',
				label: '协作',
				hint: '一支 AI 团队拆任务、并行完成',
				show:
					(!!($config?.features as any)?.enable_agent_teams && hermesOk) || current === 'teams'
			},
			{
				key: 'studio',
				label: '生图',
				hint: '提示词、参考图、图库',
				show: studioAllowed || current === 'studio'
			},
			{
				key: 'video',
				label: '视频',
				hint: 'Hermes 或 runner 做视频、视频库',
				show: hermesOk || current === 'video'
			}
		] as { key: ModeKey; label: string; hint: string; show: boolean }[]
	).filter((s) => s.show);

	// 精答 and 讨论 under way, from the app's activity poll (the 运行中 list reads the same rows);
	// 协作 is counted by the sidebar's 协作 badge (setModeLive).
	$: working = ($workActivity ?? []).reduce(
		(counts, row) => {
			if (row.kind === 'answer') counts.answer += 1;
			else if (row.kind === 'discuss') counts.discuss += 1;
			return counts;
		},
		{ answer: 0, discuss: 0 } as Record<string, number>
	);

	$: draft = $modeDraft?.mode === current ? $modeDraft : null;
	$: carrying = carries(draft);
	$: cargo = draft ? draft.text.trim().length : 0;

	const titleOf = (key: ModeKey, hint: string) =>
		key === current
			? `${MODE_LABEL[key]}（当前）`
			: carrying
				? `带着这段草稿去${MODE_LABEL[key]}`
				: `${MODE_LABEL[key]}：${hint}`;

	const go = (event: MouseEvent, key: ModeKey) => {
		if (key === current || !carrying || !draft) return;
		// open in a new tab / window: a plain link
		if (
			(event.button ?? 0) !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey
		)
			return;
		event.preventDefault();
		handOff(typeof sessionStorage === 'undefined' ? null : sessionStorage, {
			to: key,
			text: draft.text,
			context: draft.context,
			files: draft.files,
			from: draft.from
		});
		goto(HANDOFF_PATH[key]);
	};
</script>

<nav
	class="halo-dock"
	aria-label="对话与模式"
	data-halo-dock={current}
	data-carrying={carrying ? '' : undefined}
>
	<div class="halo-dock__rail" bind:this={rail} data-halo-dock-rail>
		{#each stations as s (s.key)}
			{@const live = s.key === current ? 0 : Math.max($modeLive[s.key] ?? 0, working[s.key] ?? 0)}
			<a
				href={s.key === 'chat' ? '/?fresh-chat=true' : HANDOFF_PATH[s.key]}
				class="halo-dock__station"
				class:is-current={s.key === current}
				aria-current={s.key === current ? 'page' : undefined}
				title={titleOf(s.key, s.hint)}
				draggable="false"
				data-sveltekit-preload-data="off"
				on:click={(e) => go(e, s.key)}
				data-halo-dock-station={s.key}
			>
				<SidebarModeIcon mode={s.key} className="size-3.5 shrink-0" />
				<span class="halo-dock__label">{s.label}</span>
				{#if live}
					<span class="halo-dock__live" aria-label="{live} 个进行中" data-halo-dock-live={s.key}
						>{live}</span
					>
				{/if}
			</a>
		{/each}
	</div>
	{#if carrying}
		<span class="halo-dock__cargo" aria-live="polite" data-halo-dock-cargo>
			<span aria-hidden="true">⇢</span> 切换会带上草稿{cargo ? ` · ${cargo} 字` : ''}
		</span>
	{/if}
</nav>

<style>
	.halo-dock {
		display: flex;
		flex: 0 1 auto;
		align-items: center;
		gap: 0.6rem;
		min-width: 0;
	}
	.halo-dock__rail {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 2px;
		min-width: 0;
		padding: 3px;
		overflow-x: auto;
		scrollbar-width: none;
		border-radius: 9999px;
		background: rgb(255 255 255 / 0.66);
		box-shadow:
			inset 0 0 0 1px rgb(15 23 42 / 0.08),
			0 1px 2px rgb(15 23 42 / 0.04);
	}
	.halo-dock__rail::-webkit-scrollbar {
		display: none;
	}
	/* the edge with more behind it fades (scroll-driven: a rail that fits has no fade) */
	@supports (animation-timeline: scroll()) {
		.halo-dock__rail {
			mask-image: linear-gradient(
				90deg,
				transparent,
				#000 var(--halo-dock-fade-l),
				#000 calc(100% - var(--halo-dock-fade-r)),
				transparent
			);
			animation: halo-dock-fade linear both;
			animation-timeline: scroll(self inline);
		}
	}
	@property --halo-dock-fade-l {
		syntax: '<length>';
		inherits: false;
		initial-value: 0px;
	}
	@property --halo-dock-fade-r {
		syntax: '<length>';
		inherits: false;
		initial-value: 0px;
	}
	@keyframes halo-dock-fade {
		0% {
			--halo-dock-fade-l: 0px;
			--halo-dock-fade-r: 28px;
		}
		8% {
			--halo-dock-fade-l: 20px;
		}
		92% {
			--halo-dock-fade-r: 28px;
		}
		100% {
			--halo-dock-fade-l: 20px;
			--halo-dock-fade-r: 0px;
		}
	}
	:global(.dark) .halo-dock__rail {
		background: rgb(10 14 28 / 0.6);
		box-shadow:
			inset 0 0 0 1px rgb(255 255 255 / 0.07),
			inset 0 1px 0 rgb(255 255 255 / 0.04);
	}
	.halo-dock__station {
		position: relative;
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 0.3rem;
		padding: 0.3rem 0.65rem;
		border-radius: 9999px;
		font-size: 12px;
		font-weight: 500;
		line-height: 1.2;
		color: var(--color-gray-600);
		white-space: nowrap;
		transition:
			color 0.2s ease,
			background-color 0.2s ease,
			box-shadow 0.25s ease;
	}
	.halo-dock__station:hover {
		color: rgb(15 23 42);
		background: rgb(15 23 42 / 0.05);
	}
	:global(.dark) .halo-dock__station {
		color: var(--color-gray-400);
	}
	:global(.dark) .halo-dock__station:hover {
		color: #fff;
		background: rgb(255 255 255 / 0.06);
	}
	.halo-dock__station.is-current {
		color: rgb(15 23 42);
		background: #fff;
		box-shadow:
			0 0 0 1px rgb(15 23 42 / 0.08),
			0 2px 8px -2px rgb(15 23 42 / 0.12);
	}
	:global(.dark) .halo-dock__station.is-current {
		color: #fff;
		background: rgb(255 255 255 / 0.1);
		box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.1);
	}
	/* while you write, the other stations show they will take it along */
	[data-carrying] .halo-dock__station:not(.is-current) {
		color: var(--scifi-text);
	}
	:global(.dark) [data-carrying] .halo-dock__station:not(.is-current) {
		color: rgb(var(--halo-cyan-200-rgb));
	}
	.halo-dock__live {
		display: inline-grid;
		place-items: center;
		min-width: 1rem;
		height: 1rem;
		padding: 0 0.25rem;
		border-radius: 9999px;
		font-family: var(--font-mono);
		font-size: 0.625rem;
		font-weight: 600;
		color: #fff;
		background: var(--color-primary-600);
		box-shadow: 0 0 0 2px color-mix(in oklab, var(--color-primary-600) 18%, transparent);
	}
	.halo-dock__cargo {
		display: none;
		flex: none;
		font-family: var(--font-mono);
		font-size: 0.65625rem;
		letter-spacing: 0.04em;
		color: var(--scifi-text);
		white-space: nowrap;
	}
	:global(.dark) .halo-dock__cargo {
		color: rgb(var(--halo-cyan-300-rgb) / 0.85);
	}
	@media (min-width: 900px) {
		.halo-dock__cargo {
			display: inline;
		}
	}
	@media (max-width: 380px) {
		.halo-dock__station {
			padding: 0.3rem 0.5rem;
		}
	}

	/* ---- the sci-fi layer: a lit instrument rail --------------------------------------------- */
	:global(html.halo-scifi) .halo-dock__rail {
		box-shadow:
			inset 0 0 0 1px rgb(var(--halo-cyan-deep-rgb) / 0.18),
			0 6px 22px -14px rgb(var(--halo-cyan-deep-rgb) / 0.5);
	}
	:global(html.halo-scifi.dark) .halo-dock__rail {
		background: rgb(6 9 20 / 0.66);
		box-shadow:
			inset 0 0 0 1px rgb(var(--halo-cyan-neon-rgb) / 0.16),
			inset 0 1px 0 rgb(255 255 255 / 0.05),
			0 8px 30px -16px rgb(var(--halo-cyan-neon-rgb) / 0.55);
	}
	:global(html.halo-scifi) .halo-dock__station.is-current {
		color: rgb(var(--halo-cyan-800-rgb));
		background: linear-gradient(to top, rgb(var(--halo-cyan-deep-rgb) / 0.14), rgb(255 255 255 / 0.9) 75%);
		box-shadow:
			inset 0 0 0 1px rgb(var(--halo-cyan-deep-rgb) / 0.3),
			inset 0 -1.5px 0 var(--scifi-cyan);
	}
	:global(html.halo-scifi.dark) .halo-dock__station.is-current {
		color: rgb(var(--halo-cyan-50-rgb));
		background: linear-gradient(to top, rgb(var(--halo-cyan-neon-rgb) / 0.2), rgb(var(--halo-cyan-neon-rgb) / 0.03) 80%);
		box-shadow:
			inset 0 0 0 1px rgb(var(--halo-cyan-neon-rgb) / 0.32),
			inset 0 -1.5px 0 var(--scifi-cyan),
			0 0 18px -4px rgb(var(--halo-cyan-neon-rgb) / 0.55);
		text-shadow: 0 0 10px rgb(var(--halo-cyan-neon-rgb) / 0.5);
	}
	:global(html.halo-scifi) .halo-dock__station.is-current :global(svg) {
		color: var(--scifi-cyan);
	}
	:global(html.halo-scifi.dark) .halo-dock__station.is-current :global(svg) {
		filter: drop-shadow(0 0 5px var(--scifi-cyan));
	}
	:global(html.halo-scifi) .halo-dock__live {
		background: linear-gradient(120deg, var(--scifi-text), rgb(var(--scifi-violet-rgb)));
	}
	:global(html.halo-scifi.dark) .halo-dock__live {
		color: #03111a;
		background: linear-gradient(120deg, rgb(var(--halo-cyan-neon-rgb)), #a78bfa);
		box-shadow: 0 0 10px rgb(var(--halo-cyan-neon-rgb) / 0.6);
	}
	/* Pulse just the outline so the count never dims. */
	@media (prefers-reduced-motion: no-preference) and (min-width: 768px) and (pointer: fine) {
		:global(html.halo-scifi:not(.halo-hc)) .halo-dock__live {
			position: relative;
		}
		:global(html.halo-scifi:not(.halo-hc)) .halo-dock__live::after {
			content: '';
			position: absolute;
			inset: -2px;
			border: 1px solid var(--scifi-cyan);
			border-radius: inherit;
			animation: halo-dock-live 1.8s ease-in-out infinite;
		}
	}
	@keyframes halo-dock-live {
		50% {
			opacity: 0;
		}
	}
</style>
