import type { IDataObject, INodeProperties } from 'n8n-workflow';

import {
	BUILTIN_DETECTORS,
	DEFAULT_KEY_FIELDS,
	keyFieldDetectors,
	keyFieldTypes,
	parseDictionary,
	parseKeyFields,
	type RegexDetector,
} from './detectors';
import type { PseudonymizeOptions, TokenMode } from './engine';
import { normalizeType } from './token';

/** Gemeinsame Parameter für "Pseudonymisieren" und die Chat-Model-Hülle. */
export const tokenModeProperty: INodeProperties = {
	displayName: 'Kürzel-Modus',
	name: 'tokenMode',
	type: 'options',
	options: [
		{
			name: 'Zufällig (pro Ausführung)',
			value: 'random',
			description: 'Neue Kürzel bei jeder Ausführung — nicht über Läufe verknüpfbar',
		},
		{
			name: 'Fest (HMAC)',
			value: 'hmac',
			description: 'Gleicher Wert = gleiches Kürzel, auch über Ausführungen hinweg (für Memory/Vektor-DB)',
		},
	],
	default: 'random',
};

export const detectionProperties: INodeProperties[] = [
	{
		displayName: 'Erkennung',
		name: 'detectors',
		type: 'multiOptions',
		options: BUILTIN_DETECTORS.map((d) => ({ name: d.label, value: d.id })),
		default: BUILTIN_DETECTORS.filter((d) => d.defaultOn).map((d) => d.id),
	},
	{
		displayName: 'Wörterbuch (Stammdaten)',
		name: 'dictionary',
		type: 'json',
		default: '',
		placeholder: '{ "FIRMA": ["Müller GmbH"], "PERSON": ["Hans Meier"] }',
		description:
			'Bekannte Namen, z.B. per Ausdruck aus dem ERP: Array von Strings, Array von {value,type} oder Objekt {TYP: [Werte]}',
	},
	{
		displayName: 'Standard-Typ für Wörterbuch',
		name: 'dictionaryDefaultType',
		type: 'string',
		default: 'BEGRIFF',
		description: 'Typ für Einträge ohne eigenen Typ (A-Z, 0-9)',
	},
	{
		displayName: 'Feldnamen-Regeln',
		name: 'keyFields',
		type: 'json',
		default: JSON.stringify(DEFAULT_KEY_FIELDS, null, 2),
		description:
			'Werte dieser Felder werden immer ersetzt: in Item-Feldern, Tool-Argumenten, JSON ("city": "…") und XML (<city>…</city>). Zahlen werden dabei zu Text. Leer = aus.',
	},
	{
		displayName: 'Eigene Muster',
		name: 'customPatterns',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true },
		default: {},
		placeholder: 'Muster hinzufügen',
		options: [
			{
				name: 'pattern',
				displayName: 'Muster',
				values: [
					{ displayName: 'Typ', name: 'type', type: 'string', default: '', placeholder: 'KUNDENNR' },
					{
						displayName: 'Regex',
						name: 'regex',
						type: 'string',
						default: '',
						placeholder: '\\b5\\d{4}\\b',
						description:
							'JavaScript-Regex ohne Slashes. Hat das Muster Capture-Gruppen, wird Gruppe 1 statt des ganzen Treffers ersetzt.',
					},
				],
			},
		],
	},
];

type GetParam = (name: string, itemIndex: number, fallback?: unknown) => unknown;

export function buildPseudonymizeOptions(getParam: GetParam, i: number, learnNames: boolean): PseudonymizeOptions {
	const enabled = new Set(getParam('detectors', i, []) as string[]);
	const detectors: RegexDetector[] = BUILTIN_DETECTORS.filter((d) => enabled.has(d.id));

	const custom = (getParam('customPatterns.pattern', i, []) as IDataObject[]) ?? [];
	for (const [n, p] of custom.entries()) {
		if (!p.regex) continue;
		const src = p.regex as string;
		detectors.push({
			id: `custom${n}`,
			type: normalizeType((p.type as string) || 'MUSTER'),
			label: 'Eigenes Muster',
			regex: new RegExp(src, 'g'),
			group: (new RegExp(`${src}|`).exec('')?.length ?? 1) > 1 ? 1 : 0,
			defaultOn: true,
		});
	}

	const keyFields = parseKeyFields(getParam('keyFields', i, '') as unknown);
	const normalizedKeyFields: Record<string, string[]> = {};
	for (const [type, keys] of Object.entries(keyFields)) normalizedKeyFields[normalizeType(type)] = keys;
	// Feldnamen-Regeln zuerst: sie sind präziser als die Textmuster
	detectors.unshift(...keyFieldDetectors(normalizedKeyFields));

	const dictionary = parseDictionary(
		getParam('dictionary', i, '') as unknown,
		(getParam('dictionaryDefaultType', i, 'BEGRIFF') as string) || 'BEGRIFF',
	).map((e) => ({ ...e, type: normalizeType(e.type) }));

	return { detectors, dictionary, learnNames, keyFields: keyFieldTypes(normalizedKeyFields) };
}

export function sessionDelimiters(options: IDataObject): { open: string; close: string } {
	return {
		open: (options.delimiterOpen as string) ?? '«',
		close: (options.delimiterClose as string) ?? '»',
	};
}

export type { TokenMode };
