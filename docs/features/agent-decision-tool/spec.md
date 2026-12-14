# Agent decision tool (`argos_decide`)

## User need

Argos agents can *configure* a decision model (OpenRouter Decisions API — typed questions answered with
probabilities), but the model is only reachable by two background consumers: the permission auto-approval gate and
memory triage. The agent itself — the one running CI triage, PR fixes, and other judgment-heavy flows — has no way
to consult its own decision model mid-run, so bounded go/no-go judgments (e.g. "is this CI failure caused by our
change?") fall back to the chat model's unstructured opinion.

Decision models already loaded on the instance (`cloudflare/clef-2`, `perplexity/pplx-decider-*` on OpenRouter)
should be usable by any agent session without enabling codemode.

## Acceptance criteria

- An agent session whose agent has `decisionModel` configured can call the `argos_decide` tool with
  `{ state, questions }` and receives typed answers with probabilities (noul / choice / score) plus token usage.
- An agent without a decision model does not see the tool; calling it fails with a message pointing at
  Settings → Agents → Behavior.
- Input problems (bad shapes, oversized state) come back as tool text the agent can correct; configuration and
  API failures surface as tool errors. A model refusal is reported as a normal answer.
- The Behavior tab shows the Decision model picker always — not only while the permission auto-approval toggle is
  on — so the field is discoverable for tool and memory use.

## Constraints

- Reuse the existing OpenRouter decisions client in `@argos/backend-core`; no new HTTP surface and no new secrets.
- The tool runs daemon-side via the established agent-source tool dispatch (like `manual_search` and the memory
  tools); Pi workers get the definition only, never credentials.
- Provider checks stay strict: real `openrouter.ai` host, enabled, with an API key.

## Non-goals

- Enabling codemode or exposing decision models through Pi's `models.classify` script path.
- Changing the permission gate thresholds or memory triage behavior.
- A global default decision model across agents; the choice stays per-agent.
