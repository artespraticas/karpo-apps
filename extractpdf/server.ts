// The service. `npm start` serves the mini app on PORT (default 8787).
// Runtime configuration is KARPO_API and KARPO_APP_KEY only (karpoland dev
// sets both). Optional: KARPO_BASE_PATH when the service URL has a path, and
// EXTRACT_ENDPOINT to point at another upstream x402 endpoint.
// `npm run -s manifest` prints the draft manifest as JSON.
// On Freebuff Sites (Cloudflare Workers) use worker.ts, not this file.

import { createExtractPdf } from "./app.js";
import { extractPdfManifest } from "./manifest.js";

if (process.argv[2] === "manifest") {
  console.log(JSON.stringify(extractPdfManifest(), null, 2));
} else {
  const env = (k: string) => process.env[k] ?? "";
  const basePath = env("KARPO_BASE_PATH");
  const endpoint = env("EXTRACT_ENDPOINT");

  const app = createExtractPdf({
    platform: env("KARPO_API"),
    appKey: env("KARPO_APP_KEY"),
    ...(basePath ? { basePath } : {}),
    ...(endpoint ? { endpoint } : {}),
  });
  app.check(extractPdfManifest());
  const { url } = await app.listen(Number(process.env.PORT ?? 8787));
  console.log(`ExtractPDF mini app service on ${url}`);
}
