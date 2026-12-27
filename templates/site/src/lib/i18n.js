// The site's own text (the map's text comes from the `labels` prop of CampusMap).

/** @typedef {'zh-CN' | 'en'} Locale */

export const LOCALES = /** @type {const} */ (['zh-CN', 'en']);

/** Warnings with a fixed text (umn-campus-map: routing/text.ts FIXED_WARNINGS), in Chinese. */
const WARNINGS_ZH = {
	'estimated-times': '时间是项目估算值，不是官方步行时间。',
	closed: '经过官方标为关闭的路段。',
	restricted: '经过部分关闭（受限）的路段。',
	'status-unknown': '开放或关闭状态未知。',
	'assumed-open': '按项目规则假定双向开放（没有实时状态）。',
	'inferred-connections': '部分连接是从数据推断的，不是官方说明。',
	'unknown-connections': '使用了需要人工确认的占位连接。',
	'unknown-accessibility': '无障碍情况未知。',
	'same-building-assumption': '假定同一建筑内各部分相通；具体走法（以及是否有楼梯或电梯）不在数据里。',
	'schematic-geometry': '部分路段画的是两点之间的直线，不是实际路径。',
	'card-access-unknown': '是否需要刷卡或开门未知。',
	'direction-unknown': '通行方向规则未知。',
	'outdoor-stairs': '室外有台阶。',
	'outdoor-rule': '室外路来自 OpenStreetMap，按项目规则视为人人可走（不考虑天气、施工和交通）。',
	'synthetic-entrance': '该建筑没有标出的入口：路线使用建筑离室外路最近的一点。'
};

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
		dataNote: (b, s) => `数据：${b} 栋建筑${s ? `，${s} 条通道线` : ''}`,
		generated: '数据生成时间',
		tabBuildings: '建筑',
		tabRoute: '路线',
		openPanel: '展开面板',
		closePanel: '收起面板',
		route: '路线规划',
		routeLoading: '正在加载路线数据……',
		routeLoadError: '路线数据加载失败，请刷新页面重试。',
		origin: '起点',
		destination: '终点',
		chooseBuilding: '选择建筑',
		anyFloor: '任意楼层',
		pickOrigin: '在地图上选起点',
		pickDestination: '在地图上选终点',
		picking: '请点击地图……（再点这里取消）',
		mapPoint: '地图上的位置',
		pickTooFar: '这里附近没有道路或入口，请点得离道路或建筑近一些。',
		useMyLocation: '用我的位置作起点',
		locating: '正在定位……',
		myLocation: '我的位置',
		locationDenied: '浏览器不允许定位。请允许本网站使用位置，或在地图上选起点。',
		locationUnavailable: '没有取得你的位置。请重试，或在地图上选起点。',
		locationTooFar: '你附近没有本校园的道路或入口，请在地图上选起点。',
		locationRough: (meters) => `定位误差约 ${meters} 米，请在地图上核对起点。`,
		copyLink: '复制路线链接',
		linkCopied: '链接已复制',
		copyFailed: '没有复制成功，请直接复制地址栏里的网址。',
		linkWithoutLocation: '链接里不包含你的位置。',
		linkError: '链接里有地点不在这张地图上，请重新选择。',
		samePlace: '起点和终点相同，请换一个。',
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
		noRoute: '没有找到路线。',
		warningsTitle: (n) => `注意事项（${n}）`,
		warning: (w) => {
			const p = w.params ?? {};
			switch (w.code) {
				case 'snap-distance':
					return p.endpoint
						? `${p.endpoint === 'origin' ? '起点' : '终点'}离最近的室外路或入口 ${Math.round(p.distanceMeters ?? 0)} 米，这一段没有规划。`
						: `给定位置和室外路网之间最多有 ${Math.round(p.distanceMeters ?? 0)} 米没有规划。`;
				case 'external-provider':
					return `室外步行由 ${w.providerId} 规划，不在本数据集里。`;
				case 'no-gopher-way':
					return `这条路线不经过${p.networkName}，是 ${w.providerId} 规划的室外路线。`;
				case 'provider-error':
					return `${w.providerId} 出错：${p.detail}`;
				case 'stale-status':
					return p.reason === 'live-unavailable' ? `读不到实时状态（${p.detail}），使用 ${p.updatedAt ?? '日期不明'} 的状态数据。` : `状态数据来自 ${p.updatedAt}，可能已过时。`;
				default:
					return WARNINGS_ZH[w.code] ?? w.message;
			}
		}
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
		dataNote: (b, s) => `Data: ${b} buildings${s ? `, ${s} network lines` : ''}`,
		generated: 'Data generated',
		tabBuildings: 'Buildings',
		tabRoute: 'Route',
		openPanel: 'Open the panel',
		closePanel: 'Close the panel',
		route: 'Route planning',
		routeLoading: 'Loading routing data…',
		routeLoadError: 'The routing data could not be loaded. Please reload the page.',
		origin: 'From',
		destination: 'To',
		chooseBuilding: 'Choose a building',
		anyFloor: 'Any floor',
		pickOrigin: 'Choose the start on the map',
		pickDestination: 'Choose the destination on the map',
		picking: 'Click the map… (or here to cancel)',
		mapPoint: 'Point on the map',
		pickTooFar: 'No path or entrance near that point. Click closer to a path or building.',
		useMyLocation: 'Start from my location',
		locating: 'Finding your location…',
		myLocation: 'My location',
		locationDenied: 'Location access is blocked. Allow it for this site, or choose the start on the map.',
		locationUnavailable: 'Your location could not be found. Try again, or choose the start on the map.',
		locationTooFar: 'There is no campus path or entrance near you. Choose the start on the map.',
		locationRough: (meters) => `Your location is only accurate to about ${meters} m. Check the start on the map.`,
		copyLink: 'Copy link to this route',
		linkCopied: 'Link copied',
		copyFailed: 'Copy the address from the address bar instead.',
		linkWithoutLocation: 'Your location is left out of the link.',
		linkError: 'A place in this link is not on this map. Choose it again.',
		samePlace: 'The start and destination are the same. Choose another one.',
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
		noRoute: 'No route found.',
		warningsTitle: (n) => `Things to know (${n})`,
		// The planner's own English text.
		warning: (w) => w.message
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
