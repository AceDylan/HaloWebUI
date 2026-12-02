<script context="module" lang="ts">
	/**
	 * The buttons belong under the chat's last Hermes reply once it has finished with an error
	 * or was cut off (the gateway restarted, the model did not answer); not while it is still
	 * being written, not on another model's reply, not in a shared read-only chat.
	 */
	export const showsHermesRecovery = (reply: {
		hermes: boolean;
		error: unknown;
		last: boolean;
		done: unknown;
		readOnly: boolean;
	}) =>
		reply.hermes && Boolean(reply.error) && reply.last && reply.done === true && !reply.readOnly;

	export type HermesModelChoice = { model: string; provider: string };
</script>

<script lang="ts">
	// Under a Hermes reply that ended in an error: 「继续」 sends 继续 (what the error itself asks
	// for: Hermes picks the task up in the same session), 「换模型重试」 answers the same message
	// again with another of Hermes' models — the composer's model choice (hermes_options
	// model / provider), read from GET /hermes/model-options like the composer's panel.
	import { onDestroy, tick } from 'svelte';
	import Play from 'lucide-svelte/icons/play';
	import Shuffle from 'lucide-svelte/icons/shuffle';

	import { getHermesModelOptions, type HermesModelOptions } from '$lib/apis/hermes';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import { composerPanelStyle, listenViewport, portal } from '../MessageInput/composer-panel';

	/** The model the failed reply ran with ('' when it was hermes' default). */
	export let usedModel = '';
	export let onContinue: () => void = () => {};
	export let onRetryWithModel: (choice: HermesModelChoice) => void = () => {};

	type Choice = HermesModelChoice & { key: string; label: string; sub: string; used: boolean };

	let open = false;
	let busy = false;
	let button: HTMLButtonElement;
	let panel: HTMLDivElement;
	let panelStyle = '';
	let options: HermesModelOptions | null = null;
	let loading = false;
	let loadError = '';

	// The default first (model '' = hermes' configured one, as in the composer), then every
	// other model each provider offers.
	$: choices = ((): Choice[] => {
		if (!options) return [];
		const used = usedModel || options.model;
		const list: Choice[] = [
			{
				key: 'default',
				model: '',
				provider: '',
				label: options.model ? `默认（${options.model}）` : '默认',
				sub: 'Hermes 配置的默认模型',
				used: !usedModel || usedModel === options.model
			}
		];
		for (const provider of options.providers ?? []) {
			for (const model of provider.models ?? []) {
				if (provider.current && model === options.model) continue;
				list.push({
					key: `${provider.slug}\u0000${model}`,
					model,
					provider: provider.slug,
					label: model,
					sub: provider.name || provider.slug,
					used: model === used && model !== options.model
				});
			}
		}
		return list;
	})();

	const load = async () => {
		if (options || loading) return;
		loading = true;
		loadError = '';
		try {
			options = await getHermesModelOptions(localStorage.token);
		} catch (error) {
			console.warn('hermes model options', error);
			loadError = '没能读取 Hermes 的模型列表';
		} finally {
			loading = false;
		}
		await tick();
		placePanel();
	};

	const placePanel = () => {
		panelStyle =
			composerPanelStyle(button, panel, { width: 280, fullWidthBelow: 600 }) ?? panelStyle;
	};
	const close = () => {
		open = false;
	};
	const onWindowPointer = (event: PointerEvent) => {
		const target = event.target as Node;
		if (open && !button?.contains(target) && !panel?.contains(target)) close();
	};
	const onWindowKey = (event: KeyboardEvent) => {
		if (open && event.key === 'Escape') {
			event.stopPropagation();
			close();
			button?.focus();
		}
	};
	const listen = (on: boolean) => {
		if (typeof window === 'undefined') return;
		if (on) {
			window.addEventListener('pointerdown', onWindowPointer, true);
			window.addEventListener('keydown', onWindowKey, true);
			window.addEventListener('resize', placePanel);
			// the message list scrolls under a panel fixed to the screen
			window.addEventListener('scroll', placePanel, true);
		} else {
			window.removeEventListener('pointerdown', onWindowPointer, true);
			window.removeEventListener('keydown', onWindowKey, true);
			window.removeEventListener('resize', placePanel);
			window.removeEventListener('scroll', placePanel, true);
		}
		listenViewport(on, placePanel);
	};
	$: listen(open);
	onDestroy(() => listen(false));

	const toggle = async () => {
		open = !open;
		if (!open) return;
		await tick();
		placePanel();
		void load();
		panel?.querySelector<HTMLElement>('[data-hermes-recovery-model]')?.focus();
	};

	const continueRun = () => {
		if (busy) return;
		busy = true;
		onContinue();
	};
	const retryWith = (choice: Choice) => {
		if (busy) return;
		busy = true;
		close();
		onRetryWithModel({ model: choice.model, provider: choice.provider });
	};
</script>

<div class="hermes-recovery" data-hermes-recovery>
	<button
		type="button"
		class="halo-button halo-button--primary halo-button--sm hermes-recovery__btn"
		data-hermes-recovery-continue
		title="发送「继续」，Hermes 在同一个会话里接着做"
		disabled={busy}
		on:click={continueRun}
	>
		<Play class="size-3.5" strokeWidth={2.25} />
		继续
	</button>
	<button
		bind:this={button}
		type="button"
		class="halo-button halo-button--secondary halo-button--sm hermes-recovery__btn"
		data-hermes-recovery-switch
		aria-haspopup="dialog"
		aria-expanded={open}
		title="用 Hermes 的另一个模型重新回答这条消息"
		disabled={busy}
		on:click={toggle}
	>
		<Shuffle class="size-3.5" strokeWidth={2.25} />
		换模型重试
	</button>
</div>

{#if open}
	<div
		bind:this={panel}
		use:portal
		style={panelStyle}
		class="halo-dispatch rounded-2xl p-3 text-sm text-gray-900 dark:text-gray-100"
		role="dialog"
		aria-label="换模型重试"
		data-hermes-recovery-panel
	>
		<div class="halo-dispatch__label mb-2">用哪个模型重新回答</div>
		{#if loading && !options}
			<div class="flex items-center gap-2 py-2 text-2xs text-gray-500 dark:text-gray-400">
				<Spinner className="size-3.5" />
				正在读取 Hermes 的模型列表…
			</div>
		{:else if loadError}
			<div class="flex items-center justify-between gap-2 py-1 text-2xs">
				<span class="text-amber-600 dark:text-amber-400">{loadError}</span>
				<button
					type="button"
					class="halo-button halo-button--ghost halo-button--sm"
					on:click={() => {
						loadError = '';
						void load();
					}}>重试</button
				>
			</div>
		{:else}
			<div class="grid gap-1.5">
				{#each choices as choice (choice.key)}
					<button
						type="button"
						class="halo-dispatch__choice hermes-recovery__choice {choice.used ? 'is-used' : ''}"
						data-hermes-recovery-model={choice.key}
						title={choice.used ? '这次出错时用的就是它' : `用 ${choice.label} 重新回答`}
						on:click={() => retryWith(choice)}
					>
						<span class="halo-dispatch__name">{choice.label}</span>
						<span class="halo-dispatch__sub"
							>{choice.used ? `${choice.sub} · 这次用的` : choice.sub}</span
						>
					</button>
				{/each}
			</div>
		{/if}
	</div>
{/if}

<style>
	.hermes-recovery {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin: -0.25rem 0 0.5rem;
	}
	/* a thumb's size wherever the screen is touched (phones, the Fold's inner screen) */
	@media (pointer: coarse), (max-width: 599px) {
		.hermes-recovery__btn {
			min-height: 2.5rem;
			padding: 0 1rem;
		}
		.hermes-recovery__choice {
			min-height: 2.75rem;
			justify-content: center;
		}
	}
	.hermes-recovery__choice.is-used {
		opacity: 0.72;
	}
</style>
