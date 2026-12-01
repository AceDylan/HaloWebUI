<script lang="ts">
	import { getAdminDetails } from '$lib/apis/auths';
	import { onMount, tick, getContext } from 'svelte';

	const i18n = getContext('i18n');

	let adminDetails = null;

	onMount(async () => {
		adminDetails = await getAdminDetails(localStorage.token).catch((err) => {
			console.error(err);
			return null;
		});
	});
</script>

<div class="fixed w-full h-full flex z-999">
	<div
		class="absolute w-full h-full backdrop-blur-lg bg-white/10 dark:bg-gray-900/50 flex justify-center overflow-y-auto px-4"
	>
		<div class="m-auto py-10 flex flex-col justify-center">
			<div class="glass-section max-w-md px-6 py-8 text-center sm:px-8">
				<svg
					class="halo-mark mx-auto text-gray-900 dark:text-white"
					style="width: 2.75rem; height: 2.75rem"
					viewBox="0 0 120 120"
					aria-hidden="true"
				>
					<path class="halo-mark__ring" d="M60 17 A43 43 0 1 1 17 60" />
					<circle class="halo-mark__core" cx="60" cy="60" r="13" />
				</svg>

				<h1 class="mt-5 font-display text-xl font-semibold tracking-tight text-gray-900 dark:text-white z-50">
					{$i18n.t('Account Activation Pending')}
				</h1>
				<p class="mt-1 text-sm font-medium text-gray-600 dark:text-gray-300">
					{$i18n.t('Contact Admin for WebUI Access')}
				</p>

				<p class="mt-4 text-sm text-gray-500 dark:text-gray-400 w-full">
					{$i18n.t('Your account status is currently pending activation.')}<br />
					{$i18n.t(
						'To access the WebUI, please reach out to the administrator. Admins can manage user statuses from the Admin Panel.'
					)}
				</p>

				{#if adminDetails}
					<div class="mt-4 text-sm font-medium text-gray-700 dark:text-gray-200">
						{$i18n.t('Admin')}: {adminDetails.name} ({adminDetails.email})
					</div>
				{/if}

				<div class="mt-6 flex flex-col items-center gap-2">
					<button
						type="button"
						class="halo-button halo-button--primary relative z-20 min-w-[9rem]"
						on:click={async () => {
							location.href = '/';
						}}
					>
						{$i18n.t('Check Again')}
					</button>

					<button
						type="button"
						class="halo-button halo-button--ghost halo-button--sm"
						on:click={async () => {
							localStorage.removeItem('token');
							location.href = '/auth';
						}}>{$i18n.t('Sign Out')}</button
					>
				</div>
			</div>
		</div>
	</div>
</div>
