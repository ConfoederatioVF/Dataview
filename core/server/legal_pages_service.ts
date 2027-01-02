/**
 * Static server-rendered Privacy Policy (`/privacy`) and Terms of Service (`/terms`)
 * HTML pages for Confoederatio Dataview.
 *
 * Served directly with zero JavaScript required (`200 OK`, `text/html; charset=utf-8`)
 * so both users and Google OAuth Brand Verification crawlers can inspect them cleanly.
 *
 * @module core/server/legal_pages_service
 */

import fs from 'fs'
import path from 'path'
import type { OgMetaBundle } from './og_meta_service.ts'

export type LegalPageKind = 'about' | 'privacy' | 'terms'

let LEGAL_LAST_UPDATED = '2 January 2027'
let LEGAL_CONTACT_EMAIL = 'vf@confoederatio.org'
let cached_logo_data_uri: string | null = null


/**
 * Reads and caches the Confoederatio 64x64 PNG icon as a base64 data URI so static
 * legal pages display the logo cleanly in both `vite dev` and `vite preview`.
 *
 * @param {string} [arg0_root_dir]
 *
 * @returns {string}
 */
function getConfoederatioLogoDataUri (arg0_root_dir?: string): string {
  //Convert from parameters
  let root_dir = arg0_root_dir ? path.resolve(arg0_root_dir) : process.cwd()

  //Guard clauses
  if (cached_logo_data_uri !== null)
    return cached_logo_data_uri

  //Function body
  let candidates = [
    path.join(root_dir, 'gfx', 'interface', 'logos', 'confoederatio_icon_64x64.png'),
    path.join(root_dir, 'gfx', 'interface', 'logos', 'confoederatio_icon_128x128.png'),
    path.join(root_dir, 'gfx', 'interface', 'logos', 'confoederatio_icon_32x32.png'),
  ]
  for (let i = 0; i < candidates.length; i++) {
    try {
      if (fs.existsSync(candidates[i])) {
        let b64 = fs.readFileSync(candidates[i]).toString('base64')
        cached_logo_data_uri = `data:image/png;base64,${b64}`
        return cached_logo_data_uri
      }
    } catch {}
  }
  cached_logo_data_uri = ''

  //Return statement
  return cached_logo_data_uri
}


/**
 * Renders a standards-compliant `robots.txt` explicitly allowing crawlers to inspect
 * the home page, Privacy Policy, and Terms of Service while excluding private admin/account endpoints.
 *
 * @returns {string}
 */
export function renderRobotsTxt (): string {
  //Return statement
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /about',
    'Allow: /privacy',
    'Allow: /terms',
    'Disallow: /api/admin/',
    'Disallow: /api/auth/account/',
    '',
  ].join('\n')
}


/**
 * Renders a complete, zero-JS static HTML overview of Confoederatio Dataview tailored
 * for Google verification and search crawlers (`Googlebot`, `Google-Safety`, `APIs-Google`,
 * `Google-InspectionTool`, etc.), accurately presenting the app name, public no-login
 * access, historical GIS purpose, optional Google Sign-In scopes, OpenGraph tags,
 * WebApplication JSON-LD schema, and links to `/privacy` and `/terms`.
 *
 * @param {OgMetaBundle} arg0_meta
 * @param {string} [arg1_origin]
 * @param {string} [arg2_root_dir]
 *
 * @returns {string}
 */
export function renderGoogleCrawlerHomeHtml (
  arg0_meta: OgMetaBundle,
  arg1_origin?: string,
  arg2_root_dir?: string
): string {
  //Convert from parameters
  let meta = arg0_meta
  let origin = String(arg1_origin || 'https://dataview.confoederatio.org').replace(/\/+$/, '')
  let root_dir = arg2_root_dir

  //Declare local instance variables
  let contact_href = `mailto:${LEGAL_CONTACT_EMAIL}`
  let escaped_desc = escapeHtml(
    'Confoederatio Dataview is a free, publicly accessible interactive historical GIS and statistical atlas exploring historical borders, city populations, demographics, and national accounts from 10000BC to the present. No sign-in is required to browse.'
  )
  let escaped_img = escapeHtml(meta.image_url)
  let escaped_img_alt = escapeHtml(meta.image_alt)
  let escaped_og_desc = escapeHtml(meta.description)
  let escaped_title = escapeHtml(meta.title || 'Confoederatio Dataview')
  let escaped_url = escapeHtml(meta.url || origin)
  let json_ld = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    applicationCategory: 'EducationalApplication',
    description: 'Confoederatio Dataview is a free, publicly accessible interactive historical GIS and statistical atlas covering world borders, historical settlements, demographics, and national accounts from 10000BC to Now. No login is required to browse public datasets.',
    isAccessibleForFree: true,
    name: 'Confoederatio Dataview',
    operatingSystem: 'Any',
    publisher: {
      '@type': 'Organization',
      name: 'Confoederatio',
      url: 'https://confoederatio.org',
    },
    url: origin,
  })
  let logo_data_uri = getConfoederatioLogoDataUri(root_dir)
  let secure_img_line = meta.image_url.startsWith('https://')
    ? `  <meta property="og:image:secure_url" content="${escaped_img}">`
    : ''

  //Return statement
  return [
    '<!doctype html>',
    '<html lang="en" class="dark">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '  <title>Confoederatio Dataview</title>',
    `  <meta name="description" content="${escaped_desc}">`,
    `  <meta name="theme-color" content="${escapeHtml(meta.theme_color)}">`,
    '  <meta property="og:type" content="website">',
    `  <meta property="og:site_name" content="${escapeHtml(meta.site_name || 'Confoederatio')}">`,
    `  <meta property="og:title" content="${escaped_title}">`,
    `  <meta property="og:description" content="${escaped_og_desc}">`,
    `  <meta property="og:image" content="${escaped_img}">`,
    ...(secure_img_line ? [secure_img_line] : []),
    '  <meta property="og:image:type" content="image/jpeg">',
    `  <meta property="og:image:width" content="${meta.image_width}">`,
    `  <meta property="og:image:height" content="${meta.image_height}">`,
    `  <meta property="og:image:alt" content="${escaped_img_alt}">`,
    `  <meta property="og:url" content="${escaped_url}">`,
    `  <meta name="twitter:card" content="${escapeHtml(meta.twitter_card)}">`,
    `  <meta name="twitter:title" content="${escaped_title}">`,
    `  <meta name="twitter:description" content="${escaped_og_desc}">`,
    `  <meta name="twitter:image" content="${escaped_img}">`,
    `  <meta name="twitter:image:alt" content="${escaped_img_alt}">`,
    `  <link rel="canonical" href="${escaped_url}">`,
    ...(logo_data_uri ? [`  <link rel="icon" type="image/png" href="${logo_data_uri}">`] : []),
    `  <script type="application/ld+json">${json_ld}</script>`,
    '  <style>',
    '    * { box-sizing: border-box; }',
    '    body {',
    '      margin: 0;',
    '      padding: 32px 16px 56px;',
    '      background: #09090b;',
    '      color: rgba(255, 255, 255, 0.86);',
    "      font-family: 'Karla', system-ui, -apple-system, sans-serif;",
    '      font-size: 15px;',
    '      line-height: 1.6;',
    '    }',
    '    .container {',
    '      max-width: 780px;',
    '      margin: 0 auto;',
    '      background: #18181b;',
    '      border: 1px solid rgba(255, 255, 255, 0.14);',
    '    }',
    '    header {',
    '      padding: 18px 24px;',
    '      border-bottom: 1px solid rgba(255, 255, 255, 0.14);',
    '      display: flex;',
    '      align-items: center;',
    '      justify-content: space-between;',
    '      gap: 16px;',
    '      flex-wrap: wrap;',
    '    }',
    '    .brand {',
    '      display: inline-flex;',
    '      align-items: center;',
    '      gap: 10px;',
    '      color: #ffffff;',
    '      text-decoration: none;',
    '      font-weight: 700;',
    '      font-size: 16px;',
    '      letter-spacing: 0.04em;',
    '    }',
    '    .brand img { width: 28px; height: 28px; display: block; }',
    '    nav { display: flex; align-items: center; gap: 14px; font-size: 13px; }',
    '    nav a { color: rgba(255, 255, 255, 0.78); text-decoration: none; }',
    '    nav a:hover { color: #ffffff; text-decoration: underline; }',
    '    main { padding: 24px; }',
    '    h1 { margin: 0 0 8px; font-size: 24px; color: #ffffff; }',
    '    .lead { margin: 0 0 20px; font-size: 15px; color: rgba(255, 255, 255, 0.8); }',
    '    .badge {',
    '      display: inline-block;',
    '      margin-bottom: 16px;',
    '      padding: 4px 10px;',
    '      font-size: 12px;',
    '      font-weight: 700;',
    '      color: #7ee27e;',
    '      background: rgba(60, 150, 60, 0.16);',
    '      border: 1px solid rgba(60, 150, 60, 0.5);',
    '    }',
    '    section { margin-bottom: 20px; }',
    '    section:last-child { margin-bottom: 0; }',
    '    h2 { margin: 0 0 8px; font-size: 16px; color: #ffffff; }',
    '    p { margin: 0 0 10px; }',
    '    ul { margin: 0 0 10px; padding-left: 20px; }',
    '    li { margin-bottom: 6px; }',
    '    a { color: #e05252; }',
    '    code {',
    '      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;',
    '      font-size: 13px;',
    '      background: rgba(255, 255, 255, 0.08);',
    '      padding: 1px 5px;',
    '      color: #ffffff;',
    '    }',
    '    footer {',
    '      padding: 14px 24px;',
    '      border-top: 1px solid rgba(255, 255, 255, 0.14);',
    '      font-size: 13px;',
    '      color: rgba(255, 255, 255, 0.65);',
    '      display: flex;',
    '      align-items: center;',
    '      justify-content: space-between;',
    '      gap: 12px;',
    '      flex-wrap: wrap;',
    '    }',
    '  </style>',
    '</head>',
    '<body>',
    '  <div class="container">',
    '    <header>',
    '      <a class="brand" href="/">',
    ...(logo_data_uri ? [`        <img src="${logo_data_uri}" alt="Confoederatio Dataview">`] : []),
    '        <span>Confoederatio Dataview</span>',
    '      </a>',
    '      <nav aria-label="Primary links">',
    '        <a href="/privacy">Privacy Policy</a>',
    '        <a href="/terms">Terms of Service</a>',
    '      </nav>',
    '    </header>',
    '    <main>',
    '      <h1>Confoederatio Dataview</h1>',
    '      <div class="badge">Publicly Accessible: No Login Required</div>',
    '      <p class="lead">Confoederatio Dataview is an open, interactive historical GIS and statistical atlas produced by <a href="https://confoederatio.org" rel="noopener noreferrer">Confoederatio</a>, presenting historical borders, settlements, demographic series, and economic statistics from 10000BC to the present.</p>',
    '      <section>',
    '        <h2>Purpose of Confoederatio Dataview</h2>',
    '        <p>The web application allows researchers, educators, and the public to explore interactive historical maps and quantitative time series directly in their browser without registering or signing in:</p>',
    '        <ul>',
    '          <li><strong>Historical Borders (Atlas):</strong> De facto, de jure, and subadministrative territorial frontiers across millennia.</li>',
    '          <li><strong>Historical Cities (Stadestér):</strong> Global historical urban settlement populations and capital cities on an interactive timeline.</li>',
    '          <li><strong>Demographics &amp; Raster Statistics (Eoscala):</strong> High-resolution 5-arcmin gridded population, GDP, land-use, and demographic pyramid visualisations.</li>',
    '          <li><strong>National Accounts (rSNA):</strong> Historical macroeconomic tables and cross-territory comparisons.</li>',
    '        </ul>',
    '      </section>',
    '      <section>',
    '        <h2>Optional Accounts &amp; Google Sign-In</h2>',
    '        <p>No account or login is required to view public datasets on Confoederatio Dataview. Users who wish to register an optional Member account may sign in with Google or verify an e-mail address. Google Sign-In requests only the basic <code>openid</code>, <code>email</code>, and <code>profile</code> scopes to identify your account and display your name and profile picture.</p>',
    '      </section>',
    '    </main>',
    '    <footer>',
    '      <span><a href="/privacy">Privacy Policy</a> &middot; <a href="/terms">Terms of Service</a></span>',
    `      <span>Contact: <a href="${contact_href}">${LEGAL_CONTACT_EMAIL}</a></span>`,
    '    </footer>',
    '  </div>',
    '</body>',
    '</html>',
  ].join('\n')
}


/**
 * Escapes HTML attribute/text characters for safe server-side interpolation.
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
 * Resolves whether a request pathname maps to a Dataview legal page (`/privacy` or `/terms`).
 *
 * @param {string} arg0_pathname
 *
 * @returns {LegalPageKind | null}
 */
export function resolveLegalPageKind (arg0_pathname: string): LegalPageKind | null {
  //Convert from parameters
  let norm = String(arg0_pathname || '').trim().toLowerCase().replace(/\/+$/, '')

  //Function body
  if (norm === '/about' || norm === '/home')
    return 'about'
  if (norm === '/privacy' || norm === '/privacy-policy')
    return 'privacy'
  if (norm === '/terms' || norm === '/terms-of-service' || norm === '/tos')
    return 'terms'

  //Return statement
  return null
}


/**
 * Renders a complete, self-contained HTML5 Privacy Policy or Terms of Service page
 * styled in Confoederatio Dataview's dark Karla palette with zero JavaScript required.
 *
 * @param {LegalPageKind} arg0_kind
 * @param {string} [arg1_origin]
 *
 * @returns {string}
 */
export function renderLegalPageHtml (
  arg0_kind: LegalPageKind,
  arg1_origin?: string,
  arg2_root_dir?: string
): string {
  //Convert from parameters
  let kind = arg0_kind
  let origin = String(arg1_origin || 'https://dataview.confoederatio.org').replace(/\/+$/, '')
  let root_dir = arg2_root_dir

  //Declare local instance variables
  let canonical_path = '/terms'
  if (kind === 'about')
    canonical_path = '/about'
  else if (kind === 'privacy')
    canonical_path = '/privacy'
  let canonical_url = escapeHtml(`${origin}${canonical_path}`)
  let contact_href = `mailto:${LEGAL_CONTACT_EMAIL}`
  let home_url = escapeHtml(`${origin}/`)
  let privacy_url = escapeHtml(`${origin}/privacy`)
  let terms_url = escapeHtml(`${origin}/terms`)
  let description = 'Confoederatio Dataview is an open, publicly accessible interactive historical GIS and statistical atlas exploring world borders, settlements, demographics, and national accounts from 10000BC to the present. No sign-in required.'
  if (kind === 'privacy')
    description = 'Privacy Policy for Confoederatio Dataview, explaining account data, Google Sign-In scopes, cookies, and deletion rights.'
  else if (kind === 'terms')
    description = 'Terms of Service for Confoederatio Dataview, covering acceptable use, historical data attribution, and account policies.'
  let logo_data_uri = getConfoederatioLogoDataUri(root_dir)
  let page_heading = 'Confoederatio Dataview'
  let page_title = 'Confoederatio Dataview'
  if (kind === 'privacy') {
    page_heading = 'Privacy Policy'
    page_title = 'Privacy Policy - Confoederatio Dataview'
  } else if (kind === 'terms') {
    page_heading = 'Terms of Service'
    page_title = 'Terms of Service - Confoederatio Dataview'
  }

  let json_ld_block = (kind === 'about')
    ? `  <script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'WebApplication',
        applicationCategory: 'EducationalApplication',
        description: description,
        isAccessibleForFree: true,
        name: 'Confoederatio Dataview',
        operatingSystem: 'Any',
        publisher: {
          '@type': 'Organization',
          name: 'Confoederatio',
          url: 'https://confoederatio.org',
        },
        url: `${origin}/about`,
      })}</script>`
    : ''

  let body_sections = ''
  if (kind === 'about') {
    body_sections = [
      '<div class="cta-row">',
      `  <a class="cta-btn" href="${home_url}">Open Confoederatio Dataview</a>`,
      '  <span class="open-badge">Public Access: No Login Required</span>',
      '</div>',
      '<section>',
      '  <h2>What Confoederatio Dataview Does</h2>',
      '  <p><strong>Confoederatio Dataview</strong> is a free, publicly accessible interactive historical GIS and statistical visualisation platform produced by <a href="https://confoederatio.org" rel="noopener noreferrer">Confoederatio</a>. It allows researchers, students, and the public to explore quantitative historical data and maps from 10000BC to the present directly in the browser without creating an account or signing in.</p>',
      '  <ul>',
      '    <li><strong>Historical Borders (Atlas):</strong> De facto, de jure, and subadministrative territorial frontiers across historical periods.</li>',
      '    <li><strong>Historical Cities (Stadestér):</strong> Global urban settlement populations, growth trends, and capital cities plotted across time.</li>',
      '    <li><strong>Gridded Statistics &amp; Demographics (Eoscala):</strong> 5-arcmin global raster visualisations covering historical population, GDP, land use, and demographic age pyramids.</li>',
      '    <li><strong>Historical National Accounts (rSNA):</strong> Tabular macroeconomic indicators and cross-territory comparisons.</li>',
      '  </ul>',
      '</section>',
      '<section>',
      '  <h2>Optional Accounts &amp; How We Use Google Sign-In</h2>',
      '  <p>Browsing all public map layers on Confoederatio Dataview requires no login. Users who choose to create an optional Member account may sign in with Google or register with an e-mail address.</p>',
      '  <p>When you sign in with Google, Confoederatio Dataview requests only the basic, non-sensitive <code>openid</code>, <code>email</code>, and <code>profile</code> scopes strictly to authenticate your account, link your verified e-mail address, and display your chosen display name and profile picture. We do not access Gmail, Google Drive, Calendar, or any other Google Workspace data, and we never sell user information.</p>',
      '</section>',
      '<section>',
      '  <h2>Privacy, Terms &amp; Account Control</h2>',
      `  <p>Read our <a href="${privacy_url}">Privacy Policy</a> (${privacy_url}) and <a href="${terms_url}">Terms of Service</a> (${terms_url}). Registered users can unlink Google, manage or remove their profile picture, or permanently delete their account at any time inside Account Settings.</p>`,
      '</section>',
    ].join('\n')
  } else if (kind === 'privacy') {
    body_sections = [
      '<section>',
      '  <h2>1. Overview</h2>',
      `  <p>This Privacy Policy explains how <strong>Confoederatio Dataview</strong> (<a href="${home_url}">dataview.confoederatio.org</a>), operated by <a href="https://confoederatio.org" rel="noopener noreferrer">Confoederatio</a>, collects, uses, and protects information when you visit the site or register an account.</p>`,
      '</section>',
      '<section>',
      '  <h2>2. Information We Collect</h2>',
      '  <ul>',
      '    <li><strong>Optional Google Sign-In:</strong> If you choose to sign in or link an account with Google, we request only the basic <code>openid</code>, <code>email</code>, and <code>profile</code> scopes. This provides your Google account identifier, verified e-mail address, display name, and profile picture URL. We do not request or access Gmail, Google Drive, Calendar, or any other Google Workspace data.</li>',
      '    <li><strong>Optional E-mail Registration:</strong> If you register manually with an e-mail address, we store your e-mail address, display name, and a salted scrypt hash of your password.</li>',
      '    <li><strong>Optional Profile Pictures:</strong> If you upload a profile picture (maximum 512 kB and 512×512 px), the image is stored on our server to display alongside your account.</li>',
      '    <li><strong>Session Cookies &amp; Security Logs:</strong> When signed in, we set an HTTP-only session cookie (<code>dataview_session</code>) solely to maintain your login session. We also record request IP addresses for rate limiting, abuse prevention, moderation, and DDoS protection.</li>',
      '    <li><strong>Local Preferences:</strong> Map display preferences (such as theme, language, and panel layout) are stored locally in your browser via <code>localStorage</code> and are not used for tracking.</li>',
      '  </ul>',
      '</section>',
      '<section>',
      '  <h2>3. How We Use Information</h2>',
      '  <p>We use account and technical data solely to authenticate users, deliver e-mail verification and password reset codes, manage account roles and permissions, and protect Confoederatio Dataview against spam, abuse, and denial-of-service traffic. We do not sell, rent, or share personal information for advertising or marketing purposes.</p>',
      '</section>',
      '<section>',
      '  <h2>4. Google API Services User Data Policy</h2>',
      '  <p>Confoederatio Dataview&#39;s use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy" rel="noopener noreferrer">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>',
      '</section>',
      '<section>',
      '  <h2>5. Third-Party Services</h2>',
      '  <p>We rely on Google OAuth for optional Google sign-in and a transactional e-mail delivery provider (Resend) strictly to send account verification, e-mail change, and password reset messages.</p>',
      '</section>',
      '<section>',
      '  <h2>6. Data Retention &amp; Deletion</h2>',
      '  <p>We retain account records only for as long as your account remains active. You may unlink Google sign-in, remove your uploaded profile picture, or permanently delete your account (including all sessions and linked sign-in methods) at any time from <strong>Account Settings &gt; Account &gt; Dangerous Settings &gt; Delete Account</strong>. You may also request deletion by contacting <a href="' + contact_href + '">' + LEGAL_CONTACT_EMAIL + '</a>.</p>',
      '</section>',
      '<section>',
      '  <h2>7. Contact</h2>',
      '  <p>If you have any questions about this Privacy Policy or your account data, please contact <a href="' + contact_href + '">' + LEGAL_CONTACT_EMAIL + '</a>.</p>',
      '</section>',
    ].join('\n')
  } else {
    body_sections = [
      '<section>',
      '  <h2>1. Acceptance of Terms</h2>',
      `  <p>By accessing or using <strong>Confoederatio Dataview</strong> (<a href="${home_url}">dataview.confoederatio.org</a>), operated by <a href="https://confoederatio.org" rel="noopener noreferrer">Confoederatio</a>, you agree to these Terms of Service. If you do not agree, please discontinue use of the service.</p>`,
      '</section>',
      '<section>',
      '  <h2>2. Description of Service</h2>',
      '  <p>Confoederatio Dataview is an interactive historical GIS and statistical visualisation tool providing access to historical borders, settlements, demographic series, and econometric datasets for research, education, and public exploration.</p>',
      '</section>',
      '<section>',
      '  <h2>3. User Accounts &amp; Acceptable Use</h2>',
      '  <ul>',
      '    <li>Browsing public layers does not require an account. Optional accounts may be created via e-mail verification or Google Sign-In.</li>',
      '    <li>You are responsible for safeguarding your account credentials and any activity performed under your account.</li>',
      '    <li>You agree not to disrupt the service, attempt unauthorised access, launch automated request floods or denial-of-service attacks, upload unlawful or malicious files, or circumvent technical rate limits.</li>',
      '  </ul>',
      '</section>',
      '<section>',
      '  <h2>4. Datasets &amp; Attribution</h2>',
      '  <p>Historical data layers, borders, and derived visualisations are provided for informational and research purposes and may contain historical approximations or revisions. Source references and methodology notes are documented within the interface for each dataset.</p>',
      '</section>',
      '<section>',
      '  <h2>5. Moderation &amp; Account Termination</h2>',
      '  <p>Confoederatio reserves the right to suspend or delete accounts, or restrict or delist IP addresses, that violate these terms or threaten service availability. You may permanently delete your account at any time inside <strong>Account Settings</strong>.</p>',
      '</section>',
      '<section>',
      '  <h2>6. Disclaimer &amp; Limitation of Liability</h2>',
      '  <p>Confoederatio Dataview is provided on an &ldquo;as is&rdquo; and &ldquo;as available&rdquo; basis without warranties of any kind, express or implied. To the fullest extent permitted by law, Confoederatio shall not be liable for any indirect, incidental, or consequential damages arising from your use of or inability to use the service.</p>',
      '</section>',
      '<section>',
      '  <h2>7. Changes &amp; Contact</h2>',
      '  <p>We may update these Terms of Service from time to time; the effective date at the top of this page reflects the latest revision. Questions regarding these terms may be directed to <a href="' + contact_href + '">' + LEGAL_CONTACT_EMAIL + '</a>.</p>',
      '</section>',
    ].join('\n')
  }

  let subtitle_html = (kind === 'about')
    ? '      <p class="meta">Interactive Historical GIS &amp; Statistical Atlas (10000BC to Now)</p>'
    : `      <p class="meta">Last updated: ${LEGAL_LAST_UPDATED} (GMT+0)</p>`

  //Return statement
  return [
    '<!doctype html>',
    '<html lang="en" class="dark">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `  <title>${escapeHtml(page_title)}</title>`,
    `  <meta name="description" content="${escapeHtml(description)}">`,
    `  <link rel="canonical" href="${canonical_url}">`,
    ...(logo_data_uri ? [`  <link rel="icon" type="image/png" href="${logo_data_uri}">`] : []),
    ...(json_ld_block ? [json_ld_block] : []),
    '  <style>',
    '    @font-face {',
    "      font-family: 'Karla';",
    '      font-style: normal;',
    '      font-weight: 300 700;',
    '      font-display: swap;',
    "      src: url('/fonts/karla_latin.woff2') format('woff2');",
    '    }',
    '    * { box-sizing: border-box; }',
    '    body {',
    '      margin: 0;',
    '      padding: 32px 16px 56px;',
    '      background: #09090b;',
    '      color: rgba(255, 255, 255, 0.84);',
    "      font-family: 'Karla', system-ui, -apple-system, sans-serif;",
    '      font-size: 15px;',
    '      line-height: 1.6;',
    '    }',
    '    .container {',
    '      max-width: 760px;',
    '      margin: 0 auto;',
    '      background: #18181b;',
    '      border: 1px solid rgba(255, 255, 255, 0.14);',
    '    }',
    '    header {',
    '      padding: 18px 24px;',
    '      border-bottom: 1px solid rgba(255, 255, 255, 0.14);',
    '      display: flex;',
    '      align-items: center;',
    '      justify-content: space-between;',
    '      gap: 16px;',
    '      flex-wrap: wrap;',
    '    }',
    '    .brand {',
    '      display: inline-flex;',
    '      align-items: center;',
    '      gap: 10px;',
    '      color: #ffffff;',
    '      text-decoration: none;',
    '      font-weight: 700;',
    '      font-size: 16px;',
    '      letter-spacing: 0.04em;',
    '    }',
    '    .brand img { width: 28px; height: 28px; display: block; }',
    '    nav { display: flex; align-items: center; gap: 14px; font-size: 13px; }',
    '    nav a { color: rgba(255, 255, 255, 0.72); text-decoration: none; }',
    '    nav a:hover, nav a.active { color: #ffffff; text-decoration: underline; }',
    '    main { padding: 24px; }',
    '    h1 { margin: 0 0 6px; font-size: 24px; color: #ffffff; }',
    '    .meta { margin: 0 0 20px; font-size: 13px; color: rgba(255, 255, 255, 0.58); }',
    '    .cta-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin: 0 0 24px; }',
    '    .cta-btn {',
    '      display: inline-block;',
    '      background: rgb(200, 40, 40);',
    '      color: #ffffff;',
    '      text-decoration: none;',
    '      font-weight: 700;',
    '      font-size: 14px;',
    '      padding: 8px 16px;',
    '    }',
    '    .cta-btn:hover { background: rgb(220, 52, 52); color: #ffffff; }',
    '    .open-badge {',
    '      display: inline-block;',
    '      padding: 5px 10px;',
    '      font-size: 12px;',
    '      font-weight: 700;',
    '      color: #7ee27e;',
    '      background: rgba(60, 150, 60, 0.16);',
    '      border: 1px solid rgba(60, 150, 60, 0.5);',
    '    }',
    '    section { margin-bottom: 20px; }',
    '    section:last-child { margin-bottom: 0; }',
    '    h2 { margin: 0 0 8px; font-size: 16px; color: #ffffff; }',
    '    p { margin: 0 0 10px; }',
    '    ul { margin: 0 0 10px; padding-left: 20px; }',
    '    li { margin-bottom: 6px; }',
    '    a { color: #e05252; }',
    '    a:hover { color: #ff7070; }',
    '    code {',
    '      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;',
    '      font-size: 13px;',
    '      background: rgba(255, 255, 255, 0.08);',
    '      padding: 1px 5px;',
    '      color: #ffffff;',
    '    }',
    '    footer {',
    '      padding: 14px 24px;',
    '      border-top: 1px solid rgba(255, 255, 255, 0.14);',
    '      font-size: 13px;',
    '      color: rgba(255, 255, 255, 0.58);',
    '      display: flex;',
    '      align-items: center;',
    '      justify-content: space-between;',
    '      gap: 12px;',
    '      flex-wrap: wrap;',
    '    }',
    '  </style>',
    '</head>',
    '<body>',
    '  <div class="container">',
    '    <header>',
    `      <a class="brand" href="${home_url}">`,
    ...(logo_data_uri ? [`        <img src="${logo_data_uri}" alt="Confoederatio Dataview">`] : []),
    '        <span>Confoederatio Dataview</span>',
    '      </a>',
    '      <nav aria-label="Site navigation">',
    `        <a href="${home_url}">Interactive Map</a>`,
    `        <a href="${escapeHtml(`${origin}/about`)}"${kind === 'about' ? ' class="active"' : ''}>About</a>`,
    `        <a href="${privacy_url}"${kind === 'privacy' ? ' class="active"' : ''}>Privacy Policy</a>`,
    `        <a href="${terms_url}"${kind === 'terms' ? ' class="active"' : ''}>Terms of Service</a>`,
    '      </nav>',
    '    </header>',
    '    <main>',
    `      <h1>${page_heading}</h1>`,
    subtitle_html,
    body_sections,
    '    </main>',
    '    <footer>',
    `      <span><a href="${privacy_url}">Privacy Policy</a> &middot; <a href="${terms_url}">Terms of Service</a></span>`,
    `      <span>Contact: <a href="${contact_href}">${LEGAL_CONTACT_EMAIL}</a></span>`,
    '    </footer>',
    '  </div>',
    '</body>',
    '</html>',
  ].join('\n')
}
