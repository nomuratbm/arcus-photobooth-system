"use client";

import { useEffect } from "react";

/** Blocks browser behaviors a guest should never trigger on the kiosk. */
export function KioskGuard() {
  useEffect(() => {
    const block = (event: Event) => event.preventDefault();

    // Trackpad and ctrl+wheel pinch-zoom.
    const blockWheelZoom = (event: WheelEvent) => {
      if (event.ctrlKey) event.preventDefault();
    };

    // Keyboard zoom shortcuts (Cmd or Ctrl with +, -, 0).
    const blockZoomKeys = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && ["+", "-", "=", "0"].includes(event.key)) {
        event.preventDefault();
      }
    };

    document.addEventListener("contextmenu", block);
    document.addEventListener("gesturestart", block);
    document.addEventListener("gesturechange", block);
    window.addEventListener("wheel", blockWheelZoom, { passive: false });
    window.addEventListener("keydown", blockZoomKeys);

    return () => {
      document.removeEventListener("contextmenu", block);
      document.removeEventListener("gesturestart", block);
      document.removeEventListener("gesturechange", block);
      window.removeEventListener("wheel", blockWheelZoom);
      window.removeEventListener("keydown", blockZoomKeys);
    };
  }, []);

  return null;
}