# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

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
