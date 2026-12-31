// Choosing a building by typing.
import assert from 'node:assert/strict';
import { it } from 'node:test';
// @ts-expect-error The site template is plain JavaScript, outside this project's type check.
import { buildingFacts, placesOf, searchPlaces } from '../../templates/site/src/lib/places.js';

const texts = { unnamed: '未命名建筑', near: (name: string) => `靠近${name}` };
const at = (id: string, name: string, x = 0) => ({ id, name, labelPoint: [120 + x / 1000, 30] });
const names = (places: { name: string }[]) => places.map((place) => place.name);

it('lists buildings by name, 2 before 10, and unnamed ones last with what they are near', () => {
	const places = placesOf([at('way/9', 'way/9', 9), at('way/10', '勺园10号楼', 10), at('way/2', '勺园2号楼', 2)], 'zh-CN', texts);
	assert.deepEqual(places.map(({ name, hint }: any) => [name, hint]), [['勺园2号楼', ''], ['勺园10号楼', ''], ['未命名建筑', '靠近勺园10号楼']]);
});

it('tells buildings of the same name apart, and shows building numbers but not map ids', () => {
	const places = placesOf([at('way/1', '车棚', 0), at('way/2', '车棚', 100), at('A-1', '东楼', 1), at('A-2', '西楼', 99)], 'zh-CN', texts);
	assert.deepEqual(Object.fromEntries(places.map(({ id, hint }: any) => [id, hint])), { 'way/1': '靠近东楼', 'way/2': '靠近西楼', 'A-1': 'A-1', 'A-2': 'A-2' });
});

it('works without positions', () => {
	for (const name of ['way/1', 'Building way/1', '']) {
		assert.deepEqual(placesOf([{ id: 'way/1', name }], 'en', texts), [{ id: 'way/1', name: '未命名建筑', hint: '', unnamed: true }]);
	}
});

it('finds by part of the name or the number, best match first', () => {
	const places = [at('01', 'New Smith Hall'), at('02', 'Smith Hall'), at('03', 'Smith'), at('04', 'Hall of Smith'), at('05', 'Other')];
	assert.deepEqual(names(searchPlaces(places, 'smith')), ['Smith', 'Smith Hall', 'New Smith Hall', 'Hall of Smith']);
	assert.deepEqual(names(searchPlaces(places, 'hall smith')), ['New Smith Hall', 'Smith Hall', 'Hall of Smith']);
	assert.deepEqual(names(searchPlaces(places, '05')), ['Other']);
	assert.deepEqual(searchPlaces(places, 'nothing'), []);
	assert.equal(searchPlaces(places, '  '), places);
});

it('takes a map id only as a whole', () => {
	const places = [at('way/1450', '29楼'), at('way/7', '45楼')];
	assert.deepEqual(names(searchPlaces(places, '45')), ['45楼']);
	assert.deepEqual(names(searchPlaces(places, 'way/1450')), ['29楼']);
	assert.deepEqual(names(searchPlaces(places, '1450')), ['29楼']);
});

it('does not mind full-width digits, capitals and spaces', () => {
	const places = [at('a', '勺园 6号楼'), at('b', 'Building B2')];
	assert.deepEqual(names(searchPlaces(places, '勺园６')), ['勺园 6号楼']);
	assert.deepEqual(names(searchPlaces(places, 'buildingb2')), ['Building B2']);
});

it('says only what is known about a building in the list', () => {
	const facts = (id: string, ...codes: string[]) => buildingFacts({ id, floors: codes.map((code) => ({ code })) }, (n: number) => `${n} floors`);
	assert.deepEqual([facts('12', '1', '2'), facts('12', 'unspecified'), facts('way/1', '1', '2'), facts('way/1', 'unspecified')], ['2 floors · 12', '12', '2 floors', '']);
	// Two stands without a number are told apart.
	assert.equal(buildingFacts({ id: 'way/1', hint: 'near Gym', floors: [{ code: 'unspecified' }] }, String), 'near Gym');
});
