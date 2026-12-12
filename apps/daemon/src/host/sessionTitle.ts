/** Title of a chat that has no message yet. */
export const PLACEHOLDER_TITLE = "New Chat";

const PROVISIONAL_TITLE_CHARS = 80;
/** Longer output is an answer, not a title. */
const MAX_TITLE_CHARS = 100;

export const TITLE_SYSTEM_PROMPT = `You write titles for chats with a coding agent, so the user can recognize a chat weeks later.

- Name the subject and what the user wants to understand or change.
- Use 3 to 8 words, under 40 characters when possible: a compact noun phrase or a clear action phrase.
- Write in the language the user writes in.
- When there are several requests, name the goal they share.
- Leave out instructions about how to work: models, tools, output formats, agents.
- Do not copy the start of the message, and do not claim the work is done.

Return only the title: no quotes, label, markdown or final punctuation.`;

/** The title a chat shows until a better one is generated: the start of its first message. */
export function provisionalTitle(text: string | null | undefined): string {
  return text?.trim().slice(0, PROVISIONAL_TITLE_CHARS) || PLACEHOLDER_TITLE;
}

/** Cleans a model's answer down to the title, or "" when it holds no usable one. */
export function sanitizeGeneratedTitle(raw: string): string {
  const firstLine = raw
    // An unclosed block means the model ran out of tokens while thinking.
    .replaceAll(/<think>[\s\S]*?(?:<\/think>|$)/gi, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  const title = (firstLine ?? "")
    .replace(/^[#*_\s]+/, "")
    .replace(/^title\s*:\s*/i, "")
    .replaceAll(/^[\s"'`*_“”«»]+|[\s"'`*_“”«»]+$/g, "")
    .replace(/(?<!\.)\.$/, "")
    .replaceAll(/\s+/g, " ")
    .trim();
  if (title.length > MAX_TITLE_CHARS || /^(?:title|untitled|new (?:chat|thread|conversation))$/i.test(title)) {
    return "";
  }
  return title;
}
