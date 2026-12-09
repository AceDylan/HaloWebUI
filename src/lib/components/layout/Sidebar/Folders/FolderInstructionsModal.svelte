<script lang="ts">
	// 项目设置: a folder works as a project — instructions, the model a new chat here
	// starts with, knowledge searched for every chat in it, and project memories
	// (backend/open_webui/utils/folder_instructions.py).
	import HaloDialogHeader from '$lib/components/common/HaloDialogHeader.svelte';
	import { getContext, createEventDispatcher, type ComponentType } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';

	import {
		updateFolderProjectById,
		updateFolderSystemPromptById,
		type FolderProject
	} from '$lib/apis/folders';
	import { getKnowledgeBases } from '$lib/apis/knowledge';
	import { knowledge as knowledgeStore, models } from '$lib/stores';
	import { translateWithDefault } from '$lib/i18n';
	import Modal from '$lib/components/common/Modal.svelte';
	import Spinner from '$lib/components/common/Spinner.svelte';

	const i18n = getContext('i18n');
	const dispatch = createEventDispatcher();
	const tr = (key: string, defaultValue: string, options: Record<string, any> = {}) =>
		translateWithDefault($i18n, key, defaultValue, options);

	// Same caps as backend/open_webui/utils/folder_instructions.py.
	const MAX_CHARS = 20000;
	const MAX_MEMORY_CHARS = 1000;
	const MAX_MEMORIES = 50;
	const MAX_KNOWLEDGE = 10;

	export let show = false;
	export let folderId = '';
	export let folderName = '';
	export let systemPrompt: string | null = null;
	export let project: FolderProject | null = null;

	let text = '';
	let model = '';
	let selectedKnowledge: {
		id?: string;
		name?: string;
		description?: string;
		legacy?: boolean;
	}[] = [];
	let memories: { id?: string; content: string; created_at?: number }[] = [];
	let newMemory = '';
	// The picker (and what it pulls in, down to the reply renderer) loads when the dialog
	// opens: this dialog sits in the sidebar, which is part of the first page load.
	let Knowledge: ComponentType | null = null;
	let saving = false;
	let openedFor: string | null = null;

	// Load the saved values each time the dialog opens, not while the person types.
	$: if (show && openedFor !== folderId) {
		openedFor = folderId;
		text = systemPrompt ?? '';
		model = project?.model ?? '';
		selectedKnowledge = (project?.knowledge ?? []).map((item) => ({ ...item }));
		memories = (project?.memories ?? []).map((item) => ({ ...item }));
		newMemory = '';
		void loadKnowledge();
	}
	$: if (!show) {
		openedFor = null;
	}

	// The picker lists $knowledge when it mounts, so it waits for the list.
	const loadKnowledge = async () => {
		const [picker] = await Promise.all([
			Knowledge
				? Promise.resolve(null)
				: import('$lib/components/workspace/Models/Knowledge.svelte').catch(() => null),
			($knowledgeStore ?? []).length === 0
				? getKnowledgeBases(localStorage.token)
						.then((list) => {
							if (Array.isArray(list)) knowledgeStore.set(list);
						})
						.catch(() => null)
				: Promise.resolve()
		]);
		if (picker) Knowledge = picker.default;
	};

	$: chatModels = ($models ?? []).filter(
		(m) => m?.id && !(m?.info?.meta as { hidden?: boolean } | undefined)?.hidden
	);
	// A saved model that is no longer offered still shows, so saving keeps it visible.
	$: modelMissing = Boolean(model) && !chatModels.some((m) => m.id === model);

	const addMemory = () => {
		const content = newMemory.replace(/\s+/g, ' ').trim();
		if (!content) return;
		if (memories.length >= MAX_MEMORIES) {
			toast.error(
				tr('项目记忆最多 {{count}} 条', 'At most {{count}} project memories', {
					count: MAX_MEMORIES
				})
			);
			return;
		}
		memories = [...memories, { content }];
		newMemory = '';
	};

	const save = async () => {
		if (saving) return;
		const value = text.trim();
		const knowledge = selectedKnowledge
			.flatMap((item) =>
				item?.id && !item?.legacy
					? [{ id: item.id, name: item.name, description: item.description }]
					: []
			)
			.slice(0, MAX_KNOWLEDGE);
		if (selectedKnowledge.some((item) => item?.legacy)) {
			toast.warning(
				tr('旧版文档集合不能挂到项目上，已跳过', 'Legacy collections cannot be attached; skipped')
			);
		}
		saving = true;
		try {
			await updateFolderSystemPromptById(localStorage.token, folderId, value === '' ? null : value);
			const updated = await updateFolderProjectById(localStorage.token, folderId, {
				model: model || null,
				knowledge,
				memories
			});
			toast.success(tr('项目设置已保存', 'Project settings saved'));
			dispatch('save', {
				systemPrompt: value === '' ? null : value,
				project: updated?.meta?.project ?? null
			});
			show = false;
		} catch (error) {
			toast.error(formatError(error));
		} finally {
			saving = false;
		}
	};
</script>

<Modal size="lg" bind:show>
	<div>
		<HaloDialogHeader subtitle={folderName} onClose={() => (show = false)}>
			{tr('项目设置', 'Project settings')}
		</HaloDialogHeader>

		<form class="flex flex-col w-full px-5 pb-4 dark:text-gray-200" on:submit|preventDefault={save}>
			<div class="max-h-[min(70dvh,640px)] overflow-y-auto pr-1 flex flex-col gap-5">
				<section>
					<div class="text-sm font-medium">{tr('项目指令', 'Instructions')}</div>
					<div class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
						{tr(
							'这个分组（含子分组）里的每段对话，回答前都会先读这段说明。适合写项目背景、技术栈、回答偏好。',
							'Every chat in this folder (and its sub-folders) reads this before answering. Good for project background, stack and answer preferences.'
						)}
					</div>
					<textarea
						class="mt-2 min-h-[160px] w-full resize-y rounded-xl border border-gray-200 bg-transparent px-3 py-2 text-sm outline-hidden placeholder:text-gray-400 focus:border-gray-300 dark:border-gray-800 dark:placeholder:text-gray-600 dark:focus:border-gray-700"
						bind:value={text}
						maxlength={MAX_CHARS}
						placeholder={tr(
							'例如：这是 HaloWebUI 的开发讨论。前端 Svelte 4 + Tailwind，后端 FastAPI。回答给出文件路径，代码风格跟现有代码一致。',
							'e.g. This is HaloWebUI development. Frontend Svelte 4 + Tailwind, backend FastAPI. Name file paths and match the existing code style.'
						)}
					></textarea>
					<div class="mt-1 flex items-center justify-between text-2xs text-gray-400 tabular-nums">
						<span>{tr('留空保存即清除', 'Save empty to clear')}</span>
						<span>{text.length.toLocaleString()} / {MAX_CHARS.toLocaleString()}</span>
					</div>
				</section>

				<section>
					<label class="text-sm font-medium" for="folder-project-model">
						{tr('默认模型', 'Default model')}
					</label>
					<div class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
						{tr(
							'从分组菜单「在此分组新建对话」时先选这个模型；已有对话不受影响。',
							'A chat started with 「New chat here」 begins with this model; existing chats keep theirs.'
						)}
					</div>
					<select
						id="folder-project-model"
						class="mt-2 w-full rounded-xl border border-gray-200 bg-transparent px-3 py-2 text-sm outline-hidden dark:border-gray-800 dark:bg-gray-900"
						bind:value={model}
					>
						<option value=""
							>{tr('不指定（沿用平时的默认模型）', 'None (your usual default)')}</option
						>
						{#if modelMissing}
							<option value={model}>{model} · {tr('当前不可用', 'unavailable')}</option>
						{/if}
						{#each chatModels as m (m.id)}
							<option value={m.id}>{m.name ?? m.id}</option>
						{/each}
					</select>
				</section>

				<section>
					{#if Knowledge}
						<svelte:component this={Knowledge} bind:selectedKnowledge />
						<div class="mt-2 text-xs leading-5 text-gray-500 dark:text-gray-400">
							{tr(
								'这里挂的知识库，项目里每段对话都会检索（最多 {{count}} 个）。',
								'Every chat in the project searches these knowledge bases (at most {{count}}).',
								{ count: MAX_KNOWLEDGE }
							)}
						</div>
					{:else}
						<div class="flex items-center gap-2 text-xs text-gray-500">
							<Spinner className="size-3.5" />
							{$i18n.t('Knowledge')}
						</div>
					{/if}
				</section>

				<section>
					<div class="text-sm font-medium">{tr('项目记忆', 'Project memories')}</div>
					<div class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
						{tr(
							'项目里定下的约定和事实，每段对话都会读到。对话中让模型「记到项目里」也会写到这里。',
							'Conventions and facts settled for the project; every chat reads them. Asking the model to remember something for the project adds it here too.'
						)}
					</div>
					{#if memories.length > 0}
						<ul class="mt-2 flex flex-col gap-1.5">
							{#each memories as memory, index (memory.id ?? `new-${index}`)}
								<li
									class="flex items-start gap-2 rounded-lg bg-gray-50 px-3 py-1.5 text-sm dark:bg-gray-850"
								>
									<span class="min-w-0 flex-1 break-words">{memory.content}</span>
									<button
										type="button"
										class="shrink-0 rounded px-1 text-gray-400 hover:text-red-500"
										aria-label={$i18n.t('Delete')}
										on:click={() => (memories = memories.filter((_, i) => i !== index))}
									>
										✕
									</button>
								</li>
							{/each}
						</ul>
					{/if}
					<div class="mt-2 flex gap-2">
						<input
							class="min-w-0 flex-1 rounded-xl border border-gray-200 bg-transparent px-3 py-1.5 text-sm outline-hidden dark:border-gray-800"
							bind:value={newMemory}
							maxlength={MAX_MEMORY_CHARS}
							placeholder={tr(
								'例如：部署一律走 deploy.sh，不在本机构建',
								'e.g. Deploy only through deploy.sh'
							)}
							on:keydown={(e) => {
								if (e.key === 'Enter' && !e.isComposing) {
									e.preventDefault();
									addMemory();
								}
							}}
						/>
						<button
							type="button"
							class="halo-button shrink-0 disabled:opacity-50"
							disabled={!newMemory.trim()}
							on:click={addMemory}
						>
							{tr('添加', 'Add')}
						</button>
					</div>
				</section>
			</div>

			<div class="flex justify-end pt-3 text-sm font-medium gap-1.5">
				<button
					class="halo-button halo-button--primary flex flex-row space-x-1 items-center disabled:opacity-60"
					type="submit"
					disabled={saving}
				>
					<span>{$i18n.t('Save')}</span>
					{#if saving}
						<Spinner className="size-3.5 ml-1" />
					{/if}
				</button>
			</div>
		</form>
	</div>
</Modal>
