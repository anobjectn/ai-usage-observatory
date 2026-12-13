import { useEffect, useRef, useState } from "react";

type PiPWindow = Window & {
  documentPictureInPicture?: {
    requestWindow(options: { width: number; height: number; preferInitialWindowPlacement?: boolean }): Promise<Window>;
  };
};

function pictureInPicture() {
  if (typeof window === "undefined" || window.top !== window) return;
  return (window as PiPWindow).documentPictureInPicture;
}

// The browser may restore a larger window or enforce its own minimum size.
export function fitQuotaPopout(child: Window, { width, height }: { width: number; height: number }) {
  try {
    child.resizeBy(width - child.innerWidth, height - child.innerHeight);
  } catch { /* The cards still reflow when the browser restricts resizing. */ }
}

/** The dashboard owns the data and settings. The other window only hosts a React portal. */
export function useQuotaPopout(onClose: () => void) {
  const [child, setChild] = useState<Window | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [usePopup, setUsePopup] = useState(false);
  const pip = usePopup ? undefined : pictureInPicture();
  const mounted = useRef(false);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!child) return;
    const root = document.documentElement;
    const doc = child.document;
    const target = doc.documentElement;
    const syncTheme = () => { target.style.cssText = root.style.cssText; };
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(root, { attributes: true, attributeFilter: ["style"] });
    const closed = () => close.current();
    const closeChild = () => child.close();
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      closed();
    };
    // The new window has its own keyboard focus. Leave the dashboard interactive.
    doc.querySelector<HTMLElement>("button:not(:disabled):not(.quick-overview__fit)")?.focus();
    doc.addEventListener("keydown", escape);
    child.addEventListener("pagehide", closed);
    window.addEventListener("pagehide", closeChild);
    return () => {
      observer.disconnect();
      doc.removeEventListener("keydown", escape);
      window.removeEventListener("pagehide", closeChild);
      child.removeEventListener("pagehide", closed);
      closeChild();
    };
  }, [child]);

  async function open({ width, height }: { width: number; height: number }, dense: boolean) {
    setPending(true);
    setError("");
    let popup: Window | null = null;
    try {
      popup = pip
        ? await pip.requestWindow({ width, height, preferInitialWindowPlacement: dense })
        : window.open("", "_blank", `popup,width=${width},height=${height}`);
      if (!popup || popup.closed) throw new Error("Window blocked");
      if (!mounted.current) {
        popup.close();
        return;
      }
      if (!pip) popup.opener = null;
      const doc = popup.document;
      doc.title = "Quick quota overview";
      doc.documentElement.lang = document.documentElement.lang;
      doc.body.classList.add("quota-popout");
      // Production CSS is static. Only the appearance tokens above need live updates.
      for (const node of document.querySelectorAll('style, link[rel="stylesheet"]')) {
        const copy = node.cloneNode(true) as HTMLElement;
        if (node instanceof HTMLLinkElement) copy.setAttribute("href", node.href);
        doc.head.append(copy);
      }
      if (dense) fitQuotaPopout(popup, { width, height });
      setChild(popup);
    } catch {
      popup?.close();
      // A rejected PiP request may consume activation. Let the next click open a regular window.
      setUsePopup(true);
      setError(pip ? "Pinning is unavailable. Use Pop out for a regular window." : "Allow pop-ups for this site and try again.");
    } finally {
      setPending(false);
    }
  }

  return { child, pending, error, canPin: !!pip, open, dock: () => setChild(null) };
}
