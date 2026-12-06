begin;

select plan(9);

-- Estas pruebas no tratan pagos: se entrega como si el saldo estuviera confirmado (P45).
select set_config('app.deliver_with_balance', 'on', true);

-- Vista de piezas: lista todas (las terminadas al final), con rango de fechas y
-- `p_active_only` para el kanban (solo en curso y entregadas hoy).
insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-000000000db1', 'admin@historial.test', '{"role":"admin"}', '{}'),
  ('00000000-0000-0000-0000-000000000db2', 'logistica@historial.test', '{"role":"logistica"}', '{}');
insert into public.clients (id, kind, first_name)
  values ('00000000-0000-0000-0000-00000000db20', 'persona', 'Historial');
insert into public.restorations (id, client_id, payment_type) values
  ('00000000-0000-0000-0000-00000000db30', '00000000-0000-0000-0000-00000000db20', 'contado');
insert into public.pieces (id, restoration_id, description, price) values
  ('00000000-0000-0000-0000-00000000db41', '00000000-0000-0000-0000-00000000db30', 'Hoy historial', 10),
  ('00000000-0000-0000-0000-00000000db42', '00000000-0000-0000-0000-00000000db30', 'Antes historial', 10),
  ('00000000-0000-0000-0000-00000000db43', '00000000-0000-0000-0000-00000000db30', 'En curso historial', 10);
update public.pieces set status = 'entregada', delivered_at = now()
  where id = '00000000-0000-0000-0000-00000000db41';
-- Volvió del taller a la tienda hace 2 días (las otras nunca fueron al taller).
update public.pieces set status = 'entregada', delivered_at = now() - interval '3 days',
  last_sent_at = now() - interval '6 days', last_returned_at = now() - interval '2 days'
  where id = '00000000-0000-0000-0000-00000000db42';

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000db1","role":"authenticated"}', true);
select results_eq(
  $$ select description from public.list_pieces_board(p_query => 'historial', p_active_only => true) order by description $$,
  $$ values ('En curso historial'), ('Hoy historial') $$,
  'en curso: las piezas en curso y las entregadas hoy, no las de días anteriores'
);
select results_eq(
  $$ select description from public.list_pieces_board(p_query => 'historial') order by description $$,
  $$ values ('Antes historial'), ('En curso historial'), ('Hoy historial') $$,
  'la vista lista todas, también las entregadas días atrás'
);
select is(
  (select description from public.list_pieces_board(p_query => 'historial') offset 0 limit 1),
  'En curso historial', 'las terminadas van al final'
);
select results_eq(
  $$ select description from public.list_pieces_board(
       p_query => 'historial',
       p_date_field => 'entrega',
       p_from => (now() at time zone 'America/Lima')::date - 5,
       p_to => (now() at time zone 'America/Lima')::date - 1) $$,
  $$ values ('Antes historial') $$,
  'filtra por la fecha de entrega (hora de Lima)'
);
select is(
  (select count(*)::int from public.list_pieces_board(
     p_query => 'historial',
     p_from => (now() at time zone 'America/Lima')::date - 1,
     p_to => (now() at time zone 'America/Lima')::date + 1)),
  3, 'por fecha de registro (por defecto) entran las piezas registradas en el rango'
);
-- Fecha de recibido en tienda = regreso del taller (`last_returned_at`); solo db42 volvió.
select results_eq(
  $$ select description from public.list_pieces_board(
       p_query => 'historial',
       p_date_field => 'recibida',
       p_from => (now() at time zone 'America/Lima')::date - 3,
       p_to => (now() at time zone 'America/Lima')::date - 1) $$,
  $$ values ('Antes historial') $$,
  'filtra por la fecha de recibido en tienda (hora de Lima)'
);
select is(
  (select count(*)::int from public.list_pieces_board(
     p_query => 'historial', p_date_field => 'recibida',
     p_from => (now() at time zone 'America/Lima')::date - 10)),
  1, 'las que nunca volvieron del taller no entran al filtro por recibido'
);
select is(
  (select count(*)::int from public.list_pieces_board(p_query => 'historial', p_status => array['anulada']::public.piece_status[])),
  0, 'filtra por estado'
);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000db2","role":"authenticated"}', true);
select is(
  (select price from public.list_pieces_board(p_query => 'Antes historial')),
  10.00::numeric, 'logística ve el precio de venta (2026-10-19)'
);

select * from finish();
rollback;
