<script>
	// Route panel: origin and destination (building, floor), step-free option, the
	// planned route's summary and steps. The route itself is drawn by CampusMap.
	import { asset } from '$app/paths';
	import { loadGraph, planRoute } from '#lib/route.js';
	import { directionText, failedRouteLines } from 'umn-campus-map';
	import { floorText } from '#lib/i18n.js';

	/** @type {{ m: any, locale: string, labels: any, index: import('umn-campus-map').CampusMapIndex | null, allowUnknownAccessibility: boolean, plannedRoute: any }} */
	let { m, locale, labels, index, allowUnknownAccessibility, plannedRoute = $bindable(null) } = $props();

	let graph = $state.raw(null);
	let loading = $state(true);
	let loadError = $state('');
	let originId = $state('');
	let originFloor = $state('');
	let destinationId = $state('');
	let destinationFloor = $state('');
	let accessible = $state(false);
	let planning = $state(false);
	let result = $state.raw(null);

	$effect(() => {
		loadGraph((path) => asset(path))
			.then((g) => (graph = g))
			.catch((error) => (loadError = String(error?.message ?? error)))
			.finally(() => (loading = false));
	});

	const buildings = $derived(
		[...(graph?.buildings ?? [])].sort((a, b) => a.name.localeCompare(b.name, locale))
	);
	const floorsOf = (id) => index?.buildings.find((b) => b.id === id)?.floors.filter((f) => f.code !== 'unspecified') ?? [];

	async function plan() {
		if (!graph || !originId || !destinationId) return;
		planning = true;
		try {
			const endpoint = (id, floor) => (floor ? { buildingId: id, floor } : { buildingId: id });
			result = await planRoute(graph, {
				origin: endpoint(originId, originFloor),
				destination: endpoint(destinationId, destinationFloor),
				accessible,
				allowUnknownAccessibility
			});
			plannedRoute = result.route.status === 'success' ? result.route : null;
		} finally {
			planning = false;
		}
	}

	function swap() {
		[originId, destinationId] = [destinationId, originId];
		[originFloor, destinationFloor] = [destinationFloor, originFloor];
	}

	function clear() {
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

<section class="route" aria-label={m.route}>
	{#if loading}
		<p class="muted">{m.routeLoading}</p>
	{:else if loadError}
		<p role="alert">{m.routeLoadError}</p>
	{:else}
		<label>
			<span>{m.origin}</span>
			<select bind:value={originId} onchange={() => (originFloor = '')}>
				<option value="">{m.chooseBuilding}</option>
				{#each buildings as building (building.id)}
					<option value={building.id}>{building.name}</option>
				{/each}
			</select>
		</label>
		{#if floorsOf(originId).length}
			<label class="floor">
				<span>{m.floor}</span>
				<select bind:value={originFloor}>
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
			<select bind:value={destinationId} onchange={() => (destinationFloor = '')}>
				<option value="">{m.chooseBuilding}</option>
				{#each buildings as building (building.id)}
					<option value={building.id}>{building.name}</option>
				{/each}
			</select>
		</label>
		{#if floorsOf(destinationId).length}
			<label class="floor">
				<span>{m.floor}</span>
				<select bind:value={destinationFloor}>
					<option value="">{m.anyFloor}</option>
					{#each floorsOf(destinationId) as floor (floor.code)}
						<option value={floor.code}>{floorText(floor, locale)}</option>
					{/each}
				</select>
			</label>
		{/if}
		<label class="check">
			<input type="checkbox" bind:checked={accessible} />
			<span>{m.stepFree}</span>
		</label>
		<div class="actions">
			<button type="button" class="primary" disabled={!originId || !destinationId || planning} onclick={plan}>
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
