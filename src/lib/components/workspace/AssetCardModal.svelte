<script lang="ts">
	import { createEventDispatcher, onDestroy } from 'svelte';
	import { toast } from 'svelte-sonner';
	import Modal from '$lib/components/common/Modal.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';
	import { WEBUI_API_BASE_URL } from '$lib/constants';
	import { extractImageStyle, upsertImageStudioItems } from '$lib/apis/image-studio';
	import { getErrorDetail } from '$lib/apis/response';
	import { imageThumbUrl } from '$lib/utils/image-studio-storage';
	import { uploadFileReliably } from '$lib/utils/reliable-upload';
	import {
		ASSET_CARD_CATEGORIES,
		ASSET_CARD_MAX_IMAGES,
		assetCardToItemForm,
		fileIdFromUrl,
		type AssetCardCategory,
		type AssetCardImage,
		type StudioAssetCard
	} from '$lib/utils/studio-assets';

	export let show = false;
	export let editing: StudioAssetCard | null = null;
	export let initialImage: AssetCardImage | null = null;
	export let initialDescription = '';

	const dispatch = createEventDispatcher<{
		saved: StudioAssetCard;
	}>();

	let name = '';
	let category: AssetCardCategory = 'character';
	let images: AssetCardImage[] = [];
	let voiceNote = '';
	let description = '';
	let attachImages = false;
	// 提取画风: `replaced` is the text it took the place of, so one click brings it back
	let extracting: AbortController | null = null;
	let replaced: string | null = null;
	let uploading = false;
	let saving = false;
	let fileInput: HTMLInputElement | null = null;
	let wasOpen = false;

	const initForm = () => {
		if (editing) {
			name = editing.name;
			category = editing.category;
			images = editing.images.map((img) => ({ ...img }));
			voiceNote = editing.voiceNote ?? '';
			description = editing.description;
			attachImages = editing.attachImages === true;
		} else {
			name = '';
			category = 'character';
			images = initialImage?.url ? [{ ...initialImage, fileId: initialImage.fileId || fileIdFromUrl(initialImage.url) }] : [];
			voiceNote = '';
			description = initialDescription || '';
			attachImages = false;
		}
		replaced = null;
	};

	$: if (show && !wasOpen) {
		wasOpen = true;
		initForm();
	} else if (!show && wasOpen) {
		wasOpen = false;
		// closed while it reads: the answer must not land in the next card
		extracting?.abort();
		extracting = null;
	}
	onDestroy(() => extracting?.abort());

	const addFiles = async (fileList: FileList | null) => {
		const list = Array.from(fileList ?? []).filter((f) => f.type.startsWith('image/'));
		const room = ASSET_CARD_MAX_IMAGES - images.length;
		if (!list.length || room <= 0) return;
		if (list.length > room) {
			toast.info(`每张资产卡最多绑定 ${ASSET_CARD_MAX_IMAGES} 张参考图`);
		}
		uploading = true;
		try {
			for (const file of list.slice(0, room)) {
				const { file: uploaded } = await uploadFileReliably(localStorage.token, file, {
					process: false
				});
				if (!uploaded?.id) throw new Error('上传图片失败');
				const url = `${WEBUI_API_BASE_URL}/files/${uploaded.id}/content`;
				if (!images.some((img) => img.url === url)) {
					images = [...images, { url, fileId: uploaded.id, name: file.name }];
				}
			}
		} catch (error) {
			console.warn('Asset card image upload failed', error);
			toast.error(error instanceof Error ? error.message : '上传图片失败');
		} finally {
			uploading = false;
		}
	};

	const removeImage = (index: number) => {
		images = images.filter((_, i) => i !== index);
	};

	const moveImageFirst = (index: number) => {
		if (index <= 0 || index >= images.length) return;
		const picked = images[index];
		images = [picked, ...images.filter((_, i) => i !== index)];
	};

	const extractStyle = async () => {
		const ids = images.map((img) => img.fileId || fileIdFromUrl(img.url)).filter((id): id is string => !!id);
		if (extracting) return;
		if (!ids.length) {
			toast.error('请先上传参考图');
			return;
		}
		const run = new AbortController();
		extracting = run;
		try {
			const found = await extractImageStyle(localStorage.token, ids, run.signal);
			if (extracting !== run) return;
			const before = description.trim();
			replaced = before && before !== found.description ? description : null;
			description = found.description;
			if (!name.trim()) name = found.name;
			toast.success('画风已填入设定，可以直接改');
		} catch (error) {
			if (extracting !== run) return;
			console.warn('Style extraction failed', error);
			toast.error(getErrorDetail(error, '提取画风失败，请再试一次'));
		} finally {
			if (extracting === run) extracting = null;
		}
	};

	const restoreDescription = () => {
		if (replaced === null) return;
		description = replaced;
		replaced = null;
	};

	const save = async () => {
		const trimmedName = name.trim();
		if (!trimmedName) {
			toast.error('请填写资产卡名称');
			return;
		}
		if (!images.length && !description.trim()) {
			toast.error('请至少添加 1 张参考图或填写设定说明');
			return;
		}
		saving = true;
		try {
			const now = Date.now();
			const card: StudioAssetCard = {
				id: editing?.id || `asset_${now}_${Math.random().toString(36).slice(2, 8)}`,
				name: trimmedName.slice(0, 80),
				category,
				images,
				...(voiceNote.trim() ? { voiceNote: voiceNote.trim().slice(0, 160) } : {}),
				description: description.trim().slice(0, 2000),
				...(category === 'style' && attachImages ? { attachImages: true } : {}),
				createdAt: editing?.createdAt || now,
				updatedAt: now
			};
			await upsertImageStudioItems(localStorage.token, [assetCardToItemForm(card)]);
			dispatch('saved', card);
			toast.success(editing ? '资产卡已更新' : '资产卡已创建');
			show = false;
		} catch (error) {
			console.warn('Save asset card failed', error);
			toast.error(error instanceof Error ? error.message : '保存资产卡失败');
		} finally {
			saving = false;
		}
	};
</script>

<Modal bind:show size="lg">
	<div
		class="flex max-h-[90dvh] flex-col gap-3.5 overflow-y-auto px-5 pb-5 pt-4 text-gray-800 dark:text-gray-100"
		data-asset-card-modal
	>
		<div class="flex items-center justify-between gap-2">
			<div class="text-base font-semibold">{editing ? '编辑资产卡' : '新建角色 / 风格资产卡'}</div>
			<button
				type="button"
				class="rounded-full p-1 text-gray-400 transition hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800 dark:hover:text-gray-200"
				aria-label="关闭"
				disabled={saving}
				on:click={() => (show = false)}
			>
				<XMark className="size-4" />
			</button>
		</div>

		<div class="space-y-3 text-sm">
			<div class="grid gap-3 sm:grid-cols-2">
				<label class="block space-y-1">
					<span class="text-xs font-medium text-gray-600 dark:text-gray-300">名称</span>
					<input
						type="text"
						bind:value={name}
						maxlength="80"
						placeholder="例如：林晚（古风女主）/ 宋画淡彩"
						class="vs-well w-full px-3 py-2 text-sm"
						data-asset-card-name
					/>
				</label>
				<div class="space-y-1">
					<span class="text-xs font-medium text-gray-600 dark:text-gray-300">类型</span>
					<div class="flex flex-wrap gap-1.5 pt-0.5">
						{#each ASSET_CARD_CATEGORIES as item (item.key)}
							<button
								type="button"
								class="sc-opt !min-h-8 !px-3 {category === item.key ? 'is-on' : ''}"
								disabled={!!extracting}
								data-asset-card-category={item.key}
								on:click={() => (category = item.key)}
							>
								{item.label}
							</button>
						{/each}
					</div>
				</div>
			</div>

			<div class="space-y-1.5">
				<div class="flex items-center justify-between text-xs">
					<span class="font-medium text-gray-600 dark:text-gray-300">
						参考图（{images.length}/{ASSET_CARD_MAX_IMAGES}，首张为主图）
					</span>
					{#if images.length < ASSET_CARD_MAX_IMAGES}
						<button
							type="button"
							class="sc-opt !min-h-7 !px-2.5 !py-0.5 text-xs"
							disabled={uploading || saving}
							on:click={() => fileInput?.click()}
						>
							{uploading ? '上传中…' : '+ 上传参考图'}
						</button>
					{/if}
					<input
						bind:this={fileInput}
						type="file"
						accept="image/*"
						multiple
						hidden
						on:change={(e) => {
							void addFiles(e.currentTarget.files);
							e.currentTarget.value = '';
						}}
					/>
				</div>
				{#if images.length}
					<div class="flex flex-wrap gap-2">
						{#each images as img, idx (img.url)}
							<div class="group relative size-20 overflow-hidden rounded-xl bg-gray-100 ring-1 ring-gray-200 dark:bg-gray-900 dark:ring-white/10">
								<img
									src={imageThumbUrl(img.url)}
									alt={img.name || `参考图 ${idx + 1}`}
									class="size-full object-cover"
								/>
								{#if idx === 0}
									<span class="absolute bottom-1 left-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white">主图</span>
								{:else}
									<button
										type="button"
										class="absolute bottom-1 left-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white opacity-90 hover:bg-black"
										on:click={() => moveImageFirst(idx)}
									>
										设主图
									</button>
								{/if}
								<button
									type="button"
									class="absolute right-1 top-1 rounded-full bg-black/70 p-0.5 text-white hover:bg-rose-600"
									aria-label="移除图片"
									on:click={() => removeImage(idx)}
								>
									<XMark className="size-3" />
								</button>
							</div>
						{/each}
					</div>
				{:else}
					<p class="text-xs text-gray-500 dark:text-gray-400">
						可上传角色三视图、服装参考或画风样图；只引用文件，不重复占用空间。
					</p>
				{/if}
			</div>

			<label class="block space-y-1">
				<span class="text-xs font-medium text-gray-600 dark:text-gray-300">音色 / 配音偏好（可选，视频制作时自动带入）</span>
				<input
					type="text"
					bind:value={voiceNote}
					maxlength="160"
					placeholder="例如：清冷女声、语速沉稳；或男声播音腔"
					class="vs-well w-full px-3 py-2 text-sm"
					data-asset-card-voice
				/>
			</label>

			<div class="space-y-1">
				<div class="flex flex-wrap items-center justify-between gap-1.5">
					<label for="asset-card-desc" class="text-xs font-medium text-gray-600 dark:text-gray-300">固定设定 / 风格锚点（生图与视频自动复用）</label>
					{#if category === 'style'}
						<div class="flex items-center gap-1.5">
							{#if replaced !== null && !extracting}
								<button
									type="button"
									class="sc-opt !min-h-8 !px-2.5 !py-0.5 text-xs"
									data-asset-card-restore
									on:click={restoreDescription}
								>
									撤销提取
								</button>
							{/if}
							<button
								type="button"
								class="sc-opt !min-h-8 !px-2.5 !py-0.5 text-xs"
								title={images.length ? '看图写出配色、笔触、光影等画法，不写图里的人物和场景' : '先上传参考图'}
								disabled={!images.length || !!extracting || uploading || saving}
								aria-busy={!!extracting}
								data-asset-card-extract
								on:click={extractStyle}
							>
								{extracting ? '正在看图…' : '提取画风'}
							</button>
						</div>
					{/if}
				</div>
				<textarea
					id="asset-card-desc"
					bind:value={description}
					rows={category === 'style' ? 8 : 4}
					maxlength="2000"
					readonly={!!extracting}
					placeholder={category === 'style'
						? '上传喜欢的图后点「提取画风」自动写好，也可以自己写配色、笔触、光影…'
						: '写清外貌特征、衣着配色、画风关键词或镜头光影，跨图跨集保持一致…'}
					class="vs-well w-full resize-y px-3 py-2 text-sm leading-6"
					data-asset-card-desc
				/>
			</div>

			{#if category === 'style' && images.length}
				<label class="flex cursor-pointer items-start gap-2.5">
					<input
						type="checkbox"
						bind:checked={attachImages}
						class="mt-0.5 size-4 shrink-0"
						data-asset-card-attach
					/>
					<span class="space-y-0.5">
						<span class="block text-xs font-medium text-gray-600 dark:text-gray-300">生成时也带上参考图</span>
						<span class="block text-xs text-gray-500 dark:text-gray-400">
							{attachImages
								? '更贴近原图，但可能把原图的人物和场景一起带进来。'
								: description.trim()
									? '现在只带上面的文字，不会把原图的人物和场景带进新图。'
									: '设定还空着，会先带参考图；写好设定后就只带文字。'}
						</span>
					</span>
				</label>
			{/if}
		</div>

		<div class="flex items-center justify-end gap-2 pt-1">
			<button
				type="button"
				class="workspace-secondary-button text-xs"
				disabled={saving}
				on:click={() => (show = false)}
			>
				取消
			</button>
			<button
				type="button"
				class="workspace-primary-button text-xs"
				disabled={saving || uploading || !!extracting || !name.trim()}
				data-asset-card-save
				on:click={save}
			>
				{saving ? '保存中…' : editing ? '保存修改' : '创建资产卡'}
			</button>
		</div>
	</div>
</Modal>
