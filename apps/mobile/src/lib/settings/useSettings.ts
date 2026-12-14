import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { errorText } from "./shared";

/** The result of the last action on a screen. */
export type Notice = { tone: "ok" | "danger" | "muted"; text: string };

/**
 * Data of a settings screen, reloaded when the screen comes back into view and after every
 * action. One action runs at a time; `busy` says which. Keep `load` stable (`useCallback`).
 * `arrived`: a notice another screen sent along when it came back to this one.
 */
export function useSettings<T>(load: () => Promise<T>, arrived: Notice | null = null) {
  const navigation = useNavigation();
  const [data, setData] = useState<T | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(arrived);
  const [seen, setSeen] = useState(arrived);
  if (arrived !== seen) {
    setSeen(arrived);
    setNotice(arrived);
  }
  const latest = useRef(0);
  const running = useRef(false);

  const reload = useCallback((): Promise<void> => {
    latest.current += 1;
    const turn = latest.current;
    // A slower, older answer must not undo a newer one.
    return load()
      .then((next) => {
        if (turn === latest.current) {
          setData(next);
          setFailure(null);
        }
      })
      .catch((error: unknown) => {
        if (turn === latest.current) {
          setFailure(errorText(error, "Couldn't load this."));
        }
      });
  }, [load]);

  useEffect(() => {
    void reload();
    const offFocus = navigation.addListener("focus", () => void reload());
    // Coming back later, the last result is old news.
    const offBlur = navigation.addListener("blur", () => setNotice(null));
    return () => {
      offFocus();
      offBlur();
    };
  }, [navigation, reload]);

  /** Resolves with whether it worked. `task` may return what to tell the user. */
  async function act(id: string, task: () => Promise<Notice | void>, pending?: string): Promise<boolean> {
    if (running.current) {
      return false;
    }
    running.current = true;
    setBusy(id);
    setNotice(pending ? { tone: "muted", text: pending } : null);
    let worked = true;
    try {
      setNotice((await task()) ?? null);
    } catch (error) {
      worked = false;
      setNotice({ tone: "danger", text: errorText(error, "That didn't work.") });
    }
    running.current = false;
    setBusy(null);
    // Also after a failure: part of it may have been saved.
    await reload();
    return worked;
  }

  return { data, failure, busy, notice, reload, act };
}
