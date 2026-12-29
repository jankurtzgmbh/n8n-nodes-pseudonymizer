# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.3.0]

Adapted to the [verification guidelines](https://docs.n8n.io/connect/create-nodes/build-your-node/reference/verification-guidelines) of n8n. See [Update to version 0.3](README.md#update-to-version-03).

### Changed
- **Breaking:** the nodes „Pseudonymisieren“ and „Re-Identifizieren“ are now one node „Pseudonymizer“ with the operations „Pseudonymize“ and „Re-Identify“. Saved nodes „Pseudonymisieren“ keep working, saved nodes „Re-Identifizieren“ have to be replaced
- User interface and error messages are English. Token types such as `FIRMA` stay as they are
- The hint that the wrapper adds to the system prompt is English
- The wrapper is called „Pseudonymizer Chat Model“

### Added
- The credential can be tested: n8n checks the length of the secret when it is saved
- Icons for the dark theme and for the credential
- Versions are published by a GitHub action with a provenance statement ([Release](docs/release.md))

## [0.2.2]

### Fixed
- Recognised values are found again in all messages of a model call (also in earlier ones), in tool arguments and tool results, and in all items of the node „Pseudonymisieren“
- Field name rules also apply to normal item fields and to tool arguments, to numbers and to JSON with escaped quotes
- Streets in several words („Stuttgarter Straße 12“) or with umlauts, phone numbers with brackets, names with particles, initials, titles or other letters („Frau von Stein“, „Herr Şahin“) and e-mail addresses with umlauts are recognised
- A phone number followed directly by another number is no longer skipped
- Putting values back keeps JSON valid if the value contains quotes or the model drops the token delimiters
- Very long texts without blanks no longer take seconds

### Added
- Recognition of the name below the closing phrase of a mail („Name unter der Grußformel“, on by default)

### Changed
- Everyday words next to a name („Bescheid“, „Bitte“) are no longer replaced as part of the name
- Numbers replaced by a field name rule become text and come back as text

## [0.2.1]

### Fixed
- Wrapper: models whose `withConfig()` builds a new instance (ChatOpenAI from `@langchain/openai` 1.4 on, so also `bindTools()` in the AI Agent) were called without the wrapper and received plain text. The new instance is now wrapped as well

## [0.2.0]

### Added
- Sub-node „Pseudonymizer (Chat Model)“
- Field name rules for JSON and XML, also in the node „Pseudonymisieren“ (on by default)
- Type `PLZ`

## [0.1.0]

### Added
- Nodes „Pseudonymisieren“ and „Re-Identifizieren“
