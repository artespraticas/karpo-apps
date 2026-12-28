// Cloudflare Workers entry for Freebuff Sites.
//
// Sites runs Worker fetch handlers, not Node servers. This entry gives the
// Scrape Agent service the shape Workers call: fetch(request, env, ctx).
// Configuration comes from Worker env (Sites → Secrets):
//   KARPO_API (required), KARPO_APP_KEY (required),
//   KARPO_SIGNING_SECRET (the live Karpo API has no GET /v1/app-service/signing
//     route, so the app cannot read the signing secret with its key),
//   KARPO_DOMAIN_TOKEN (served at /.well-known/karpo-app.txt for domain checks),
//   KARPO_BASE_PATH (optional), SCRAPE_ENDPOINT (optional).
// The app is built on the first configured request and reused in this
// isolate, so its in-memory dedupe store holds across requests.
// Bundle for deploy with `npm run build` (esbuild → dist/worker.js).

import type { App, FetchLike } from "@karpoland/sdk";
import { createScrapeAgent } from "./app.js";
import { scrapeAgentManifest } from "./manifest.js";
import iconDataUrl from "./public/icon.png";

export interface Env {
  KARPO_API?: string;
  KARPO_APP_KEY?: string;
  KARPO_SIGNING_SECRET?: string;
  KARPO_DOMAIN_TOKEN?: string;
  KARPO_BASE_PATH?: string;
  SCRAPE_ENDPOINT?: string;
}

/** The part of Cloudflare's ExecutionContext the SDK uses. */
export interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
}

interface Config {
  platform: string;
  appKey: string;
  signingSecret: string;
  domainToken: string;
  basePath: string;
  endpoint: string;
}

let cached: { key: string; app: App } | null = null;
let keepAlive: ((promise: Promise<unknown>) => void) | null = null;
const iconBytes = Uint8Array.from(
  atob(iconDataUrl.slice(iconDataUrl.indexOf(",") + 1)),
  (char) => char.charCodeAt(0),
);

const trimmed = (value: string | undefined) => (value ?? "").trim();

function configOf(env: Env): Config {
  return {
    platform: trimmed(env.KARPO_API),
    appKey: trimmed(env.KARPO_APP_KEY),
    signingSecret: trimmed(env.KARPO_SIGNING_SECRET),
    domainToken: trimmed(env.KARPO_DOMAIN_TOKEN),
    basePath: trimmed(env.KARPO_BASE_PATH),
    endpoint: trimmed(env.SCRAPE_ENDPOINT),
  };
}

function missingOf(cfg: Config): string[] {
  const names: string[] = [];
  if (!cfg.platform) names.push("KARPO_API");
  if (!cfg.appKey) names.push("KARPO_APP_KEY");
  return names;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });

function serviceFor(cfg: Config): App {
  const key = JSON.stringify([cfg.platform, cfg.appKey, cfg.signingSecret, cfg.basePath, cfg.endpoint]);
  if (cached?.key === key) return cached.app;

  // Workers cancel fetches that outlive the response unless ctx.waitUntil
  // holds them. The SDK starts its signing-secret read as soon as the app is
  // built, so every SDK fetch is handed to the current request's waitUntil.
  const fetchImpl: FetchLike = (input, init) => {
    const pending = globalThis.fetch(input, init);
    keepAlive?.(pending.then(() => undefined, () => undefined));
    return pending;
  };

  const app = createScrapeAgent({
    platform: cfg.platform,
    appKey: cfg.appKey,
    ...(cfg.signingSecret ? { signingSecret: cfg.signingSecret } : {}),
    ...(cfg.basePath ? { basePath: cfg.basePath } : {}),
    ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
    fetch: fetchImpl,
  });
  app.check(scrapeAgentManifest());
  cached = { key, app };
  return app;
}

export default {
  async fetch(request: Request, env: Env = {}, ctx?: WorkerContext): Promise<Response> {
    const cfg = configOf(env);
    const absent = missingOf(cfg);
    const path = request.method === "GET" ? new URL(request.url).pathname : "";

    if (path === "/icon.png") {
      return new Response(iconBytes, {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": "public, max-age=86400",
        },
      });
    }
    if (path === "/healthz") {
      return json(200, { ok: true, configured: absent.length === 0 });
    }
    // The platform without GET /v1/app-service/signing cannot give the SDK a
    // domain token, so the Worker serves KARPO_DOMAIN_TOKEN itself.
    if (path === "/.well-known/karpo-app.txt" && cfg.domainToken) {
      return new Response(cfg.domainToken, {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    if (absent.length) {
      return json(503, { error: "app is not configured", missing: absent });
    }

    keepAlive = ctx ? (p) => ctx.waitUntil(p) : null;
    try {
      // The SDK finds ctx.waitUntil in the extra argument and ignores undefined.
      return await serviceFor(cfg).fetch(request, ctx);
    } catch (error) {
      return json(500, {
        error: "app configuration failed",
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      keepAlive = null;
    }
  },
};
