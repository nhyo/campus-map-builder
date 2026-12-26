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
