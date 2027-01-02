/**
 * Transactional HTTP e-mail delivery service for Dataview account verification,
 * e-mail changes, and password resets.
 *
 * Supports Resend, Mailgun, Postmark, and custom HTTP webhooks via native `fetch`,
 * with an automatic local development fallback (stdout + gitignored `dev_outbox.jsonl`)
 * whenever no live provider key is configured.
 *
 * @module core/server/auth_email_service
 */

import fs from 'fs'
import path from 'path'
import type { AuthEmailProvider } from '../framework/config/auth_types.ts'
import type { ServerAuthConfig } from './auth_config_loader.ts'

export type AuthEmailPurpose = 'change_email' | 'reset_password' | 'verify_email'

export interface SendAuthEmailOptions {
  code: string
  config: ServerAuthConfig
  display_name: string
  expires_minutes: number
  locale?: string
  purpose: AuthEmailPurpose
  root_dir: string
  to_email: string
  verify_url: string
}

export interface SendAuthEmailResult {
  delivered: boolean
  dev_code?: string
  dev_link?: string
  error?: string
  mode: AuthEmailProvider
}

interface EmailCopy {
  action_label: string
  code_label: string
  expires_note: string
  heading: string
  ignore_note: string
  intro: string
  subject: string
}

let EMAIL_FETCH_TIMEOUT_MS = 12000


/**
 * Escapes HTML special characters for safe interpolation inside e-mail markup.
 *
 * @param {string} arg0_value
 *
 * @returns {string}
 */
function escapeHtml (arg0_value: string): string {
  //Convert from parameters
  let value = String(arg0_value || '')

  //Return statement
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}


/**
 * Resolves localised e-mail copy (EN-GB, FR, DE) for a verification or reset message.
 *
 * @param {AuthEmailPurpose} arg0_purpose
 * @param {string} arg1_locale
 * @param {number} arg2_expires_minutes
 *
 * @returns {EmailCopy}
 */
function getEmailCopy (
  arg0_purpose: AuthEmailPurpose,
  arg1_locale: string,
  arg2_expires_minutes: number
): EmailCopy {
  //Convert from parameters
  let expires_minutes = arg2_expires_minutes
  let locale = String(arg1_locale || 'en-GB').toLowerCase()
  let purpose = arg0_purpose

  //Function body
  if (locale.startsWith('fr')) {
    if (purpose === 'change_email') {
      return {
        action_label: 'Confirmer la nouvelle adresse e-mail',
        code_label: 'Votre code de vérification :',
        expires_note: `Ce code et ce lien expirent dans ${expires_minutes} minutes.`,
        heading: 'Confirmer votre nouvelle adresse e-mail',
        ignore_note: "Si vous n'avez pas demandé ce changement, vous pouvez ignorer cet e-mail.",
        intro: 'Utilisez le code ou le bouton ci-dessous pour vérifier votre nouvelle adresse e-mail sur Confoederatio Dataview.',
        subject: 'Confoederatio Dataview : Vérifiez votre nouvelle adresse e-mail',
      }
    }
    if (purpose === 'reset_password') {
      return {
        action_label: 'Réinitialiser le mot de passe',
        code_label: 'Votre code de réinitialisation :',
        expires_note: `Ce code et ce lien expirent dans ${expires_minutes} minutes.`,
        heading: 'Réinitialisation du mot de passe',
        ignore_note: "Si vous n'avez pas demandé cette réinitialisation, vous pouvez ignorer cet e-mail.",
        intro: 'Utilisez le code ou le bouton ci-dessous pour choisir un nouveau mot de passe pour votre compte Confoederatio Dataview.',
        subject: 'Confoederatio Dataview : Code de réinitialisation du mot de passe',
      }
    }
    return {
      action_label: 'Vérifier mon adresse e-mail',
      code_label: 'Votre code de vérification :',
      expires_note: `Ce code et ce lien expirent dans ${expires_minutes} minutes.`,
      heading: 'Vérifiez votre compte Dataview',
      ignore_note: "Si vous n'avez pas créé de compte sur Confoederatio Dataview, vous pouvez ignorer cet e-mail.",
      intro: 'Saisissez le code à 6 chiffres dans Dataview ou cliquez sur le bouton ci-dessous pour activer votre compte Dataview.',
      subject: 'Confoederatio Dataview : Vérifiez votre adresse e-mail',
    }
  }

  if (locale.startsWith('de')) {
    if (purpose === 'change_email') {
      return {
        action_label: 'Neue E-Mail-Adresse bestätigen',
        code_label: 'Ihr Bestätigungscode:',
        expires_note: `Dieser Code und Link verfallen in ${expires_minutes} Minuten.`,
        heading: 'Neue E-Mail-Adresse bestätigen',
        ignore_note: 'Falls Sie diese Änderung nicht angefordert haben, können Sie diese E-Mail ignorieren.',
        intro: 'Verwenden Sie den Code oder die Schaltfläche unten, um Ihre neue E-Mail-Adresse bei Confoederatio Dataview zu bestätigen.',
        subject: 'Confoederatio Dataview: Neue E-Mail-Adresse bestätigen',
      }
    }
    if (purpose === 'reset_password') {
      return {
        action_label: 'Passwort zurücksetzen',
        code_label: 'Ihr Rücksetzcode:',
        expires_note: `Dieser Code und Link verfallen in ${expires_minutes} Minuten.`,
        heading: 'Passwort zurücksetzen',
        ignore_note: 'Falls Sie dies nicht angefordert haben, können Sie diese E-Mail ignorieren.',
        intro: 'Verwenden Sie den Code oder die Schaltfläche unten, um ein neues Passwort für Ihr Confoederatio-Dataview-Konto festzulegen.',
        subject: 'Confoederatio Dataview: Passwort zurücksetzen',
      }
    }
    return {
      action_label: 'E-Mail-Adresse bestätigen',
      code_label: 'Ihr Bestätigungscode:',
      expires_note: `Dieser Code und Link verfallen in ${expires_minutes} Minuten.`,
      heading: 'Dataview-Konto bestätigen',
      ignore_note: 'Falls Sie kein Konto bei Confoederatio Dataview erstellt haben, können Sie diese E-Mail ignorieren.',
      intro: 'Geben Sie den 6-stelligen Code in Dataview ein oder klicken Sie auf die Schaltfläche unten, um Ihr Dataview-Konto zu aktivieren.',
      subject: 'Confoederatio Dataview: E-Mail-Adresse bestätigen',
    }
  }

  if (purpose === 'change_email') {
    return {
      action_label: 'Verify new e-mail address',
      code_label: 'Your verification code:',
      expires_note: `This code and link expire in ${expires_minutes} minutes.`,
      heading: 'Confirm your new e-mail address',
      ignore_note: 'If you did not request this change, you can safely ignore this e-mail.',
      intro: 'Enter the 6-digit code in Dataview or click the button below to confirm your new e-mail address.',
      subject: 'Confoederatio Dataview: Verify your new e-mail address',
    }
  }
  if (purpose === 'reset_password') {
    return {
      action_label: 'Reset password',
      code_label: 'Your reset code:',
      expires_note: `This code and link expire in ${expires_minutes} minutes.`,
      heading: 'Reset your Dataview password',
      ignore_note: 'If you did not request a password reset, you can safely ignore this e-mail.',
      intro: 'Enter the 6-digit code in Dataview or click the button below to choose a new password.',
      subject: 'Confoederatio Dataview: Password reset code',
    }
  }

  //Return statement
  return {
    action_label: 'Verify e-mail address',
    code_label: 'Your verification code:',
    expires_note: `This code and link expire in ${expires_minutes} minutes.`,
    heading: 'Verify your Dataview account',
    ignore_note: 'If you did not register an account on Confoederatio Dataview, you can safely ignore this e-mail.',
    intro: 'Enter the 6-digit code in Dataview or click the button below to verify your e-mail address and activate your Dataview account.',
    subject: 'Confoederatio Dataview: Verify your e-mail address',
  }
}


/**
 * Builds both plaintext and clean styled HTML bodies for an authentication e-mail.
 *
 * @param {EmailCopy} arg0_copy
 * @param {string} arg1_code
 * @param {string} arg2_verify_url
 *
 * @returns {{ html: string; text: string }}
 */
function renderEmailBodies (
  arg0_copy: EmailCopy,
  arg1_code: string,
  arg2_verify_url: string
): { html: string; text: string } {
  //Convert from parameters
  let code = arg1_code
  let copy = arg0_copy
  let verify_url = arg2_verify_url

  //Declare local instance variables
  let html: string
  let text: string

  //Function body
  text = [
    copy.heading,
    '',
    copy.intro,
    '',
    `${copy.code_label} ${code}`,
    '',
    `${copy.action_label}: ${verify_url}`,
    '',
    copy.expires_note,
    copy.ignore_note,
  ].join('\n')

  html = [
    '<!doctype html>',
    '<html><body style="margin:0;padding:24px;background:#111111;color:#ffffff;font-family:Karla,Arial,sans-serif;">',
    '<div style="max-width:480px;margin:0 auto;background:#232323;border:1px solid rgba(255,255,255,0.18);padding:24px;">',
    `<div style="font-size:12px;letter-spacing:1.2px;text-transform:uppercase;color:rgba(255,255,255,0.65);margin-bottom:8px;">Confoederatio Dataview</div>`,
    `<h1 style="margin:0 0 12px 0;font-size:18px;font-weight:700;color:#ffffff;">${escapeHtml(copy.heading)}</h1>`,
    `<p style="margin:0 0 18px 0;font-size:14px;line-height:1.5;color:rgba(255,255,255,0.8);">${escapeHtml(copy.intro)}</p>`,
    `<div style="font-size:12px;color:rgba(255,255,255,0.65);margin-bottom:6px;">${escapeHtml(copy.code_label)}</div>`,
    `<div style="background:#111111;border:1px solid rgba(255,255,255,0.2);padding:12px 16px;font-size:26px;font-weight:700;letter-spacing:6px;text-align:center;color:#ffffff;margin-bottom:20px;font-family:monospace;">${escapeHtml(code)}</div>`,
    `<div style="margin-bottom:20px;"><a href="${escapeHtml(verify_url)}" style="display:inline-block;background:#c82828;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:10px 18px;">${escapeHtml(copy.action_label)}</a></div>`,
    `<p style="margin:0 0 8px 0;font-size:12px;color:rgba(255,255,255,0.65);">${escapeHtml(copy.expires_note)}</p>`,
    `<p style="margin:0;font-size:12px;color:rgba(255,255,255,0.5);">${escapeHtml(copy.ignore_note)}</p>`,
    '</div></body></html>',
  ].join('')

  //Return statement
  return { html: html, text: text }
}


/**
 * Resolves the effective delivery mode, falling back cleanly to `dev` when provider
 * credentials are absent.
 *
 * @param {ServerAuthConfig} arg0_config
 *
 * @returns {AuthEmailProvider}
 */
function resolveEffectiveProvider (arg0_config: ServerAuthConfig): AuthEmailProvider {
  //Convert from parameters
  let config = arg0_config

  //Declare local instance variables
  let provider = config.email.provider
  let has_key = config.secrets.email_api_key.trim().length > 0

  //Function body
  if (provider === 'resend' && has_key)
    return 'resend'
  if (provider === 'postmark' && has_key)
    return 'postmark'
  if (provider === 'mailgun' && has_key && config.email.mailgun_domain.trim().length > 0)
    return 'mailgun'
  if (provider === 'webhook' && config.email.webhook_url.trim().length > 0)
    return 'webhook'

  //Return statement
  return 'dev'
}


/**
 * Sends a verification or password-reset e-mail via the configured transactional HTTP API
 * (Resend, Mailgun, Postmark, or generic webhook), or writes to the local dev outbox.
 *
 * @param {SendAuthEmailOptions} arg0_options
 *
 * @returns {Promise<SendAuthEmailResult>}
 */
export async function sendAuthEmailAsync (
  arg0_options: SendAuthEmailOptions
): Promise<SendAuthEmailResult> {
  //Convert from parameters
  let options = arg0_options
  let code = options.code
  let config = options.config
  let expires_minutes = options.expires_minutes
  let locale = options.locale || 'en-GB'
  let purpose = options.purpose
  let root_dir = options.root_dir
  let to_email = options.to_email
  let verify_url = options.verify_url

  //Declare local instance variables
  let copy = getEmailCopy(purpose, locale, expires_minutes)
  let bodies = renderEmailBodies(copy, code, verify_url)
  let from_header = config.email.from_name
    ? `${config.email.from_name} <${config.email.from_email}>`
    : config.email.from_email
  let mode = resolveEffectiveProvider(config)

  //Function body
  if (mode === 'dev') {
    let outbox_dir = path.resolve(root_dir, config.store_dir)
    let outbox_file = path.join(outbox_dir, 'dev_outbox.jsonl')
    try {
      fs.mkdirSync(outbox_dir, { recursive: true })
      let record = JSON.stringify({
        code: code,
        created_at: new Date().toISOString(),
        from: from_header,
        purpose: purpose,
        subject: copy.subject,
        to: to_email,
        verify_url: verify_url,
      })
      fs.appendFileSync(outbox_file, `${record}\n`, 'utf-8')
    } catch (arg0_err) {
      console.error('[AuthEmail] Failed writing dev_outbox.jsonl:', arg0_err)
    }
    console.log(
      `[AuthEmail:DEV] purpose=${purpose} to=${to_email} code=${code} link=${verify_url}`
    )
    return {
      delivered: true,
      dev_code: code,
      dev_link: verify_url,
      mode: 'dev',
    }
  }

  try {
    let response: Response

    if (mode === 'resend') {
      let body_payload: Record<string, any> = {
        from: from_header,
        html: bodies.html,
        subject: copy.subject,
        text: bodies.text,
        to: [to_email],
      }
      if (config.email.reply_to)
        body_payload.reply_to = config.email.reply_to

      response = await fetch('https://api.resend.com/emails', {
        body: JSON.stringify(body_payload),
        headers: {
          Authorization: `Bearer ${config.secrets.email_api_key}`,
          'Content-Type': 'application/json',
        },
        method: 'POST',
        signal: AbortSignal.timeout(EMAIL_FETCH_TIMEOUT_MS),
      })
    } else if (mode === 'mailgun') {
      let mg_base = (config.email.mailgun_region === 'eu')
        ? 'https://api.eu.mailgun.net'
        : 'https://api.mailgun.net'
      let mg_url = `${mg_base}/v3/${encodeURIComponent(config.email.mailgun_domain)}/messages`
      let form = new URLSearchParams()
      form.set('from', from_header)
      form.set('to', to_email)
      form.set('subject', copy.subject)
      form.set('text', bodies.text)
      form.set('html', bodies.html)
      if (config.email.reply_to)
        form.set('h:Reply-To', config.email.reply_to)

      let basic_auth = Buffer.from(`api:${config.secrets.email_api_key}`, 'utf-8').toString('base64')
      response = await fetch(mg_url, {
        body: form.toString(),
        headers: {
          Authorization: `Basic ${basic_auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        method: 'POST',
        signal: AbortSignal.timeout(EMAIL_FETCH_TIMEOUT_MS),
      })
    } else if (mode === 'postmark') {
      let pm_payload: Record<string, any> = {
        From: from_header,
        HtmlBody: bodies.html,
        MessageStream: config.email.postmark_message_stream || 'outbound',
        Subject: copy.subject,
        TextBody: bodies.text,
        To: to_email,
      }
      if (config.email.reply_to)
        pm_payload.ReplyTo = config.email.reply_to

      response = await fetch('https://api.postmarkapp.com/email', {
        body: JSON.stringify(pm_payload),
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Postmark-Server-Token': config.secrets.email_api_key,
        },
        method: 'POST',
        signal: AbortSignal.timeout(EMAIL_FETCH_TIMEOUT_MS),
      })
    } else {
      let wh_headers: Record<string, string> = {
        'Content-Type': 'application/json',
      }
      if (config.secrets.email_webhook_secret)
        wh_headers.Authorization = `Bearer ${config.secrets.email_webhook_secret}`

      response = await fetch(config.email.webhook_url, {
        body: JSON.stringify({
          code: code,
          expires_minutes: expires_minutes,
          from: from_header,
          html: bodies.html,
          locale: locale,
          purpose: purpose,
          subject: copy.subject,
          text: bodies.text,
          to: to_email,
          verify_url: verify_url,
        }),
        headers: wh_headers,
        method: 'POST',
        signal: AbortSignal.timeout(EMAIL_FETCH_TIMEOUT_MS),
      })
    }

    if (!response.ok) {
      let err_text = ''
      try {
        err_text = (await response.text()).slice(0, 300)
      } catch {}
      console.error(`[AuthEmail] ${mode} API returned HTTP ${response.status}: ${err_text}`)
      return {
        delivered: false,
        error: `E-mail provider responded with HTTP ${response.status}`,
        mode: mode,
      }
    }

    //Return statement
    return {
      delivered: true,
      mode: mode,
    }
  } catch (arg0_err: any) {
    console.error(`[AuthEmail] Failed delivering e-mail via ${mode}:`, arg0_err)
    return {
      delivered: false,
      error: arg0_err?.message || 'E-mail delivery failed',
      mode: mode,
    }
  }
}
