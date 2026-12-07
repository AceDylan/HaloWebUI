<script lang="ts">
	import { getAdminConfig, updateAdminConfig } from '$lib/apis/auths';
	import Switch from '$lib/components/common/Switch.svelte';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';
	import InlineDirtyActions from './InlineDirtyActions.svelte';
	import { WEBUI_BUILD_HASH, WEBUI_VERSION } from '$lib/constants';
	import { config } from '$lib/stores';
	import { onMount, getContext } from 'svelte';
	import { toast } from 'svelte-sonner';

	const i18n = getContext('i18n');

	export let saveHandler: Function;

	const REPO_URL = 'https://github.com/AceDylan/HaloWebUI';
	let currentVersion = WEBUI_VERSION;

	// Every key from the server is saved back as loaded, including ones with no control here.
	let adminConfig = null;

	// 存储初始状态用于对比
	let initialAdminConfig = null;

	// 追踪保存状态
	let isSaving = false;

	type DirtySections = {
		security: boolean;
		features: boolean;
		system: boolean;
	};

	const EMPTY_DIRTY_SECTIONS: DirtySections = {
		security: false,
		features: false,
		system: false
	};

	let dirtySections: DirtySections = { ...EMPTY_DIRTY_SECTIONS };

	$: currentVersion = $config?.version ?? WEBUI_VERSION;
	// The image's commit (CI passes BUILD_HASH); a dev build has none to link to.
	const buildHash = /^[0-9a-f]{7,40}$/i.test(WEBUI_BUILD_HASH ?? '') ? WEBUI_BUILD_HASH : '';
	const buildCommitUrl = buildHash ? `${REPO_URL}/commit/${buildHash}` : '';

	// 定义区块字段映射
	const sectionFields = {
		security: [
			'DEFAULT_USER_ROLE',
			'ENABLE_SIGNUP',
			'ENABLE_OAUTH_LOGIN',
			'OAUTH_PROVIDER_NAME',
			'OPENID_PROVIDER_URL',
			'OAUTH_CLIENT_ID',
			'OAUTH_CLIENT_SECRET',
			'OAUTH_SCOPES',
			'ENABLE_OAUTH_SIGNUP',
			'OAUTH_MERGE_ACCOUNTS_BY_EMAIL',
			'OAUTH_ALLOWED_DOMAINS',
			'ENABLE_API_KEY',
			'ENABLE_API_KEY_ENDPOINT_RESTRICTIONS',
			'API_KEY_ALLOWED_ENDPOINTS',
			'JWT_EXPIRES_IN'
		],
		features: ['ENABLE_USER_WEBHOOKS'],
		system: ['WEBUI_URL']
	};

	const cloneConfig = (value: typeof adminConfig) => JSON.parse(JSON.stringify(value));

	const normalizeAdminConfig = (value: typeof adminConfig) => {
		if (!value) return value;

		return {
			...value,
			ENABLE_OAUTH_LOGIN: value.ENABLE_OAUTH_LOGIN ?? false,
			OAUTH_PROVIDER_NAME: value.OAUTH_PROVIDER_NAME || 'Authentik',
			OPENID_PROVIDER_URL: value.OPENID_PROVIDER_URL || '',
			OAUTH_CLIENT_ID: value.OAUTH_CLIENT_ID || '',
			OAUTH_CLIENT_SECRET: '',
			OAUTH_CLIENT_SECRET_CONFIGURED: value.OAUTH_CLIENT_SECRET_CONFIGURED ?? false,
			OAUTH_SCOPES: value.OAUTH_SCOPES || 'openid email profile',
			ENABLE_OAUTH_SIGNUP: value.ENABLE_OAUTH_SIGNUP ?? true,
			OAUTH_MERGE_ACCOUNTS_BY_EMAIL: value.OAUTH_MERGE_ACCOUNTS_BY_EMAIL ?? false,
			OAUTH_ALLOWED_DOMAINS: value.OAUTH_ALLOWED_DOMAINS || '*',
			OPENID_REDIRECT_URI: value.OPENID_REDIRECT_URI || ''
		};
	};

	// 计算各区块的 dirty 状态
	const getDirtySections = (
		currentAdminConfig: typeof adminConfig,
		currentInitialAdminConfig: typeof initialAdminConfig
	): DirtySections => {
		if (!currentInitialAdminConfig || !currentAdminConfig) return { ...EMPTY_DIRTY_SECTIONS };

		const dirty: DirtySections = { ...EMPTY_DIRTY_SECTIONS };

		for (const [section, fields] of Object.entries(sectionFields)) {
			for (const field of fields) {
				if (
					JSON.stringify(currentAdminConfig[field]) !==
					JSON.stringify(currentInitialAdminConfig[field])
				) {
					dirty[section as keyof DirtySections] = true;
					break;
				}
			}
		}

		return dirty;
	};

	// 响应式计算
	$: dirtySections = getDirtySections(adminConfig, initialAdminConfig);

	// 恢复到初始状态（按区块）
	const resetSectionChanges = (section: keyof DirtySections) => {
		if (!initialAdminConfig || !adminConfig) return;

		const fields = sectionFields[section];
		if (fields) {
			for (const field of fields) {
				adminConfig[field] = JSON.parse(JSON.stringify(initialAdminConfig[field]));
			}
			adminConfig = adminConfig;
		}
	};

	const updateHandler = async () => {
		isSaving = true;

		try {
			const res = await updateAdminConfig(localStorage.token, adminConfig);

			if (res) {
				adminConfig = normalizeAdminConfig(res);
				initialAdminConfig = cloneConfig(adminConfig);
				await saveHandler?.();
			} else {
				toast.error($i18n.t('Failed to update settings'));
			}
		} catch (error) {
			const message =
				typeof error === 'string'
					? error
					: error && typeof error === 'object' && 'message' in error
						? String(error.message)
						: $i18n.t('Failed to update settings');
			toast.error(message);
		} finally {
			isSaving = false;
		}
	};

	onMount(async () => {
		adminConfig = normalizeAdminConfig(await getAdminConfig(localStorage.token));
		initialAdminConfig = cloneConfig(adminConfig);
	});
</script>

<form
	class="flex h-full min-h-0 flex-col text-sm"
	on:submit|preventDefault={async () => {
		await updateHandler();
	}}
>
	<div class="h-full space-y-6 overflow-y-auto scrollbar-hidden">
		{#if adminConfig !== null}
			<div class="max-w-6xl mx-auto">
			<div class="space-y-6 pb-4">
			<section
				class="glass-section p-5 space-y-4"
			>
				<!-- Identity + inline links -->
				<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<!-- Left: Logo + Name + Version + Badge -->
					<div class="flex items-center gap-3 min-w-0 flex-wrap">
						<div
							class="glass-icon-badge bg-gray-100 dark:bg-gray-800/50"
						>
							<svg
								width="18"
								height="18"
								viewBox="0 0 120 120"
								xmlns="http://www.w3.org/2000/svg"
							>
								<path
									d="M60 17 A43 43 0 1 1 17 60"
									fill="none"
									stroke="currentColor"
									stroke-width="14"
									stroke-linecap="round"
									class="text-gray-500 dark:text-gray-400"
								/>
								<circle cx="60" cy="60" r="13" fill="currentColor" class="text-gray-500 dark:text-gray-400" />
							</svg>
						</div>
						<div class="flex items-center gap-2 flex-wrap">
							<span
								class="text-base font-semibold text-gray-800 dark:text-gray-100 whitespace-nowrap"
							>
								Halo WebUI
							</span>
							<span class="text-sm font-medium text-gray-400 dark:text-gray-500 whitespace-nowrap"
								>v{currentVersion}</span
							>
							{#if buildCommitUrl}
								<!-- The deployed commit, visible without hover (phones have none). -->
								<a
									href={buildCommitUrl}
									target="_blank"
									rel="noopener"
									class="font-mono text-xs text-gray-500 underline decoration-dotted underline-offset-2 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100"
									title={buildHash}
									data-testid="build-commit"
								>
									{buildHash.slice(0, 8)}
								</a>
							{/if}
						</div>
					</div>

					<!-- Right: Inline quick links -->
					<div class="flex items-center gap-1 text-xs shrink-0">
						<a
							href={REPO_URL}
							rel="noopener"
							target="_blank"
							class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 hover:bg-gray-100 dark:hover:bg-gray-700/40 transition-colors"
						>
							<svg
								xmlns="http://www.w3.org/2000/svg"
								viewBox="0 0 24 24"
								fill="currentColor"
								class="w-3.5 h-3.5"
							>
								<path
									fill-rule="evenodd"
									d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
									clip-rule="evenodd"
								/>
							</svg>
							GitHub
						</a>
						<span class="text-gray-300 dark:text-gray-600 select-none">·</span>
						<a
							href={`${REPO_URL}/commits/main`}
							rel="noopener"
							target="_blank"
							class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-gray-500 dark:text-gray-400 hover:text-orange-600 dark:hover:text-orange-400 hover:bg-orange-50 dark:hover:bg-orange-900/15 transition-colors"
						>
							<svg
								xmlns="http://www.w3.org/2000/svg"
								viewBox="0 0 20 20"
								fill="currentColor"
								class="w-3.5 h-3.5"
							>
								<path
									fill-rule="evenodd"
									d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a.75.75 0 000 1.5h.253a.25.25 0 01.244.304l-.459 2.066A1.75 1.75 0 0010.747 15H11a.75.75 0 000-1.5h-.253a.25.25 0 01-.244-.304l.459-2.066A1.75 1.75 0 009.253 9H9z"
									clip-rule="evenodd"
								/>
							</svg>
							提交记录
						</a>
					</div>
				</div>
			</section>
				<!-- ====== Identity & Security ====== -->
				<section
					class="scroll-mt-2 p-5 space-y-5 transition-all duration-300 {dirtySections.security
						? 'glass-section glass-section-dirty'
						: 'glass-section'}"
				>
					<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
						<div class="flex items-center gap-3">
							<div class="glass-icon-badge bg-violet-50 dark:bg-violet-950/30">
								<svg
									xmlns="http://www.w3.org/2000/svg"
									viewBox="0 0 24 24"
									fill="currentColor"
									class="size-[18px] text-violet-500 dark:text-violet-400"
								>
									<path
										fill-rule="evenodd"
										d="M12 1.5a5.25 5.25 0 00-5.25 5.25v3a3 3 0 00-3 3v6.75a3 3 0 003 3h10.5a3 3 0 003-3v-6.75a3 3 0 00-3-3v-3c0-2.9-2.35-5.25-5.25-5.25zm3.75 8.25v-3a3.75 3.75 0 10-7.5 0v3h7.5z"
										clip-rule="evenodd"
									/>
								</svg>
							</div>
							<div class="text-base font-semibold text-gray-800 dark:text-gray-100">
								{$i18n.t('Identity & Security')}
							</div>
						</div>

						<InlineDirtyActions
							dirty={dirtySections.security}
							saving={isSaving}
							on:reset={() => resetSectionChanges('security')}
						/>
					</div>

					<div class="space-y-5">
						<div class="space-y-3">
							<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">
								{$i18n.t('User Registration')}
							</div>
							<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
								<div class="flex items-center justify-between glass-item px-4 py-3">
									<div class="text-sm font-medium">{$i18n.t('Enable New Sign Ups')}</div>
									<Switch bind:state={adminConfig.ENABLE_SIGNUP} />
								</div>
								<!-- The role self-registered accounts get; it only matters while sign-ups are on -->
								{#if adminConfig.ENABLE_SIGNUP}
									<div class="glass-item px-4 py-3">
										<div class="flex items-center justify-between">
											<div class="text-sm font-medium">{$i18n.t('Default User Role')}</div>
											<HaloSelect
												bind:value={adminConfig.DEFAULT_USER_ROLE}
												placeholder={$i18n.t('Select a role')}
												options={[
													{ value: 'pending', label: $i18n.t('pending') },
													{ value: 'user', label: $i18n.t('user') },
													{ value: 'admin', label: $i18n.t('admin') }
												]}
												className="w-fit"
											/>
										</div>
									</div>
								{/if}
							</div>
						</div>

						<div class="space-y-3">
							<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">
								{$i18n.t('API Keys')}
							</div>
							<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
								<div
									class="flex items-center justify-between glass-item px-4 py-3"
								>
									<div class="text-sm font-medium">{$i18n.t('Enable API Key')}</div>
									<Switch bind:state={adminConfig.ENABLE_API_KEY} />
								</div>
								{#if adminConfig?.ENABLE_API_KEY}
									<div
										class="flex items-center justify-between glass-item px-4 py-3"
									>
										<div class="text-sm font-medium">
											{$i18n.t('API Key Endpoint Restrictions')}
										</div>
										<Switch bind:state={adminConfig.ENABLE_API_KEY_ENDPOINT_RESTRICTIONS} />
									</div>
								{/if}
							</div>

							{#if adminConfig?.ENABLE_API_KEY && adminConfig?.ENABLE_API_KEY_ENDPOINT_RESTRICTIONS}
								<div
									class="glass-item p-4"
								>
									<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">
										{$i18n.t('Allowed Endpoints')}
									</div>
									<input
										class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input"
										type="text"
										placeholder={`e.g.) /api/v1/messages, /api/v1/channels`}
										bind:value={adminConfig.API_KEY_ALLOWED_ENDPOINTS}
									/>
								</div>
							{/if}
						</div>

						<div class="space-y-3">
							<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">
								{$i18n.t('Session Security')}
							</div>
							<div
								class="glass-item p-4"
							>
								<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">
									{$i18n.t('JWT Expiration')}
								</div>
								<input
									class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input"
									type="text"
									placeholder={`e.g.) "30m","1h", "10d".`}
									bind:value={adminConfig.JWT_EXPIRES_IN}
								/>
								<div class="mt-1.5 text-xs text-gray-400 dark:text-gray-500">
									{$i18n.t('单位 s、m、h、d、w，例如 30d')}
								</div>
							</div>
						</div>
					</div>
				</section>

				<!-- ====== Application Features ====== -->
				<section
					class="scroll-mt-2 p-5 space-y-5 transition-all duration-300 {dirtySections.features
						? 'glass-section glass-section-dirty'
						: 'glass-section'}"
				>
					<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
						<div class="flex items-center gap-3">
							<div class="glass-icon-badge bg-emerald-50 dark:bg-emerald-950/30">
								<svg
									xmlns="http://www.w3.org/2000/svg"
									viewBox="0 0 24 24"
									fill="currentColor"
									class="size-[18px] text-emerald-500 dark:text-emerald-400"
								>
									<path
										fill-rule="evenodd"
										d="M3 6a3 3 0 013-3h2.25a3 3 0 013 3v2.25a3 3 0 01-3 3H6a3 3 0 01-3-3V6zm9.75 0a3 3 0 013-3H18a3 3 0 013 3v2.25a3 3 0 01-3 3h-2.25a3 3 0 01-3-3V6zM3 15.75a3 3 0 013-3h2.25a3 3 0 013 3V18a3 3 0 01-3 3H6a3 3 0 01-3-3v-2.25zm9.75 0a3 3 0 013-3H18a3 3 0 013 3V18a3 3 0 01-3 3h-2.25a3 3 0 01-3-3v-2.25z"
										clip-rule="evenodd"
									/>
								</svg>
							</div>
							<div class="text-base font-semibold text-gray-800 dark:text-gray-100">
								{$i18n.t('App Features')}
							</div>
						</div>

						<InlineDirtyActions
							dirty={dirtySections.features}
							saving={isSaving}
							on:reset={() => resetSectionChanges('features')}
						/>
					</div>

					<div class="space-y-3">
						<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">
							{$i18n.t('Features')}
						</div>
						<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
							<div class="flex items-center justify-between glass-item px-4 py-3">
								<div class="text-sm font-medium">{$i18n.t('Enable User Webhooks')}</div>
								<Switch bind:state={adminConfig.ENABLE_USER_WEBHOOKS} />
							</div>
						</div>
					</div>
				</section>

				<!-- ====== System Settings ====== -->
				<section
					class="scroll-mt-2 p-5 space-y-5 transition-all duration-300 {dirtySections.system
						? 'glass-section glass-section-dirty'
						: 'glass-section'}"
				>
					<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
						<div class="flex items-center gap-3">
							<div class="glass-icon-badge bg-blue-50 dark:bg-blue-950/30">
								<svg
									xmlns="http://www.w3.org/2000/svg"
									viewBox="0 0 24 24"
									fill="currentColor"
									class="size-[18px] text-blue-500 dark:text-blue-400"
								>
									<path
										fill-rule="evenodd"
										d="M2.25 6a3 3 0 013-3h13.5a3 3 0 013 3v12a3 3 0 01-3 3H5.25a3 3 0 01-3-3V6zm3.97.97a.75.75 0 011.06 0l2.25 2.25a.75.75 0 010 1.06l-2.25 2.25a.75.75 0 01-1.06-1.06l1.72-1.72-1.72-1.72a.75.75 0 010-1.06zm4.28 4.28a.75.75 0 000 1.5h3a.75.75 0 000-1.5h-3z"
										clip-rule="evenodd"
									/>
								</svg>
							</div>
							<div class="text-base font-semibold text-gray-800 dark:text-gray-100">
								{$i18n.t('System Connections')}
							</div>
						</div>

						<InlineDirtyActions
							dirty={dirtySections.system}
							saving={isSaving}
							on:reset={() => resetSectionChanges('system')}
						/>
					</div>

					<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
						<div
							class="glass-item p-4"
						>
							<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('WebUI URL')}</div>
							<input
								class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input"
								type="text"
								placeholder={`e.g.) "http://localhost:3000"`}
								bind:value={adminConfig.WEBUI_URL}
							/>
							<div class="mt-1.5 text-xs text-gray-400 dark:text-gray-500">
								{$i18n.t(
									'Enter the public URL of your WebUI. This URL will be used to generate links in the notifications.'
								)}
							</div>
						</div>
					</div>
				</section>
				</div>
			</div>
		{/if}
	</div>

</form>
