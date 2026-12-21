// Helpers for generating official KPN report structures, WhatsApp Lapsit, and CSV exports.

export function aggregateWeeklyRows(docks, missions, detections, inputs, complianceMap) {
  return docks.map((d) => {
    const dMissions = missions.filter((m) => m.dock_id === d.id && m.status !== "Suspend");
    const dDet = detections.filter((x) => x.dock_id === d.id);
    const dInputs = inputs.filter((i) => i.dock_id === d.id);
    const comp = complianceMap.get(d.id);

    const total = dMissions.length;
    const security = dMissions.filter((m) => m.fungsi === "SECURITY_PATROL").length;
    const hotspot = dMissions.filter((m) => m.fungsi === "FIRE_PATROL").length;
    const adhoc = dMissions.filter((m) => m.fungsi === "AD_HOC").length;

    const done = dMissions.filter((m) => m.status === "Selesai").length;
    const rth = dMissions.filter((m) => m.status === "RTH").length;
    const cancel = dMissions.filter((m) => m.status === "Cancel" || m.status === "Hold").length;

    const aiTemp = dDet.filter((x) => x.object_type === "HOTSPOT").length;
    const aiVehicle = dDet.filter((x) => x.object_type === "VEHICLE").length;
    const aiBoat = dDet.filter((x) => x.object_type === "BOAT").length;
    const aiHuman = dDet.filter((x) => x.object_type === "HUMAN").length;

    const confTemp = dInputs.reduce((s, i) => s + (i.confirmed_fire_count || 0), 0);
    const confVehicle = dInputs.reduce((s, i) => s + (i.confirmed_vehicle_count || 0), 0);
    const confBoat = dInputs.reduce((s, i) => s + (i.confirmed_boat_count || 0), 0);
    const confHuman = dInputs.reduce((s, i) => s + (i.confirmed_human_count || 0), 0);

    const latestInput = dInputs[dInputs.length - 1] || {};
    const activityNote = dInputs.map((i) => i.activity_note).filter(Boolean).join("; ") || comp?.ikStatus || "Kurang - proses alasan";
    const activityReason = dInputs.map((i) => i.activity_reason || i.non_compliance_reason_detail).filter(Boolean).join("; ") || "";
    const deviceStatusParts = [
      `Dock: ${d.dock_active_status || (d.operational_status === "OFFLINE" ? "TIDAK_AKTIF" : "AKTIF")}`,
      `Drone: ${d.drone_active_status || "AKTIF"}`,
      `Relay: ${d.relay_present === false ? "TIDAK_TERPASANG" : (d.relay_active_status || "AKTIF")}`,
    ];
    const remarks = dInputs.map((i) => i.remarks).filter(Boolean).join(" ") || (d.operational_status !== "ONLINE" ? `Status unit: ${d.operational_status}` : "-");

    return {
      dock: d,
      site: d.site_code || d.fh2_project_name,
      ptName: d.pt_name || "-",
      total,
      security,
      hotspot,
      adhoc,
      done,
      donePct: total ? Math.round((done / total) * 100) : 0,
      rth,
      rthPct: total ? Math.round((rth / total) * 100) : 0,
      cancel,
      cancelPct: total ? Math.round((cancel / total) * 100) : 0,
      aiTemp,
      aiVehicle,
      aiBoat,
      aiHuman,
      aiTotal: aiTemp + aiVehicle + aiBoat + aiHuman,
      confTemp,
      confVehicle,
      confBoat,
      confHuman,
      confTotal: confTemp + confVehicle + confBoat + confHuman,
      ikStatus: comp?.ikStatus || "Kurang - proses alasan",
      activityNote,
      activityReason,
      latestInput,
      deviceStatusSummary: deviceStatusParts.join(" | "),
      scorePct: comp?.scorePct ?? 0,
      remarks,
    };
  });
}

function escapeHtmlBasic(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Generates an executive weekly email package filtered for a specific Region Head:
 * subject, inline-CSS HTML body (with weekly table + analysis), plain text body, mailto URL, and .eml file content.
 */
export function buildRegionHeadEmail({ region, head, periodLabel, rows = [], analysis }) {
  const headName = head?.head_name || `Region Head ${region}`;
  const headEmail = head?.head_email || "";
  const ccEmails = head?.cc_emails || "";
  const subject = `[Dock3_Report] Laporan Mingguan Operasional DJI Dock 3 - ${region} (${periodLabel})`;

  const doneText = analysis?.what_happened || "Belum ada analisis untuk periode ini.";
  const findings = Array.isArray(analysis?.key_findings_json) ? analysis.key_findings_json : [];
  const actions = Array.isArray(analysis?.action_items_json) ? analysis.action_items_json : [];

  const htmlRows = rows.map((r) => `
    <tr>
      <td style="border:1px solid #d1d5db;padding:6px 8px;">${escapeHtmlBasic(r.ptName || r.dock.pt_name || "-")}</td>
      <td style="border:1px solid #d1d5db;padding:6px 8px;font-weight:600;">${escapeHtmlBasic(r.site)}<div style="font-size:11px;color:#6b7280;font-weight:400;">${escapeHtmlBasic(r.dock.fh2_project_name)}</div></td>
      <td style="border:1px solid #d1d5db;padding:6px 8px;text-align:right;">${r.total}</td>
      <td style="border:1px solid #d1d5db;padding:6px 8px;text-align:right;">${r.hotspot}</td>
      <td style="border:1px solid #d1d5db;padding:6px 8px;text-align:right;">${r.security}</td>
      <td style="border:1px solid #d1d5db;padding:6px 8px;text-align:right;">${r.adhoc}</td>
      <td style="border:1px solid #d1d5db;padding:6px 8px;text-align:right;">${r.done} (${r.donePct}%)</td>
      <td style="border:1px solid #d1d5db;padding:6px 8px;text-align:right;">${r.aiTotal} / ${r.confTotal}</td>
      <td style="border:1px solid #d1d5db;padding:6px 8px;">${escapeHtmlBasic(r.activityNote)}</td>
      <td style="border:1px solid #d1d5db;padding:6px 8px;">${escapeHtmlBasic(r.activityReason || "-")}</td>
      <td style="border:1px solid #d1d5db;padding:6px 8px;font-size:11px;">${escapeHtmlBasic(r.deviceStatusSummary)}</td>
    </tr>`).join("");

  const htmlBody = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111827;line-height:1.5;max-width:1020px;">
  <p>Yth. Bapak/Ibu <strong>${escapeHtmlBasic(headName)}</strong>,</p>
  <p>Berikut kami sampaikan laporan mingguan operasional <strong>DJI Dock 3</strong> khusus <strong>${escapeHtmlBasic(region)}</strong> untuk periode <strong>${escapeHtmlBasic(periodLabel)}</strong>.</p>
  <h3 style="margin:16px 0 8px;font-size:14px;color:#111827;">1. Tabel Mingguan Operasional (${escapeHtmlBasic(region)})</h3>
  <table style="border-collapse:collapse;width:100%;font-size:12px;">
    <thead>
      <tr style="background:#b91c1c;color:#ffffff;">
        <th style="border:1px solid #991b1b;padding:7px 8px;text-align:left;">PT</th>
        <th style="border:1px solid #991b1b;padding:7px 8px;text-align:left;">Unit / Site</th>
        <th style="border:1px solid #991b1b;padding:7px 8px;text-align:right;">Total</th>
        <th style="border:1px solid #991b1b;padding:7px 8px;text-align:right;">FP</th>
        <th style="border:1px solid #991b1b;padding:7px 8px;text-align:right;">SC</th>
        <th style="border:1px solid #991b1b;padding:7px 8px;text-align:right;">Ad-Hoc</th>
        <th style="border:1px solid #991b1b;padding:7px 8px;text-align:right;">Selesai</th>
        <th style="border:1px solid #991b1b;padding:7px 8px;text-align:right;">AI / Conf.</th>
        <th style="border:1px solid #991b1b;padding:7px 8px;text-align:left;">Catatan Kegiatan</th>
        <th style="border:1px solid #991b1b;padding:7px 8px;text-align:left;">Alasan / Keterangan</th>
        <th style="border:1px solid #991b1b;padding:7px 8px;text-align:left;">Status Perangkat</th>
      </tr>
    </thead>
    <tbody>
      ${htmlRows || `<tr><td colspan="11" style="border:1px solid #d1d5db;padding:10px;text-align:center;color:#6b7280;">Tidak ada unit pada region ini.</td></tr>`}
    </tbody>
  </table>
  <h3 style="margin:18px 0 6px;font-size:14px;color:#111827;">2. Analisis: Apa yang Sudah Dilakukan</h3>
  <p style="margin:0 0 8px;">${escapeHtmlBasic(doneText)}</p>
  ${findings.length ? `<ul style="margin:4px 0 12px 18px;padding:0;">${findings.map((f) => `<li>${escapeHtmlBasic(f)}</li>`).join("")}</ul>` : ""}
  <h3 style="margin:14px 0 6px;font-size:14px;color:#111827;">3. Perbaikan ke Depan</h3>
  <ul style="margin:4px 0 14px 18px;padding:0;">
    ${(actions.length ? actions : ["Pertahankan jadwal patroli minimal 3 kali/hari dan pantau status aktif Dock, Drone, serta Relay."]).map((a) => `<li>${escapeHtmlBasic(a)}</li>`).join("")}
  </ul>
  <p style="color:#4b5563;font-size:12px;">Demikian disampaikan. Mohon arahan dan tindak lanjut apabila diperlukan.<br/>Salam,<br/><strong>Tim Analis DJI Dock 3 - GIS HO KPN Plantation</strong></p>
</div>`;

  const textRows = rows.map((r) =>
    `- ${r.ptName || r.dock.pt_name || "-"} | ${r.site}: Total ${r.total} (FP:${r.hotspot}, SC:${r.security}, Ad-Hoc:${r.adhoc}), Selesai ${r.done} (${r.donePct}%), AI/Conf ${r.aiTotal}/${r.confTotal} | Catatan Kegiatan: ${r.activityNote} | Alasan: ${r.activityReason || "-"} | ${r.deviceStatusSummary}`
  ).join("\n");

  const textBody = `Yth. Bapak/Ibu ${headName},

Berikut laporan mingguan operasional DJI Dock 3 khusus ${region} (${periodLabel}):

1. Ringkasan Tabel Mingguan
${textRows || "- Tidak ada data unit."}

2. Analisis: Apa yang Sudah Dilakukan
${doneText}
${findings.map((f) => `- ${f}`).join("\n")}

3. Perbaikan ke Depan
${(actions.length ? actions : ["Pertahankan jadwal patroli minimal 3 kali/hari."]).map((a) => `- ${a}`).join("\n")}

Salam,
Tim Analis DJI Dock 3 - GIS HO KPN Plantation`;

  const mailtoParams = new URLSearchParams();
  if (ccEmails) mailtoParams.set("cc", ccEmails);
  mailtoParams.set("subject", subject);
  mailtoParams.set("body", textBody);
  const mailtoUrl = `mailto:${encodeURIComponent(headEmail)}?${mailtoParams.toString()}`;

  const boundary = "----=_Dock3ReportBoundary";
  const emlContent = [
    `To: ${headEmail || ""}`,
    ccEmails ? `Cc: ${ccEmails}` : null,
    `Subject: ${subject}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset="UTF-8"`,
    `Content-Transfer-Encoding: 8bit`,
    ``,
    textBody,
    ``,
    `--${boundary}`,
    `Content-Type: text/html; charset="UTF-8"`,
    `Content-Transfer-Encoding: 8bit`,
    ``,
    `<!doctype html><html><head><meta charset="UTF-8"/></head><body>${htmlBody}</body></html>`,
    ``,
    `--${boundary}--`,
  ].filter((line) => line !== null).join("\r\n");

  return { subject, htmlBody, textBody, mailtoUrl, emlContent };
}

export function buildWhatsAppLapsit({ title, periodLabel, scopeLabel, metrics, analysis }) {
  const findingsText = (analysis?.key_findings_json || []).map((f) => `- ${f}`).join("\n");
  const actionsText = (analysis?.action_items_json || []).map((a) => `- ${a}`).join("\n");
  return `${title.toUpperCase()}
Periode: ${periodLabel}
Cakupan: ${scopeLabel}
Acuan: IK 001/plantech/IK/V/2026 Rev 03

1. Ringkasan Misi
- Target min.: ${metrics.targetMinFlights} penerbangan
- Memenuhi target: ${metrics.effectiveFlown} (FP: ${metrics.fpFlown}, SC: ${metrics.scFlown}, Ad-Hoc: ${metrics.adhocFlown})
- Selesai: ${metrics.doneCount} | RTH: ${metrics.rthCount} | Hold: ${metrics.holdCount} | Cancel: ${metrics.cancelCount}
- Pelanggaran baterai <94%: ${metrics.batteryViolations}
- Skor evaluasi rata-rata: ${metrics.avgScorePct}%

2. Deteksi AI & Terkonfirmasi
- Deteksi AI: ${metrics.aiTotal} (Hotspot >90 C: ${metrics.aiHotspot}, Keamanan: ${metrics.aiSecurity})
- Kasus terkonfirmasi: ${metrics.confirmedTotal}

3. Analisis (${analysis?.engine === "RULE_BASED_FALLBACK" ? "Rule-Based" : "AI"})
${analysis?.what_happened || "-"}

Temuan Utama:
${findingsText || "- Tidak ada temuan kritis."}

Tindak Lanjut:
${actionsText || "- Pertahankan operasional normal."}`;
}

export function exportRowsToCsv(filename, headers, rows) {
  const escape = (val) => {
    const s = String(val ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [headers.join(","), ...rows.map((r) => r.map(escape).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
