"use server";

import { z } from "zod";

import { can } from "@/domain/permissions";
import {
  parsePieceBoardFilters,
  PIECES_SELECT_ALL_LIMIT,
} from "@/domain/piece-board-filters";
import { searchParamsRecord } from "@/lib/search-params";
import { createClient } from "@/lib/supabase/server";
import { INVALID_ARGS, idsArg, validArgs } from "@/lib/validation/action-args";
import { requirePermission } from "@/server/auth";
import { exportPieces, type BoardPiece } from "@/server/restorations/queries";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PIECES = PIECES_SELECT_ALL_LIMIT;

/**
 * "Elegir todas las piezas del filtro" de la vista de piezas: todas las que dan los
 * filtros de la URL (no solo la página), con su foto, para los reportes y las acciones
 * masivas. Con el mismo recorte por rol que la página (sin "falta costo" para quien no
 * ve costos, sin "por cobrar" para quien no ve montos).
 */
export async function listFilteredBoardPieces(
  query: string,
): Promise<{ items: BoardPiece[]; truncated: boolean } | { error: string }> {
  const user = await requirePermission("restauraciones.ver");
  if (!validArgs([z.string().max(4000)], [query]))
    return { error: INVALID_ARGS };
  const parsed = parsePieceBoardFilters(
    searchParamsRecord(new URLSearchParams(query)),
  );
  const showPrice = can(user.role, "piezas.precio-venta.ver");
  const showCost = can(user.role, "piezas.costo-servicio");
  const filters = {
    ...parsed,
    missing: parsed.missing.filter((m) =>
      m === "precio" ? showPrice : showCost,
    ),
    toCollect: parsed.toCollect && can(user.role, "dinero.ver"),
  };
  try {
    const items = await exportPieces(filters, {
      withClient: can(user.role, "clientes.ver"),
      withPhotos: true,
      limit: PIECES_SELECT_ALL_LIMIT + 1,
    });
    return {
      items: items.slice(0, PIECES_SELECT_ALL_LIMIT),
      truncated: items.length > PIECES_SELECT_ALL_LIMIT,
    };
  } catch {
    return { error: "No se pudieron cargar las piezas del filtro." };
  }
}

/**
 * Datos del reporte del proveedor que la vista de piezas no trae: las notas de las
 * piezas elegidas (id → nota) y el nombre de quien lo genera. Se leen de `pieces_operational`, sin dinero y con la misma
 * visibilidad por rol que el resto de las vistas.
 */
export async function getProviderReportData(
  pieceIds: string[],
): Promise<
  { notes: Record<string, string>; generatedBy: string } | { error: string }
> {
  const user = await requirePermission("restauraciones.ver");
  if (!validArgs([idsArg], [pieceIds])) return { error: INVALID_ARGS };
  const ids = [...new Set(pieceIds)];
  if (
    ids.length === 0 ||
    ids.length > MAX_PIECES ||
    !ids.every((id) => UUID.test(id))
  )
    return { error: "Las piezas elegidas no son válidas." };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("pieces_operational")
    .select("id, notes")
    .in("id", ids);
  if (error) return { error: "No se pudieron leer las notas de las piezas." };
  return {
    notes: Object.fromEntries(data.map((p) => [p.id!, p.notes ?? ""])),
    generatedBy: user.fullName,
  };
}
