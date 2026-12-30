# n8n verification

n8n can verify community nodes, so that users find them in the nodes panel. This document says how the package stands against the [verification guidelines](https://docs.n8n.io/connect/create-nodes/build-your-node/reference/verification-guidelines). The package is [published on npm](https://www.npmjs.com/package/n8n-nodes-pseudonymizer). Nothing has been submitted to n8n yet.

## Exception from the organization rules

The user interface in the repositories of the organization is German. **This repository is the exception: the user interface is English**, because n8n accepts nodes with an English interface and English error messages only. German stays where it is data:

- recognition rules and example data
- token types (`FIRMA`, `TELEFON`, `ORT` …): they are part of the tokens and of the calculation of fixed tokens (HMAC), and users have them in dictionaries and field name rules. Other names would change stored tokens

## Status

| Guideline | Status |
|---|---|
| One regular node per package | Yes. The chat model wrapper is an AI sub-node and does not count |
| English only | Yes, see above for token types |
| No dependencies, no environment variables, no files | Yes |
| MIT license, public repository, documentation | Yes |
| Linter without errors | Yes |
| Published by a GitHub action with provenance | Yes, since 0.3.0, see [Release](release.md) |
| Integrates one third-party service, no logic node | Open, only n8n can decide: the package does not connect to a service |
| Chat model wrapper loads LangChain from the n8n installation | Open, only n8n can decide |

One warning of the linter stays on purpose: "Fields" is optional and at the top level. Moving it into the options would make saved workflows lose their field selection without a message.

## Run the check of n8n

```
npm run build
npx @n8n/scan-community-package .
```

This checks source and package with the rules n8n uses. CI runs it for every pull request. Provenance is checked for published packages only. The scanner is not a dependency of this repository, because its license is not on the list of allowed licenses.
