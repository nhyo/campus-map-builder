<script lang="ts">
	import { onMount } from 'svelte';
	import { asset } from '$app/paths';
	import { CAMPUS_MAP_LABELS_ZH_CN, CampusMap, resolveLabels, type CampusMapIndex, type GopherWayStatus } from 'umn-campus-map';
	import site from '#lib/site.config.json';
	import { LOCALES, floorText, messages } from '#lib/i18n.js';
	import RoutePanel from '#lib/RoutePanel.svelte';
	import { createMapPicker } from '#lib/map-picker.js';
	import { parseRouteLink } from '#lib/route-link.js';

	type Locale = (typeof LOCALES)[number];
	const STORAGE_KEY = 'campus-map-locale';
	const picker = createMapPicker(site.theme.primary);

	let locale = $state<Locale>(site.defaultLocale as Locale);
	const m = $derived(messages[locale]);
	const title = $derived(site.title[locale]);
	const labels = $derived(
		locale === 'zh-CN'
			? { ...CAMPUS_MAP_LABELS_ZH_CN, ...site.labels['zh-CN'] }
			: { ...site.labels.en }
	);

	const sources = {
		buildings: asset('/data/display/buildings.geojson'),
		hallways: asset('/data/display/hallways.geojson'),
		routes: asset('/data/display/routes.geojson'),
		differentLevel: asset('/data/display/different-level.geojson')
	};

	let index = $state.raw<CampusMapIndex | null>(null);
	let status = $state<GopherWayStatus>('loading');
	let networkMode = $state(site.startInNetworkMode);
	let selectedBuildingId = $state<string | null>(null);
	let selectedFloor = $state<string | null>(null);
	let selectedSegmentId = $state<string | null>(null);
	let query = $state('');
	let tab = $state<'buildings' | 'route'>('buildings');
	let plannedRoute = $state.raw<any>(null);

	const buildings = $derived.by(() => {
		const all = index?.buildings ?? [];
		const q = query.trim().toLowerCase();
		if (!q) return all;
		return all.filter((b) => b.name.toLowerCase().includes(q) || b.id.toLowerCase().includes(q));
	});
	const selected = $derived(index?.buildings.find((b) => b.id === selectedBuildingId) ?? null);
	const segment = $derived(index?.segments.find((s) => s.id === selectedSegmentId) ?? null);
	const segmentBuilding = $derived(index?.buildings.find((b) => b.id === segment?.buildingId) ?? null);

	onMount(() => {
		const saved = localStorage.getItem(STORAGE_KEY);
		if (saved && (LOCALES as readonly string[]).includes(saved)) locale = saved as Locale;
		openRouteLink();
	});

	/** A link to a route opens the route panel, which reads and plans it. */
	function openRouteLink() {
		if (site.routing.enabled && parseRouteLink(location.hash)) tab = 'route';
	}

	$effect(() => {
		document.documentElement.lang = locale;
	});

	function switchLanguage() {
		locale = locale === 'zh-CN' ? 'en' : 'zh-CN';
		localStorage.setItem(STORAGE_KEY, locale);
	}

	function selectBuilding(id: string) {
		selectedBuildingId = id;
		selectedFloor = null;
		selectedSegmentId = null;
		networkMode = true;
	}

	function clearSelection() {
		selectedBuildingId = null;
		selectedFloor = null;
		selectedSegmentId = null;
	}
</script>

<svelte:window onhashchange={openRouteLink} />

<svelte:head>
	<title>{title}</title>
</svelte:head>

<div class="layout" style:--accent={site.theme.primary} style:--on-accent={site.theme.onPrimary}>
	<aside>
		<header>
			<h1>{title}</h1>
			<button class="lang" type="button" onclick={switchLanguage} lang={locale === 'zh-CN' ? 'en' : 'zh-CN'}>
				{m.switchLanguage}
			</button>
		</header>
		{#if site.indoorLines}<p class="network">{m.network}{m.colon}<strong>{site.networkName}</strong></p>{/if}

		{#if site.routing.enabled}
			<div class="tabs" role="tablist">
				<button type="button" role="tab" aria-selected={tab === 'buildings'} class:active={tab === 'buildings'} onclick={() => (tab = 'buildings')}>{m.tabBuildings}</button>
				<button type="button" role="tab" aria-selected={tab === 'route'} class:active={tab === 'route'} onclick={() => (tab = 'route')}>{m.tabRoute}</button>
			</div>
		{/if}

		{#if tab === 'route'}
			<RoutePanel {m} {locale} labels={resolveLabels(labels, site.networkName)} {index} allowUnknownAccessibility={site.routing.allowUnknownAccessibility} outdoorOnly={!site.indoorLines} {picker} bind:plannedRoute />
		{:else if status === 'error'}
			<p role="alert">{m.loadError}</p>
		{:else if !index}
			<p class="muted">{m.loading}</p>
		{:else if selected}
			<section class="details" aria-labelledby="building-name">
				<button type="button" class="link" onclick={clearSelection}>← {m.back}</button>
				<h2 id="building-name">{selected.name}</h2>
				<p class="muted">{m.buildingId}{m.colon}{selected.id}</p>
				<h3>{m.floors}</h3>
				<div class="floors">
					<button type="button" class:active={selectedFloor === null} onclick={() => (selectedFloor = null)}>{m.allFloors}</button>
					{#each selected.floors as floor (floor.code)}
						<button type="button" class:active={selectedFloor === floor.code} onclick={() => (selectedFloor = floor.code)}>
							{floorText(floor, locale)}
						</button>
					{/each}
				</div>
				{#each selected.floors.filter((f) => selectedFloor === null || f.code === selectedFloor) as floor (floor.code)}
					<p class="floor-info">
						<strong>{floorText(floor, locale)}</strong>
						{#if floor.hasOutline}· {m.outline}{/if}
						{#if floor.hallwayCount}· {m.hallways(floor.hallwayCount)}{/if}
						{#if floor.segmentIds.length}· {m.segments(floor.segmentIds.length)}{/if}
					</p>
				{/each}
			</section>
		{:else}
			<input type="search" placeholder={m.search} aria-label={m.search} bind:value={query} />
			<h2 class="count">{m.buildings(buildings.length)}</h2>
			{#if buildings.length}
				<ul class="buildings">
					{#each buildings as building (building.id)}
						<li>
							<button type="button" onclick={() => selectBuilding(building.id)}>
								<span>{building.name}</span>
								<small>{building.floors.length} · {building.id}</small>
							</button>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="muted">{m.noMatch}</p>
			{/if}
		{/if}

		{#if segment && tab === 'buildings'}
			<section class="segment" aria-label={m.segment}>
				<h3>{m.segment}</h3>
				<dl>
					<dt>{m.segmentId}</dt>
					<dd>{segment.id}</dd>
					<dt>{m.building}</dt>
					<dd>{segmentBuilding?.name ?? segment.buildingName}</dd>
					<dt>{m.floor}</dt>
					<dd>{floorText(segmentBuilding?.floors.find((f) => f.code === segment.floor) ?? { code: segment.floor, label: segment.floor }, locale)}</dd>
					<dt>{m.length}</dt>
					<dd>{m.meters(segment.lengthMeters)}</dd>
				</dl>
			</section>
		{/if}

		<footer>
			{#if index}<p>{m.dataNote(index.buildings.length, index.segments.length)}</p>{/if}
			<p>{m.generated}{m.colon}{new Date(site.data.generatedAt).toLocaleDateString(locale)}</p>
		</footer>
	</aside>

	<main class="map">
		<CampusMap
			variant="fill"
			label={title}
			gopherWaySources={sources}
			networkName={site.networkName}
			{labels}
			theme={site.theme}
			tileUrl={site.tiles.url}
			tileAttribution={site.tiles.attribution}
			maxNativeZoom={site.tiles.maxNativeZoom}
			bounds={site.bounds as [[number, number], [number, number]] | null}
			center={site.center as [number, number]}
			initialZoom={site.initialZoom}
			minZoom={site.minZoom}
			maxZoom={site.maxZoom}
			showLegend={site.controls.legend}
			showZoomControls={site.controls.zoom}
			showModeToggle={site.controls.modeToggle}
			showModeBadge={site.controls.modeBadge}
			{...site.routing.enabled ? { onMapReady: picker.attach } : {}}
			selectable
			{plannedRoute}
			bind:gopherWayMode={networkMode}
			bind:selectedBuildingId
			bind:selectedFloor
			bind:selectedSegmentId
			onIndexReady={(built) => (index = built)}
			onStatusChange={(next) => (status = next)}
		/>
	</main>
</div>

<style>
	:global(html, body) {
		margin: 0;
		height: 100%;
		font-family: system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
		color: #1d2733;
	}
	.layout {
		display: grid;
		grid-template-columns: 22rem 1fr;
		height: 100vh;
	}
	aside {
		overflow-y: auto;
		overflow-x: hidden;
		padding: 1rem 1.25rem;
		border-right: 1px solid #d8dee6;
		background: #f7f9fb;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}
	header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.5rem;
	}
	h1 {
		font-size: 1.35rem;
		margin: 0;
		color: var(--accent);
	}
	h2 {
		font-size: 1.1rem;
		margin: 0.25rem 0;
	}
	h3 {
		font-size: 0.95rem;
		margin: 0.5rem 0 0.25rem;
	}
	.count {
		font-size: 0.9rem;
		color: #5b6875;
	}
	.network,
	.muted,
	footer {
		margin: 0;
		color: #5b6875;
		font-size: 0.9rem;
	}
	footer {
		margin-top: auto;
		font-size: 0.8rem;
	}
	footer p {
		margin: 0.2rem 0;
	}
	button {
		font: inherit;
		cursor: pointer;
	}
	.tabs {
		display: flex;
		border-bottom: 1px solid #d8dee6;
	}
	.tabs button {
		flex: 1;
		border: 0;
		border-bottom: 2px solid transparent;
		background: none;
		padding: 0.4rem 0;
		color: #5b6875;
	}
	.tabs button.active {
		color: var(--accent);
		border-bottom-color: var(--accent);
		font-weight: 600;
	}
	.lang {
		border: 1px solid var(--accent);
		color: var(--accent);
		background: white;
		border-radius: 999px;
		padding: 0.2rem 0.75rem;
		white-space: nowrap;
	}
	.link {
		border: 0;
		background: none;
		color: var(--accent);
		padding: 0;
		text-align: left;
	}
	input[type='search'] {
		font: inherit;
		padding: 0.5rem 0.65rem;
		border: 1px solid #c3ccd6;
		border-radius: 0.4rem;
	}
	.buildings {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.25rem;
	}
	.buildings button {
		width: 100%;
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 0.5rem;
		text-align: left;
		border: 1px solid transparent;
		background: white;
		border-radius: 0.4rem;
		padding: 0.45rem 0.6rem;
	}
	.buildings button:hover,
	.buildings button:focus-visible {
		border-color: var(--accent);
	}
	.buildings small {
		color: #5b6875;
		white-space: nowrap;
	}
	.floors {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
	}
	.floors button {
		border: 1px solid #c3ccd6;
		background: white;
		border-radius: 0.4rem;
		padding: 0.25rem 0.6rem;
	}
	.floors button.active {
		background: var(--accent);
		border-color: var(--accent);
		color: var(--on-accent);
	}
	.floor-info {
		margin: 0.2rem 0;
		font-size: 0.9rem;
	}
	.segment {
		border-top: 1px solid #d8dee6;
		padding-top: 0.5rem;
	}
	dl {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 0.2rem 0.75rem;
		margin: 0;
		font-size: 0.9rem;
	}
	dt {
		color: #5b6875;
	}
	dd {
		margin: 0;
	}
	.map {
		min-height: 0;
		height: 100vh;
	}
	@media (max-width: 800px) {
		.layout {
			grid-template-columns: 1fr;
			grid-template-rows: auto 65vh;
			height: auto;
		}
		aside {
			border-right: 0;
			border-bottom: 1px solid #d8dee6;
			max-height: 45vh;
		}
		.map {
			height: 65vh;
		}
	}
</style>
