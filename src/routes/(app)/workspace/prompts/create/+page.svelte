<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import { goto } from '$app/navigation';
	import { prompts, user } from '$lib/stores';
	import { onMount, tick, getContext } from 'svelte';

	const i18n = getContext('i18n');

	import { createNewPrompt, getPrompts } from '$lib/apis/prompts';
	import PromptEditor from '$lib/components/workspace/Prompts/PromptEditor.svelte';
	import WorkspaceSubpageHeader from '$lib/components/workspace/shell/WorkspaceSubpageHeader.svelte';

	let prompt = null;
	const createPrivateAccessControl = () => ({
		read: {
			group_ids: [],
			user_ids: []
		},
		write: {
			group_ids: [],
			user_ids: []
		}
	});
	$: defaultAccessControl =
		$user?.permissions?.sharing?.public_prompts || $user?.role === 'admin'
			? null
			: createPrivateAccessControl();
	const onSubmit = async (_prompt) => {
		const prompt = await createNewPrompt(localStorage.token, _prompt).catch((error) => {
			toast.error(formatError(error));
			return null;
		});

		if (prompt) {
			toast.success($i18n.t('Prompt created successfully'));

			await prompts.set(await getPrompts(localStorage.token));
			await goto('/workspace/prompts');
		}
	};

	onMount(async () => {
		window.addEventListener('message', async (event) => {
			if (
				!['https://openwebui.com', 'https://www.openwebui.com', 'http://localhost:5173'].includes(
					event.origin
				)
			)
				return;
			const _prompt = JSON.parse(event.data);
			console.log(_prompt);

				prompt = {
					name: _prompt.name || _prompt.title || '',
					command: _prompt.command,
					content: _prompt.content,
					tags: _prompt.tags ?? [],
					access_control: defaultAccessControl
				};
			});

		if (window.opener ?? false) {
			window.opener.postMessage('loaded', '*');
		}

		if (sessionStorage.prompt) {
			const _prompt = JSON.parse(sessionStorage.prompt);

				prompt = {
					name: _prompt.name || _prompt.title || '',
					command: _prompt.command ?? '',
					content: _prompt.content ?? '',
					tags: _prompt.tags ?? [],
					access_control: defaultAccessControl,
					data: _prompt.data ?? null,
					attachments: Array.isArray(_prompt.attachments) ? _prompt.attachments : [],
					missing_file_count: Number(_prompt.missing_file_count ?? 0) || 0
				};
			sessionStorage.removeItem('prompt');
		}
	});
</script>

{#key prompt}
	<div class="space-y-4">
		<WorkspaceSubpageHeader
			backHref="/workspace/prompts"
			titleKey="Create Workspace Prompt"
			descKey="Draft a reusable slash prompt with tags and access rules for your workspace."
		/>
		<PromptEditor {prompt} {onSubmit} />
	</div>
{/key}
