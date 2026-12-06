import { useEffect } from "react";
import type { FC } from "react";
import { createIpcSubscriptionScope } from "#api/runtime";

export const SelectedTextContextMenu: FC = () => {
  useEffect(() => {
    const contextMenuEventScope = createIpcSubscriptionScope();

    const handleTranslate = (text: string, x?: number, y?: number) => {
      window.dispatchEvent(
        new CustomEvent("context-menu-translate-text", {
          detail: { text, x, y },
        }),
      );
    };

    const handleAskAI = (text: string) => {
      window.dispatchEvent(new CustomEvent("context-menu-ask-ai", { detail: text }));
    };

    contextMenuEventScope.on("context-menu-translate", (_: unknown, text: string, x?: number, y?: number) => {
      handleTranslate(text, x, y);
    });
    contextMenuEventScope.on("context-menu-ask-ai", (_: unknown, text: string) => {
      handleAskAI(text);
    });

    return () => {
      contextMenuEventScope.cleanup();
    };
  }, []);

  return <div></div>;
};
