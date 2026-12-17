-- Pendientes del 2026-12-17:
--   1. Logística ve también las piezas terminadas: entregadas, rechazadas y "No tiene
--      arreglo" (retira D24/D50). Hasta ahora una guía Completada, Anulada o Rechazada sin
--      piezas en la tienda era "pasada" y logística no la veía ni la tocaba. Eso además
--      escondía piezas que sí necesitan a logística:
--        * rechazadas o sin arreglo que siguen en el taller por revisión (la guía Rechazada
--          las contaba como "pasada" porque no están "en tienda"), que no se podían
--          recibir del taller;
--        * piezas observadas de una guía ya Completada (el estado general solo avanza),
--          que no se podían enviar al taller.
--      Logística sigue sin ver montos ni datos del cliente (eso no depende de esta función).
--   2. Filtro de fechas de la vista de piezas: "Fecha de recibido del taller" (la última
--      vuelta del taller, por trabajo o por revisión).
--   3. Piezas de un taller (`list_workshop_pieces`): también las cerradas (rechazadas, sin
--      arreglo) que siguen físicamente en el taller.
--   4. Alerta "Guía lista para entregar" también para las guías Observadas e Internas
--      (antes solo las Normales generaban alertas).

-- 1. Ninguna guía es "pasada" para logística. La función se conserva (la usan vistas,
-- políticas y RPC) y siempre responde falso.
create or replace function private.is_past_restoration(p_id uuid, p_status public.restoration_status)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select false;
$$;

-- 3. Piezas de un taller: las vivas y las cerradas que aún están en el taller.
create or replace function public.list_workshop_pieces(
  p_workshop_id uuid,
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (
  id uuid, restoration_id uuid, restoration_code text, status public.piece_status, code text,
  quantity integer, urgent boolean, description text, service_name text, measure text,
  material_name text, weight_grams numeric, service_cost numeric, total_cost numeric,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.has_role('{admin,logistica}')) then
    raise exception 'Tu rol no puede ver las piezas de un taller.' using errcode = '42501';
  end if;
  return query
  select p.id, p.restoration_id, r.code, p.status, p.code, p.quantity, p.urgent, p.description,
    p.service_name, p.measure, p.material_name, p.weight_grams, p.service_cost,
    coalesce(sum(p.service_cost) over (), 0), count(*) over ()
  from public.pieces p
  join public.restorations r on r.id = p.restoration_id
  where p.workshop_id = p_workshop_id
    and (
      p.status in ('registrada', 'en_consulta', 'en_espera', 'aprobada', 'observada')
      or (p.status in ('rechazada', 'sin_arreglo') and p.location = 'en_taller')
    )
  order by r.code, p.number
  limit least(greatest(p_limit, 1), 500)
  offset greatest(p_offset, 0);
end;
$$;

-- 2. Vista de piezas: filtro por fecha de recibido del taller ('recibida_taller'). Misma
-- firma, columnas y permisos que 20261211120000; solo se agrega esa opción.
create or replace function public.list_pieces_board(
  p_query text default null,
  p_location public.piece_location[] default null,
  p_status public.piece_status[] default null,
  p_workshop_ids uuid[] default null,
  p_min_workshop_days integer default null,
  p_limit integer default 50,
  p_offset integer default 0,
  p_urgent boolean default false,
  p_ready boolean default false,
  p_to_return boolean default false,
  p_restoration_code text default null,
  p_no_workshop boolean default false,
  p_sort text default 'guia',
  p_dir text default 'desc',
  p_missing text[] default null,
  p_to_collect boolean default false,
  p_from date default null,
  p_to date default null,
  p_date_field text default 'registro',
  p_active_only boolean default false
)
returns table (
  id uuid,
  code text,
  restoration_id uuid,
  restoration_code text,
  client_name text,
  description text,
  service_name text,
  material_name text,
  measure text,
  weight_grams numeric,
  status public.piece_status,
  location public.piece_location,
  urgent boolean,
  ready_for_delivery boolean,
  workshop_id uuid,
  workshop_name text,
  arrived_at timestamptz,
  workshop_days integer,
  workshop_ongoing boolean,
  last_observation text,
  service_cost numeric,
  price numeric,
  has_order boolean,
  photo_path text,
  review_sent_at timestamptz,
  review_returned_at timestamptz,
  quantity integer,
  location_since timestamptz,
  observed_at timestamptz,
  last_sent_at timestamptz,
  last_returned_at timestamptz,
  first_sent_at timestamptz,
  to_return boolean,
  estimated_delivery_date date,
  workshop_delivery_date date,
  registered_at timestamptz,
  finished_at timestamptz,
  total_count bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  -- Rol del usuario, resuelto una sola vez. `has_role()` y `current_app_role()` son
  -- SECURITY DEFINER (no se expanden en la consulta): llamarlas dentro de un filtro las
  -- ejecuta, con su consulta a `profiles`, una vez por fila.
  with me as materialized (
    select private.current_app_role() as app_role
  ),
  today as materialized (
    select private.lima_today() as d
  ),
  pieces_today as materialized (
    select p.*,
      -- Entregada (o devuelta al cliente) hoy, en hora de Lima.
      (
        (p.status = 'entregada' and p.delivered_at is not null
          and (p.delivered_at at time zone 'America/Lima')::date = t.d)
        or (p.status in ('rechazada', 'sin_arreglo') and p.returned_at is not null
          and (p.returned_at at time zone 'America/Lima')::date = t.d)
      ) as finished_today,
      (p.status in ('rechazada', 'sin_arreglo') and p.location in ('sin_enviar', 'en_tienda')) as to_return,
      -- Terminada: ya no requiere trabajo (entregada, anulada o rechazada ya devuelta).
      (
        p.status in ('entregada', 'anulada')
        or (p.status in ('rechazada', 'sin_arreglo') and p.location not in ('sin_enviar', 'en_tienda'))
      ) as is_finished,
      -- Cuándo se entregó, devolvió o anuló; null si sigue en curso.
      case
        when p.status in ('entregada', 'anulada')
          or (p.status in ('rechazada', 'sin_arreglo') and p.location not in ('sin_enviar', 'en_tienda'))
        then coalesce(
          case p.status
            when 'entregada' then p.delivered_at
            when 'anulada' then p.cancelled_at
            else p.returned_at
          end,
          (select max(h.occurred_at) from public.piece_status_history h
           where h.piece_id = p.id and h.to_status = p.status),
          p.updated_at
        )
      end as finished_at
    from public.pieces p
    cross join today t
  ),
  base as (
    select p.*, r.code as restoration_code, r.created_at as restoration_created_at,
      c.display_name as client_name, w.name as workshop_name,
      r.shopify_order_id is not null as has_order
    from pieces_today p
    join public.restorations r on r.id = p.restoration_id
    join public.clients c on c.id = r.client_id
    left join public.workshops w on w.id = p.workshop_id
    where (select app_role from me) is not null
      -- Solo en curso (el kanban sin filtros): sin anuladas y las entregadas o devueltas
      -- solo el día en que terminaron. Si no, salen todas, las terminadas al final.
      and (
        not coalesce(p_active_only, false)
        or (
          p.status <> 'anulada'
          and (p.status <> 'entregada' or p.finished_today)
          and (
            not (p.status in ('rechazada', 'sin_arreglo') and p.location not in ('sin_enviar', 'en_tienda'))
            or p.finished_today
          )
        )
      )
      -- Logística no ve restauraciones pasadas (D24). Solo una guía cerrada puede ser
      -- "pasada": el CASE evita llamar a la función (con su consulta) por cada pieza de
      -- las guías en curso.
      and (
        coalesce((select app_role from me) in ('admin', 'ventas'), false)
        or not case when r.status in ('completada', 'anulada', 'rechazada')
          then private.is_past_restoration(r.id, r.status) else false end
      )
      -- Rango de fechas (Lima), por fecha de registro, de recibido en tienda, de recibido del
      -- taller o de entrega/cierre.
      and (
        p_from is null and p_to is null
        or (
          case p_date_field
            when 'entrega' then (p.finished_at at time zone 'America/Lima')::date
            when 'recibida' then (p.arrived_at at time zone 'America/Lima')::date
            -- Última vuelta del taller, por trabajo o por revisión.
            when 'recibida_taller' then
              (greatest(p.last_returned_at, p.review_returned_at) at time zone 'America/Lima')::date
            else (p.created_at at time zone 'America/Lima')::date
          end
        ) between coalesce(p_from, date '-infinity') and coalesce(p_to, date 'infinity')
      )
      and (coalesce(cardinality(p_location), 0) = 0 or p.location = any (p_location))
      and (coalesce(cardinality(p_status), 0) = 0 or p.status = any (p_status))
      -- Talleres elegidos y/o "sin taller": basta con cumplir uno.
      and (
        coalesce(cardinality(p_workshop_ids), 0) = 0 and not coalesce(p_no_workshop, false)
        or p.workshop_id = any (p_workshop_ids)
        or (coalesce(p_no_workshop, false) and p.workshop_id is null)
      )
      and (not coalesce(p_urgent, false) or p.urgent)
      -- Listas: para entregar o para devolver al cliente.
      and (not coalesce(p_ready, false) or p.ready_for_delivery or p.to_return)
      and (not coalesce(p_to_return, false) or p.to_return)
      -- Falta asignar: sin precio y/o sin costo de servicio (0 cuenta como asignado); basta
      -- con cumplir una opción. Cada rama solo para quien ve ese dato (como las columnas de
      -- salida): sin ello, ventas podría deducir qué piezas tienen costo.
      and (
        coalesce(cardinality(p_missing), 0) = 0
        or ('precio' = any (p_missing) and p.price is null
            and coalesce((select app_role from me) in ('admin', 'ventas', 'logistica'), false))
        or ('costo' = any (p_missing) and p.service_cost is null
            and coalesce((select app_role from me) in ('admin', 'logistica'), false))
      )
      -- Listas por cobrar: lista para entregar y su guía Normal aún debe dinero (pago
      -- pendiente o parcial y saldo > 0); es la misma cuenta del KPI del dashboard. Solo
      -- para quien ve los montos (como `dinero.ver`): sin ello, el filtro delataría qué
      -- guías no están pagadas.
      and (
        not coalesce(p_to_collect, false)
        or (p.ready_for_delivery and r.kind = 'normal'
            and r.payment_status in ('pendiente', 'parcial') and r.balance > 0
            and coalesce((select app_role from me) in ('admin', 'ventas'), false))
      )
      and (
        nullif(trim(p_query), '') is null
        or p.code ilike '%' || trim(p_query) || '%'
        or p.description ilike '%' || trim(p_query) || '%'
        or c.display_name ilike '%' || trim(p_query) || '%'
      )
      and (
        nullif(regexp_replace(coalesce(p_restoration_code, ''), '\D', '', 'g'), '') is null
        or ltrim(regexp_replace(r.code, '\D', '', 'g'), '0')
          = ltrim(regexp_replace(p_restoration_code, '\D', '', 'g'), '0')
      )
  ),
  -- Los días en taller salen del historial de cada pieza (caro): se calculan para todas
  -- solo si se filtra u ordena por ellos; si no, solo para la página que se muestra.
  enriched as (
    select b.*, (b.wd ->> 'days')::integer as workshop_days, (b.wd ->> 'ongoing')::boolean as workshop_ongoing
    from (
      select b.*,
        -- CASE: sin filtro ni orden por días, la función ni se llama.
        case when p_min_workshop_days is not null or p_sort = 'dias_taller' then
          (select to_jsonb(w) from public.workshop_days(private.piece_history_json(b.id), now()) w limit 1)
        end as wd
      from base b
    ) b
  ),
  page as (
    select x.* from (
    select e.*, count(*) over () as total_count,
      row_number() over (order by e.is_finished, e.finished_today,
          -- Guía: la más reciente (o la más antigua) y sus piezas en orden.
          case when o.s = 'guia' and o.d = 'asc' then e.restoration_created_at end asc,
          case when o.s = 'guia' and o.d = 'desc' then e.restoration_created_at end desc,
          case when o.s = 'guia' then e.number end asc,
          case when o.s = 'fecha' and o.d = 'asc' then e.created_at end asc,
          case when o.s = 'fecha' and o.d = 'desc' then e.created_at end desc,
          -- Precio: las que no tienen, al final.
          case when o.s = 'precio' and o.sees_price and o.d = 'asc' then e.price end asc nulls last,
          case when o.s = 'precio' and o.sees_price and o.d = 'desc' then e.price end desc nulls last,
          -- Días en taller: primero las que siguen en el taller.
          case when o.s = 'dias_taller' then e.workshop_ongoing end desc,
          case when o.s = 'dias_taller' and o.d = 'asc' then e.workshop_days end asc,
          case when o.s = 'dias_taller' and o.d = 'desc' then e.workshop_days end desc,
          e.created_at, e.code) as ord
  from enriched e
  cross join lateral (
    select
      case when p_sort in ('guia', 'fecha', 'precio', 'dias_taller') then p_sort else 'guia' end as s,
      case when p_dir = 'asc' then 'asc' else 'desc' end as d,
      coalesce((select app_role from me) in ('admin', 'ventas', 'logistica'), false) as sees_price
  ) o
  where p_min_workshop_days is null or e.workshop_days >= p_min_workshop_days
    ) x
    -- Las entregadas hoy, al final: ya no requieren trabajo. Luego, el orden elegido.
    order by x.ord
  limit least(greatest(p_limit, 1), 5000)
  offset greatest(p_offset, 0)
  )
  select e.id, e.code, e.restoration_id, e.restoration_code, e.client_name, e.description,
    e.service_name, e.material_name, e.measure, e.weight_grams,
    e.status, e.location, e.urgent, e.ready_for_delivery, e.workshop_id, e.workshop_name,
    e.arrived_at, (e.w ->> 'days')::integer, (e.w ->> 'ongoing')::boolean,
    (select h.note from public.piece_status_history h
     where h.piece_id = e.id and h.event = 'estado' and h.to_status = 'observada'
     order by h.occurred_at desc, h.id desc limit 1),
    case when coalesce((select app_role from me) in ('admin', 'logistica'), false) then e.service_cost end,
    case when coalesce((select app_role from me) in ('admin', 'ventas', 'logistica'), false) then e.price end,
    e.has_order,
    (select f.path from public.restoration_files f
     where f.piece_id = e.id and f.category = 'antes'
       and f.mime_type in ('image/jpeg', 'image/png', 'image/webp')
     order by f.created_at, f.id limit 1),
    e.review_sent_at, e.review_returned_at,
    e.quantity,
    public.piece_location_since(e.location, e.status, e.created_at, e.arrived_at, e.observed_at,
      e.last_sent_at, e.last_returned_at, e.review_sent_at, e.review_returned_at, e.delivered_at,
      e.returned_at, e.cancelled_at),
    e.observed_at, e.last_sent_at, e.last_returned_at, e.first_sent_at,
    e.to_return,
    e.estimated_delivery_date,
    e.workshop_delivery_date,
    e.created_at,
    e.finished_at,
    e.total_count
  from (
    select e.*,
      case when e.wd is null then
        (select to_jsonb(w) from public.workshop_days(private.piece_history_json(e.id), now()) w limit 1)
      else e.wd end as w
    from page e
  ) e
  order by e.ord;
$$;

revoke execute on function public.list_pieces_board(text, public.piece_location[], public.piece_status[], uuid[], integer, integer, integer, boolean, boolean, boolean, text, boolean, text, text, text[], boolean, date, date, text, boolean) from public, anon;
grant execute on function public.list_pieces_board(text, public.piece_location[], public.piece_status[], uuid[], integer, integer, integer, boolean, boolean, boolean, text, boolean, text, text, text[], boolean, date, date, text, boolean) to authenticated;

-- 4. Alertas: "Guía lista para entregar" en todos los tipos de guía (las Observadas e
-- Internas también se avisan al quedar listas). Las de aprobación y espera siguen solo
-- para las Normales: las otras nacen aprobadas y no esperan al cliente.
create or replace function private.notify_piece_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind public.alert_kind;
  v_live integer;
  v_approved integer;
  v_waiting integer;
  v_tx bigint := txid_current();
  v_recipient uuid;
  v_notification uuid;
  v_estado boolean;
  v_lista boolean;
begin
  -- El evento pudo deshacerse antes de confirmar.
  if not exists (select 1 from public.piece_status_history h where h.id = new.id) then
    return null;
  end if;

  -- Retroceder estado: la pieza sale de las alertas del paso que se deshizo.
  if new.event = 'retroceso' then
    delete from private.notification_events e
    using public.notifications n
    where n.id = e.notification_id
      and e.piece_id = new.piece_id
      and n.kind = any (case new.from_status
        when 'aprobada' then '{aprobacion_parcial,aprobacion_total}'
        when 'en_espera' then '{pieza_en_espera,guia_en_espera}'
        else '{}' end::public.alert_kind[]);
    return null;
  end if;

  -- Aprobación y espera: solo las guías Normales. "Lista": todas.
  v_estado := new.event = 'estado' and new.to_status in ('aprobada', 'en_espera')
    and new.from_status is distinct from new.to_status
    and exists (
      select 1 from public.restorations r where r.id = new.restoration_id and r.kind = 'normal'
    );

  -- ¿La guía pasó a Lista en esta transacción? Su estado antes del primer movimiento
  -- de la transacción lo guarda la foto de "Deshacer".
  select r.status = 'lista' and s.prev is not null and s.prev <> 'lista'
  into v_lista
  from public.restorations r
  left join lateral (
    select sn.restoration_status as prev
    from private.piece_move_snapshots sn
    join public.pieces p on p.id = sn.piece_id
    where p.restoration_id = r.id and sn.txid = v_tx
    order by sn.id
    limit 1
  ) s on true
  where r.id = new.restoration_id;
  v_lista := coalesce(v_lista, false);

  if not v_estado and not v_lista then
    return null;
  end if;

  select count(*) filter (where p.status not in ('anulada', 'rechazada', 'sin_arreglo')),
    count(*) filter (where p.status not in ('anulada', 'rechazada', 'sin_arreglo')
      and p.approved_at is not null),
    count(*) filter (where p.status = 'en_espera')
  into v_live, v_approved, v_waiting
  from public.pieces p where p.restoration_id = new.restoration_id;

  -- Para cada destinatario se elige qué alerta recibe.
  for v_recipient, v_kind in
    with wanted as (
      select (
        case when v_estado then
          case
            when new.to_status = 'aprobada' and v_approved >= v_live then array['aprobacion_total']
            when new.to_status = 'aprobada' then array['aprobacion_parcial']
            when v_waiting >= v_live then array['guia_en_espera', 'pieza_en_espera']
            else array['pieza_en_espera']
          end
        else array[]::text[] end
        || case when v_lista then array['guia_lista'] else array[]::text[] end
      )::public.alert_kind[] as kinds
    ),
    candidates as (
      select k.id as kind, p.id as user_id
      from wanted w
      cross join public.alert_settings k
      join public.profiles p on p.active and p.role = any (private.alert_roles(k.id))
      where k.enabled
        and not (p.id = any (k.muted_user_ids))
        and p.id is distinct from new.actor_id
        and k.id = any (w.kinds)
    )
    -- "Guía en espera" reemplaza a "Pieza en espera" para quien recibe las dos.
    select distinct on (c.user_id, (c.kind = 'guia_lista')) c.user_id, c.kind
    from candidates c
    order by c.user_id, (c.kind = 'guia_lista'), (c.kind = 'guia_en_espera') desc
  loop
    insert into public.notifications as n
      (recipient_id, kind, restoration_id, actor_id, actor_name, data, txid)
    values (
      v_recipient, v_kind, new.restoration_id, new.actor_id, new.actor_name,
      jsonb_build_object('live', v_live, 'approved', v_approved, 'waiting', v_waiting), v_tx
    )
    on conflict (recipient_id, kind, restoration_id, txid) do update
      set data = excluded.data
    returning n.id into v_notification;

    insert into private.notification_events (notification_id, history_id, piece_id)
    values (v_notification, new.id, new.piece_id)
    on conflict do nothing;
  end loop;

  -- Las leídas de más de 60 días se borran solas.
  delete from public.notifications n
  where n.read_at is not null and n.read_at < now() - interval '60 days';
  return null;
end;
$$;

revoke execute on function private.notify_piece_status() from public, anon, authenticated;
