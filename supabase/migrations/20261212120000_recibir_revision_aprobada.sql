-- "Recibir del taller" de una pieza Aprobada que estaba en el taller por revisión
-- (reporte del 2026-12-12). Antes solo cerraba la revisión: la pieza quedaba "Sin
-- enviar" y había que "Enviar al taller" y "Recibir del taller" otra vez para que
-- pasara a En tienda. Si el cliente aprobó con la pieza aún en el taller, el taller la
-- trabajó en ese mismo viaje: la vuelta cierra la revisión y también el trabajo
-- (enviada cuando se llevó a revisar, de vuelta ahora), así que la pieza queda En
-- tienda, lista para entregar. Las demás piezas en revisión (Consulta, Espera,
-- Rechazada, Sin arreglo) siguen igual. Misma firma que 20261015120100.

create or replace function public.receive_pieces_from_review(p_piece_ids uuid[])
returns table (piece_id uuid, status public.piece_status)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_role public.app_role := private.current_app_role();
  v_piece public.pieces;
  v_worked boolean;
  v_count integer := 0;
begin
  if v_role is null or v_role not in ('admin', 'logistica') then
    raise exception 'Tu rol no puede recibir piezas del taller.' using errcode = '42501';
  end if;
  for v_piece in
    select * from public.pieces p where p.id = any (p_piece_ids) order by p.id for update
  loop
    if v_role = 'logistica' and exists (
      select 1 from public.restorations r
      where r.id = v_piece.restoration_id and private.is_past_restoration(r.id, r.status)
    ) then
      raise exception 'Tu rol no puede recibir piezas del taller.' using errcode = '42501';
    end if;
    if not private.review_open(v_piece.review_sent_at, v_piece.review_returned_at) then
      raise exception 'La pieza % no está en el taller por revisión.', v_piece.code using errcode = '23514';
    end if;
    v_worked := v_piece.status = 'aprobada';
    update public.pieces p set
      review_returned_at = now(),
      first_sent_at = case when v_worked then coalesce(p.first_sent_at, p.review_sent_at)
        else p.first_sent_at end,
      last_sent_at = case when v_worked then p.review_sent_at else p.last_sent_at end,
      last_returned_at = case when v_worked then now() else p.last_returned_at end
    where p.id = v_piece.id
    returning * into v_piece;
    perform private.add_status_history(v_piece, v_piece.status, v_piece.status, null, 'vuelta_revision');
    v_count := v_count + 1;
    piece_id := v_piece.id;
    status := v_piece.status;
    return next;
  end loop;
  if v_count = 0 then
    raise exception 'Las piezas no existen' using errcode = '23503';
  end if;
end;
$$;

revoke execute on function public.receive_pieces_from_review(uuid[]) from public, anon;
grant execute on function public.receive_pieces_from_review(uuid[]) to authenticated;
