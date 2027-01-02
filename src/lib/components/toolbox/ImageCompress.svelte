<script lang="ts">
	/** 图片压缩: smaller, resized or in another format, a batch at a time. Runs in the browser. */
	import { onDestroy, onMount } from 'svelte';
	import Download from 'lucide-svelte/icons/download';
	import X from 'lucide-svelte/icons/x';
	import { formatFileSize } from '$lib/utils';
	import { downloadBlob } from '$lib/utils/html-preview-export';
	import { createReloadHold } from '$lib/utils/reload-hold';
	import {
		EXTENSION,
		baseName,
		compressPicture,
		openPicture,
		zipFiles,
		type ImageType
	} from '$lib/utils/toolbox/media';
	import FileDrop from './FileDrop.svelte';
	import NextStop from './NextStop.svelte';
	import Seg from './Seg.svelte';
	import { madeResult, takeFiles } from './shared';
	import { publishCompressBatch } from '$lib/components/orbit/toolbox-craft';

	type Item = {
		id: number;
		file: File;
		thumb: string;
		size: string;
		error: string;
		out: { blob: Blob; width: number; height: number } | null;
	};

	let items: Item[] = [];
	let nextId = 1;
	let type: ImageType = 'image/jpeg';
	let maxSide = 0;
	let mode: 'quality' | 'size' = 'quality';
	let quality = 80;
	let limitKb = 500;
	let working = false;
	let zipping = false;

	// Each change of a setting starts over: a run that is no longer the latest stops by itself.
	let run = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const restart = (delay = 0) => {
		run++;
		clearTimeout(timer);
		items = items.map((item) => ({ ...item, out: null, error: '' }));
		timer = setTimeout(() => work(run), delay);
	};
	const work = async (mine: number) => {
		working = true;
		for (;;) {
			const item = items.find((one) => !one.out && !one.error);
			if (!item) break;
			let change: Partial<Item>;
			try {
				const picture = await openPicture(item.file);
				try {
					const out = await compressPicture(picture, {
						type,
						maxSide,
						quality: quality / 100,
						maxBytes: mode === 'size' ? Math.max(10, Number(limitKb) || 0) * 1024 : 0
					});
					change = { out, thumb: picture.thumb, size: `${picture.width}×${picture.height}` };
				} finally {
					picture.bitmap.close();
				}
			} catch (error) {
				change = { error: (error as Error).message };
			}
			if (mine !== run) return;
			items = items.map((one) => (one.id === item.id ? { ...one, ...change } : one));
		}
		working = false;
	};

	const add = (files: File[]) => {
		items = [
			...items,
			...files.map((file) => ({
				id: nextId++,
				file,
				thumb: '',
				size: '',
				error: '',
				out: null
			}))
		];
		// pictures already done stay done
		if (!working) {
			run++;
			clearTimeout(timer);
			void work(run);
		}
	};
	onMount(() => {
		const files = takeFiles('image');
		if (files.length) add(files);
	});
	const remove = (item: Item) => {
		items = items.filter((one) => one.id !== item.id);
	};
	const clear = () => {
		run++;
		working = false;
		items = [];
	};

	const hold = createReloadHold();
	$: hold.set(items.length > 0);
	onDestroy(() => {
		clearTimeout(timer);
		clear();
		hold.set(false);
		publishCompressBatch(0, 0, 0);
	});

	const nameOf = (item: Item) => `${baseName(item.file.name)}.${EXTENSION[type]}`;
	const change = (item: Item) => {
		const part = Math.round((1 - item.out!.blob.size / item.file.size) * 100);
		return part > 0 ? `小了 ${part}%` : part < 0 ? `大了 ${-part}%，用原图更好` : '大小没变';
	};
	$: done = items.filter((item) => item.out);
	$: before = done.reduce((sum, item) => sum + item.file.size, 0);
	$: after = done.reduce((sum, item) => sum + item.out!.blob.size, 0);
	$: publishCompressBatch(done.length, before, after);

	const made = () =>
		done.map((item) => new File([item.out!.blob], nameOf(item), { type: item.out!.blob.type || type }));

	const save = (item: Item) => {
		downloadBlob(item.out!.blob, nameOf(item));
		madeResult();
	};
	const saveAll = async () => {
		if (done.length === 1) return save(done[0]);
		zipping = true;
		try {
			downloadBlob(
				await zipFiles(done.map((item) => ({ name: nameOf(item), blob: item.out!.blob }))),
				'压缩后的图片.zip'
			);
			madeResult();
		} finally {
			zipping = false;
		}
	};
</script>

<div class="lk-page">
	<div class="tb-cols">
		<section class="workspace-section lk-sheet" aria-label="设置">
			<div class="tb-options">
				<div class="tb-option">
					<span>格式</span>
					<Seg
						label="格式"
						bind:value={type}
						options={[
							{ value: 'image/jpeg', label: 'JPG' },
							{ value: 'image/webp', label: 'WebP' },
							{ value: 'image/png', label: 'PNG' }
						]}
						on:change={() => restart()}
					/>
				</div>
				<div class="tb-option">
					<span>最长边</span>
					<Seg
						label="最长边"
						bind:value={maxSide}
						options={[
							{ value: 0, label: '不变' },
							{ value: 2560, label: '2560' },
							{ value: 1600, label: '1600' },
							{ value: 1080, label: '1080' }
						]}
						on:change={() => restart()}
					/>
				</div>
				<div class="tb-option">
					<span>压缩方式</span>
					<Seg
						label="压缩方式"
						bind:value={mode}
						options={[
							{ value: 'quality', label: '按质量' },
							{ value: 'size', label: '按大小' }
						]}
						on:change={() => restart()}
					/>
				</div>
				{#if mode === 'size'}
					<div class="tb-option">
						<label for="tb-limit">每张不超过（KB）</label>
						<input
							id="tb-limit"
							class="workspace-field tb-num"
							type="number"
							inputmode="numeric"
							min="10"
							step="50"
							bind:value={limitKb}
							on:input={() => restart(500)}
						/>
					</div>
				{:else if type !== 'image/png'}
					<div class="tb-option is-wide">
						<label for="tb-quality">质量 <output>{quality}</output></label>
						<input
							id="tb-quality"
							class="tb-range"
							type="range"
							min="30"
							max="95"
							step="5"
							bind:value={quality}
							on:input={() => restart(300)}
						/>
					</div>
				{/if}
			</div>
			<p class="lk-note">
				{type === 'image/png'
					? 'PNG 是无损的，照片存成 PNG 通常更大；截图、透明图适合用它。'
					: type === 'image/jpeg'
						? '透明的地方会变成白底。照片里的拍摄地点等信息会一并去掉。'
						: 'WebP 比 JPG 更小，也能保留透明。照片里的拍摄地点等信息会一并去掉。'}
			</p>
		</section>

		<section class="workspace-section lk-sheet" aria-label="图片" data-tool-images>
			{#if !items.length}
				<FileDrop
					accept="image/*,.heic,.heif"
					multiple
					label="选择图片"
					hint="可以多选、拖进来或直接粘贴，图片不会上传"
					on:files={(event) => add(event.detail)}
				/>
			{:else}
				<ul class="tb-rows">
					{#each items as item (item.id)}
						<li class="tb-row">
							{#if item.thumb}<img class="tb-thumb" src={item.thumb} alt="" />{:else}<span
									class="tb-thumb"
								></span>{/if}
							<div class="is-main">
								<div class="truncate font-medium" title={item.file.name}>{item.file.name}</div>
								{#if item.error}
									<div class="tb-error">{item.error}</div>
								{:else if item.out}
									<div class="lk-note">
										{formatFileSize(item.file.size)} → {formatFileSize(
											item.out.blob.size
										)}，{change(item)}
										<br />{item.size === `${item.out.width}×${item.out.height}`
											? item.size
											: `${item.size} → ${item.out.width}×${item.out.height}`}
									</div>
								{:else}
									<div class="lk-note">正在处理…</div>
								{/if}
							</div>
							{#if item.out}
								<button
									type="button"
									class="tb-icon"
									aria-label={`下载 ${nameOf(item)}`}
									on:click={() => save(item)}
								>
									<Download class="size-4" aria-hidden="true" />
								</button>
							{/if}
							<button
								type="button"
								class="tb-icon"
								aria-label={`移除 ${item.file.name}`}
								on:click={() => remove(item)}
							>
								<X class="size-4" aria-hidden="true" />
							</button>
						</li>
					{/each}
				</ul>
				<div class="lk-foot">
					<div class="tb-chips is-start">
						<FileDrop
							compact
							accept="image/*,.heic,.heif"
							multiple
							label="再加几张"
							on:files={(event) => add(event.detail)}
						/>
						<button type="button" class="workspace-chip" on:click={clear}>清空</button>
					</div>
					{#if done.length > 1}
						<span class="lk-note" role="status"
							>共 {formatFileSize(before)} → {formatFileSize(after)}</span
						>
					{/if}
					<button
						type="button"
						class="workspace-primary-button"
						disabled={working || zipping || !done.length}
						on:click={saveAll}
						>{working
							? `正在处理 ${done.length}/${items.length}`
							: done.length > 1
								? `下载全部 ${done.length} 张`
								: '下载'}</button
					>
				</div>
				<NextStop from="image" make={made} disabled={working || zipping || !done.length} />
			{/if}
		</section>
	</div>
</div>
