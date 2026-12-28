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

/** Parameters shared by the node "Pseudonymizer" and the chat model wrapper. */
export const tokenModeProperty: INodeProperties = {
	displayName: 'Token Mode',
	name: 'tokenMode',
	type: 'options',
	options: [
		{
			name: 'Random (per Execution)',
			value: 'random',
			description: 'New tokens in every execution, so that several runs cannot be linked',
		},
		{
			name: 'Fixed (HMAC)',
			value: 'hmac',
			description: 'Same value gives the same token, also across executions (for memory and vector databases)',
		},
	],
	default: 'random',
};

export const detectionProperties: INodeProperties[] = [
	{
		displayName: 'Recognition',
		name: 'detectors',
		type: 'multiOptions',
		options: BUILTIN_DETECTORS.map((d) => ({ name: d.label, value: d.id })),
		default: BUILTIN_DETECTORS.filter((d) => d.defaultOn).map((d) => d.id),
		description: 'What to recognise in texts. The rules are made for German data.',
	},
	{
		displayName: 'Dictionary (Master Data)',
		name: 'dictionary',
		type: 'json',
		default: '',
		placeholder: '{ "FIRMA": ["Müller GmbH"], "PERSON": ["Hans Meier"] }',
		description:
			'Known names, for example from an ERP system by expression: array of strings, array of {value,type} or object {TYPE: [values]}',
	},
	{
		displayName: 'Default Type for Dictionary',
		name: 'dictionaryDefaultType',
		type: 'string',
		default: 'BEGRIFF',
		description: 'Type of entries without a type of their own (A-Z, 0-9)',
	},
	{
		displayName: 'Field Name Rules',
		name: 'keyFields',
		type: 'json',
		default: JSON.stringify(DEFAULT_KEY_FIELDS, null, 2),
		description:
			'Values of these fields are always replaced: in item fields, tool arguments, JSON ("city": "…") and XML (<city>…</city>). Numbers become text. Leave empty to switch the rules off.',
	},
	{
		displayName: 'Own Patterns',
		name: 'customPatterns',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true },
		default: {},
		placeholder: 'Add Pattern',
		options: [
			{
				name: 'pattern',
				displayName: 'Pattern',
				values: [
					{
						displayName: 'Type',
						name: 'type',
						type: 'string',
						default: '',
						placeholder: 'KUNDENNR',
						description: 'Type shown in the token (A-Z, 0-9)',
					},
					{
						displayName: 'Regex',
						name: 'regex',
						type: 'string',
						default: '',
						placeholder: '\\b5\\d{4}\\b',
						description:
							'JavaScript regular expression without slashes. If it has capture groups, group 1 is replaced instead of the whole match.',
					},
				],
			},
		],
	},
];

/** Settings that the node "Pseudonymizer" and the chat model wrapper have in their options. */
export const delimiterOptions: INodeProperties[] = [
	{ displayName: 'Delimiter Left', name: 'delimiterOpen', type: 'string', default: '«', description: 'Text before each token' },
	{ displayName: 'Delimiter Right', name: 'delimiterClose', type: 'string', default: '»', description: 'Text after each token' },
];

export const followUpNamesOption: INodeProperties = {
	displayName: 'Follow Up Names',
	name: 'learnNames',
	type: 'boolean',
	default: true,
	description: 'Whether "Herr Müller" also makes the node replace "Müller" in other places',
};

export const mappingLifetimeOption: INodeProperties = {
	displayName: 'Mapping Lifetime (Minutes)',
	name: 'ttlMinutes',
	type: 'number',
	default: 60,
	typeOptions: { minValue: 1 },
	description: 'How long the mapping is kept in memory after its last use',
};

/** Limits properties to one operation of the node. */
export function forOperation(operation: string, properties: INodeProperties[]): INodeProperties[] {
	return properties.map((p) => ({ ...p, displayOptions: { show: { ...p.displayOptions?.show, operation: [operation] } } }));
}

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
			label: 'Own Pattern',
			regex: new RegExp(src, 'g'),
			group: (new RegExp(`${src}|`).exec('')?.length ?? 1) > 1 ? 1 : 0,
			defaultOn: true,
		});
	}

	const keyFields = parseKeyFields(getParam('keyFields', i, '') as unknown);
	const normalizedKeyFields: Record<string, string[]> = {};
	for (const [type, keys] of Object.entries(keyFields)) normalizedKeyFields[normalizeType(type)] = keys;
	// field name rules first: they are more precise than the text patterns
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
