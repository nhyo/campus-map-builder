// The comparison report: Markdown in Chinese or English, and the same data as JSON.

import type { Lang } from '../report/issues.ts';
import type { DisplayLayerComparison, RouteComparison, RoutingComparison } from './compare.ts';

export interface ValidationSummary {
	errors: number;
	warnings: number;
	/** check → count, errors and warnings together. */
	byCheck: Record<string, number>;
}

export interface ComparisonResult {
	a: string;
	b: string;
	generatedAt: string;
	display: DisplayLayerComparison[];
	routing: RoutingComparison | null;
	validation: { a: ValidationSummary; b: ValidationSummary } | null;
	routes: RouteComparison[];
}

/** Number of differences of each part, for the summary and the exit code. */
export function differenceCounts(result: ComparisonResult) {
	const display = result.display.reduce((n, l) => n + l.changed + l.onlyA.length + l.onlyB.length + (l.countA !== l.countB ? 1 : 0), 0);
	const routing = result.routing
		? result.routing.files.reduce((n, f) => n + f.changed + f.onlyA.length + f.onlyB.length, 0) + result.routing.manifest.length
		: 0;
	const routes = result.routes.filter((r) => !r.same).length;
	return { display, routing, routes, total: display + routing + routes };
}

const T = {
	title: { 'zh-CN': '数据集比对报告', en: 'Data set comparison' },
	a: { 'zh-CN': 'A（被比较的数据集）', en: 'A (the data set checked)' },
	b: { 'zh-CN': 'B（参照）', en: 'B (reference)' },
	summary: { 'zh-CN': '结论', en: 'Summary' },
	display: { 'zh-CN': '显示数据', en: 'Display data' },
	routing: { 'zh-CN': '路线数据', en: 'Routing data' },
	routes: { 'zh-CN': '路线规划比对', en: 'Planned routes' },
	validation: { 'zh-CN': 'Schema 和 validateRouteData', en: 'Schemas and validateRouteData' },
	counts: { 'zh-CN': '数量', en: 'Counts' },
	files: { 'zh-CN': '逐条记录', en: 'Record by record' },
	manifest: { 'zh-CN': 'manifest 字段', en: 'Manifest fields' },
	none: { 'zh-CN': '无差异。', en: 'No differences.' },
	same: { 'zh-CN': '相同', en: 'same' },
	differs: { 'zh-CN': '不同', en: 'differs' }
} as const;

export function renderComparison(result: ComparisonResult, lang: Lang): string {
	const t = (key: keyof typeof T) => T[key][lang];
	const zh = lang === 'zh-CN';
	const n = differenceCounts(result);
	const lines: string[] = [`# ${t('title')}`, '', result.generatedAt, '', `- ${t('a')}: \`${result.a}\``, `- ${t('b')}: \`${result.b}\``, ''];
	lines.push(`## ${t('summary')}`, '');
	lines.push(
		zh
			? `显示数据差异 ${n.display} 处，路线数据差异 ${n.routing} 处，路线规划结果不同 ${n.routes} 条（共 ${result.routes.length} 条）。`
			: `${n.display} display differences, ${n.routing} routing differences, ${n.routes} of ${result.routes.length} planned routes differ.`,
		''
	);

	lines.push(`## ${t('display')}`, '');
	lines.push(zh ? '| 图层 | A | B | 配对依据 | 相同 | 不同 | 只在 A | 只在 B |' : '| Layer | A | B | Matched by | Same | Different | Only in A | Only in B |', '|---|---|---|---|---|---|---|---|');
	for (const l of result.display) lines.push(`| ${l.layer} | ${l.countA} | ${l.countB} | ${l.key} | ${l.identical} | ${l.changed} | ${l.onlyA.length} | ${l.onlyB.length} |`);
	lines.push('');
	for (const l of result.display) {
		if (!l.fields.length && !l.onlyA.length && !l.onlyB.length) continue;
		lines.push(`### ${l.layer}`, '');
		for (const f of l.fields) lines.push(`- \`${f.field}\`: ${f.count}${zh ? ' 个要素' : ' features'} — ${f.example.id}: A ${f.example.a} / B ${f.example.b}`);
		if (l.onlyA.length) lines.push(`- ${zh ? '只在 A' : 'Only in A'}: ${l.onlyA.slice(0, 20).join(', ')}${l.onlyA.length > 20 ? ' …' : ''}`);
		if (l.onlyB.length) lines.push(`- ${zh ? '只在 B' : 'Only in B'}: ${l.onlyB.slice(0, 20).join(', ')}${l.onlyB.length > 20 ? ' …' : ''}`);
		lines.push('');
	}

	if (result.routing) {
		const r = result.routing;
		lines.push(`## ${t('routing')}`, '', `### ${t('counts')}`, '');
		lines.push(zh ? '| 分组 | 类型 | A | B |' : '| Group | Kind | A | B |', '|---|---|---|---|');
		for (const c of r.counts) lines.push(`| ${c.group} | ${c.kind} | ${c.a} | ${c.b}${c.a === c.b ? '' : ' ⚠'} |`);
		lines.push('', `### ${t('files')}`, '');
		lines.push(zh ? '| 文件 | A | B | 相同 | 不同 | 只在 A | 只在 B |' : '| File | A | B | Same | Different | Only in A | Only in B |', '|---|---|---|---|---|---|---|');
		for (const f of r.files) lines.push(`| ${f.file} | ${f.countA} | ${f.countB} | ${f.identical} | ${f.changed} | ${f.onlyA.length} | ${f.onlyB.length} |`);
		lines.push('');
		for (const f of r.files) {
			if (!f.fields.length && !f.onlyA.length && !f.onlyB.length) continue;
			lines.push(`#### ${f.file}`, '');
			for (const d of f.fields) lines.push(`- \`${d.field}\`: ${d.count} — ${d.example.id}: A ${d.example.a} / B ${d.example.b}`);
			if (f.onlyA.length) lines.push(`- ${zh ? '只在 A' : 'Only in A'} (${f.onlyA.length}): ${f.onlyA.slice(0, 10).join(', ')}${f.onlyA.length > 10 ? ' …' : ''}`);
			if (f.onlyB.length) lines.push(`- ${zh ? '只在 B' : 'Only in B'} (${f.onlyB.length}): ${f.onlyB.slice(0, 10).join(', ')}${f.onlyB.length > 10 ? ' …' : ''}`);
			lines.push('');
		}
		lines.push(`### ${t('manifest')}`, '');
		if (!r.manifest.length) lines.push(t('none'));
		for (const d of r.manifest) lines.push(`- \`${d.field}\`: A ${d.example.a} / B ${d.example.b}`);
		lines.push('');
	}

	if (result.validation) {
		lines.push(`## ${t('validation')}`, '');
		for (const side of ['a', 'b'] as const) {
			const v = result.validation[side];
			const checks = Object.entries(v.byCheck).map(([c, k]) => `${c} ×${k}`).join(', ');
			lines.push(`- ${side.toUpperCase()}: ${zh ? `错误 ${v.errors}，警告 ${v.warnings}` : `${v.errors} errors, ${v.warnings} warnings`}${checks ? ` (${checks})` : ''}`);
		}
		lines.push('');
	}

	if (result.routes.length) {
		lines.push(`## ${t('routes')}`, '');
		lines.push(zh ? '| 路线 | A | B | 结果 |' : '| Route | A | B | Result |', '|---|---|---|---|');
		const cell = (s: RouteComparison['a']) => (s.status === 'success' ? `${s.strategy}, ${s.distanceMeters} m, ${s.legModes.join('+')}${s.valid ? '' : ' (invalid)'}` : `${s.status} ${s.why?.join(', ') ?? ''}`);
		for (const r of result.routes) lines.push(`| ${r.case.name} | ${cell(r.a)} | ${cell(r.b)} | ${r.same ? t('same') : `${t('differs')}: ${r.differences.join(', ')}`} |`);
		lines.push('');
	}
	return lines.join('\n');
}
