<script lang="ts">
	// 有什么新变化, for family members (admins get the full changelog instead): the newest entry of
	// family-news.ts, shown once per account after an update. Closing it marks it seen.
	import { libraryDestinations, knownModels } from '$lib/utils/destinations';
	import { user, config, models, modelsStatus } from '$lib/stores';
	import { latestFamilyNews, markFamilyNewsSeen } from '$lib/utils/family-news';
	import Modal from './common/Modal.svelte';

	export let show = false;

	const news = latestFamilyNews();
	$: allowed = new Set(libraryDestinations($config, $user, knownModels($models, $modelsStatus)).map(d => d.key));
	$: updates = news?.items.filter(line => (!line.startsWith('视频') || allowed.has('video')) &&
		(!line.startsWith('定时') || allowed.has('schedules'))) ?? [];

	const close = () => {
		if (news) markFamilyNewsSeen(typeof localStorage === 'undefined' ? null : localStorage, $user?.id, news.id);
		show = false;
	};

	// closing by the backdrop or Esc counts as seen too
	let wasShown = false;
	$: if (show) wasShown = true;
	$: if (wasShown && !show) {
		wasShown = false;
		close();
	}
</script>

{#if news}
	<Modal bind:show size="md">
		<div class="px-5 pt-4 pb-5 text-gray-700 dark:text-gray-200" data-family-news>
			<div class="text-lg font-semibold text-gray-900 dark:text-white">有什么新变化</div>
			<div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{news.title}</div>
			<ul class="mt-4 space-y-2 text-sm leading-6">
				{#each updates as item}
					<li class="flex gap-2"><span class="text-gray-400" aria-hidden="true">·</span><span>{item}</span></li>
				{/each}
			</ul>
			<div class="mt-5 flex justify-end">
				<button type="button" class="halo-button halo-button--primary" on:click={close} data-family-news-close
					>知道了</button
				>
			</div>
		</div>
	</Modal>
{/if}
