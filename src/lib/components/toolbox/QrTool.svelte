<script lang="ts">
	/** 二维码: made from a link, some text or a Wi-Fi network; or read out of a picture. */
	import { onDestroy } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { copyPngToClipboard, downloadBlob } from '$lib/utils/html-preview-export';
	import { createReloadHold } from '$lib/utils/reload-hold';
	import { canvasBlob, newCanvas, openPicture } from '$lib/utils/toolbox/media';
	import { parseWifi, wifiText } from '$lib/utils/toolbox/wifi';
	import FileDrop from './FileDrop.svelte';
	import Seg from './Seg.svelte';
	import { copyText, madeResult } from './shared';

	let mode: 'text' | 'wifi' | 'read' = 'text';
	let text = '';
	let ssid = '';
	let password = '';

	let canvas: HTMLCanvasElement;
	let problem = '';
	let seq = 0;

	$: content = mode === 'wifi' ? (ssid ? wifiText({ ssid, password }) : '') : text.trim();

	const draw = async (value: string, target: HTMLCanvasElement | undefined) => {
		const mine = ++seq;
		problem = '';
		if (!value || !target) return;
		const qrcode = (await import('qrcode-generator')).default;
		if (mine !== seq) return;
		// its own default keeps only the low byte of each character: Chinese would come out broken
		qrcode.stringToBytes = (s: string) => Array.from(new TextEncoder().encode(s));
		let qr;
		for (const level of ['M', 'L'] as const) {
			try {
				qr = qrcode(0, level);
				qr.addData(value);
				qr.make();
				break;
			} catch {
				qr = null;
			}
		}
		if (!qr) {
			problem = '内容太长，二维码最多放约 900 个汉字';
			return;
		}
		const count = qr.getModuleCount();
		const cell = Math.max(4, Math.floor(1024 / (count + 8)));
		target.width = target.height = cell * (count + 8);
		const ctx = target.getContext('2d')!;
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, target.width, target.height);
		ctx.fillStyle = '#0b1020';
		for (let row = 0; row < count; row++) {
			for (let col = 0; col < count; col++) {
				if (qr.isDark(row, col)) ctx.fillRect((col + 4) * cell, (row + 4) * cell, cell, cell);
			}
		}
	};
	$: void draw(content, canvas);

	const copy = async () => {
		try {
			await copyPngToClipboard(canvasBlob(canvas, 'image/png'));
			toast.success('图片已复制');
			madeResult();
		} catch {
			toast.error('这个浏览器不能复制图片，请下载');
		}
	};
	const save = async () => {
		downloadBlob(
			await canvasBlob(canvas, 'image/png'),
			mode === 'wifi' ? 'Wi-Fi 二维码.png' : '二维码.png'
		);
		madeResult();
	};

	// ---- reading one ----
	let picture = '';
	let found: string | null = null;
	let reading = false;
	$: wifi = found ? parseWifi(found) : null;
	$: link = found && /^https?:\/\/\S+$/i.test(found) ? found : '';

	const read = async (event: CustomEvent<File[]>) => {
		mode = 'read';
		if (picture) URL.revokeObjectURL(picture);
		picture = URL.createObjectURL(event.detail[0]);
		found = null;
		reading = true;
		try {
			const [opened, jsQR] = await Promise.all([
				openPicture(event.detail[0]),
				import('jsqr').then(
					(m) => (m.default as unknown as { default?: typeof m.default }).default ?? m.default
				)
			]);
			// a small code in a large photo needs the pixels; a noisy one reads better reduced
			for (const side of [1600, 800, 3200, 400]) {
				const scale = Math.min(1, side / Math.max(opened.width, opened.height));
				if (side > 1600 && Math.max(opened.width, opened.height) <= 1600) continue;
				const [sheet, ctx] = newCanvas(opened.width * scale, opened.height * scale);
				ctx.fillStyle = '#ffffff';
				ctx.fillRect(0, 0, sheet.width, sheet.height);
				ctx.drawImage(opened.bitmap, 0, 0, sheet.width, sheet.height);
				const { data } = ctx.getImageData(0, 0, sheet.width, sheet.height);
				const hit = jsQR(data, sheet.width, sheet.height);
				if (hit) {
					found = new TextDecoder().decode(Uint8Array.from(hit.binaryData)) || hit.data;
					break;
				}
				await new Promise((resolve) => setTimeout(resolve));
			}
			opened.bitmap.close();
			found ??= '';
		} catch (e) {
			toast.error((e as Error).message);
			URL.revokeObjectURL(picture);
			picture = '';
		} finally {
			reading = false;
		}
	};

	const hold = createReloadHold();
	$: hold.set(!!(text.trim() || ssid || picture));
	onDestroy(() => {
		if (picture) URL.revokeObjectURL(picture);
		hold.set(false);
	});
</script>

<div class="lk-page">
	<div class="tb-cols">
		<section class="workspace-section lk-sheet" aria-label="二维码内容">
			<Seg
				label="做什么"
				bind:value={mode}
				options={[
					{ value: 'text', label: '链接或文字' },
					{ value: 'wifi', label: 'Wi-Fi' },
					{ value: 'read', label: '识别图片' }
				]}
			/>
			{#if mode === 'text'}
				<textarea
					class="lk-text"
					rows="5"
					aria-label="链接或文字"
					placeholder="贴一个链接，或写一段文字"
					bind:value={text}
				></textarea>
			{:else if mode === 'wifi'}
				<div class="tb-options">
					<div class="tb-option is-wide">
						<label for="tb-ssid">Wi-Fi 名称</label>
						<input id="tb-ssid" class="workspace-field" autocomplete="off" bind:value={ssid} />
					</div>
					<div class="tb-option is-wide">
						<label for="tb-wifi-password">密码（没有就不填）</label>
						<input
							id="tb-wifi-password"
							class="workspace-field"
							autocomplete="off"
							autocapitalize="off"
							spellcheck="false"
							bind:value={password}
						/>
					</div>
				</div>
				<p class="lk-note">客人用手机相机扫一下就能连上，密码只写在二维码里，不会上传。</p>
			{:else}
				<FileDrop
					accept="image/*,.heic,.heif"
					label={picture ? '换一张图片' : '选择带二维码的图片'}
					hint="截图可以直接粘贴，图片不会上传"
					takes={(file) => file.type.startsWith('image/') || /\.hei[cf]$/i.test(file.name)}
					on:files={read}
				/>
			{/if}
		</section>

		<section class="workspace-section lk-sheet" aria-label="结果" data-tool-qr>
			{#if mode === 'read'}
				{#if picture}
					<div class="tb-paper">
						<img class="tb-view !max-h-64" src={picture} alt="要识别的图片" />
					</div>
				{/if}
				{#if reading}
					<p class="lk-note" role="status">正在识别…</p>
				{:else if found}
					{#if wifi}
						<dl class="tb-facts">
							<div class="tb-fact">
								<dt>Wi-Fi 名称</dt>
								<dd>{wifi.ssid}</dd>
							</div>
							<div class="tb-fact">
								<dt>密码</dt>
								<dd class="tb-mono">{wifi.password || '没有密码'}</dd>
							</div>
						</dl>
					{:else}
						<p class="tb-out" data-tool-output>{found}</p>
					{/if}
					<div class="lk-foot">
						{#if link}
							<a
								class="workspace-secondary-button"
								href={link}
								target="_blank"
								rel="noopener noreferrer">打开链接</a
							>
						{/if}
						<button
							type="button"
							class="workspace-primary-button"
							on:click={() => copyText(wifi ? wifi.password || wifi.ssid : (found ?? ''))}
							>{wifi?.password ? '复制密码' : '复制'}</button
						>
					</div>
				{:else if picture}
					<p class="tb-error" role="status">没有找到二维码。把图片裁到只剩二维码、拍正一点再试。</p>
				{:else}
					<div class="lk-end"><p class="lk-note">识别出来的内容会出现在这里</p></div>
				{/if}
			{:else if content}
				<!-- the canvas stays while the text is too long: taking it away would draw again, without end -->
				{#if problem}<p class="tb-error" role="status">{problem}</p>{/if}
				<div class="tb-paper code" class:hidden={problem}>
					<canvas class="tb-view" bind:this={canvas} aria-label="二维码"></canvas>
				</div>
				<div class="lk-foot" class:hidden={problem}>
					<button type="button" class="workspace-secondary-button" on:click={copy}>复制图片</button>
					<button type="button" class="workspace-primary-button" on:click={save}>下载</button>
				</div>
			{:else}
				<div class="lk-end">
					<p class="lk-note" role="status">
						{mode === 'wifi' ? '填好 Wi-Fi 名称就会生成' : '写好内容就会生成'}
					</p>
				</div>
			{/if}
		</section>
	</div>
</div>

<style>
	.code canvas {
		width: min(100%, 18rem);
	}
</style>
