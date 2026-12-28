import {
	NodeConnectionTypes,
	NodeOperationError,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';

import { pseudonymizerSecretTest } from '../../lib/credentialTest';
import {
	delimiterOptions,
	detectionProperties,
	followUpNamesOption,
	forOperation,
	mappingLifetimeOption,
	tokenModeProperty,
} from '../../lib/params';
import { pseudonymizeItems } from './pseudonymize.operation';
import { reidentifyItems } from './reidentify.operation';

/**
 * The internal name and the default operation are those of the former node "Pseudonymisieren",
 * so that its saved workflows keep working. Changing either of them breaks them.
 */
export class Pseudonymize implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Pseudonymizer',
		name: 'pseudonymize',
		icon: { light: 'file:Pseudonymize.svg', dark: 'file:Pseudonymize.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{ $parameter["operation"] === "reidentify" ? "re-identify" : "pseudonymize" }}',
		description: 'Replace personal data with tokens before it goes to an AI model, and put it back afterwards',
		defaults: { name: 'Pseudonymizer' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'pseudonymizerSecretApi',
				required: true,
				testedBy: 'pseudonymizerSecretTest',
				displayOptions: { show: { operation: ['pseudonymize'], tokenMode: ['hmac'] } },
			},
		],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Pseudonymize',
						value: 'pseudonymize',
						description: 'Replace personal data with tokens such as «PERSON_K7Q2M»',
						action: 'Pseudonymize personal data',
					},
					{
						name: 'Re-Identify',
						value: 'reidentify',
						description: 'Put the real values back in place of the tokens',
						action: 'Re identify tokens',
					},
				],
				default: 'pseudonymize',
			},
			...forOperation('pseudonymize', [tokenModeProperty]),
			{
				displayName: 'Fields',
				name: 'fields',
				type: 'string',
				default: '',
				placeholder: 'e.g. text, body.html, customer.name',
				description: 'Comma-separated field paths. Leave empty for all values of the item.',
			},

			// Pseudonymize
			...forOperation('pseudonymize', detectionProperties),
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				displayOptions: { show: { operation: ['pseudonymize'] } },
				options: [
					...delimiterOptions,
					followUpNamesOption,
					{
						displayName: 'Include Mapping in Item (Plain Text!)',
						name: 'includeMapping',
						type: 'boolean',
						default: false,
						description:
							'Whether to output the mapping in _pseudonymizer.mapping. Needed for sub-workflows, Wait nodes or queue mode. The plain text is then part of the execution logs.',
					},
					mappingLifetimeOption,
					{
						displayName: 'Scope',
						name: 'scope',
						type: 'string',
						default: 'default',
						description: 'Keeps mappings apart within one execution, for example one per branch',
					},
				],
			},

			// Re-Identify
			{
				displayName: 'Mapping From',
				name: 'mappingSource',
				type: 'options',
				required: true,
				options: [
					{
						name: 'Memory (Same Execution)',
						value: 'vault',
						description: 'Use the mapping that the operation "Pseudonymize" created in this execution',
					},
					{
						name: 'Expression / Item Field',
						value: 'expression',
						description: 'For sub-workflows, Wait nodes and queue mode. Needs the option "Include Mapping in Item".',
					},
				],
				default: 'vault',
				displayOptions: { show: { operation: ['reidentify'] } },
			},
			{
				displayName: 'Mapping',
				name: 'mappingJson',
				type: 'json',
				required: true,
				default: "={{ $('Pseudonymizer').item.json._pseudonymizer.mapping }}",
				description: 'Mapping from the output of the node that pseudonymized the data. Adjust the node name if needed.',
				displayOptions: { show: { operation: ['reidentify'], mappingSource: ['expression'] } },
			},
			{
				displayName: 'On Unknown Tokens',
				name: 'onUnknown',
				type: 'options',
				required: true,
				options: [
					{ name: 'Error (Stop Execution)', value: 'error' },
					{ name: 'Ignore', value: 'ignore' },
					{ name: 'Warn (in _pseudonymizer.unknown)', value: 'warn' },
				],
				default: 'error',
				description: 'Unknown tokens are a sign that the AI model damaged or invented a reference',
				displayOptions: { show: { operation: ['reidentify'] } },
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				displayOptions: { show: { operation: ['reidentify'] } },
				options: [
					{
						displayName: 'Delete Mapping Afterwards',
						name: 'deleteAfter',
						type: 'boolean',
						default: true,
						description: 'Whether to remove the mapping from memory after this node',
					},
					{
						displayName: 'Scope',
						name: 'scope',
						type: 'string',
						default: 'default',
						description: 'Same scope as in the operation "Pseudonymize"',
					},
				],
			},
		],
		usableAsTool: true,
	};

	methods = { credentialTest: { pseudonymizerSecretTest } };

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const operation = this.getNodeParameter('operation', 0) as string;
		switch (operation) {
			case 'pseudonymize':
				return [await pseudonymizeItems.call(this)];
			case 'reidentify':
				return [await reidentifyItems.call(this)];
			default:
				// never pass items on unchanged: they could hold plain text
				throw new NodeOperationError(this.getNode(), `Unknown operation: "${operation}"`);
		}
	}
}
