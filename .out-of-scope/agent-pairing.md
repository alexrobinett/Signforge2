# Pairing a screen from an agent

Agents do not pair screens. `claim_screen` stays a people-only tool, and there is no agent variant of it, with or without a person confirming.

## Why this is out of scope

Pairing decides which device receives everything an org publishes. An agent reads feeds, pages, flyers and other content an attacker can write, so a pairing code planted in any of them would let the agent pair the attacker's device. That is why `claim_screen` is `people` (see `docs/architecture.md`, "The tools that would widen an agent's own power or hide its trail").

The ways to let an agent pair safely were weighed in #711:

- **A person confirms the code** (an MCP elicitation, or a confirmation card in the CMS's own agent). The boundary then depends on every client showing the confirmation honestly and every person reading it, and it adds a second path to the most sensitive step a screen has.
- **The device proves itself** to the member's network or session. Hard to make verifiable, for little gain.

Pairing is done once per screen, by someone standing at it. Typing a six-character code into the CMS costs that person seconds, so keeping the step with people is worth it.

## Prior requests

- #711: "Pairing from an agent: a claim_screen a person confirms"
