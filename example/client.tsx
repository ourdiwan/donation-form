import { hydrateRoot } from "react-dom/client";

import "./theme.css";
import { App } from "./App";

declare global {
  interface Window {
    __DONATE__?: { publishableKey?: string };
  }
}

hydrateRoot(
  document.getElementById("root")!,
  <App path={window.location.pathname} publishableKey={window.__DONATE__?.publishableKey} />,
);
