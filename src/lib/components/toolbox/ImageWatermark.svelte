<script lang="ts">
	/** 图片水印: words tiled over a picture of an ID, so a copy that leaks says what it was for. */
	import { onDestroy, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import X from 'lucide-svelte/icons/x';
	import { downloadBlob } from '$lib/utils/html-preview-export';
	import { createReloadHold } from '$lib/utils/reload-hold';
	import {
		baseName,
		canvasBlob,
		fitScale,
		newCanvas,
		openPicture,
		zipFiles,
		type Picture
	} from '$lib/utils/toolbox/media';
	import { dayText, today } from '$lib/utils/toolbox/dates';
	import FileDrop from './FileDrop.svelte';
	import NextStop from './NextStop.svelte';
	import Seg from './Seg.svelte';
	import { madeResult, takeFiles } from './shared';

	type Item = { id: number; name: string; picture: Picture };
	const date = dayText(today());
	const EXAMPLES = [
		`仅供办理入职使用 ${date}`,
		`仅供办理租房使用 ${date}`,
		`仅供办理银行业务使用 ${date}`,
		'内部资料 请勿外传'
	];

	let items: Item[] = [];
	let nextId = 1;
	let current = 0;
	let text = EXAMPLES[0];
	let place: 'tile' | 'corner' = 'tile';
	let color: 'gray' | 'white' | 'red' = 'gray';
	let opacity = 35;
	let size = 4;
	let busy = false;
	let preview: HTMLCanvasElement;

	const COLORS = { gray: '60,60,60', white: '255,255,255', red: '210,30,30' };

	$: mark = { text, place, color, opacity, size };
	const draw = (
		picture: Picture,
		{ text, place, color, opacity, size }: typeof mark,
		limit = 0
	) => {
		const scale = Math.min(
			fitScale(picture.width, picture.height),
			limit ? limit / Math.max(picture.width, picture.height) : 1
		);
		const [canvas, ctx] = newCanvas(picture.width * scale, picture.height * scale);
		const { width, height } = canvas;
		// a transparent picture gets a white ground: the file is a JPG
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, width, height);
		ctx.drawImage(picture.bitmap, 0, 0, width, height);
		const words = text.trim();
		if (!words) return canvas;
		const font = Math.max(8, (Math.sqrt(width * height) * size) / 100);
		ctx.font = `600 ${font}px system-ui, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`;
		ctx.fillStyle = `rgba(${COLORS[color]},${opacity / 100})`;
		ctx.textBaseline = 'middle';
		if (place === 'corner') {
			ctx.textAlign = 'right';
			ctx.fillText(words, width - font * 0.8, height - font, width - font * 1.6);
			return canvas;
		}
		ctx.textAlign = 'center';
		ctx.translate(width / 2, height / 2);
		ctx.rotate(-Math.PI / 7);
		const stepX = ctx.measureText(words).width + font * 2;
		const stepY = font * 3.2;
		const reach = Math.hypot(width, height) / 2;
		for (let row = -Math.ceil(reach / stepY); row * stepY <= reach; row++) {
			// every other row is moved by half, so no straight gap runs through
			const shift = row % 2 ? stepX / 2 : 0;
			for (let x = -Math.ceil(reach / stepX) - 1; x * stepX <= reach + stepX; x++) {
				ctx.fillText(words, x * stepX + shift, row * stepY);
			}
		}
		return canvas;
	};

	$: shown = items[Math.min(current, items.length - 1)] ?? null;
	const show = (target: HTMLCanvasElement, item: Item | null, look: typeof mark) => {
		if (!target || !item) return;
		const canvas = draw(item.picture, look, 1400);
		target.width = canvas.width;
		target.height = canvas.height;
		target.getContext('2d')?.drawImage(canvas, 0, 0);
	};
	$: show(preview, shown, mark);

	const add = async (files: File[]) => {
		for (const file of files) {
			try {
				const picture = await openPicture(file);
				items = [...items, { id: nextId++, name: file.name, picture }];
			} catch (e) {
				toast.error(`${file.name}：${(e as Error).message}`);
			}
		}
	};
	onMount(() => void add(takeFiles('watermark')));
	const release = (item: Item) => item.picture.bitmap.close();
	const remove = (item: Item) => {
		items = items.filter((one) => one !== item);
		current = Math.max(0, Math.min(current, items.length - 1));
		release(item);
	};
	const clear = () => {
		items.forEach(release);
		items = [];
		current = 0;
	};

	const hold = createReloadHold();
	$: hold.set(items.length > 0);
	onDestroy(() => {
		clear();
		hold.set(false);
	});

	const made = async () => {
		const files: { name: string; blob: Blob }[] = [];
		for (const item of items) {
			files.push({
				name: `${baseName(item.name)}-水印.jpg`,
				blob: await canvasBlob(draw(item.picture, mark), 'image/jpeg', 0.92)
			});
		}
		return files;
	};
	const save = async () => {
		if (busy) return;
		busy = true;
		try {
			const files = await made();
			if (files.length === 1) downloadBlob(files[0].blob, files[0].name);
			else downloadBlob(await zipFiles(files), '加了水印的图片.zip');
			madeResult();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			busy = false;
		}
	};
</script>

<div class="lk-page">
	<div class="tb-cols">
		<section class="workspace-section lk-sheet" aria-label="水印设置">
			<div class="tb-options">
				<div class="tb-option is-wide">
					<label for="tb-mark">水印文字</label>
					<input id="tb-mark" class="workspace-field w-full" maxlength="60" bind:value={text} />
					<div class="tb-chips">
						{#each EXAMPLES as example}
							<button
								type="button"
								class="workspace-chip"
								aria-pressed={text === example}
								on:click={() => (text = example)}>{example.replace(` ${date}`, '')}</button
							>
						{/each}
					</div>
				</div>
				<div class="tb-option">
					<span>位置</span>
					<Seg
						label="位置"
						bind:value={place}
						options={[
							{ value: 'tile', label: '铺满' },
							{ value: 'corner', label: '右下角' }
						]}
					/>
				</div>
				<div class="tb-option">
					<span>颜色</span>
					<Seg
						label="颜色"
						bind:value={color}
						options={[
							{ value: 'gray', label: '深灰' },
							{ value: 'white', label: '白' },
							{ value: 'red', label: '红' }
						]}
					/>
				</div>
				<div class="tb-option is-grow">
					<label for="tb-opacity">深浅 <output>{opacity}%</output></label>
					<input
						id="tb-opacity"
						class="tb-range"
						type="range"
						min="10"
						max="90"
						step="5"
						bind:value={opacity}
					/>
				</div>
				<div class="tb-option is-grow">
					<label for="tb-size">字号 <output>{size}</output></label>
					<input
						id="tb-size"
						class="tb-range"
						type="range"
						min="2"
						max="10"
						step="0.5"
						bind:value={size}
					/>
				</div>
			</div>
			<p class="lk-note">水印要压到证件的姓名、号码和照片上才防得住盗用，太淡容易被去掉。</p>
		</section>

		<section class="workspace-section lk-sheet" aria-label="图片" data-tool-watermark>
			{#if !items.length}
				<FileDrop
					accept="image/*,.heic,.heif"
					multiple
					label="选择图片"
					hint="可以多选、拖进来或直接粘贴，图片不会上传"
					on:files={(event) => add(event.detail)}
				/>
			{:else}
				<div class="tb-paper">
					<canvas class="tb-view" bind:this={preview} aria-label="加了水印的样子"></canvas>
				</div>
				{#if items.length > 1}
					<div class="tb-chips" role="group" aria-label="看哪一张">
						{#each items as item, i (item.id)}
							<button
								type="button"
								class="rounded-xl p-0.5 ring-2 {shown === item
									? 'ring-primary-500'
									: 'ring-transparent'}"
								aria-label={`看 ${item.name}`}
								aria-pressed={shown === item}
								on:click={() => (current = i)}
								><img class="tb-thumb" src={item.picture.thumb} alt="" /></button
							>
						{/each}
					</div>
				{/if}
				<div class="lk-foot">
					<div class="tb-chips is-start">
						<FileDrop
							compact
							accept="image/*,.heic,.heif"
							multiple
							label="再加几张"
							on:files={(event) => add(event.detail)}
						/>
						<button
							type="button"
							class="workspace-chip"
							on:click={() => (items.length > 1 && shown ? remove(shown) : clear())}
							><X class="size-3.5" aria-hidden="true" />{items.length > 1
								? '移除这张'
								: '换一张'}</button
						>
					</div>
					<button
						type="button"
						class="workspace-primary-button"
						disabled={busy || !text.trim()}
						on:click={save}
						>{busy
							? '正在生成…'
							: items.length > 1
								? `下载全部 ${items.length} 张`
								: '下载'}</button
					>
				</div>
				<NextStop
					from="watermark"
					make={async () =>
						(await made()).map(({ name, blob }) => new File([blob], name, { type: 'image/jpeg' }))}
					disabled={busy || !text.trim()}
				/>
			{/if}
		</section>
	</div>
</div>
