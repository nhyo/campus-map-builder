// Picking places on the map: a click gives the point, and the building footprint under
// it when there is one. Works on any CampusMap through its `onMapReady` prop, whatever
// layers are shown, so it needs no campus-specific code.

/** @typedef {{ lat: number, lng: number }} MapPoint */
/** @typedef {{ origin?: MapPoint | null, destination?: MapPoint | null }} MapPins */

/** A pointer that moved further than this (px) was dragging the map, not clicking it. */
const DRAG_TOLERANCE = 5;
/** Zoom level for following a walk. */
const WALKING_ZOOM = 18;

/**
 * `attach` goes to CampusMap's `onMapReady`. The rest can be called before the map exists.
 * @param {string} [color] pin colour
 */
export function createMapPicker(color = '#1f5f8b') {
	/** @type {{ map: import('leaflet').Map, leaflet: typeof import('leaflet') } | null} */
	let context = null;
	/** @type {import('leaflet').LayerGroup | null} */
	let layer = null;
	/** @type {((point: MapPoint) => void) | null} */
	let handler = null;
	/** @type {MapPins} */
	let pins = {};
	/** @type {(() => void) | null} */
	let dragged = null;

	function update() {
		if (!context || !layer) return;
		context.map.getContainer().style.cursor = handler ? 'crosshair' : '';
		layer.clearLayers();
		for (const [point, letter] of /** @type {const} */ ([[pins.origin, 'A'], [pins.destination, 'B']])) {
			if (!point) continue;
			context.leaflet
				.marker([point.lat, point.lng], {
					interactive: false,
					keyboard: false,
					icon: context.leaflet.divIcon({
						className: '',
						html: `<span style="display:grid;place-items:center;box-sizing:border-box;width:28px;height:28px;border:2px solid #fff;border-radius:50%;background:${color};color:#fff;font:700 14px system-ui,sans-serif;box-shadow:0 1px 5px rgb(0 0 0 / 45%)">${letter}</span>`,
						iconSize: [28, 28],
						iconAnchor: [14, 14]
					})
				})
				.addTo(layer);
		}
	}

	return {
		/** @param {{ map: import('leaflet').Map, leaflet: typeof import('leaflet') }} ready */
		attach({ map, leaflet }) {
			const container = map.getContainer();
			let downX = 0;
			let downY = 0;
			/** @param {PointerEvent} event */
			const onDown = (event) => {
				downX = event.clientX;
				downY = event.clientY;
			};
			/** @param {MouseEvent} event */
			const onClick = (event) => {
				if (!handler) return;
				// Links such as the map credit keep working.
				if (event.target instanceof Element && event.target.closest('.leaflet-control-container')) return;
				// Capture phase: Leaflet and the shapes on the map never see this click, so
				// picking a place does not also select the building or route under it.
				event.stopPropagation();
				// The second click of a double click must not pick the other end as well.
				if (event.detail !== 1) return;
				if (Math.hypot(event.clientX - downX, event.clientY - downY) > DRAG_TOLERANCE) return;
				const { lat, lng } = map.mouseEventToLatLng(event);
				handler({ lat, lng });
			};
			container.addEventListener('pointerdown', onDown, true);
			container.addEventListener('click', onClick, true);
			const onDragStart = () => dragged?.();
			map.on('dragstart', onDragStart);
			context = { map, leaflet };
			layer = leaflet.layerGroup().addTo(map);
			update();
			return () => {
				container.removeEventListener('pointerdown', onDown, true);
				container.removeEventListener('click', onClick, true);
				map.off('dragstart', onDragStart);
				context = null;
				layer = null;
			};
		},
		/** Sends clicks to `next` instead of the map; null gives them back to the map.
		 * @param {((point: MapPoint) => void) | null} next */
		listen(next) {
			handler = next;
			update();
		},
		/** Tells when the user moves the map by hand. @param {(() => void) | null} next */
		onDrag(next) {
			dragged = next;
		},
		/** Puts a point in the middle, close enough to see the paths around it. @param {MapPoint} point */
		centre({ lat, lng }) {
			if (!context) return;
			const { map } = context;
			map.setView([lat, lng], Math.max(map.getZoom(), Math.min(WALKING_ZOOM, map.getMaxZoom())));
		},
		/** Shows the picked places as A and B.
		 * @param {MapPins} next */
		showPins(next) {
			pins = next;
			update();
		}
	};
}

/** Whether a ring goes around the point (even-odd). @param {number[][]} ring @param {MapPoint} point */
function inRing(ring, { lat, lng }) {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const [xi, yi] = ring[i];
		const [xj, yj] = ring[j];
		if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}

/** Rough size, only for ordering overlapping footprints. @param {number[][]} ring */
function extent(ring) {
	const xs = ring.map((p) => p[0]);
	const ys = ring.map((p) => p[1]);
	return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
}

/**
 * Ids of the buildings whose footprint contains the point, smallest footprint first.
 * @param {any} data the display file buildings.geojson
 * @param {MapPoint} point
 * @returns {string[]}
 */
export function buildingsAt(data, point) {
	const hits = [];
	for (const feature of data?.features ?? []) {
		const id = feature.properties?.buildingId;
		const geometry = feature.geometry;
		if (!id || !geometry) continue;
		const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
		// Outer ring only: a courtyard counts as its building.
		for (const [outer] of polygons) if (outer && inRing(outer, point)) hits.push({ id, size: extent(outer) });
	}
	return [...new Set(hits.sort((a, b) => a.size - b.size).map((hit) => hit.id))];
}
