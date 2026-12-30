# Mobile: chip rows don't scroll sideways

## Problem

In a chat, the model, reasoning effort and mode chips under the text don't all fit, and
swiping the row does nothing, so the last ones can't be reached.

NitroUI's layout engine (Starlight) caps an auto width at the parent's width. The row's
content therefore measures exactly as wide as its viewport, and Android sees nothing to
scroll. The provider filter on the Model screen and the Terminal tabs use the same layout
and have the same bug.

## Acceptance criteria

- Swiping the composer row reaches the last chip, also when chips appear after the first
  render.
- The same layout scrolls on the Model and Terminal screens.
- A row whose chips fit looks the same as before.

## Decision

Carry the open upstream fix (margelo/nitro-ui#1215) as a patch of
`nitro-ui-layout-starlight`: children of a row scroll container get a max-content width.
Its review found a problem with views that scroll on both axes; the app has none. The
alternative, measuring the chips in JS and setting `minWidth`, would be needed in all
three places. Drop the patch once a NitroUI release includes the fix.
