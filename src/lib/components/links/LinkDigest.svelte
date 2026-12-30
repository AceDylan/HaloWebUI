<script lang="ts">
	/** 链接要点: paste a link (or the text itself, or pick a video file), read its key points. */
	import { onDestroy, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import {
		cancelLinkDigest,
		getLinkDigest,
		startLinkDigest,
		startVideoDigest,
		type LinkDigestJob
	} from '$lib/apis/links';
	import { createNewNote } from '$lib/apis/notes';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import ReportMarkdown from '$lib/components/teams/ReportMarkdown.svelte';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { formatError } from '$lib/utils/format-error';
	import { whileHeld } from '$lib/utils/reload-hold';

	const JOB_KEY = 'halo.linkDigest.job'; // this tab's digest, so a reload comes back to it
	const MAX_VIDEO_BYTES = 95 * 1024 * 1024;
	const POLL_MS = 1200;

	let text = '';
	let job: LinkDigestJob | null = null;
	let sending: '' | 'text' | 'video' = '';
	let noteHref = '';
	let savingNote = false;
	let fileInput: HTMLInputElement;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let gone = false;

	$: running = job?.status === 'running';
	$: heading = job?.title || job?.source || '';

	const remember = (id: string) => {
		try {
			if (id) sessionStorage.setItem(JOB_KEY, id);
			else sessionStorage.removeItem(JOB_KEY);
		} catch {
			// private mode: a reload just starts empty
		}
	};

	const poll = async (id: string) => {
		try {
			const next = await getLinkDigest(localStorage.token, id);
			if (gone || job?.id !== id) return;
			job = next;
		} catch (error) {
			if (gone || job?.id !== id) return;
			if ((error as { status?: number })?.status === 404) {
				job = { ...job, status: 'error', error: '服务重启过，请重新提交' };
				remember('');
				return;
			}
			// a dropped connection: the server goes on, ask again
		}
		if (job?.status === 'running') timer = setTimeout(() => poll(id), POLL_MS);
	};

	const show = (started: LinkDigestJob) => {
		clearTimeout(timer);
		job = started;
		noteHref = '';
		remember(started.id);
		void poll(started.id);
	};

	const start = async () => {
		if (!text.trim() || sending || running) return;
		sending = 'text';
		try {
			show(await startLinkDigest(localStorage.token, text));
		} catch (error) {
			toast.error(formatError(error));
		} finally {
			sending = '';
		}
	};

	const pickVideo = async (file: File | undefined) => {
		fileInput.value = '';
		if (!file || sending || running) return;
		if (file.size > MAX_VIDEO_BYTES) return toast.error('视频不能超过 95 MB');
		sending = 'video';
		try {
			show(await whileHeld(() => startVideoDigest(localStorage.token, file)));
		} catch (error) {
			toast.error(formatError(error));
		} finally {
			sending = '';
		}
	};

	const stop = async () => {
		if (!job) return;
		await cancelLinkDigest(localStorage.token, job.id).catch((error) =>
			toast.error(formatError(error))
		);
	};

	const withSource = (done: LinkDigestJob) =>
		done.text.trim() + (done.url ? `\n\n来源：${done.url}` : '');

	const copy = async () => {
		if (job && (await copyToClipboard(withSource(job)))) toast.success('已复制');
		else toast.error('复制失败');
	};

	const saveNote = async () => {
		if (!job || savingNote) return;
		savingNote = true;
		try {
			const note = await createNewNote(localStorage.token, {
				title: heading.slice(0, 80) || '链接要点',
				content: withSource(job)
			});
			noteHref = '/workspace/notes?item=' + encodeURIComponent(note.id);
		} catch (error) {
			toast.error(formatError(error));
		} finally {
			savingNote = false;
		}
	};

	onMount(async () => {
		let id: string | null = null;
		try {
			id = sessionStorage.getItem(JOB_KEY);
		} catch {
			return;
		}
		if (!id) return;
		const found = await getLinkDigest(localStorage.token, id).catch(() => null);
		if (gone || job) return;
		if (found) show(found);
		else remember('');
	});
	onDestroy(() => {
		gone = true;
		clearTimeout(timer);
	});
</script>

<div class="space-y-4">
	<section class="workspace-section space-y-3" data-link-digest>
		<textarea
			class="workspace-field block w-full resize-y py-2.5"
			rows="3"
			aria-label="链接或正文"
			placeholder="粘贴链接，或整段正文"
			bind:value={text}
			on:keydown={(event) => {
				if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.isComposing) {
					event.preventDefault();
					void start();
				}
			}}
		></textarea>
		<div class="flex flex-wrap items-center gap-2">
			<button
				type="button"
				class="workspace-primary-button"
				disabled={!text.trim() || !!sending || running}
				title="Ctrl / ⌘ + Enter"
				on:click={start}>{sending === 'text' ? '正在提交…' : '出要点'}</button
			>
			<button
				type="button"
				class="workspace-secondary-button"
				disabled={!!sending || running}
				on:click={() => fileInput.click()}
				>{sending === 'video' ? '正在上传…' : '上传视频'}</button
			>
			<input
				bind:this={fileInput}
				type="file"
				accept="video/mp4,video/quicktime,video/webm,.mkv"
				hidden
				aria-label="选择视频"
				on:change={(event) => pickVideo(event.currentTarget.files?.[0])}
			/>
		</div>
		<p class="text-xs opacity-75">
			支持网页文章、公众号、抖音和 YouTube。B 站等读不到的，粘贴正文或上传视频（95 MB 以内）。
		</p>
	</section>

	{#if job}
		<section class="workspace-section space-y-3" data-link-digest-result={job.status}>
			<header class="space-y-1">
				<h2 class="text-base font-semibold break-words">
					{#if job.url}<a
							class="hover:underline"
							href={job.url}
							target="_blank"
							rel="noopener noreferrer">{heading}</a
						>{:else}{heading}{/if}
				</h2>
				<p class="text-xs opacity-75">
					{[job.title ? job.source : '', job.author, job.model].filter(Boolean).join(' · ')}
				</p>
			</header>
			{#if job.text}
				<ReportMarkdown id={`link-digest-${job.id}`} content={job.text} />
			{/if}
			{#if running}
				<div class="flex flex-wrap items-center gap-2">
					<p class="flex items-center gap-2 text-sm" role="status">
						<Spinner className="size-4" />{job.step}
					</p>
					<button type="button" class="workspace-chip" on:click={stop}>停止</button>
				</div>
			{:else if job.status === 'error'}
				<p role="alert" class="text-sm text-amber-700 dark:text-amber-300">{job.error}</p>
			{:else if job.status === 'cancelled'}
				<p class="text-sm opacity-75">已停止</p>
			{:else}
				{#if job.note}<p class="text-xs opacity-75">{job.note}</p>{/if}
				<div class="flex flex-wrap gap-2">
					<button type="button" class="workspace-chip" on:click={copy}>复制</button>
					{#if noteHref}
						<a class="workspace-chip" href={noteHref}>已存，查看笔记</a>
					{:else}
						<button type="button" class="workspace-chip" disabled={savingNote} on:click={saveNote}
							>{savingNote ? '正在存…' : '存为笔记'}</button
						>
					{/if}
				</div>
			{/if}
		</section>
	{/if}
</div>
