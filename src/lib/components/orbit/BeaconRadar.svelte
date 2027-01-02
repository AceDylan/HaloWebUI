<script lang="ts">
	// Real-time probe beacon star-map for web searches and AnswerDesk research: each real query,
	// sub-question, or fetched web source lights up a planet beacon that can be tapped to preview.
	// Respects Fold6 touch rules: state transitions only, zero infinite per-frame SVG animations.
	import { artUrl } from './art';
	import { launch } from './launch';
	import {
		beaconRadarStats,
		filterBeacons,
		nextUntaggedBeacon,
		type BeaconFilter,
		type BeaconNode
	} from './beacon-map';
	import {
		INTEL_TAGS,
		MAX_INTEL_PICKS,
		toggleIntelPick,
		type IntelPick,
		type IntelTag
	} from './intel-officer';

	export let beacons: BeaconNode[] = [];
	export let live = false;
	export let title = '';
	/** Enable 精答情报官 tagging on source beacons when true. */
	export let enableIntel = false;
	export let intelPicks: IntelPick[] = [];
	export let onIntelChange: ((picks: IntelPick[]) => void) | null = null;

	let pickedId: string | null = null;
	let filter: BeaconFilter = 'all';

	$: tagByUrl = new Map(intelPicks.map((p) => [p.url, p.tag]));
	$: taggedUrls = new Set(intelPicks.map((p) => p.url));
	$: stats = beaconRadarStats(beacons, taggedUrls);
	$: litCount = stats.lit;
	$: searchingCount = stats.searching;
	$: activeFilter = (
		filter === 'lit' && stats.lit === 0
			? 'all'
			: filter === 'tagged' && stats.tagged === 0
				? 'all'
				: filter
	) as BeaconFilter;
	$: visibleBeacons = filterBeacons(beacons, activeFilter, taggedUrls);
	$: picked = pickedId ? beacons.find((b) => b.id === pickedId) ?? null : null;
	$: showTools = beacons.length >= 3 || (enableIntel && stats.sources >= 2);
	$: heading =
		title ||
		(live
			? litCount
				? `探测信标 · 已点亮 ${litCount} 颗${searchingCount ? `，${searchingCount} 颗检索中` : ''}`
				: `正在星域探测 · ${beacons.length} 处线索`
			: `已探测信标 · 点亮 ${litCount} / ${beacons.length} 颗`);

	function toggle(id: string) {
		pickedId = pickedId === id ? null : id;
	}

	function jumpNextUntagged() {
		const next = nextUntaggedBeacon(beacons, taggedUrls, pickedId);
		if (!next) return;
		if (filter === 'tagged') filter = 'all';
		pickedId = next.id;
	}

	const tagLabel = (tag: IntelTag) => INTEL_TAGS.find((m) => m.key === tag)?.label ?? '';

	function markIntel(node: BeaconNode, tag: IntelTag) {
		if (!node.url || !onIntelChange) return;
		const next = toggleIntelPick(intelPicks, { url: node.url, title: node.detail || node.label }, tag);
		onIntelChange(next);
	}
</script>

{#if beacons.length}
	<section class="not-prose halo-own-size radar" aria-label="探测信标星图" data-halo-beacon-radar>
		<div class="head">
			<img src={artUrl('icon-orb')} alt="" />
			<b>{heading}</b>
			{#if stats.distinctDomains >= 2}
				<small class="domain-pill" data-halo-beacon-domains>{stats.distinctDomains} 站点</small>
			{/if}
			{#if enableIntel}
				<small class="intel-count" data-halo-intel-count>情报标记 {intelPicks.length}/{MAX_INTEL_PICKS}</small>
			{:else if litCount}
				<small>点星点预览</small>
			{/if}
			<button
				type="button"
				class="tool-chip radar-port"
				data-halo-beacon-open-taste
				title="进星港我的眼光看情报官与信源档案"
				on:click={() => void launch('taste')}
			>
				我的眼光 ›
			</button>
		</div>
		{#if showTools}
			<div class="tools" data-halo-beacon-tools>
				<button
					type="button"
					class="tool-chip"
					class:is-on={activeFilter === 'all'}
					aria-pressed={activeFilter === 'all'}
					data-halo-beacon-filter="all"
					on:click={() => (filter = 'all')}
				>
					全部 {stats.total}
				</button>
				{#if stats.lit > 0 && stats.lit < stats.total}
					<button
						type="button"
						class="tool-chip"
						class:is-on={activeFilter === 'lit'}
						aria-pressed={activeFilter === 'lit'}
						data-halo-beacon-filter="lit"
						on:click={() => (filter = 'lit')}
					>
						已点亮 {stats.lit}
					</button>
				{/if}
				{#if enableIntel && stats.tagged > 0}
					<button
						type="button"
						class="tool-chip"
						class:is-on={activeFilter === 'tagged'}
						aria-pressed={activeFilter === 'tagged'}
						data-halo-beacon-filter="tagged"
						on:click={() => (filter = 'tagged')}
					>
						已标 {stats.tagged}
					</button>
				{/if}
				{#if enableIntel && stats.untaggedSources > 0 && intelPicks.length < MAX_INTEL_PICKS}
					<button
						type="button"
						class="tool-chip is-jump"
						data-halo-beacon-next
						on:click={jumpNextUntagged}
					>
						巡检下一颗（{stats.untaggedSources}）
					</button>
				{/if}
			</div>
		{/if}
		<ol class="nodes">
			{#each visibleBeacons as node (node.id)}
				{@const mark = (enableIntel && node.url && tagByUrl.get(node.url)) || null}
				<li class="is-{node.state}" class:is-picked={picked?.id === node.id} class:is-tagged={Boolean(mark)}>
					<button
						type="button"
						aria-expanded={picked?.id === node.id}
						data-halo-beacon={node.id}
						data-state={node.state}
						on:click={() => toggle(node.id)}
					>
						<span class="orb">
							<img src={artUrl(`planet-${node.planetIdx}`)} alt="" />
							{#if mark}<em class="intel-badge is-{mark}" role="img" aria-label={`已标：${tagLabel(mark)}`} title={tagLabel(mark)}></em>{/if}
						</span>
						<span class="lbl">{node.label}</span>
					</button>
				</li>
			{/each}
		</ol>
		{#if picked}
			<div class="preview" data-halo-beacon-preview>
				<div class="preview-meta">
					<b>{picked.label}</b>
					{#if picked.domain && picked.domain !== picked.label}
						<small>{picked.domain}</small>
					{/if}
					<button type="button" class="close" aria-label="收起预览" on:click={() => (pickedId = null)}>×</button>
				</div>
				<p>{picked.detail}</p>
				{#if enableIntel && picked.url && onIntelChange}
					{@const curTag = tagByUrl.get(picked.url) ?? null}
					{@const full = !curTag && intelPicks.length >= MAX_INTEL_PICKS}
					<div class="intel-tags" role="group" aria-label="贴情报标记">
						{#each INTEL_TAGS as meta (meta.key)}
							<button
								type="button"
								class="intel-tag-btn"
								class:is-on={curTag === meta.key}
								disabled={full}
								aria-pressed={curTag === meta.key}
								data-halo-intel-tag={meta.key}
								on:click={() => picked && markIntel(picked, meta.key)}
							>
								{meta.label}
							</button>
						{/each}
					</div>
				{/if}
				{#if picked.url}
					<a href={picked.url} target="_blank" rel="noopener noreferrer">提前查看网页 ↗</a>
				{/if}
			</div>
		{/if}
	</section>
{/if}

<style>
	.radar {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-bottom: 10px;
		padding: 10px 12px;
		border-radius: 15px;
		background:
			radial-gradient(1.2px 1.2px at 14% 26%, rgba(255, 255, 255, 0.72), transparent),
			radial-gradient(1.2px 1.2px at 42% 74%, rgba(255, 233, 168, 0.65), transparent),
			radial-gradient(1.4px 1.4px at 78% 22%, rgba(207, 231, 255, 0.72), transparent),
			linear-gradient(155deg, #2e1d57, #191134);
		color: #f4ecff;
	}
	.head {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}
	.head img {
		width: 18px;
		height: 18px;
		flex: none;
		object-fit: contain;
	}
	.head b {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		font-size: 12px;
		font-weight: 700;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.head small {
		flex: none;
		color: #c5b6e8;
		font-size: 11px;
	}
	.domain-pill {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(85, 189, 255, 0.16);
		color: #bce6ff !important;
		font-weight: 700;
	}
	.tools {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
	}
	.tool-chip {
		min-height: 26px;
		padding: 2px 9px;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.09);
		color: #e4dcfa;
		font-size: 11px;
		font-weight: 650;
		cursor: pointer;
	}
	.tool-chip.is-on {
		background: rgba(255, 200, 61, 0.25);
		color: #ffe89e;
		box-shadow: inset 0 0 0 1px rgba(255, 200, 61, 0.65);
	}
	.tool-chip.is-jump {
		margin-left: auto;
		background: rgba(85, 189, 255, 0.2);
		color: #d6f1ff;
	}
	.nodes {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(72px, 1fr));
		gap: 6px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.nodes button {
		display: flex;
		width: 100%;
		min-height: 58px;
		flex-direction: column;
		align-items: center;
		gap: 4px;
		padding: 5px 4px;
		border-radius: 11px;
		background: rgba(255, 255, 255, 0.06);
		color: inherit;
		transition: background 0.18s ease, transform 0.18s ease;
	}
	.nodes button:hover {
		background: rgba(255, 255, 255, 0.13);
	}
	.nodes li.is-picked button {
		background: rgba(255, 200, 61, 0.22);
		box-shadow: inset 0 0 0 1.5px #ffc83d;
	}
	.orb {
		position: relative;
		display: grid;
		place-items: center;
		width: 30px;
		height: 30px;
		border-radius: 50%;
	}
	.intel-badge {
		position: absolute;
		top: -3px;
		right: -4px;
		width: 11px;
		height: 11px;
		border-radius: 999px;
		background: #ffc83d;
		box-shadow: 0 0 0 2px #241447;
	}
	.intel-badge.is-focus {
		background: #55bdff;
	}
	.intel-badge.is-suspect {
		background: #ff7a6b;
	}
	.intel-count {
		color: #ffd570 !important;
		font-weight: 700;
	}
	.intel-tags {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		margin-top: 2px;
	}
	.intel-tag-btn {
		min-height: 30px;
		padding: 2px 9px;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.12);
		color: #f4ecff;
		font-size: 11px;
		font-weight: 650;
	}
	.intel-tag-btn.is-on {
		background: #ffc83d;
		color: #2a1440;
	}
	.intel-tag-btn:disabled {
		opacity: 0.4;
	}
	.orb img {
		width: 28px;
		height: 28px;
		object-fit: contain;
		transition: opacity 0.35s ease, filter 0.35s ease, transform 0.35s ease;
	}
	.is-searching .orb {
		box-shadow: 0 0 0 2px rgba(85, 189, 255, 0.55);
	}
	.is-searching .orb img {
		opacity: 0.78;
		filter: saturate(0.7);
	}
	.is-dim .orb img,
	.is-error .orb img {
		opacity: 0.45;
		filter: grayscale(1);
		transform: scale(0.88);
	}
	.is-lit .orb img {
		opacity: 1;
		transform: scale(1.04);
	}
	.lbl {
		display: -webkit-box;
		max-width: 100%;
		overflow: hidden;
		font-size: 10.5px;
		line-height: 1.3;
		text-align: center;
		overflow-wrap: anywhere;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
	}
	.preview {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 8px 10px;
		border-radius: 10px;
		background: rgba(255, 255, 255, 0.1);
		font-size: 11.5px;
		line-height: 1.45;
	}
	.preview-meta {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.preview-meta b {
		font-size: 12px;
	}
	.preview-meta small {
		color: #c5b6e8;
		font-size: 11px;
	}
	.preview-meta .close {
		margin-left: auto;
		min-width: 26px;
		min-height: 26px;
		border-radius: 999px;
		color: #e4dcfa;
	}
	.preview p {
		margin: 0;
		color: #ece6ff;
		overflow-wrap: anywhere;
	}
	.preview a {
		width: fit-content;
		color: #ffd570;
		font-weight: 700;
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	@media (prefers-reduced-motion: reduce) {
		.nodes button,
		.orb img {
			transition: none;
		}
	}
</style>
