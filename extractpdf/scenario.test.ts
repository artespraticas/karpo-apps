// A scenario on the local emulator (startEmulator): the same platform that
// karpoland dev runs, with players, a clock and the deliveries it signed.
// The upstream ExtractPDF endpoint is faked; no money and no network.

import { afterEach, expect, it } from "vitest";
import type { FetchLike } from "@karpoland/sdk";
import { startEmulator, type Emulator } from "@karpoland/sdk/testing";
import { createExtractPdf, PAYMENT_HEADER, UPSTREAM_ENDPOINT } from "./app.js";
import { extractPdfManifest } from "./manifest.js";

let emu: Emulator | undefined;
afterEach(async () => {
  await emu?.close();
  emu = undefined;
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

it("sells one extraction to a player only after the player pays", async () => {
  const upstreamCalls: { url: string; payment: string | undefined; body: any }[] = [];
  const upstreamFetch: FetchLike = async (input, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = JSON.parse(String(init?.body ?? "null"));
    upstreamCalls.push({ url: String(input), payment: headers[PAYMENT_HEADER], body });
    if (!headers[PAYMENT_HEADER]) {
      return json(402, {
        error: "Payment required",
        x402Version: 2,
        accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", payTo: "0xabc" }],
      });
    }
    return json(200, {
      url: body.url,
      text: "Executive Summary",
      chars: 18,
      pages: 1,
      format: "pdf",
      extracted_at: "2026-12-23T00:00:00.000Z",
    });
  };

  emu = await startEmulator({ manifest: extractPdfManifest() });
  const app = createExtractPdf({ platform: emu.url, appKey: emu.appKey, upstreamFetch });
  const hs = await emu.attach(app);
  expect(hs.ok).toBe(true);

  const [alice] = await emu.players.ensure(["Alice"]);

  // 1. Unpaid call: Alice gets the payment terms, and no room message is posted.
  const first = await alice!.call("extract", { url: "https://example.com/report.pdf" });
  expect(first.deliveries.map((d) => [d.kind, d.name, d.outcome])).toEqual([["tool", "extract", "ok"]]);
  expect(first.call?.status).toBe("done");
  expect(first.call?.visibility).toBe("caller");
  expect(first.call?.result).toMatchObject({
    status: "payment_required",
    price: { amount_usd: "0.01", currency: "USDC" },
    payment: { endpoint: UPSTREAM_ENDPOINT, header: PAYMENT_HEADER },
  });
  expect((first.call?.result as any).payment.accepts).toHaveLength(1);
  expect(await emu.room.messages.list()).toEqual([]);

  // 2. Paid call: Alice pays with her own x402 client and passes the proof.
  const second = await alice!.call("extract", {
    url: "https://example.com/report.pdf",
    payment: "paid-proof",
  });
  expect(second.deliveries.map((d) => [d.kind, d.name, d.outcome])).toEqual([["tool", "extract", "ok"]]);
  expect(second.call?.status).toBe("done");
  expect(second.call?.result).toMatchObject({
    status: "ok",
    url: "https://example.com/report.pdf",
    text: "Executive Summary",
    format: "pdf",
  });

  expect(upstreamCalls.map((c) => c.payment)).toEqual([undefined, "paid-proof"]);
  expect(upstreamCalls[1]!.body).toEqual({ url: "https://example.com/report.pdf" });
  expect(await emu.deliveries.list({ failed: true })).toEqual([]);
  expect(await emu.room.messages.list()).toEqual([]);
});
