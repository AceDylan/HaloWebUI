<script lang="ts">
	/** 歌词字幕: LRC / SRT / VTT into each other, and the whole time line moved. */
	import { onDestroy } from 'svelte';
	import { downloadBlob } from '$lib/utils/html-preview-export';
	import { createReloadHold } from '$lib/utils/reload-hold';
	import {
		parseLyrics,
		shiftCues,
		writeLyrics,
		type LyricsFormat
	} from '$lib/utils/toolbox/lyrics';
	import { baseName, readTextFile } from '$lib/utils/toolbox/media';
	import FileDrop from './FileDrop.svelte';
	import Seg from './Seg.svelte';
	import { copyText } from './shared';

	const NAMES: Record<LyricsFormat, string> = { lrc: 'LRC', srt: 'SRT', vtt: 'VTT', txt: '纯文字' };

	const TARGETS = (['lrc', 'srt', 'vtt', 'txt'] as LyricsFormat[]).map((value) => ({
		value,
		label: NAMES[value]
	}));

	let text = '';
	let name = '';
	let target: LyricsFormat = 'srt';
	let shift: number | null = 0;

	$: parsed = parseLyrics(text);
	$: timed = parsed.format !== 'txt';
	$: moved = shiftCues(parsed.cues, Number(shift) || 0);
	$: output = text.trim() ? writeLyrics({ ...parsed, cues: moved }, timed ? target : 'txt') : '';
	// lines pushed below zero all start at zero, which would go unnoticed
	$: clipped = parsed.cues.filter((cue) => cue.start + (Number(shift) || 0) < 0).length;

	const open = async (event: CustomEvent<File[]>) => {
		name = baseName(event.detail[0].name);
		text = await readTextFile(event.detail[0]);
		// the format it is not in already is the one wanted
		target = parseLyrics(text).format === 'lrc' ? 'srt' : 'lrc';
	};
	const nudge = (by: number) => (shift = Math.round(((Number(shift) || 0) + by) * 10) / 10);

	const hold = createReloadHold();
	$: hold.set(!!text.trim());
	onDestroy(() => hold.set(false));
</script>

<div class="lk-page">
	<div class="tb-cols is-even">
		<section class="workspace-section lk-sheet" aria-label="原来的歌词或字幕">
			<textarea
				class="lk-text is-tall is-code"
				rows="9"
				aria-label="歌词或字幕"
				placeholder="把歌词或字幕贴在这里，或打开文件"
				spellcheck="false"
				bind:value={text}
			></textarea>
			<div class="lk-foot">
				<div class="tb-chips is-start">
					<FileDrop
						compact
						accept=".lrc,.srt,.vtt,.txt,text/plain"
						label="打开文件"
						takes={(file) => /\.(lrc|srt|vtt|txt)$/i.test(file.name)}
						on:files={open}
					/>
					{#if text}
						<button type="button" class="workspace-chip" on:click={() => ((text = ''), (name = ''))}
							>清空</button
						>
					{/if}
				</div>
				{#if text.trim()}
					<span class="lk-note" role="status">{NAMES[parsed.format]}，{parsed.cues.length} 句</span>
				{/if}
			</div>
		</section>

		<section class="workspace-section lk-sheet" aria-label="转换结果" data-tool-lyrics>
			<div class="tb-options">
				<div class="tb-option">
					<span>转成</span>
					<Seg label="转成" bind:value={target} options={TARGETS} />
				</div>
				<div class="tb-option">
					<label for="tb-shift">时间整体挪（秒）</label>
					<div class="flex items-center gap-1.5">
						<button type="button" class="workspace-chip" on:click={() => nudge(-0.5)}>−0.5</button>
						<input
							id="tb-shift"
							class="workspace-field tb-num !w-20 text-center"
							type="number"
							step="0.1"
							bind:value={shift}
						/>
						<button type="button" class="workspace-chip" on:click={() => nudge(0.5)}>+0.5</button>
					</div>
				</div>
			</div>
			{#if output}
				{#if !timed}
					<p class="tb-error" role="status">这段文字没有时间轴，只能整理成纯文字。</p>
				{:else if clipped}
					<p class="tb-error" role="status">有 {clipped} 句挪到了 0 秒之前，都改成从 0 秒开始。</p>
				{/if}
				<pre class="tb-out tb-mono">{output}</pre>
				<div class="lk-foot">
					<button
						type="button"
						class="workspace-secondary-button"
						on:click={() =>
							downloadBlob(
								new Blob([output], { type: 'text/plain;charset=utf-8' }),
								`${name || '歌词'}.${timed ? target : 'txt'}`
							)}>下载</button
					>
					<button type="button" class="workspace-primary-button" on:click={() => copyText(output)}
						>复制</button
					>
				</div>
			{:else}
				<p class="lk-note">
					歌词慢半拍就往前挪（负数），快了就往后挪（正数）。LRC 没有结束时间，转成 SRT
					时每句显示到下一句开始，最多 8 秒。
				</p>
			{/if}
		</section>
	</div>
</div>
