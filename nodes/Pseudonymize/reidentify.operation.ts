import { NodeOperationError, type IDataObject, type IExecuteFunctions, type INodeExecutionData } from 'n8n-workflow';

import { Session, restoreText, type MappingSnapshot, type TokenMode } from '../../lib/engine';
import { applyToItem, parseFieldList } from '../../lib/fields';
import type { Delimiters } from '../../lib/token';
import { deleteSession, getSession, vaultKey } from '../../lib/vault';

interface ItemMapping {
	mode: TokenMode;
	delimiters: Delimiters;
	entries: MappingSnapshot;
}

/** Puts the real values back in place of the tokens. */
export async function reidentifyItems(this: IExecuteFunctions): Promise<INodeExecutionData[]> {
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
			throw new NodeOperationError(this.getNode(), 'No mapping found in memory', {
				description:
					'The operation "Pseudonymize" must have run in the same execution and with the same scope. For sub-workflows, Wait nodes, tests of a single node or after the lifetime of the mapping: switch on "Include Mapping in Item" there and select "Expression / Item Field" here.',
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
				if (!m?.entries) {
					throw new NodeOperationError(this.getNode(), 'The mapping in the expression is missing or has the wrong format', { itemIndex: i });
				};
				session = Session.fromSnapshot(m.entries, {
					mode: 'random', // the mode does not matter for putting values back; no secret needed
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
				throw new NodeOperationError(this.getNode(), `Unknown tokens in the AI output: ${[...new Set(unknown)].join(', ')}`, {
					itemIndex: i,
				});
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
	return out;
}
