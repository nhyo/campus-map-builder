<script>
	// One end of the route: a field to type in, with the matching buildings below it.
	import { tick } from 'svelte';
	import { searchPlaces } from '#lib/places.js';
	import { PHONE } from '#lib/sheet.js';

	/** More than this is not a list to read but a reason to type on. */
	const SHOWN = 50;

	/** @type {{ m: any, label: string, places: import('#lib/places.js').Place[], extra: import('#lib/places.js').Place | null, value: string, actions: { label: string, run: () => void }[], onchoose: (id: string) => void, onopen: () => void }} */
	let { m, label, places, extra, value, actions, onchoose, onopen } = $props();

	const uid = $props.id();
	let open = $state(false);
	/** What was typed since the list opened; null before that. @type {string | null} */
	let typed = $state(null);
	let active = $state(-1);
	/** @type {HTMLInputElement | undefined} */
	let input = $state();
	/** @type {HTMLElement | undefined} */
	let field = $state();
	/** @type {HTMLElement | undefined} */
	let list = $state();

	const chosen = $derived((extra?.id === value ? extra : places.find((place) => place.id === value)) ?? null);
	const text = $derived(typed ?? chosen?.name ?? '');
	const found = $derived(typed?.trim() ? searchPlaces(places, typed) : [...(extra ? [extra] : []), ...places]);
	const shown = $derived(found.slice(0, SHOWN));
	/** Other ways to set this end come first, until something is typed. */
	const others = $derived(typed?.trim() ? [] : actions);
	const count = $derived(others.length + shown.length);

	async function show() {
		if (open) return;
		open = true;
		active = -1;
		onopen();
		// Above the keyboard of a phone, with the list.
		await tick();
		if (matchMedia(PHONE).matches) field?.scrollIntoView({ block: 'start' });
	}

	function close() {
		open = false;
		typed = null;
		active = -1;
	}

	/** @param {string} id */
	function choose(id) {
		close();
		putAway();
		if (id !== value) onchoose(id);
	}

	/** @param {{ run: () => void }} action */
	function act(action) {
		close();
		putAway();
		action.run();
	}

	/** The keyboard of a phone would cover what comes next. */
	function putAway() {
		if (matchMedia(PHONE).matches) input?.blur();
	}

	/** Leaving the field keeps the choice there was; an emptied field has none. */
	function leave() {
		if (typed !== null && !typed.trim()) choose('');
		else close();
	}

	async function move(/** @type {number} */ step) {
		show();
		if (!count) return;
		active = active < 0 ? (step > 0 ? 0 : count - 1) : (active + step + count) % count;
		await tick();
		list?.children[active]?.scrollIntoView({ block: 'nearest' });
	}

	/** @param {KeyboardEvent} event */
	function keys(event) {
		// Enter and the arrows also work in the window of a Chinese input method.
		if (event.isComposing) return;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			move(event.key === 'ArrowDown' ? 1 : -1);
		} else if (event.key === 'Enter' && open) {
			event.preventDefault();
			if (others[active]) return act(others[active]);
			const place = shown[active - others.length] ?? (typed?.trim() ? shown[0] : null);
			if (place) choose(place.id);
		} else if (event.key === 'Escape' && open) {
			event.stopPropagation();
			close();
		}
	}
</script>

<div class="field" class:open bind:this={field}>
	<label for="{uid}-input">{label}</label>
	<input
		id="{uid}-input"
		bind:this={input}
		type="text"
		role="combobox"
		autocomplete="off"
		spellcheck="false"
		aria-autocomplete="list"
		aria-expanded={open}
		aria-controls="{uid}-list"
		aria-activedescendant={open && active >= 0 ? `${uid}-${active}` : undefined}
		placeholder={m.typeBuilding}
		value={text}
		onfocus={() => {
			show();
			input?.select();
		}}
		onclick={show}
		oninput={(event) => {
			show();
			typed = event.currentTarget.value;
			active = -1;
			if (list) list.scrollTop = 0;
		}}
		onkeydown={keys}
		onblur={leave}
	/>
	{#if chosen?.hint && !open}<small>{chosen.hint}</small>{/if}
	{#if open}
		<div class="menu">
			<!-- Pressing in the list must not take the focus from the field, which would close it. -->
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
			<ul id="{uid}-list" role="listbox" aria-label={label} bind:this={list} onmousedown={(event) => event.preventDefault()}>
				{#each others as other, i (other.label)}
					<!-- svelte-ignore a11y_click_events_have_key_events -->
					<li id="{uid}-{i}" class="other" role="option" aria-selected="false" class:active={i === active} onclick={() => act(other)}>{other.label}</li>
				{/each}
				{#each shown as place, n (place.id)}
					{@const i = others.length + n}
					<!-- svelte-ignore a11y_click_events_have_key_events -->
					<li id="{uid}-{i}" role="option" aria-selected={place.id === value} class:active={i === active} onclick={() => choose(place.id)}>
						<span>{place.name}</span>
						{#if place.hint}<small>{place.hint}</small>{/if}
					</li>
				{/each}
			</ul>
			{#if !found.length}
				<p role="status">{m.noMatch}</p>
			{:else if found.length > shown.length}
				<p>{m.moreMatches(found.length - shown.length)}</p>
			{/if}
		</div>
	{/if}
</div>

<style>
	.field {
		position: relative;
		display: grid;
		gap: 0.2rem;
		font-size: 0.9rem;
	}
	input {
		font: inherit;
		width: 100%;
		box-sizing: border-box;
		padding: 0.35rem 0.5rem;
		border: 1px solid #c3ccd6;
		border-radius: 0.4rem;
		background: white;
	}
	small {
		color: #5b6875;
	}
	/* Over the form, so that nothing moves when it opens or closes. */
	.menu {
		position: absolute;
		z-index: 2;
		top: calc(100% + 0.2rem);
		left: 0;
		right: 0;
		border: 1px solid #c3ccd6;
		border-radius: 0.4rem;
		background: white;
		box-shadow: 0 4px 14px rgb(0 0 0 / 18%);
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0.2rem 0;
		max-height: 15rem;
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	li {
		display: grid;
		padding: 0.35rem 0.5rem;
		cursor: pointer;
	}
	li.other {
		color: var(--accent);
		border-bottom: 1px solid #e3e8ee;
	}
	li[aria-selected='true'] {
		font-weight: 600;
	}
	li:hover,
	li.active {
		background: #e6edf5;
	}
	p {
		margin: 0;
		padding: 0.4rem 0.5rem;
		font-size: 0.82rem;
		color: #5b6875;
	}
	@media (max-width: 560px), (max-width: 800px) and (orientation: portrait) {
		input {
			font-size: 1rem;
			min-height: 2.75rem;
		}
		/* Lets the panel scroll far enough to bring the field to its top. */
		.field.open::after {
			content: '';
			position: absolute;
			top: 100%;
			width: 1px;
			height: 100vh;
			pointer-events: none;
		}
		li {
			min-height: 2.75rem;
			box-sizing: border-box;
			align-content: center;
		}
	}
</style>
