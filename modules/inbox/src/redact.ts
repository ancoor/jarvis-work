/**
 * Hides things that should never reach an AI model or a task note: access tokens and keys, passwords, one-time
 * codes and card numbers. Applied to every message before it is sent to a model and before a quote is stored.
 * It errs on the side of hiding. A false hit costs a little detail; a miss would leak a secret.
 */
const luhn = (digits: string): boolean => {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
};

const HIDDEN = '[hidden]';

export function redact(text: string): string {
  return text
    // service tokens and keys
    .replace(/\bxox[abposr]-[A-Za-z0-9-]{8,}/g, HIDDEN)
    .replace(/\bxapp-[A-Za-z0-9-]{8,}/g, HIDDEN)
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, HIDDEN)
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, HIDDEN)
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}/g, HIDDEN)
    .replace(/\bAIza[0-9A-Za-z_-]{30,}/g, HIDDEN)
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, HIDDEN)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, `Bearer ${HIDDEN}`)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN)
    // "password: x", "pwd=x", "secret is x", "api key: x"
    .replace(/\b(pass(?:word|wd)?|pwd|secret|api[ _-]?key|token|credentials?)\b(\s*(?:is|:|=)\s*)(\S+)/gi, (_m, k: string, sep: string) => `${k}${sep}${HIDDEN}`)
    // one-time codes: "otp 123456", "code is 4821", "verification code: 123456", "pin 1234"
    .replace(/\b(otp|one[- ]time (?:code|password)|verification code|security code|passcode|pin|2fa code|code)\b(\s*(?:is|:|=|-)?\s*)(\d{4,8})\b/gi, (_m, k: string, sep: string) => `${k}${sep}${HIDDEN}`)
    // card numbers (13-19 digits, spaces or dashes allowed) that pass the Luhn check
    .replace(/\b\d(?:[ -]?\d){12,18}\b/g, (m) => (luhn(m.replace(/\D/g, '')) ? HIDDEN : m))
    // Indian PAN
    .replace(/\b[A-Z]{5}[0-9]{4}[A-Z]\b/g, HIDDEN)
    // long opaque strings that look like secrets (hex or base64, 32+ chars, no spaces)
    .replace(/\b[A-Fa-f0-9]{40,}\b/g, HIDDEN)
    .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}(?=\s|$)/g, (m) => (/[0-9]/.test(m) && /[A-Za-z]/.test(m) ? HIDDEN : m));
}
