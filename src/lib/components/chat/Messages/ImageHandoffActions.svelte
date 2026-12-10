<script lang="ts">
	import type { i18n as I18n } from 'i18next';
	import type { Readable } from 'svelte/store';
	// "改这张", "工作台" and "下载" on an image in a reply. The parent is a `.halo-image-card`
	// (the buttons show on its hover / focus, always on touch screens), or — `bare` — a starcore
	// render slot, whose action bar places and shows them (the same as the image studio's).
	import { getContext } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { goto } from '$app/navigation';
	import { translateWithDefault } from '$lib/i18n';
	import PencilSquare from '$lib/components/icons/PencilSquare.svelte';
	import Photo from '$lib/components/icons/Photo.svelte';
	import ArrowDownTray from '$lib/components/icons/ArrowDownTray.svelte';
	import { requestChatImageEdit, studioUrlForImage } from '$lib/utils/image-handoff';
	import { downloadImageFile, imageDownloadErrorKey } from '$lib/utils/image-download';

	const i18n = getContext<Readable<I18n>>('i18n');

	export let url = '';
	export let name = '';
	// The message the reply answers: the studio fills it in as the prompt.
	export let prompt = '';
	/** Inside a render slot's action bar: no placement or hover rules of its own. */
	export let bare = false;

	const tr = (key: string, defaultValue: string) => translateWithDefault($i18n, key, defaultValue);

	const edit = () => {
		if (!requestChatImageEdit(url, name)) {
			toast.error(tr('这张图不能在这里修改', 'This image cannot be edited here'));
		}
	};
	const openInStudio = () => void goto(studioUrlForImage(url, prompt));
	const download = () =>
		void downloadImageFile(url, name).catch((error) => toast.error($i18n.t(imageDownloadErrorKey(error))));
</script>

<div class="{bare ? 'flex flex-wrap justify-end' : 'halo-image-actions absolute right-2 bottom-2 flex'} gap-1.5" data-image-actions>
	<button
		type="button"
		class="flex items-center gap-1 rounded-full border border-white/15 bg-black/60 px-2.5 py-1 text-xs font-medium text-white shadow-sm backdrop-blur-md transition hover:border-white/30 hover:bg-black/80 active:scale-95"
		data-image-action="edit"
		title={tr('把这张图放进输入框，接着改', 'Put this image in the message box to edit it')}
		on:click|stopPropagation={edit}
	>
		<PencilSquare className="size-3.5" strokeWidth="2" />
		{tr('改这张', 'Edit')}
	</button>
	<button
		type="button"
		class="flex items-center gap-1 rounded-full border border-white/15 bg-black/60 px-2.5 py-1 text-xs font-medium text-white shadow-sm backdrop-blur-md transition hover:border-white/30 hover:bg-black/80 active:scale-95"
		data-image-action="studio"
		title={tr('在图片工作台打开（作为参考图）', 'Open in the image studio as a reference')}
		on:click|stopPropagation={openInStudio}
	>
		<Photo className="size-3.5" strokeWidth="2" />
		{tr('工作台', 'Studio')}
	</button>
	<button
		type="button"
		class="flex items-center rounded-full border border-white/15 bg-black/60 p-1.5 text-white shadow-sm backdrop-blur-md transition hover:border-white/30 hover:bg-black/80 active:scale-95"
		data-image-action="download"
		title={tr('下载', 'Download')}
		aria-label={tr('下载', 'Download')}
		on:click|stopPropagation={download}
	>
		<ArrowDownTray className="size-3.5" strokeWidth="2" />
	</button>
</div>

<style>
	.halo-image-actions {
		opacity: 0;
		transition: opacity 150ms ease;
	}
	:global(.halo-image-card:hover) .halo-image-actions,
	:global(.halo-image-card:focus-within) .halo-image-actions {
		opacity: 1;
	}
	@media (hover: none) {
		.halo-image-actions {
			opacity: 1;
		}
	}
</style>
