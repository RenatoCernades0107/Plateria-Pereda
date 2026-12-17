begin;

select plan(9);

-- Pendientes del 2026-12-17: logística ve las piezas terminadas (retira D24), las piezas
-- de un taller incluyen las cerradas que siguen allá, se reciben de revisión las
-- rechazadas y se filtra por fecha de recibido del taller.
insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000080a1', 'ventas@term.test', '{"role":"ventas"}', '{"full_name":"Vera Ventas"}'),
  ('00000000-0000-0000-0000-0000000080a2', 'logistica@term.test', '{"role":"logistica"}', '{"full_name":"Lalo Logística"}');

insert into public.workshops (id, name) values
  ('00000000-0000-0000-0000-0000000080b1', 'Taller Terminadas');
insert into public.clients (id, kind, first_name)
  values ('00000000-0000-0000-0000-0000000080c1', 'persona', 'Tere');
insert into public.restorations (id, client_id, payment_type)
  values ('00000000-0000-0000-0000-0000000080d1', '00000000-0000-0000-0000-0000000080c1', 'contado');
-- Una sola pieza: al rechazarla en revisión, la guía queda Rechazada.
insert into public.pieces (id, restoration_id, description, price)
  values ('00000000-0000-0000-0000-0000000080e1', '00000000-0000-0000-0000-0000000080d1', 'Fuente terminada', 100);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000080a1","role":"authenticated"}', true);
select lives_ok(
  $$ select * from public.change_piece_status(array['00000000-0000-0000-0000-0000000080e1']::uuid[],
       'en_consulta', 'Revisar') $$,
  'ventas pone la pieza en Consulta'
);
select lives_ok(
  $$ select * from public.change_piece_status(array['00000000-0000-0000-0000-0000000080e1']::uuid[],
       'en_espera') $$,
  'y a esperar la respuesta del cliente'
);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000080a2","role":"authenticated"}', true);
select lives_ok(
  $$ select * from public.send_pieces_for_review(array['00000000-0000-0000-0000-0000000080e1']::uuid[],
       '00000000-0000-0000-0000-0000000080b1') $$,
  'logística la lleva a revisar'
);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000080a1","role":"authenticated"}', true);
select lives_ok(
  $$ select * from public.change_piece_status(array['00000000-0000-0000-0000-0000000080e1']::uuid[],
       'rechazada', 'No acepta') $$,
  'el cliente la rechaza con la pieza en el taller'
);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000080a2","role":"authenticated"}', true);
select results_eq(
  $$ select status::text, location::text from public.list_pieces_board(p_query => 'Fuente terminada') $$,
  $$ values ('rechazada', 'en_taller') $$,
  'logística ve la pieza rechazada que sigue en el taller (antes la guía Rechazada era "pasada")'
);
select results_eq(
  $$ select status::text from public.list_workshop_pieces('00000000-0000-0000-0000-0000000080b1') $$,
  $$ values ('rechazada') $$,
  'las piezas del taller incluyen la rechazada que sigue allá'
);
select lives_ok(
  $$ select * from public.receive_pieces_from_review(array['00000000-0000-0000-0000-0000000080e1']::uuid[]) $$,
  'logística la recibe del taller'
);
select is(
  (select count(*)::int from public.list_pieces_board(p_query => 'Fuente terminada',
     p_from => (now() at time zone 'America/Lima')::date,
     p_to => (now() at time zone 'America/Lima')::date, p_date_field => 'recibida_taller')),
  1, 'se filtra por fecha de recibido del taller'
);
select is(
  (select count(*)::int from public.list_workshop_pieces('00000000-0000-0000-0000-0000000080b1')),
  0, 'ya en la tienda, sale de las piezas del taller'
);

select * from finish();
rollback;
