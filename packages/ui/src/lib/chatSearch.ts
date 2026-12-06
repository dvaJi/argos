const HIGHLIGHT_SELECTOR = "[data-chat-search-match]";
const ACTIVE_HIGHLIGHT_SELECTOR = "[data-chat-search-active]";

export type ChatSearchMatch = HTMLElement;

export const clearChatSearchHighlights = (root: ParentNode | null | undefined): void => {
  if (!root) {
    return;
  }

  const highlights = root.querySelectorAll<HTMLElement>(HIGHLIGHT_SELECTOR);
  highlights.forEach((highlight) => {
    const parent = highlight.parentNode;
    if (!parent) {
      return;
    }

    parent.replaceChild(document.createTextNode(highlight.textContent ?? ""), highlight);
    parent.normalize();
  });

  root.querySelectorAll<HTMLElement>(ACTIVE_HIGHLIGHT_SELECTOR).forEach((highlight) => {
    highlight.removeAttribute("data-chat-search-active");
  });
};

export const setActiveChatSearchMatch = (
  matches: Array<ChatSearchMatch>,
  index: number,
  options: { scroll?: boolean; behavior?: ScrollBehavior } = {},
): ChatSearchMatch | null => {
  matches.forEach((match, matchIndex) => {
    if (matchIndex === index) {
      match.dataset.chatSearchActive = "true";
      match.classList.add("chat-search-highlight--active");
    } else {
      match.removeAttribute("data-chat-search-active");
      match.classList.remove("chat-search-highlight--active");
    }
  });

  const activeMatch = matches[index] ?? null;
  if (activeMatch && options.scroll !== false) {
    activeMatch.scrollIntoView({
      block: "center",
      inline: "nearest",
      behavior: options.behavior ?? "auto",
    });
  }

  return activeMatch;
};
