// Moving file bytes to and from the app's signed storage URLs.
//
// The URLs come from the API; still, only plain HTTPS to a public host is used, and redirects are not followed, so a bad
// reply can't point the client at localhost or the local network. The connection goes to the very address that was
// checked: the name is not looked up a second time.
import { lookup } from "node:dns/promises";
import { request as plainRequest, type IncomingMessage } from "node:http";
import { request } from "node:https";
import { isIP } from "node:net";

/** A name lookup cannot be cancelled, but nobody has to wait for it. */
const withSignal = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((done, fail) => {
    const stop = () => fail(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(done, fail).finally(() => signal.removeEventListener("abort", stop));
  });

/** Sends one request and returns the reply, whatever its status. The caller reads or drains the body. */
export async function storageRequest(method: "GET" | "PUT", raw: string, headers: Record<string, string> = {}, data?: Buffer, signal?: AbortSignal, allowHttp = false): Promise<IncomingMessage> {
  const url = new URL(raw);
  if (!(url.protocol === "https:" || (allowHttp && url.protocol === "http:")) || url.username || url.password) throw new Error(`Refusing a URL that is not plain ${allowHttp ? "HTTP or HTTPS" : "HTTPS"}.`);
  const timeout = AbortSignal.timeout(120_000), limit = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await withSignal(lookup(host, { all: true }), limit);
  // Lazy: xai.js pulls in the AI SDK, which the bot commands otherwise never load.
  const { isPrivateAddress } = await import("./xai.js");
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) throw new Error(`Refusing a URL on a private or local address: ${url.host}`);
  return new Promise((done, fail) => {
    const req = (url.protocol === "http:" ? plainRequest : request)(
      url,
      {
        method,
        headers: { ...headers, ...(data ? { "content-length": String(data.length) } : {}) },
        agent: false,
        signal: limit,
        // The name is still what TLS verifies; only the address is fixed.
        lookup: (_name, options, callback) =>
          options.all ? (callback as (e: null, a: typeof addresses) => void)(null, addresses) : callback(null, addresses[0].address, addresses[0].family),
      },
      done,
    );
    req.on("error", fail);
    req.end(data);
  });
}

/** Uploads data; anything but a 2xx is an error. */
export async function storagePut(url: string, headers: Record<string, string>, data: Buffer, what: string, signal?: AbortSignal): Promise<void> {
  const res = await storageRequest("PUT", url, headers, data, signal);
  res.resume();
  const status = res.statusCode ?? 0;
  if (status < 200 || status > 299) throw new Error(`Upload of ${what} failed (${status})`);
}

/** Downloads at most `max` bytes. `image` is for a picture from anywhere on the web: plain HTTP will do, but it must be one. */
export async function storageGet(url: string, max: number, signal?: AbortSignal, image = false): Promise<Buffer> {
  const res = await storageRequest("GET", url, image ? { "user-agent": "grokbot-cli", accept: "image/*", "accept-encoding": "identity" } : {}, undefined, signal, image);
  const tooBig = () => new Error(`The file is larger than ${max / 1024 / 1024} MB.`);
  try {
    if (res.statusCode !== 200) throw new Error(`Download failed (${res.statusCode})`);
    if (image && !res.headers["content-type"]?.startsWith("image/")) throw new Error(`URL is not an image: ${url}`);
    if (image && !/^(identity)?$/i.test(res.headers["content-encoding"] ?? "")) throw new Error(`The server only sends that image compressed; download it first: ${url}`);
    if (Number(res.headers["content-length"]) > max) throw tooBig();
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of res as AsyncIterable<Buffer>) {
      if ((size += part.length) > max) throw tooBig();
      parts.push(part);
    }
    if (!res.complete) throw new Error("The download broke off.");
    return Buffer.concat(parts);
  } finally {
    res.destroy();
  }
}
