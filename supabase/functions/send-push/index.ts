// Sends one encrypted push notification (RFC 8291 / RFC 8292). Holds no secrets.
// Callers must supply the private key matching PUBLIC_KEY, so only our database can use it.
const PUBLIC_KEY = "BD33NPk1-6-1gk6VC9B4Uf_DgVkoRvjfRWSfqw2eWW-RV1EnBCDE0B9akpqGztS44QG34VwKU4PivaJcaHIEcyM";
const SUBJECT = "https://sudeep0208.github.io/DayByDay/";
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

const text = new TextEncoder();
const decode = (s: string) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const encode = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
function join(...parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
async function hkdf(salt: Uint8Array, secret: Uint8Array, info: Uint8Array, length: number) {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}
async function encrypt(message: Uint8Array, p256dh: string, auth: string) {
  const theirs = decode(p256dh);
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const ours = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const their = await crypto.subtle.importKey("raw", theirs, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: their }, pair.privateKey, 256));
  const secret = await hkdf(decode(auth), shared, join(text.encode("WebPush: info\0"), theirs, ours), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, secret, text.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await hkdf(salt, secret, text.encode("Content-Encoding: nonce\0"), 12);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, join(message, new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, 65]), ours, sealed);
}
const EC = { name: "ECDSA", namedCurve: "P-256" };
const SIGN = { name: "ECDSA", hash: "SHA-256" };
// Returns a signed token, or null when the supplied key is not the partner of PUBLIC_KEY.
async function signToken(d: string, audience: string) {
  try {
    const pub = decode(PUBLIC_KEY);
    const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: encode(pub.slice(1, 33)), y: encode(pub.slice(33)), d }, EC, false, ["sign"]);
    const claims = { aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT };
    const body = [{ typ: "JWT", alg: "ES256" }, claims].map((x) => encode(text.encode(JSON.stringify(x)))).join(".");
    const signature = new Uint8Array(await crypto.subtle.sign(SIGN, key, text.encode(body)));
    const check = await crypto.subtle.importKey("raw", pub, EC, false, ["verify"]);
    return await crypto.subtle.verify(SIGN, check, signature, text.encode(body)) ? `${body}.${encode(signature)}` : null;
  } catch { return null; }
}
const reply = (status: number, result: string) => Response.json({ result }, { status });

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return reply(405, "POST only");
  try {
    const { key, endpoint, p256dh, auth, title, body } = await request.json();
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || !PUSH_HOSTS.some((host) => host.test(url.hostname))) return reply(400, "unknown push service");
    const token = await signToken(String(key), url.origin);
    if (!token) return reply(401, "not allowed");
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `vapid t=${token}, k=${PUBLIC_KEY}`, "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "3600", Urgency: "high" },
      body: await encrypt(text.encode(JSON.stringify({ title, body })), p256dh, auth),
    });
    if (response.ok) return reply(200, "sent");
    if (response.status === 404 || response.status === 410) return reply(410, "subscription expired");
    return reply(502, `push service returned ${response.status}`);
  } catch { return reply(400, "bad request"); }
});
