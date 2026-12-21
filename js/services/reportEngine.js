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

    const remarks = dInputs.map((i) => i.remarks).filter(Boolean).join(" ") || (d.operational_status !== "ONLINE" ? `Status unit: ${d.operational_status}` : "-");

    return {
      dock: d,
      site: d.site_code || d.fh2_project_name,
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
      scorePct: comp?.scorePct ?? 0,
      remarks,
    };
  });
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
