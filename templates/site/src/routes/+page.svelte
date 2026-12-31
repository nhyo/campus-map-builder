<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { asset } from '$app/paths';
	import { CAMPUS_MAP_LABELS_ZH_CN, CampusMap, resolveLabels, type CampusMapIndex, type GopherWayStatus } from 'umn-campus-map';
	import site from '#lib/site.config.json';
	import { LOCALES, floorText, messages } from '#lib/i18n.js';
	import RoutePanel, { askFor } from '#lib/RoutePanel.svelte';
	import FollowBar from '#lib/FollowBar.svelte';
	import { follow } from '#lib/following.svelte.js';
	import { createMapPicker } from '#lib/map-picker.js';
	import { parseRouteLink } from '#lib/route-link.js';
	import { buildingFacts, isCode, isUnnamed, placesOf, searchPlaces } from '#lib/places.js';
	import { FULL, HALF, settle, type SheetState } from '#lib/sheet.js';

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

	// A site with its own text for outdoor walks keeps it, one line per walk.
	const ownOutdoorText = $derived(!!(site.labels[locale] as any)?.directions?.['walk-outdoors']);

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

	// Phones only: the panel is a sheet over the map. On wider screens these change nothing.
	let sheet = $state<SheetState>('half');
	let sheetElement: HTMLElement;
	let panelElement: HTMLElement;
	let lastShown: string | null = null;
	let barHeight = $state(0);
	/** Height while the sheet is being dragged, px. */
	let dragHeight = $state<number | null>(null);
	let drag: { y: number; height: number; moved: boolean } | null = null;

	// Sorted like the lists of the route panel, with a text for buildings without a name.
	const allBuildings = $derived.by(() => {
		const byId = new Map(index?.buildings.map((b) => [b.id, b]));
		return placesOf(index?.buildings ?? [], locale, { unnamed: m.unnamed, near: m.near }).map(({ id, name, hint }) => ({ ...byId.get(id)!, name, hint }));
	});
	const buildings = $derived(searchPlaces(allBuildings, query));
	const nameOf = (building: { id: string; name: string }) => (isUnnamed(building) ? m.unnamed : building.name);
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
		// The route panel puts the steps in the new language.
		if (follow.active) tab = 'route';
	}

	function selectBuilding(id: string) {
		selectedBuildingId = id;
		selectedFloor = null;
		selectedSegmentId = null;
		networkMode = true;
	}

	/** From a building straight to the way there, or from there. */
	function route(side: 'origin' | 'destination', building: { id: string; name: string }) {
		askFor(side, { id: building.id, name: nameOf(building) });
		openTab('route');
		showMap();
	}

	/** Makes room for the map when the sheet covers it. */
	function showMap() {
		if (sheet === 'full') sheet = 'half';
	}

	/** Plans again from where the walker is; the route panel does it. */
	function reroute() {
		tab = 'route';
		follow.wanted = true;
	}

	function openTab(next: 'buildings' | 'route') {
		tab = next;
		if (sheet === 'closed') sheet = 'half';
	}

	// Something was selected, on the map or in the list: show both.
	$effect(() => {
		if ((selectedBuildingId || selectedSegmentId) && untrack(() => tab) === 'buildings') sheet = 'half';
	});

	// Another tab, building or list starts at its top, not where the last one was scrolled to.
	$effect(() => {
		const shown = tab === 'route' ? tab : selectedBuildingId;
		if (shown !== lastShown) panelElement.scrollTop = 0;
		lastShown = shown;
	});

	function sheetHeights() {
		const screen = sheetElement.parentElement!.clientHeight;
		return { closed: barHeight, half: screen * HALF, full: screen * FULL };
	}

	function startDrag(event: PointerEvent) {
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		drag = { y: event.clientY, height: sheetElement.offsetHeight, moved: false };
	}

	function moveDrag(event: PointerEvent) {
		if (!drag) return;
		const up = drag.y - event.clientY;
		if (Math.abs(up) > 5) drag.moved = true;
		const { closed, full } = sheetHeights();
		if (drag.moved) dragHeight = Math.min(full, Math.max(closed, drag.height + up));
	}

	function endDrag() {
		if (dragHeight !== null) sheet = settle(sheet, dragHeight, sheetHeights());
		dragHeight = null;
	}

	/** Also fires after a drag, which has moved the sheet already. */
	function toggleSheet() {
		const dragged = drag?.moved;
		drag = null;
		if (!dragged) sheet = sheet === 'half' ? 'closed' : 'half';
	}

	function sheetKeys(event: KeyboardEvent) {
		const step = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
		if (!step) return;
		event.preventDefault();
		const order: SheetState[] = ['closed', 'half', 'full'];
		sheet = order[order.indexOf(sheet) + step] ?? sheet;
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

<div class="layout {sheet}" class:dragging={dragHeight !== null} class:following={follow.active} style:--bar="{barHeight}px" style:--accent={site.theme.primary} style:--on-accent={site.theme.onPrimary}>
	<aside bind:this={sheetElement} style:--drag={dragHeight === null ? null : `${dragHeight}px`}>
		<div class="bar" bind:offsetHeight={barHeight}>
			<button
				class="handle"
				type="button"
				aria-expanded={sheet !== 'closed'}
				aria-controls="panel"
				aria-label={sheet === 'closed' ? m.openPanel : m.closePanel}
				onpointerdown={startDrag}
				onpointermove={moveDrag}
				onpointerup={endDrag}
				onpointercancel={endDrag}
				onclick={toggleSheet}
				onkeydown={sheetKeys}
			></button>
			<header>
				<h1>{title}</h1>
				<button class="lang" type="button" onclick={switchLanguage} lang={locale === 'zh-CN' ? 'en' : 'zh-CN'}>
					{m.switchLanguage}
				</button>
			</header>
			{#if site.indoorLines}<p class="network">{m.network}{m.colon}<strong>{site.networkName}</strong></p>{/if}

			{#if site.routing.enabled}
				<div class="tabs" role="tablist">
					<button type="button" role="tab" aria-selected={tab === 'buildings'} class:active={tab === 'buildings'} onclick={() => openTab('buildings')}>{m.tabBuildings}</button>
					<button type="button" role="tab" aria-selected={tab === 'route'} class:active={tab === 'route'} onclick={() => openTab('route')}>{m.tabRoute}</button>
				</div>
				{#if follow.active}<FollowBar {m} onreroute={reroute} />{/if}
			{/if}
		</div>

		<div class="panel" id="panel" bind:this={panelElement}>
			{#if tab === 'route'}
				<RoutePanel {m} {locale} labels={resolveLabels(labels, site.networkName)} {index} allowUnknownAccessibility={site.routing.allowUnknownAccessibility} wayNames={site.routing.wayNames} detailed={!ownOutdoorText} outdoorOnly={!site.indoorLines} {picker} {showMap} showForm={() => (sheet = 'full')} closePanel={() => (sheet = 'closed')} bind:plannedRoute />
			{:else if status === 'error'}
				<p role="alert">{m.loadError}</p>
			{:else if !index}
				<p class="muted">{m.loading}</p>
			{:else if selected}
				<section class="details" aria-labelledby="building-name">
					<button type="button" class="link" onclick={clearSelection}>← {m.back}</button>
					<h2 id="building-name">{nameOf(selected)}</h2>
					{#if site.routing.enabled}
						<div class="go">
							<button type="button" class="primary" onclick={() => route('destination', selected)}>{m.goHere}</button>
							<button type="button" class="secondary" onclick={() => route('origin', selected)}>{m.fromHere}</button>
						</div>
					{/if}
					{#if isCode(selected.id)}
						<p class="muted">{m.buildingId}{m.colon}{selected.id}</p>
					{/if}
					{#if selected.floors.some((f) => f.code !== 'unspecified')}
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
					{/if}
				</section>
			{:else}
				{#if site.routing.enabled}<label class="where" for="search">{m.whereTo}</label>{/if}
				<input
					id="search"
					type="search"
					placeholder={m.search}
					aria-label={site.routing.enabled ? undefined : m.search}
					bind:value={query}
					onfocus={() => (sheet = 'full')}
					onkeydown={(event) => event.key === 'Enter' && !event.isComposing && query.trim() && buildings[0] && selectBuilding(buildings[0].id)}
				/>
				<h2 class="count">{query.trim() ? m.matches(buildings.length) : m.buildings(buildings.length)}</h2>
				{#if buildings.length}
					<ul class="buildings">
						{#each buildings as building (building.id)}
							<li>
								<button type="button" onclick={() => selectBuilding(building.id)}>
									<span>{building.name}</span>
									<small>{buildingFacts(building, m.floorCount)}</small>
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
						<dd>{segmentBuilding ? nameOf(segmentBuilding) : segment.buildingName}</dd>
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
		</div>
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
			currentPosition={follow.fix}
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
		height: 100dvh;
	}
	.bar,
	.panel {
		display: contents;
	}
	.handle {
		display: none;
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
	.where {
		font-size: 1.1rem;
		font-weight: 600;
		margin-bottom: -0.35rem;
	}
	.go {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin: 0.6rem 0;
	}
	.primary,
	.secondary {
		border: 1px solid var(--accent);
		border-radius: 0.4rem;
		padding: 0.45rem 1rem;
		background: white;
		color: var(--accent);
	}
	.primary {
		background: var(--accent);
		color: var(--on-accent);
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
		text-align: right;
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
		height: 100%;
	}
	/* A phone on its side: still next to each other. */
	@media (max-width: 800px) {
		.layout {
			grid-template-columns: 18rem 1fr;
		}
		aside {
			padding: 0.75rem;
		}
	}
	/* Phones and small tablets: the map on top, the panel as a sheet below it. Shares and condition as in sheet.js. */
	@media (max-width: 560px), (max-width: 800px) and (orientation: portrait) {
		.layout {
			display: block;
			position: relative;
			overflow: hidden;
			background: #e9e6e2;
		}
		.map {
			height: 52%;
			/* Keeps the map's own layers under the sheet. */
			isolation: isolate;
		}
		.closed .map {
			height: calc(100% - var(--bar));
		}
		.map :global(.map-card.fill) {
			min-height: 0;
		}
		aside {
			position: absolute;
			z-index: 1000;
			inset: auto 0 0;
			height: 48%;
			box-sizing: border-box;
			padding: 0;
			gap: 0;
			overflow: hidden;
			border: 0;
			border-radius: 0.9rem 0.9rem 0 0;
			box-shadow: 0 -0.2rem 0.9rem rgb(0 0 0 / 18%);
			transition: height 180ms ease-out;
		}
		.closed aside {
			height: var(--bar);
		}
		.full aside {
			height: 92%;
		}
		.dragging aside {
			height: var(--drag);
			transition: none;
		}
		.bar {
			display: block;
			flex: none;
			padding: 0 1rem;
		}
		.handle {
			display: grid;
			place-items: center;
			width: 100%;
			height: 1.75rem;
			padding: 0;
			border: 0;
			background: none;
			touch-action: none;
		}
		.handle::before {
			content: '';
			width: 2.75rem;
			height: 0.3rem;
			border-radius: 999px;
			background: #aab4bf;
		}
		header {
			align-items: center;
		}
		h1 {
			font-size: 1.15rem;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}
		/* The next step needs the room. */
		.following header {
			display: none;
		}
		.bar .network {
			display: none;
		}
		.panel {
			display: flex;
			flex-direction: column;
			gap: 0.75rem;
			flex: 1;
			min-height: 0;
			overflow-y: auto;
			overscroll-behavior: contain;
			padding: 0.75rem 1rem 1rem;
		}
		.closed:not(.dragging) .panel {
			visibility: hidden;
		}
		.panel > :global(*) {
			flex: none;
		}
		.lang {
			min-height: 2.25rem;
		}
		.tabs button,
		.link,
		.go button,
		.floors button,
		.buildings button {
			min-height: 2.75rem;
		}
		.buildings button {
			align-items: center;
		}
		input[type='search'] {
			font-size: 1rem;
			min-height: 2.75rem;
			box-sizing: border-box;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		aside {
			transition: none !important;
		}
	}
</style>
