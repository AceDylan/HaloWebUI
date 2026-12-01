<script>
	import { getContext } from 'svelte';
	const i18n = getContext('i18n');

	import { WEBUI_NAME } from '$lib/stores';

	import Marquee from './common/Marquee.svelte';
	import HaloConstellation from './common/HaloConstellation.svelte';
	import StarField from './scifi/StarField.svelte';
	import ArrowRightCircle from './icons/ArrowRightCircle.svelte';

	export let show = true;
	export let getStartedHandler = () => {};
</script>

{#if show}
	<!-- First run (no account yet): the sign-in page's starfield and constellation, not a photo
	     slideshow. Fixed above the sign-in page (itself fixed, which used to hide this screen and with
	     it the only way to the admin sign-up). Always night, so its controls take the dark look. -->
	<div
		class="dark halo-auth__stage text-white"
		style="position: fixed; inset: 0; z-index: 50; margin: 0; border-radius: 0; box-shadow: none"
	>
		<div class="halo-auth__stars" aria-hidden="true"><StarField tone="dark" /></div>
		<div class="halo-auth__scene" aria-hidden="true"><HaloConstellation /></div>

		<div class="fixed m-8 sm:m-10 z-50 flex items-center gap-2.5">
			<svg class="halo-mark text-white" viewBox="0 0 120 120" aria-hidden="true">
				<path class="halo-mark__ring" d="M60 17 A43 43 0 1 1 17 60" />
				<circle class="halo-mark__core" cx="60" cy="60" r="13" />
			</svg>
			<span class="halo-wordmark" style="color: oklch(0.97 0.005 268)">{$WEBUI_NAME}</span>
		</div>

		<div
			class="w-full h-full absolute top-0 left-0 bg-linear-to-t from-15% from-black/80 to-transparent to-60% pointer-events-none"
		></div>

		<div class="relative bg-transparent w-full h-full flex z-10">
			<div class="flex flex-col justify-end w-full items-center pb-12 px-6 text-center">
				<div class="text-4xl sm:text-5xl lg:text-7xl font-display font-semibold tracking-tight">
					<Marquee
						duration={5000}
						words={[
							$i18n.t('Explore the cosmos'),
							$i18n.t('Unlock mysteries'),
							$i18n.t('Chart new frontiers'),
							$i18n.t('Dive into knowledge'),
							$i18n.t('Discover wonders'),
							$i18n.t('Ignite curiosity'),
							$i18n.t('Forge new paths'),
							$i18n.t('Unravel secrets'),
							$i18n.t('Pioneer insights'),
							$i18n.t('Embark on adventures')
						]}
					/>

					<div class="mt-0.5 text-white/70">{$i18n.t(`wherever you are`)}</div>
				</div>

				<div class="flex justify-center mt-8">
					<button
						type="button"
						class="halo-button halo-button--primary relative z-20"
						style="height: 2.75rem; padding: 0 1.25rem"
						on:click={() => {
							getStartedHandler();
						}}
					>
						{$i18n.t(`Get started`)}
						<ArrowRightCircle className="size-5" />
					</button>
				</div>
			</div>
		</div>
	</div>
{/if}
