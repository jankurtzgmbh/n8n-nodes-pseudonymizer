import type { Icon, ICredentialType, INodeProperties } from 'n8n-workflow';

export class PseudonymizerSecretApi implements ICredentialType {
	name = 'pseudonymizerSecretApi';
	displayName = 'Pseudonymizer Secret API';
	icon: Icon = {
		light: 'file:../nodes/Pseudonymize/Pseudonymize.svg',
		dark: 'file:../nodes/Pseudonymize/Pseudonymize.dark.svg',
	};
	documentationUrl = 'https://github.com/jankurtzgmbh/n8n-nodes-pseudonymizer';
	properties: INodeProperties[] = [
		{
			displayName: 'HMAC Secret',
			name: 'secret',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'Secret key for fixed tokens (at least 16 characters, for example from `openssl rand -base64 32`). Whoever knows it can find the value behind a token by trying known values.',
		},
	];
}
