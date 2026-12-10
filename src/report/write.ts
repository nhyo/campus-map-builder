// Report files: report.md for people (Chinese or English), report.json for programs.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, relative } from 'node:path';
import { issueText, type Issue, type IssueList, type Lang } from './issues.ts';

export interface ReportSection {
	title: Record<Lang, string>;
	/** Rows of a summary table: first row is the header. */
	table?: Record<Lang, string[]>[];
	notes?: Record<Lang, string>[];
}

export interface ReportInput {
	title: Record<Lang, string>;
	generatedAt: string;
	sections: ReportSection[];
	issues: IssueList;
	/** Paths in the report are shown relative to this folder. */
	baseDir: string;
}

const HEADINGS: Record<string, Record<Lang, string>> = {
	error: { 'zh-CN': '错误', en: 'Errors' },
	warning: { 'zh-CN': '警告', en: 'Warnings' },
	info: { 'zh-CN': '提示', en: 'Notes' },
	fixed: { 'zh-CN': '已自动修正', en: 'Fixed automatically' },
	none: { 'zh-CN': '无。', en: 'None.' },
	problem: { 'zh-CN': '问题', en: 'Problem' },
	fix: { 'zh-CN': '修复', en: 'Fix' },
	features: { 'zh-CN': '要素', en: 'features' },
	all: { 'zh-CN': '全部', en: 'all' },
	summary: { 'zh-CN': '结论', en: 'Result' },
	ok: { 'zh-CN': '没有错误。', en: 'No errors.' },
	failed: { 'zh-CN': '有错误，见下方。', en: 'There are errors, see below.' }
};

const MARK = { error: '✗', warning: '!', info: '·' } as const;

function where(issue: Issue, baseDir: string, lang: Lang): string {
	const parts: string[] = [];
	if (issue.layer) parts.push(issue.layer);
	if (issue.file) parts.push(issue.file.split(', ').map((f) => relative(baseDir, f) || f).join(', '));
	if (issue.features?.length) {
		const shown = issue.features
			.slice(0, 8)
			.map((f) => `#${f.index}${f.featureId !== undefined ? ` (${JSON.stringify(f.featureId)})` : ''}`)
			.join(', ');
		const more = issue.features.length > 8 ? ` … (${HEADINGS.all![lang]} ${issue.features.length})` : '';
		parts.push(`${HEADINGS.features![lang]} ${shown}${more}`);
	}
	return parts.join(' · ');
}

export function renderMarkdown(input: ReportInput, lang: Lang): string {
	const h = (key: string) => HEADINGS[key]![lang];
	const colon = lang === 'en' ? ': ' : '：';
	const lines: string[] = [`# ${input.title[lang]}`, '', `${input.generatedAt}`, ''];
	lines.push(`**${h('summary')}**${colon}${input.issues.hasErrors ? h('failed') : h('ok')}`, '');
	for (const section of input.sections) {
		lines.push(`## ${section.title[lang]}`, '');
		if (section.table?.length) {
			const [head, ...rows] = section.table.map((row) => row[lang]);
			lines.push(`| ${head!.join(' | ')} |`, `|${head!.map(() => '---').join('|')}|`);
			for (const row of rows) lines.push(`| ${row.join(' | ')} |`);
			lines.push('');
		}
		for (const note of section.notes ?? []) lines.push(`- ${note[lang]}`);
		if (section.notes?.length) lines.push('');
	}
	const groups: [string, Issue[]][] = [
		['error', input.issues.items.filter((i) => i.severity === 'error' && !i.autoFixed)],
		['warning', input.issues.items.filter((i) => i.severity === 'warning' && !i.autoFixed)],
		['fixed', input.issues.items.filter((i) => i.autoFixed)],
		['info', input.issues.items.filter((i) => i.severity === 'info' && !i.autoFixed)]
	];
	for (const [key, items] of groups) {
		lines.push(lang === 'en' ? `## ${h(key)} (${items.length})` : `## ${h(key)}（${items.length}）`, '');
		if (!items.length) {
			lines.push(h('none'), '');
			continue;
		}
		for (const issue of items) {
			const text = issueText(issue, lang);
			lines.push(`- ${MARK[issue.severity]} \`${issue.code}\` ${where(issue, input.baseDir, lang)}`);
			lines.push(`  - ${h('problem')}${colon}${text.message}`);
			if (text.fix && !issue.autoFixed) lines.push(`  - ${h('fix')}${colon}${text.fix}`);
		}
		lines.push('');
	}
	return lines.join('\n');
}

export function renderJson(input: ReportInput): unknown {
	return {
		generatedAt: input.generatedAt,
		ok: !input.issues.hasErrors,
		counts: {
			error: input.issues.count('error'),
			warning: input.issues.count('warning'),
			info: input.issues.count('info'),
			fixed: input.issues.items.filter((i) => i.autoFixed).length
		},
		issues: input.issues.items.map((issue) => ({
			...issue,
			file: issue.file && issue.file.split(', ').map((f) => relative(input.baseDir, f) || f).join(', '),
			message: issueText(issue, 'en').message,
			messageZh: issueText(issue, 'zh-CN').message
		}))
	};
}

export async function writeReport(dir: string, input: ReportInput, lang: Lang): Promise<{ markdown: string; json: string }> {
	const markdown = `${dir}/report.md`;
	const json = `${dir}/report.json`;
	await mkdir(dirname(markdown), { recursive: true });
	await writeFile(markdown, renderMarkdown(input, lang));
	await writeFile(json, `${JSON.stringify(renderJson(input), null, '\t')}\n`);
	return { markdown, json };
}
