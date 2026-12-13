import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const IPV4_BLOCKED: Array<[number, number]> = [
  [0x00000000, 8],
  [0x0a000000, 8],
  [0x64400000, 10],
  [0x7f000000, 8],
  [0xa9fe0000, 16],
  [0xac100000, 12],
  [0xc0000000, 24],
  [0xc0000200, 24],
  [0xc0586300, 24],
  [0xc0a80000, 16],
  [0xc6120000, 15],
  [0xc6336400, 24],
  [0xcb007100, 24],
  [0xe0000000, 4],
  [0xf0000000, 4],
];

function ipv4ToNumber(address: string) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return parts.reduce((value, part) => value * 256 + part, 0);
}

function ipv6ToBigInt(address: string) {
  let normalized = address.toLowerCase().split("%")[0];
  const embeddedV4 = normalized.match(/(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (embeddedV4) {
    const v4 = ipv4ToNumber(embeddedV4[1]);
    if (v4 === null) return null;
    normalized = normalized.slice(0, -embeddedV4[1].length) + `${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const parts = [...left, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...right];
  if (parts.length !== 8 || parts.some(part => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  return parts.reduce((value, part) => (value << 16n) | BigInt(`0x${part}`), 0n);
}

export function isPublicIpAddress(address: string) {
  const version = isIP(address);
  if (version === 4) {
    const value = ipv4ToNumber(address);
    if (value === null) return false;
    return !IPV4_BLOCKED.some(([network, prefix]) => Math.floor(value / 2 ** (32 - prefix)) === Math.floor(network / 2 ** (32 - prefix)));
  }
  if (version === 6) {
    const value = ipv6ToBigInt(address);
    if (value === null) return false;
    const globalUnicast = (value >> 125n) === 1n;
    const documentation = (value >> 96n) === 0x20010db8n;
    const sixToFour = (value >> 112n) === 0x2002n;
    const mappedIpv4 = (value >> 32n) === 0xffffn;
    return globalUnicast && !documentation && !sixToFour && !mappedIpv4;
  }
  return false;
}

function isLocalTestEndpoint(url: URL) {
  if (url.protocol !== "http:") return false;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

export async function assertSafeMcpEndpoint(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("MCP endpoint must be a valid URL.");
  }
  if (url.username || url.password || url.hash) throw new Error("MCP endpoint URLs cannot contain credentials or fragments.");
  if (isLocalTestEndpoint(url)) return url.toString();
  if (url.protocol !== "https:") throw new Error("MCP endpoints must use HTTPS. HTTP is allowed only for localhost testing.");

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host.endsWith(".local") || host === "metadata.google.internal") throw new Error("Local network and cloud metadata MCP endpoints are not allowed.");
  if (isIP(host)) {
    if (!isPublicIpAddress(host)) throw new Error("Private, reserved, and link-local MCP endpoint addresses are not allowed.");
    return url.toString();
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error("MCP endpoint hostname could not be resolved.");
  }
  if (!addresses.length || addresses.some(entry => !isPublicIpAddress(entry.address))) {
    throw new Error("MCP endpoint hostnames must resolve only to public IP addresses.");
  }
  return url.toString();
}

export async function assertSafeAgentTargetUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Tavily target must be a valid public URL.");
  }
  if (url.username || url.password || url.hash) throw new Error("Tavily target URLs cannot contain credentials or fragments.");
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Tavily targets must use HTTP or HTTPS.");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host === "metadata.google.internal") {
    throw new Error("Local network and cloud metadata targets are not allowed.");
  }
  if (isIP(host)) {
    if (!isPublicIpAddress(host)) throw new Error("Private, reserved, and link-local Tavily targets are not allowed.");
    return url.toString();
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error("Tavily target hostname could not be resolved.");
  }
  if (!addresses.length || addresses.some(entry => !isPublicIpAddress(entry.address))) {
    throw new Error("Tavily targets must resolve only to public IP addresses.");
  }
  return url.toString();
}

