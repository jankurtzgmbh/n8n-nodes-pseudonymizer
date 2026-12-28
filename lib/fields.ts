import type { IDataObject } from 'n8n-workflow';

/** Gets every text and number with the name of the field it is in, returns what to put there. */
export type ValueFn = (value: string | number, key?: string) => unknown;

const SKIP_KEYS = new Set(['_pseudonymizer']);

/** Applies fn to all values, recursively. Entries of a list count as values of the field that holds the list. */
export function mapValues(value: unknown, fn: ValueFn, key?: string): unknown {
	if (typeof value === 'string' || typeof value === 'number') return fn(value, key);
	if (Array.isArray(value)) return value.map((v) => mapValues(v, fn, key));
	if (value && typeof value === 'object' && !(value instanceof Date)) {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) out[k] = SKIP_KEYS.has(k) ? v : mapValues(v, fn, k);
		return out;
	}
	return value;
}

function getPath(obj: IDataObject, path: string): unknown {
	return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as IDataObject)[k] : undefined), obj);
}

function setPath(obj: IDataObject, path: string, value: unknown): void {
	const keys = path.split('.');
	let o: IDataObject = obj;
	for (const k of keys.slice(0, -1)) {
		if (!o[k] || typeof o[k] !== 'object') o[k] = {};
		o = o[k] as IDataObject;
	}
	o[keys[keys.length - 1]] = value as IDataObject[string];
}

/**
 * No fields: all values of the item.
 * Otherwise only the given paths (dot notation, for example "body.text").
 */
export function applyToItem(json: IDataObject, fields: string[], fn: ValueFn): IDataObject {
	if (!fields.length) return mapValues(json, fn) as IDataObject;
	const copy = JSON.parse(JSON.stringify(json)) as IDataObject;
	for (const f of fields) {
		const v = getPath(copy, f);
		if (v !== undefined) setPath(copy, f, mapValues(v, fn, f.split('.').pop()));
	}
	return copy;
}

export function parseFieldList(raw: string): string[] {
	return raw
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
}

export { getPath, setPath };
