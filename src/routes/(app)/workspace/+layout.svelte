<script lang="ts">
	import type { Writable } from 'svelte/store';
	import { onMount, getContext } from 'svelte';
	import { WEBUI_NAME, showSidebar, user, mobile } from '$lib/stores';
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';

	import MenuLines from '$lib/components/icons/MenuLines.svelte';
	import WorkspaceHero from '$lib/components/workspace/shell/WorkspaceHero.svelte';
	import ModeDock from '$lib/components/scifi/ModeDock.svelte';
	import ModeHero from '$lib/components/starcore/ModeHero.svelte';
	import { getActiveWorkspaceTab } from '$lib/components/workspace/shell/meta';
	import { toast } from 'svelte-sonner';
	import { deniedWorkspaceMessage, deniedWorkspacePage } from '$lib/utils/workspace-access';

	const i18n: Writable<any> = getContext('i18n');

	let loaded = false;

	onMount(async () => {
		// A page this account can't use: say so, then go home (it used to go home without a word).
		const denied = deniedWorkspacePage($page.url.pathname, $user);
		if (denied) {
			toast.info(deniedWorkspaceMessage(denied));
			goto('/');
			return;
		}

		loaded = true;
	});

	// The image and video studios are chat modes (the sidebar's 生图 / 视频 open them): they get a mode
	// page's header, like 讨论台 and 协作台, instead of a page title.
	$: studio = $page.url.pathname.startsWith('/workspace/images');
	$: videoStudio = $page.url.pathname.startsWith('/workspace/videos');
	$: modePage = studio || videoStudio;
	// The other pages (助手, 提示词, and the unused ones still open by URL) are reached from the
	// sidebar: each shows its own name, there is no "workspace" around them any more.
	$: activeTab = getActiveWorkspaceTab($page.url.pathname);
	$: personal = $page.url.pathname === '/workspace/files';
	$: toolbox = ['/workspace/toolbox', '/workspace/links'].includes($page.url.pathname);
	// An admin's 笔记 is the 日志 page, with its own header (routes/(app)/workspace/notes)
	$: journal = $page.url.pathname === '/workspace/notes' && $user?.role === 'admin';
	$: pageName = personal ? '我的文件与项目' : toolbox ? '工具' : journal ? '日志' : studio
		? '生图工作台'
		: videoStudio
			? '视频工作台'
			: activeTab
				? $i18n.t(activeTab.labelKey)
				: '';
</script>

<svelte:head>
	<title>
		{pageName ? `${pageName} | ` : ''}{$WEBUI_NAME}
	</title>
</svelte:head>

{#if loaded}
	<div class="relative flex flex-col w-full h-screen max-h-[100dvh] max-w-full">
		<nav
			data-halo-layer="0"
			class="drag-region {modePage ? 'halo-mode-nav px-3 py-2' : 'px-2.5 pt-1 pb-1.5 md:backdrop-blur-xl'}"
		>
			<!-- 生图 / 视频: the same bar as 精答 / 讨论台 / 协作台 (menu, then the dock on one row) -->
			<div class="flex flex-nowrap items-center {modePage ? 'gap-2' : 'gap-1'}">
				<div class="{$mobile ? '' : 'hidden'} self-center flex flex-none items-center">
					<button
						id="sidebar-toggle-button"
						class="cursor-pointer {modePage ? 'rounded-xl p-1.5 hover:bg-gray-100 dark:hover:bg-gray-850' : 'halo-icon-btn !p-1.5'}"
						on:click={() => {
							showSidebar.set(!$showSidebar);
						}}
						aria-label={$i18n.t('Toggle Sidebar')}
					>
						<div class=" m-auto self-center">
							<MenuLines />
						</div>
					</button>
				</div>

				{#if modePage}
					<!-- 生图 / 视频 are chat modes: the same dock as 精答 / 讨论台 / 协作台 -->
					<h1 class="sr-only">{pageName}</h1>
					<ModeDock current={studio ? 'studio' : 'video'} />
				{:else}
					<div class="halo-crumb flex items-center px-1 py-1">
						{pageName}
					</div>
				{/if}
			</div>
		</nav>

		<div
			class="pb-1 px-[18px] flex-1 max-h-full overflow-y-auto"
			id="workspace-container"
			data-halo-mode={studio ? 'images' : videoStudio ? 'videos' : undefined}
			data-sc-kind={studio ? 'image' : videoStudio ? 'video' : undefined}
		>
			<div class="max-w-6xl mx-auto flex min-h-full flex-col gap-4 pb-4">
				{#if studio}
					<div class="pt-1 sm:pt-4">
						<ModeHero
							mode="images"
							kind="image"
							code="Halo Studio"
							tagline="生图工作台"
							title="把想法画出来"
							flowLabel="生图怎么进行"
							steps={['写提示词', '加参考图 · 套模板', '渲染', '进图库，随时再改']}
							data-studio-hero
						/>
					</div>
				{:else if videoStudio}
					<div class="pt-1 sm:pt-4">
						<ModeHero
							mode="videos"
							kind="video"
							code="Halo Studio"
							tagline="视频"
							title="把想法做成片"
							flowLabel="视频怎么做"
							steps={['写想法 · 加素材', '选做法和执行者', 'Hermes / runner 制作', '进视频库，随时回看']}
							description="写下想要的视频、附上图片或素材，交给 Hermes 或 runner 用代码做成片：动态图形、画面运镜、配音字幕。对话和 runner 交付的视频都会自动进视频库。"
							data-studio-hero
							data-video-hero
						/>
					</div>
				{:else if !personal && !toolbox && !journal}
					<WorkspaceHero {activeTab} />
				{/if}
				<div data-halo-layer="2" class="flex-1 min-h-0">
					<slot />
				</div>
			</div>
		</div>
	</div>
{/if}
