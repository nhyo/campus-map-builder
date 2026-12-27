import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { compareDisplay, compareRoutes, compareRouting, graphOf, readRoutingFiles, sampleRouteCases, type RouteCase } from '../compare/compare.ts';
import { differenceCounts, renderComparison, type ComparisonResult, type ValidationSummary } from '../compare/report.ts';
import { locateDataset, validateDataset, type DatasetLocation } from '../validate/dataset.ts';
import { both } from '../text.ts';
import { EXIT, UsageError, print, type CommonOptions } from './common.ts';

async function validation(location: DatasetLocation): Promise<ValidationSummary> {
	const result = await validateDataset(location);
	const byCheck: Record<string, number> = {};
	for (const issue of result.issues.items) {
		const key = issue.code === 'route-validation' ? String(issue.params?.check) : issue.code;
		byCheck[key] = (byCheck[key] ?? 0) + Number(issue.params?.count ?? 1);
	}
	return { errors: result.issues.count('error'), warnings: result.issues.count('warning'), byCheck };
}

export async function runCompare(
	options: CommonOptions,
	args: string[],
	extra: { routes?: string; sample?: string; seed?: string; out?: string }
): Promise<number> {
	const [first, second] = args;
	if (!first || !second) throw new UsageError(both('compare 需要两个数据目录：compare <A> <B>', 'compare needs two data set folders: compare <A> <B>'));
	const [dirA, dirB] = [resolve(first), resolve(second)];
	for (const dir of [dirA, dirB]) if (!existsSync(dir)) throw new UsageError(both(`${dir} 不存在`, `${dir} does not exist`));
	const [la, lb] = [locateDataset(dirA), locateDataset(dirB)];
	const ra = la.routingDir ? readRoutingFiles(la.routingDir) : null;
	const rb = lb.routingDir ? readRoutingFiles(lb.routingDir) : null;

	let cases: RouteCase[] = [];
	if (extra.routes) cases = JSON.parse(readFileSync(resolve(extra.routes), 'utf8')) as RouteCase[];
	let routes: ComparisonResult['routes'] = [];
	if (ra && rb) {
		const [ga, gb] = [graphOf(ra), graphOf(rb)];
		const sample = Number(extra.sample ?? 0);
		if (sample > 0) cases = [...cases, ...sampleRouteCases(ga, gb, sample, Number(extra.seed ?? 1))];
		routes = await compareRoutes(ga, gb, cases);
	}
	const result: ComparisonResult = {
		a: dirA,
		b: dirB,
		generatedAt: new Date().toISOString(),
		display: compareDisplay(la, lb),
		routing: ra && rb ? compareRouting(ra, rb) : null,
		validation: { a: await validation(la), b: await validation(lb) },
		routes
	};
	const markdown = renderComparison(result, options.lang);
	if (extra.out) {
		const out = resolve(extra.out);
		await mkdir(out, { recursive: true });
		await writeFile(join(out, 'comparison.md'), `${markdown}\n`);
		await writeFile(join(out, 'comparison.json'), `${JSON.stringify(result, null, '\t')}\n`);
		print(options.lang === 'zh-CN' ? `比对报告：${join(out, 'comparison.md')}` : `Report: ${join(out, 'comparison.md')}`);
	}
	if (options.json) print(JSON.stringify(result, null, 2));
	else if (!extra.out) print(markdown);
	return differenceCounts(result).total ? EXIT.dataErrors : EXIT.ok;
}
