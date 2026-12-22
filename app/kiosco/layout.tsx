/** Pantallas de kiosco: sin la barra ni el menú de la aplicación, a pantalla completa. */
export default function KioskLayout({ children }: LayoutProps<"/kiosco">) {
  return <div className="min-h-screen bg-[#22104a] text-white">{children}</div>;
}
