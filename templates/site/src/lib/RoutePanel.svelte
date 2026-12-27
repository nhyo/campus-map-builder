<script module>
	// The form and its result outlive the panel: the page removes the panel when another
	// tab is opened but keeps showing the planned route, and the two must agree.
	let originId = $state('');
	let originFloor = $state('');
	let destinationId = $state('');
	let destinationFloor = $state('');
	let accessible = $state(false);
	let result = $state.raw(null);
	/** Clicked places without a building under them: the endpoint is the point itself. `located`: the device's own position. */
	let points = $state({ origin: null, destination: null });
	/** Clicked places, building or not, for the A / B pins. */
	let pins = $state({ origin: null, destination: null });
	/** Ends that came from the device's position (a building or a point). They are never put in a link. */
	let located = $state({ origin: false, destination: false });
	/** Counts changes, so a plan that was overtaken by one is dropped. */
	let revision = 0;
	/** The route link in the address bar that the form already stands for. */
	let currentLink = '';
</script>

<script>
	// Route panel: origin and destination (building, floor), step-free option, the
	// planned route's summary and steps. The route itself is drawn by CampusMap.
	import { onDestroy, tick, untrack } from 'svelte';
	import { replaceState } from '$app/navigation';
	import { asset } from '$app/paths';
	import { canStartAt, loadGraph, planRoute } from '#lib/route.js';
	import { currentLocation } from '#lib/location.js';
	import { buildingsAt } from '#lib/map-picker.js';
	import { placesOf } from '#lib/places.js';
	import PlaceSearch from '#lib/PlaceSearch.svelte';
	import { formatRouteLink, parseRouteLink } from '#lib/route-link.js';
	import { outdoorSteps, pointLeg, shortRoute } from '#lib/directions.js';
	import { directionText, failedRouteLines } from 'umn-campus-map';
	import { floorText } from '#lib/i18n.js';
	import { PHONE } from '#lib/sheet.js';
	import { stepAt, trackOf } from '#lib/follow.js';
	import { follow, followInstead, keepFollowing, startFollowing, stopFollowing } from '#lib/following.svelte.js';

	/** @type {{ m: any, locale: string, labels: any, index: import('umn-campus-map').CampusMapIndex | null, allowUnknownAccessibility: boolean, wayNames: boolean, detailed: boolean, outdoorOnly: boolean, picker: ReturnType<typeof import('#lib/map-picker.js').createMapPicker>, showMap: () => void, showForm: () => void, closePanel: () => void, plannedRoute: any }} */
	let { m, locale, labels, index, allowUnknownAccessibility, wayNames, detailed, outdoorOnly, picker, showMap, showForm, closePanel, plannedRoute = $bindable(null) } = $props();

	let graph = $state.raw(null);
	let loading = $state(true);
	let loadError = $state('');
	let planning = $state(false);

	/** Id of an endpoint that is a point on the map, not a building. */
	const ON_MAP = '@map';
	/** Which end the next map click sets: 'origin', 'destination' or null. */
	let picking = $state(null);
	let pickError = $state(null);
	let footprints = $state.raw(null);

	let locating = $state(false);
	/** Accuracy of the device's position when it is poor, metres. */
	let roughMeters = $state(0);
	let linkError = $state(false);
	/** @type {'yes' | 'failed' | null} */
	let copied = $state(null);
	let destroyed = false;
	let replanning = false;
	/** @type {HTMLElement | undefined} */
	let answer = $state();
	onDestroy(() => (destroyed = true));

	$effect(() => {
		loadGraph((path) => asset(path), wayNames)
			.then((g) => (graph = g))
			.catch((error) => (loadError = String(error?.message ?? error)))
			.finally(() => {
				loading = false;
				if (!destroyed) openLink();
			});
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
		if (picking) showMap();
		pickError = null;
		roughMeters = 0;
	}

	/** A building was chosen from the list, or the field was emptied. */
	function changed(side, id) {
		if (side === 'origin') [originId, originFloor] = [id, ''];
		else [destinationId, destinationFloor] = [id, ''];
		pins[side] = id === ON_MAP ? points[side] : null;
		located[side] = !!pins[side] && !!points[side]?.located;
		roughMeters = 0;
		pickError = null;
		clear();
	}

	/** The map was clicked. */
	async function pick(point) {
		const side = picking;
		if (!(await choose(side, point))) return;
		// Start first, then straight on to the destination unless there is one already.
		picking = side === 'origin' && !destinationId ? 'destination' : null;
	}

	/** Starts from where the device is. */
	async function useMyLocation() {
		picking = null;
		pickError = null;
		roughMeters = 0;
		const current = revision;
		locating = true;
		try {
			const { accuracyMeters, ...point } = await currentLocation();
			// The user has moved on meanwhile.
			if (destroyed || current !== revision || picking) return;
			if ((await choose('origin', { ...point, located: true })) && accuracyMeters > 100) roughMeters = Math.round(accuracyMeters);
		} catch (error) {
			if (!destroyed) pickError = { side: 'origin', text: error?.message === 'denied' ? 'locationDenied' : 'locationUnavailable' };
		} finally {
			locating = false;
		}
	}

	/**
	 * Sets one end to a place: the building there, or else the point itself. False when it is too far from any path.
	 * With `outside` the point comes first: someone walking close to a building seems to be in it.
	 */
	async function choose(side, point, outside = false) {
		let id = null;
		for (const buildingId of outside && (await canStartAt(graph, point)) ? [] : buildingsAt(footprints, point)) {
			if (await canStartAt(graph, { buildingId })) {
				id = buildingId;
				break;
			}
		}
		if (!id && !(await canStartAt(graph, point))) {
			pickError = { side, text: point.located ? 'locationTooFar' : 'pickTooFar' };
			return false;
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
		located[side] = !!point.located;
		pickError = null;
		roughMeters = 0;
		clear();
		return true;
	}

	/** Puts a route link (or nothing) in the address bar, in place of the one there. */
	function showLink(link) {
		if (link === currentLink) return;
		currentLink = link;
		// Another `#…` than a route link is not ours to remove.
		if (link || parseRouteLink(location.hash)) replaceState(location.pathname + location.search + link, {});
	}

	/** One end for the link; nothing when it is where the user is. */
	function linkPlace(side) {
		if (located[side]) return undefined;
		const id = side === 'origin' ? originId : destinationId;
		const floor = side === 'origin' ? originFloor : destinationFloor;
		if (id === ON_MAP) return { lat: points[side].lat, lng: points[side].lng };
		return floor ? { buildingId: id, floor } : { buildingId: id };
	}

	/** Fills in the form from the route link in the address bar, and plans when both ends are there. */
	async function openLink() {
		const link = parseRouteLink(location.hash);
		if (!graph || !link || location.hash === currentLink) return;
		let bad = false;
		const read = async (place) => {
			const empty = { id: '', floor: '', point: null };
			if (!place) return empty;
			const known = !('buildingId' in place) || buildings.some((b) => b.id === place.buildingId);
			const { floor = '', ...endpoint } = place;
			if (!known || !(await canStartAt(graph, endpoint))) {
				bad = true;
				return empty;
			}
			return 'buildingId' in place ? { id: place.buildingId, floor, point: null } : { id: ON_MAP, floor: '', point: place };
		};
		picking = null;
		pickError = null;
		roughMeters = 0;
		dropPlan();
		// From here on the form stands for this link; the first change to the form removes it.
		currentLink = location.hash;
		const current = revision;
		const from = await read(link.from);
		const to = await read(link.to);
		if (destroyed || current !== revision) return;
		[originId, originFloor] = [from.id, from.floor];
		[destinationId, destinationFloor] = [to.id, to.floor];
		points = { origin: from.point, destination: to.point };
		pins = { origin: from.point, destination: to.point };
		located = { origin: false, destination: false };
		accessible = !!link.stepFree;
		linkError = bad;
		if (originId && destinationId) plan();
	}

	async function copyLink() {
		try {
			await navigator.clipboard.writeText(location.href);
			copied = 'yes';
		} catch {
			copied = 'failed';
		}
	}

	const buildings = $derived(graph?.buildings ?? []);
	const places = $derived(placesOf(buildings, locale, { unnamed: m.unnamed, near: m.near }));
	const mapPlace = (point) => (point ? { id: ON_MAP, name: point.located ? m.myLocation : m.mapPoint, hint: '', unnamed: false } : null);
	/** The graph with a name for every building, for the steps and the map. */
	const namedGraph = $derived.by(() => {
		const names = new Map(places.map((place) => [place.id, place.name]));
		return graph && { ...graph, buildings: buildings.map((b) => ({ ...b, name: names.get(b.id) ?? b.name })) };
	});

	/** The list under a field needs room; on a phone the keyboard takes half the screen as well. */
	function opened() {
		picking = null;
		showForm();
	}
	const floorsOf = (id) => index?.buildings.find((b) => b.id === id)?.floors.filter((f) => f.code !== 'unspecified') ?? [];

	const samePlace = $derived(!!originId && originId === destinationId && originId !== ON_MAP && originFloor === destinationFloor);

	async function plan() {
		if (!graph || !originId || !destinationId || samePlace) return;
		picking = null;
		dropPlan();
		const current = revision;
		planning = true;
		try {
			const endpoint = (side, id, floor) => {
				if (id === ON_MAP) return { lat: points[side].lat, lng: points[side].lng, label: points[side].located ? m.myLocation : m.mapPoint };
				return floor ? { buildingId: id, floor } : { buildingId: id };
			};
			const planned = await planRoute(namedGraph, {
				origin: endpoint('origin', originId, originFloor),
				destination: endpoint('destination', destinationId, destinationFloor),
				accessible,
				allowUnknownAccessibility,
				outdoorOnly
			});
			if (current !== revision) return;
			result = planned;
			plannedRoute = planned.route.status === 'success' ? planned.route : null;
			showLink(formatRouteLink({ from: linkPlace('origin'), to: linkPlace('destination'), stepFree: accessible }));
			showMap();
			// On a phone, upright or on its side, the answer would be below the form, out of sight.
			await tick();
			if (matchMedia(`${PHONE}, (max-height: 500px)`).matches) answer?.scrollIntoView({ block: 'start' });
		} finally {
			if (current === revision) planning = false;
		}
	}

	function swap() {
		[originId, destinationId] = [destinationId, originId];
		[originFloor, destinationFloor] = [destinationFloor, originFloor];
		points = { origin: points.destination, destination: points.origin };
		pins = { origin: pins.destination, destination: pins.origin };
		located = { origin: located.destination, destination: located.origin };
		pickError = null;
		roughMeters = 0;
		clear();
	}

	/** The planned route answers the form as it was: any change to the form takes it away. */
	function clear() {
		dropPlan();
		showLink('');
	}

	function dropPlan() {
		if (!replanning) stopFollowing();
		revision += 1;
		planning = false;
		result = null;
		plannedRoute = null;
		copied = null;
		linkError = false;
	}

	function startWalking() {
		startFollowing(result.route, track, picker);
		closePanel();
	}

	/** Plans again from where the walker is, and goes on from there. */
	async function planFromHere() {
		if (replanning || !follow.fix) return;
		replanning = true;
		follow.status = 'replanning';
		try {
			if (!(await choose('origin', { lat: follow.fix.lat, lng: follow.fix.lng, located: true }, true))) {
				keepFollowing();
				return;
			}
			await plan();
			// After the map has moved to show the new route.
			await tick();
			if (follow.active && result?.route.status === 'success') followInstead(result.route, trackOf(result.route.legs));
		} finally {
			replanning = false;
			// No route from here, or the form was changed meanwhile.
			if (follow.status === 'replanning') stopFollowing();
		}
	}

	// Asked for by the button in the bar, or because the walker has left the route.
	$effect(() => {
		if (follow.active && follow.wanted && graph && !loading) untrack(planFromHere);
	});

	const nameOf = (id) => namedGraph?.buildings.find((b) => b.id === id)?.name ?? id;
	const floorName = (id, code) => {
		const floor = floorsOf(id).find((f) => f.code === code);
		return floor && floorText(floor, locale);
	};
	/** Set when the route has no distance worth saying. */
	const short = $derived(result?.route.status === 'success' ? shortRoute(result.route) : null);
	/** Such a route says more once the floors are chosen. */
	const floorsOpen = $derived((!originFloor && floorsOf(originId).length > 0) || (!destinationFloor && floorsOf(destinationId).length > 0));
	const minutes = (seconds) => Math.max(1, Math.round(seconds / 60));
	const track = $derived(result?.route.status === 'success' ? trackOf(result.route.legs) : null);
	// Steps, failure reasons and warnings in the page language, from the route's data.
	/** @type {import('#lib/follow.js').Step[]} */
	const steps = $derived(
		graph && track
			? result.route.legs.flatMap((leg, i, legs) => {
					// Going into a building has a step of its own.
					const outdoor = detailed && outdoorSteps(namedGraph, leg, result.names, { first: i === 0, arrive: legs[i + 1]?.mode !== 'entrance' });
					let from = track.legs[i].start;
					const point = pointLeg(leg);
					if (point) return point.kind === 'enter' ? [{ text: m.enterNext(nameOf(point.fromId), nameOf(point.buildingId), floorName(point.buildingId, point.floor)), from }] : [];
					if (!outdoor) return (leg.directions?.map((d) => directionText(labels, d)) ?? leg.instructions).map((text) => ({ text, from }));
					return outdoor.map((step) => {
						const placed = { text: m.outdoorStep(step), from };
						from += 'meters' in step ? step.meters : 0;
						return placed;
					});
				})
			: []
	);
	// The bar above the panel shows them too, in the page language.
	$effect(() => {
		if (steps.length) follow.steps = steps;
	});
	/** The step the walker is in, for the list. */
	const walked = $derived(follow.active && (follow.status === 'on' || follow.status === 'indoor') ? stepAt(steps, follow.along) : null);
	const isNow = (i) => !!walked && i >= walked.first && i <= walked.last;
	const failure = $derived(result && result.route.status !== 'success' ? failedRouteLines(labels, result.route) : []);
	const warnings = $derived(
		result?.route.status === 'success'
			? [...new Map(result.route.warnings.map((w) => [w.code, w])).values()].map((w) => ({ severity: w.severity, text: m.warning(w) }))
			: []
	);
</script>

<svelte:window onkeydown={(event) => event.key === 'Escape' && (picking = null)} onhashchange={openLink} />

<section class="route" aria-label={m.route}>
	{#if loading}
		<p class="muted">{m.routeLoading}</p>
	{:else if loadError}
		<p role="alert">{m.routeLoadError}</p>
	{:else}
		{#if linkError}<p class="error" role="alert">{m.linkError}</p>{/if}
		<PlaceSearch {m} label={m.origin} {places} extra={mapPlace(points.origin)} value={originId} onchoose={(id) => changed('origin', id)} onopen={opened} />
		<div class="picks">
			<button type="button" class="pick" disabled={locating} onclick={useMyLocation}>{locating ? m.locating : m.useMyLocation}</button>
			<button type="button" class="pick" aria-pressed={picking === 'origin'} onclick={() => togglePick('origin')}>
				{picking === 'origin' ? m.picking : m.pickOrigin}
			</button>
		</div>
		{#if pickError?.side === 'origin'}<p class="error" role="alert">{m[pickError.text]}</p>{/if}
		{#if roughMeters}<p class="muted" role="status">{m.locationRough(roughMeters)}</p>{/if}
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
		<PlaceSearch {m} label={m.destination} {places} extra={mapPlace(points.destination)} value={destinationId} onchoose={(id) => changed('destination', id)} onopen={opened} />
		<button type="button" class="pick" aria-pressed={picking === 'destination'} onclick={() => togglePick('destination')}>
			{picking === 'destination' ? m.picking : m.pickDestination}
		</button>
		{#if pickError?.side === 'destination'}<p class="error" role="alert">{m[pickError.text]}</p>{/if}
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
				<div class="summary" bind:this={answer}>
					<strong>{short ? m.shortRoute[short](minutes(result.route.estimatedSeconds)) : m.routeSummary(Math.round(result.route.distanceMeters), minutes(result.route.estimatedSeconds))}</strong>
					{#if !short?.startsWith('same-')}<p class="muted">{m.strategy[result.route.routeStrategy] ?? result.route.routeStrategy}</p>{/if}
					{#if (short === 'joined' || short === 'same-building') && floorsOpen}<p class="muted">{m.chooseFloors}</p>{/if}
				</div>
				{#if !follow.active && track.total >= 1}<button type="button" class="primary go" onclick={startWalking}>{m.startFollowing}</button>{/if}
				<button type="button" class="pick" onclick={copyLink}>{copied === 'yes' ? m.linkCopied : m.copyLink}</button>
				{#if copied === 'failed'}<p class="muted" role="status">{m.copyFailed}</p>{/if}
				{#if located.origin || located.destination}<p class="muted">{m.linkWithoutLocation}</p>{/if}
				{#if steps.length}
					<ol class="steps">
						{#each steps as step, i (i)}
							<li class={{ now: isNow(i), done: !!walked && i < walked.first }} aria-current={isNow(i) ? 'step' : undefined}>{step.text}</li>
						{/each}
					</ol>
				{/if}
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
				<div role="status" bind:this={answer}>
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
	.steps .now {
		font-weight: 600;
		color: var(--accent);
	}
	.steps .done {
		color: #5b6875;
	}
	.go {
		justify-self: start;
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
	.picks {
		display: contents;
	}
	.warnings li.warning,
	.warnings li.error {
		color: #8a4b00;
	}
	/* Phones: see sheet.js. Fingers need larger targets, and iOS zooms in on fields with text under 16px. */
	@media (max-width: 560px), (max-width: 800px) and (orientation: portrait) {
		.picks {
			display: flex;
			flex-wrap: wrap;
			gap: 0.5rem;
		}
		select {
			font-size: 1rem;
			min-height: 2.75rem;
		}
		.pick,
		.link,
		.primary,
		label.check,
		.warnings summary {
			min-height: 2.75rem;
		}
		.warnings summary {
			line-height: 2.75rem;
		}
		label.check input {
			width: 1.25rem;
			height: 1.25rem;
		}
		.summary {
			scroll-margin-top: 0.5rem;
		}
		.steps {
			font-size: 0.95rem;
		}
	}
</style>
