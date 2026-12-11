# ACP image data URL prefix

## User need

Attaching an image from the clipboard and sending it to an ACP agent fails the turn.
Command-code replies with JSON-RPC -32603 `POST /v1/generate → 500 error` (issue #160).
The UI stores clipboard images as `data:<mime>;base64,<data>` URLs, and
`AcpMessageFormatter.mapInput` forwards that string as the ACP `image.data` field, which
the protocol defines as raw base64. The agent wraps it again as
`data:<mime>;base64,<data>`, so the provider backend receives a double-prefixed payload and
responds with a 500.

## Goal

- ACP prompt input sends raw base64 for image and audio blocks.
- Data URLs keep working as `MessageFile.content`; no UI or contract change.

## Acceptance criteria

1. `mapInput` strips the `data:<mime>;base64,` prefix from image content and uses the MIME
   type declared in the URL when present.
2. Raw base64 content passes through unchanged.
3. The same normalization applies to audio blocks.
4. History formatting (`format()`) keeps its current behavior.
5. A regression test covers data URL and raw base64 image input; format, check, and the
   desktop formatter suite pass.

## Constraints

- `packages/acp-runtime` only; `MessageFile` / `SendMessageInput` contracts and callers stay
  unchanged.
- Keep the existing capability gating (`promptCapabilities.image` / `.audio`).

## Non-goals

- Changing clipboard encoding or image compression.
- Changing how history images are parsed (`format()` already strips data URLs).
- Working around the provider's 500 response.

## Open questions

None.
