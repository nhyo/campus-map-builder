<script>
	// What to do next while walking a route. Stays in sight above the panel, whatever tab is
	// open and also when the panel is closed on a phone.
	import { centre, follow, stopFollowing } from '#lib/following.svelte.js';
	import { stepAt } from '#lib/follow.js';

	/** @type {{ m: any, onreroute: () => void }} */
	let { m, onreroute } = $props();

	const at = $derived(stepAt(follow.steps, follow.along));
	const current = $derived(follow.steps.slice(at.first, at.last + 1).map((s) => s.text));
	const next = $derived(at.next === null ? null : follow.steps[at.next]);
	const message = $derived.by(() => {
		switch (follow.status) {
			case 'waiting':
				return m.locating;
			case 'replanning':
				return m.replanning;
			case 'denied':
				return m.followDenied;
			case 'lost':
				return m.followLost;
			case 'rough':
				return m.followRough(Math.round(follow.fix?.accuracyMeters ?? 0));
			case 'off':
				return m.offRoute(follow.offMeters);
			case 'arrived':
				return m.arrived;
			default:
				return '';
		}
	});
</script>

<section class="follow" aria-label={m.following}>
	{#if message}
		<strong role="status">{message}</strong>
		{#if follow.status === 'off' && follow.stuck}<p>{m.rerouteFailed}</p>{/if}
	{:else if follow.status === 'indoor' || !next}
		<div role="status">
			{#each current as text, i (i)}<strong>{text}</strong>{/each}
		</div>
		{#if follow.status === 'indoor'}<p>{m.followIndoor}</p>{/if}
	{:else}
		<p>{current.join(' ')}</p>
		<!-- Only the step is read out when it changes, not every metre. -->
		<div class="next"><span>{m.stepIn(next.from - follow.along)}</span> <strong role="status">{next.text}</strong></div>
	{/if}
	{#if !message}<p>{m.routeLeft(follow.meters * follow.left, Math.max(1, Math.round((follow.seconds * follow.left) / 60)))}</p>{/if}
	<div class="buttons">
		{#if follow.status === 'off'}<button type="button" class="main" onclick={onreroute}>{m.reroute}</button>{/if}
		{#if !follow.centred && follow.fix && follow.status !== 'arrived'}<button type="button" onclick={centre}>{m.centre}</button>{/if}
		<button type="button" onclick={stopFollowing}>{m.stopFollowing}</button>
	</div>
</section>

<style>
	.follow {
		/* Stays when the panel scrolls (beside the map; on a phone the bar does not scroll). */
		position: sticky;
		top: 0;
		z-index: 1;
		display: grid;
		gap: 0.35rem;
		padding: 0.6rem 0.75rem;
		border: 1px solid var(--accent);
		border-radius: 0.5rem;
		background: white;
	}
	strong {
		display: block;
	}
	.next span {
		color: var(--accent);
		font-weight: 600;
	}
	p {
		margin: 0;
		font-size: 0.85rem;
		color: #5b6875;
	}
	.buttons {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	button {
		font: inherit;
		font-size: 0.85rem;
		cursor: pointer;
		border: 1px solid var(--accent);
		border-radius: 999px;
		padding: 0.2rem 0.75rem;
		background: white;
		color: var(--accent);
	}
	button.main {
		background: var(--accent);
		color: var(--on-accent);
	}
	@media (max-width: 560px), (max-width: 800px) and (orientation: portrait) {
		.follow {
			margin: 0.25rem 0 0.6rem;
		}
		button {
			min-height: 2.75rem;
		}
	}
</style>
