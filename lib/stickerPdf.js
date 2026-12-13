// Print-ready sticker PDF for a manufacturer batch.
//
// Each sticker is the "Classic" design, 100 x 70 mm finished:
// navy top band (logo, SafeTag, sftg.in), the tag's own QR on the left,
// a short call to action on the right, and an amber bottom strip with a
// blank space for a society / owner name and the sticker number.
//
// Two layouts:
//   a4     — A4 portrait, 8 per sheet (2 x 4), true size, cut marks in the margin.
//   single — one sticker per page, 3 mm bleed and crop marks (for print shops).
// Colours are CMYK for print. Fonts are Inter (OFL), subset in assets/fonts.

const path = require('path');
const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');

const MM = 72 / 25.4;
const W = 100, H = 70, BLEED = 3, MARK = 8;          // mm
const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
const FONTS = {
  M: 'Inter-Medium.ttf', SB: 'Inter-SemiBold.ttf',
  B: 'Inter-Bold.ttf', XB: 'InterDisplay-ExtraBold.ttf',
};

// CMYK, 0–100 (pdfkit's CMYK form)
const C = {
  NAVY:  [85, 47, 0, 74],   // #0A2342
  TEAL:  [90, 0, 30, 42],   // #0D9488
  TEALL: [70, 0, 20, 5],    // light teal on navy
  AMBER: [0, 36, 96, 4],    // #f59e0b
  INK:   [75, 55, 0, 88],   // #0f172a
  MUTED: [28, 16, 0, 50],   // #5b6b7f
  WHITE: [0, 0, 0, 0],
  REG:   [100, 100, 100, 100],
};

const GENERIC_SUB  = 'Scan with any phone camera';
const GENERIC_NOTE = 'No app needed to scan.';

// Right-column wording per tag type. Vehicle is the approved Classic copy.
const COPY = {
  vehicle:   { pill: 'Blocking you?', lines: ['Scan to', 'reach the', 'car owner'],
               sub: 'Call  ·  SMS  ·  WhatsApp', note: "Owner's number stays hidden." },
  medical:   { pill: 'Emergency?', lines: ['Scan for', 'medical', 'info'],
               sub: 'Blood group  ·  Allergies', note: 'Reach emergency contacts fast.' },
  pet:       { pill: 'Found me?', lines: ['Scan to', 'reach my', 'owner'],
               sub: GENERIC_SUB, note: GENERIC_NOTE },
  lostfound: { pill: 'Found this?', lines: ['Scan to', 'return it', 'to owner'],
               sub: GENERIC_SUB, note: "Owner's number stays hidden." },
  vcard:     { pill: 'Hello!', lines: ['Scan for', 'my contact', 'details'],
               sub: GENERIC_SUB, note: GENERIC_NOTE },
  catalog:   { pill: 'Explore', lines: ['Scan to', 'see our', 'products'],
               sub: GENERIC_SUB, note: GENERIC_NOTE },
  social:    { pill: 'Follow us', lines: ['Scan for', 'all our', 'social links'],
               sub: GENERIC_SUB, note: GENERIC_NOTE },
  url:       { pill: 'Scan me', lines: ['Scan to', 'open the', 'link'],
               sub: GENERIC_SUB, note: GENERIC_NOTE },
  survey:    { pill: 'Your view', lines: ['Scan to', 'share your', 'feedback'],
               sub: GENERIC_SUB, note: GENERIC_NOTE },
};
const DEFAULT_COPY = { pill: 'Scan me', lines: ['Scan to', 'open this', 'SafeTag'],
                       sub: GENERIC_SUB, note: GENERIC_NOTE };

function copyFor(tagType) {
  return COPY[tagType] || DEFAULT_COPY;
}

function stickerNumber(i) {
  return String(i).padStart(4, '0');
}

// Draw one sticker. ox, oy = bottom-left of the finished (trim) box, in points
// from the page's bottom-left. All design numbers below are mm, y measured up.
function drawSticker(doc, ox, oy, { link, number, copy }) {
  const pageH = doc.page.height;
  const X = (x) => ox + x * MM;
  const Y = (y) => pageH - (oy + y * MM);           // mm-up → pdfkit y-down
  const rect = (x, y, w, h, col, r = 0) => {
    const px = X(x), py = Y(y + h), pw = w * MM, ph = h * MM;
    if (r) doc.roundedRect(px, py, pw, ph, r * MM); else doc.rect(px, py, pw, ph);
    doc.fillColor(col).fill();
  };
  const text = (x, y, s, font, size, col, anchor = 'l', maxW = 0) => {
    doc.font(font);
    let sz = size;
    if (maxW) while (sz > 6 && doc.fontSize(sz).widthOfString(s) > maxW * MM) sz -= 0.25;
    doc.fontSize(sz);
    const w = doc.widthOfString(s);
    let px = X(x);
    if (anchor === 'r') px -= w; else if (anchor === 'c') px -= w / 2;
    doc.fillColor(col).text(s, px, Y(y), { lineBreak: false, baseline: 'alphabetic' });
  };

  // white base, navy top band, amber bottom strip (bands run into the bleed)
  rect(-BLEED, -BLEED, W + 2 * BLEED, H + 2 * BLEED, C.WHITE);
  rect(-BLEED, 55, W + 2 * BLEED, 15 + BLEED, C.NAVY);
  tagLogo(doc, X(5), Y(57.5), 10 * MM, C.TEALL);
  text(16.5, 59.6, 'SafeTag', 'XB', 17, C.WHITE);
  text(95, 59.9, 'sftg.in', 'SB', 10.5, C.TEALL, 'r');
  rect(-BLEED, -BLEED, W + 2 * BLEED, 10.5 + BLEED, C.AMBER);
  // left part of the strip stays blank for a society / owner name
  text(95, 3.6, 'No. ' + number, 'XB', 11, C.INK, 'r');

  // QR in a white field with a thin teal frame
  const qs = 33, qx = 7.2, qy = 16.4, qz = 3.2;
  doc.roundedRect(X(qx - qz), Y(qy - qz + qs + 2 * qz), (qs + 2 * qz) * MM, (qs + 2 * qz) * MM, 2.4 * MM)
    .lineWidth(0.8).strokeColor(C.TEAL).stroke();
  drawQr(doc, link, X(qx), Y(qy + qs), qs * MM);

  // right column
  const tx = 47.5;
  rect(tx, 45.0, 32.5, 6.6, C.AMBER, 3.3);
  text(tx + 16.25, 46.9, copy.pill, 'B', 9.6, C.INK, 'c', 30);
  const ys = [37.6, 31.0, 24.4];
  copy.lines.forEach((l, i) => text(tx, ys[i], l, 'XB', 15.5, C.NAVY, 'l', 47));
  text(tx, 18.6, copy.sub, 'SB', 8.4, C.TEAL, 'l', 47);
  text(tx, 14.4, copy.note, 'M', 7.2, C.MUTED, 'l', 47);
}

// SafeTag tag outline (rotated luggage tag) with a hole. x, y = top-left in pdfkit space, s = size.
function tagLogo(doc, x, y, s, col) {
  const w = s * 0.50, h = s * 0.78;
  doc.save();
  doc.translate(x + s / 2, y - s / 2);
  doc.rotate(45);
  doc.moveTo(-w / 2, h / 2).lineTo(w / 2, h / 2).lineTo(w / 2, -(h / 2 - w / 2))
    .lineTo(0, -h / 2).lineTo(-w / 2, -(h / 2 - w / 2)).closePath()
    .lineWidth(s * 0.11).lineJoin('round').strokeColor(col).stroke();
  doc.circle(0, -(h / 2 - w * 0.62), s * 0.07).fillColor(col).fill();
  doc.restore();
}

// QR modules as one filled path. x, y = top-left in pdfkit space.
function drawQr(doc, data, x, y, size) {
  const { modules } = QRCode.create(data, { errorCorrectionLevel: 'H' });
  const n = modules.size, cell = size / n, pad = 0.02;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (modules.get(r, c)) doc.rect(x + c * cell, y + r * cell, cell + pad, cell + pad);
    }
  }
  doc.fillColor(C.NAVY).fill();
}

// ── layouts ─────────────────────────────────────────────────────────────────

const A4 = { w: 210, h: 297, mx: 5, my: 5.5, gap: 2, b: 1 };   // mm
const A4_COLS = [A4.mx, A4.mx + W];
const A4_ROWS = [0, 1, 2, 3].map(r => A4.h - A4.my - H - r * (H + A4.gap)); // bottom y, top row first

function a4Sheet(doc, items) {
  doc.addPage({ size: 'A4', margin: 0 });
  items.forEach((it, i) => {
    const r = Math.floor(i / 2), k = i % 2;
    const x = A4_COLS[k], y = A4_ROWS[r];
    // clip each sticker to its cell: 1 mm bleed on outer sides and into the row gaps,
    // none at the shared middle cut
    const x0 = x - (k === 0 ? A4.b : 0), x1 = x + W + (k === 1 ? A4.b : 0);
    doc.save();
    doc.rect(x0 * MM, doc.page.height - (y + H + A4.b) * MM, (x1 - x0) * MM, (H + 2 * A4.b) * MM).clip();
    drawSticker(doc, x * MM, y * MM, it);
    doc.restore();
  });
  // crop ticks in the margins
  const ph = doc.page.height, line = (x1, y1, x2, y2) => doc.moveTo(x1 * MM, ph - y1 * MM).lineTo(x2 * MM, ph - y2 * MM);
  for (const x of [A4.mx, A4.mx + W, A4.mx + 2 * W]) {
    line(x, A4.h - A4.my + A4.b + 0.5, x, A4.h - 0.8);
    line(x, 0.8, x, A4.my - A4.b - 0.5);
  }
  for (const y of A4_ROWS) {
    for (const yy of [y, y + H]) {
      line(0.8, yy, A4.mx - A4.b - 0.5, yy);
      line(A4.w - A4.mx + A4.b + 0.5, yy, A4.w - 0.8, yy);
    }
  }
  doc.lineWidth(0.25).strokeColor(C.REG).stroke();
}

function singlePage(doc, it) {
  const m = BLEED + MARK + 2;                         // mm around the trim box
  doc.addPage({ size: [(W + 2 * m) * MM, (H + 2 * m) * MM], margin: 0 });
  const ox = m * MM, oy = m * MM, ph = doc.page.height;
  drawSticker(doc, ox, oy, it);
  for (const [x, y] of [[0, 0], [W, 0], [0, H], [W, H]]) {
    const PX = ox + x * MM, PY = oy + y * MM;
    const dx = x === 0 ? -1 : 1, dy = y === 0 ? -1 : 1;
    doc.moveTo(PX + dx * (BLEED + 1) * MM, ph - PY).lineTo(PX + dx * (BLEED + MARK) * MM, ph - PY);
    doc.moveTo(PX, ph - (PY + dy * (BLEED + 1) * MM)).lineTo(PX, ph - (PY + dy * (BLEED + MARK) * MM));
  }
  doc.lineWidth(0.25).strokeColor(C.REG).stroke();
}

/**
 * Build the sticker PDF. Returns a pdfkit document that is already ended:
 * pipe it to a response or collect it with pdfToBuffer().
 * @param {object} opts
 * @param {string[]} opts.links   — each tag's full /t/<code> address, in sticker order
 * @param {string}   [opts.tagType] — batch tag type, picks the wording
 * @param {'a4'|'single'} [opts.layout]
 * @param {string}   [opts.title]
 */
function buildStickerPdf({ links, tagType, layout = 'a4', title }) {
  const doc = new PDFDocument({ autoFirstPage: false, margin: 0,
    info: { Title: title || 'SafeTag stickers', Author: 'SafeTag', Creator: 'SafeTag (sftg.in)' } });
  for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, path.join(FONT_DIR, file));
  const copy = copyFor(tagType);
  const items = links.map((link, i) => ({ link, number: stickerNumber(i + 1), copy }));
  if (layout === 'single') {
    items.forEach(it => singlePage(doc, it));
  } else {
    for (let s = 0; s < items.length; s += 8) a4Sheet(doc, items.slice(s, s + 8));
  }
  doc.end();
  return doc;
}

function pdfToBuffer(doc) {
  return new Promise((resolve, reject) => {
    const parts = [];
    doc.on('data', b => parts.push(b));
    doc.on('end', () => resolve(Buffer.concat(parts)));
    doc.on('error', reject);
  });
}

module.exports = { buildStickerPdf, pdfToBuffer, copyFor, stickerNumber, COPY, DEFAULT_COPY };
