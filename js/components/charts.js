// Pure SVG chart components with minimum 3 flights/day threshold line (no external chart library needed).
import { escapeSvg } from "../utils/format.js";

export function renderFlightsBarChart(container, series, minThreshold, thresholdLabel) {
  if (!container) return;
  if (!series.length) {
    container.innerHTML = `<div class="empty-state">Belum ada data misi pada periode dan filter ini.</div>`;
    return;
  }

  const width = 680;
  const height = 252;
  const padL = 42;
  const padR = 16;
  const padT = 28;
  const padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const maxVal = Math.max(minThreshold + 1, ...series.map((s) => s.fp + s.sc + s.adhoc + s.fail), 4);
  const bw = Math.min(44, (innerW / series.length) * 0.62);

  const grid = [0, 0.5, 1].map((frac) => {
    const y = padT + innerH * (1 - frac);
    const val = Math.round(maxVal * frac);
    return `<line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="#E5E7EB" stroke-width="1"/>
            <text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="12" fill="#4B5563">${val}</text>`;
  }).join("");

  const bars = series.map((s, i) => {
    const total = s.sc + s.fp + s.adhoc + s.fail;
    const cx = padL + (innerW / series.length) * (i + 0.5);
    const x = cx - bw / 2;
    const hSc = (s.sc / maxVal) * innerH;
    const hFp = (s.fp / maxVal) * innerH;
    const hAd = (s.adhoc / maxVal) * innerH;
    const hFail = (s.fail / maxVal) * innerH;
    const ySc = padT + innerH - hSc;
    const yFp = ySc - hFp;
    const yAd = yFp - hAd;
    const yFail = yAd - hFail;
    const safeLabel = escapeSvg(s.label);
    const tip = escapeSvg(`${s.label}: Total ${total} | SC ${s.sc}, FP ${s.fp}, Ad-Hoc ${s.adhoc}, Terjadwal/Berjalan/Batal ${s.fail}`);
    const valLabel = total > 0
      ? `<text x="${cx}" y="${Math.max(12, yFail - 5)}" text-anchor="middle" font-size="11" font-weight="600" fill="#111827">${total}</text>`
      : "";
    return `<g>
      <title>${tip}</title>
      <rect x="${x}" y="${ySc}" width="${bw}" height="${hSc}" fill="#111827"/>
      <rect x="${x}" y="${yFp}" width="${bw}" height="${hFp}" fill="#B91C1C"/>
      <rect x="${x}" y="${yAd}" width="${bw}" height="${hAd}" fill="#0F766E"/>
      <rect x="${x}" y="${yFail}" width="${bw}" height="${hFail}" fill="#D1D5DB"/>
      ${valLabel}
      <text x="${cx}" y="${height - 10}" text-anchor="middle" font-size="12" fill="#4B5563">${safeLabel}</text>
    </g>`;
  }).join("");

  const yMin = padT + innerH * (1 - minThreshold / maxVal);
  const safeThresholdLabel = escapeSvg(thresholdLabel);
  const thresholdSvg = `
    <line x1="${padL}" y1="${yMin}" x2="${width - padR}" y2="${yMin}" stroke="#B91C1C" stroke-width="1.5" stroke-dasharray="5 4"/>
    <text x="${width - padR}" y="${Math.max(12, yMin - 5)}" text-anchor="end" font-size="12" font-weight="600" fill="#B91C1C">${safeThresholdLabel}</text>
  `;

  container.innerHTML = `<svg viewBox="0 0 ${width} ${height}" style="width:100%;height:auto;min-width:440px" role="img" aria-label="Grafik realisasi penerbangan dengan garis batas minimum 3 penerbangan per hari">${grid}${bars}${thresholdSvg}</svg>`;
}

export function renderTelemetrySvg(container, livePoints = null) {
  if (!container) return;
  const hasLive = Array.isArray(livePoints) && livePoints.length >= 2;
  const pts = hasLive
    ? livePoints
    : [
      { t: "00m", b: 98, w: 4.1 },
      { t: "05m", b: 84, w: 5.4 },
      { t: "10m", b: 69, w: 7.2 },
      { t: "15m", b: 55, w: 9.8 },
      { t: "20m", b: 41, w: 7.4 },
      { t: "25m", b: 28, w: 5.0 },
    ];
  const W = 560, H = 220, pL = 40, pR = 40, pT = 18, pB = 30;
  const iW = W - pL - pR, iH = H - pT - pB;
  const xAt = (i) => pL + (i / (pts.length - 1)) * iW;
  const yB = (v) => pT + iH * (1 - v / 100);
  const yW = (v) => pT + iH * (1 - v / 14);
  const bPath = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${xAt(i)} ${yB(p.b)}`).join(" ");
  const wPath = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${xAt(i)} ${yW(p.w)}`).join(" ");
  const caption = hasLive
    ? "Data sampel telemetri penerbangan aktif."
    : "Profil ilustratif (menunggu sampel telemetri AirData/MQTT).";

  container.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;min-width:360px" role="img" aria-label="Grafik profil baterai dan angin">
    <line x1="${pL}" y1="${yB(94)}" x2="${W - pR}" y2="${yB(94)}" stroke="#B91C1C" stroke-dasharray="4 4" stroke-width="1"/>
    <text x="${pL + 4}" y="${yB(94) - 4}" font-size="12" fill="#B91C1C">Take-off min. 94%</text>
    <line x1="${pL}" y1="${yW(10)}" x2="${W - pR}" y2="${yW(10)}" stroke="#B45309" stroke-dasharray="4 4" stroke-width="1"/>
    <text x="${W - pR - 4}" y="${yW(10) - 4}" text-anchor="end" font-size="12" fill="#B45309">Batas angin 10 m/s</text>
    <line x1="${pL}" y1="${pT + iH}" x2="${W - pR}" y2="${pT + iH}" stroke="#E5E7EB" stroke-width="1"/>
    <path d="${bPath}" fill="none" stroke="#111827" stroke-width="2.2"/>
    <path d="${wPath}" fill="none" stroke="#0F766E" stroke-width="2"/>
    ${pts.map((p, i) => `<text x="${xAt(i)}" y="${H - 8}" text-anchor="middle" font-size="12" fill="#4B5563">${escapeSvg(p.t)}</text>`).join("")}
  </svg><p class="chart-caption-note">${caption}</p>`;
}
