import {
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';

import { learnFromText, pseudonymizeField, pseudonymizeText, type TokenMode } from '../../lib/engine';
import { applyToItem, parseFieldList } from '../../lib/fields';
import { buildPseudonymizeOptions, detectionProperties, sessionDelimiters, tokenModeProperty } from '../../lib/params';
import { getOrCreateSession, vaultKey } from '../../lib/vault';

export class Pseudonymize implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Pseudonymisieren',
		name: 'pseudonymize',
		icon: 'file:Pseudonymize.svg',
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["tokenMode"] === "hmac" ? "feste Kürzel" : "zufällige Kürzel"}}',
		description: 'Ersetzt personenbezogene Daten durch Kürzel wie «PERSON_K7Q2M», bevor sie an eine KI gehen',
		defaults: { name: 'Pseudonymisieren' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'pseudonymizerSecretApi',
				required: true,
				displayOptions: { show: { tokenMode: ['hmac'] } },
			},
		],
		properties: [
			tokenModeProperty,
			{
				displayName: 'Felder',
				name: 'fields',
				type: 'string',
				default: '',
				placeholder: 'z.B. text, body.html, kunde.name',
				description: 'Kommagetrennte Feldpfade. Leer = alle Werte im Item.',
			},
			...detectionProperties,
			{
				displayName: 'Optionen',
				name: 'options',
				type: 'collection',
				placeholder: 'Option hinzufügen',
				default: {},
				options: [
					{
						displayName: 'Scope',
						name: 'scope',
						type: 'string',
						default: 'default',
						description: 'Getrennte Zuordnungen innerhalb einer Ausführung (z.B. pro Zweig)',
					},
					{
						displayName: 'Lebensdauer der Zuordnung (Minuten)',
						name: 'ttlMinutes',
						type: 'number',
						default: 60,
						typeOptions: { minValue: 1 },
					},
					{
						displayName: 'Namen aus Anrede nachziehen',
						name: 'learnNames',
						type: 'boolean',
						default: true,
						description:
							'Whether "Herr Müller" dazu führt, dass "Müller" auch an anderen Stellen ersetzt wird',
					},
					{
						displayName: 'Zuordnung im Item mitführen (Klartext!)',
						name: 'includeMapping',
						type: 'boolean',
						default: false,
						description:
							'Whether die Zuordnung unter _pseudonymizer.mapping ausgegeben wird — nötig für Sub-Workflows, Wait-Nodes oder Queue-Mode. Landet dann in den Execution-Logs.',
					},
					{
						displayName: 'Begrenzer links',
						name: 'delimiterOpen',
						type: 'string',
						default: '«',
					},
					{
						displayName: 'Begrenzer rechts',
						name: 'delimiterClose',
						type: 'string',
						default: '»',
					},
				],
			},
		],
		usableAsTool: true,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];

		const tokenMode = this.getNodeParameter('tokenMode', 0) as TokenMode;
		const options = this.getNodeParameter('options', 0, {}) as IDataObject;
		const scope = (options.scope as string) || 'default';
		const delimiters = sessionDelimiters(options);

		let secret: string | undefined;
		if (tokenMode === 'hmac') {
			const creds = await this.getCredentials('pseudonymizerSecretApi');
			secret = creds.secret as string;
		}

		const key = vaultKey(this.getExecutionId(), scope);
		let session;
		try {
			session = getOrCreateSession(key, { mode: tokenMode, secret, delimiters }, (options.ttlMinutes as number) ?? 60);
		} catch (e) {
			throw new NodeOperationError(this.getNode(), (e as Error).message);
		}

		const settingsFor = (i: number) => ({
			fields: parseFieldList(this.getNodeParameter('fields', i, '') as string),
			pseudoOpts: buildPseudonymizeOptions(
				(name, idx, fb) => this.getNodeParameter(name, idx, fb as never),
				i,
				options.learnNames !== false,
			),
		});

		// First pass over all items: a name recognised in the last item is then hidden in the first one as well.
		const settings: Array<ReturnType<typeof settingsFor> | undefined> = [];
		for (let i = 0; i < items.length; i++) {
			try {
				const { fields, pseudoOpts } = (settings[i] = settingsFor(i));
				applyToItem(items[i].json, fields, (value, key) => {
					if (!pseudonymizeField(key, value, session, pseudoOpts)) learnFromText(typeof value === 'string' ? value : '', session, pseudoOpts);
					return value;
				});
			} catch {
				settings[i] = undefined; // reported in the second pass, with the error handling of the node
			}
		}

		for (let i = 0; i < items.length; i++) {
			try {
				const { fields, pseudoOpts } = settings[i] ?? settingsFor(i);

				const stats: Record<string, number> = {};
				let total = 0;
				const json = applyToItem(items[i].json, fields, (value, key) => {
					const field = pseudonymizeField(key, value, session, pseudoOpts);
					if (!field && typeof value !== 'string') return value;
					const r = field ?? pseudonymizeText(String(value), session, pseudoOpts);
					total += r.replacements;
					for (const [t, c] of Object.entries(r.byType)) stats[t] = (stats[t] ?? 0) + c;
					return r.text;
				});

				const meta: IDataObject = { scope, mode: tokenMode, replacements: total, byType: stats };
				if (options.includeMapping) {
					meta.mapping = { mode: tokenMode, delimiters, entries: session.toJSON() } as unknown as IDataObject;
				}
				json._pseudonymizer = meta;

				out.push({ json, pairedItem: { item: i } });
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}

		return [out];
	}
}
