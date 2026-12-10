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
		generated: '数据生成时间',
		tabBuildings: '建筑',
		tabRoute: '路线',
		route: '路线规划',
		routeLoading: '正在加载路线数据……',
		routeLoadError: '路线数据加载失败，请刷新页面重试。',
		origin: '起点',
		destination: '终点',
		chooseBuilding: '选择建筑',
		anyFloor: '任意楼层',
		swap: '交换起点和终点',
		stepFree: '只走无障碍路线（不走楼梯）',
		plan: '规划路线',
		planning: '正在规划……',
		clearRoute: '清除路线',
		routeSummary: (meters, minutes) => `约 ${meters} 米，步行约 ${minutes} 分钟`,
		strategy: {
			'gopher-way-only': '全程走室内通道',
			'gopher-way-with-outdoor-connector': '室内通道，中间有一段室外步行',
			'outdoor-only': '全程室外步行',
			'full-external-fallback': '两地之间没有室内通道，全程室外步行'
		},
		stepsEnglish: '步骤说明暂时只有英文。',
		noRoute: '没有找到路线。可以换一个楼层，或取消“只走无障碍路线”再试。'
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
		generated: 'Data generated',
		tabBuildings: 'Buildings',
		tabRoute: 'Route',
		route: 'Route planning',
		routeLoading: 'Loading routing data…',
		routeLoadError: 'The routing data could not be loaded. Please reload the page.',
		origin: 'From',
		destination: 'To',
		chooseBuilding: 'Choose a building',
		anyFloor: 'Any floor',
		swap: 'Swap from and to',
		stepFree: 'Step-free route only (no stairs)',
		plan: 'Plan route',
		planning: 'Planning…',
		clearRoute: 'Clear route',
		routeSummary: (meters, minutes) => `About ${meters} m, about ${minutes} min on foot`,
		strategy: {
			'gopher-way-only': 'Indoors all the way',
			'gopher-way-with-outdoor-connector': 'Indoors, with a short walk outside',
			'outdoor-only': 'Outdoors all the way',
			'full-external-fallback': 'No indoor connection between the two: outdoors all the way'
		},
		stepsEnglish: '',
		noRoute: 'No route found. Try another floor, or turn off the step-free option.'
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
