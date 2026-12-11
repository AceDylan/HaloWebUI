<script lang="ts">
	// 安装 App: the browser's own install banner is held back (pwa.ts keeps the event so the
	// install can be offered at a better moment); this card is that moment. On iPhone / iPad
	// there is no install event, so it says where Safari's 「添加到主屏幕」 is.
	import { toast } from 'svelte-sonner';

	import { pwaInstallState, promptPWAInstall } from '$lib/utils/pwa';

	let busy = false;

	const install = async () => {
		if (busy) return;
		busy = true;
		try {
			const accepted = await promptPWAInstall();
			if (accepted) toast.success('已安装，可以从主屏幕打开了');
		} finally {
			busy = false;
		}
	};

	$: state = $pwaInstallState;
	$: hint =
		state.manualHint === 'ios'
			? '在 Safari 里点底部的「分享」按钮，再选「添加到主屏幕」。'
			: state.manualHint === 'android'
				? '在浏览器菜单（右上角 ⋮）里选「安装应用」或「添加到主屏幕」。'
				: '在浏览器地址栏右侧点「安装」图标，或在菜单里选「安装应用」。';
</script>

{#if !state.installed}
	<section class="glass-section p-5" data-install-app>
		<div class="flex items-start justify-between gap-3">
			<div class="min-w-0">
				<div class="text-base font-semibold text-gray-800 dark:text-gray-100">安装成 App</div>
				<div class="mt-0.5 text-xs leading-5 text-gray-500 dark:text-gray-400">
					装到主屏幕后像普通 App 一样全屏打开，切换回来更快，完成提醒也更可靠。
				</div>
				{#if !state.canInstall}
					<div class="mt-2 text-xs leading-5 text-gray-600 dark:text-gray-300" data-install-hint>
						{hint}
					</div>
				{/if}
			</div>
			{#if state.canInstall}
				<button
					type="button"
					class="halo-button halo-button--primary shrink-0"
					disabled={busy}
					on:click={install}
					data-install-button>安装</button
				>
			{/if}
		</div>
	</section>
{/if}
