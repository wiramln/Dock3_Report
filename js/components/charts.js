// Pure SVG chart components with floating interactive tooltips and keyboard focus support.
import { escapeSvg } from "../utils/format.js";

function positionTooltip(container, tooltip, clientX, clientY, targetEl) {
  const cRect = container.getBoundingClientRect();
  const tRect = targetEl?.getBoundingClientRect();
  const tipW = tooltip.offsetWidth || 190;
  const tipH = tooltip.offsetHeight || 110;

  let rawX = typeof clientX === "number" && clientX > 0
    ? clientX - cRect.left + container.scrollLeft + 14
    : (tRect ? (tRect.left - cRect.left + container.scrollLeft + tRect.width / 2 - tipW / 2) : 12);
  let rawY = typeof clientY === "number" && clientY > 0
    ? clientY - cRect.top - tipH - 10
    : (tRect ? (tRect.top - cRect.top - tipH - 8) : 8);

  const maxX = Math.max(8, container.scrollWidth - tipW - 8);
  const clampedX = Math.max(8, Math.min(rawX, maxX));
  const clampedY = rawY < 6 ? 8 : Math.min(rawY, Math.max(8, container.clientHeight - tipH - 6));

  tooltip.style.left = `${Math.round(clampedX)}px`;
  tooltip.style.top = `${Math.round(clampedY)}px`;
}

function bindTooltipHandlers(container, selector, renderHtml) {
  if (container.dataset.tooltipBound === "1") return;
  container.dataset.tooltipBound = "1";

  const show = (el, ev) => {
    const tooltip = container.querySelector(".chart-tooltip");
    if (!tooltip || !el) return;
    tooltip.innerHTML = renderHtml(el);
    tooltip.classList.remove("hidden");
    positionTooltip(container, tooltip, ev?.clientX || 0, ev?.clientY || 0, el);
  };

  const hide = () => {
    const tooltip = container.querySelector(".chart-tooltip");
    if (tooltip) tooltip.classList.add("hidden");
  };

  container.addEventListener("pointerover", (ev) => {
    const target = ev.target.closest(selector);
    if (target && container.contains(target)) show(target, ev);
  });
  container.addEventListener("pointermove", (ev) => {
    const target = ev.target.closest(selector);
    if (target && container.contains(target)) show(target, ev);
  });
  container.addEventListener("pointerleave", hide);
  container.addEventListener("focusin", (ev) => {
    const target = ev.target.closest(selector);
    if (target && container.contains(target)) show(target, null);
  });
  container.addEventListener("focusout", (ev) => {
    if (!container.contains(ev.relatedTarget)) hide();
  });
}

export function renderFlightsBarChart(container, series, minThreshold, thresholdLabel) {
  if (!container) return;
  if (!series.length) {
    container.innerHTML = `<div class="empty-state">Belum ada data misi pada periode dan filter ini.</div>`;
    return;
  }

  const width = 680;
  const height = 258;
  const padL = 44;
  const padR = 16;
  const padT = 30;
  const padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const maxVal = Math.max(minThreshold + 1, ...series.map((s) => s.fp + s.sc + s.adhoc + s.fail), 4);
  const bw = Math.min(44, (innerW / series.length) * 0.62);

  const grid = [0, 0.25, 0.5, 0.75, 1].map((frac) => {
    const y = padT + innerH * (1 - frac);
    const val = Math.round(maxVal * frac);
    const dash = frac === 0 ? "" : `stroke-dasharray="3 3"`;
    return `<line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="#E2E8F0" stroke-width="1" ${dash}/>
            <text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="11" font-family="JetBrains Mono, monospace" fill="#64748B">${val}</text>`;
  }).join("");

  const bars = series.map((s, i) => {
    const total = s.sc + s.fp + s.adhoc + s.fail;
    const effective = s.sc + s.fp + s.adhoc;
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
      ? `<text x="${cx}" y="${Math.max(12, yFail - 6)}" text-anchor="middle" font-size="11" font-weight="600" font-family="JetBrains Mono, monospace" fill="#0F172A">${total}</text>`
      : "";
    return `<g class="chart-bar-group" tabindex="0" role="img" aria-label="${tip}"
      data-label="${safeLabel}" data-total="${total}" data-effective="${effective}"
      data-sc="${s.sc}" data-fp="${s.fp}" data-adhoc="${s.adhoc}" data-fail="${s.fail}" data-min="${minThreshold}">
      <rect x="${x - 4}" y="${padT}" width="${bw + 8}" height="${innerH}" fill="transparent"/>
      ${hSc > 0 ? `<rect x="${x}" y="${ySc}" width="${bw}" height="${hSc}" rx="${hFp + hAd + hFail === 0 ? 3 : 0}" fill="#0F172A"/>` : ""}
      ${hFp > 0 ? `<rect x="${x}" y="${yFp}" width="${bw}" height="${hFp}" rx="${hAd + hFail === 0 ? 3 : 0}" fill="#B91C1C"/>` : ""}
      ${hAd > 0 ? `<rect x="${x}" y="${yAd}" width="${bw}" height="${hAd}" rx="${hFail === 0 ? 3 : 0}" fill="#0F766E"/>` : ""}
      ${hFail > 0 ? `<rect x="${x}" y="${yFail}" width="${bw}" height="${hFail}" rx="3" fill="#CBD5E1"/>` : ""}
      ${valLabel}
      <text x="${cx}" y="${height - 10}" text-anchor="middle" font-size="11" font-weight="500" fill="#475569">${safeLabel}</text>
    </g>`;
  }).join("");

  const yMin = padT + innerH * (1 - minThreshold / maxVal);
  const safeThresholdLabel = escapeSvg(thresholdLabel);
  const thresholdSvg = `
    <line x1="${padL}" y1="${yMin}" x2="${width - padR}" y2="${yMin}" stroke="#B91C1C" stroke-width="1.5" stroke-dasharray="5 4"/>
    <rect x="${width - padR - 148}" y="${Math.max(4, yMin - 18)}" width="148" height="16" rx="4" fill="#FEF2F2" stroke="#FECACA" stroke-width="1"/>
    <text x="${width - padR - 6}" y="${Math.max(15, yMin - 6)}" text-anchor="end" font-size="10.5" font-weight="600" fill="#B91C1C">${safeThresholdLabel}</text>
  `;

  container.innerHTML = `<svg viewBox="0 0 ${width} ${height}" style="width:100%;height:auto;min-width:440px" role="img" aria-label="Grafik realisasi penerbangan dengan garis batas minimum 3 penerbangan per hari">${grid}${bars}${thresholdSvg}</svg>
    <div class="chart-tooltip hidden" role="tooltip"></div>`;

  container.dataset.chartType = "bars";
  bindTooltipHandlers(container, ".chart-bar-group", (el) => {
    const label = escapeSvg(el.dataset.label || "-");
    const total = Number(el.dataset.total || 0);
    const eff = Number(el.dataset.effective || 0);
    const sc = Number(el.dataset.sc || 0);
    const fp = Number(el.dataset.fp || 0);
    const adhoc = Number(el.dataset.adhoc || 0);
    const fail = Number(el.dataset.fail || 0);
    const minReq = Number(el.dataset.min || 0);
    const ok = eff >= minReq;
    return `
      <div class="chart-tooltip-title">${label}</div>
      <div class="chart-tooltip-row"><span>Total Misi</span><strong>${total}</strong></div>
      <div class="chart-tooltip-row"><span>SC (Security)</span><strong>${sc}</strong></div>
      <div class="chart-tooltip-row"><span>FP (Fire)</span><strong>${fp}</strong></div>
      <div class="chart-tooltip-row"><span>Ad-Hoc</span><strong>${adhoc}</strong></div>
      <div class="chart-tooltip-row"><span>Jadwal / Batal</span><strong>${fail}</strong></div>
      <div class="chart-tooltip-status ${ok ? "" : "is-deficit"}">${ok ? `Memenuhi target (>= ${minReq})` : `Kurang ${minReq - eff} dari target ${minReq}`}</div>
    `;
  });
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
  const W = 560, H = 228, pL = 42, pR = 40, pT = 22, pB = 30;
  const iW = W - pL - pR, iH = H - pT - pB;
  const xAt = (i) => pL + (i / (pts.length - 1)) * iW;
  const yB = (v) => pT + iH * (1 - v / 100);
  const yW = (v) => pT + iH * (1 - v / 14);
  const bPath = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${xAt(i)} ${yB(p.b)}`).join(" ");
  const bArea = `${bPath} L ${xAt(pts.length - 1)} ${pT + iH} L ${xAt(0)} ${pT + iH} Z`;
  const wPath = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${xAt(i)} ${yW(p.w)}`).join(" ");
  const caption = hasLive
    ? "Data sampel telemetri penerbangan aktif."
    : "Profil ilustratif (menunggu sampel telemetri AirData/MQTT).";

  const yGrid = [0, 50, 100].map((val) => {
    const y = yB(val);
    return `<line x1="${pL}" y1="${y}" x2="${W - pR}" y2="${y}" stroke="#E2E8F0" stroke-width="1" stroke-dasharray="3 3"/>
      <text x="${pL - 6}" y="${y + 4}" text-anchor="end" font-size="10.5" font-family="JetBrains Mono, monospace" fill="#64748B">${val}%</text>`;
  }).join("");

  const markers = pts.map((p, i) => `
    <g class="telemetry-point" tabindex="0" role="img" aria-label="${escapeSvg(`Menit ${p.t}: Baterai ${p.b}%, Angin ${p.w} m/s`)}"
      data-t="${escapeSvg(p.t)}" data-b="${escapeSvg(p.b)}" data-w="${escapeSvg(p.w)}">
      <circle cx="${xAt(i)}" cy="${yB(p.b)}" r="10" fill="transparent"/>
      <circle cx="${xAt(i)}" cy="${yB(p.b)}" r="4" fill="#FFFFFF" stroke="#0F172A" stroke-width="2"/>
      <circle cx="${xAt(i)}" cy="${yW(p.w)}" r="3.5" fill="#FFFFFF" stroke="#0F766E" stroke-width="2"/>
    </g>
  `).join("");

  container.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;min-width:360px" role="img" aria-label="Grafik profil baterai dan angin">
    <defs>
      <linearGradient id="dock3BattGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#0F172A" stop-opacity="0.14"/>
        <stop offset="100%" stop-color="#0F172A" stop-opacity="0.01"/>
      </linearGradient>
    </defs>
    ${yGrid}
    <line x1="${pL}" y1="${yB(94)}" x2="${W - pR}" y2="${yB(94)}" stroke="#B91C1C" stroke-dasharray="4 4" stroke-width="1"/>
    <text x="${pL + 56}" y="${yB(94) - 6}" font-size="11" font-weight="600" fill="#B91C1C">Take-off min. 94%</text>
    <line x1="${pL}" y1="${yW(10)}" x2="${W - pR}" y2="${yW(10)}" stroke="#B45309" stroke-dasharray="4 4" stroke-width="1"/>
    <text x="${W - pR - 4}" y="${yW(10) - 4}" text-anchor="end" font-size="11" font-weight="600" fill="#B45309">Batas angin 10 m/s</text>
    <path d="${bArea}" fill="url(#dock3BattGrad)"/>
    <path d="${bPath}" fill="none" stroke="#0F172A" stroke-width="2.2" stroke-linejoin="round"/>
    <path d="${wPath}" fill="none" stroke="#0F766E" stroke-width="2" stroke-linejoin="round"/>
    ${markers}
    ${pts.map((p, i) => `<text x="${xAt(i)}" y="${H - 8}" text-anchor="middle" font-size="11" font-family="JetBrains Mono, monospace" fill="#475569">${escapeSvg(p.t)}</text>`).join("")}
  </svg><div class="chart-tooltip hidden" role="tooltip"></div><p class="chart-caption-note">${caption}</p>`;

  bindTooltipHandlers(container, ".telemetry-point", (el) => {
    const t = escapeSvg(el.dataset.t || "-");
    const b = Number(el.dataset.b || 0);
    const w = Number(el.dataset.w || 0);
    const windOk = w <= 10;
    return `
      <div class="chart-tooltip-title">Sampel ${t}</div>
      <div class="chart-tooltip-row"><span>Baterai</span><strong>${b}%</strong></div>
      <div class="chart-tooltip-row"><span>Kecepatan Angin</span><strong>${w} m/s</strong></div>
      <div class="chart-tooltip-status ${windOk ? "" : "is-deficit"}">${windOk ? "Angin dalam batas aman" : "Melebihi batas 10 m/s"}</div>
    `;
  });
}
