<script lang="ts">
	// 「对话路由」: the model every conversation is answered with, what it falls back to, and how
	// hard it thinks (the default effort is shared with 消息网关; per-model overrides below it).
	// The draft belongs to HermesRouting.svelte; edits go back through `bind:draft` and the
	// setters it passes down, so the route map and the save bar follow.
	import type { HermesRouting, HermesRoutingModel } from '$lib/apis/hermes';
	import {
		EFFORT_OPTIONS,
		ROUTING_MAX_FALLBACKS,
		effortLabel,
		modelLabel
	} from '$lib/utils/hermes-routing';
	import ModelPicker from './ModelPicker.svelte';
	import ChainEditor from './ChainEditor.svelte';

	export let draft: HermesRouting;
	export let modelIds: string[] = [];
	export let mainModel: HermesRoutingModel | undefined = undefined;
	/** the effort 消息网关 has (the same setting), and whether hermes' copy differs from it */
	export let haloEffort = '';
	export let savedEffort = '';
	export let effortOutOfSync = false;
	export let dirty = false;
	export let saving = false;
	export let setMain: (id: string) => void;
	export let setEffort: (effort: string) => void;
	export let setOverride: (model: string, effort: string) => void;
	export let syncEffortNow: () => void;

	let overridesOpen = false;

	$: overrideEntries = Object.entries(draft.reasoning_overrides ?? {});
	$: overrideCandidates = modelIds.filter((id) => !(draft.reasoning_overrides ?? {})[id]);
</script>

<section class="glass-item hr-card" data-section="main">
	<header class="hr-card-head">
		<div class="hr-card-heading">
			<h3 class="hr-card-title">对话主模型</h3>
			<p class="hr-card-hint">
				网页、Telegram、QQ 和定时任务默认都由它回答；对话里单独选过模型的不受影响。
			</p>
		</div>
	</header>

	<div class="hr-fields">
		<div class="hr-field" data-jump="main">
			<div class="hr-field-label">主模型</div>
			<div class="hr-field-ctl">
				<ModelPicker
					label="主模型"
					value={draft.main}
					models={modelIds}
					oauthLabel="已登录 Codex"
					on:change={(e) => setMain(e.detail)}
				/>
				{#if mainModel && !mainModel.vision}
					<p class="hr-note">
						{modelLabel(mainModel.id)} 不能直接看图：附图会先交给「媒体识别」描述成文字。
					</p>
				{/if}
			</div>
		</div>

		<div class="hr-field" data-jump="fallback">
			<div class="hr-field-label">
				失败时依次换<small>最多 {ROUTING_MAX_FALLBACKS} 个</small>
			</div>
			<div class="hr-field-ctl">
				<ChainEditor
					label="兜底链"
					chain={draft.fallback}
					models={modelIds}
					primary={draft.main}
					limit={ROUTING_MAX_FALLBACKS}
					emptyText="不兜底：主模型挂了就没人回答"
					on:change={(e) => (draft.fallback = e.detail)}
				/>
			</div>
		</div>

		<div class="hr-field" data-jump="effort" data-effort-picker>
			<div class="hr-field-label">思考强度</div>
			<div class="hr-field-ctl">
				<div class="hr-picker hr-effort" role="radiogroup" aria-label="思考强度">
					{#each EFFORT_OPTIONS as opt (opt.value)}
						<button
							type="button"
							class="halo-wb-opt hr-effort-pill"
							role="radio"
							data-effort={opt.value}
							title={opt.hint}
							aria-checked={draft.reasoning_effort === opt.value}
							on:click={() => setEffort(opt.value)}
						>
							{opt.label}
						</button>
					{/each}
				</div>
				<p class="hr-note">
					网页、Telegram、QQ、命令行都按这一档，和<a class="hr-link-text" href="/settings/haloclaw"
						>消息网关</a
					>的默认思考强度是同一个值；模型不支持时自动降档。
				</p>
				{#if effortOutOfSync && !dirty}
					<p class="hr-note hr-note-warn" data-effort-out-of-sync>
						消息网关为「{effortLabel(haloEffort)}」，Hermes 配置为「{effortLabel(savedEffort)}」
						<button type="button" class="hr-mini-btn" disabled={saving} on:click={syncEffortNow}
							>立即同步</button
						>
					</p>
				{/if}
			</div>
		</div>

		<div class="hr-field" data-jump="overrides" data-effort-overrides>
			<div class="hr-field-label">按模型单独设置</div>
			<div class="hr-field-ctl">
				<button
					type="button"
					class="hr-mini-btn hr-disclose"
					aria-expanded={overridesOpen}
					on:click={() => (overridesOpen = !overridesOpen)}
				>
					{overrideEntries.length ? `${overrideEntries.length} 个模型单独设置` : '没有单独设置'}
					<span class="hr-chev" aria-hidden="true"></span>
				</button>
				{#if overridesOpen}
					<div class="hr-overrides-list">
						<p class="hr-note">
							只对不走全局同步的模型生效（如 Claude、原生
							Gemini）；设为「跟随全局」就是去掉单独设置。
						</p>
						{#each overrideEntries as [key, eff] (key)}
							<div class="hr-override-row" data-override={key}>
								<span class="hr-model-name">{modelLabel(key)}</span>
								<select
									class="glass-input hr-override-select"
									aria-label="{modelLabel(key)} 思考强度"
									value={eff}
									on:change={(e) => setOverride(key, e.currentTarget.value)}
								>
									<option value="">跟随全局</option>
									{#each EFFORT_OPTIONS as opt (opt.value)}
										<option value={opt.value}>{opt.label}</option>
									{/each}
								</select>
							</div>
						{/each}
						{#if overrideCandidates.length > 0}
							<div class="hr-override-row">
								<select
									class="glass-input hr-override-select"
									aria-label="添加按模型思考强度覆盖"
									value=""
									on:change={(e) => {
										const picked = e.currentTarget.value;
										if (picked) {
											setOverride(picked, draft.reasoning_effort || 'high');
											e.currentTarget.value = '';
										}
									}}
								>
									<option value="">+ 为模型添加单独思考强度…</option>
									{#each overrideCandidates as id (id)}
										<option value={id}>{modelLabel(id)}</option>
									{/each}
								</select>
							</div>
						{/if}
					</div>
				{/if}
			</div>
		</div>
	</div>
</section>
