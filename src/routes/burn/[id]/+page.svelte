<script lang="ts">
	/**
	 * A 阅后即焚 link, opened by someone who may have no account. Loading the page only asks whether
	 * the text is still there; pressing 查看 takes it from the server, which forgets it at once, and
	 * decrypts it here with the key after `#`.
	 */
	import { onDestroy, onMount } from 'svelte';
	import { page } from '$app/stores';
	import { replaceState } from '$app/navigation';
	import { openBurnNote, peekBurnNote } from '$lib/apis/burn';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import { WEBUI_NAME } from '$lib/stores';
	import { parseFragment, unseal, type Sealed } from '$lib/utils/burn-crypto';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { createReloadHold } from '$lib/utils/reload-hold';

	type View = 'checking' | 'ready' | 'locked' | 'shown' | 'gone' | 'cut' | 'broken' | 'offline';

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
	class="flex min-h-[100dvh] w-full items-center justify-center bg-white px-4 py-8 text-sm text-gray-800 dark:bg-gray-900 dark:text-gray-100"
>
	<section class="workspace-section w-full max-w-2xl space-y-4" data-burn-view={view}>
		{#if view === 'checking'}
			<div class="flex justify-center py-6" aria-busy="true"><Spinner className="size-5" /></div>
		{:else if view === 'ready'}
			<h1 class="text-lg font-semibold">有人给你发了一段加密内容</h1>
			<p>只能看一次。点「查看」后服务器立即删除，请准备好再打开。</p>
			<button type="button" class="workspace-primary-button" disabled={busy} on:click={open}
				>{busy ? '正在打开…' : '查看'}</button
			>
		{:else if view === 'locked'}
			<h1 class="text-lg font-semibold">输入口令</h1>
			<p>向发送人要口令。内容已从服务器删除，请不要关闭或刷新这个页面。</p>
			<form class="flex flex-wrap gap-2" on:submit|preventDefault={decrypt}>
				<input
					class="workspace-field grow basis-48"
					aria-label="口令"
					autocomplete="off"
					maxlength="200"
					bind:value={passphrase}
				/>
				<button class="workspace-primary-button" disabled={busy || !passphrase}
					>{busy ? '正在解密…' : '解密'}</button
				>
			</form>
			{#if wrong}<p role="alert" class="text-amber-700 dark:text-amber-300">
					口令不对，可以再试。
				</p>{/if}
		{:else if view === 'shown'}
			<h1 class="text-lg font-semibold">内容</h1>
			<pre
				class="max-h-[60dvh] overflow-auto rounded-xl border border-[var(--surface-border)] p-3 font-mono text-sm break-words whitespace-pre-wrap select-text"
				data-burn-text>{text}</pre>
			<div class="flex flex-wrap items-center gap-3">
				<button type="button" class="workspace-primary-button" on:click={copy}>复制</button>
				<span role="status">{copied}</span>
			</div>
			<p class="text-xs opacity-75">服务器上已经删除，关闭或刷新这个页面就再也看不到了。</p>
		{:else if view === 'gone'}
			<h1 class="text-lg font-semibold">内容已销毁</h1>
			<p>可能已被查看，或超过了 10 分钟。如果你没有看过，请告诉发送人更换里面的密码。</p>
		{:else if view === 'cut'}
			<h1 class="text-lg font-semibold">链接不完整</h1>
			<p>链接里 # 后面的部分丢了，内容还没有被打开。请让发送人重新复制整条链接给你。</p>
		{:else if view === 'broken'}
			<h1 class="text-lg font-semibold">解不开</h1>
			<p>链接里的密钥不对，内容已经销毁。请让发送人重新发一条。</p>
		{:else}
			<h1 class="text-lg font-semibold">连不上服务器</h1>
			<button type="button" class="workspace-primary-button" on:click={check}>重试</button>
		{/if}
	</section>
</main>
