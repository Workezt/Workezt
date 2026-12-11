/**
 * Flujo entre formatos del SGC: desde un registro, el siguiente paso con sus datos precargados
 * (brief → producción → liberación → entrega o salida no conforme → no conformidad; plan de auditoría → lista → informe…).
 * Los parámetros `f.<campo>` deben ser campos del formato destino; la prueba de uso lo verifica.
 */
/** Siguiente paso natural del flujo, con los datos del registro precargados. */
export function nextSteps(formKey: string, code: string, d: Record<string, unknown>): { label: string; href: string }[] {
  const q = (o: Record<string, unknown>) => new URLSearchParams(Object.entries(o).filter(([, v]) => typeof v === "string" && v).map(([k, v]) => [k, String(v)])).toString();
  const project = d.project as string | undefined;
  const nc = (title: string, description: string, origin: string, label = "Abrir no conformidad") =>
    ({ label, href: `/quality/new?${q({ title: title.slice(0, 200), description, origin, sourceRef: code, processId: d.process })}` });
  switch (formKey) {
    case "brief": return [{ label: "Iniciar control de producción", href: `/quality/forms/produccion/new?${q({ "f.project": project, "f.brief": code, "f.customer": d.customer })}` }];
    case "produccion": return [{ label: "Revisar y liberar", href: `/quality/forms/liberacion/new?${q({ "f.project": project, "f.production": code })}` }];
    case "liberacion": return String(d.result).startsWith("Aprobado para")
      ? [{ label: "Acta de entrega final", href: `/quality/forms/entrega/new?${q({ "f.project": project })}` }]
      : [{ label: "Registrar salida no conforme", href: `/quality/forms/salida-nc/new?${q({ "f.project": project, "f.stage": "Revisión interna" })}` }];
    case "salida-nc": return String(d.corrective).startsWith("Sí") ? [nc(String(d.kind ?? "Salida no conforme"), String(d.description ?? ""), "Salida no conforme")] : [];
    case "queja": return String(d.corrective).startsWith("Sí") ? [nc(`${String(d.kind ?? "Queja")} de cliente`, String(d.description ?? ""), "Queja o reclamo de cliente")] : [];
    case "riesgo": return String(d.effective).startsWith("No eficaz") ? [nc("Control de riesgo no eficaz", `Riesgo: ${String(d.risk ?? "")}`, "Riesgo materializado")] : [];
    case "auditoria-plan": return [{ label: "Lista de verificación", href: `/quality/forms/auditoria-lista/new?${q({ "f.process": d.process })}` }, { label: "Informe de auditoría", href: `/quality/forms/auditoria-informe/new?${q({ "f.process": d.process })}` }];
    case "auditoria-informe": return [nc("Hallazgo de auditoría interna", "", "Auditoría interna", "Abrir no conformidad del hallazgo"), { label: "Evaluar al auditor", href: `/quality/forms/auditoria-evaluacion/new?${q({ "f.process": d.process, "f.auditor": d.lead })}` }];
    case "proveedor": return String(d.decision) === "No aprobado" ? [nc(`Proveedor no aprobado: ${String(d.supplierName ?? "")}`, String(d.plan ?? ""), "Evaluación de proveedores")] : [];
    case "medicion": return String(d.meets) === "No" ? [nc(`Indicador fuera de meta: ${String(d.indicator ?? "")}`, String(d.analysis ?? ""), "Indicador fuera de meta")] : [];
    default: return [];
  }
}
