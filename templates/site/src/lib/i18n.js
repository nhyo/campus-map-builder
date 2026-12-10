// The site's own text (the map's text comes from the `labels` prop of CampusMap).

/** @typedef {'zh-CN' | 'en'} Locale */

export const LOCALES = /** @type {const} */ (['zh-CN', 'en']);

export const messages = {
	'zh-CN': {
		languageName: '中文',
		colon: '：',
		floorNumber: (n) => `${n} 层`,
		floorCode: (code) => `${code} 层`,
		floorUnknown: '楼层未注明',
		switchLanguage: 'English',
		network: '通道网络',
		search: '搜索建筑名称或编号',
		buildings: (n) => `建筑（${n}）`,
		loading: '正在加载地图数据……',
		loadError: '地图数据加载失败，请刷新页面重试。',
		noMatch: '没有找到匹配的建筑。',
		back: '返回建筑列表',
		buildingId: '编号',
		floors: '楼层',
		allFloors: '全部楼层',
		outline: '有建筑轮廓',
		hallways: (n) => `${n} 个走廊面`,
		segments: (n) => `${n} 条通道线`,
		segment: '选中的通道线',
		segmentId: '线段 ID',
		building: '建筑',
		floor: '楼层',
		length: '长度',
		meters: (m) => `约 ${Math.round(m)} 米`,
		dataNote: (b, s) => `数据：${b} 栋建筑，${s} 条通道线`,
		generated: '数据生成时间'
	},
	en: {
		languageName: 'English',
		colon: ': ',
		floorNumber: (n) => `Floor ${n}`,
		floorCode: (code) => `Level ${code}`,
		floorUnknown: 'Floor not specified',
		switchLanguage: '中文',
		network: 'Network',
		search: 'Search buildings by name or id',
		buildings: (n) => `Buildings (${n})`,
		loading: 'Loading map data…',
		loadError: 'The map data could not be loaded. Please reload the page.',
		noMatch: 'No building matches.',
		back: 'Back to the building list',
		buildingId: 'Id',
		floors: 'Floors',
		allFloors: 'All floors',
		outline: 'has an outline',
		hallways: (n) => `${n} hallway area${n === 1 ? '' : 's'}`,
		segments: (n) => `${n} network line${n === 1 ? '' : 's'}`,
		segment: 'Selected network line',
		segmentId: 'Segment id',
		building: 'Building',
		floor: 'Floor',
		length: 'Length',
		meters: (m) => `about ${Math.round(m)} m`,
		dataNote: (b, s) => `Data: ${b} buildings, ${s} network lines`,
		generated: 'Data generated'
	}
};

/**
 * Floor label in the page language. A floorName from the data is kept as it is; the
 * library's built-in English labels (Floor 4, Level 0B, Floor not specified) are replaced.
 */
export function floorText(floor, locale) {
	const m = messages[locale];
	if (floor.code === 'unspecified' && floor.label === 'Floor not specified') return m.floorUnknown;
	if (/^\d+$/.test(floor.code) && floor.label === `Floor ${Number(floor.code)}`) return m.floorNumber(Number(floor.code));
	if (floor.label === `Level ${floor.code}`) return m.floorCode(floor.code);
	return floor.label;
}
