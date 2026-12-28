import { defineManifest } from "@karpoland/sdk";
import { VERSION } from "./version.js";

/**
 * Draft manifest for the Scrape Agent mini app.
 *
 * One tool, visible to the caller only: scraping is private work, so answers
 * must not be posted in the room. The app needs no scopes: it never posts,
 * opens sessions, writes boards or sends messages.
 */
export const scrapeAgentManifest = () =>
  defineManifest({
    name: "Scrape Agent",
    version: VERSION,
    scopes: [],
    tools: [
      {
        name: "scrape",
        description:
          "Scrape a public web page and return clean text, HTML or links. " +
          "Costs $0.01 USDC per page, paid by the caller with x402 on Base, Arc or Polygon. " +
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
              description: "Public http(s) URL to scrape.",
            },
            format: {
              type: "string",
              enum: ["text", "html", "links"],
              default: "text",
              description: "What to return: text (default), html, or links.",
            },
            payment: {
              type: "string",
              maxLength: 8192,
              description:
                "x402 payment proof (the X-PAYMENT header value) from a paid request to " +
                "https://scrapeagent.xyz/api/scrape/x402. Omit it to get payment instructions.",
            },
          },
        },
        example: { url: "https://example.com", format: "text" },
      },
    ],
    listing: {
      square: true,
      category: "tool",
      tagline: "Scrape pages for $0.01 USDC",
      cover_color: "#1F2937",
    },
  });
