import { describe, expect, it } from "vitest";
import { validateManifest, type FetchLike } from "@karpoland/sdk";
import { mockPlatform, simulate } from "@karpoland/sdk/testing";
import { createExtractPdf, PAYMENT_HEADER, UPSTREAM_ENDPOINT } from "./app.js";
import { extractPdfManifest } from "./manifest.js";

const signingSecret = "s";
const manifest = extractPdfManifest();
const caller = { id: "2", name: "Mo", kind: "person" as const };

interface UpstreamCall {
  url: string;
  headers: Record<string, string>;
  body: any;
}

/** A fake upstream endpoint that records every request it gets. */
function fakeUpstream(answer: (call: UpstreamCall) => Response | Promise<Response>) {
  const calls: UpstreamCall[] = [];
  const fetch: FetchLike = async (input, init) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
      headers[k.toLowerCase()] = v;
    }
    const call: UpstreamCall = {
      url: String(input),
      headers,
      body: JSON.parse(String(init?.body ?? "null")),
    };
    calls.push(call);
    return answer(call);
  };
  return { fetch, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const terms402 = {
  error: "Payment required",
  x402Version: 2,
  accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", payTo: "0xabc" }],
};

const extractedDoc = {
  url: "https://example.com/report.pdf",
  text: "Executive Summary\n\nThis report covers...",
  chars: 42,
  pages: 3,
  format: "pdf",
  extracted_at: "2026-12-23T00:00:00.000Z",
};

function setup(upstream: FetchLike) {
  const platform = mockPlatform();
  const app = createExtractPdf({
    platform: platform.url,
    fetch: platform.fetch,
    appKey: "kap_x",
    signingSecret,
    upstreamFetch: upstream,
  });
  return { app, platform };
}

describe("extract pdf mini app", () => {
  it("has a valid draft manifest and a handler for every tool", () => {
    expect(validateManifest(manifest)).toEqual([]);
    expect(manifest.tools.map((t) => t.name)).toEqual(["extract"]);
    expect(manifest.listing).toMatchObject({ square: true, category: "tool" });
    expect(() => setup(fakeUpstream(() => json(402, terms402)).fetch).app.check(manifest)).not.toThrow();
  });

  it("returns x402 payment terms and spends nothing when payment is missing", async () => {
    const upstream = fakeUpstream(() => json(402, terms402));
    const { app } = setup(upstream.fetch);
    const sim = simulate(app, { signingSecret });

    const answer = await sim.call("extract", { url: "https://example.com/report.pdf" }, caller);

    expect(answer.status).toBe(200);
    const result = answer.body.result;
    expect(result.status).toBe("payment_required");
    expect(result.price).toEqual({ amount_usd: "0.01", currency: "USDC" });
    expect(result.payment.endpoint).toBe(UPSTREAM_ENDPOINT);
    expect(result.payment.header).toBe(PAYMENT_HEADER);
    expect(result.payment.request_body).toEqual({ url: "https://example.com/report.pdf" });
    expect(result.payment.accepts).toEqual(terms402.accepts);
    expect(result.payment.networks).toEqual(["eip155:8453", "eip155:5042", "eip155:137"]);
    expect(upstream.calls).toHaveLength(1);
    expect(upstream.calls[0]!.headers["payment-signature"]).toBeUndefined();
  });

  it("still returns payment terms when the upstream probe fails", async () => {
    const upstream = fakeUpstream(() => {
      throw new Error("network down");
    });
    const { app } = setup(upstream.fetch);
    const sim = simulate(app, { signingSecret });

    const answer = await sim.call("extract", { url: "https://example.com/report.pdf" }, caller);

    expect(answer.status).toBe(200);
    expect(answer.body.result.status).toBe("payment_required");
    expect(answer.body.result.payment.endpoint).toBe(UPSTREAM_ENDPOINT);
    expect(answer.body.result.payment.accepts).toBeNull();
  });

  it("forwards the caller's payment proof and completes with the extracted doc", async () => {
    const upstream = fakeUpstream(() => json(200, extractedDoc));
    const { app, platform } = setup(upstream.fetch);
    const sim = simulate(app, { signingSecret });

    const accepted = await sim.call(
      "extract",
      { url: "https://example.com/report.pdf", payment: "proof-123" },
      caller,
      { id: "77" },
    );
    expect(accepted).toEqual({ status: 202, body: { accepted: true } });

    await sim.idle();

    expect(upstream.calls).toHaveLength(1);
    expect(upstream.calls[0]!.headers["payment-signature"]).toBe("proof-123");
    expect(upstream.calls[0]!.body).toEqual({ url: "https://example.com/report.pdf" });
    const completion = platform.last()!;
    expect(completion.method).toBe("POST");
    expect(completion.path).toBe("/v1/app-service/calls/77/result");
    expect(completion.body).toEqual({ result: { ...extractedDoc, status: "ok" } });
  });

  it("only calls the upstream once when the platform redelivers the same call id", async () => {
    const upstream = fakeUpstream(() => json(200, extractedDoc));
    const { app } = setup(upstream.fetch);
    const sim = simulate(app, { signingSecret });
    const args = { url: "https://example.com/report.pdf", payment: "proof-123" };

    await sim.call("extract", args, caller, { id: "123" });
    await sim.idle();
    const again = await sim.call("extract", args, caller, { id: "123" });
    await sim.idle();

    expect(again.status).toBe(202);
    expect(upstream.calls).toHaveLength(1);
  });

  it("returns payment terms again when the upstream rejects the proof", async () => {
    const upstream = fakeUpstream(() => json(402, terms402));
    const { app, platform } = setup(upstream.fetch);
    const sim = simulate(app, { signingSecret });

    await sim.call("extract", { url: "https://example.com/report.pdf", payment: "expired-proof" }, caller, { id: "88" });
    await sim.idle();

    const completion = platform.last()!;
    expect(completion.path).toBe("/v1/app-service/calls/88/result");
    expect(completion.body.result.status).toBe("payment_required");
    expect(completion.body.result.reason).toMatch(/did not accept the payment proof/);
    expect(completion.body.result.payment.accepts).toEqual(terms402.accepts);
  });

  it("fails the call with a retryable error when the upstream is down", async () => {
    const upstream = fakeUpstream(() => json(503, { error: "down" }));
    const { app, platform } = setup(upstream.fetch);
    const sim = simulate(app, { signingSecret });

    await sim.call("extract", { url: "https://example.com/report.pdf", payment: "proof-123" }, caller, { id: "99" });
    await sim.idle();

    const completion = platform.last()!;
    expect(completion.path).toBe("/v1/app-service/calls/99/result");
    expect(completion.body.error).toMatchObject({ status: "ABORTED", message: expect.stringMatching(/unavailable/i) });
  });

  it("rejects a missing or non-http(s) url without calling the upstream", async () => {
    const upstream = fakeUpstream(() => json(402, terms402));
    const { app } = setup(upstream.fetch);
    const sim = simulate(app, { signingSecret });

    const missing = await sim.call("extract", {}, caller);
    expect(missing.status).toBe(400);
    expect(missing.body.reason).toBe("request.MISSING_FIELD");

    const bad = await sim.call("extract", { url: "ftp://example.com/report.pdf" }, caller);
    expect(bad.status).toBe(400);
    expect(bad.body.reason).toBe("request.BAD_VALUE");

    expect(upstream.calls).toHaveLength(0);
  });

  it("refuses a delivery not signed with the app's secret", async () => {
    const sim = simulate(setup(fakeUpstream(() => json(402, terms402)).fetch).app, {
      signingSecret: "wrong",
    });
    expect((await sim.call("extract", { url: "https://example.com/report.pdf" })).status).toBe(401);
  });
});
