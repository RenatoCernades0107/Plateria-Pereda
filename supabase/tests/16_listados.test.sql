begin;

select plan(16);

-- Estas pruebas no tratan pagos: se entrega como si el saldo estuviera confirmado (P45).
select set_config('app.deliver_with_balance', 'on', true);

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-000000000ca1', 'ventas@listados.test', '{"role":"ventas"}', '{}'),
  ('00000000-0000-0000-0000-000000000ca2', 'logistica@listados.test', '{"role":"logistica"}', '{}');

insert into public.workshops (id, name) values ('00000000-0000-0000-0000-00000000ca10', 'Taller Listados');
insert into public.clients (id, kind, first_name, last_name, document_type, document_number, shopify_customer_id) values
  ('00000000-0000-0000-0000-00000000ca20', 'persona', 'Listada', 'Uno', 'dni', '71717171', 'gid://shopify/Customer/ca20'),
  ('00000000-0000-0000-0000-00000000ca21', 'persona', 'Listada', 'Dos', null, null, 'gid://shopify/Customer/ca21');

insert into public.restorations (id, client_id, payment_type, created_at) values
  ('00000000-0000-0000-0000-00000000ca31', '00000000-0000-0000-0000-00000000ca20', 'contado', '2026-09-10T15:00:00Z'),
  ('00000000-0000-0000-0000-00000000ca32', '00000000-0000-0000-0000-00000000ca21', 'credito', '2026-09-20T15:00:00Z'),
  ('00000000-0000-0000-0000-00000000ca33', '00000000-0000-0000-0000-00000000ca21', 'contado', '2026-09-25T15:00:00Z');
insert into public.pieces (id, restoration_id, description, price, workshop_id) values
  ('00000000-0000-0000-0000-00000000ca41', '00000000-0000-0000-0000-00000000ca31', 'Fuente listada', 100, '00000000-0000-0000-0000-00000000ca10'),
  ('00000000-0000-0000-0000-00000000ca42', '00000000-0000-0000-0000-00000000ca32', 'Bandeja listada', 50, null),
  ('00000000-0000-0000-0000-00000000ca43', '00000000-0000-0000-0000-00000000ca33', 'Jarra entregada', 30, null);
-- Pagado: el estado lo calculan los pagos (Paso 11.1).
insert into public.payments (restoration_id, amount, method_name) values ('00000000-0000-0000-0000-00000000ca31', 100, 'Efectivo');
update public.restorations set status = 'completada' where id = '00000000-0000-0000-0000-00000000ca33';
update public.pieces set status = 'entregada' where id = '00000000-0000-0000-0000-00000000ca43';

-- Historial conocido: la fuente lleva 10 días en el taller.
update public.pieces set status = 'aprobada', approved_at = now() - interval '11 days',
  first_sent_at = now() - interval '10 days', last_sent_at = now() - interval '10 days'
where id = '00000000-0000-0000-0000-00000000ca41';
delete from public.piece_status_history where piece_id = '00000000-0000-0000-0000-00000000ca41';
insert into public.piece_status_history (piece_id, restoration_id, event, from_status, to_status, occurred_at) values
  ('00000000-0000-0000-0000-00000000ca41', '00000000-0000-0000-0000-00000000ca31', 'envio_taller', 'aprobada', 'aprobada', now() - interval '10 days'),
  ('00000000-0000-0000-0000-00000000ca42', '00000000-0000-0000-0000-00000000ca32', 'estado', 'aprobada', 'observada', now());
-- Una urgente y una rechazada que sigue en la tienda (por devolver, P47).
insert into public.clients (id, kind, first_name, shopify_customer_id)
  values ('00000000-0000-0000-0000-00000000ca22', 'persona', 'Otra', 'gid://shopify/Customer/ca22');
insert into public.restorations (id, client_id, payment_type)
  values ('00000000-0000-0000-0000-00000000ca34', '00000000-0000-0000-0000-00000000ca22', 'contado');
insert into public.pieces (id, restoration_id, description, price, urgent, arrived_at, estimated_delivery_date) values
  ('00000000-0000-0000-0000-00000000ca46', '00000000-0000-0000-0000-00000000ca34', 'Plato normal', 20, false, null, null),
  ('00000000-0000-0000-0000-00000000ca44', '00000000-0000-0000-0000-00000000ca34', 'Copa urgente', 20, true, null, current_date + 5),
  ('00000000-0000-0000-0000-00000000ca45', '00000000-0000-0000-0000-00000000ca34', 'Vaso por devolver', 10, false, now(), null),
  ('00000000-0000-0000-0000-00000000ca47', '00000000-0000-0000-0000-00000000ca34', 'Taza ya devuelta', 10, false, now(), null);
update public.pieces set status = 'rechazada'
  where id in ('00000000-0000-0000-0000-00000000ca45', '00000000-0000-0000-0000-00000000ca47');
-- Devuelta días atrás: las devueltas hoy siguen a la vista (ver 35_…).
update public.pieces set returned_at = now() - interval '2 days' where id = '00000000-0000-0000-0000-00000000ca47';
update public.piece_status_history set note = 'Falta brillo'
  where piece_id = '00000000-0000-0000-0000-00000000ca42' and to_status = 'observada';

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000ca1","role":"authenticated"}', true);

select results_eq(
  $$ select client_name, total, total_count from public.list_restorations(p_query => 'Listada', p_sort => 'client', p_dir => 'asc') $$,
  $$ values ('Listada Dos', 30.00::numeric, 3::bigint), ('Listada Dos', 50.00::numeric, 3::bigint), ('Listada Uno', 100.00::numeric, 3::bigint) $$,
  'ventas ve todas, con montos, ordenadas por cliente'
);
select results_eq(
  $$ select code ~ '^RES-' from public.list_restorations(p_query => '71717171') $$,
  $$ values (true) $$,
  'busca por documento del cliente'
);
select is(
  (select count(*)::int from public.list_restorations(p_query => 'Listada', p_payment_status => array['pagado']::public.payment_status[])),
  1, 'filtra por estado de pago'
);
select is(
  (select count(*)::int from public.list_restorations(p_query => 'Listada', p_payment_status => array['pagado', 'pendiente', 'parcial']::public.payment_status[])),
  (select count(*)::int from public.list_restorations(p_query => 'Listada')),
  'acepta varios estados de pago a la vez (cualquiera de)'
);
select is(
  (select count(*)::int from public.list_restorations(p_query => 'Listada', p_workshop_ids => array['00000000-0000-0000-0000-00000000ca10']::uuid[])),
  1, 'filtra por taller de alguna pieza'
);
select is(
  (select count(*)::int from public.list_restorations(p_query => 'Listada', p_from => '2026-09-15', p_to => '2026-09-21')),
  1, 'filtra por rango de fechas (Lima)'
);
select results_eq(
  $$ select total_count from public.list_restorations(p_query => 'Listada', p_limit => 1, p_offset => 1) $$,
  $$ values (3::bigint) $$,
  'pagina y devuelve el total'
);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000ca2","role":"authenticated"}', true);
select results_eq(
  $$ select count(*)::int, count(total)::int, count(payment_status)::int
     from public.list_restorations(p_query => 'Listada') $$,
  $$ values (3, 0, 0) $$,
  'logística ve también las restauraciones terminadas, sin montos (P42; 2026-12-17)'
);
select is(
  (select count(*)::int from public.list_restorations(p_query => 'Listada', p_payment_status => array['pagado']::public.payment_status[])),
  0, 'logística no filtra por dinero'
);

select results_eq(
  $$ select description, workshop_days, workshop_ongoing from public.list_pieces_board(p_query => 'listada', p_sort => 'dias_taller', p_active_only => true) $$,
  $$ values ('Fuente listada', 10, true), ('Bandeja listada', 0, false) $$,
  'la vista de piezas muestra las piezas en curso; por días en taller, primero las que llevan más'
);
select is(
  (select count(*)::int from public.list_pieces_board(p_query => 'Jarra entregada', p_active_only => true)),
  0, 'en curso (kanban): no muestra piezas entregadas otro día'
);
select results_eq(
  $$ select description, urgent from public.list_pieces_board(p_query => 'Otra', p_active_only => true) order by description $$,
  $$ values ('Copa urgente', true), ('Plato normal', false), ('Vaso por devolver', false) $$,
  'las rechazadas que siguen en la tienda aparecen (las devueltas no)'
);
select results_eq(
  $$ select description from public.list_pieces_board(p_query => 'Otra', p_urgent => true) $$,
  $$ values ('Copa urgente') $$,
  'filtra solo las urgentes'
);
select results_eq(
  $$ select description from public.list_pieces_board(p_query => 'Otra', p_to_return => true) $$,
  $$ values ('Vaso por devolver') $$,
  'filtra las piezas por devolver'
);
select results_eq(
  $$ select description from public.list_pieces_board(p_query => 'listada', p_min_workshop_days => 7) $$,
  $$ values ('Fuente listada') $$,
  'filtra por días en taller'
);
select results_eq(
  $$ select last_observation from public.list_pieces_board(p_query => 'Bandeja listada') $$,
  $$ values ('Falta brillo') $$,
  'trae la nota de la última observación'
);

select * from finish();
rollback;
