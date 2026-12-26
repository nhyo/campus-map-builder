<script module>
	// The form and its result outlive the panel: the page removes the panel when another
	// tab is opened but keeps showing the planned route, and the two must agree.
	let originId = $state('');
	let originFloor = $state('');
	let destinationId = $state('');
	let destinationFloor = $state('');
	let accessible = $state(false);
	let result = $state.raw(null);
	/** Clicked places without a building under them: the endpoint is the point itself. */
	let points = $state({ origin: null, destination: null });
	/** Clicked places, building or not, for the A / B pins. */
	let pins = $state({ origin: null, destination: null });
	/** Counts changes, so a plan that was overtaken by one is dropped. */
	let revision = 0;
</script>

<script>
	// Route panel: origin and destination (building, floor), step-free option, the
	// planned route's summary and steps. The route itself is drawn by CampusMap.
	import { asset } from '$app/paths';
	import { canStartAt, loadGraph, planRoute } from '#lib/route.js';
	import { buildingsAt } from '#lib/map-picker.js';
	import { directionText, failedRouteLines } from 'umn-campus-map';
	import { floorText } from '#lib/i18n.js';

	/** @type {{ m: any, locale: string, labels: any, index: import('umn-campus-map').CampusMapIndex | null, allowUnknownAccessibility: boolean, picker: ReturnType<typeof import('#lib/map-picker.js').createMapPicker>, plannedRoute: any }} */
	let { m, locale, labels, index, allowUnknownAccessibility, picker, plannedRoute = $bindable(null) } = $props();

	let graph = $state.raw(null);
	let loading = $state(true);
	let loadError = $state('');
	let planning = $state(false);

	/** Select value of an endpoint that is a point on the map, not a building. */
	const ON_MAP = '@map';
	/** Which end the next map click sets: 'origin', 'destination' or null. */
	let picking = $state(null);
	let pickError = $state(null);
	let footprints = $state.raw(null);

	$effect(() => {
		loadGraph((path) => asset(path))
			.then((g) => (graph = g))
			.catch((error) => (loadError = String(error?.message ?? error)))
			.finally(() => (loading = false));
		// Without footprints a click still gives a point.
		fetch(asset('/data/display/buildings.geojson'))
			.then((response) => (response.ok ? response.json() : null))
			.then((data) => (footprints = data))
			.catch((error) => console.warn('No building footprints for map clicks.', error));
	});

	$effect(() => {
		picker.listen(picking ? pick : null);
		return () => picker.listen(null);
	});

	// The planned route draws its own A and B.
	$effect(() => {
		picker.showPins(plannedRoute ? {} : { ...pins });
		return () => picker.showPins({});
	});

	function togglePick(side) {
		picking = picking === side ? null : side;
		pickError = null;
	}

	/** A building was chosen from the list. */
	function changed(side) {
		if (side === 'origin') originFloor = '';
		else destinationFloor = '';
		pins[side] = (side === 'origin' ? originId : destinationId) === ON_MAP ? points[side] : null;
		pickError = null;
		clear();
	}

	/** The map was clicked: the building there, or else the point itself. */
	async function pick(point) {
		const side = picking;
		let id = null;
		for (const buildingId of buildingsAt(footprints, point)) {
			if (await canStartAt(graph, { buildingId })) {
				id = buildingId;
				break;
			}
		}
		if (!id && !(await canStartAt(graph, point))) {
			pickError = side;
			return;
		}
		if (!id) points[side] = point;
		if (side === 'origin') {
			originId = id ?? ON_MAP;
			originFloor = '';
		} else {
			destinationId = id ?? ON_MAP;
			destinationFloor = '';
		}
		pins[side] = point;
		pickError = null;
		clear();
		// Start first, then straight on to the destination unless there is one already.
		picking = side === 'origin' && !destinationId ? 'destination' : null;
	}

	const buildings = $derived(
		[...(graph?.buildings ?? [])].sort((a, b) => a.name.localeCompare(b.name, locale))
	);
	const floorsOf = (id) => index?.buildings.find((b) => b.id === id)?.floors.filter((f) => f.code !== 'unspecified') ?? [];

	const samePlace = $derived(!!originId && originId === destinationId && originId !== ON_MAP && originFloor === destinationFloor);

	async function plan() {
		if (!graph || !originId || !destinationId || samePlace) return;
		picking = null;
		clear();
		const current = revision;
		planning = true;
		try {
			const endpoint = (side, id, floor) => {
				if (id === ON_MAP) return { ...points[side], label: m.mapPoint };
				return floor ? { buildingId: id, floor } : { buildingId: id };
			};
			const planned = await planRoute(graph, {
				origin: endpoint('origin', originId, originFloor),
				destination: endpoint('destination', destinationId, destinationFloor),
				accessible,
				allowUnknownAccessibility
			});
			if (current !== revision) return;
			result = planned;
			plannedRoute = planned.route.status === 'success' ? planned.route : null;
		} finally {
			if (current === revision) planning = false;
		}
	}

	function swap() {
		[originId, destinationId] = [destinationId, originId];
		[originFloor, destinationFloor] = [destinationFloor, originFloor];
		points = { origin: points.destination, destination: points.origin };
		pins = { origin: pins.destination, destination: pins.origin };
		pickError = null;
		clear();
	}

	/** The planned route answers the form as it was: any change to the form takes it away. */
	function clear() {
		revision += 1;
		planning = false;
		result = null;
		plannedRoute = null;
	}

	const minutes = (seconds) => Math.max(1, Math.round(seconds / 60));
	// Steps, failure reasons and warnings in the page language, from the route's data.
	const steps = $derived(
		result?.route.status === 'success'
			? result.route.legs.flatMap((leg) => leg.directions?.map((d) => directionText(labels, d)) ?? leg.instructions)
			: []
	);
	const failure = $derived(result && result.route.status !== 'success' ? failedRouteLines(labels, result.route) : []);
	const warnings = $derived(
		result?.route.status === 'success'
			? [...new Map(result.route.warnings.map((w) => [w.code, w])).values()].map((w) => ({ severity: w.severity, text: m.warning(w) }))
			: []
	);
</script>

<svelte:window onkeydown={(event) => event.key === 'Escape' && (picking = null)} />

<section class="route" aria-label={m.route}>
	{#if loading}
		<p class="muted">{m.routeLoading}</p>
	{:else if loadError}
		<p role="alert">{m.routeLoadError}</p>
	{:else}
		<label>
			<span>{m.origin}</span>
			<select bind:value={originId} onchange={() => changed('origin')}>
				<option value="">{m.chooseBuilding}</option>
				{#if points.origin}<option value={ON_MAP}>{m.mapPoint}</option>{/if}
				{#each buildings as building (building.id)}
					<option value={building.id}>{building.name}</option>
				{/each}
			</select>
		</label>
		<button type="button" class="pick" aria-pressed={picking === 'origin'} onclick={() => togglePick('origin')}>
			{picking === 'origin' ? m.picking : m.pickOrigin}
		</button>
		{#if pickError === 'origin'}<p class="error" role="alert">{m.pickTooFar}</p>{/if}
		{#if floorsOf(originId).length}
			<label class="floor">
				<span>{m.floor}</span>
				<select bind:value={originFloor} onchange={clear}>
					<option value="">{m.anyFloor}</option>
					{#each floorsOf(originId) as floor (floor.code)}
						<option value={floor.code}>{floorText(floor, locale)}</option>
					{/each}
				</select>
			</label>
		{/if}
		<button type="button" class="link" onclick={swap}>⇅ {m.swap}</button>
		<label>
			<span>{m.destination}</span>
			<select bind:value={destinationId} onchange={() => changed('destination')}>
				<option value="">{m.chooseBuilding}</option>
				{#if points.destination}<option value={ON_MAP}>{m.mapPoint}</option>{/if}
				{#each buildings as building (building.id)}
					<option value={building.id}>{building.name}</option>
				{/each}
			</select>
		</label>
		<button type="button" class="pick" aria-pressed={picking === 'destination'} onclick={() => togglePick('destination')}>
			{picking === 'destination' ? m.picking : m.pickDestination}
		</button>
		{#if pickError === 'destination'}<p class="error" role="alert">{m.pickTooFar}</p>{/if}
		{#if floorsOf(destinationId).length}
			<label class="floor">
				<span>{m.floor}</span>
				<select bind:value={destinationFloor} onchange={clear}>
					<option value="">{m.anyFloor}</option>
					{#each floorsOf(destinationId) as floor (floor.code)}
						<option value={floor.code}>{floorText(floor, locale)}</option>
					{/each}
				</select>
			</label>
		{/if}
		{#if samePlace}<p class="error" role="status">{m.samePlace}</p>{/if}
		<label class="check">
			<input type="checkbox" bind:checked={accessible} onchange={clear} />
			<span>{m.stepFree}</span>
		</label>
		<div class="actions">
			<button type="button" class="primary" disabled={!originId || !destinationId || samePlace || planning} onclick={plan}>
				{planning ? m.planning : m.plan}
			</button>
			{#if result}<button type="button" class="link" onclick={clear}>{m.clearRoute}</button>{/if}
		</div>

		{#if result}
			{#if result.route.status === 'success'}
				<div class="summary">
					<strong>{m.routeSummary(Math.round(result.route.distanceMeters), minutes(result.route.estimatedSeconds))}</strong>
					<p class="muted">{m.strategy[result.route.routeStrategy] ?? result.route.routeStrategy}</p>
				</div>
				<ol class="steps">
					{#each steps as step, i (i)}
						<li>{step}</li>
					{/each}
				</ol>
				{#if warnings.length}
					<details class="warnings">
						<summary>{m.warningsTitle(warnings.length)}</summary>
						<ul>
							{#each warnings as warning, i (i)}
								<li class={warning.severity}>{warning.text}</li>
							{/each}
						</ul>
					</details>
				{/if}
			{:else}
				<div role="status">
					<p>{m.noRoute}</p>
					{#each failure as line, i (i)}<p class="muted">{line}</p>{/each}
				</div>
			{/if}
		{/if}
	{/if}
</section>

<style>
	.route {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.5rem;
	}
	label {
		display: grid;
		gap: 0.2rem;
		font-size: 0.9rem;
	}
	label.floor {
		margin-left: 1rem;
	}
	label.check {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}
	select {
		font: inherit;
		width: 100%;
		padding: 0.35rem 0.5rem;
		border: 1px solid #c3ccd6;
		border-radius: 0.4rem;
		background: white;
	}
	.actions {
		display: flex;
		gap: 0.75rem;
		align-items: center;
	}
	.primary {
		font: inherit;
		cursor: pointer;
		border: 0;
		border-radius: 0.4rem;
		padding: 0.45rem 1rem;
		background: var(--accent);
		color: var(--on-accent);
	}
	.primary:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.link {
		font: inherit;
		cursor: pointer;
		border: 0;
		background: none;
		color: var(--accent);
		padding: 0;
		justify-self: start;
	}
	.pick {
		font: inherit;
		font-size: 0.85rem;
		cursor: pointer;
		justify-self: start;
		border: 1px solid var(--accent);
		border-radius: 999px;
		padding: 0.2rem 0.75rem;
		background: white;
		color: var(--accent);
	}
	.pick[aria-pressed='true'] {
		background: var(--accent);
		color: var(--on-accent);
	}
	.error {
		margin: 0;
		font-size: 0.85rem;
		color: #8a4b00;
	}
	.summary {
		border-top: 1px solid #d8dee6;
		padding-top: 0.5rem;
	}
	.summary p {
		margin: 0.2rem 0 0;
	}
	.steps {
		margin: 0;
		padding-left: 1.25rem;
		font-size: 0.88rem;
		display: grid;
		gap: 0.3rem;
	}
	.muted {
		color: #5b6875;
		font-size: 0.85rem;
		margin: 0;
	}
	.warnings {
		font-size: 0.82rem;
		color: #5b6875;
	}
	.warnings ul {
		margin: 0.3rem 0 0;
		padding-left: 1.1rem;
		display: grid;
		gap: 0.2rem;
	}
	.warnings li.warning,
	.warnings li.error {
		color: #8a4b00;
	}
</style>
