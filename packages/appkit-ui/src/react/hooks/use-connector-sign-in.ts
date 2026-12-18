import { useEffect, useRef, useState, type MouseEvent } from "react";

/** Attach onClick to a normal workspace sign-in link with target="_blank" and
 * rel="noopener noreferrer". The native link remains available if popups fail.
 * Supply a read-only status check. Return false to retry; for a terminal
 * failure, report it and call cancel() in the check. For services whose tools
 * are visible before login, use "return" and treat success only as availability.
 */
export function useConnectorSignIn(options: {
  check: (signal: AbortSignal) => Promise<boolean>;
  onAvailable: () => void;
  mode: "return" | "untilAvailable";
}) {
  const [waiting, setWaiting] = useState(false);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  function cancel() {
    current.current?.abort();
    current.current = null;
    setWaiting(false);
  }
  function handleClick(presentation: "popup" | "tab") {
    return (event: MouseEvent<HTMLAnchorElement>) => {
      const link = event.currentTarget;
      if (
        event.defaultPrevented ||
        link.protocol !== "https:" ||
        link.pathname !== "/mcp-service-login"
      )
        return;
      current.current?.abort();
      const controller = new AbortController();
      const { signal } = controller;
      current.current = controller;
      setWaiting(true);

      // Open synchronously while the click has user activation. Disown the opener
      // before navigating. A blocked popup leaves the native new-tab click intact.
      let popup: Window | null = null;
      if (
        presentation === "popup" &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !event.altKey
      ) {
        try {
          popup = window.open(
            "about:blank",
            "_blank",
            "popup,width=560,height=740",
          );
          if (popup) {
            popup.opener = null;
            popup.location.replace(link.href);
            event.preventDefault();
          }
        } catch {
          popup?.close();
          popup = null;
        }
      }

      let busy = false;
      let returned = false;
      const expires = Date.now() + 180000;
      let timeout: number | null = null;
      function stop() {
        controller.abort();
        current.current = null;
        setWaiting(false);
      }
      function schedule(delay: number) {
        if (signal.aborted || busy) return;
        if (timeout !== null) window.clearTimeout(timeout);
        timeout = window.setTimeout(() => void refresh(), delay);
      }
      function resume() {
        if (document.visibilityState !== "visible") return;
        returned = true;
        schedule(300);
      }
      async function refresh() {
        if (signal.aborted || busy) return;
        if (Date.now() >= expires) {
          stop();
          return;
        }
        if (options.mode === "return" && !returned) return;
        busy = true;
        let available = false;
        try {
          available = await options.check(signal);
        } catch {
          /* A pending grant or transient failure can resolve on retry. */
        }
        busy = false;
        if (signal.aborted) return;
        if (available) {
          stop();
          options.onAvailable();
          return;
        }
        schedule(5000);
      }
      window.addEventListener("focus", resume, { signal });
      window.addEventListener("pageshow", resume, { signal });
      document.addEventListener("visibilitychange", resume, { signal });
      // Cross-origin isolation can sever a window handle before login finishes.
      // A closed handle only triggers verification, never a successful result.
      const watch = window.setInterval(() => {
        if (popup?.closed) {
          popup = null;
          if (document.hasFocus()) resume();
        }
      }, 1000);
      const deadline = window.setTimeout(stop, 180000);
      signal.addEventListener(
        "abort",
        () => {
          if (timeout !== null) window.clearTimeout(timeout);
          window.clearInterval(watch);
          window.clearTimeout(deadline);
        },
        { once: true },
      );
      schedule(5000);
    };
  }
  return { onClick: handleClick("popup"), handleClick, waiting, cancel };
}
