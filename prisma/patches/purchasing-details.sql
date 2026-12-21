BEGIN;
-- Orden de compra: plazo de pago, TRM, lugar de entrega y condiciones para el proveedor
ALTER TABLE public."PurchaseOrder" ADD COLUMN IF NOT EXISTS "paymentTermId" TEXT;
ALTER TABLE public."PurchaseOrder" ADD COLUMN IF NOT EXISTS "exchangeRate" DECIMAL(18,4);
ALTER TABLE public."PurchaseOrder" ADD COLUMN IF NOT EXISTS "deliveryAddress" TEXT;
ALTER TABLE public."PurchaseOrder" ADD COLUMN IF NOT EXISTS "terms" TEXT;
-- Línea de compra: descuento y marca de servicio para líneas libres (sin producto)
ALTER TABLE public."PurchaseOrderLine" ADD COLUMN IF NOT EXISTS "discountPct" DECIMAL(5,2) NOT NULL DEFAULT 0;
ALTER TABLE public."PurchaseOrderLine" ADD COLUMN IF NOT EXISTS "isService" BOOLEAN NOT NULL DEFAULT false;
-- Factura de proveedor: fecha de la factura del proveedor (periodo de retenciones, UVT y vencimiento)
ALTER TABLE public."Bill" ADD COLUMN IF NOT EXISTS "supplierInvoiceDate" TIMESTAMP(3);
COMMIT;
