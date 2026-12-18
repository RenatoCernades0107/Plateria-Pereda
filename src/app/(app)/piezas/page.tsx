import { Download, MoreHorizontal } from "lucide-react";
import type { Metadata } from "next";

import { FilteredEmptyState } from "@/components/empty-state";
import { FilterChips } from "@/components/filter-chips";
import { Pagination } from "@/components/pagination";
import { PageHeader } from "@/components/page-header";
import { PiecesBoardFiltersForm } from "@/components/restorations/pieces-board-filters-form";
import { PiecesKanban } from "@/components/restorations/pieces-kanban";
import { PiecesBoardTable } from "@/components/restorations/pieces-board-table";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ViewToggle } from "@/components/view-toggle";
import {
  pieceChipCountFilters,
  pieceFilterChips,
} from "@/domain/filter-presets";
import {
  parsePieceBoardFilters,
  pieceBoardHref,
  pieceBoardQuery,
  WORKSHOP_DAYS_ALERT,
} from "@/domain/piece-board-filters";
import { can } from "@/domain/permissions";
import { createClient } from "@/lib/supabase/server";
import { requirePermission } from "@/server/auth";
import { boardBalanceDue } from "@/server/restorations/board-balance";
import {
  countPiecesBoard,
  listPiecesBoard,
} from "@/server/restorations/queries";

export const metadata: Metadata = { title: "Piezas" };

export default async function PiezasPage({
  searchParams,
}: PageProps<"/piezas">) {
  const user = await requirePermission("restauraciones.ver");
  const showClient = can(user.role, "clientes.ver");
  const showPrice = can(user.role, "piezas.precio-venta.ver");
  const showCost = can(user.role, "piezas.costo-servicio");
  const showMoney = can(user.role, "dinero.ver");
  const parsed = parsePieceBoardFilters(await searchParams);
  // "Falta asignar" solo con los datos que el rol puede ver (un `falta=costo` en la URL
  // de ventas se ignora: no debe poder deducir costos).
  const filters = {
    ...parsed,
    missing: parsed.missing.filter((m) =>
      m === "precio" ? showPrice : showCost,
    ),
    // "Listas por cobrar" solo con acceso a los montos (la base de datos también lo exige).
    toCollect: parsed.toCollect && showMoney,
  };
  const supabase = await createClient();
  // Contadores de los chips: lo que daría cada uno con los demás filtros.
  const chipFilters = pieceChipCountFilters(filters, { showMoney });
  const [{ items, total, pages }, workshops, chipTotals] = await Promise.all([
    listPiecesBoard(filters, { withClient: showClient }),
    supabase
      .from("workshops")
      .select("id, name")
      .eq("active", true)
      .order("name"),
    Promise.all(
      chipFilters.map((c) => (c.active ? null : countPiecesBoard(c.filters))),
    ),
  ]);
  if (workshops.error) throw workshops.error;
  const counts = Object.fromEntries(
    chipFilters.map((c, i) => [c.key, chipTotals[i] ?? total]),
  );
  const resetHref = pieceBoardHref(parsePieceBoardFilters({}), {
    view: filters.view,
  });
  const filtered =
    pieceBoardHref(filters, { page: 1, view: "tabla" }) !== "/piezas";
  const exportQuery = pieceBoardQuery(filters, { page: 1, view: "tabla" });
  const summary =
    filters.view === "kanban" && items.length < total
      ? `Se muestran ${items.length} de ${total} piezas. Usa los filtros para ver las demás.`
      : total === 1
        ? "1 pieza"
        : `${total} piezas`;
  // "Entregar" desde una fila de la tabla pide confirmar si falta cobrar el saldo.
  const balanceDue =
    filters.view === "kanban" ? [] : await boardBalanceDue(items);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Piezas"
        description={`Piezas de todas las restauraciones, las terminadas al final. Se resaltan las que llevan ${WORKSHOP_DAYS_ALERT} días o más en el taller.`}
      />
      {/* Atajos de un clic en su propia franja, bajo el título, como en Restauraciones. */}
      <FilterChips
        label="Mostrar solo"
        chips={pieceFilterChips(filters, counts, { showMoney })}
      />
      <PiecesBoardFiltersForm
        filters={filters}
        workshops={workshops.data}
        showClient={showClient}
        showPrice={showPrice}
        showCost={showCost}
      />
      {/* Barra de la lista: cuántas hay y, juntas, las acciones de la vista. */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
        <p className="text-muted-foreground text-sm" data-testid="resumen">
          {summary}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <ViewToggle
            view={filters.view}
            tableHref={pieceBoardHref(filters, { view: "tabla", page: 1 })}
            kanbanHref={pieceBoardHref(filters, { view: "kanban" })}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" aria-label="Más acciones">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem asChild>
                <a
                  href={`/api/piezas/exportar${exportQuery ? `?${exportQuery}` : ""}`}
                  download
                >
                  <Download />
                  Exportar CSV
                </a>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {total === 0 && filtered ? (
        <FilteredEmptyState resetHref={resetHref} />
      ) : filters.view === "kanban" ? (
        <PiecesKanban
          pieces={items}
          role={user.role}
          workshops={workshops.data}
        />
      ) : (
        <>
          <PiecesBoardTable
            balanceDue={balanceDue}
            filters={filters}
            pieces={items}
            role={user.role}
            workshops={workshops.data}
            total={total}
            query={exportQuery}
          />
          <Pagination
            page={filters.page}
            pages={pages}
            total={total}
            noun={["pieza", "piezas"]}
            hrefFor={(page) => pieceBoardHref(filters, { page })}
          />
        </>
      )}
    </div>
  );
}
