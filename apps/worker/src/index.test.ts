import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("fetch", () => {
  it("returns 404 with a not_found error body for an unknown route", async () => {
    const response = await exports.default.fetch("https://api.example.com/v1/nope");

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({
      error: { code: "not_found", message: "No route matches this request." },
    });
  });
});
