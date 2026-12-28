import type { IDataObject } from 'n8n-workflow';

type Fn = (value: string) => string;

const SKIP_KEYS = new Set(['_pseudonymizer']);

/** Wendet fn rekursiv auf alle String-Werte an (Arrays + Objekte). */
export function mapStrings(value: unknown, fn: Fn): unknown {
	if (typeof value === 'string') return fn(value);
	if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn));
	if (value && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) out[k] = SKIP_KEYS.has(k) ? v : mapStrings(v, fn);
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
 * fields leer => alle String-Werte des Items.
 * Sonst nur die angegebenen Pfade (Punkt-Notation, z.B. "body.text").
 */
export function applyToItem(json: IDataObject, fields: string[], fn: Fn): IDataObject {
	if (!fields.length) return mapStrings(json, fn) as IDataObject;
	const copy = JSON.parse(JSON.stringify(json)) as IDataObject;
	for (const f of fields) {
		const v = getPath(copy, f);
		if (v !== undefined) setPath(copy, f, mapStrings(v, fn));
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
