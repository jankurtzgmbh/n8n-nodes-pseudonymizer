import {
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type INodeType,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
	type SupplyData,
} from 'n8n-workflow';

import { wrapChatModel } from '../../lib/chatWrapper';
import type { TokenMode } from '../../lib/engine';
import { buildPseudonymizeOptions, detectionProperties, sessionDelimiters, tokenModeProperty } from '../../lib/params';
import { getOrCreateSession, vaultKey } from '../../lib/vault';

export class PseudonymizerChatModel implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Pseudonymizer (Chat Model)',
		name: 'pseudonymizerChatModel',
		icon: 'file:PseudonymizerChatModel.svg',
		group: ['transform'],
		version: 1,
		description:
			'Hülle um ein Chat-Modell: Das Modell sieht nur Kürzel, Tools und Antworten bekommen wieder Klartext',
		defaults: { name: 'Pseudonymizer' },
		codex: {
			categories: ['AI'],
			subcategories: { AI: ['Language Models', 'Root Nodes'] },
			resources: {},
		},
		inputs: [
			{
				displayName: 'Chat Model',
				type: NodeConnectionTypes.AiLanguageModel,
				required: true,
				maxConnections: 1,
			},
		],
		outputs: [NodeConnectionTypes.AiLanguageModel],
		outputNames: ['Model'],
		credentials: [
			{
				name: 'pseudonymizerSecretApi',
				required: true,
				displayOptions: { show: { tokenMode: ['hmac'] } },
			},
		],
		properties: [
			{
				displayName:
					'Zwischen AI-Node und Chat-Modell hängen. Prompts, Verlauf und Tool-Ergebnisse gehen pseudonymisiert ans Modell; Tool-Argumente und Antworten kommen mit Klartext zurück.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
			tokenModeProperty,
			...detectionProperties,
			{
				displayName: 'Optionen',
				name: 'options',
				type: 'collection',
				placeholder: 'Option hinzufügen',
				default: {},
				options: [
					{
						displayName: 'Bei unbekannten Kürzeln',
						name: 'onUnknown',
						type: 'options',
						options: [
							{ name: 'Warnen (Log), unverändert lassen', value: 'warn' },
							{ name: 'Fehler (Ausführung stoppen)', value: 'error' },
						],
						default: 'warn',
					},
					{
						displayName: 'Hinweis an System-Prompt anhängen',
						name: 'addHint',
						type: 'boolean',
						default: true,
						description: 'Whether das Modell erklärt bekommt, Kürzel unverändert zu übernehmen',
					},
					{
						displayName: 'Namen aus Anrede nachziehen',
						name: 'learnNames',
						type: 'boolean',
						default: true,
						description: 'Whether "Herr Müller" dazu führt, dass "Müller" auch an anderen Stellen ersetzt wird',
					},
					{
						displayName: 'Scope',
						name: 'scope',
						type: 'string',
						default: 'default',
						description:
							'Gleicher Scope wie im Pseudonymisieren-Node = gemeinsame Zuordnung (Kürzel aus dem Hauptfluss werden erkannt und aufgelöst)',
					},
					{
						displayName: 'Lebensdauer der Zuordnung (Minuten)',
						name: 'ttlMinutes',
						type: 'number',
						default: 60,
						typeOptions: { minValue: 1 },
					},
					{ displayName: 'Begrenzer links', name: 'delimiterOpen', type: 'string', default: '«' },
					{ displayName: 'Begrenzer rechts', name: 'delimiterClose', type: 'string', default: '»' },
				],
			},
		],
	};

	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		const inner = (await this.getInputConnectionData(NodeConnectionTypes.AiLanguageModel, itemIndex)) as unknown;
		const model = Array.isArray(inner) ? inner[0] : inner;
		if (!model || typeof model !== 'object') {
			throw new NodeOperationError(this.getNode(), 'Kein Chat-Modell angeschlossen');
		}

		const tokenMode = this.getNodeParameter('tokenMode', itemIndex) as TokenMode;
		const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
		const scope = (options.scope as string) || 'default';
		const ttl = (options.ttlMinutes as number) ?? 60;
		const delimiters = sessionDelimiters(options);

		let secret: string | undefined;
		if (tokenMode === 'hmac') {
			const creds = await this.getCredentials('pseudonymizerSecretApi');
			secret = creds.secret as string;
		}

		let pseudonymize;
		try {
			pseudonymize = buildPseudonymizeOptions(
				(name, idx, fb) => this.getNodeParameter(name, idx, fb as never),
				itemIndex,
				options.learnNames !== false,
			);
		} catch (e) {
			throw new NodeOperationError(this.getNode(), (e as Error).message, { itemIndex });
		}

		const key = vaultKey(this.getExecutionId(), scope);
		const node = this.getNode();
		const logger = this.logger;

		try {
			const wrapped = wrapChatModel(model as object, {
				// pro Modell-Aufruf holen: verlängert die Lebensdauer, teilt die Zuordnung
				// mit Pseudonymisieren/Re-Identifizieren derselben Ausführung
				getSession: () => {
					try {
						return getOrCreateSession(key, { mode: tokenMode, secret, delimiters }, ttl);
					} catch (e) {
						throw new NodeOperationError(node, (e as Error).message);
					}
				},
				pseudonymize,
				addHint: options.addHint !== false,
				onUnknown: (options.onUnknown as 'warn' | 'error') ?? 'warn',
				warn: (msg) => logger.warn(msg),
			});
			return { response: wrapped };
		} catch (e) {
			throw new NodeOperationError(this.getNode(), (e as Error).message, { itemIndex });
		}
	}
}
