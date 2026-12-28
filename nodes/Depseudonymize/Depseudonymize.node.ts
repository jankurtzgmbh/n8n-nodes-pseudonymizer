import {
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';

import { Session, restoreText, type MappingSnapshot, type TokenMode } from '../../lib/engine';
import { applyToItem, parseFieldList } from '../../lib/fields';
import type { Delimiters } from '../../lib/token';
import { deleteSession, getSession, vaultKey } from '../../lib/vault';

interface ItemMapping {
	mode: TokenMode;
	delimiters: Delimiters;
	entries: MappingSnapshot;
}

export class Depseudonymize implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Re-Identifizieren',
		name: 'depseudonymize',
		icon: 'file:Depseudonymize.svg',
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["mappingSource"] === "vault" ? "aus Arbeitsspeicher" : "aus Ausdruck"}}',
		description: 'Setzt in KI-Antworten die echten Werte für Kürzel wie «PERSON_K7Q2M» wieder ein',
		defaults: { name: 'Re-Identifizieren' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		properties: [
			{
				displayName: 'Felder',
				name: 'fields',
				type: 'string',
				default: '',
				placeholder: 'z.B. output, text',
				description: 'Kommagetrennte Feldpfade. Leer = alle Textwerte im Item.',
			},
			{
				displayName: 'Zuordnung aus',
				name: 'mappingSource',
				type: 'options',
				options: [
					{
						name: 'Arbeitsspeicher (gleiche Ausführung)',
						value: 'vault',
						description: 'Standard. Zuordnung wurde vom Pseudonymisieren-Node dieser Ausführung angelegt.',
					},
					{
						name: 'Ausdruck / Item-Feld',
						value: 'expression',
						description: 'Für Sub-Workflows, Wait-Nodes, Queue-Mode — braucht "Zuordnung im Item mitführen"',
					},
				],
				default: 'vault',
			},
			{
				displayName: 'Zuordnung',
				name: 'mappingJson',
				type: 'json',
				default: '={{ $(\'Pseudonymisieren\').item.json._pseudonymizer.mapping }}',
				displayOptions: { show: { mappingSource: ['expression'] } },
			},
			{
				displayName: 'Bei unbekannten Kürzeln',
				name: 'onUnknown',
				type: 'options',
				options: [
					{ name: 'Fehler (Ausführung stoppen)', value: 'error' },
					{ name: 'Warnen (in _pseudonymizer.unknown)', value: 'warn' },
					{ name: 'Ignorieren', value: 'ignore' },
				],
				default: 'error',
				description:
					'Unbekannte Kürzel deuten auf eine verfälschte oder erfundene Referenz der KI hin',
			},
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
					},
					{
						displayName: 'Zuordnung danach löschen',
						name: 'deleteAfter',
						type: 'boolean',
						default: true,
						description: 'Whether die Zuordnung nach diesem Node aus dem Arbeitsspeicher entfernt wird',
					},
				],
			},
		],
		usableAsTool: true,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];

		const source = this.getNodeParameter('mappingSource', 0) as 'vault' | 'expression';
		const onUnknown = this.getNodeParameter('onUnknown', 0) as 'error' | 'warn' | 'ignore';
		const options = this.getNodeParameter('options', 0, {}) as IDataObject;
		const scope = (options.scope as string) || 'default';
		const key = vaultKey(this.getExecutionId(), scope);

		let vaultSession: Session | undefined;
		if (source === 'vault') {
			vaultSession = getSession(key);
			if (!vaultSession) {
				throw new NodeOperationError(this.getNode(), 'Keine Zuordnung im Arbeitsspeicher gefunden', {
					description:
						'Der Pseudonymisieren-Node muss in derselben Ausführung (und mit gleichem Scope) gelaufen sein. Bei Sub-Workflows, Wait-Nodes, Einzel-Node-Tests oder nach Ablauf der Lebensdauer: "Zuordnung im Item mitführen" aktivieren und hier "Ausdruck / Item-Feld" wählen.',
				});
			}
		}

		for (let i = 0; i < items.length; i++) {
			try {
				let session = vaultSession;
				if (source === 'expression') {
					let raw = this.getNodeParameter('mappingJson', i) as unknown;
					if (typeof raw === 'string') raw = JSON.parse(raw);
					const m = raw as ItemMapping | undefined;
					if (!m?.entries) throw new Error('Zuordnung im Ausdruck fehlt oder hat das falsche Format');
					session = Session.fromSnapshot(m.entries, {
						mode: 'random', // Modus ist für das Zurückersetzen egal; kein Secret nötig
						delimiters: m.delimiters,
					});
				}

				let restored = 0;
				const unknown: string[] = [];
				const json = applyToItem(items[i].json, parseFieldList(this.getNodeParameter('fields', i, '') as string), (text) => {
					if (typeof text !== 'string') return text;
					const r = restoreText(text, session!);
					restored += r.restored;
					unknown.push(...r.unknown);
					return r.text;
				});

				if (unknown.length && onUnknown === 'error') {
					throw new Error(`Unbekannte Kürzel im KI-Output: ${[...new Set(unknown)].join(', ')}`);
				}

				const meta: IDataObject = { restored };
				if (unknown.length && onUnknown === 'warn') meta.unknown = [...new Set(unknown)];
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

		if (source === 'vault' && options.deleteAfter !== false) deleteSession(key);
		return [out];
	}
}
