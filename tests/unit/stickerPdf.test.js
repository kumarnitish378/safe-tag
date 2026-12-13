const zlib = require('zlib');
const { buildStickerPdf, pdfToBuffer, copyFor, stickerNumber, COPY, DEFAULT_COPY } = require('../../lib/stickerPdf');
const { TAG_TYPES } = require('../../lib/tagTypes');

const links = n => Array.from({ length: n }, (_, i) => `https://sftg.in/t/CODE${String(i).padStart(5, '0')}`);
const pageCount = buf => (buf.toString('latin1').match(/\/Type \/Page\b/g) || []).length;

describe('sticker PDF', () => {
  it('puts 8 stickers on each A4 sheet', async () => {
    const buf = await pdfToBuffer(buildStickerPdf({ links: links(17), tagType: 'vehicle' }));
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pageCount(buf)).toBe(3);
    expect(buf.toString('latin1')).toMatch(/\/MediaBox \[0 0 595\.28 841\.89\]/);
  });

  it('puts one sticker per page in the single layout, with bleed and marks', async () => {
    const buf = await pdfToBuffer(buildStickerPdf({ links: links(5), layout: 'single' }));
    expect(pageCount(buf)).toBe(5);
    // 100 x 70 mm trim + 13 mm each side = 126 x 96 mm
    expect(buf.toString('latin1')).toMatch(/\/MediaBox \[0 0 357\.16\d* 272\.12\d*\]/);
  });

  it('embeds the fonts it uses', async () => {
    const s = (await pdfToBuffer(buildStickerPdf({ links: links(1) }))).toString('latin1');
    expect(s).toMatch(/InterDisplay-ExtraBold/);
    expect(s).toMatch(/Inter-SemiBold/);
  });

  it('numbers stickers from 0001', () => {
    expect(stickerNumber(1)).toBe('0001');
    expect(stickerNumber(100)).toBe('0100');
    expect(stickerNumber(12345)).toBe('12345');
  });

  it('uses the Classic car wording for vehicle batches', () => {
    expect(copyFor('vehicle').lines.join(' ')).toBe('Scan to reach the car owner');
    expect(copyFor('vehicle').pill).toBe('Blocking you?');
  });

  it('has wording for every registry type and falls back for others', () => {
    for (const t of Object.keys(TAG_TYPES)) expect(COPY[t]).toBeDefined();
    expect(copyFor('universal')).toBe(DEFAULT_COPY);
    expect(copyFor('nonsense')).toBe(DEFAULT_COPY);
    for (const c of [...Object.values(COPY), DEFAULT_COPY]) expect(c.lines).toHaveLength(3);
  });
});
