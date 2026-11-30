import { Field, input } from "@/components/ui";

type Contact = { name: string; position: string | null; email: string | null; phone: string | null };

export function ContactFields({ contact, required = false }: { contact?: Contact; required?: boolean }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={required ? "Nombre del contacto *" : "Nombre del contacto"}>
        <input className={input} name="contactName" defaultValue={contact?.name} required={required} maxLength={160} />
      </Field>
      <Field label="Cargo o área"><input className={input} name="contactPosition" defaultValue={contact?.position ?? ""} maxLength={120} /></Field>
      <Field label="Correo del contacto"><input type="email" className={input} name="contactEmail" defaultValue={contact?.email ?? ""} maxLength={254} /></Field>
      <Field label="Teléfono del contacto"><input type="tel" className={input} name="contactPhone" defaultValue={contact?.phone ?? ""} maxLength={60} /></Field>
    </div>
  );
}
