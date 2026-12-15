# Edit an existing trigger — plan

- Add an `edit(trigger)` helper in `packages/ui/settings/components/TriggersSettings.tsx` that copies the trigger's
  fields into the draft, including `id`, and serializes `when` and `config.headers` into their textareas.
- Add an **Edit trigger** button on each card and a **Cancel** action in the form header.
- Disable the type selector while editing since the daemon already keeps the id and secret on update; changing type
  would still discard webhook credentials.
- Keep `save()` unchanged apart from using the loaded draft, so an existing `id` flows through `triggers.upsert`.
