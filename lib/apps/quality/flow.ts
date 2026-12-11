/**
 * Flujo entre formatos del SGC: desde un registro, el siguiente paso con sus datos precargados
 * (brief → producción → liberación → entrega o salida no conforme → no conformidad; plan de auditoría → lista → informe…).
 * Los parámetros `f.<campo>` deben ser campos del formato destino; la prueba de uso lo verifica.
 */
/** Siguiente paso natural del flujo, con los datos del registro precargados. */
export function nextSteps(formKey: string, code: string, d: Record<string, unknown>): { label: string; href: string }[] {
  const q = (o: Record<string, unknown>) => new URLSearchParams(Object.entries(o).filter(([, v]) => typeof v === "string" && v).map(([k, v]) => [k, String(v)])).toString();
  const project = d.project as string | undefined;
  const nc = (title: string, description: string, origin: string, label = "Reportar como problema") =>
    ({ label, href: `/quality/new?${q({ title: title.slice(0, 200), description, origin, sourceRef: code, processId: d.process })}` });
  switch (formKey) {
    case "brief": return [{ label: "Diseñar la idea", href: `/quality/forms/diseno/new?${q({ "f.project": project, "f.brief": code, "f.customer": d.customer })}` }, { label: "Empezar seguimiento de producción", href: `/quality/forms/produccion/new?${q({ "f.project": project, "f.brief": code, "f.customer": d.customer })}` }];
    case "diseno": return [{ label: "Empezar seguimiento de producción", href: `/quality/forms/produccion/new?${q({ "f.project": project, "f.brief": d.brief, "f.customer": d.customer })}` }];
    case "produccion": return [{ label: "Revisión final antes de entregar", href: `/quality/forms/liberacion/new?${q({ "f.project": project, "f.production": code })}` }];
    case "liberacion": return String(d.result).startsWith("Aprobado para")
      ? [{ label: "Entrega al cliente", href: `/quality/forms/entrega/new?${q({ "f.project": project })}` }]
      : [{ label: "Registrar entregable con fallas", href: `/quality/forms/salida-nc/new?${q({ "f.project": project, "f.stage": "Revisión interna" })}` }];
    case "salida-nc": return String(d.corrective).startsWith("Sí") ? [nc(String(d.kind ?? "Entregable con fallas"), String(d.description ?? ""), "Entregable con fallas")] : [];
    case "queja": return String(d.corrective).startsWith("Sí") ? [nc(`${String(d.kind ?? "Queja")} de cliente`, String(d.description ?? ""), "Queja o reclamo de un cliente")] : [];
    case "riesgo": return String(d.effective).startsWith("No eficaz") ? [nc("Un control de riesgo no funcionó", `Riesgo: ${String(d.risk ?? "")}`, "Pasó algo que estaba en los riesgos")] : [];
    case "auditoria-plan": return [{ label: "Preguntas de la auditoría", href: `/quality/forms/auditoria-lista/new?${q({ "f.process": d.process })}` }, { label: "Informe de auditoría", href: `/quality/forms/auditoria-informe/new?${q({ "f.process": d.process })}` }];
    case "auditoria-informe": return [nc("Hallazgo de auditoría interna", "", "Auditoría interna", "Reportar el hallazgo como problema"), { label: "Calificar al auditor", href: `/quality/forms/auditoria-evaluacion/new?${q({ "f.process": d.process, "f.auditor": d.lead })}` }];
    case "proveedor": return String(d.decision) === "No aprobado" ? [nc(`Proveedor no aprobado: ${String(d.supplierName ?? "")}`, String(d.plan ?? ""), "Calificación de proveedor")] : [];
    case "medicion": return String(d.meets) === "No" ? [nc(`Meta sin cumplir: ${String(d.indicator ?? "")}`, String(d.analysis ?? ""), "Meta sin cumplir")] : [];
    default: return [];
  }
}
