// JSON Schemas of the data format, as shipped in the installed umn-campus-map package
// (umn-campus-map/schemas/<name>.schema.json, draft 2020-12).

import { readFile } from 'node:fs/promises';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';

/** Every schema the package ships; `defs` only holds shared definitions. */
export const SCHEMA_NAMES = [
	'defs',
	'display-areas',
	'display-lines',
	'manifest',
	'nodes',
	'edges',
	'access-points',
	'vertical-connectors',
	'segment-attributes',
	'route-status',
	'outdoor-network',
	'buildings'
] as const;

export type SchemaName = (typeof SCHEMA_NAMES)[number];

/** Schemas that describe a whole file (all but `defs`). */
export type FileSchemaName = Exclude<SchemaName, 'defs'>;

interface SchemaDocument {
	$id: string;
	[key: string]: unknown;
}

/** Reads one schema from the installed package. */
export async function readLibrarySchema(name: SchemaName): Promise<SchemaDocument> {
	const url = new URL(import.meta.resolve(`umn-campus-map/schemas/${name}.schema.json`));
	const schema = JSON.parse(await readFile(url, 'utf8')) as SchemaDocument;
	if (typeof schema.$id !== 'string') throw new Error(`Schema ${name} has no $id`);
	return schema;
}

export interface SchemaValidators {
	/** The `$id` of each schema, by name. */
	ids: Record<SchemaName, string>;
	validator(name: FileSchemaName): ValidateFunction;
}

/**
 * Compiles every schema with the options the library's own tests use: strict mode,
 * except `strictTuples` (a position may carry an altitude after [lng, lat]).
 */
export async function createSchemaValidators(): Promise<SchemaValidators> {
	const ajv = new Ajv2020({ strict: true, strictTuples: false, allErrors: true, allowUnionTypes: true });
	const ids = {} as Record<SchemaName, string>;
	for (const name of SCHEMA_NAMES) {
		const schema = await readLibrarySchema(name);
		ajv.addSchema(schema);
		ids[name] = schema.$id;
	}
	const compiled = new Map<FileSchemaName, ValidateFunction>();
	for (const name of SCHEMA_NAMES) {
		if (name === 'defs') continue;
		const validate = ajv.getSchema(ids[name]);
		if (!validate) throw new Error(`Schema ${name} did not compile`);
		compiled.set(name, validate);
	}
	return {
		ids,
		validator(name) {
			const validate = compiled.get(name);
			if (!validate) throw new Error(`Unknown schema ${name}`);
			return validate;
		}
	};
}
