// Karpo Land mini app wrapper for ExtractPDF (extractpdf.xyz).
//
// Caller-pays x402 model. The wrapper holds no wallet and never spends money:
// 1. Call "extract" without "payment": the wrapper sends an unpaid request to
//    the upstream endpoint, gets HTTP 402 with the x402 terms, and returns
//    those terms to the caller.
// 2. The caller pays $0.01 USDC with their own x402 client and gets a proof
//    (the PAYMENT-SIGNATURE header value).
// 3. Call "extract" again with the same arguments plus "payment": the wrapper
//    forwards the proof to the upstream endpoint and returns the extracted text.
//
// A paid upstream call can take up to 15 s (over the 10 s synchronous limit),
// so it runs with ctx.defer: the platform answers 202 now and delivers the
// result as an app message when the work finishes.

import { AppError, createApp, type AppOptions, type FetchLike, type Json } from "@karpoland/sdk";

export const UPSTREAM_ENDPOINT = "https://www.extractpdf.xyz/api/extract";
export const UPSTREAM_DOCS = "https://extractpdf.xyz/llms.txt";
export const PAYMENT_HEADER = "PAYMENT-SIGNATURE";
export const PRICE_USD = "0.01";
export const PAYMENT_NETWORKS = ["eip155:8453", "eip155:5042", "eip155:137"] as const;

export interface ExtractArgs {
  url: string;
  /** x402 payment proof for the upstream endpoint. Omit it to get the terms. */
  payment?: string;
}

export interface ExtractPdfOptions extends AppOptions {
  /** Upstream x402 endpoint. Default: UPSTREAM_ENDPOINT. */
  endpoint?: string;
  /** Header that carries the caller's payment proof. Default: "PAYMENT-SIGNATURE". */
  paymentHeader?: string;
  /** Fetch used for the upstream endpoint. Default: global fetch. */
  upstreamFetch?: FetchLike;
  /** Timeout of the unpaid payment-terms request, in ms. Default: 4000. */
  probeTimeoutMs?: number;
  /** Timeout of the paid extract request, in ms. Default: 15000. */
  upstreamTimeoutMs?: number;
}

interface PaymentProbe {
  ok: boolean;
  http_status: number | null;
  accepts: Json | null;
}

function isRecord(value: unknown): value is Record<string, Json> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: string): Json | null {
  try {
    return JSON.parse(text) as Json;
  } catch {
    return null;
  }
}

function acceptsOf(payload: Json | null): Json | null {
  return isRecord(payload) && Array.isArray(payload.accepts) ? payload.accepts : null;
}

function paymentRequired(
  endpoint: string,
  paymentHeader: string,
  body: { url: string },
  probe: PaymentProbe,
  rejectedProof: boolean,
): Record<string, Json> {
  return {
    status: "payment_required",
    ...(rejectedProof
      ? { reason: "the upstream endpoint did not accept the payment proof" }
      : {}),
    price: { amount_usd: PRICE_USD, currency: "USDC" },
    payment: {
      protocol: "x402",
      endpoint,
      method: "POST",
      request_body: body,
      header: paymentHeader,
      networks: [...PAYMENT_NETWORKS],
      accepts: probe.accepts,
      docs: UPSTREAM_DOCS,
    },
    next_step:
      `Pay ${PRICE_USD} USDC with an x402 client (the unpaid POST to the endpoint returns the ` +
      `payment challenge), then call the extract tool again with the same url and ` +
      `payment set to the ${paymentHeader} header value.`,
  };
}

async function probePaymentTerms(
  fetchFn: FetchLike,
  endpoint: string,
  body: { url: string },
  timeoutMs: number,
): Promise<PaymentProbe> {
  try {
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const payload = parseJson(await res.text());
    return { ok: res.status === 402, http_status: res.status, accepts: acceptsOf(payload) };
  } catch {
    // The terms below still tell the caller where and how to pay.
    return { ok: false, http_status: null, accepts: null };
  }
}

export function createExtractPdf(opts: ExtractPdfOptions = {}) {
  const app = createApp(opts);
  const endpoint = opts.endpoint ?? UPSTREAM_ENDPOINT;
  const paymentHeader = opts.paymentHeader ?? PAYMENT_HEADER;
  const probeTimeoutMs = opts.probeTimeoutMs ?? 4000;
  const upstreamTimeoutMs = opts.upstreamTimeoutMs ?? 15000;
  const upstreamFetch: FetchLike =
    opts.upstreamFetch ?? ((input, init) => globalThis.fetch(input, init));

  app.tool<ExtractArgs>("extract", async (ctx, args) => {
    const url = (args.url ?? "").trim();
    if (!url) throw AppError.invalid("request.MISSING_FIELD", "url is required");
    if (!/^https?:\/\//i.test(url)) {
      throw AppError.invalid("request.BAD_VALUE", "url must start with http:// or https://");
    }
    const body = { url };

    // No proof yet: spend nothing and return the x402 terms.
    if (!args.payment) {
      const probe = await probePaymentTerms(upstreamFetch, endpoint, body, probeTimeoutMs);
      return { result: paymentRequired(endpoint, paymentHeader, body, probe, false) };
    }

    // Proof given: run the paid call after the 202 answer.
    return ctx.defer(async () => {
      let res: Response;
      try {
        res = await upstreamFetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            [paymentHeader]: args.payment!,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(upstreamTimeoutMs),
        });
      } catch {
        throw new AppError("ABORTED", "app.RULE_VIOLATION", "Extract service is unreachable. Try again later.");
      }

      const raw = await res.text();
      const payload = parseJson(raw);

      if (res.ok) {
        const doc = isRecord(payload) ? payload : { content: raw };
        return { result: { ...doc, status: "ok" } };
      }

      if (res.status === 402) {
        const probe: PaymentProbe = { ok: true, http_status: 402, accepts: acceptsOf(payload) };
        return { result: paymentRequired(endpoint, paymentHeader, body, probe, true) };
      }

      if (res.status === 429) {
        throw new AppError("RESOURCE_EXHAUSTED", "app.RULE_VIOLATION", "Extract rate limit reached. Try again later.");
      }

      if (res.status >= 500) {
        throw new AppError("ABORTED", "app.RULE_VIOLATION", "Extract service is unavailable. Try again later.");
      }

      const message =
        isRecord(payload) && typeof payload.error === "string"
          ? payload.error
          : `Extract service refused the request (HTTP ${res.status})`;
      throw AppError.invalid("request.BAD_VALUE", message.slice(0, 100));
    });
  });

  return app;
}
