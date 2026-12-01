<script lang="ts">
	import HaloDialogHeader from '$lib/components/common/HaloDialogHeader.svelte';
	import { getContext, onMount } from 'svelte';
	import { models, config, toolServers, tools, skills } from '$lib/stores';

	import { toast } from 'svelte-sonner';
	import { deleteSharedChatById, getChatById, shareChatById } from '$lib/apis/chats';
	import { copyToClipboard } from '$lib/utils';

	import Modal from '../common/Modal.svelte';
	import Link from '../icons/Link.svelte';
	import Collapsible from '../common/Collapsible.svelte';

	export let show = false;
	export let selectedToolIds = [];
	export let selectedSkillIds = [];

	let selectedTools = [];
	let selectedSkills = [];

	$: selectedTools = ($tools ?? []).filter((tool) => selectedToolIds.includes(tool.id));
	$: selectedSkills = ($skills ?? []).filter((skill) => selectedSkillIds.includes(skill.id));

	const i18n = getContext('i18n');
</script>

<Modal bind:show size="md">
	<div>
		<HaloDialogHeader onClose={() => {
					show = false;
				}}>{$i18n.t('Selected Tools & Skills')}</HaloDialogHeader>

		{#if selectedTools.length > 0}
			{#if $toolServers.length > 0}
				<div class=" flex justify-between dark:text-gray-300 px-5 pb-1">
					<div class=" text-base font-medium self-center">{$i18n.t('Tools')}</div>
				</div>
			{/if}

			<div class="px-5 pb-3 w-full flex flex-col justify-center">
				<div class=" text-sm dark:text-gray-300 mb-1">
					{#each selectedTools as tool}
						<Collapsible buttonClassName="w-full mb-0.5">
							<div>
								<div class="flex items-center gap-1.5 text-sm font-medium dark:text-gray-100 text-gray-800">
									<span>{tool?.name}</span>
									{#if tool?.meta?.source === 'shared'}
										<span class="rounded-full bg-emerald-100 px-1.5 py-0.5 text-2xs font-medium text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300">
											共享
										</span>
									{/if}
								</div>

								{#if tool?.meta?.description}
									<div class="text-xs text-gray-500">
										{tool?.meta?.description}
									</div>
								{/if}
								{#if tool?.meta?.source === 'shared' && tool?.meta?.owner_name}
									<div class="text-xs text-gray-500">
										管理员：{tool?.meta?.owner_name}
									</div>
								{/if}
							</div>

							<!-- <div slot="content">
							{JSON.stringify(tool, null, 2)}
						</div> -->
						</Collapsible>
					{/each}
				</div>
			</div>
		{/if}

		{#if selectedSkills.length > 0}
			<div class="flex justify-between dark:text-gray-300 px-5 pb-1">
				<div class="text-base font-medium self-center">{$i18n.t('Skills')}</div>
			</div>

			<div class="px-5 pb-3 w-full flex flex-col justify-center">
				<div class="text-sm dark:text-gray-300 mb-1">
					{#each selectedSkills as skill}
						<Collapsible buttonClassName="w-full mb-0.5">
							<div>
								<div class="flex items-center gap-1.5 text-sm font-medium dark:text-gray-100 text-gray-800">
									<span>{skill?.name}</span>
									{#if skill?.meta?.runtime?.mode === 'runnable'}
										<span class="rounded-full bg-amber-100 px-1.5 py-0.5 text-2xs font-medium text-amber-700 dark:bg-amber-950/30 dark:text-amber-300">
											可执行
										</span>
									{/if}
								</div>

								{#if skill?.description}
									<div class="text-xs text-gray-500">
										{skill?.description}
									</div>
								{/if}
							</div>
						</Collapsible>
					{/each}
				</div>
			</div>
		{/if}

		{#if $toolServers.length > 0}
			<div class=" flex justify-between dark:text-gray-300 px-5 pb-0.5">
				<div class=" text-base font-medium self-center">{$i18n.t('Tool Servers')}</div>
			</div>

			<div class="px-5 pb-5 w-full flex flex-col justify-center">
				<div class=" text-xs text-gray-600 dark:text-gray-300 mb-2">
					{$i18n.t('Open WebUI can use tools provided by any OpenAPI server.')} <br /><a
						class="underline"
						href="https://github.com/open-webui/openapi-servers"
						target="_blank">{$i18n.t('Learn more about OpenAPI tool servers.')}</a
					>
				</div>
				<div class=" text-sm dark:text-gray-300 mb-1">
					{#each $toolServers as toolServer}
						<Collapsible buttonClassName="w-full" chevron>
							<div>
								<div class="text-sm font-medium dark:text-gray-100 text-gray-800">
									{toolServer?.openapi?.info?.title} - v{toolServer?.openapi?.info?.version}
								</div>

								<div class="text-xs text-gray-500">
									{toolServer?.openapi?.info?.description}
								</div>

								<div class="text-xs text-gray-500">
									{toolServer?.url}
								</div>
							</div>

							<div slot="content">
								{#each toolServer?.specs ?? [] as tool_spec}
									<div class="my-1">
										<div class="font-medium text-gray-800 dark:text-gray-100">
											{tool_spec?.name}
										</div>

										<div>
											{tool_spec?.description}
										</div>
									</div>
								{/each}
							</div>
						</Collapsible>
					{/each}
				</div>
			</div>
		{/if}
	</div>
</Modal>
