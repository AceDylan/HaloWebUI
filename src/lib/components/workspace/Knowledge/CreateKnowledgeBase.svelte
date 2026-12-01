<script>
	import { guardUnsavedChanges } from '$lib/utils/unsaved-guard';
	import { goto } from '$app/navigation';
	import { getContext, onMount, tick } from 'svelte';
	const i18n = getContext('i18n');

	import { createNewKnowledge, getKnowledgeBases } from '$lib/apis/knowledge';
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import { knowledge, user } from '$lib/stores';
	import InlineDirtyActions from '$lib/components/admin/Settings/InlineDirtyActions.svelte';
	import { cloneSettingsSnapshot, isSettingsSnapshotEqual } from '$lib/utils/settings-dirty';
	import AccessControl from '../common/AccessControl.svelte';

	let loading = false;
	export let showBackButton = true;
	export let showIntro = true;

	let name = '';
	let description = '';
	const normalizeAccessControl = (value) =>
		value === null
			? null
			: {
					read: {
						group_ids: value?.read?.group_ids ?? [],
						user_ids: value?.read?.user_ids ?? []
					},
					write: {
						group_ids: value?.write?.group_ids ?? [],
						user_ids: value?.write?.user_ids ?? []
					}
				};

	let accessControl = normalizeAccessControl({});
	let loaded = false;
	let initialSnapshot = null;
	let snapshot = null;
	let dirty = false;
	// leaving with unsaved changes asks first (not while a save is navigating away)
	guardUnsavedChanges(() => dirty && !loading);

	const buildSnapshot = () => ({
		name,
		description,
		accessControl: cloneSettingsSnapshot(accessControl)
	});

	$: {
		name;
		description;
		accessControl;
		snapshot = buildSnapshot();
	}
	$: dirty =
		loaded &&
		!!snapshot &&
		!!initialSnapshot &&
		!isSettingsSnapshotEqual(snapshot, initialSnapshot);

	const submitHandler = async () => {
		loading = true;

		if (name.trim() === '' || description.trim() === '') {
			toast.error($i18n.t('Please fill in all fields.'));
			name = '';
			description = '';
			loading = false;
			return;
		}

		const res = await createNewKnowledge(
			localStorage.token,
			name,
			description,
			accessControl
		).catch((e) => {
			toast.error(formatError(e));
		});

		if (res) {
			toast.success($i18n.t('Knowledge created successfully.'));
			knowledge.set(await getKnowledgeBases(localStorage.token));
			goto(`/workspace/knowledge/${res.id}`);
		}

		loading = false;
	};

	const handleReset = () => {
		if (!initialSnapshot) return;
		const next = cloneSettingsSnapshot(initialSnapshot);
		name = next.name;
		description = next.description;
		accessControl = next.accessControl;
	};

	onMount(async () => {
		await tick();
		loaded = true;
		initialSnapshot = cloneSettingsSnapshot(buildSnapshot());
	});
</script>

<div class="workspace-section w-full max-h-full">
	{#if showBackButton}
		<button
			class="flex space-x-1"
			on:click={() => {
				goto('/workspace/knowledge');
			}}
		>
			<div class=" self-center">
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 20 20"
					fill="currentColor"
					class="w-4 h-4"
				>
					<path
						fill-rule="evenodd"
						d="M17 10a.75.75 0 01-.75.75H5.612l4.158 3.96a.75.75 0 11-1.04 1.08l-5.5-5.25a.75.75 0 010-1.08l5.5-5.25a.75.75 0 111.04 1.08L5.612 9.25H16.25A.75.75 0 0117 10z"
						clip-rule="evenodd"
					/>
				</svg>
			</div>
			<div class=" self-center font-medium text-sm">{$i18n.t('Back')}</div>
		</button>
	{/if}

	<form
		class="flex flex-col max-w-lg mx-auto mt-10 mb-10"
		on:submit|preventDefault={() => {
			submitHandler();
		}}
	>
		<div class=" w-full flex flex-col justify-center">
			<div class="mb-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
			{#if showIntro}
				<div class=" text-2xl font-medium font-primary mb-2.5">
					{$i18n.t('Create a knowledge base')}
				</div>
			{:else}
				<div></div>
			{/if}

				<InlineDirtyActions
					dirty={dirty}
					saving={loading}
					saveAsSubmit={true}
					align="start"
					on:reset={handleReset}
				/>
			</div>

			<div class="w-full flex flex-col gap-2.5">
				<div class="w-full">
					<div class=" text-sm mb-2">{$i18n.t('What are you working on?')}</div>

					<div class="w-full mt-1">
						<input
							class="w-full rounded-lg py-2 px-4 text-sm bg-gray-50 dark:text-gray-300 dark:bg-gray-850 outline-hidden"
							type="text"
							bind:value={name}
							placeholder={$i18n.t('Name your knowledge base')}
							required
						/>
					</div>
				</div>

				<div>
					<div class="text-sm mb-2">{$i18n.t('What are you trying to achieve?')}</div>

					<div class=" w-full mt-1">
						<textarea
							class="w-full resize-none rounded-lg py-2 px-4 text-sm bg-gray-50 dark:text-gray-300 dark:bg-gray-850 outline-hidden"
							rows="4"
							bind:value={description}
							placeholder={$i18n.t('Describe your knowledge base and objectives')}
							required
						/>
					</div>
				</div>
			</div>
		</div>

		<div class="mt-2">
			<div class="px-3 py-2 bg-gray-50 dark:bg-gray-950 rounded-lg">
					<AccessControl
						bind:accessControl
						accessRoles={['read', 'write']}
						allowPublic={$user?.permissions?.sharing?.public_knowledge || $user?.role === 'admin'}
						allowUserSelection={$user?.role === 'admin'}
					/>
			</div>
		</div>

		<div class="flex justify-end mt-2">
			<div>
				<button
					class=" text-sm px-4 py-2 transition rounded-lg {loading
						? ' cursor-not-allowed bg-gray-100 dark:bg-gray-800'
						: ' bg-gray-50 hover:bg-gray-100 dark:bg-gray-850 dark:hover:bg-gray-800'} flex items-center"
					type="submit"
					disabled={loading}
				>
					<div class=" self-center font-medium">{$i18n.t('Create Knowledge')}</div>

					{#if loading}
						<div class="ml-1.5 self-center">
							<svg
								class=" w-4 h-4"
								viewBox="0 0 24 24"
								fill="currentColor"
								xmlns="http://www.w3.org/2000/svg"
								><style>
									.spinner_ajPY {
										transform-origin: center;
										animation: spinner_AtaB 0.75s infinite linear;
									}
									@keyframes spinner_AtaB {
										100% {
											transform: rotate(360deg);
										}
									}
								</style><path
									d="M12,1A11,11,0,1,0,23,12,11,11,0,0,0,12,1Zm0,19a8,8,0,1,1,8-8A8,8,0,0,1,12,20Z"
									opacity=".25"
								/><path
									d="M10.14,1.16a11,11,0,0,0-9,8.92A1.59,1.59,0,0,0,2.46,12,1.52,1.52,0,0,0,4.11,10.7a8,8,0,0,1,6.66-6.61A1.42,1.42,0,0,0,12,2.69h0A1.57,1.57,0,0,0,10.14,1.16Z"
									class="spinner_ajPY"
								/></svg
							>
						</div>
					{/if}
				</button>
			</div>
		</div>
	</form>
</div>
