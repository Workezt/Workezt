import NextLink from "next/link";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field } from "@/components/ui";
import { importAction } from "../../actions";
import { Header } from "../../_ui";

export const metadata = { title: "Importar Excel de dotación" };

/** Base de dotación en Excel: personas, datos que falten en la ficha y tallas de cada prenda. */
export default async function ImportPeople() {
  const ctx = await requireModule("dotacion", "dotacion.write");
  const items = await ctx.db.dotacionItem.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" }, select: { name: true } });
  const check = "h-5 w-5 accent-[var(--ork-violet)]";
  return (
    <>
      <Header title="Importar Excel" subtitle="Sube la base de dotación: una fila por persona y una columna por prenda con su talla."
        actions={<NextLink href="/dotacion/personas" className={btn.secondary}>Volver a Personas</NextLink>} />
      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <ActionForm action={importAction} className="space-y-4">
            <Field label="Archivo de Excel (.xlsx)" hint="Puede tener varias hojas: en cada una se busca la fila de títulos.">
              <input type="file" name="file" accept=".xlsx" required className="block w-full text-sm" />
            </Field>
            <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" name="dryRun" defaultChecked className={check} />Solo revisar: mostrar qué pasaría sin guardar nada</label>
            <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" name="createPeople" defaultChecked className={check} />Crear en Talento Humano a quien no exista</label>
            <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" name="createItems" defaultChecked className={check} />Agregar al catálogo las prendas que no existan</label>
            <SubmitButton className={btn.primary} pendingText="Leyendo el archivo…">Revisar o importar</SubmitButton>
            <p className="text-xs text-slate-500">Primero revisa con la casilla «Solo revisar» marcada; si el resumen está bien, desmárcala y sube el archivo otra vez para guardar.</p>
          </ActionForm>
        </Card>
        <Card title="Formato" className="lg:col-span-2">
          <div className="space-y-2 text-sm text-slate-600">
            <p>La fila de títulos debe traer <b>Nombres</b> y <b>Fecha de ingreso</b>. También se leen: Empresa, Cédula o Número de documento, Área, Cargo, Sexo (F o M), Salario y Sede.</p>
            <p>Cada columna adicional es una prenda y su celda trae la talla (o «SIN TALLA»). Se reconocen por su nombre en el catálogo: {items.map((i) => i.name).join(", ")}.</p>
            <p>A cada persona se la busca primero por cédula y luego por nombre. De su ficha solo se completan los datos vacíos: lo que Talento Humano ya tiene no se reemplaza.</p>
            <p>Si el archivo trae varias empresas, solo entran las filas de esta empresa. Las entregas, pedidos y existencias no cambian.</p>
          </div>
        </Card>
      </div>
    </>
  );
}
