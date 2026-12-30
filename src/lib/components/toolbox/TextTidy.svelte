<script lang="ts">
	/** 文字整理: an answer's Markdown, or a PDF's broken lines, made fit to paste elsewhere. */
	import { onDestroy } from 'svelte';
	import { createReloadHold } from '$lib/utils/reload-hold';
	import {
		TIDY_OPTIONS,
		countText,
		defaultTidy,
		tidyText,
		type TidyOptions
	} from '$lib/utils/toolbox/text';
	import { copyText } from './shared';

	let text = '';
	let options = defaultTidy();

	const toggle = (key: keyof TidyOptions) => (options = { ...options, [key]: !options[key] });
	$: output = tidyText(text, options);
	$: count = countText(output);
	const minutes = (seconds: number) =>
		seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;

	const hold = createReloadHold();
	$: hold.set(!!text.trim());
	onDestroy(() => hold.set(false));
</script>

<div class="lk-page">
	<div class="tb-cols is-even">
		<section class="workspace-section lk-sheet" aria-label="原文">
			<textarea
				class="lk-text is-tall"
				rows="9"
				aria-label="原文"
				placeholder="把 AI 的回答、网页或 PDF 里复制的文字贴在这里"
				bind:value={text}
			></textarea>
			<div class="lk-foot !justify-start">
				<div class="tb-chips" role="group" aria-label="要做的整理">
					{#each TIDY_OPTIONS as option (option.key)}
						<button
							type="button"
							class="workspace-chip"
							title={option.hint}
							aria-pressed={options[option.key]}
							on:click={() => toggle(option.key)}>{option.label}</button
						>
					{/each}
				</div>
			</div>
		</section>

		<section class="workspace-section lk-sheet" aria-label="整理后" data-tool-text>
			{#if output}
				<div class="tb-out" data-tool-output>{output}</div>
				<div class="lk-foot">
					<p class="lk-note is-start" role="status">
						{count.words} 字，{count.chars} 个字符，{count.lines} 行，念出来约 {minutes(
							count.seconds
						)}
					</p>
					{#if text}
						<button type="button" class="workspace-secondary-button" on:click={() => (text = '')}
							>清空</button
						>
					{/if}
					<button type="button" class="workspace-primary-button" on:click={() => copyText(output)}
						>复制</button
					>
				</div>
			{:else}
				<ul class="flex flex-col gap-2.5">
					{#each TIDY_OPTIONS as option (option.key)}
						<li>
							<span class="font-medium">{option.label}</span>
							<span class="lk-note ml-1">{option.hint}</span>
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	</div>
</div>
