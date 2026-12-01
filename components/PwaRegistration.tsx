"use client";

import { useEffect } from "react";

export function PwaRegistration() {
  useEffect(() => {
    if (!window.isSecureContext || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {
      // The online app still works if the browser disallows registration.
    });
    // No skipWaiting/controllerchange reload: outstanding financial forms stay intact.
  }, []);
  return null;
}
