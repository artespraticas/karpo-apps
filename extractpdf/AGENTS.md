# Notes for coding agents

ExtractPDF is a Karpo Land mini app on the TypeScript SDK. It wraps the pay-per-use
x402 endpoint `https://www.extractpdf.xyz/api/extract` as the tool `extract`
(`visibility: "caller"`). Caller-pays model: the wrapper holds no wallet.

- No `payment` argument: an unpaid POST gets the upstream 402 terms and returns them to the
  caller (spends nothing).
- `payment` argument: the proof goes upstream in `PAYMENT-SIGNATURE`; the paid call runs with
  `ctx.defer` (202 now, result as an app message; upstream can take up to 15 s).
- Draft manifest: `manifest.ts` (`VERSION` in `version.ts`, currently 0.1.0). Not registered
  or deployed yet.
- Hosting: Freebuff Sites (Cloudflare Workers). Entry `worker.ts` exports
  `fetch(request, env, ctx)`; env is `KARPO_API`, `KARPO_APP_KEY` (Sites secrets), optional
  `KARPO_SIGNING_SECRET` and `KARPO_DOMAIN_TOKEN` (the live Karpo API has no
  `GET /v1/app-service/signing` route; the Worker reads neither with the key, so it serves the
  domain token at `/.well-known/karpo-app.txt` itself), optional `KARPO_BASE_PATH`,
  `EXTRACT_ENDPOINT`. Bundle with `npm run build` → `dist/worker.js`
  (one ESM module; `crypto` and `http` stay external dynamic imports, resolved by the
  `nodejs_compat` flag). Deploy manifest: `freebuff-site.json` (module path is relative to
  the manifest). Deploy with `sites deploy` and `manifestPath: "extractpdf/freebuff-site.json"`,
  then add the secrets in Sites → Secrets. `worker.test.ts` runs the Worker entry through
  `fetch(request, env, ctx)` on the emulator.

`./karpoland` runs the SDK's CLI at the version this project uses. Run `npm install` once.

Debug it on the local emulator (no account needed). Every `./karpoland dev` subcommand prints one JSON document and never asks:

1. Start the emulator and the service in the background: `./karpoland dev --detach --freeze --manifest-cmd "npm run -s manifest" --run "npm start"`. It prints `{url, pid, env, handshake}`; `handshake.ok` must be true.
2. Act as a player, e.g. `./karpoland dev call Alice extract --args '{"url":"https://example.com/report.pdf"}'` (add `"payment":"<proof>"` to try the paid path; the upstream is real unless EXTRACT_ENDPOINT points elsewhere).
3. Read the result: each `deliveries[].outcome` and `api_errors`. Exit code 5 means the app failed.
4. Note `seq` from `./karpoland dev status`, change the code, then `./karpoland dev restart-service`.
5. `./karpoland dev replay <delivery id>` the delivery that failed.
6. Done when `./karpoland dev deliveries --failed --after <seq>` lists none (act again if needed) and `npm test` passes.

`./karpoland dev stop` ends it. Every subcommand, flag and exit code: `./karpoland dev --help`. The workflow: https://machinepulse-ai.github.io/karpoland-app-sdk/guide/debugging.html#agents

Checks: `npm test` (unit + emulator tests, upstream faked), `npm run typecheck`, `npm run validate` (draft manifest).

Status: app registered (id in `../sites.json`), keys and secrets set on Sites preview and production,
preview and production deployed, domain verified on both, version 0.1.1 published against the
production URL (service_url moved to production).

Live API notes: there is no `GET /v1/app-service/signing` and no `POST /v1/apps/{id}/domain/verify`.
Use `POST /v1/apps/{id}/verify-domain` with `{service_url}`; pass the signing secret and domain token
as Worker secrets (see `worker.ts`).

Checks for the Worker entry: `npm run build`, then `npm test`, `npm run typecheck`.
