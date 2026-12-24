/**
 * Credential forms table for redactSecretsInText / redactUrlError (src/solana/redact-url.ts).
 * Follow-up of keeper #498, which found its error redactor leaking keys written as
 * `{"x-api-key":"K"}`, `{ apiKey: 'K' }`, `token: K`, `key = K`. The SDK redactor is URL-anchored
 * (it masks the secret parts of the URL it was given wherever they appear), so every #498 form is
 * checked here with the key taken from the URL, plus re-encoded echoes: JSON `\/` slashes,
 * percent-encoding (upper/lower hex, double, form-encoded, WHATWG href), header dumps, upper-case
 * host/scheme and the key in the path. Fake keys only, no network.
 */
import { describe, it, expect } from "vitest";
import { inspect } from "node:util";
import { redactSecretsInText, redactUrlError } from "../src/solana/redact-url.js";

/** Fake keys: a uuid-style key (Helius/Triton) and a base64-style key with `+ / = ~ ' ( )`. */
const KEYS = {
  uuid: "fake0000-1111-2222-3333-444455556666",
  b64: "FAKEab+cd/ef=gh~ij'kl(mn)op",
} as const;

/** Where the key sits in the configured URL. Raw query keeps `+ / =` unencoded, as users paste it. */
const PLACES: Record<string, (k: string) => string> = {
  queryEncoded: (k) => `https://rpc.example/?api-key=${encodeURIComponent(k)}`,
  queryRaw: (k) => `https://rpc.example/?api-key=${k}`,
  path: (k) => `https://rpc.example/v2/${encodeURIComponent(k)}`,
  userinfo: (k) => `https://u:${encodeURIComponent(k)}@rpc.example/`,
};

const lowerHex = (s: string) => s.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
const jsonSlash = (s: string) => s.replace(/\//g, "\\/");

/** How the key (or the URL) shows up in a message, log line or response body. */
const FORMS: Record<string, (k: string, url: string) => string> = {
  // keeper #498 forms
  jsonQuotedHeader: (k) => `{"x-api-key":"${k}"}`,
  objectLiteral: (k) => `{ apiKey: '${k}' }`,
  tokenColon: (k) => `token: ${k}`,
  keySpacedEquals: (k) => `key = ${k}`,
  // forms named in this job
  apiKeyColon: (k) => `api-key: ${k}`,
  apiKeyQuotedEquals: (k) => `apiKey="${k}"`,
  headersInspect: (k) => inspect(new Headers({ "x-api-key": k })),
  authHeaderInspect: (k) => inspect({ headers: { Authorization: `Bearer ${k}` } }),
  jsonBody: (k) => JSON.stringify({ error: "unauthorized", key: k }),
  jsonEscapedSlashesKey: (k) => jsonSlash(JSON.stringify({ key: k })),
  jsonEscapedSlashesUrl: (_k, url) => jsonSlash(JSON.stringify({ url })),
  percentUpper: (k) => encodeURIComponent(k),
  percentLower: (k) => lowerHex(encodeURIComponent(k)),
  percentDouble: (k) => encodeURIComponent(encodeURIComponent(k)),
  formEncoded: (k) => new URLSearchParams({ key: k }).toString(),
  hrefNormalized: (_k, url) => new URL(url).href,
  upperCaseHost: (_k, url) => url.replace("rpc.example", "RPC.EXAMPLE"),
  upperCaseScheme: (_k, url) => url.replace("https://", "HTTPS://"),
  cannotGetPath: (k) => `Cannot GET /v2/${k}`,
};

/** Every 10-char window of the key: any one left in the text is a leak. */
const windowsCache = new Map<string, string[]>();
function windows(k: string): string[] {
  let w = windowsCache.get(k);
  if (!w) {
    w = Array.from({ length: k.length - 9 }, (_, i) => k.slice(i, i + 10));
    windowsCache.set(k, w);
  }
  return w;
}

/** The text with JSON `\/` undone and percent-encoding undone (repeatedly, any hex case). */
function decodedViews(text: string): string[] {
  const views = [text, text.replace(/\\\//g, "/")];
  for (const base of [...views]) {
    let s = base;
    for (let i = 0; i < 3; i++) {
      s = s.replace(/%[0-9a-fA-F]{2}/g, (m) => String.fromCharCode(parseInt(m.slice(1), 16)));
      views.push(s, s.replace(/\+/g, " "));
    }
  }
  return [...new Set(views)];
}

function leaked(text: string, k: string): boolean {
  // One haystack: views joined by NUL, which no 10-char key window contains, so a window
  // matches the joined text iff it matches some single view.
  const hay = decodedViews(text).join("\0");
  const keyViews = [k, k.replace(/\+/g, " ")];
  return keyViews.some((kv) => windows(kv).some((w) => hay.includes(w)));
}

interface Row {
  key: string;
  place: string;
  form: string;
  text: string;
  url: string;
  k: string;
}

const ROWS: Row[] = Object.entries(KEYS).flatMap(([key, k]) =>
  Object.entries(PLACES).flatMap(([place, mkUrl]) =>
    Object.entries(FORMS).map(([form, mk]) => {
      const url = mkUrl(k);
      return { key, place, form, url, k, text: `RPC error: ${mk(k, url)} (retrying)` };
    }),
  ),
);

describe("redact-url: credential forms table (keeper #498 follow-up)", () => {
  it("the test oracle sees the unredacted key in every row", () => {
    for (const r of ROWS) expect(leaked(r.text, r.k), `${r.key}/${r.place}/${r.form}`).toBe(true);
  });

  it.each(ROWS.map((r) => [`${r.key} ${r.place} ${r.form}`, r] as const))(
    "redactSecretsInText masks %s",
    (_name, r) => {
      const out = redactSecretsInText(r.text, r.url);
      expect(leaked(out, r.k), out).toBe(false);
    },
  );

  it.each(ROWS.map((r) => [`${r.key} ${r.place} ${r.form}`, r] as const))(
    "redactUrlError masks %s in message, stack and cause",
    (_name, r) => {
      // Each stack is formatted through vitest's source-map hook (~1.5 ms per frame-heavy stack);
      // two real frames keep the text-bearing header and a frame line while cutting that cost.
      const limit = Error.stackTraceLimit;
      Error.stackTraceLimit = 2;
      let err: Error;
      try {
        err = new Error(r.text, { cause: new Error(`at ${r.text}`) });
      } finally {
        Error.stackTraceLimit = limit;
      }
      const out = redactUrlError(err, r.url) as Error;
      const all = `${out.message}\n${out.stack ?? ""}\n${(out.cause as Error).message}`;
      expect(leaked(all, r.k), all).toBe(false);
    },
  );

  it("keeps the non-secret text around the key", () => {
    const k = KEYS.b64;
    const out = redactSecretsInText(`{"x-api-key":"${lowerHex(encodeURIComponent(k))}"} status 401`, PLACES.queryRaw(k));
    expect(out).toBe(`{"x-api-key":"***"} status 401`);
  });

  it("matches `.` literally, a space as %20, masks parts with no plain char, keeps a backslash before the key", () => {
    expect(redactSecretsInText("a.b%7Ec.d aXb~c.d", "https://h.example/?key=a.b~c.d")).toBe("*** aXb~c.d");
    expect(redactSecretsInText("x ab%20cd%7Eef y", "https://h.example/?key=ab+cd~ef")).toBe("x *** y");
    expect(redactSecretsInText("x %7e%7E~~ y", "https://h.example/?key=~~~~")).toBe("x *** y");
    expect(redactSecretsInText("x \\\\abcd~efg y", "https://h.example/?key=abcd~efg")).toBe("x \\\\*** y");
    expect(redactSecretsInText(`{"k":"ab\\"cd\\/ef"}`, `https://h.example/?key=${encodeURIComponent('ab"cd/ef')}`)).toBe(
      `{"k":"***"}`,
    );
  });

  it("a secret full of backslashes does not backtrack exponentially on a near-miss", () => {
    const key = "\\a".repeat(40) + "Z";
    const t = performance.now();
    const text = "\\\\a".repeat(40) + "Y";
    expect(redactSecretsInText(text, `https://h.example/?key=${encodeURIComponent(key)}`)).toBe(text);
    expect(performance.now() - t).toBeLessThan(2000);
  });
});
