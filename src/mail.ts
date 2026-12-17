import type { Config } from "./config.js";

/** Plain transactional email: sign-in links and invites. Sent through Resend's HTTP API. */
export interface Mail { to: string; subject: string; text: string; button?: { label: string; url: string } }
export interface Mailer { enabled: boolean; send(m: Mail): Promise<void> }

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** A calm, plain email that reads fine in every mail app. */
export function mailHtml(c: Config, m: Mail) {
  const paras = m.text.split(/\n{2,}/).map((p) => `<p style="margin:0 0 16px">${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
  const btn = m.button
    ? `<p style="margin:24px 0"><a href="${esc(m.button.url)}" style="background:#2f6fde;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;display:inline-block;font-weight:600">${esc(m.button.label)}</a></p>
<p style="margin:0 0 16px;color:#787774;font-size:13px">Or paste this link into your browser:<br><span style="word-break:break-all">${esc(m.button.url)}</span></p>`
    : "";
  return `<!doctype html><html><body style="margin:0;background:#f7f6f3;padding:32px 16px;font:15px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#37352f">
<div style="max-width:480px;margin:0 auto;background:#fff;border:1px solid #e9e9e7;border-radius:12px;padding:28px">
<p style="margin:0 0 20px;font-weight:600">${esc(c.APP_NAME)}</p>${paras}${btn}</div></body></html>`;
}

export function createMailer(c: Config, fetchImpl: typeof fetch = fetch): Mailer {
  if (c.RESEND_API_KEY && c.EMAIL_FROM) {
    return {
      enabled: true,
      async send(m) {
        const r = await fetchImpl("https://api.resend.com/emails", {
          method: "POST",
          headers: { authorization: `Bearer ${c.RESEND_API_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            from: c.EMAIL_FROM, to: [m.to], subject: m.subject,
            text: m.text + (m.button ? `\n\n${m.button.label}: ${m.button.url}` : ""),
            html: mailHtml(c, m),
          }),
        });
        if (!r.ok) throw new Error(`Email not sent (Resend answered ${r.status}): ${(await r.text().catch(() => "")).slice(0, 300)}`);
      },
    };
  }
  if (c.DEV_AUTH) {
    // Local development: print the email instead of sending it.
    return { enabled: true, async send(m) { console.log(`[mail] to ${m.to}: ${m.subject}\n${m.text}${m.button ? `\n${m.button.url}` : ""}`); } };
  }
  return { enabled: false, async send() {} };
}
