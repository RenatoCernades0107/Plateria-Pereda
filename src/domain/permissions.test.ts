import { describe, expect, it } from "vitest";

import type { AppRole } from "@/lib/roles";

import {
  ALL_PERMISSIONS,
  can,
  homePathFor,
  type Permission,
} from "./permissions";

// Matriz esperada, escrita aparte del código: si alguien cambia un permiso, este test lo detecta.
const A = "admin";
const V = "ventas";
const L = "logistica";
const ESPERADO: Record<Permission, AppRole[]> = {
  "restauraciones.ver": [A, V, L],
  "restauraciones.editar": [A, V],
  "restauraciones.ver-pasadas": [A, V, L],
  "piezas.editar": [A, V, L],
  "dinero.ver": [A, V],
  "pagos.registrar": [A, V],
  "pagos.corregir": [A],
  "piezas.consultar-aprobar-anular": [A, V],
  "piezas.pasar-a-espera": [A, V, L],
  "piezas.marcar-llegada": [A, V, L],
  "piezas.enviar-recibir-taller": [A, L],
  "piezas.asignar-taller": [A, L],
  "piezas.costo-servicio": [A, L],
  "piezas.precio-venta": [A, V, L],
  "piezas.precio-venta.ver": [A, V, L],
  "piezas.marcar-urgente": [A, V, L],
  "piezas.entregar-observar": [A, V, L],
  "fotos.subir": [A, V, L],
  "fotos.eliminar-ajenas": [A],
  "talleres.gestionar": [A, L],
  "talleres.eliminar": [A],
  "guias.exportar-pdf": [A, V],
  "guias.exportar-pdf-taller": [A, V, L],
  "guias.mensaje-cotizacion": [A, V, L],
  "clientes.ver": [A, V],
  "clientes.editar": [A, V],
  "clientes.fusionar": [A],
  "clientes.convertir": [A],
  "cotizador.usar": [A, V],
  "cotizaciones.seguimiento": [A, V, L],
  "cotizaciones.asignar-taller": [A, L],
  "cotizaciones-whatsapp.usar": [A, V],
  "dashboard.ver": [A, V],
  "dashboard.margenes": [A],
  "historial.ver": [A, V],
  "usuarios.gestionar": [A],
  "configuracion.gestionar": [A],
  "auditoria.ver": [A],
};

const ROLES: AppRole[] = [A, V, L];

describe("matriz de permisos", () => {
  it("cubre exactamente las acciones esperadas", () => {
    expect([...ALL_PERMISSIONS].sort()).toEqual(Object.keys(ESPERADO).sort());
  });

  const casos = ALL_PERMISSIONS.flatMap((permission) =>
    ROLES.map(
      (role) =>
        [permission, role, ESPERADO[permission].includes(role)] as const,
    ),
  );

  it.each(casos)("%s para %s → %s", (permission, role, permitido) => {
    expect(can(role, permission)).toBe(permitido);
  });

  it("logística no ve clientes ni exporta la guía en PDF", () => {
    for (const permission of ["clientes.ver", "guias.exportar-pdf"] as const) {
      expect(can(L, permission)).toBe(false);
    }
  });

  it("logística edita piezas, exporta la guía para taller y ve el mensaje de cotización", () => {
    expect(can(L, "piezas.editar")).toBe(true);
    expect(can(L, "restauraciones.editar")).toBe(false);
    expect(can(L, "guias.exportar-pdf-taller")).toBe(true);
    expect(can(L, "guias.mensaje-cotizacion")).toBe(true);
    expect(can(L, "cotizador.usar")).toBe(false);
  });

  it("logística hace el seguimiento de las cotizaciones aprobadas y asigna el taller, pero no las edita", () => {
    expect(can(L, "cotizaciones.seguimiento")).toBe(true);
    expect(can(L, "cotizaciones.asignar-taller")).toBe(true);
    expect(can(V, "cotizaciones.asignar-taller")).toBe(false);
    expect(can(L, "cotizador.usar")).toBe(false);
  });

  it("logística ve y edita el precio de venta de la pieza, pero no los totales", () => {
    expect(can(L, "piezas.precio-venta.ver")).toBe(true);
    expect(can(L, "piezas.precio-venta")).toBe(true);
    expect(can(L, "dinero.ver")).toBe(false);
    expect(can(V, "piezas.precio-venta")).toBe(true);
  });

  it("logística no ve totales, pagos, métricas ni historial", () => {
    for (const permission of [
      "dinero.ver",
      "pagos.registrar",
      "dashboard.ver",
      "historial.ver",
    ] as const) {
      expect(can(L, permission)).toBe(false);
    }
  });
});

describe("homePathFor", () => {
  it("lleva a cada rol a su primera pantalla", () => {
    expect(homePathFor(A)).toBe("/dashboard");
    expect(homePathFor(V)).toBe("/dashboard");
    expect(homePathFor(L)).toBe("/piezas");
  });
});
