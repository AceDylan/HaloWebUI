<script lang="ts">
	// 新成员默认设置: what a family account starts with when it is created (users.py
	// /users/default/settings). Only the few choices a family member would otherwise have to find
	// themselves; any other default already saved on the server is kept as it is. Existing
	// accounts are not changed. 记忆 is left to each member to turn on (the server does not take
	// it as a default: user_default_settings.py).
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';

	import { models } from '$lib/stores';
	import {
		getNewUserDefaultSettings,
		updateNewUserDefaultSettings,
		type NewUserDefaultSettings
	} from '$lib/apis/users';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';
	import Switch from '$lib/components/common/Switch.svelte';
	import { getModelChatDisplayName } from '$lib/utils/model-display';

	// The app's own defaults: a key equal to these is left out, so saving changes only what differs.
	const APP_DEFAULTS = { widescreenMode: false, autoFollowUps: true } as const;
	type BoolKey = keyof typeof APP_DEFAULTS;
	const SWITCHES: { key: BoolKey; label: string; hint: string }[] = [
		{ key: 'widescreenMode', label: '宽屏', hint: '对话内容铺满整个宽度' },
		{ key: 'autoFollowUps', label: '回答后给出追问建议', hint: '每次回答后推荐几个可以接着问的问题' }
	];

	let open = false;
	let state: 'loading' | 'ready' | 'failed' = 'loading';
	let saving = false;
	let saved: NewUserDefaultSettings | null = null;

	let model = '';
	let system = '';
	let flags: Record<BoolKey, boolean> = { ...APP_DEFAULTS };

	$: modelOptions = [
		{ value: '', label: '不指定（用系统默认模型）' },
		...($models ?? [])
			.filter((m: any) => m?.id && !m?.info?.meta?.hidden)
			.map((m: any) => ({ value: m.id, label: getModelChatDisplayName(m) || m.name || m.id }))
	];

	const load = async () => {
		state = 'loading';
		try {
			saved = await getNewUserDefaultSettings(localStorage.token);
			const ui = (saved?.ui ?? {}) as Record<string, unknown>;
			model = Array.isArray(ui.models) && typeof ui.models[0] === 'string' ? (ui.models[0] as string) : '';
			system = typeof ui.system === 'string' ? ui.system : '';
			flags = Object.fromEntries(
				SWITCHES.map(({ key }) => [key, typeof ui[key] === 'boolean' ? (ui[key] as boolean) : APP_DEFAULTS[key]])
			) as Record<BoolKey, boolean>;
			state = 'ready';
		} catch {
			state = 'failed';
		}
	};

	const save = async () => {
		if (saving) return;
		saving = true;
		const ui: Record<string, unknown> = { ...((saved?.ui ?? {}) as Record<string, unknown>) };
		if (model) ui.models = [model];
		else delete ui.models;
		if (system.trim()) ui.system = system.trim();
		else delete ui.system;
		for (const { key } of SWITCHES) {
			if (flags[key] === APP_DEFAULTS[key]) delete ui[key];
			else ui[key] = flags[key];
		}
		try {
			saved = await updateNewUserDefaultSettings(localStorage.token, { ...(saved ?? {}), ui });
			toast.success('已保存，之后新建的成员会用这些设置');
		} catch (error) {
			toast.error(`没保存成功：${error}`);
		} finally {
			saving = false;
		}
	};

	onMount(load);
</script>

<section class="glass-section p-5" data-new-member-defaults>
	<button
		type="button"
		class="flex w-full items-start justify-between gap-3 text-left"
		aria-expanded={open}
		on:click={() => (open = !open)}
	>
		<div class="min-w-0">
			<div class="text-base font-semibold text-gray-800 dark:text-gray-100">新成员默认设置</div>
			<div class="mt-0.5 text-xs leading-5 text-gray-500 dark:text-gray-400">
				新建的家庭账号一开始就用这些设置，省得每个人自己去找。已有的成员不受影响。
			</div>
		</div>
		<span class="shrink-0 text-xs text-gray-500" aria-hidden="true">{open ? '收起 ▴' : '展开 ▾'}</span>
	</button>

	{#if open}
		{#if state === 'loading'}
			<div class="mt-4 text-xs text-gray-500 dark:text-gray-400">正在读取…</div>
		{:else if state === 'failed'}
			<div class="mt-4 flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
				没读到默认设置。
				<button type="button" class="underline" on:click={load}>重试</button>
			</div>
		{:else}
			<div class="mt-4 space-y-4">
				<div>
					<div class="mb-1 text-sm font-medium text-gray-700 dark:text-gray-200">默认模型</div>
					<HaloSelect bind:value={model} options={modelOptions} searchEnabled searchPlaceholder="搜索模型" />
				</div>

				{#each SWITCHES as item (item.key)}
					<div class="flex items-center justify-between gap-3" data-new-member-switch={item.key}>
						<div class="min-w-0">
							<div class="text-sm text-gray-700 dark:text-gray-200">{item.label}</div>
							<div class="text-xs text-gray-500 dark:text-gray-400">{item.hint}</div>
						</div>
						<Switch bind:state={flags[item.key]} />
					</div>
				{/each}

				<div>
					<div class="mb-1 text-sm font-medium text-gray-700 dark:text-gray-200">默认的系统提示词</div>
					<textarea
						bind:value={system}
						rows="3"
						maxlength="12000"
						placeholder="选填，例如：回答尽量简短，用中文。"
						class="w-full rounded-xl border border-gray-200 bg-transparent px-3 py-2 text-sm outline-none focus:border-gray-400 dark:border-gray-700"
					/>
				</div>

				<div class="flex justify-end">
					<button
						type="button"
						class="halo-button halo-button--primary"
						disabled={saving}
						on:click={save}
						data-new-member-save>{saving ? '保存中…' : '保存'}</button
					>
				</div>
			</div>
		{/if}
	{/if}
</section>
