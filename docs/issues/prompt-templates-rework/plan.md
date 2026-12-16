# Prompt templates CRUD rework — plan

- Extend `PromptSchema` (`category`, `tags`) and the legacy `Prompt` interface backward-compatibly. Storage and the
  existing custom-prompt routes pass the extra fields through.
- Add `@argos/shared/promptTemplate` with prompt-generation instructions, tag normalization, and a robust
  `parseGeneratedPromptTemplate` parser that extracts JSON from model output and validates required fields.
- Add `config.generatePromptTemplate` to shared contracts, route catalog, and `ConfigClient`. Desktop dispatch
  forwards to the daemon; daemon dispatch resolves the configured default model and calls
  `providerExecutionPort.generateCompletion`.
- Add UI helpers in `packages/ui/src/lib/promptTemplates.ts` for tag input parsing/formatting and client-side
  search/category/tag filtering (pure functions with unit tests).
- Rework `CustomPromptSettingsSection`: search input, category/tag selects, match count, clear filters, category/tag
  badges on cards, and id-based card actions so filtered views mutate the correct template.
- Rework `PromptEditorSheet`: add category/tags fields and a **Create with AI** section that fills the editable form
  and reports failures via toast.
- Format, run `bun run check`, run relevant unit tests, create SDD docs, then push and open a PR.
