<script lang="ts">
	// 两步验证 (TOTP): turn on with an authenticator app, keep one-time recovery codes,
	// turn off or renew the codes with the password and a current code.
	import { getContext, onMount } from 'svelte';
	import { slide } from 'svelte/transition';
	import { quintOut } from 'svelte/easing';
	import { toast } from 'svelte-sonner';
	import qrcode from 'qrcode-generator';

	import {
		disableTotp,
		enableTotp,
		getTotpStatus,
		renewTotpRecoveryCodes,
		startTotpSetup
	} from '$lib/apis/auths';
	import { copyToClipboard } from '$lib/utils';
	import { formatError } from '$lib/utils/format-error';

	const i18n = getContext('i18n');

	type Mode = 'idle' | 'setup' | 'disable' | 'renew';

	let loaded = false;
	let enabled = false;
	let recoveryLeft = 0;
	let mode: Mode = 'idle';
	let busy = false;

	let secret = '';
	let otpauthUrl = '';
	let qrSrc = '';
	let password = '';
	let code = '';
	let recoveryCodes: string[] = [];

	const refresh = async () => {
		const status = await getTotpStatus(localStorage.token).catch(() => null);
		if (status) {
			enabled = status.enabled;
			recoveryLeft = status.recovery_codes_left;
		}
		loaded = true;
	};

	onMount(refresh);

	const reset = () => {
		mode = 'idle';
		secret = '';
		otpauthUrl = '';
		qrSrc = '';
		password = '';
		code = '';
	};

	const errorText = (error: unknown) =>
		error === 'TOTP_INVALID'
			? $i18n.t('That code is wrong or already used. Wait for the next one and try again.')
			: formatError(error);

	const beginSetup = async () => {
		busy = true;
		try {
			const setup = await startTotpSetup(localStorage.token);
			secret = setup.secret;
			otpauthUrl = setup.otpauth_url;
			const qr = qrcode(0, 'M');
			qr.addData(otpauthUrl);
			qr.make();
			qrSrc = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
				qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true })
			)}`;
			recoveryCodes = [];
			mode = 'setup';
		} catch (error) {
			toast.error(errorText(error));
		} finally {
			busy = false;
		}
	};

	const confirm = async () => {
		if (busy || !password || !code.trim()) return;
		busy = true;
		try {
			if (mode === 'setup') {
				recoveryCodes = (await enableTotp(localStorage.token, password, code.trim()))
					.recovery_codes;
				toast.success($i18n.t('Two-step sign-in is on. Other devices were signed out.'));
			} else if (mode === 'disable') {
				await disableTotp(localStorage.token, password, code.trim());
				recoveryCodes = [];
				toast.success($i18n.t('Two-step sign-in is off.'));
			} else if (mode === 'renew') {
				recoveryCodes = (await renewTotpRecoveryCodes(localStorage.token, password, code.trim()))
					.recovery_codes;
				toast.success($i18n.t('New recovery codes made; the old ones no longer work.'));
			}
			reset();
			await refresh();
		} catch (error) {
			toast.error(errorText(error));
			code = '';
		} finally {
			busy = false;
		}
	};

	const groupedSecret = (value: string) => value.replace(/(.{4})/g, '$1 ').trim();

	const downloadCodes = () => {
		const blob = new Blob(
			[`HaloWebUI recovery codes (each works once)\n\n${recoveryCodes.join('\n')}\n`],
			{ type: 'text/plain' }
		);
		const link = document.createElement('a');
		link.href = URL.createObjectURL(blob);
		link.download = 'halowebui-recovery-codes.txt';
		link.click();
		URL.revokeObjectURL(link.href);
	};
</script>

<div class="glass-item p-4">
	<div class="flex items-center justify-between gap-3">
		<div class="min-w-0">
			<div class="text-xs font-medium text-gray-500 dark:text-gray-400">
				{$i18n.t('Two-step sign-in')}
			</div>
			<div class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
				{#if !loaded}
					…
				{:else if enabled}
					{$i18n.t(
						'On: signing in with the password also needs a code from your authenticator app.'
					)}
					{$i18n.t('{{count}} recovery codes left.', { count: recoveryLeft })}
				{:else}
					{$i18n.t('Off: the password alone signs in. Turn it on to also ask for a 6-digit code.')}
				{/if}
			</div>
		</div>
		{#if loaded && mode === 'idle'}
			{#if enabled}
				<div class="flex shrink-0 flex-wrap justify-end gap-1.5">
					<button
						class="text-xs px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition font-medium"
						type="button"
						on:click={() => (mode = 'renew')}
					>
						{$i18n.t('New recovery codes')}
					</button>
					<button
						class="text-xs px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition font-medium"
						type="button"
						on:click={() => (mode = 'disable')}
					>
						{$i18n.t('Turn off')}
					</button>
				</div>
			{:else}
				<button
					class="shrink-0 text-xs px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition font-medium disabled:opacity-50"
					type="button"
					disabled={busy}
					on:click={beginSetup}
				>
					{$i18n.t('Turn on')}
				</button>
			{/if}
		{/if}
	</div>

	{#if recoveryCodes.length > 0}
		<div
			transition:slide={{ duration: 200, easing: quintOut }}
			class="mt-3 rounded-xl border border-amber-300/60 bg-amber-50/70 p-3 dark:border-amber-500/30 dark:bg-amber-500/10"
		>
			<div class="text-xs font-medium text-amber-800 dark:text-amber-300">
				{$i18n.t(
					'Save these recovery codes now. Each one signs in once if you lose the authenticator; they are not shown again.'
				)}
			</div>
			<div
				class="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-sm text-gray-800 dark:text-gray-100"
			>
				{#each recoveryCodes as recovery}
					<span>{recovery}</span>
				{/each}
			</div>
			<div class="mt-2 flex flex-wrap justify-end gap-1.5">
				<button
					class="halo-button"
					type="button"
					on:click={() => {
						copyToClipboard(recoveryCodes.join('\n'));
						toast.success($i18n.t('Copied'));
					}}
				>
					{$i18n.t('Copy')}
				</button>
				<button class="halo-button" type="button" on:click={downloadCodes}>
					{$i18n.t('Download')}
				</button>
				<button
					class="halo-button halo-button--primary"
					type="button"
					on:click={() => (recoveryCodes = [])}
				>
					{$i18n.t('I saved them')}
				</button>
			</div>
		</div>
	{/if}

	{#if mode !== 'idle'}
		<form
			transition:slide={{ duration: 200, easing: quintOut }}
			class="mt-3 space-y-3"
			on:submit|preventDefault={confirm}
		>
			{#if mode === 'setup'}
				<div class="flex flex-col gap-3 sm:flex-row sm:items-start">
					{#if qrSrc}
						<img
							src={qrSrc}
							alt=""
							class="mx-auto block w-40 shrink-0 rounded-lg bg-white p-1 sm:mx-0"
						/>
					{/if}
					<div class="min-w-0 space-y-2 text-xs text-gray-500 dark:text-gray-400">
						<div>
							{$i18n.t(
								'Scan the code with an authenticator app (Google Authenticator, Microsoft Authenticator, Aegis…). On this phone, open it in the app or enter the key by hand.'
							)}
						</div>
						<div class="flex items-center gap-2">
							<code
								class="break-all rounded bg-gray-100 px-2 py-1 font-mono text-sm text-gray-800 dark:bg-gray-800 dark:text-gray-100"
							>
								{groupedSecret(secret)}
							</code>
							<button
								class="shrink-0 underline hover:text-gray-700 dark:hover:text-gray-200"
								type="button"
								on:click={() => {
									copyToClipboard(secret);
									toast.success($i18n.t('Copied'));
								}}
							>
								{$i18n.t('Copy')}
							</button>
						</div>
						<a
							class="inline-block underline hover:text-gray-700 dark:hover:text-gray-200"
							href={otpauthUrl}
						>
							{$i18n.t('Open in the authenticator app')}
						</a>
					</div>
				</div>
			{/if}

			<div class="grid grid-cols-1 gap-3 md:grid-cols-2">
				<div>
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">
						{$i18n.t('Current Password')}
					</div>
					<input
						type="password"
						class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input"
						bind:value={password}
						autocomplete="current-password"
						required
					/>
				</div>
				<div>
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">
						{mode === 'setup'
							? $i18n.t('Code shown in the app')
							: $i18n.t('Code from the app, or a recovery code')}
					</div>
					<input
						type="text"
						class="w-full py-2 px-3 text-sm tracking-widest dark:text-gray-300 glass-input"
						bind:value={code}
						inputmode={mode === 'setup' ? 'numeric' : 'text'}
						autocomplete="one-time-code"
						maxlength="16"
						required
					/>
				</div>
			</div>

			<div class="flex justify-end gap-1.5">
				<button class="halo-button" type="button" on:click={reset}>{$i18n.t('Cancel')}</button>
				<button
					class="halo-button {mode === 'disable'
						? 'halo-button--danger'
						: 'halo-button--primary'} disabled:opacity-50"
					type="submit"
					disabled={busy || !password || !code.trim()}
				>
					{mode === 'setup'
						? $i18n.t('Turn on')
						: mode === 'disable'
							? $i18n.t('Turn off')
							: $i18n.t('New recovery codes')}
				</button>
			</div>
		</form>
	{/if}
</div>
