// Client IP (docs/03-api-contract.md §1, docs/06 §4.5, §9, S44; acceptance criterion 10).
import { describe, expect, it } from "vitest";
import { clientIpKey, resolveClientIp } from "../src/client-ip.js";
import { devConfig, testApp } from "./helpers.js";

const headers = (values: Record<string, string>) => new Headers(values);

describe("resolveClientIp", () => {
  it("honours Fly-Client-IP and ignores X-Forwarded-For", () => {
    const request = headers({ "Fly-Client-IP": "203.0.113.7", "X-Forwarded-For": "198.51.100.1" });
    expect(resolveClientIp(request, "10.0.0.2", "fly-client-ip")).toBe("203.0.113.7");
    const spoofed = headers({ "X-Forwarded-For": "198.51.100.1" });
    expect(resolveClientIp(spoofed, "10.0.0.2", "fly-client-ip")).toBe("10.0.0.2");
  });

  it("uses the socket address when the header is not configured, absent or not an address", () => {
    const request = headers({ "Fly-Client-IP": "203.0.113.7" });
    expect(resolveClientIp(request, "10.0.0.2", null)).toBe("10.0.0.2");
    expect(resolveClientIp(headers({}), "10.0.0.2", "fly-client-ip")).toBe("10.0.0.2");
    const garbage = headers({ "Fly-Client-IP": "203.0.113.7, 10.0.0.1" });
    expect(resolveClientIp(garbage, "10.0.0.2", "fly-client-ip")).toBe("10.0.0.2");
    expect(resolveClientIp(headers({}), undefined, "fly-client-ip")).toBeNull();
  });

  it("reads another configured header", () => {
    const request = headers({ "CF-Connecting-IP": "2001:db8::1", "Fly-Client-IP": "203.0.113.7" });
    expect(resolveClientIp(request, "10.0.0.2", "cf-connecting-ip")).toBe("2001:db8::1");
  });
});

describe("clientIpKey", () => {
  it("unwraps IPv4-mapped IPv6 addresses", () => {
    for (const mapped of [
      "::ffff:1.2.3.4",
      "::FFFF:1.2.3.4",
      "0:0:0:0:0:ffff:1.2.3.4",
      "::ffff:102:304",
    ]) {
      expect(clientIpKey(mapped)).toBe("1.2.3.4");
    }
  });

  it("keeps IPv4 addresses", () => {
    expect(clientIpKey("203.0.113.7")).toBe("203.0.113.7");
  });

  it("reduces IPv6 addresses to their /64", () => {
    const a = clientIpKey("2001:db8:85a3:12::8a2e:370:7334");
    const b = clientIpKey("2001:0db8:85a3:0012:ffff:ffff:ffff:ffff");
    expect(a).toBe("2001:db8:85a3:12::/64");
    expect(b).toBe(a);
    expect(clientIpKey("2001:db8:85a3:13::1")).not.toBe(a);
    expect(clientIpKey("::1")).toBe("0:0:0:0::/64");
    expect(clientIpKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(clientIpKey("::")).toBe("0:0:0:0::/64");
    expect(clientIpKey("1:2:3:4:5:6:7:8")).toBe("1:2:3:4::/64");
    expect(clientIpKey("1::")).toBe("1:0:0:0::/64");
    // Not a mapped address: ::ffff is not in the sixth group.
    expect(clientIpKey("::1:ffff:1.2.3.4")).toBe("0:0:0:0::/64");
  });

  it("returns null for anything that is not an address", () => {
    for (const value of ["", "localhost", "1.2.3", "1.2.3.4.5", "::g", "1.2.3.4/32"]) {
      expect(clientIpKey(value)).toBeNull();
    }
  });
});

describe("in the app", () => {
  it("derives the per-IP key from the trusted header, never from X-Forwarded-For", async () => {
    const { app } = testApp({ config: devConfig() });
    app.get("/test/ip", (c) => c.text(String(c.get("clientKey"))));
    // The Node bindings of a request, as @hono/node-server passes them.
    const env = { incoming: { socket: { remoteAddress: "::ffff:10.0.0.2" } } } as never;
    const viaHeader = await app.request(
      "/test/ip",
      { headers: { "Fly-Client-IP": "2001:db8:1:2:3:4:5:6", "X-Forwarded-For": "9.9.9.9" } },
      env,
    );
    expect(await viaHeader.text()).toBe("2001:db8:1:2::/64");
    const viaSocket = await app.request(
      "/test/ip",
      { headers: { "X-Forwarded-For": "9.9.9.9" } },
      env,
    );
    expect(await viaSocket.text()).toBe("10.0.0.2");
  });

  it("uses the socket when ASKFOLIO_CLIENT_IP_HEADER is empty", async () => {
    const { app } = testApp({ config: devConfig({ ASKFOLIO_CLIENT_IP_HEADER: "" }) });
    app.get("/test/ip", (c) => c.text(String(c.get("clientKey"))));
    const response = await app.request(
      "/test/ip",
      { headers: { "Fly-Client-IP": "203.0.113.7" } },
      { incoming: { socket: { remoteAddress: "192.0.2.10" } } } as never,
    );
    expect(await response.text()).toBe("192.0.2.10");
  });
});
