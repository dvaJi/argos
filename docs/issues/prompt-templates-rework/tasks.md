# Prompt templates CRUD rework — tasks

- [x] Add optional `category` and `tags` to prompt contracts/types.
- [x] Add shared prompt-template normalization/generation parsing helpers.
- [x] Add `config.generatePromptTemplate` route contract, catalog entry, client method, desktop forwarder, and daemon
      implementation using the default model.
- [x] Add filtering/category/tag UI with search, badges, match count, and clear filters.
- [x] Make card actions id-based so filtered lists update/delete the right template.
- [x] Add category/tags fields and Create with AI action to the editor sheet.
- [x] Normalize category/tags on import and preserve them on export.
- [x] Add unit tests for filtering/tag parsing and generated-template parsing.
- [x] Add a reusable Use template picker and wire it into agent Instructions, system prompts, scheduled task
      System Prompt/Message, trigger Prompt, and skill Content.
- [x] Run format and check, then open PR.
