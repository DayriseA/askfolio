// Client IP (docs/03-api-contract.md §1, docs/06-security-and-abuse.md §4.5, §9). The address is
// read from the trusted header named by `ASKFOLIO_CLIENT_IP_HEADER` (default `fly-client-ip`), or
// from the socket when that variable is empty or the header is absent or not an IP address.
// `X-Forwarded-For` is never read. The per-IP key aggregates IPv6 addresses to their /64 and
// unwraps IPv4-mapped IPv6 addresses to IPv4 (S44). The key is hashed with the daily salt before
// it is stored or leaves the service (`state/ip-hash.ts`); it is never logged.
import { isIP, isIPv4 } from "node:net";

/**
 * The client address of a request: the trusted header when configured, present and an IP
 * address, else the socket address; `null` when neither is known.
 */
export function resolveClientIp(
  headers: Headers,
  socketAddress: string | undefined,
  headerName: string | null,
): string | null {
  if (headerName !== null) {
    const value = headers.get(headerName)?.trim();
    if (value !== undefined && isIP(stripZone(value)) !== 0) return value;
  }
  return socketAddress !== undefined && socketAddress !== "" ? socketAddress : null;
}

/** An IPv6 zone index (`fe80::1%eth0`) is local to the host; it is not part of the address. */
function stripZone(ip: string): string {
  const percent = ip.indexOf("%");
  return percent === -1 ? ip : ip.slice(0, percent);
}

/** The eight 16-bit groups of a valid IPv6 address (an embedded IPv4 tail becomes two groups). */
function ipv6Groups(ip: string): number[] {
  let text = ip.toLowerCase();
  const lastColon = text.lastIndexOf(":");
  const last = text.slice(lastColon + 1);
  if (isIPv4(last)) {
    // `::ffff:1.2.3.4` is rewritten `::ffff:102:304`.
    const [a = 0, b = 0, c = 0, d = 0] = last.split(".").map(Number);
    const high = ((a << 8) | b).toString(16);
    const low = ((c << 8) | d).toString(16);
    text = `${text.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const parse = (part: string): number[] =>
    part === "" ? [] : part.split(":").map((group) => Number.parseInt(group, 16));
  const doubleColon = text.indexOf("::");
  if (doubleColon === -1) return parse(text);
  const head = parse(text.slice(0, doubleColon));
  const rest = parse(text.slice(doubleColon + 2));
  const zeros = new Array<number>(Math.max(8 - head.length - rest.length, 0)).fill(0);
  return [...head, ...zeros, ...rest];
}

/**
 * The per-IP key of an address: IPv4 as is; an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`, in any
 * spelling) as its IPv4 address; any other IPv6 address as its /64 prefix, written
 * `xxxx:xxxx:xxxx:xxxx::/64` in lowercase hex without leading zeros. Returns `null` when `ip` is
 * not an IP address.
 */
export function clientIpKey(ip: string): string | null {
  const address = stripZone(ip.trim());
  const version = isIP(address);
  if (version === 4) return address;
  if (version !== 6) return null;
  const groups = ipv6Groups(address);
  if (groups.length !== 8) return null;
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const high = groups[6] ?? 0;
    const low = groups[7] ?? 0;
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`;
}
