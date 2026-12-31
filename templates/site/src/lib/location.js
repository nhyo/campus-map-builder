/**
 * Where the device is now. Browsers ask the user first, and only allow it on https or localhost.
 * Rejects with 'denied' or 'unavailable' as the error's message.
 * @returns {Promise<{ lat: number, lng: number, accuracyMeters: number }>}
 */
export function currentLocation() {
	return new Promise((resolve, reject) => {
		if (!navigator.geolocation) {
			reject(new Error('unavailable'));
			return;
		}
		navigator.geolocation.getCurrentPosition(
			({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude, accuracyMeters: coords.accuracy }),
			(error) => reject(new Error(error.code === error.PERMISSION_DENIED ? 'denied' : 'unavailable')),
			{ enableHighAccuracy: true, maximumAge: 30_000, timeout: 15_000 }
		);
	});
}

/** Whether the user has already allowed it, so that asking brings up no question. @returns {Promise<boolean>} */
export async function locationAllowed() {
	try {
		return (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted';
	} catch {
		return false;
	}
}

/**
 * Where the device is, again and again, until the returned function is called.
 * After 'unavailable' positions may still come; after 'denied' none will.
 * @param {(fix: { lat: number, lng: number, accuracyMeters: number }) => void} onFix
 * @param {(reason: 'denied' | 'unavailable') => void} onError
 * @returns {() => void}
 */
export function watchLocation(onFix, onError) {
	if (!navigator.geolocation) {
		onError('unavailable');
		return () => {};
	}
	const id = navigator.geolocation.watchPosition(
		({ coords }) => onFix({ lat: coords.latitude, lng: coords.longitude, accuracyMeters: coords.accuracy }),
		(error) => onError(error.code === error.PERMISSION_DENIED ? 'denied' : 'unavailable'),
		{ enableHighAccuracy: true, maximumAge: 5000, timeout: 20_000 }
	);
	return () => navigator.geolocation.clearWatch(id);
}

/** Keeps the screen on where the browser can (positions stop with a dark screen). @returns {() => void} ends it */
export function keepAwake() {
	/** @type {any} */
	let lock = null;
	let ended = false;
	// The browser lets go of it whenever the page is hidden.
	const ask = async () => {
		if (ended || document.visibilityState !== 'visible') return;
		try {
			const next = await /** @type {any} */ (navigator).wakeLock?.request('screen');
			if (ended) next?.release();
			else lock = next;
		} catch {
			// Not allowed, for example on low battery: the screen goes dark as usual.
		}
	};
	document.addEventListener('visibilitychange', ask);
	ask();
	return () => {
		ended = true;
		document.removeEventListener('visibilitychange', ask);
		lock?.release();
	};
}
