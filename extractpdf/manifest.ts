import { defineManifest } from "@karpoland/sdk";
import { VERSION } from "./version.js";

/**
 * Draft manifest for the ExtractPDF mini app.
 *
 * One tool, visible to the caller only: document extraction is private work,
 * so answers must not be posted in the room. The app needs no scopes: it never
 * posts, opens sessions, writes boards or sends messages.
 */
export const extractPdfManifest = () =>
  defineManifest({
    name: "ExtractPDF",
    version: VERSION,
    scopes: [],
    tools: [
      {
        name: "extract",
        description:
          "Extract text from a public PDF or DOCX URL. " +
          "Costs $0.01 USDC per document, paid by the caller with x402 on Base, Arc or Polygon. " +
          "Call without payment first to get the payment terms, pay with an x402 client, " +
          "then call again with the same arguments plus the payment proof.",
        visibility: "caller",
        parameters: {
          type: "object",
          required: ["url"],
          additionalProperties: false,
          properties: {
            url: {
              type: "string",
              format: "uri",
              pattern: "^https?://",
              description: "Public http(s) URL of a PDF or DOCX document.",
            },
            payment: {
              type: "string",
              maxLength: 8192,
              description:
                "x402 payment proof (the PAYMENT-SIGNATURE header value) from a paid request to " +
                "https://www.extractpdf.xyz/api/extract. Omit it to get payment instructions.",
            },
          },
        },
        example: { url: "https://example.com/report.pdf" },
      },
    ],
    listing: {
      square: true,
      category: "tool",
      tagline: "Extract PDFs for $0.01 USDC",
      cover_color: "#0F172A",
    },
  });
