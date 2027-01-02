<script lang="ts">
	/** 拼长图: screenshots joined into one; where two of them overlap, the overlap is left out. */
	import { onDestroy, onMount } from 'svelte';
	import ArrowDown from 'lucide-svelte/icons/arrow-down';
	import ArrowUp from 'lucide-svelte/icons/arrow-up';
	import X from 'lucide-svelte/icons/x';
	import { toast } from 'svelte-sonner';
	import { copyPngToClipboard, downloadBlob } from '$lib/utils/html-preview-export';
	import { createReloadHold } from '$lib/utils/reload-hold';
	import { formatFileSize } from '$lib/utils';
	import {
		canvasBlob,
		fitScale,
		newCanvas,
		openPicture,
		type Picture
	} from '$lib/utils/toolbox/media';
	import { findOverlap, toRows, type Rows } from '$lib/utils/toolbox/stitch';
	import FileDrop from './FileDrop.svelte';
	import NextStop from './NextStop.svelte';
	import Seg from './Seg.svelte';
	import { madeResult, takeFiles } from './shared';

	type Item = { id: number; name: string; picture: Picture };

	let items: Item[] = [];
	let nextId = 1;
	let direction: 'down' | 'right' = 'down';
	let trim = true;
	let gap = 0;
	let background = '#ffffff';
	let result: { blob: Blob; url: string; width: number; height: number; joined: number } | null =
		null;
	let working = false;
	let error = '';

	let run = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const drop = () => {
		if (result) URL.revokeObjectURL(result.url);
		result = null;
	};
	const restart = (delay = 0) => {
		const mine = ++run;
		clearTimeout(timer);
		error = '';
		working = items.length > 1;
		if (!working) return drop();
		timer = setTimeout(async () => {
			try {
				const made = await stitch(mine);
				if (mine !== run || !made) return;
				drop();
				result = { ...made, url: URL.createObjectURL(made.blob) };
			} catch (e) {
				if (mine !== run) return;
				drop();
				error = (e as Error).message;
			}
			if (mine === run) working = false;
		}, delay);
	};

	/** Where to cut the images so that two neighbours meet: [from, to) of each, in the joined width. */
	const cuts = async (width: number, heights: number[], mine: number) => {
		const spans = heights.map((height) => ({ from: 0, to: height }));
		if (!trim || direction !== 'down') return { spans, joined: 0 };
		let joined = 0;
		let above: Rows | null = null;
		for (let i = 0; i < items.length; i++) {
			// a turn for the page: a pair takes a few tenths of a second
			await new Promise((resolve) => setTimeout(resolve));
			if (mine !== run) return null;
			const [canvas, ctx] = newCanvas(width, heights[i]);
			ctx.drawImage(items[i].picture.bitmap, 0, 0, canvas.width, canvas.height);
			const rows = toRows(
				ctx.getImageData(0, 0, canvas.width, canvas.height).data,
				canvas.width,
				canvas.height
			);
			const found = above && findOverlap(above, rows);
			// the upper image must keep something after its own first cut
			if (found && found.upper > spans[i - 1].from) {
				spans[i - 1].to = found.upper;
				spans[i].from = found.lower;
				joined++;
			}
			above = rows;
		}
		return { spans, joined };
	};

	const stitch = async (mine: number) => {
		const down = direction === 'down';
		const pictures = items.map((item) => item.picture);
		// everything as wide (or as tall) as the smallest, so nothing is blown up
		const across = Math.min(...pictures.map((p) => (down ? p.width : p.height)));
		const lengths = pictures.map((p) =>
			Math.round(down ? (p.height * across) / p.width : (p.width * across) / p.height)
		);
		const cut = await cuts(across, lengths, mine);
		if (!cut) return null;
		const total =
			cut.spans.reduce((sum, span) => sum + span.to - span.from, 0) + gap * (items.length - 1);
		const scale = down ? fitScale(across, total) : fitScale(total, across);
		const [canvas, ctx] = down
			? newCanvas(across * scale, total * scale)
			: newCanvas(total * scale, across * scale);
		ctx.fillStyle = background;
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		let at = 0;
		pictures.forEach((picture, i) => {
			const { from, to } = cut.spans[i];
			const length = to - from;
			const ratio = (down ? picture.height : picture.width) / lengths[i];
			const start = Math.round(at * scale);
			const size = Math.round((at + length) * scale) - start;
			if (down) {
				ctx.drawImage(
					picture.bitmap,
					0,
					from * ratio,
					picture.width,
					length * ratio,
					0,
					start,
					canvas.width,
					size
				);
			} else {
				ctx.drawImage(
					picture.bitmap,
					from * ratio,
					0,
					length * ratio,
					picture.height,
					start,
					0,
					size,
					canvas.height
				);
			}
			at += length + gap;
		});
		return {
			blob: await canvasBlob(canvas, 'image/png'),
			width: canvas.width,
			height: canvas.height,
			joined: cut.joined
		};
	};

	const add = async (given: File[]) => {
		// screenshots are named by time, so their names put them in order
		const files = [...given].sort((a, b) =>
			a.name.localeCompare(b.name, undefined, { numeric: true })
		);
		for (const file of files) {
			try {
				const picture = await openPicture(file);
				items = [...items, { id: nextId++, name: file.name, picture }];
			} catch (e) {
				toast.error(`${file.name}：${(e as Error).message}`);
			}
		}
		restart();
	};
	onMount(() => {
		const files = takeFiles('stitch');
		if (files.length) void add(files);
	});
	const move = (index: number, by: number) => {
		const next = [...items];
		[next[index], next[index + by]] = [next[index + by], next[index]];
		items = next;
		restart();
	};
	const release = (item: Item) => item.picture.bitmap.close();
	const remove = (item: Item) => {
		run++;
		items = items.filter((one) => one.id !== item.id);
		release(item);
		restart();
	};
	const clear = () => {
		run++;
		clearTimeout(timer);
		items.forEach(release);
		items = [];
		working = false;
		drop();
	};

	const hold = createReloadHold();
	$: hold.set(items.length > 0);
	onDestroy(() => {
		clear();
		hold.set(false);
	});

	const copy = async () => {
		if (!result) return;
		try {
			await copyPngToClipboard(Promise.resolve(result.blob));
			toast.success('图片已复制');
			madeResult();
		} catch {
			toast.error('这个浏览器不能复制图片，请下载');
		}
	};
</script>

<div class="lk-page">
	<div class="tb-cols">
		<section class="workspace-section lk-sheet" aria-label="要拼的图片">
			{#if !items.length}
				<FileDrop
					accept="image/*,.heic,.heif"
					multiple
					label="选择图片"
					hint="两张以上，按文件名排好顺序，图片不会上传"
					on:files={(event) => add(event.detail)}
				/>
			{:else}
				<ol class="tb-rows">
					{#each items as item, i (item.id)}
						<li class="tb-row">
							<img class="tb-thumb" src={item.picture.thumb} alt="" />
							<div class="is-main">
								<div class="truncate font-medium" title={item.name}>{item.name}</div>
								<div class="lk-note">{item.picture.width}×{item.picture.height}</div>
							</div>
							<div class="flex shrink-0">
								<button
									type="button"
									class="tb-icon"
									disabled={i === 0}
									aria-label={`把第 ${i + 1} 张往前挪`}
									on:click={() => move(i, -1)}><ArrowUp class="size-4" aria-hidden="true" /></button
								>
								<button
									type="button"
									class="tb-icon"
									disabled={i === items.length - 1}
									aria-label={`把第 ${i + 1} 张往后挪`}
									on:click={() => move(i, 1)}
									><ArrowDown class="size-4" aria-hidden="true" /></button
								>
								<button
									type="button"
									class="tb-icon"
									aria-label={`移除第 ${i + 1} 张`}
									on:click={() => remove(item)}><X class="size-4" aria-hidden="true" /></button
								>
							</div>
						</li>
					{/each}
				</ol>
				<div class="tb-chips">
					<FileDrop compact accept="image/*,.heic,.heif" multiple label="再加几张" on:files={(event) => add(event.detail)} />
					<button type="button" class="workspace-chip" on:click={clear}>清空</button>
				</div>
			{/if}
			<div class="tb-options lk-foot !justify-start">
				<div class="tb-option">
					<span>方向</span>
					<Seg
						label="方向"
						bind:value={direction}
						options={[
							{ value: 'down', label: '从上到下' },
							{ value: 'right', label: '从左到右' }
						]}
						on:change={() => restart()}
					/>
				</div>
				{#if direction === 'down'}
					<div class="tb-option">
						<span>重叠的部分</span>
						<Seg
							label="重叠的部分"
							bind:value={trim}
							options={[
								{ value: true, label: '自动去掉' },
								{ value: false, label: '保留' }
							]}
							on:change={() => restart()}
						/>
					</div>
				{/if}
				<div class="tb-option is-grow">
					<label for="tb-gap">间隔 <output>{gap}</output></label>
					<input
						id="tb-gap"
						class="tb-range"
						type="range"
						min="0"
						max="60"
						step="4"
						bind:value={gap}
						on:input={() => restart(200)}
					/>
				</div>
				{#if gap}
					<div class="tb-option">
						<span>间隔颜色</span>
						<Seg
							label="间隔颜色"
							bind:value={background}
							options={[
								{ value: '#ffffff', label: '白' },
								{ value: '#e5e7eb', label: '灰' },
								{ value: '#000000', label: '黑' }
							]}
							on:change={() => restart()}
						/>
					</div>
				{/if}
			</div>
		</section>

		<section
			class="workspace-section lk-sheet"
			aria-label="拼好的图"
			data-tool-stitched
			aria-busy={working}
		>
			{#if result}
				<div class="tb-paper"><img class="tb-view" src={result.url} alt="拼好的长图" /></div>
				<div class="lk-foot">
					<p class="lk-note is-start" role="status">
						{result.width}×{result.height}，{formatFileSize(result.blob.size)}{result.joined
							? `，去掉了 ${result.joined} 处重叠`
							: ''}
					</p>
					<button
						type="button"
						class="workspace-secondary-button"
						disabled={working}
						on:click={copy}>复制</button
					>
					<button
						type="button"
						class="workspace-primary-button"
						disabled={working}
						on:click={() => {
							if (!result) return;
							downloadBlob(result.blob, '长图.png');
							madeResult();
						}}>{working ? '正在拼…' : '下载'}</button
					>
				</div>
				<NextStop
					from="stitch"
					make={() => (result ? [new File([result.blob], '长图.png', { type: 'image/png' })] : [])}
					disabled={working}
				/>
			{:else}
				<div class="lk-end">
					<p class={error ? 'tb-error' : 'lk-note'} role="status">
						{error ||
							(working
								? '正在拼…'
								: items.length === 1
									? '再加一张就能拼了'
									: '拼好的图会出现在这里')}
					</p>
				</div>
			{/if}
		</section>
	</div>
</div>
