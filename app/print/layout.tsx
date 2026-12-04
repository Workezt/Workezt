/**
 * Documentos para imprimir o guardar como PDF: siempre en modo claro (texto oscuro sobre papel blanco),
 * aunque el usuario use el tema oscuro en la aplicación.
 */
export default function PrintLayout({ children }: LayoutProps<"/print">) {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: `document.documentElement.dataset.mode="light"` }} />
      <div className="min-h-screen bg-white">{children}</div>
    </>
  );
}
