// The service's base URL, as the widget's `service-url` attribute (docs/08-widget.md §2) and the
// headless client's `serviceUrl` option take it.
import { describe, expect, test } from "vitest";
import { readServiceUrl } from "../src/service-url.js";

describe("readServiceUrl", () => {
  test("an http(s) URL without credentials, query or fragment, without trailing slashes", () => {
    expect(readServiceUrl(" https://askfolio.test/ ")).toBe("https://askfolio.test");
    expect(readServiceUrl("http://localhost:8787/base//")).toBe("http://localhost:8787/base");
    for (const value of [
      null,
      "",
      "askfolio.test",
      "ftp://askfolio.test",
      "https://user:pass@askfolio.test",
      "https://askfolio.test/?q=1",
      "https://askfolio.test/#top",
    ]) {
      expect(readServiceUrl(value), String(value)).toBeNull();
    }
  });
});
