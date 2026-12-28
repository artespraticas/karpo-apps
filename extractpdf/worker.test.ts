// The Worker entry (Freebuff Sites): the same signed service through
// worker.fetch(request, env, ctx), with the emulator as the platform and a
// local HTTP server as the fake upstream x402 endpoint.

import { createServer, type Server } from "node:http";
import { afterEach, expect, it } from "vitest";
import type { App } from "@karpoland/sdk";
import { startEmulator, type Emulator } from "@karpoland/sdk/testing";
import { PAYMENT_HEADER, UPSTREAM_ENDPOINT } from "./app.js";
import { extractPdfManifest } from "./manifest.js";
import worker, { type Env } from "./worker.js";

let emu: Emulator | undefined;
let upstream: Server | undefined;

afterEach(async () => {
  await emu?.close();
  emu = undefined;
  if (upstream) {
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream!.close(() => resolve()));
    upstream = undefined;
  }
});

async function fakeUpstream(): Promise<{ url: string; payments: (string | undefined)[] }> {
  const payments: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const header = req.headers[PAYMENT_HEADER.toLowerCase()];
      const payment = Array.isArray(header) ? header[0] : header;
      payments.push(payment);
      if (!payment) {
        res.writeHead(402, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: "Payment required",
            x402Version: 2,
            accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", payTo: "0xabc" }],
          }),
        );
        return;
      }
      const body = JSON.parse(raw);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ url: body.url, pages: 1, text: "Quarterly report", chars: 16 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  upstream = server;
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return { url: `http://127.0.0.1:${port}/api/extract`, payments };
}

it("reports its configuration on /healthz and refuses work without keys", async () => {
  const health = await worker.fetch(new Request("http://worker.test/healthz"), {});
  expect(health.status).toBe(200);
  expect(await health.json()).toEqual({ ok: true, configured: false });

  const call = await worker.fetch(
    new Request("http://worker.test/tools/extract", { method: "POST", body: "{}" }),
    { KARPO_API: "https://api.karpo.land" },
  );
  expect(call.status).toBe(503);
  expect(await call.json()).toEqual({ error: "app is not configured", missing: ["KARPO_APP_KEY"] });

  const file = await worker.fetch(
    new Request("http://worker.test/.well-known/karpo-app.txt"),
    { KARPO_DOMAIN_TOKEN: "domain-token-123" },
  );
  expect(file.status).toBe(200);
  expect(await file.text()).toBe("domain-token-123");
});

it("serves signed deliveries through fetch(request, env, ctx)", async () => {
  const fake = await fakeUpstream();
  emu = await startEmulator({ manifest: extractPdfManifest() });
  const env: Env = {
    KARPO_API: emu.url,
    KARPO_APP_KEY: emu.appKey,
    KARPO_SIGNING_SECRET: emu.signingSecret,
    EXTRACT_ENDPOINT: fake.url,
  };

  // What Sites (Cloudflare Workers) gives the bundled entry: a fetch handler.
  const service = {
    fetch: (request: Request, ctx?: { waitUntil(p: Promise<unknown>): void }) =>
      worker.fetch(request, env, ctx),
  } as unknown as App;
  const hs = await emu.attach(service);
  expect(hs.ok).toBe(true);

  // The SDK's own route reaches through the entry (the emulator has no domain token).
  const wellKnown = await worker.fetch(
    new Request("http://worker.test/.well-known/karpo-app.txt"),
    env,
  );
  expect(wellKnown.status).toBe(404);

  const [alice] = await emu.players.ensure(["Alice"]);

  // Unpaid call: Alice gets the x402 terms from the fake upstream.
  const first = await alice!.call("extract", { url: "https://example.com/report.pdf" });
  expect(first.deliveries.map((d) => [d.kind, d.name, d.outcome])).toEqual([["tool", "extract", "ok"]]);
  expect(first.call?.status).toBe("done");
  expect(first.call?.result).toMatchObject({
    status: "payment_required",
    price: { amount_usd: "0.01", currency: "USDC" },
    payment: { endpoint: fake.url, header: PAYMENT_HEADER },
  });
  expect((first.call?.result as any).payment.accepts).toHaveLength(1);

  // Paid call: the proof goes upstream and the result arrives after the 202.
  const second = await alice!.call("extract", {
    url: "https://example.com/report.pdf",
    payment: "paid-proof",
  });
  expect(second.deliveries.map((d) => [d.kind, d.name, d.outcome])).toEqual([["tool", "extract", "ok"]]);
  expect(second.call?.status).toBe("done");
  expect(second.call?.result).toMatchObject({
    status: "ok",
    url: "https://example.com/report.pdf",
    pages: 1,
    text: "Quarterly report",
  });

  expect(fake.payments).toEqual([undefined, "paid-proof"]);
  expect(UPSTREAM_ENDPOINT).toBe("https://www.extractpdf.xyz/api/extract");
  expect(await emu.deliveries.list({ failed: true })).toEqual([]);
  expect(await emu.room.messages.list()).toEqual([]);
});
