# Edit an existing trigger

## User need

Triggers created in **Settings → Triggers** could not be changed afterwards. The only workaround was to delete and
recreate, which assigned a new id and secret, broke external webhook URLs, and discarded the trigger's history.

## Acceptance criteria

- Each trigger card has an **Edit** action.
- Editing loads every saved field into the form, including the `when` filter, config fields, and headers JSON.
- Saving an edited trigger calls `triggers.upsert` with its existing `id`, so the webhook id, URL, and secret stay
  unchanged.
- The editor can be cancelled, and changing the type of an existing trigger is disabled to avoid accidental rotation.
- Creating a new trigger continues to work as before.

## Non-goals

- Regenerating a webhook secret explicitly.
- Changing a trigger's type after creation.
