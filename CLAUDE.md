# SafeTag — Claude Developer Guide

This file exists so every new Claude session starts with full project context. Update it whenever a design decision is finalized or a convention changes.

---

## Project Overview
SafeTag is a Node.js/Express + EJS SSR app for emergency QR+NFC identity tags sold in India. A first responder scans the physical tag → immediately sees blood group, allergies, and emergency contacts — no app required on either side.

- **Live URL**: https://safe-tag.onrender.com
- **Domain**: sftg.in (purchased, not yet connected — Cloudflare Worker proxy ready, pending deployment)
- **Admin email**: contact@sftg.in
- **Trademark**: SAFETAG applied/refused in India Class 9 (electrical accessories) — clear to use for emergency identity tags

---

## Product Direction — Multi-Type Tags (v2, planned)
SafeTag is evolving from emergency-only into a **multi-type smart-tag platform**: one tag + portal, many record types (medical, digital visiting card, car-owner, catalog, pet, lost-&-found, etc.).
- **Tag type is set at manufacture (batch level)** — different manufacturers/batches produce tags for different purposes, not only emergency.
- **Exception — the `universal` type**: a manufacturer can create a batch as *Universal*; the **buyer chooses the concrete type at activation** (any first-party type, including medical). See "Universal tag type" below.
- Flow: scan → register page renders the form for the tag's type → activate → scan lands on that type's template page.
- Each type defines: form fields, a template, and a **privacy/interaction rule**.
- Medical/safety remains a first-party, locked type.
- **No uploadable/third-party templates** — all templates are first-party only (security: avoids RCE/XSS on a life-safety domain).
- **Custom templates = manual service**: a manufacturer who wants a custom template contacts SafeTag → we build the new type/template → we add it to the site and provision their tag type. No self-serve template creation.
- **Activation manual**: manufacturers ship a printed user manual with each keytag (scan → register → activate). Manual content is per tag type; keep the activation flow dead-simple.

### Universal tag type (`universal`) — buyer chooses at activation
A manufacturer can pick **Universal** as a batch type. Those tags ship with **no fixed purpose**; the person who activates one is shown a **template chooser** and picks any first-party type (incl. medical). Implementation is deliberately modular so a future business decision to allow re-choosing is a **one-line flip**, not a migration:
- **Schema**: `Tag.tagType` stays `"universal"` forever (immutable manufactured origin). The user's pick is stored in the **new nullable `Tag.resolvedType`** column. Non-universal tags leave `resolvedType` null.
- **`lib/tagTypes.js`**: `UNIVERSAL`, `isUniversal()`, `isChoosable()`, `choosableTypes()`, and `effectiveType(tag)` = `resolvedType || tagType`. **Every consumer (scan dispatch, register, profile edit) uses `effectiveType()`** — never `tag.tagType` directly — so a resolved universal tag behaves exactly like a native tag of that type.
- **Lock rule**: `LOCK_AFTER_ACTIVATION = true` in `lib/tagTypes.js`. Once activated, the chooser is unreachable (an active tag's `/register` redirects to `/t/:code`). Flip to `false` to enable reconfiguration — the schema already supports it.
- **Routes**: `GET /register/:code` shows `views/types/register_choose.ejs` for an unresolved universal tag; `?type=<id>` renders that type's form with a hidden `chosen_type`; POST validates the pick, writes `resolvedType`, and activates.
- **Choosable ≠ universal**: a user can pick medical or any registry type, but never `universal` itself.

### Interaction classes (every template is one of these)
| Class | Behaviour | Privacy |
|---|---|---|
| **Display** | scan shows the owner's info | `reveal-on-scan` |
| **Collect** | scanner submits data to the owner | `public-submit` |
| **Redirect** | scan sends you to a URL / action | `public-redirect` |
| **Access** | identity / entry / attendance | `restricted` |

> `contact-relay` is a Display variant that lets a scanner notify the owner **without revealing their number** (e.g. car-owner).

### Template catalog
**Phase-1 (build first):**
1. Medical Emergency *(Display / reveal-on-scan)* — existing
2. Digital Visiting Card *(Display / public)*
3. Car / Vehicle Owner *(Display / contact-relay)*
4. Pet ID *(Display / reveal-on-scan)*
5. Lost & Found *(Display / contact-relay)*
6. Product Catalog / Business *(Display / public)*
7. **URL placeholder** *(Redirect)* — base type; Google-review, UPI, WhatsApp, app-download are presets of it
8. Survey / Feedback *(Collect)*
9. Social Media Hub *(Display / public)* — all social profiles on one page

**Backlog (enable on demand / via custom service):**
Student ID *(Display)* · Google Business Review *(Redirect preset)* · UPI / Tip / Donation *(Redirect preset)* · WhatsApp Chat *(Redirect preset)* · Wi-Fi Connect *(Redirect)* · Resume / Portfolio *(Display)* · Restaurant Menu *(Display)* · Real-estate Listing *(Display)* · Wedding Invite *(Display)* · Warranty & Manual *(Display)* · Memorial / Tribute *(Display)* · Employee / Staff ID *(Access)* · Gym / Club Membership *(Access)* · Visitor / Gate Pass *(Access)* · Event Ticket / Badge *(Access)* · RSVP *(Collect)* · Complaint / Issue *(Collect)* · Lead Capture *(Collect)*

---

## Tech Stack
| Layer | Tech |
|---|---|
| Runtime | Node.js 20, Express 4 |
| Templating | EJS — shared layout in `views/layout/` |
| Database | SQLite (local dev) / PostgreSQL (Render) via Prisma ORM |
| Auth | bcrypt + express-session (stored in SQLite/PostgreSQL) |
| CSS | Tailwind v3 CLI (build) / CDN (dev) |
| QR codes | `qrcode` npm package — server-side PNG generation |
| Payments | Razorpay (production) / DUMMY_PAYMENT=true (dev) |
| Email | nodemailer + Gmail SMTP — HTML transactional emails |
| Deployment | Render.com free tier |
| CI/CD | GitHub Actions (`.github/workflows/ci.yml`) |

---

## Running Locally

### Development (no build needed — CDN loads all Tailwind classes)
```bash
node server.js
# http://localhost:3000
```

### Production-like (built CSS)
```powershell
npm run build:css
$env:NODE_ENV='production'; node server.js
```

### Local env vars (`.env` — never commit)
```
DATABASE_URL=file:./prisma/dev.db
NODE_SESSION_SECRET=<64-char hex>
DUMMY_PAYMENT=true
BASE_URL=http://localhost:3000
SMTP_USER=your@gmail.com
SMTP_PASS=<gmail app password>
ADMIN_EMAIL=contact@sftg.in
```

---

## Dual-Database Strategy (SQLite local ↔ PostgreSQL on Render)
- `prisma/schema.prisma` keeps `provider = "sqlite"` so local dev works with `file:./prisma/dev.db`
- **Render build** runs `node scripts/patch-schema-for-prod.js` first — swaps `sqlite → postgresql` before `prisma generate` and `prisma db push`
- This is permanent and requires no maintenance — never manually change `provider` in schema.prisma
- Render build command (set in Render dashboard — render.yaml is ignored for manually-created services):
  ```
  npm ci --include=dev && node scripts/patch-schema-for-prod.js && npx prisma generate && npx tailwindcss -i ./public/css/input.css -o ./public/css/safetag.build.css --minify && npx prisma db push
  ```

---

## CSS Build System
- Source: `public/css/input.css` → Output: `public/css/safetag.build.css`
- `safetag.build.css` **IS committed** to the repo so Render can serve it without installing devDeps
- **After any template changes that add new Tailwind classes**: run `npm run build:css` and commit the updated CSS file
- Dev/prod switch: `IS_PROD = process.env.NODE_ENV === 'production'` set in `server.js` → `res.locals` → `_head.ejs`
- Component CSS (`.card`, `.btn-brand`, `.input`, `.label`, dark mode overrides, etc.) lives in the `<style>` block inside `views/layout/_head.ejs`

---

## Commit Convention
**Every commit** must end with exactly this line (no exceptions):
```
Co-Authored-By: Nitish | Claude
```
Do NOT use the default `Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>`.

---

## Branch Strategy
- `master` — production, auto-deploys to Render on push
- Create `feat/` branches for new work; merge to master locally (no GitHub PR needed)

---

## Finalized Designs — DO NOT CHANGE

### Emergency Page (`/e/:token` and `/demo`)
Clean single-page medical ID card layout. Key rules:
- Header background: teal `#0D9488`
- Card body: white
- Patient name: **navy `#0A2342` with `!important`** — must have high contrast, never faded
- Location/alert button label: **"Alert Emergency Contact via WhatsApp"** with a Material Symbols icon — not "Share My Location" (sounds like surveillance)
- Logo in header: **inline SVG price-tag icon** (`stroke="white"`) — NOT `<img>` (causes white box on teal)
- No multi-theme swipe cards; no red alert bars
- **Contact numbers = behind an "I'm not a robot" check (all finder pages)**: no finder page (medical `/emergency`, `/demo`, vehicle, lost & found, pet, vCard, catalog, social) contains the owner's number, not even base64. Buttons stay visible and carry `data-hc-field` + `data-hc-act` (call/sms/wa). A tap opens the check from `views/layout/_contact_gate.ejs`; only a passed check makes `POST /api/contact/:code` return the links, then the phone's calling / SMS / WhatsApp app opens. Every visitor must make an effort on every tap: the built-in picture code (`lib/humanCheck.js`) is always required, and when Render env vars `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` are set, Cloudflare Turnstile is required on top (both checked on the server; Turnstile alone often passes with no effort, so it never replaces the picture). Nothing is remembered: page buttons stay `href="#"`, only the check's own "Thank you" button gets the link, and the next tap asks again. The picture code: the server draws 6 hard-to-read digits (4 on medical pages) as an SVG of paths only, no text: all ten digits including look-alikes (owner's ask), touching and overlapping, each digit in its own random look (shape variant, smooth or angular, solid or hollow), bent by waves, with thick crossing lines, decoy digit pieces and coloured background bands. Its token is HMAC-signed, tied to the tag and the `st_hc` cookie, expires in 2 min, works once (a wrong answer loads a new picture) and is refused if answered under 1.5 s. Second layer (all pages except medical `/emergency` and `/demo`, kept quick for emergencies): after the numbers pass, `POST /api/contact/:code` returns a slide puzzle (`lib/sliderPuzzle.js`) instead of the links; the finder drags the piece (finger or mouse) into the gap, and `POST /api/contact/:code/puzzle` returns the links only if the piece lands within 6 px of the gap and the drag path looks human (takes 0.35 s or more, speed not even, starts at the left). The picture is SafeTag's own pixel scene (sky, hills, houses, trees, road, car) in random colours, with the gap and a fainter decoy gap in random places; the gap position is never sent, only signed into a one-use token tied to the tag and `st_hc` cookie (2 min). A miss gives a new puzzle; after 3 misses the finder starts again from the numbers. Only a passed puzzle counts toward the per-tag limit. Limits: 10 reveals per tag per hour (`CONTACT_REVEALS_PER_TAG`), per IP 15 pictures and 10 answers per 10 min. Location share and vCard save also go through `window.SafeTagContact.get()`. **Do NOT put numbers back into page HTML.**

### Auth Pages (`/login` and `/register`)
Split-screen layout:
- **Left panel** (desktop only): dark navy `#0A2342` background, SafeTag logo, tagline, 4 trust-signal bullet points
- **Right panel**: white background, centered form — always white even in dark mode
- No full site navbar or footer (`hideNav: true, hideFooter: true` passed from route)
- Mobile: stacked (just logo above the form)
- DO NOT revert to the card-on-dark-background layout

---

## No Emojis (owner's rule, 13 Dec 2026)
- No emoji characters anywhere in website or app text, labels, toasts or generated messages. Where an emoji would go, use an icon: a Material Symbols Outlined `<span class="material-symbols-outlined">name</span>` or an inline SVG.

## Security Rules
- **NEVER commit `.env`** — it contains real SMTP credentials and session secret
- `NODE_SESSION_SECRET` must be a real 64-char hex string in production (not a placeholder)
- CSRF tokens: always include `<%- include('../layout/_csrf') %>` in every POST form
- Session cookies: `secure` flag controlled by `SECURE_COOKIES=true` env var (NOT NODE_ENV) — set this in Render dashboard

---

## SEO Setup (in `_head.ejs` and home route)
- Meta title/description: customisable per-route via `title` and `seoDesc` locals; defaults set in `_head.ejs`
- Title target: 50–60 chars. Description target: 145–155 chars.
- OG tags: title, description, image, url, locale (`en_IN`), site_name
- Twitter card: `summary_large_image`
- Canonical URL: `<%= baseUrl + path %>`
- JSON-LD: Organization schema + WebSite schema (with SearchAction for Sitelinks Searchbox)
- No `sameAs` social links in Organization schema unless accounts are verified

---

## QR Code System
- **Package**: `qrcode` (already in dependencies)
- **Live endpoint**: `GET /qr/:tagId` — public, no auth, returns 300×300 navy-on-white PNG
  - Encodes `${BASE_URL}/t/${tagId}` as the QR URL
  - Cached 24h (`Cache-Control: public, max-age=86400`)
  - Used as `<img src="/qr/SFTG-XXXX">` in batch detail table
- **CSV download** (`GET /manufacturer/batch/:id/csv`):
  - Always includes `qr_image_url` column (URL to the `/qr/:tagId` endpoint)
  - Batches ≤ 500 tags: also includes `qr_png_base64` column (raw base64 PNG, ~2 KB/tag)
  - Batches > 500: `qr_image_url` only (avoids slow generation timeout)
- **Sticker PDF** (`GET /manufacturer/batch/:id/stickers.pdf`, button "Download sticker PDF" on the batch page):
  - Owner-only (same `manufacturerId` check as the CSV), paid batches with tags only; otherwise 404 / redirect to `/pay`.
  - `lib/stickerPdf.js` (pdfkit) draws the approved **Classic** design, 100 x 70 mm, CMYK, each tag's own QR (error correction H) and a sticker number (`No. 0001`, in batch order). The amber strip's left side is left **blank** for a society/owner name.
  - `?layout=a4` (default): A4, 8 per sheet (2 x 4), columns touch, 2 mm row gap, cut marks in the margins. `?layout=single`: one per page, 3 mm bleed + crop marks, for print shops.
  - Wording on the right side comes from the `COPY` map by `batch.tagType` (vehicle = the Classic car copy; unknown/universal types get a generic "Scan me"). Add a `COPY` entry when you add a tag type.
  - Fonts: subset Inter in `assets/fonts/` (OFL). Print at 100% / Actual size, never Fit to page.

---

## Manufacturer Batch Payment Flow
1. `POST /manufacturer/batch/new` → always creates **pending** batch → redirects to `/pay` page
2. `GET /manufacturer/batch/:id/pay`:
   - **DUMMY_PAYMENT=true** (dev): shows "Simulate Payment" button, no Razorpay
   - **Production**: shows Razorpay checkout modal
3. `POST /manufacturer/batch/:id/pay-verify`:
   - DUMMY: skips signature check, marks paid, generates tags
   - Real: verifies Razorpay signature, marks paid, generates tags
4. Both paths redirect to batch detail page with success flash
5. Tags are **never** generated before payment is confirmed

### Coupons (manufacturer batches)
- Admin creates codes at `/admin/coupons`: code (3–32 of A–Z, 0–9, `-`), percent off (1–100), optional max uses; can switch a code off/on.
- Batch form has an optional coupon box; `GET /manufacturer/coupon/check` gives the live price (rate-limited).
- **100% coupon** → one use is claimed atomically (`claimCouponUse`), the batch is created as `paid` with `paidAmount: 0`, tags are generated at once and Razorpay is skipped. This is the only path where tags exist without a Razorpay payment.
- **Part coupon** → pending batch at the discounted price (never below ₹1, Razorpay's minimum); the use is counted in `pay-verify`.
- Batches store `couponCode` + `discountAmount` (paise).

### Pricing tiers
| Quantity | Rate |
|---|---|
| 1–100 | ₹5.00 / tag |
| 101–1,000 | ₹3.00 / tag |
| 1,001–10,000 | ₹1.50 / tag |

---

## Email (nodemailer + Gmail SMTP)
- Config: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` env vars
- `SMTP_PASS` must be a **Gmail App Password** (not regular password) — requires 2FA enabled
- All `sendMail` calls are wrapped in `Promise.race` with a 10s timeout to prevent route hanging
- nodemailer options include `connectionTimeout`, `greetingTimeout`, `socketTimeout` to fail fast
- Emails use HTML templates with inline CSS (no external stylesheets — email clients strip them)
- `ADMIN_EMAIL` fallback: `contact@sftg.in`
- `SMTP_FROM` (optional): the address people see on every SafeTag email, e.g. `contact@sftg.in`. Falls back to `SMTP_USER`. Use it so the sign-in mailbox (which may carry a personal name) never shows as the sender.
- Zoho Mail (sftg.in, India region): `SMTP_HOST=smtp.zoho.in`, `SMTP_PORT=465` (SSL; port 465 turns on `secure` automatically), `SMTP_USER` = the Zoho mailbox, `SMTP_PASS` = a Zoho app-specific password.

## Owner alerts (`lib/ownerAlert.js`)
- When an **active** tag is scanned (`/t/:code` and the legacy long URL), the owner gets an email: tag name, time in IST, link to the dashboard. Fire-and-forget; never delays or breaks the page.
- Only types where a scan means "someone found this": medical, pet, vehicle, lost & found (`reveal-on-scan` / `contact-relay`). Cards, catalogs, social, links and surveys don't alert.
- Recipient: owner account email first, then the email saved on the tag profile. Nothing about the owner is shown to the finder, and nothing about the finder (IP, device) goes in the email.
- Skipped for: link-preview bots and scripts (user agent), HEAD requests, the logged-in owner, and tags activated in the same browser session (`session.ownTags`).
- Rate limit (in memory, per tag): one scan alert per 15 minutes, max 8 a day. Finder messages via `POST /t/:code/notify` are emailed too, max 5 an hour.
- No SMTP settings means no alerts; scans work as before.

---

## Render.com Environment Variables (set in dashboard)
| Variable | Value |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `NODE_SESSION_SECRET` | auto-generated by Render |
| `BASE_URL` | `https://safe-tag.onrender.com` |
| `DUMMY_PAYMENT` | `true` (change to `false` when Razorpay live keys are ready) |
| `SMTP_HOST` | `smtp.gmail.com` |
| `SMTP_PORT` | `587` |
| `SMTP_USER` | Gmail address |
| `SMTP_PASS` | Gmail App Password |
| `SMTP_FROM` | `contact@sftg.in` (sender people see; optional) |
| `ADMIN_EMAIL` | `contact@sftg.in` |
| `SECURE_COOKIES` | `true` |

---

## Key File Map
```
server.js              — Express app, all routes, session config, res.locals
scripts/
  patch-schema-for-prod.js  — Render build step: patches sqlite→postgresql in schema.prisma
lib/
  helpers.js           — formatBatch, formatProduct, calcBatchPrice, etc.
  db.js                — Prisma client singleton
views/
  layout/
    _head.ejs          — <head>, SEO meta, JSON-LD, Tailwind, component CSS, dark mode, navbar
    _navbar.ejs        — site navigation
    _foot.ejs          — </main>, optional footer, </body></html>
    _footer.ejs        — full site footer content
    _csrf.ejs          — CSRF hidden input
  auth/
    login.ejs          — split-screen login (hideNav, hideFooter)
    register.ejs       — split-screen register (hideNav, hideFooter)
  emergency.ejs        — public emergency page (no auth, scanned by anyone)
  dashboard/           — authenticated user pages
  admin/               — admin-only pages
  manufacturer/
    dashboard.ejs      — manufacturer home, batches list, approval request
    batch_new.ejs      — new batch form with pricing tiers + live price calculator
    batch_payment.ejs  — payment page (Razorpay or Simulate button in dev)
    batch_detail.ejs   — tag list with QR thumbnails, status filter, page-size selector
public/
  css/
    input.css          — Tailwind entry point
    safetag.css        — custom classes (imported via input.css)
    safetag.build.css  — COMMITTED built output
  images/
    og-homepage.jpg    — Open Graph image for homepage
  js/                  — client-side JS
prisma/
  schema.prisma        — DB schema (provider=sqlite locally; patched to postgresql on Render)
cloudflare-worker/
  proxy.js             — sftg.in → safe-tag.onrender.com proxy (PENDING deployment)
```
