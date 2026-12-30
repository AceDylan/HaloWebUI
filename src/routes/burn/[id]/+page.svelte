<script lang="ts">
	/**
	 * A 阅后即焚 link, opened by someone who may have no account. Loading the page only asks whether
	 * the text is still there; pressing 查看 takes it from the server, which forgets it at once, and
	 * decrypts it here with the key after `#`.
	 */
	import { onDestroy, onMount } from 'svelte';
	import CircleAlert from 'lucide-svelte/icons/circle-alert';
	import Eye from 'lucide-svelte/icons/eye';
	import Flame from 'lucide-svelte/icons/flame';
	import KeyRound from 'lucide-svelte/icons/key-round';
	import LockKeyhole from 'lucide-svelte/icons/lock-keyhole';
	import Unlink from 'lucide-svelte/icons/unlink';
	import WifiOff from 'lucide-svelte/icons/wifi-off';
	import { page } from '$app/stores';
	import { replaceState } from '$app/navigation';
	import { openBurnNote, peekBurnNote } from '$lib/apis/burn';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import '$lib/components/links/links.css';
	import { WEBUI_NAME } from '$lib/stores';
	import { parseFragment, unseal, type Sealed } from '$lib/utils/burn-crypto';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { createReloadHold } from '$lib/utils/reload-hold';

	type View = 'checking' | 'ready' | 'locked' | 'shown' | 'gone' | 'cut' | 'broken' | 'offline';
	const HEADS = {
		ready: { icon: LockKeyhole, title: '有人给你发了一段加密内容' },
		locked: { icon: KeyRound, title: '输入口令' },
		shown: { icon: Eye, title: '内容' },
		gone: { icon: Flame, title: '内容已销毁' },
		cut: { icon: Unlink, title: '链接不完整' },
		broken: { icon: CircleAlert, title: '解不开' },
		offline: { icon: WifiOff, title: '连不上服务器' }
	};

	const id = $page.params.id ?? '';
	let view: View = 'checking';
	let key: ReturnType<typeof parseFragment> = null;
	let sealed: Sealed | null = null;
	let text = '';
	let passphrase = '';
	let wrong = false;
	let busy = false;
	let copied = '';

	// once taken it exists only on this page: an automatic reload would lose it
	const hold = createReloadHold();
	$: hold.set(view === 'shown' || view === 'locked');
	onDestroy(() => hold.set(false));

	const check = async () => {
		view = 'checking';
		// said before anything is used up
		key = parseFragment(window.location.hash);
		if (!key) return (view = 'cut');
		try {
			view = (await peekBurnNote(id)).available ? 'ready' : 'gone';
		} catch {
			view = 'offline';
		}
	};
	onMount(check);

	const decrypt = async () => {
		if (!sealed || !key) return;
		busy = true;
		wrong = false;
		try {
			text = await unseal(sealed, key.secret, passphrase);
			sealed = null;
			passphrase = '';
			view = 'shown';
		} catch {
			if (key.locked) wrong = true;
			else view = 'broken';
		} finally {
			busy = false;
		}
	};

	const open = async () => {
		if (busy || !key) return;
		busy = true;
		try {
			sealed = await openBurnNote(id);
		} catch (error) {
			view = (error as { status?: number })?.status === 410 ? 'gone' : 'offline';
			busy = false;
			return;
		}
		// the key has done its work: keep it out of the address bar and the history
		replaceState(window.location.pathname, {});
		if (key.locked) {
			view = 'locked';
			busy = false;
		} else await decrypt();
	};

	const copy = async () => {
		copied = (await copyToClipboard(text)) ? '已复制' : '复制失败，请手动选中';
	};
</script>

<svelte:head>
	<title>阅后即焚 | {$WEBUI_NAME}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<main
	class="lk lk-public flex min-h-[100dvh] w-full flex-col items-center justify-center gap-5 px-4 py-8 text-sm text-gray-800 dark:text-gray-100"
>
	<div class="lk-brand">
		<svg class="halo-mark" viewBox="0 0 120 120" aria-hidden="true">
			<path class="halo-mark__ring" d="M60 17 A43 43 0 1 1 17 60" />
			<circle class="halo-mark__core" cx="60" cy="60" r="13" />
		</svg>
		<span class="halo-wordmark">{$WEBUI_NAME}</span>
	</div>
	<section class="workspace-section lk-sheet w-full max-w-xl" data-burn-view={view}>
		{#if view === 'checking'}
			<div class="flex justify-center py-6" aria-busy="true"><Spinner className="size-5" /></div>
		{:else}
			<header class="flex items-center gap-3.5 pb-1">
				<div class="halo-page-icon shrink-0">
					<svelte:component this={HEADS[view].icon} strokeWidth={2} aria-hidden="true" />
				</div>
				<h1 class="lk-title min-w-0">{HEADS[view].title}</h1>
			</header>
			{#if view === 'ready'}
				<p>只能看一次。点「查看」后服务器立即删除，请准备好再打开。</p>
				<div class="lk-foot">
					<button type="button" class="workspace-primary-button" disabled={busy} on:click={open}
						>{busy ? '正在打开…' : '查看'}</button
					>
				</div>
			{:else if view === 'locked'}
				<p>向发送人要口令。内容已从服务器删除，请不要关闭或刷新这个页面。</p>
				{#if wrong}<p role="alert" class="text-amber-700 dark:text-amber-300">
						口令不对，可以再试。
					</p>{/if}
				<form class="lk-foot" on:submit|preventDefault={decrypt}>
					<div class="lk-pass">
						<KeyRound class="size-3.5" strokeWidth={2} aria-hidden="true" />
						<input
							class="workspace-field"
							aria-label="口令"
							autocomplete="off"
							maxlength="200"
							bind:value={passphrase}
						/>
					</div>
					<button class="workspace-primary-button" disabled={busy || !passphrase}
						>{busy ? '正在解密…' : '解密'}</button
					>
				</form>
			{:else if view === 'shown'}
				<pre
					class="lk-out max-h-[60dvh] overflow-auto break-words whitespace-pre-wrap select-text"
					data-burn-text>{text}</pre>
				<p class="lk-note">服务器上已经删除，关闭或刷新这个页面就再也看不到了。</p>
				<div class="lk-foot">
					<span class="lk-note" role="status">{copied}</span>
					<button type="button" class="workspace-primary-button" on:click={copy}>复制</button>
				</div>
			{:else if view === 'gone'}
				<p>可能已被查看，或超过了 10 分钟。如果你没有看过，请告诉发送人更换里面的密码。</p>
			{:else if view === 'cut'}
				<p>链接里 # 后面的部分丢了，内容还没有被打开。请让发送人重新复制整条链接给你。</p>
			{:else if view === 'broken'}
				<p>链接里的密钥不对，内容已经销毁。请让发送人重新发一条。</p>
			{:else}
				<div class="lk-foot">
					<button type="button" class="workspace-primary-button" on:click={check}>重试</button>
				</div>
			{/if}
		{/if}
	</section>
</main>
