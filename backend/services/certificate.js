// Phase 12: certificate of completion for a finished training plan
// (GP1 Fig. 30 / Table 30: Training Materials tab "Certifications").
//
//   toPdf({ traineeName, planName, courseCount, minutes, completedOn, number })
//     → Promise<Buffer>   one A4 landscape page
//
// Built in memory on request and never stored, like the Phase 8 reports.
// Whether the trainee may have one is decided in routes/me.js (the plan must
// be completed); this file only draws it. Built-in Helvetica, so the same
// limit as the reports applies: Latin text only.
const PDFDocument = require('pdfkit');

// The locked design palette (frontend/src/styles/tokens.css), as in reportExport.js.
const COLORS = {
  primary: '#5F6367',   // Flint Gray
  accent: '#A8854A',    // Prom Gold
  text: '#2A2D2F',      // Dark Slate
  muted: '#6B6F73',
};
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

// "2026-11-14" → "14 November 2026"
function longDate(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

function hoursText(minutes) {
  if (!minutes) return null;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h && `${h} h`, m && `${m} min`].filter(Boolean).join(' ');
}

// The certificate number is derived from the assignment id, so the same
// certificate always shows the same number and no new column is needed.
const certificateNumber = (assignId, completedOn) =>
  `RJ-${String(completedOn).slice(0, 4)}-${assignId.replace(/-/g, '').slice(0, 8).toUpperCase()}`;

function toPdf({ traineeName, planName, courseCount, minutes, completedOn, number }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4', layout: 'landscape', margin: 0,
      info: { Title: `Certificate of Completion - ${planName}`, Author: 'RJ Training System' },
    });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width;
    const H = doc.page.height;
    const center = (text, y, font, size, color, opts = {}) => {
      doc.font(font).fontSize(size).fillColor(color)
        .text(text, 60, y, { width: W - 120, align: 'center', ...opts });
    };

    // Frame: a gold outer line and a thin grey inner line.
    doc.lineWidth(3).strokeColor(COLORS.accent).rect(24, 24, W - 48, H - 48).stroke();
    doc.lineWidth(0.8).strokeColor(COLORS.primary).rect(34, 34, W - 68, H - 68).stroke();

    center('ROYAL JORDANIAN  ·  TRAINING SYSTEM', 72, 'Helvetica-Bold', 11, COLORS.accent, { characterSpacing: 2 });
    center('Certificate of Completion', 108, 'Helvetica-Bold', 34, COLORS.text);
    doc.lineWidth(1.2).strokeColor(COLORS.accent).moveTo(W / 2 - 60, 160).lineTo(W / 2 + 60, 160).stroke();

    center('This certifies that', 190, 'Helvetica', 13, COLORS.muted);
    center(traineeName, 214, 'Helvetica-Bold', 28, COLORS.text);
    center('has successfully completed the training plan', 262, 'Helvetica', 13, COLORS.muted);
    center(planName, 288, 'Helvetica-Bold', 20, COLORS.primary);

    const facts = [`${courseCount} course${courseCount === 1 ? '' : 's'}`, hoursText(minutes)].filter(Boolean).join('  ·  ');
    center(facts, 330, 'Helvetica', 12, COLORS.muted);

    // Completed on (left) and certificate number (right).
    const y = H - 150;
    doc.lineWidth(0.8).strokeColor(COLORS.primary);
    doc.moveTo(110, y).lineTo(330, y).stroke();
    doc.moveTo(W - 330, y).lineTo(W - 110, y).stroke();
    doc.font('Helvetica-Bold').fontSize(12).fillColor(COLORS.text)
      .text(longDate(completedOn), 110, y - 20, { width: 220, align: 'center' })
      .text(number, W - 330, y - 20, { width: 220, align: 'center' });
    doc.font('Helvetica').fontSize(9).fillColor(COLORS.muted)
      .text('Date completed', 110, y + 6, { width: 220, align: 'center' })
      .text('Certificate number', W - 330, y + 6, { width: 220, align: 'center' });

    center('Issued by the RJ Training System when every course in the plan was completed.',
      H - 82, 'Helvetica', 8.5, COLORS.muted);

    doc.end();
  });
}

module.exports = { toPdf, certificateNumber, longDate };
