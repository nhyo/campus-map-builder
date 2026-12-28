// Problems found while building or checking a data set, and their wording in Chinese
// and English: what is wrong, where (file, feature) and how to fix it.

import type { Bilingual } from '../text.ts';

export type Severity = 'error' | 'warning' | 'info';
export type Lang = 'zh-CN' | 'en';

export interface FeatureRef {
	/** 0-based position in the source file. */
	index: number;
	featureId?: string | number;
}

export interface Issue {
	code: IssueCode;
	severity: Severity;
	/** The tool changed the data to fix it. */
	autoFixed?: boolean;
	layer?: string;
	file?: string;
	features?: FeatureRef[];
	params?: Record<string, unknown>;
}

type Text = (p: Record<string, any>) => string;
interface Wording {
	message: Record<Lang, Text>;
	fix?: Record<Lang, Text>;
}

const list = (values: unknown, max = 5): string => {
	const items = Array.isArray(values) ? values : [values];
	const shown = items.slice(0, max).map((v) => JSON.stringify(v)).join(', ');
	return items.length > max ? `${shown} … (+${items.length - max})` : shown;
};

export const WORDING = {
	'input-read': {
		message: {
			'zh-CN': (p) => `无法读取输入文件：${p.reason?.['zh-CN'] ?? p.reason}`,
			en: (p) => `The input file cannot be read: ${p.reason?.en ?? p.reason}`
		},
		fix: { 'zh-CN': () => '检查路径和文件内容（GeoJSON FeatureCollection、Shapefile、KML 或带坐标的 CSV）。', en: () => 'Check the path and the file (a GeoJSON FeatureCollection, Shapefile, KML, or CSV with coordinates).' }
	},
	crs: {
		message: {
			'zh-CN': (p) => `坐标系是 ${p.crs}，不是 WGS 84 经纬度。`,
			en: (p) => `The coordinate system is ${p.crs}, not WGS 84 longitude/latitude.`
		},
		fix: {
			'zh-CN': () => '先转换成 EPSG:4326，例如 ogr2ogr -t_srs EPSG:4326 out.geojson in.geojson，或在 QGIS 里另存为 WGS 84。',
			en: () => 'Convert to EPSG:4326 first, e.g. ogr2ogr -t_srs EPSG:4326 out.geojson in.geojson, or save as WGS 84 in QGIS.'
		}
	},
	'crs-converted': {
		message: {
			'zh-CN': (p) => `${p.count} 个要素的坐标从 ${p.crs} 转换成了 WGS 84。`,
			en: (p) => `Converted the coordinates of ${p.count} features from ${p.crs} to WGS 84.`
		}
	},
	'crs-outside-area': {
		message: {
			'zh-CN': (p) => `配置写明坐标系是 ${p.crs}，但坐标不在它适用的中国范围内，已跳过。`,
			en: (p) => `The config says ${p.crs}, but the coordinates are outside the area of China it covers; skipped.`
		},
		fix: {
			'zh-CN': () => '核对这个输入的 crs：数据本来就是 WGS 84 时删掉它；也可能是经纬度写反了，或坐标以米为单位。',
			en: () => 'Check the crs of this input: remove it if the data is WGS 84. The coordinates may also be swapped, or in metres.'
		}
	},
	'empty-layer': {
		message: { 'zh-CN': () => '这一层没有任何要素（过滤条件之后）。', en: () => 'This layer has no features (after the where filter).' },
		fix: { 'zh-CN': () => '检查 inputs 里的文件和 where 条件。', en: () => 'Check the files and where filters in inputs.' }
	},
	'geometry-missing': {
		message: { 'zh-CN': () => '要素没有几何，已跳过。', en: () => 'Features without geometry were skipped.' }
	},
	'geometry-type': {
		message: {
			'zh-CN': (p) => `几何类型 ${p.type} 不能放进这一层（需要 ${p.expected}），已跳过。`,
			en: (p) => `Geometry type ${p.type} does not belong in this layer (needs ${p.expected}); skipped.`
		},
		fix: { 'zh-CN': () => '把要素放进正确的输入层，或拆分 GeometryCollection。', en: () => 'Put the features in the right input layer, or split GeometryCollections.' }
	},
	'geometry-degenerate': {
		message: {
			'zh-CN': () => '几何点数不够（线少于 2 个不同的点，或面环少于 4 个点），已跳过。',
			en: () => 'Geometry has too few positions (a line with fewer than 2 distinct positions, or a ring with fewer than 4); skipped.'
		}
	},
	'coordinate-invalid': {
		message: {
			'zh-CN': () => '坐标不是有效的经纬度（非数字、经度超出 ±180 或纬度超出 ±90），已跳过。',
			en: () => 'Coordinates are not valid longitude/latitude (not numbers, longitude beyond ±180 or latitude beyond ±90); skipped.'
		},
		fix: { 'zh-CN': () => '确认数据是 WGS 84 经纬度，而不是投影坐标（米）。', en: () => 'Make sure the data is WGS 84 degrees, not projected metres.' }
	},
	'axis-order': {
		message: {
			'zh-CN': (p) => (p.fixed ? `坐标顺序是 [纬度, 经度]，已交换为 [经度, 纬度]。` : `坐标顺序疑似写反了（[纬度, 经度]）：交换后全部落在 bounds 内。`),
			en: (p) => (p.fixed ? 'Coordinates were [lat, lng]; swapped to [lng, lat].' : 'Coordinates look swapped ([lat, lng]): swapped, they all fall inside the bounds.')
		},
		fix: {
			'zh-CN': () => 'GeoJSON 要求 [经度, 纬度]。修正原始数据，或在配置里设 normalize.fixAxisOrder: true。',
			en: () => 'GeoJSON needs [longitude, latitude]. Fix the source, or set normalize.fixAxisOrder: true.'
		}
	},
	'out-of-bounds': {
		message: {
			'zh-CN': (p) => `坐标超出 bounds（${p.bounds}）。`,
			en: (p) => `Coordinates are outside the bounds (${p.bounds}).`
		},
		fix: { 'zh-CN': () => '放大配置里的 bounds，或删掉不属于本园区的要素。', en: () => 'Widen bounds in the config, or remove features that are not part of the campus.' }
	},
	'missing-building-id': {
		message: {
			'zh-CN': (p) => `算不出 buildingId，已跳过。原始值：${list(p.samples)}`,
			en: (p) => `No buildingId could be computed; skipped. Source values: ${list(p.samples)}`
		},
		fix: {
			'zh-CN': () => '检查 fields.buildingId 的规则（字段名、正则），或用 firstOf 加一个兜底规则。',
			en: () => 'Check the fields.buildingId rule (field name, pattern), or add a fallback with firstOf.'
		}
	},
	'missing-floor': {
		message: {
			'zh-CN': (p) => `算不出 floor，已跳过。原始值：${list(p.samples)}`,
			en: (p) => `No floor could be computed; skipped. Source values: ${list(p.samples)}`
		},
		fix: {
			'zh-CN': () => '检查 fields.floor 的规则；没有楼层的数据可以加 "default": "unspecified"。',
			en: () => 'Check the fields.floor rule; for data without floors add "default": "unspecified".'
		}
	},
	'missing-feature-id': {
		message: {
			'zh-CN': () => '线要素没有 featureId，已跳过。线段 ID（routes:<featureId>）要靠它和路线数据对应。',
			en: () => 'Line features without a featureId were skipped. The segment id (routes:<featureId>) links them to routing data.'
		},
		fix: {
			'zh-CN': () => '检查 fields.featureId；数据里确实没有 ID 时用 { "generate": "geometry-hash" }。',
			en: () => 'Check fields.featureId; if the data has no ids use { "generate": "geometry-hash" }.'
		}
	},
	'field-not-found': {
		message: {
			'zh-CN': (p) => `${p.field} 的映射读取 ${list(p.wanted)}，但这一层没有任何要素带这个字段${p.hint ? `（是不是 ${JSON.stringify(p.hint)}？）` : ''}。`,
			en: (p) => `The ${p.field} mapping reads ${list(p.wanted)}, which no feature of this layer has${p.hint ? ` (did you mean ${JSON.stringify(p.hint)}?)` : ''}.`
		},
		fix: {
			'zh-CN': (p) => `这一层的字段有：${list(p.available, 20)}。用 inspect 查看示例值。`,
			en: (p) => `Fields of this layer: ${list(p.available, 20)}. Run inspect to see example values.`
		}
	},
	'invalid-value': {
		message: {
			'zh-CN': (p) => `${p.field} 的值 ${list(p.samples)} 不合规定（${p.rule}），已跳过该属性。`,
			en: (p) => `${p.field} value ${list(p.samples)} breaks the rule (${p.rule}); the property was left out.`
		}
	},
	'duplicate-feature-id': {
		message: {
			'zh-CN': (p) => `featureId ${JSON.stringify(p.featureId)} 在本层重复：线段 ID ${p.segmentId} 无法区分这些线。`,
			en: (p) => `featureId ${JSON.stringify(p.featureId)} is used more than once in this layer: segment id ${p.segmentId} cannot tell the lines apart.`
		},
		fix: {
			'zh-CN': () => '修正原始数据的 ID，或换一个唯一的字段作为 featureId。',
			en: () => 'Fix the ids in the source, or map featureId from a field that is unique.'
		}
	},
	'generated-feature-id': {
		message: {
			'zh-CN': () => 'featureId 是按几何生成的：几何一变，线段 ID 也会变。',
			en: () => 'featureId was generated from the geometry: if the geometry changes, so does the segment id.'
		}
	},
	'duplicate-points': {
		message: {
			'zh-CN': (p) => `删除了 ${p.count} 个与前一点重复的坐标点。`,
			en: (p) => `Removed ${p.count} positions that repeated the previous one.`
		}
	},
	'ring-closed': {
		message: {
			'zh-CN': (p) => `闭合了 ${p.count} 个首尾不同的面环（补上了起点）。`,
			en: (p) => `Closed ${p.count} polygon rings whose last position differed from the first.`
		}
	},
	'extra-dimensions': {
		message: {
			'zh-CN': (p) => `去掉了 ${p.count} 个坐标点里第三维以后的值。`,
			en: (p) => `Dropped values after the third in ${p.count} positions.`
		}
	},
	'building-name-conflict': {
		message: {
			'zh-CN': (p) => `建筑 ${p.buildingId} 有多个名称：${p.names}。地图取第一个要素的名称。`,
			en: (p) => `Building ${p.buildingId} has several names: ${p.names}. The map uses the first feature's name.`
		},
		fix: {
			'zh-CN': () => '统一原始数据，或用 lookups 按建筑 ID 查名称。',
			en: () => 'Make the source consistent, or look the name up by building id with lookups.'
		}
	},
	'floor-meta-conflict': {
		message: {
			'zh-CN': (p) => `建筑 ${p.buildingId} 的楼层 ${p.floor} 有不一致的 ${p.field}：${p.values}。地图取第一个写明的值。`,
			en: (p) => `Floor ${p.floor} of building ${p.buildingId} has conflicting ${p.field}: ${p.values}. The map uses the first one given.`
		},
		fix: { 'zh-CN': () => '用 floors 楼层表统一楼层名称和排序。', en: () => 'Use the floors table to set floor names and order once.' }
	},
	'floor-only-lines': {
		message: {
			'zh-CN': (p) => `${p.count} 个“建筑 + 楼层”只有通道线，没有建筑轮廓或走廊面：${list(p.samples, 8)}`,
			en: (p) => `${p.count} building floors have network lines but no outline or hallway: ${list(p.samples, 8)}`
		}
	},
	'name-not-confirmed': {
		message: {
			'zh-CN': (p) => `${p.count} 个标为已确认的楼名依据不足，没有写进地图：${(p.names as { osmId: string; name: string; problems: Bilingual[] }[]).slice(0, 5).map((n) => `${n.osmId}“${n.name}”（${n.problems.map((x) => x['zh-CN']).join('；')}）`).join('、')}${p.count > 5 ? ' …' : ''}`,
			en: (p) => `${p.count} building names marked as confirmed lack support and are not on the map: ${(p.names as { osmId: string; name: string; problems: Bilingual[] }[]).slice(0, 5).map((n) => `${n.osmId} "${n.name}" (${n.problems.map((x) => x.en).join('; ')})`).join(', ')}${p.count > 5 ? ' …' : ''}`
		},
		fix: {
			'zh-CN': () => '在对照表的 sources 里补上至少两个独立来源（url、name、date），再运行 names --write 和 build。',
			en: () => 'Add at least two independent sources (url, name, date) to "sources" in the name table, then run names --write and build again.'
		}
	},
	'fallback-rule-used': {
		message: {
			'zh-CN': (p) => `${p.field} 有 ${p.count} 个要素用的是 firstOf 的第 ${p.branch} 条规则（不是第 1 条）。例：${list(p.samples, 3)}`,
			en: (p) => `${p.field}: ${p.count} features used firstOf rule ${p.branch} (not the first). E.g. ${list(p.samples, 3)}`
		}
	},
	'default-used': {
		message: {
			'zh-CN': (p) => `${p.field} 有 ${p.count} 个要素用了默认值 ${JSON.stringify(p.value)}。`,
			en: (p) => `${p.field}: ${p.count} features took the default ${JSON.stringify(p.value)}.`
		}
	},
	schema: {
		message: {
			'zh-CN': (p) => `不符合 JSON Schema ${p.schema}：${p.errors}`,
			en: (p) => `Does not match JSON Schema ${p.schema}: ${p.errors}`
		}
	},
	'route-validation': {
		message: {
			'zh-CN': (p) => `validateRouteData 检查 ${p.check} 有 ${p.count} 条：${p.message}${p.ids?.length ? `（例：${list(p.ids)}）` : ''}`,
			en: (p) => `validateRouteData check ${p.check}, ${p.count} found: ${p.message}${p.ids?.length ? ` (e.g. ${list(p.ids)})` : ''}`
		}
	},
	'routing-source-skipped': {
		message: {
			'zh-CN': (p) => `路线来源 ${p.kind} 有 ${p.count} 个要素被跳过（${p.reason}）。`,
			en: (p) => `${p.count} features of routing source ${p.kind} were skipped (${p.reason}).`
		},
		fix: {
			'zh-CN': (p) => `检查 routing.sources.${p.kind} 的字段映射和 where 条件。`,
			en: (p) => `Check the field mapping and where filters of routing.sources.${p.kind}.`
		}
	},
	'entrance-without-building': {
		message: {
			'zh-CN': (p) => `${p.count} 个入口（共 ${p.total} 个）认不出属于哪栋建筑，路线不会用到：${list(p.samples)}`,
			en: (p) => `${p.count} of ${p.total} entrances belong to no building that can be told, and routes do not use them: ${list(p.samples)}`
		},
		fix: {
			'zh-CN': (p) => `入口离建筑轮廓超过 ${p.meters} 米，或离两栋建筑差不多近。把点移到门口，或补上缺少的建筑。`,
			en: (p) => `They are more than ${p.meters} m from any outline, or about as close to two buildings. Move the points to the doors, or add the missing buildings.`
		}
	},
	'building-not-routable': {
		message: {
			'zh-CN': (p) => `${p.all ? '没有一栋建筑能规划路线：' : ''}${p.count} 栋建筑不能作为路线的起点或终点：${list(p.samples)}`,
			en: (p) => `${p.all ? 'No building can be used in a route: ' : ''}${p.count} buildings cannot be the start or end of a route: ${list(p.samples)}`
		},
		fix: {
			'zh-CN': (p) => (p.synthetic ? `${p.meters} 米内没有室外路。核对 routing.outdoor 的范围和坐标，或补上缺少的路。` : '这些建筑没有连到室外路的入口。补上 routing.sources.entrances，或打开 projectRules.syntheticEntrances。'),
			en: (p) => (p.synthetic ? `There is no outdoor path within ${p.meters} m. Check the area and coordinates of routing.outdoor, or add the missing paths.` : 'They have no entrance joined to an outdoor path. Add routing.sources.entrances, or turn on projectRules.syntheticEntrances.')
		}
	},
	'building-cut-off': {
		message: {
			'zh-CN': (p) => `${p.count} 栋建筑到不了全部或部分建筑（其余 ${p.connected} 栋互相走得通）。${p.limited.length ? `只能到一部分建筑，有出口接在一小段孤立的路上：${list(p.limited)}。` : ''}${p.cutOff.length ? `附近的路和主路网不相连：${list(p.cutOff)}。` : ''}${p.noPath.length ? `没有连到室外路，或离路太远：${list(p.noPath)}。` : ''}`,
			en: (p) => `${p.count} buildings have no route to some or all others (the remaining ${p.connected} connect).${p.limited.length ? ` They reach only some buildings, because a door leads to a short isolated path: ${list(p.limited)}.` : ''}${p.cutOff.length ? ` The path nearby does not join the main network: ${list(p.cutOff)}.` : ''}${p.noPath.length ? ` Not joined to an outdoor path, or too far from one: ${list(p.noPath)}.` : ''}`
		},
		fix: {
			'zh-CN': () => '补上缺少的路或入口。自己画的路要在路口共用坐标点，差一点也不算相连。校外或确实隔开的建筑可以不管。',
			en: () => 'Add the missing paths or entrances. Paths of your own must share a position where they meet; ends that nearly touch do not count. Ignore this for buildings that really are separate.'
		}
	},
	'route-sample-failed': {
		message: {
			'zh-CN': (p) => `抽查 ${p.sampled} 条路线，${p.count} 条没有得出可用的路线：${list(p.samples)}`,
			en: (p) => `${p.count} of ${p.sampled} sampled routes gave no usable route: ${list(p.samples)}`
		},
		fix: {
			'zh-CN': () => '两端都靠近主路网。可能是两栋楼接在同一个路点上（路线长 0 米），补上它们之间的路或各自的入口；也可能是附近有单向或关闭的线段。',
			en: () => 'Both ends are near the main paths. The two buildings may join at the same point (a route of 0 m): add the path between them or their own entrances. Otherwise look for one-way or closed segments nearby.'
		}
	},
	'missing-file': {
		message: {
			'zh-CN': (p) => `缺少文件 ${p.name}。`,
			en: (p) => `File ${p.name} is missing.`
		}
	},
	'library-data-in-site': {
		message: {
			'zh-CN': (p) => `网站构建产物里有 ${p.count} 个 umn-campus-map 自带的路线数据文件（共 ${p.size}）：${list(p.files, 9)}。这是库的已知问题，等库提供不含自带数据的入口后去掉。`,
			en: (p) => `The site build contains ${p.count} routing data files bundled with umn-campus-map (${p.size} in all): ${list(p.files, 9)}. A known library issue; it goes away once the library offers an entry without its data.`
		}
	}
} satisfies Record<string, Wording>;

export type IssueCode = keyof typeof WORDING;

export function issueText(issue: Issue, lang: Lang): { message: string; fix?: string } {
	const wording: Wording = WORDING[issue.code];
	const params = issue.params ?? {};
	return { message: wording.message[lang](params), fix: wording.fix?.[lang](params) };
}

export class IssueList {
	readonly items: Issue[] = [];
	add(issue: Issue): void {
		this.items.push(issue);
	}
	count(severity: Severity): number {
		return this.items.filter((i) => i.severity === severity && !i.autoFixed).length;
	}
	get hasErrors(): boolean {
		return this.count('error') > 0;
	}
}
