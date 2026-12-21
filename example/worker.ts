// The demo Worker: the donation API under /api/donate, and two server-rendered pages (/donate and
// /donate/thank-you) that hydrate in the browser. Static assets (the client bundle) are served by Workers
// Static Assets from example/dist.
import { renderToString } from "react-dom/server";
import { createElement } from "react";

import { createDonationHandler } from "../src/server";
import { App } from "./App";
import { donationSettings } from "./donation.config";

type Env = {
  STRIPE_PUBLISHABLE_KEY?: string;
  STRIPE_TEST_SECRET_KEY?: string;
  STRIPE_LIVE_SECRET_KEY?: string;
  STRIPE_TEST_WEBHOOK_SECRET?: string;
  STRIPE_LIVE_WEBHOOK_SECRET?: string;
  /** Comma-separated extra origins for test gifts (previews, local dev), e.g. "http://localhost:5173". */
  DONATE_TEST_ORIGINS?: string;
  /** Comma-separated origins for live gifts, e.g. "https://acme.org,https://www.acme.org". */
  DONATE_LIVE_ORIGINS?: string;
  ASSETS: { fetch: (request: Request) => Promise<Response> };
};

const list = (value: string | undefined) =>
  value
    ? value
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean)
    : undefined;

function page(path: string, publishableKey: string | undefined): string {
  const html = renderToString(createElement(App, { path, publishableKey }));
  const state = JSON.stringify({ publishableKey }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en" data-theme="light">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Donate · Acme Foundation</title>
    <link rel="stylesheet" href="/assets/client.css" />
  </head>
  <body>
    <div id="root">${html}</div>
    <script>window.__DONATE__=${state}</script>
    <script type="module" src="/assets/client.js"></script>
  </body>
</html>`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const own = new URL(request.url).origin;
    const testOrigins = [own, ...(list(env.DONATE_TEST_ORIGINS) ?? [])];
    const donations = createDonationHandler({
      settings: donationSettings,
      secrets: {
        testSecretKey: env.STRIPE_TEST_SECRET_KEY,
        liveSecretKey: env.STRIPE_LIVE_SECRET_KEY,
        testWebhookSecret: env.STRIPE_TEST_WEBHOOK_SECRET,
        liveWebhookSecret: env.STRIPE_LIVE_WEBHOOK_SECRET,
      },
      allowedOrigins: testOrigins,
      liveOrigins: list(env.DONATE_LIVE_ORIGINS) ?? [own],
      hooks: {
        // Record gifts in your own database here; the demo only logs them.
        onDonation: (event) => console.log("donation event", event.type, JSON.stringify(event)),
      },
    });
    const api = await donations.handle(request);
    if (api) return api;

    const { pathname } = new URL(request.url);
    if (pathname === "/") return Response.redirect(`${own}/donate`, 302);
    if (pathname === "/donate" || pathname === "/donate/thank-you") {
      return new Response(page(pathname, env.STRIPE_PUBLISHABLE_KEY), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
    return env.ASSETS.fetch(request);
  },
};
