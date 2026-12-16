# Prompt templates CRUD rework with filtering, categories, and Create with AI

## User need

Custom prompt templates are hard to manage once there are several of them: the settings list has no search or
grouping, cards cannot show what a template is for, and creating a structured template from scratch is manual.
Users need reliable CRUD controls, searchable/categorized browsing, and an AI drafting action that fills the editor
with an editable template.

## Acceptance criteria

- Custom prompt templates still support create, read, update, delete, enable/disable, import, and export.
- Templates can store an optional `category` and optional `tags`; existing saved templates remain compatible.
- The list can be searched across name, description, content, category, and tags, filtered by category (including
  uncategorized), and filtered by tag, with a visible match count and a clear-filters action.
- CRUD actions operate on the selected template id, so filtered lists cannot edit/toggle/delete the wrong item.
- The create/edit sheet has a **Create with AI** action: the user enters a rough intent, the configured default model
  returns structured `name`/`description`/`category`/`tags`/`content`/`parameters`, and the form is populated for
  review/edit before saving.
- AI failures show a destructive toast and leave the form editable; no template is saved automatically.
- Imported prompts normalize `category`/`tags`; exported prompts include them.
- The same template picker (search, category/tag filters, system/custom sources, and Create with AI) is available
  from other prompt fields: agent Instructions, system prompts, scheduled task System Prompt/Message, trigger Prompt,
  and skill Content.

## Non-goals

- Reworking system prompt management or MCP prompt listing beyond exposing the shared template picker.
- Moving prompt storage to a new daemon database table or adding server-side filtering.
- Choosing a dedicated provider/model picker for generation (the configured default model is used).

## Constraints

- `PromptSchema` and the legacy `Prompt` type gain optional fields only.
- AI generation goes through a typed route (`config.generatePromptTemplate`) registered in `ARGOS_ROUTE_CATALOG`
  and implemented in both desktop dispatch and daemon dispatch.
