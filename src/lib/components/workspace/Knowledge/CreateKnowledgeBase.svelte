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
	import Spinner from '$lib/components/common/Spinner.svelte';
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
				<div class="text-2xl font-semibold font-display tracking-tight mb-2.5">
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

			<div class="glass-item w-full flex flex-col gap-3 p-4">
				<div class="w-full">
					<div class="text-sm font-medium mb-1.5">{$i18n.t('What are you working on?')}</div>

					<div class="w-full mt-1">
						<input
							class="glass-input w-full px-3.5 py-2 text-sm"
							type="text"
							bind:value={name}
							placeholder={$i18n.t('Name your knowledge base')}
							required
						/>
					</div>
				</div>

				<div>
					<div class="text-sm font-medium mb-1.5">{$i18n.t('What are you trying to achieve?')}</div>

					<div class=" w-full mt-1">
						<textarea
							class="glass-input w-full resize-none px-3.5 py-2 text-sm"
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
			<div class="glass-item p-4">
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
				<button class="halo-button halo-button--primary" type="submit" disabled={loading}>
					{$i18n.t('Create Knowledge')}
					{#if loading}
						<Spinner className="size-4" />
					{/if}
				</button>
			</div>
		</div>
	</form>
</div>
