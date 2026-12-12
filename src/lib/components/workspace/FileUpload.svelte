<script lang="ts">
	import { onDestroy } from 'svelte';
	import { user, config } from '$lib/stores';
	import { uploadFileReliably, uploadErrorText } from '$lib/utils/reliable-upload';
	import { guardUnsavedChanges } from '$lib/utils/unsaved-guard';

	export let uploading = false;
	export let finished: () => void;
	type Entry = { file: File; status: string; id?: string; failed?: boolean };
	let alive = true;
	let entries: Entry[] = [];
	let picker: HTMLInputElement;
	let controller: AbortController | null = null;
	$: allowed = $user && ($user.role === 'admin' || ($user.permissions?.chat?.file_upload ?? true));
	guardUnsavedChanges(() => !!controller);
	onDestroy(() => {
		alive = false;
		controller?.abort();
		uploading = false;
	});

	// Reuse the chat uploader, serially so only one file at a time needs hashing on a phone.
	async function upload(batch: Entry[]) {
		if (controller || !allowed || !batch.length) return;
		const owner = $user?.id;
		const token = localStorage.token;
		uploading = true;
		controller = new AbortController();
		const { signal } = controller;
		const limit = ($config as { file?: { max_size?: number } })?.file?.max_size;
		let changed = false;
		for (const row of batch) {
			if (signal.aborted || localStorage.token !== token) break;
			const file = row.file;
			row.failed = false;
			row.status = '准备上传…';
			entries = entries;
			try {
				if (!file.size) throw new Error('不能上传空文件');
				if (limit != null && file.size > limit * 1024 * 1024)
					throw new Error('超过 ' + limit + ' MB 限制');
				const { file: stored, reused } = await uploadFileReliably(token, file, {
					signal,
					process:
						!/^(image|video|audio)\//.test(file.type) &&
						!/\.(zip|rar|tar|gz|7z|xz)$/i.test(file.name),
					onProgress: ({ percent }) => {
						row.status = percent === 100 ? '正在保存…' : percent + '%';
						entries = entries;
					},
					onRetry: (attempt) => {
						row.status = '网络恢复，正在重试 ' + attempt;
						entries = entries;
					}
				});
				if (!stored?.id) throw new Error('未收到文件编号，请刷新后确认');
				row.id = stored.id;
				row.status = reused ? '已复用同一文件' : stored.error || '已上传';
				changed = true;
			} catch (e) {
				row.failed = true;
				row.status = signal.aborted ? '已停止' : uploadErrorText(e);
			}
			entries = entries;
		}
		for (const row of batch) {
			if (!row.id && !row.failed) {
				row.failed = true;
				row.status = '未上传';
			}
		}
		entries = entries;
		controller = null;
		uploading = false;
		if (alive && changed && $user?.id === owner && localStorage.token === token) finished();
	}

	function pick() {
		const batch = Array.from(picker.files ?? [], (file) => ({ file, status: '等待上传' }));
		picker.value = '';
		entries = [...entries.filter((row) => row.failed), ...batch];
		void upload(batch);
	}
</script>

{#if allowed}
	<input
		hidden
		type="file"
		multiple
		aria-label="选择上传文件"
		bind:this={picker}
		on:change={pick}
	/>
	<button
		type="button"
		class="workspace-primary-button"
		disabled={!!controller}
		on:click={() => picker.click()}>上传文件</button
	>
	{#if entries.length}
		<div
			class="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-overlay)] p-3 text-xs space-y-2"
		>
			<div class="flex items-center gap-3">
				<span role="status">已完成 {entries.filter((r) => r.id).length} / {entries.length}</span>
				{#if controller}
					<button type="button" class="workspace-chip" on:click={() => controller?.abort()}
						>停止上传</button
					>
				{:else}
					{#if entries.some((r) => r.failed)}<button
							type="button"
							class="workspace-chip"
							on:click={() => upload(entries.filter((r) => r.failed))}>重试未完成项</button
						>{/if}
					<button type="button" class="workspace-chip" on:click={() => (entries = [])}
						>收起记录</button
					>
				{/if}
			</div>
			<div class="max-h-[24dvh] overflow-auto">
				{#each entries as row}
					<div class="flex gap-2 py-1 items-center">
						<span class="truncate flex-1">{row.file.name}</span>
						<span class="max-w-[50%] break-all" class:text-amber-600={row.failed}>{row.status}</span
						>
						{#if row.id}<a
								class="halo-link"
								href={'/workspace/files?item=' + encodeURIComponent(row.id)}>查看</a
							>{/if}
					</div>
				{/each}
			</div>
		</div>
	{/if}
{/if}
