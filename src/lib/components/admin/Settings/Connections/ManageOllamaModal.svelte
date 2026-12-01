<script lang="ts">
	import HaloDialogHeader from '$lib/components/common/HaloDialogHeader.svelte';
	import { toast } from 'svelte-sonner';
	import { getContext, onMount } from 'svelte';
	const i18n = getContext('i18n');

	import Modal from '$lib/components/common/Modal.svelte';
	import ManageOllama from '../Models/Manage/ManageOllama.svelte';

	export let show = false;
	export let urlIdx: number | null = null;
</script>

<Modal size="sm" bind:show>
	<div>
		<HaloDialogHeader className="pb-2" onClose={() => (show = false)}>
			{$i18n.t('Manage Ollama')}
		</HaloDialogHeader>

		<div class="flex flex-col md:flex-row w-full px-5 pb-4 md:space-x-4 dark:text-gray-200">
			<ManageOllama {urlIdx} />
		</div>
	</div>
</Modal>
