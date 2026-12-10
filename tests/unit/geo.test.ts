import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BoundsBuilder, expandBounds, haversine, insideBounds, localDistance, positionsOf } from '../../src/geo/basic.ts';

/** Moves a position by metres east and north (spherical, small offsets). */
function offset([lng, lat]: number[], east: number, north: number): number[] {
	const R = 6_371_008.8;
	const dLat = (north / R) * (180 / Math.PI);
	const dLng = (east / (R * Math.cos((lat! * Math.PI) / 180))) * (180 / Math.PI);
	return [lng! + dLng, lat! + dLat];
}

describe('distances at any latitude and hemisphere', () => {
	// North and south, east and west: no latitude or sign is assumed.
	const places: [string, number[]][] = [
		['equator', [10, 0]],
		['31°N 120°E', [120.04, 30.23]],
		['31°S 115°E', [115.8, -31.0]],
		['45°N 93°W', [-93.234, 44.974]],
		['45°S 70°W', [-70.6, -45.0]],
		['60°N 25°E', [24.9, 60.2]],
		['60°S 45°W', [-45.0, -60.0]]
	];
	for (const [name, origin] of places) {
		it(`local distance matches haversine within 0.5 % at ${name}`, () => {
			for (const [east, north] of [[3, 0], [0, 3], [40, 30], [-150, 120], [200, -10]]) {
				const target = offset(origin, east!, north!);
				const expected = Math.hypot(east!, north!);
				const great = haversine(origin, target);
				const local = localDistance(origin, target);
				assert.ok(Math.abs(great - expected) / expected < 0.005, `haversine ${great} vs ${expected}`);
				assert.ok(Math.abs(local - great) / great < 0.005, `local ${local} vs haversine ${great}`);
			}
		});
	}
	it('a fixed cos(44.977°) would be wrong far from Minneapolis', () => {
		const origin = [115.8, -31.0];
		const target = offset(origin, 100, 0);
		const wrong = (target[0]! - origin[0]!) * 111_195 * Math.cos((44.977 * Math.PI) / 180);
		assert.ok(Math.abs(wrong - 100) > 10, 'the fixed factor is off by more than 10 m per 100 m');
		assert.ok(Math.abs(localDistance(origin, target) - 100) < 0.5);
	});
});

describe('bounds', () => {
	it('collects positions of nested geometries', () => {
		const geometry = { type: 'MultiPolygon', coordinates: [[[[1, 2], [3, 4], [1, 2]]], [[[-5, -6], [7, 8], [-5, -6]]]] };
		assert.equal([...positionsOf(geometry)].length, 6);
		const box = new BoundsBuilder();
		for (const p of positionsOf(geometry)) box.add(p);
		assert.deepEqual(box.toBounds(), { south: -6, west: -5, north: 8, east: 7 });
	});
	it('expands by metres in both hemispheres', () => {
		for (const lat of [-31, 45]) {
			const b = expandBounds({ south: lat, west: 100, north: lat + 0.01, east: 100.01 }, 300);
			const ns = haversine([100, b.south], [100, lat]);
			const ew = haversine([b.west, lat], [100, lat]);
			assert.ok(Math.abs(ns - 300) < 2, `north-south margin ${ns}`);
			assert.ok(ew >= 299, `east-west margin ${ew}`);
		}
	});
	it('tests containment', () => {
		const b = { south: -31.1, west: 115.7, north: -30.9, east: 115.9 };
		assert.equal(insideBounds([115.8, -31], b), true);
		assert.equal(insideBounds([-31, 115.8], b), false);
	});
});
