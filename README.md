# n8n-nodes-pseudonymizer

n8n nodes that replace personal data with tokens before it goes to an AI model, and put it back afterwards.

> **Recognition is never complete.** Some plain text can still reach the model, see [Limits of recognition](#limits-of-recognition). Check it with your own kind of data, using invented values, before you use it for real.

| Node | Kind | Purpose |
|---|---|---|
| **Pseudonymizer**, operation **Pseudonymize** | Main flow | Replaces item data before an AI step |
| **Pseudonymizer**, operation **Re-Identify** | Main flow | Resolves the tokens in AI answers |
| **Pseudonymizer Chat Model** | Sub-node (wrapper) | Sits between AI node and model, so history and tool results are covered as well |

```
Main flow:  [data] → Pseudonymizer (Pseudonymize) → [AI node] → Pseudonymizer (Re-Identify) → [next]

Wrapper:    AI Agent ──Chat Model── Pseudonymizer Chat Model ──Chat Model── OpenAI/Anthropic/…
               └──Tools── ERP, mail, …
```

`Frau Sabine Brenner, s.brenner@gartenlust.example, DE89 3704 …` becomes `Frau «PERSON_UNCU5», «EMAIL_2NGLZ», «IBAN_FW88R»`. The user interface is English. The recognition rules and the token types (`FIRMA`, `TELEFON`, …) are made for German data.

Updating from version 0.2? See [Update to version 0.3](#update-to-version-03).

## Install

In a self-hosted n8n, open **Settings → Community nodes → Install** and enter `n8n-nodes-pseudonymizer`. n8n has not verified the package, so it is not available in n8n Cloud.

## Wrapper: Pseudonymizer Chat Model

Connect it to the "Chat Model" input instead of the model, and connect the real model to the wrapper. It works with every node that has this input (AI Agent, Basic LLM Chain, Text Classifier, Information Extractor …).

One agent run:

1. System prompt, question and history go to the model **pseudonymised**, with a hint to keep the tokens unchanged (can be switched off).
2. If the model calls a tool, for example `kunde_suchen(«FIRMA_RMJZV»)`, the wrapper **puts the real values into the arguments** before the agent runs the tool.
3. What the tool returns goes to the model pseudonymised again with the next call.
4. The final answer reaches the agent in plain text.

**How to check:** the log of the model node (for example "OpenAI Chat Model") shows exactly what went to the provider.

**How it works:** the wrapper is derived from the real model with `Object.create()` and overrides only `generate()`. The checks of n8n and LangChain stay valid, callbacks and credentials are inherited, `bindTools` and `withStructuredOutput` work. The node does not bring its own `@langchain/core`; where classes are needed it loads them from the n8n installation. Tested with `@langchain/core` 1.2.8 (n8n 2.49.5).

**Limits:**

- No token streaming: the answer arrives in one piece, because tokens could otherwise be torn apart between chunks.
- In random mode the same customer gets a new token **per execution**. This does no harm to a chat memory, because the history is replaced again each time.
- The wrapper node shows no input or output data in the editor; the log is at the model node.

**Together with the main flow node:** with the same scope, both nodes share one mapping. The wrapper resolves tokens of "Pseudonymize" in tool calls, and "Re-Identify" resolves tokens of the wrapper.

## Token format

`«TYPE_XXXXX»`: type and 5 characters of `23456789ABCDEFGHJKLMNPQRSTUVWXYZ` (no 0/O/1/I, upper case only, so that models make fewer copying mistakes; about 33.5 million combinations per type). Within one execution the same value always gets the same token, also across items.

| Mode | Behaviour | Use |
|---|---|---|
| **Random** (default) | New tokens in every execution | Normal case; the provider cannot link several runs |
| **Fixed (HMAC)** | Same value and same secret give the same token | Memory, vector databases, flows over several executions; needs the credential "Pseudonymizer Secret" |

## Recognition

| Rule | Type | Note |
|---|---|---|
| Dictionary | any (for example `FIRMA`, `PERSON`) | Master data passed in by expression; the most reliable rule |
| E-mail address | `EMAIL` | Case-insensitive, also with umlauts |
| IBAN | `IBAN` | With checksum |
| VAT ID | `USTID` | DE, AT, CH, NL, FR, IT, BE, ES |
| Credit card | `KARTE` | Luhn check |
| German tax ID | `STEUERID` | With check digit |
| Phone number | `TELEFON` | National and international, 7 to 15 digits, also `(030) …` and `+49 (30) …` |
| Street and number | `ADRESSE` | Endings such as -straße, -weg, -gasse, -platz, also as a word of its own ("Stuttgarter Straße 12") |
| Postcode and town | `ORT` | Also "Kirchberg an der Murr" |
| Salutation and name | `PERSON` | Herr/Frau/Dr./Prof. and 1 to 3 names, with titles, initials and particles ("Frau von Stein") |
| Name below the closing phrase | `PERSON` | "Mit freundlichen Grüßen", "Viele Grüße", "MfG" … and a line with 1 to 3 names |
| **Field name rules** | per field | Values of known fields are always replaced: item fields, tool arguments, JSON `"city": "…"` (also escaped, and numbers) and XML `<city>…</city>`. The list can be changed; `name` is left out on purpose, because it would replace item names |
| Own patterns | any | Regular expression; capture group 1 is replaced if there is one |

**Known values are found again:** what was recognised once is replaced everywhere in the same mapping: in all messages of a model call, also in earlier ones, in tool arguments and tool results, and in all items of the operation "Pseudonymize". Values with fewer than 3 letters or 5 digits are left out.

**Follow-up of names** (option, on by default): once "Frau Sabine Brenner" is recognised, "Sabine", "Brenner" and "Brenners" are replaced elsewhere too. Everyday words next to a name ("Bescheid", "Bitte", "Rechnung") are left out, and names such as "Klein" or "Lang" are not followed up in lower case. Other words can still be taken for a name; the model loses some context then, no data leaves.

If matches overlap, the longest one wins. Tokens already in the text are not replaced again.

## Limits of recognition

In these cases **plain text** can still reach the model:

- **Names without salutation**, signature or known field, for example "Sabine Brenner called" or "Hallo Sabine", unless the name is recognised elsewhere or is in the dictionary. The dictionary with your master data is the most reliable rule.
- **Companies** are recognised by the dictionary and field names only.
- **Fields whose name is not in the list**, for example `customer.name`. Lists of values and exponents such as `1.5e3` in JSON inside a text are not covered by the field name rules either.
- **Addresses** without a usual ending ("Am Markt 5"), towns without postcode, and other spellings of a value already known.
- **File contents** (binary data, images, PDF) are not read.

The rules prefer replacing too much: long numbers with leading zeros can be taken for phone numbers, and "Ring 3" for a street.

**Existing workflows:** if you changed the selection under "Recognition" or the field name list, the workflow keeps your selection. Switch on "Name Below the Closing Phrase" there yourself.

## Mapping (where the plain text is kept)

By default **only in the memory** of the n8n process, key `executionId:scope`, for 60 minutes. "Re-Identify" deletes the mapping afterwards (option, on by default). Nothing of it is written to the n8n database.

This does **not** work with sub-workflows (own execution ID), Wait nodes or a restart of n8n, queue mode if another worker continues the execution, and a test of "Re-Identify" alone in the editor. For these cases switch on "Include Mapping in Item" in the operation "Pseudonymize" and select "Expression / Item Field" in "Re-Identify" (preset: `$('Pseudonymizer').item.json._pseudonymizer.mapping`; adjust the node name if yours is different). The plain text is then part of the execution logs.

## Checks when putting values back

- In JSON, also in a code block, values are escaped, so the JSON stays valid. Numbers replaced by field name (for example a postcode) come back as text.
- Tokens are also recognised if the model drops the delimiters, writes them as `[…]` or `"…"`, or in lower case.
- **Unknown tokens** (known type, unknown suffix) are invented or damaged. Depending on the setting this is an error (default), a warning in `_pseudonymizer.unknown`, or ignored.
- Normal text such as `my_value` is never treated as a token.

Hint for your own system prompt: "Placeholders in the format «TYPE_XXXXX» stand for personal and company data. Copy them exactly and unchanged, and do not invent new ones."

## Data protection

This is **pseudonymisation** (Art. 4 No. 5 GDPR), not anonymisation: the data stays personal data, and recognition is not complete. The input **before** the node is still in plain text in the execution data of n8n; set retention and pruning (`EXECUTIONS_DATA_PRUNE`, `EXECUTIONS_DATA_MAX_AGE`).

## Update to version 0.3

Version 0.3 has one main flow node with two operations instead of two nodes, and an English user interface.

| Node in your workflow | What to do |
|---|---|
| "Pseudonymisieren" | Nothing. It opens as "Pseudonymizer" with the operation "Pseudonymize" and keeps its name and settings |
| "Pseudonymizer (Chat Model)" | Nothing |
| "Re-Identifizieren" | **Has to be replaced.** n8n does not know this node type any more and does not run the workflow until then |

To replace "Re-Identifizieren", either add the node "Pseudonymizer", select the operation "Re-Identify", copy the settings and connect it. Or change the node in the workflow JSON (copy the node, edit the text, paste it):

```diff
-  "type": "n8n-nodes-pseudonymizer.depseudonymize",
+  "type": "n8n-nodes-pseudonymizer.pseudonymize",
   "parameters": {
+    "operation": "reidentify",
```

All other parameters keep their names and values. Two things to check:

- If the node takes the mapping from an expression, enter the expression again with the name of your node, for example `{{ $('Pseudonymisieren').item.json._pseudonymizer.mapping }}`. The preset now refers to a node called "Pseudonymizer".
- Error messages are English now. Adjust workflows that look for the German texts.

Fixed tokens (HMAC) stay the same, because token types and secret are unchanged.

## Build and try

Requires Node.js 24, like n8n itself.

```
npm ci
npm test
npm pack
```

`npm test` builds to `dist/` and runs the tests. To try a local build, install the package file in a self-hosted n8n (in the container: `cd ~/.n8n/nodes && npm install /path/n8n-nodes-pseudonymizer-<version>.tgz`) and restart n8n.

Example workflows in `examples/`, with invented data:

- `test-roundtrip.workflow.json`: main flow, both operations, the AI is simulated by a Code node, no credentials needed
- `test-agent-wrapper.workflow.json`: AI Agent, wrapper, OpenAI and a simulated ERP tool; needs an OpenAI credential or another model

Further documents: [Changelog](CHANGELOG.md), [n8n verification](docs/n8n-verification.md), [Release](docs/release.md), [Real-data check](docs/real-data-check.md).

## Development and review

AI tools are used in the development of this project. Every domain decision, such as recognition rules, field lists and defaults, is reviewed and approved by a responsible person of the company before it is merged.

## License

Copyright 2026 Jan Kurtz GmbH. Licensed under the [MIT License](LICENSE).
