// The sign-in code email. Not the notification template: that one is built
// round a button, and this has none on purpose. A link would open in the
// wrong browser from the installed app, and mail scanners open links.

import { escapeHtml } from '@/lib/email/template'
import { CODE_MINUTES } from './login-code'

export function renderLoginCodeEmail(code: string): { subject: string; html: string; text: string } {
  const safe = escapeHtml(code)
  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"
  const expiry = `It works once, for ${CODE_MINUTES} minutes.`
  const warning = 'If you didn’t ask for it, ignore this email. LinkUp Golf will never ask you for this code.'
  return {
    subject: `${code} is your LinkUp Golf sign-in code`,
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head>
<body style="margin:0;padding:0;background-color:#F8F8FC;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="padding:40px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;background-color:#FFFFFF;border:1px solid #DDE5F5;border-radius:14px;"><tr><td style="padding:28px 26px;${font};">
<p style="margin:0 0 16px;font-size:19px;font-weight:600;color:#001040;">Your LinkUp Golf sign-in code</p>
<p style="margin:0 0 16px;font-size:34px;font-weight:700;letter-spacing:6px;color:#002669;">${safe}</p>
<p style="margin:0 0 12px;font-size:15px;line-height:24px;color:#555355;">Type it on the LinkUp Golf sign-in screen. ${expiry}</p>
<p style="margin:0;font-size:13px;line-height:20px;color:#8A8894;">${warning}</p>
</td></tr></table></td></tr></table></body></html>`,
    text: `Your LinkUp Golf sign-in code is ${code}\n\nType it on the LinkUp Golf sign-in screen. ${expiry}\n\n${warning}`,
  }
}
