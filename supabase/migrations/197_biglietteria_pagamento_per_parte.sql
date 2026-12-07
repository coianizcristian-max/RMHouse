-- 197 — Biglietteria: come si paga, separato per biglietti e per ogni opzione extra
--   «Come si paga» dell'evento vale per i BIGLIETTI (contributo, tariffe, offerta). Ogni opzione extra ha il suo:
--   come i biglietti (di serie) · online prima · all'ingresso · durante l'evento.
--   Ogni prenotazione divide il totale in: online (si paga prima, con promemoria) · ingresso_cent (lo incassa la scuola
--   all'ingresso) · evento_cent (si paga sul posto a chi fornisce, la scuola non lo incassa).
--   Se la parte online è 0 la prenotazione è confermata subito (biglietti per email); altrimenti si aspetta il pagamento
--   della sola parte online. «Pagato all'ingresso» incassa la parte all'ingresso (ingresso_incassato_at).
--   Le prenotazioni fatte col 241/242 (metodo «ingresso»/«evento») vengono convertite.
-- Va dopo la 196. Si può rilanciare.

alter table biglietteria_prenotazioni add column if not exists ingresso_cent int not null default 0;
alter table biglietteria_prenotazioni add column if not exists evento_cent int not null default 0;
alter table biglietteria_prenotazioni add column if not exists ingresso_incassato_at timestamptz;
alter table biglietteria_prenotazioni add column if not exists ingresso_pagamento_id uuid references pagamenti(id) on delete set null;
update biglietteria_prenotazioni set ingresso_cent = totale_cent where metodo = 'ingresso' and stato = 'gratis' and ingresso_cent = 0 and totale_cent > 0;
update biglietteria_prenotazioni set evento_cent = totale_cent where metodo = 'evento' and stato = 'gratis' and evento_cent = 0 and totale_cent > 0;

-- come si paga ciascuna parte: modo dei biglietti dell'evento e, per ogni opzione, il suo (o quello dei biglietti)
create or replace function biglietteria_modo_biglietti(s biglietteria_spettacoli)
returns text language sql immutable as $$
  select case when s.paga_evento then 'evento' when s.paga_ingresso then 'ingresso' else 'online' end;
$$;
-- p_extra: le opzioni scelte [{id, quantita, prezzo_cent, paga?}] → {online, ingresso, evento}
create or replace function biglietteria_parti(s biglietteria_spettacoli, p_extra jsonb, p_biglietti int)
returns jsonb language plpgsql immutable as $$
declare v jsonb := jsonb_build_object('online', 0, 'ingresso', 0, 'evento', 0); e jsonb; m text; k text;
begin
  m := biglietteria_modo_biglietti(s);
  v := jsonb_set(v, array[m], to_jsonb(coalesce(p_biglietti, 0)));
  for e in select * from jsonb_array_elements(coalesce(p_extra, '[]'::jsonb)) loop
    k := coalesce(nullif(e->>'paga', ''), (select o->>'paga' from jsonb_array_elements(coalesce(s.extra, '[]'::jsonb)) o where o->>'id' = e->>'id' limit 1), 'biglietti');
    if k not in ('online', 'ingresso', 'evento') then k := m; end if;
    v := jsonb_set(v, array[k], to_jsonb((v->>k)::int + coalesce((e->>'quantita')::int, 0) * coalesce((e->>'prezzo_cent')::int, 0)));
  end loop;
  return v;
end $$;

create or replace function biglietteria_prenota(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s biglietteria_spettacoli; b biglietterie; al biglietteria_allievi; v_posti int; v_pizze int; v_offerta int;
        v_contr int; v_tot int; v_id uuid; v_cod text; v_stato text; v_occ int; v_email text; v_token uuid; v_ver jsonb;
        v_part jsonb := '[]'; x jsonb; v_doppio text; v_visti text[] := '{}'; v_n text;
        v_extra jsonb := '[]'; v_ext_tot int := 0; ex jsonb; opt jsonb; v_q int; v_prezzi jsonb; v_big int := 0; v_gratis int := 0; v_parti jsonb; v_ing int := 0; v_ev int := 0; v_onl int := 0;
begin
  select * into s from biglietteria_spettacoli where id = nullif(p->>'spettacolo_id', '')::uuid;
  if not found then raise exception 'spettacolo_non_trovato'; end if;
  select * into b from biglietterie where id = s.biglietteria_id;
  if not b.aperta or s.chiuso or s.inizio < now() then raise exception 'prenotazioni_chiuse'; end if;

  v_posti := coalesce((p->>'posti')::int, 0);
  if v_posti < 1 or v_posti > s.max_per_prenotazione then raise exception 'posti_non_validi'; end if;
  -- opzioni extra: p->'extra' = [{id, quantita}]; prezzi e scadenze presi dall'evento, mai dal browser
  v_pizze := 0;
  for ex in select * from jsonb_array_elements(case when jsonb_typeof(p->'extra') = 'array' then p->'extra' else '[]'::jsonb end) loop
    v_q := coalesce((ex->>'quantita')::int, 0);
    continue when v_q = 0;
    if v_q < 0 or v_q > 50 then raise exception 'extra_non_valido'; end if;
    select o into opt from jsonb_array_elements(s.extra) o where o->>'id' = ex->>'id';
    if opt is null then raise exception 'extra_non_valido'; end if;
    if nullif(opt->>'entro', '') is not null and current_date > (opt->>'entro')::date then raise exception 'extra_chiuso:%', opt->>'nome'; end if;
    v_extra := v_extra || jsonb_build_object('id', opt->>'id', 'nome', opt->>'nome', 'quantita', v_q, 'prezzo_cent', coalesce((opt->>'prezzo_cent')::int, 0),
                                             'paga', case when opt->>'paga' in ('online', 'ingresso', 'evento') then opt->>'paga' else biglietteria_modo_biglietti(s) end);
    v_ext_tot := v_ext_tot + v_q * coalesce((opt->>'prezzo_cent')::int, 0);
    v_pizze := v_pizze + v_q;
  end loop;
  v_offerta := case when s.offerta_libera then greatest(coalesce((p->>'offerta_cent')::int, 0), 0) else 0 end;
  if v_offerta > 100000 then raise exception 'offerta_non_valida'; end if;
  v_email := lower(btrim(coalesce(p->>'email', '')));
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'email_non_valida'; end if;
  if length(btrim(coalesce(p->>'nome', ''))) < 1 or length(btrim(coalesce(p->>'cognome', ''))) < 1 then raise exception 'dati_mancanti'; end if;

  -- i nominativi: uno per posto, tutti diversi
  if coalesce(jsonb_typeof(p->'partecipanti'), '') <> 'array' or jsonb_array_length(p->'partecipanti') <> v_posti then raise exception 'nominativi_mancanti'; end if;
  for x in select * from jsonb_array_elements(p->'partecipanti') loop
    if length(btrim(coalesce(x->>'nome', ''))) < 1 or length(btrim(coalesce(x->>'cognome', ''))) < 1 then raise exception 'nominativi_mancanti'; end if;
    v_n := nome_norm(x->>'nome', x->>'cognome');
    if v_n = any(v_visti) then raise exception 'nominativo_ripetuto:%', btrim(x->>'nome') || ' ' || btrim(x->>'cognome'); end if;
    v_visti := v_visti || v_n;
    v_part := v_part || jsonb_build_array(jsonb_build_object('nome', left(btrim(x->>'nome'), 60), 'cognome', left(btrim(x->>'cognome'), 60), 'tariffa', nullif(x->>'tariffa', '')));
  end loop;

  -- un pagamento alla volta per spettacolo: niente doppioni accidentali (stessa email, stesso allievo, in attesa)
  perform pg_advisory_xact_lock(hashtext('biglietteria:' || s.id));

  -- la stessa persona non può essere già prenotata a questo spettacolo (pagata, gratis o in attesa di pagamento)
  select e->>'nome' || ' ' || (e->>'cognome') into v_doppio
    from biglietteria_prenotazioni q, jsonb_array_elements(q.partecipanti) e
   where q.spettacolo_id = s.id
     and (q.stato in ('pagata', 'gratis') or (q.stato = 'da_pagare' and (q.scade_at is null or q.scade_at > now())))
     and nome_norm(e->>'nome', e->>'cognome') = any(v_visti)
   limit 1;
  if v_doppio is not null then raise exception 'nominativo_doppio:%', v_doppio; end if;

  if nullif(p->>'allievo_id', '') is not null then
    select * into al from biglietteria_allievi where id = (p->>'allievo_id')::uuid and spettacolo_id = s.id;
    if not found then raise exception 'allievo_non_trovato'; end if;
    v_ver := biglietteria_verifica(al.id, nullif(p->>'nascita', '')::date);
    if not (v_ver->>'ok')::boolean then return jsonb_build_object('errore', v_ver->>'errore'); end if;
  end if;
  if s.con_allievi and (s.liberi_dal is null or current_date < s.liberi_dal) then
    if al.id is null then raise exception 'scegli_allievo'; end if;
    -- con i biglietti in più a pagamento il limite è: inclusi + extra_max (senza extra_max, solo capienza e max per prenotazione)
    if biglietteria_occupati(s.id, al.id) + v_posti > coalesce(al.posti, s.posti_per_allievo) + (case when s.biglietti_extra then coalesce(s.extra_max, 100000) else 0 end) then
      raise exception 'posti_allievo_finiti:%', greatest(coalesce(al.posti, s.posti_per_allievo) + (case when s.biglietti_extra then coalesce(s.extra_max, 100000) else 0 end) - biglietteria_occupati(s.id, al.id), 0);
    end if;
  end if;
  if s.capienza is not null then
    v_occ := biglietteria_occupati(s.id);
    if v_occ + v_posti > s.capienza then raise exception 'posti_esauriti:%', greatest(s.capienza - v_occ, 0); end if;
  end if;

  -- contributo "a prenotazione": se per questo allievo c'è già una prenotazione valida non si paga di nuovo
  -- (es. nel periodo libero si aggiungono altri posti per lo stesso allievo)
  v_contr := case when not s.contributo_per_posto and al.id is not null and biglietteria_occupati(s.id, al.id) > 0 then 0
                  else s.contributo_cent * case when s.contributo_per_posto then v_posti else 1 end end;
  -- biglietti: i posti ancora inclusi per l'allievo sono gratuiti, gli altri con la tariffa scelta (query 196)
  v_gratis := case when al.id is not null then greatest(coalesce(al.posti, s.posti_per_allievo) - biglietteria_occupati(s.id, al.id), 0) else 0 end;
  v_prezzi := biglietteria_prezza(s, v_gratis, v_part);
  v_part := v_prezzi->'partecipanti'; v_big := (v_prezzi->>'biglietti_cent')::int;
  v_tot := v_contr + v_big + v_ext_tot + v_offerta;
  -- le parti: online (prima, con promemoria) · all'ingresso · durante l'evento (query 197)
  v_parti := biglietteria_parti(s, v_extra, v_contr + v_big + v_offerta);
  v_ing := (v_parti->>'ingresso')::int; v_ev := (v_parti->>'evento')::int; v_onl := v_tot - v_ing - v_ev;
  v_stato := case when v_onl = 0 then 'gratis' else 'da_pagare' end;   -- niente da pagare online = confermata subito
  loop
    v_cod := codice_corto(6);
    exit when not exists (select 1 from biglietteria_prenotazioni where codice = v_cod);
  end loop;
  insert into biglietteria_prenotazioni (palestra_id, spettacolo_id, allievo_id, allievo_nome, nome, cognome, email, telefono,
                                         posti, pizze, offerta_cent, contributo_cent, totale_cent, stato, metodo, codice, scade_at, note, partecipanti, extra, biglietti_cent, ingresso_cent, evento_cent)
  values (s.palestra_id, s.id, al.id, case when al.id is not null then btrim(al.nome || ' ' || al.cognome) end,
          left(btrim(p->>'nome'), 80), left(btrim(p->>'cognome'), 80), left(v_email, 200), left(nullif(btrim(p->>'telefono'), ''), 30),
          v_posti, v_pizze, v_offerta, v_contr, v_tot, v_stato, case when v_tot = 0 then 'gratis' when v_onl = 0 then 'sul_posto' end, v_cod,
          case when v_onl > 0 and b.scadenza_attiva then biglietteria_scadenza(b.giorni_per_pagare, now(), s.inizio) end,
          left(nullif(btrim(p->>'note'), ''), 300), v_part, v_extra, v_big, v_ing, v_ev)
  returning id, token into v_id, v_token;
  if v_stato = 'gratis' then perform biglietteria_emetti(v_id); end if;
  return jsonb_build_object('id', v_id, 'token', v_token, 'codice', v_cod, 'totale_cent', v_tot, 'stato', v_stato);
end $$;
revoke all on function biglietteria_prenota(jsonb) from public, anon, authenticated;
grant execute on function biglietteria_prenota(jsonb) to service_role;

create or replace function biglietteria_prenota_tutto(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare x jsonb; r jsonb; v_ids uuid[] := '{}'; v_capo uuid; v_tot int; v_titolo text; v_scade timestamptz;
begin
  if coalesce(jsonb_typeof(p->'righe'), '') <> 'array' or jsonb_array_length(p->'righe') < 1 then raise exception 'nessun_evento'; end if;
  if jsonb_array_length(p->'righe') > 10 then raise exception 'troppi_eventi'; end if;
  if (select count(distinct e->>'spettacolo_id') from jsonb_array_elements(p->'righe') e) < jsonb_array_length(p->'righe') then raise exception 'evento_ripetuto'; end if;
  for x in select * from jsonb_array_elements(p->'righe') loop
    select titolo into v_titolo from biglietteria_spettacoli where id = nullif(x->>'spettacolo_id', '')::uuid;
    begin
      r := biglietteria_prenota((p - 'righe') || x);
    exception when others then
      raise exception '%|%', coalesce(v_titolo, 'evento'), sqlerrm;
    end;
    if r ? 'errore' then raise exception '%|%', coalesce(v_titolo, 'evento'), r->>'errore'; end if;
    v_ids := v_ids || (r->>'id')::uuid;
  end loop;
  v_capo := v_ids[1];
  if array_length(v_ids, 1) > 1 then
    update biglietteria_prenotazioni set gruppo_id = v_capo where id = any(v_ids);
    select coalesce(sum(totale_cent - ingresso_cent - evento_cent) filter (where stato = 'da_pagare'), 0), max(scade_at) into v_tot, v_scade from biglietteria_prenotazioni where id = any(v_ids);   -- solo quello da pagare online
    -- gli eventi gratuiti sono confermati subito, anche se nell'ordine c'è qualcosa da pagare (query 178)
    delete from messaggi_coda where stato = 'in_coda' and chiave in (select 'biglietti:' || unnest(v_ids));
    if v_tot = 0 then perform biglietteria_emetti(v_capo);
    else perform biglietteria_email_gratis(v_capo);       -- subito i biglietti degli eventi gratuiti; gli altri dopo il pagamento
    end if;
  end if;
  return (select jsonb_build_object('id', c.id, 'token', c.token, 'codice', c.codice,
                                    'stato', case when exists (select 1 from biglietteria_prenotazioni where id = any(v_ids) and stato = 'da_pagare') then 'da_pagare' else c.stato end,
                                    'gratuiti', (select count(*) from biglietteria_prenotazioni where id = any(v_ids) and stato = 'gratis'),
                                    'totale_cent', (select coalesce(sum(totale_cent - ingresso_cent - evento_cent) filter (where stato = 'da_pagare'), 0) from biglietteria_prenotazioni where id = any(v_ids)),
                                    'ingresso_cent', (select coalesce(sum(ingresso_cent), 0) from biglietteria_prenotazioni where id = any(v_ids)),
                                    'evento_cent', (select coalesce(sum(evento_cent), 0) from biglietteria_prenotazioni where id = any(v_ids)),
                                    'eventi', array_length(v_ids, 1))
            from biglietteria_prenotazioni c where c.id = v_capo);
end $$;
revoke all on function biglietteria_prenota_tutto(jsonb) from public, anon, authenticated;
grant execute on function biglietteria_prenota_tutto(jsonb) to service_role;

create or replace function biglietteria_aggiungi(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s biglietteria_spettacoli; b biglietterie; al biglietteria_allievi; x jsonb; v_part jsonb := '[]'; v_visti text[] := '{}'; v_n text;
        v_doppio text; v_posti int; v_extra jsonb := '[]'; v_ext_tot int := 0; v_qta int := 0; v_q int; ex jsonb; opt jsonb;
        v_contr int; v_off int; v_tot int; v_modo text := coalesce(p->>'modo', 'pagata'); v_forza boolean := coalesce((p->>'forza')::boolean, false);
        v_occ int; v_id uuid; v_token uuid; v_cod text; v_email text; v_prezzi jsonb; v_big int := 0; v_gratis int := 0; v_parti jsonb; v_ing int := 0; v_ev int := 0; v_onl int := 0;
begin
  select * into s from biglietteria_spettacoli where id = nullif(p->>'spettacolo_id', '')::uuid;
  if not found then raise exception 'spettacolo_non_trovato'; end if;
  if not is_gestione(s.palestra_id) then raise exception 'non_autorizzato'; end if;
  select * into b from biglietterie where id = s.biglietteria_id;
  if v_modo not in ('pagata', 'omaggio', 'da_pagare') then raise exception 'modo_non_valido'; end if;
  if length(btrim(coalesce(p->>'nome', ''))) < 1 or length(btrim(coalesce(p->>'cognome', ''))) < 1 then raise exception 'dati_mancanti'; end if;
  v_email := lower(btrim(coalesce(p->>'email', '')));
  if v_email <> '' and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'email_non_valida'; end if;

  if coalesce(jsonb_typeof(p->'partecipanti'), '') <> 'array' or jsonb_array_length(p->'partecipanti') < 1 then raise exception 'nominativi_mancanti'; end if;
  for x in select * from jsonb_array_elements(p->'partecipanti') loop
    if length(btrim(coalesce(x->>'nome', ''))) < 1 or length(btrim(coalesce(x->>'cognome', ''))) < 1 then raise exception 'nominativi_mancanti'; end if;
    v_n := nome_norm(x->>'nome', x->>'cognome');
    if v_n = any(v_visti) then raise exception 'nominativo_ripetuto:% %', btrim(x->>'nome'), btrim(x->>'cognome'); end if;
    v_visti := v_visti || v_n;
    v_part := v_part || jsonb_build_object('nome', left(btrim(x->>'nome'), 60), 'cognome', left(btrim(x->>'cognome'), 60), 'tariffa', nullif(x->>'tariffa', ''));
  end loop;
  v_posti := jsonb_array_length(v_part);
  perform pg_advisory_xact_lock(hashtext('biglietteria:' || s.id::text));
  select e->>'nome' || ' ' || (e->>'cognome') into v_doppio
    from biglietteria_prenotazioni q, jsonb_array_elements(q.partecipanti) e
   where q.spettacolo_id = s.id
     and (q.stato in ('pagata', 'gratis') or (q.stato = 'da_pagare' and (q.scade_at is null or q.scade_at > now())))
     and nome_norm(e->>'nome', e->>'cognome') = any(v_visti)
   limit 1;
  if v_doppio is not null then raise exception 'nominativo_doppio:%', v_doppio; end if;

  if nullif(p->>'allievo_id', '') is not null then
    select * into al from biglietteria_allievi where id = (p->>'allievo_id')::uuid and spettacolo_id = s.id;
    if not found then raise exception 'allievo_non_trovato'; end if;
  end if;
  if not v_forza then
    if al.id is not null and s.con_allievi and (s.liberi_dal is null or current_date < s.liberi_dal)
       and biglietteria_occupati(s.id, al.id) + v_posti > coalesce(al.posti, s.posti_per_allievo) + (case when s.biglietti_extra then coalesce(s.extra_max, 100000) else 0 end) then
      raise exception 'posti_allievo_finiti:%', greatest(coalesce(al.posti, s.posti_per_allievo) + (case when s.biglietti_extra then coalesce(s.extra_max, 100000) else 0 end) - biglietteria_occupati(s.id, al.id), 0);
    end if;
    if s.capienza is not null then
      v_occ := biglietteria_occupati(s.id);
      if v_occ + v_posti > s.capienza then raise exception 'posti_esauriti:%', greatest(s.capienza - v_occ, 0); end if;
    end if;
  end if;

  for ex in select * from jsonb_array_elements(case when jsonb_typeof(p->'extra') = 'array' then p->'extra' else '[]'::jsonb end) loop
    v_q := coalesce((ex->>'quantita')::int, 0);
    continue when v_q = 0;
    if v_q < 0 or v_q > 50 then raise exception 'extra_non_valido'; end if;
    select o into opt from jsonb_array_elements(s.extra) o where o->>'id' = ex->>'id';
    if opt is null then raise exception 'extra_non_valido'; end if;
    v_extra := v_extra || jsonb_build_object('id', opt->>'id', 'nome', opt->>'nome', 'quantita', v_q, 'prezzo_cent', coalesce((opt->>'prezzo_cent')::int, 0),
                                             'paga', case when opt->>'paga' in ('online', 'ingresso', 'evento') then opt->>'paga' else biglietteria_modo_biglietti(s) end);
    v_ext_tot := v_ext_tot + v_q * coalesce((opt->>'prezzo_cent')::int, 0);
    v_qta := v_qta + v_q;
  end loop;
  v_contr := case when not s.contributo_per_posto and al.id is not null and biglietteria_occupati(s.id, al.id) > 0 then 0
                  else s.contributo_cent * case when s.contributo_per_posto then v_posti else 1 end end;
  v_off := greatest(coalesce((p->>'offerta_cent')::int, 0), 0);
  v_gratis := case when al.id is not null then greatest(coalesce(al.posti, s.posti_per_allievo) - biglietteria_occupati(s.id, al.id), 0) else 0 end;
  v_prezzi := biglietteria_prezza(s, v_gratis, v_part);
  v_part := v_prezzi->'partecipanti'; v_big := (v_prezzi->>'biglietti_cent')::int;
  v_tot := v_contr + v_big + v_ext_tot + v_off;
  if v_modo = 'omaggio' then v_contr := 0; v_off := 0; v_big := 0; v_tot := 0; v_extra := (select coalesce(jsonb_agg(e || jsonb_build_object('prezzo_cent', 0)), '[]'::jsonb) from jsonb_array_elements(v_extra) e); end if;
  v_parti := biglietteria_parti(s, v_extra, v_contr + v_big + v_off);
  v_ing := (v_parti->>'ingresso')::int; v_ev := (v_parti->>'evento')::int; v_onl := v_tot - v_ing - v_ev;

  loop
    v_cod := codice_corto(6);
    exit when not exists (select 1 from biglietteria_prenotazioni where codice = v_cod);
  end loop;
  insert into biglietteria_prenotazioni (palestra_id, spettacolo_id, allievo_id, allievo_nome, nome, cognome, email, telefono,
                                         posti, pizze, extra, offerta_cent, contributo_cent, totale_cent, stato, metodo, codice, scade_at, note, partecipanti, biglietti_cent, ingresso_cent, evento_cent)
  values (s.palestra_id, s.id, al.id, case when al.id is not null then btrim(al.nome || ' ' || al.cognome) end,
          left(btrim(p->>'nome'), 80), left(btrim(p->>'cognome'), 80), left(v_email, 200), left(nullif(btrim(coalesce(p->>'telefono', '')), ''), 30),
          v_posti, v_qta, v_extra, v_off, v_contr, v_tot,
          case when v_onl = 0 then 'gratis' else 'da_pagare' end, case when v_tot = 0 then case when v_modo = 'omaggio' then 'omaggio' else 'gratis' end when v_onl = 0 then 'sul_posto' end,
          v_cod, case when v_onl > 0 and b.scadenza_attiva then biglietteria_scadenza(b.giorni_per_pagare, now(), s.inizio) end,
          'aggiunta dalla segreteria', v_part, v_big, v_ing, v_ev)
  returning id, token into v_id, v_token;
  if v_onl = 0 then perform biglietteria_emetti(v_id);
  elsif v_modo = 'pagata' then perform biglietteria_conferma(v_id, coalesce(nullif(p->>'metodo', ''), 'contanti'));
  else perform biglietteria_promemoria(v_id);
  end if;
  return (select jsonb_build_object('id', id, 'token', token, 'codice', codice, 'stato', stato, 'totale_cent', totale_cent)
            from biglietteria_prenotazioni where id = v_id);
end $$;
revoke all on function biglietteria_aggiungi(jsonb) from public, anon;
grant execute on function biglietteria_aggiungi(jsonb) to authenticated;

create or replace function biglietteria_modifica(p_prenotazione uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r biglietteria_prenotazioni; s biglietteria_spettacoli; v_part jsonb := '[]'; x jsonb; v_n text; v_visti text[] := '{}';
        v_doppio text; v_posti int; v_aperta boolean; v_extra jsonb := '[]'; v_ext_tot int := 0; v_q int; ex jsonb; opt jsonb;
        v_qta int := 0; v_contr int; v_tot int; v_email text; al biglietteria_allievi; v_prezzi jsonb; v_big int := 0; v_vecchio jsonb; v_parti jsonb; v_ing int; v_ev int;
begin
  select * into r from biglietteria_prenotazioni where id = p_prenotazione for update;
  if not found then raise exception 'prenotazione_non_trovata'; end if;
  if not is_gestione(r.palestra_id) then raise exception 'non_autorizzato'; end if;
  if r.stato = 'annullata' then raise exception 'prenotazione_annullata'; end if;
  select * into s from biglietteria_spettacoli where id = r.spettacolo_id;
  v_aperta := r.stato = 'da_pagare';                       -- non ancora pagata: si possono cambiare persone ed extra

  if length(btrim(coalesce(p->>'nome', ''))) < 1 or length(btrim(coalesce(p->>'cognome', ''))) < 1 then raise exception 'dati_mancanti'; end if;
  v_email := lower(btrim(coalesce(p->>'email', '')));
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'email_non_valida'; end if;

  if coalesce(jsonb_typeof(p->'partecipanti'), '') <> 'array' or jsonb_array_length(p->'partecipanti') < 1 then raise exception 'nominativi_mancanti'; end if;
  for x in select * from jsonb_array_elements(p->'partecipanti') loop
    if length(btrim(coalesce(x->>'nome', ''))) < 1 or length(btrim(coalesce(x->>'cognome', ''))) < 1 then raise exception 'nominativi_mancanti'; end if;
    v_n := nome_norm(x->>'nome', x->>'cognome');
    if v_n = any(v_visti) then raise exception 'nominativo_ripetuto:% %', btrim(x->>'nome'), btrim(x->>'cognome'); end if;
    v_visti := v_visti || v_n;
    v_part := v_part || jsonb_build_object('nome', left(btrim(x->>'nome'), 60), 'cognome', left(btrim(x->>'cognome'), 60), 'tariffa', nullif(x->>'tariffa', ''));
  end loop;
  select e->>'nome' || ' ' || (e->>'cognome') into v_doppio
    from biglietteria_prenotazioni q, jsonb_array_elements(q.partecipanti) e
   where q.spettacolo_id = r.spettacolo_id and q.id <> r.id
     and (q.stato in ('pagata', 'gratis') or (q.stato = 'da_pagare' and (q.scade_at is null or q.scade_at > now())))
     and nome_norm(e->>'nome', e->>'cognome') = any(v_visti)
   limit 1;
  if v_doppio is not null then raise exception 'nominativo_doppio:%', v_doppio; end if;
  v_posti := jsonb_array_length(v_part);
  -- già pagata (o gratis): si possono correggere i nomi e TOGLIERE persone (disdette), non aggiungerne
  if not v_aperta and v_posti > r.posti then raise exception 'posti_dopo_pagamento'; end if;
  if not v_aperta and v_posti < r.posti then
    if exists (select 1 from jsonb_array_elements(v_part) e
                where nome_norm(e->>'nome', e->>'cognome') not in (select nome_norm(o->>'nome', o->>'cognome') from jsonb_array_elements(r.partecipanti) o)) then
      raise exception 'togli_e_correggi';
    end if;
    -- il biglietto di chi è tolto non vale più (e il posto torna libero); gli altri si rinumerano
    delete from biglietteria_biglietti x using jsonb_array_elements(r.partecipanti) with ordinality t(o, k)
     where x.prenotazione_id = r.id and x.numero = t.k and not (nome_norm(t.o->>'nome', t.o->>'cognome') = any(v_visti));
    update biglietteria_biglietti set numero = -numero where prenotazione_id = r.id;
    update biglietteria_biglietti x set numero = n.k
      from (select id, row_number() over (order by -numero) k from biglietteria_biglietti where prenotazione_id = r.id) n
     where x.id = n.id;
  end if;

  if v_aperta then
    for ex in select * from jsonb_array_elements(case when jsonb_typeof(p->'extra') = 'array' then p->'extra' else '[]'::jsonb end) loop
      v_q := coalesce((ex->>'quantita')::int, 0);
      continue when v_q = 0;
      if v_q < 0 or v_q > 50 then raise exception 'extra_non_valido'; end if;
      select o into opt from jsonb_array_elements(s.extra) o where o->>'id' = ex->>'id';
      if opt is null then raise exception 'extra_non_valido'; end if;
      v_extra := v_extra || jsonb_build_object('id', opt->>'id', 'nome', opt->>'nome', 'quantita', v_q, 'prezzo_cent', coalesce((opt->>'prezzo_cent')::int, 0),
                                               'paga', case when opt->>'paga' in ('online', 'ingresso', 'evento') then opt->>'paga' else biglietteria_modo_biglietti(s) end);
      v_ext_tot := v_ext_tot + v_q * coalesce((opt->>'prezzo_cent')::int, 0);
      v_qta := v_qta + v_q;
    end loop;
    v_contr := case when s.contributo_per_posto then s.contributo_cent * v_posti else r.contributo_cent end;
    -- biglietti: inclusi ancora liberi per l'allievo (senza contare questa prenotazione) gratuiti, gli altri con la tariffa
    if r.allievo_id is not null then select * into al from biglietteria_allievi where id = r.allievo_id; end if;
    v_prezzi := biglietteria_prezza(s, case when al.id is not null then greatest(coalesce(al.posti, s.posti_per_allievo) - (biglietteria_occupati(s.id, al.id) - r.posti), 0) else 0 end, v_part);
    v_part := v_prezzi->'partecipanti'; v_big := (v_prezzi->>'biglietti_cent')::int;
    v_tot := v_contr + v_big + v_ext_tot + r.offerta_cent;
    v_parti := biglietteria_parti(s, v_extra, v_contr + v_big + r.offerta_cent);
    v_ing := (v_parti->>'ingresso')::int; v_ev := (v_parti->>'evento')::int;
  else
    v_ing := r.ingresso_cent; v_ev := r.evento_cent;
    v_extra := r.extra; v_qta := r.pizze; v_contr := r.contributo_cent; v_tot := r.totale_cent; v_big := r.biglietti_cent;
    -- già pagata: le persone tengono la loro tariffa (per nome, oppure per posizione se il nome è stato corretto)
    select coalesce(jsonb_agg(e || coalesce((select o - 'nome' - 'cognome' from jsonb_array_elements(r.partecipanti) o
                                              where nome_norm(o->>'nome', o->>'cognome') = nome_norm(e->>'nome', e->>'cognome') limit 1),
                                            (r.partecipanti -> (k::int - 1)) - 'nome' - 'cognome', '{}'::jsonb) order by k), '[]'::jsonb)
      into v_part from jsonb_array_elements(v_part - 'tariffa') with ordinality t(e, k);
  end if;

  update biglietteria_prenotazioni
     set nome = left(btrim(p->>'nome'), 80), cognome = left(btrim(p->>'cognome'), 80), email = left(v_email, 200),
         telefono = left(nullif(btrim(coalesce(p->>'telefono', '')), ''), 30),
         partecipanti = v_part, posti = v_posti, extra = v_extra, pizze = v_qta, contributo_cent = v_contr, totale_cent = v_tot, biglietti_cent = v_big, ingresso_cent = v_ing, evento_cent = v_ev
   where id = r.id;
  -- biglietti già emessi: aggiorno i nomi
  update biglietteria_biglietti x set nome = btrim((v_part -> (x.numero - 1) ->> 'nome') || ' ' || (v_part -> (x.numero - 1) ->> 'cognome'))
   where x.prenotazione_id = r.id and x.numero <= v_posti;
  -- importo cambiato (o email cambiata) su una prenotazione da pagare: riparte il promemoria con i dati nuovi
  if v_aperta and (v_tot <> r.totale_cent or v_email <> lower(r.email)) then
    update messaggi_coda set chiave = chiave || ':' || extract(epoch from now())::bigint
     where palestra_id = r.palestra_id and chiave = 'promemoria:' || coalesce(r.gruppo_id, r.id);
    perform biglietteria_promemoria(r.id);
  end if;
  return jsonb_build_object('totale_cent', v_tot, 'posti', v_posti);
end $$;
revoke all on function biglietteria_modifica(uuid, jsonb) from public, anon;
grant execute on function biglietteria_modifica(uuid, jsonb) to authenticated;

create or replace function biglietteria_conferma(p_prenotazione uuid, p_metodo text default 'satispay',
                                                 p_session text default null, p_intent text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r biglietteria_prenotazioni; q biglietteria_prenotazioni; s biglietteria_spettacoli; v_pag uuid; n int := 0; v_gia boolean := true; v_capo uuid;
begin
  select * into r from biglietteria_prenotazioni where id = p_prenotazione;
  if not found then raise exception 'prenotazione_non_trovata'; end if;
  if auth.uid() is not null and not is_gestione(r.palestra_id) then raise exception 'non_autorizzato'; end if;
  if p_metodo not in ('satispay', 'bonifico', 'contanti', 'pos', 'stripe', 'altro') then raise exception 'metodo_non_valido'; end if;
  v_capo := coalesce(r.gruppo_id, r.id);
  for q in select * from biglietteria_ordine(r.id) loop
    perform 1 from biglietteria_prenotazioni where id = q.id for update;
    continue when q.stato = 'annullata';
    if q.stato in ('pagata', 'gratis') then n := n + q.posti; continue; end if;
    v_gia := false; v_pag := null;
    select * into s from biglietteria_spettacoli where id = q.spettacolo_id;
    if q.totale_cent - q.ingresso_cent - q.evento_cent > 0 then
      insert into pagamenti (palestra_id, causale, descrizione, importo_cent, metodo, stato, pagato_at, stripe_session_id, stripe_payment_intent)
      values (q.palestra_id, 'evento',
              s.titolo || ' · ' || q.nome || ' ' || q.cognome || ' · ' || q.posti || case when q.posti = 1 then ' posto' else ' posti' end
                || coalesce(' + ' || nullif(biglietteria_extra_testo(q.extra, q.pizze), ''), '')
                || ' (' || (select codice from biglietteria_prenotazioni where id = v_capo) || ')',
              q.totale_cent - q.ingresso_cent - q.evento_cent, p_metodo, 'pagato', now(), p_session, p_intent)
      returning id into v_pag;
    end if;
    update biglietteria_prenotazioni
       set stato = case when q.totale_cent - q.ingresso_cent - q.evento_cent > 0 then 'pagata' else 'gratis' end, metodo = p_metodo, pagata_at = now(), confermata_da = auth.uid(),
           stripe_session = coalesce(p_session, stripe_session), pagamento_id = v_pag, scade_at = null
     where id = q.id;
  end loop;
  -- biglietti di tutti (la capo per ultima: così manda l'email quando sono pronti tutti)
  for q in select * from biglietteria_ordine(r.id) loop
    if q.id <> v_capo then perform biglietteria_emetti(q.id); end if;
  end loop;
  perform biglietteria_emetti(v_capo);
  select coalesce(sum(posti), 0) into n from biglietteria_ordine(r.id) where stato in ('pagata', 'gratis');
  return jsonb_build_object('gia', v_gia, 'biglietti', n);
end $$;
revoke all on function biglietteria_conferma(uuid, text, text, text) from public, anon;
grant execute on function biglietteria_conferma(uuid, text, text, text) to authenticated, service_role;

create or replace function biglietteria_incassa_ingresso(p_prenotazione uuid, p_metodo text default 'contanti')
returns jsonb language plpgsql security definer set search_path = public as $$
declare r biglietteria_prenotazioni; q biglietteria_prenotazioni; s biglietteria_spettacoli; v_pag uuid; n int := 0; v_tot int := 0; v_capo text;
begin
  select * into r from biglietteria_prenotazioni where id = p_prenotazione;
  if not found then raise exception 'prenotazione_non_trovata'; end if;
  if not is_gestione(r.palestra_id) then raise exception 'non_autorizzato'; end if;
  if p_metodo not in ('satispay', 'bonifico', 'contanti', 'pos', 'altro') then raise exception 'metodo_non_valido'; end if;
  select codice into v_capo from biglietteria_prenotazioni where id = coalesce(r.gruppo_id, r.id);
  for q in select * from biglietteria_ordine(r.id) loop
    perform 1 from biglietteria_prenotazioni where id = q.id for update;
    continue when not (q.stato in ('pagata', 'gratis') and q.ingresso_cent > 0 and q.ingresso_incassato_at is null);
    select * into s from biglietteria_spettacoli where id = q.spettacolo_id;
    insert into pagamenti (palestra_id, causale, descrizione, importo_cent, metodo, stato, pagato_at)
    values (q.palestra_id, 'evento', s.titolo || ' · ' || q.nome || ' ' || q.cognome || ' · pagato all''ingresso (' || v_capo || ')',
            q.ingresso_cent, p_metodo, 'pagato', now())
    returning id into v_pag;
    update biglietteria_prenotazioni set ingresso_incassato_at = now(), ingresso_pagamento_id = v_pag where id = q.id;
    n := n + 1; v_tot := v_tot + q.ingresso_cent;
  end loop;
  return jsonb_build_object('prenotazioni', n, 'totale_cent', v_tot);
end $$;
revoke all on function biglietteria_incassa_ingresso(uuid, text) from public, anon;
grant execute on function biglietteria_incassa_ingresso(uuid, text) to authenticated;

create or replace function biglietteria_emetti(p_prenotazione uuid)
returns int language plpgsql security definer set search_path = public as $$
declare r record; v_corpo text; q record; k int; v_cod text; v_url text; v_righe text := ''; v_capo uuid;
begin
  select pr.*, s.titolo as spettacolo, s.inizio, b.titolo as evento, b.email_oggetto, b.email_testo, b.email_logo_url, b.email_immagine_url, b.biglietto, p.base_url, p.nome as scuola
    into r from biglietteria_prenotazioni pr
    join biglietteria_spettacoli s on s.id = pr.spettacolo_id join biglietterie b on b.id = s.biglietteria_id
    join palestre p on p.id = pr.palestra_id
   where pr.id = p_prenotazione;
  if not found or r.stato not in ('pagata', 'gratis') then return 0; end if;
  for k in 1..r.posti loop
    continue when exists (select 1 from biglietteria_biglietti where prenotazione_id = r.id and numero = k);
    loop
      v_cod := codice_corto(10);
      exit when not exists (select 1 from biglietteria_biglietti where codice = v_cod);
    end loop;
    insert into biglietteria_biglietti (palestra_id, prenotazione_id, numero, codice, nome)
    values (r.palestra_id, r.id, k, v_cod, nullif(btrim(coalesce(r.partecipanti -> (k - 1) ->> 'nome', '') || ' ' || coalesce(r.partecipanti -> (k - 1) ->> 'cognome', '')), ''));
  end loop;

  v_capo := coalesce(r.gruppo_id, r.id);
  if r.id <> v_capo then return r.posti; end if;                       -- l'email la manda la capo
  if exists (select 1 from biglietteria_ordine(r.id) o where o.stato not in ('pagata', 'gratis', 'annullata')) then return r.posti; end if;
  for q in select o.posti, o.pizze, o.extra, o.allievo_nome, o.partecipanti, o.metodo, o.totale_cent, o.ingresso_cent, o.evento_cent, o.ingresso_incassato_at, s.titolo, s.inizio from biglietteria_ordine(r.id) o join biglietteria_spettacoli s on s.id = o.spettacolo_id
            where o.stato in ('pagata', 'gratis') order by s.inizio loop
    v_righe := v_righe || E'\n• ' || q.titolo || ', ' || to_char(q.inizio at time zone 'Europe/Rome', 'DD/MM "alle" HH24:MI') || ': ' ||
               q.posti || case when q.posti = 1 then ' posto' else ' posti' end ||
               coalesce(' · ' || nullif(biglietteria_extra_testo(q.extra, q.pizze), ''), '') ||
               case when q.ingresso_cent > 0 and q.ingresso_incassato_at is null then ' — da pagare all''ingresso: ' || replace(to_char(q.ingresso_cent / 100.0, 'FM999990.00'), '.', ',') || ' €' else '' end ||
               case when q.evento_cent > 0 then ' — da pagare durante l''evento: ' || replace(to_char(q.evento_cent / 100.0, 'FM999990.00'), '.', ',') || ' €' else '' end ||
               biglietteria_dettaglio_persone(q.allievo_nome, q.partecipanti);
  end loop;
  if coalesce(btrim(r.email), '') = '' then return r.posti; end if;   -- aggiunta dalla segreteria senza email: niente email
  v_url := rtrim(coalesce(r.base_url, ''), '/') || '/biglietti/' || r.token;
  v_corpo :=
          case when nullif(btrim(r.email_testo), '') is null then
            'Ciao ' || r.nome || E',\n\n' || 'grazie! La prenotazione ' || r.codice || ' è confermata:' || v_righe || E'\n\n' ||
            E'Qui trovi i biglietti, uno per persona, con il codice QR da mostrare all''ingresso (sul telefono o stampati):\n' ||
            v_url || E'\n\nPer eventuali modifiche alla prenotazione rivolgiti alla segreteria.\n\n' || 'A presto!' || E'\n' || r.scuola
          else
            -- testo scritto dalla segreteria; il link ai biglietti c'è sempre (se manca {link} lo aggiungo in fondo)
            biglietteria_segnaposti(r.email_testo, r.nome, r.cognome, r.codice, ltrim(v_righe, E'\n'), v_url, r.scuola, r.evento)
            || case when position('{link}' in r.email_testo) = 0 then E'\n\nI tuoi biglietti: ' || v_url else '' end
          end;
  insert into messaggi_coda (palestra_id, evento, canale, destinatario, oggetto, corpo, html, chiave)
  values (r.palestra_id, 'biglietti', 'email', r.email,
          biglietteria_segnaposti(coalesce(nullif(btrim(r.email_oggetto), ''), 'I tuoi biglietti · {evento}'), r.nome, r.cognome, r.codice, ltrim(v_righe, E'\n'), v_url, r.scuola, r.evento),
          v_corpo,
          biglietteria_email_html(v_corpo, r.email_logo_url, r.email_immagine_url, v_url, coalesce(r.biglietto->>'accento', '#e50914')),
          'biglietti:' || r.id)
  on conflict (palestra_id, chiave) do nothing;
  return r.posti;
end $$;
revoke all on function biglietteria_emetti(uuid) from public, anon, authenticated;
grant execute on function biglietteria_emetti(uuid) to service_role;

create or replace function biglietteria_email_gratis(p_capo uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare r record; q record; v_righe text := ''; v_url text;
begin
  select pr.*, b.titolo as evento, p.base_url, p.nome as scuola into r
    from biglietteria_prenotazioni pr join biglietteria_spettacoli s on s.id = pr.spettacolo_id
    join biglietterie b on b.id = s.biglietteria_id join palestre p on p.id = pr.palestra_id
   where pr.id = p_capo;
  if not found or coalesce(btrim(r.email), '') = '' then return false; end if;
  for q in select o.posti, o.pizze, o.extra, o.allievo_nome, o.partecipanti, o.metodo, o.totale_cent, o.ingresso_cent, o.evento_cent, o.ingresso_incassato_at, s.titolo, s.inizio from biglietteria_ordine(r.id) o
             join biglietteria_spettacoli s on s.id = o.spettacolo_id where o.stato = 'gratis' order by s.inizio loop
    v_righe := v_righe || E'\n• ' || q.titolo || ', ' || to_char(q.inizio at time zone 'Europe/Rome', 'DD/MM "alle" HH24:MI') || ': ' ||
               q.posti || case when q.posti = 1 then ' posto' else ' posti' end ||
               coalesce(' · ' || nullif(biglietteria_extra_testo(q.extra, q.pizze), ''), '') ||
               case when q.ingresso_cent > 0 and q.ingresso_incassato_at is null then ' — da pagare all''ingresso: ' || replace(to_char(q.ingresso_cent / 100.0, 'FM999990.00'), '.', ',') || ' €' else '' end ||
               case when q.evento_cent > 0 then ' — da pagare durante l''evento: ' || replace(to_char(q.evento_cent / 100.0, 'FM999990.00'), '.', ',') || ' €' else '' end ||
               biglietteria_dettaglio_persone(q.allievo_nome, q.partecipanti);
  end loop;
  if v_righe = '' then return false; end if;
  v_url := rtrim(coalesce(r.base_url, ''), '/') || '/biglietti/' || r.token;
  insert into messaggi_coda (palestra_id, evento, canale, destinatario, oggetto, corpo, chiave)
  values (r.palestra_id, 'biglietti', 'email', r.email, 'I tuoi biglietti · ' || r.evento,
          'Ciao ' || r.nome || E',\n\n' || 'la prenotazione ' || r.codice || ' per questi eventi è confermata:' || v_righe ||
          E'\n\nQui trovi i biglietti, uno per persona, con il codice QR da mostrare all''ingresso:\n' || v_url ||
          E'\n\nPer gli eventi da pagare ti mandiamo i biglietti quando la segreteria avrà verificato il pagamento.' ||
          E'\n\nPer eventuali modifiche alla prenotazione rivolgiti alla segreteria.\n\n' || r.scuola,
          'gratis:' || r.id)
  on conflict (palestra_id, chiave) do nothing;
  return true;
end $$;
revoke all on function biglietteria_email_gratis(uuid) from public, anon, authenticated;
grant execute on function biglietteria_email_gratis(uuid) to service_role;

create or replace function biglietteria_promemoria(p_prenotazione uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare r record; q record; v_righe text := ''; v_tot int := 0; v_scade timestamptz; v_url text;
begin
  select pr.*, b.titolo as evento, b.link_pagamento, b.istruzioni_pagamento, b.paga_in_segreteria, p.base_url, p.nome as scuola
    into r from biglietteria_prenotazioni pr
    join biglietteria_spettacoli s on s.id = pr.spettacolo_id join biglietterie b on b.id = s.biglietteria_id
    join palestre p on p.id = pr.palestra_id
   where pr.id = (select coalesce(gruppo_id, id) from biglietteria_prenotazioni where id = p_prenotazione);
  if not found or r.stato <> 'da_pagare' or coalesce(btrim(r.email), '') = '' then return false; end if;
  for q in select o.posti, o.pizze, o.extra, o.allievo_nome, o.partecipanti, o.totale_cent - o.ingresso_cent - o.evento_cent as totale_cent, o.ingresso_cent, o.evento_cent, o.scade_at, s.titolo, s.inizio from biglietteria_ordine(r.id) o
             join biglietteria_spettacoli s on s.id = o.spettacolo_id where o.stato = 'da_pagare' order by s.inizio loop
    v_righe := v_righe || E'\n• ' || q.titolo || ', ' || to_char(q.inizio at time zone 'Europe/Rome', 'DD/MM "alle" HH24:MI') || ': ' ||
               q.posti || case when q.posti = 1 then ' posto' else ' posti' end ||
               coalesce(' · ' || nullif(biglietteria_extra_testo(q.extra, q.pizze), ''), '') ||
               ' — ' || replace(to_char(q.totale_cent / 100.0, 'FM999990.00'), '.', ',') || ' €' ||
               case when q.ingresso_cent > 0 then ' (+ ' || replace(to_char(q.ingresso_cent / 100.0, 'FM999990.00'), '.', ',') || ' € all''ingresso)' else '' end ||
               case when q.evento_cent > 0 then ' (+ ' || replace(to_char(q.evento_cent / 100.0, 'FM999990.00'), '.', ',') || ' € durante l''evento)' else '' end ||
               biglietteria_dettaglio_persone(q.allievo_nome, q.partecipanti);
    v_tot := v_tot + q.totale_cent;
    v_scade := least(coalesce(v_scade, q.scade_at), q.scade_at);
  end loop;
  v_url := rtrim(coalesce(r.base_url, ''), '/') || '/biglietti/' || r.token;
  insert into messaggi_coda (palestra_id, evento, canale, destinatario, oggetto, corpo, chiave)
  values (r.palestra_id, 'biglietti', 'email', r.email,
          'Promemoria pagamento · ' || r.evento || ' · ' || r.codice,
          'Ciao ' || r.nome || E',\n\n' || 'abbiamo tenuto i tuoi posti. Questo è un PROMEMORIA PER IL PAGAMENTO: non è una ricevuta e non è un biglietto.' ||
          E'\n\nPrenotazione ' || r.codice || ':' || v_righe ||
          E'\n\nTotale da pagare: ' || replace(to_char(v_tot / 100.0, 'FM999990.00'), '.', ',') || ' €' ||
          E'\nCausale: SAGGIO ' || r.codice || ' ' || upper(r.cognome) ||
          case when r.link_pagamento is not null then E'\nPaga qui: ' || r.link_pagamento else '' end ||
          case when r.istruzioni_pagamento is not null then E'\n' || r.istruzioni_pagamento else '' end ||
          case when v_scade is not null then E'\n\nPaga entro ' || biglietteria_quando(v_scade) ||
               ': dopo, la prenotazione scade e i posti tornano liberi.' else '' end ||
          case when r.paga_in_segreteria then E'\nOppure passa in segreteria a saldare la prenotazione' ||
               coalesce(' entro ' || biglietteria_quando(v_scade), '') || ', oltre la prenotazione decade.' else '' end ||
          E'\n\nI biglietti (un QR per persona) arrivano in una email nei prossimi giorni, quando il pagamento è stato verificato e confermato dalla segreteria.' ||
          E'\nLa tua prenotazione: ' || v_url || E'\n\nPer eventuali modifiche alla prenotazione rivolgiti alla segreteria.\n\n' || r.scuola,
          'promemoria:' || r.id)
  on conflict (palestra_id, chiave) do nothing;
  return true;
end $$;
revoke all on function biglietteria_promemoria(uuid) from public, anon, authenticated;
grant execute on function biglietteria_promemoria(uuid) to service_role;

create or replace function biglietteria_riepilogo(p_biglietteria uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(r.dati order by r.ordine, r.inizio), '[]'::jsonb) from (
    select s.ordine, s.inizio, jsonb_build_object(
      'spettacolo_id', s.id, 'titolo', s.titolo, 'capienza', s.capienza,
      'allievi', (select count(*) from biglietteria_allievi a where a.spettacolo_id = s.id),
      'posti_confermati', coalesce(sum(pr.posti) filter (where pr.stato in ('pagata', 'gratis')), 0),
      'posti_in_attesa', coalesce(sum(pr.posti) filter (where pr.stato = 'da_pagare' and (pr.scade_at is null or pr.scade_at > now())), 0),
      'pizze', coalesce(sum(pr.pizze) filter (where pr.stato in ('pagata', 'gratis')), 0),
      'incassato_cent', coalesce(sum(pr.totale_cent - pr.ingresso_cent - pr.evento_cent) filter (where pr.stato = 'pagata'), 0)
                        + coalesce(sum(pr.ingresso_cent) filter (where pr.ingresso_incassato_at is not null), 0),
      'da_incassare_cent', coalesce(sum(pr.totale_cent - pr.ingresso_cent - pr.evento_cent) filter (where pr.stato = 'da_pagare' and (pr.scade_at is null or pr.scade_at > now())), 0),
      'ingresso_cent', coalesce(sum(pr.ingresso_cent) filter (where pr.stato in ('pagata', 'gratis') and pr.ingresso_incassato_at is null), 0),
      'evento_cent', coalesce(sum(pr.evento_cent) filter (where pr.stato in ('pagata', 'gratis') or (pr.stato = 'da_pagare' and (pr.scade_at is null or pr.scade_at > now()))), 0),
      'entrati', (select count(*) from biglietteria_biglietti y join biglietteria_prenotazioni z on z.id = y.prenotazione_id
                   where z.spettacolo_id = s.id and y.entrato_at is not null)) as dati
      from biglietteria_spettacoli s left join biglietteria_prenotazioni pr on pr.spettacolo_id = s.id
     where s.biglietteria_id = p_biglietteria and is_staff(s.palestra_id)
     group by s.id) r;
$$;
grant execute on function biglietteria_riepilogo(uuid) to authenticated;

create or replace function biglietteria_ingresso(p_codice text, p_spettacolo uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare x biglietteria_biglietti; r biglietteria_prenotazioni; s biglietteria_spettacoli; v_esito text; v_prima timestamptz;
begin
  select * into x from biglietteria_biglietti where codice = upper(btrim(coalesce(p_codice, '')));
  if not found then return jsonb_build_object('esito', 'non_trovato'); end if;
  if not is_staff(x.palestra_id) then raise exception 'non_autorizzato'; end if;
  select * into r from biglietteria_prenotazioni where id = x.prenotazione_id;
  select * into s from biglietteria_spettacoli where id = r.spettacolo_id;
  v_prima := x.entrato_at;
  if r.stato not in ('pagata', 'gratis') then v_esito := 'non_valido';
  elsif p_spettacolo is not null and p_spettacolo <> s.id and not (p_spettacolo = any(coalesce(s.accetta_durante, '{}'))) then v_esito := 'altro_spettacolo';
  elsif x.entrato_at is not null then v_esito := 'gia_entrato';
  else
    update biglietteria_biglietti set entrato_at = now(), entrato_da = auth.uid() where id = x.id;
    v_esito := 'ok';
  end if;
  return jsonb_build_object('esito', v_esito, 'codice', x.codice, 'numero', x.numero, 'di', r.posti,
    'nome', coalesce(x.nome, r.nome || ' ' || r.cognome), 'prenotato_da', r.nome || ' ' || r.cognome, 'prenotata_il', r.created_at, 'allievo', r.allievo_nome, 'pizze', case when x.numero = 1 then r.pizze else 0 end, 'extra_testo', case when x.numero = 1 then biglietteria_extra_testo(r.extra, r.pizze) end,
    'spettacolo', s.titolo, 'spettacolo_id', s.id, 'colore', s.colore,
    'n_evento', (select count(*) from biglietteria_spettacoli z where z.biglietteria_id = s.biglietteria_id
                  and (z.ordine < s.ordine or (z.ordine = s.ordine and z.inizio <= s.inizio))),
    'per_altro_evento', p_spettacolo is not null and p_spettacolo <> s.id, 'inizio', s.inizio, 'entrato_prima', v_prima, 'stato', r.stato,
    'da_pagare_cent', case when r.stato in ('pagata', 'gratis') and r.ingresso_incassato_at is null then r.ingresso_cent else 0 end, 'codice_prenotazione', r.codice,
    'tariffa', case when (r.partecipanti -> (x.numero - 1) ->> 'incluso')::boolean then 'Incluso' else r.partecipanti -> (x.numero - 1) ->> 'tariffa_nome' end,
    'entrati', (select count(*) from biglietteria_biglietti y join biglietteria_prenotazioni z on z.id = y.prenotazione_id
                 where z.spettacolo_id = s.id and y.entrato_at is not null),
    'attesi', (select coalesce(sum(posti), 0) from biglietteria_prenotazioni where spettacolo_id = s.id and stato in ('pagata', 'gratis')));
end $$;
grant execute on function biglietteria_ingresso(text, uuid) to authenticated;

create or replace function biglietteria_biglietti(p_token uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  with pr as (select * from biglietteria_prenotazioni where token = p_token),
  o as (select q.*, s.titolo as spettacolo, s.inizio, s.colore as colore_evento,
              -- posizione dell'evento nel programma (1, 2, 3…): dà il colore, come nella pagina di prenotazione
              (select count(*) from biglietteria_spettacoli z where z.biglietteria_id = s.biglietteria_id
                  and (z.ordine < s.ordine or (z.ordine = s.ordine and z.inizio <= s.inizio))) as n_evento
         from pr, biglietteria_ordine(pr.id) q join biglietteria_spettacoli s on s.id = q.spettacolo_id)
  select jsonb_build_object(
    'id', pr.id, 'codice', pr.codice,
    -- stato dell'ordine: da pagare se c'è ancora qualcosa da pagare (gli eventi gratuiti sono già confermati)
    'stato', case when exists (select 1 from o where o.stato = 'da_pagare' and (o.scade_at is null or o.scade_at > now())) then 'da_pagare'
                  when exists (select 1 from o where o.stato in ('pagata', 'gratis')) then case when pr.stato in ('pagata', 'gratis') then pr.stato else 'pagata' end
                  when exists (select 1 from o where o.stato = 'da_pagare') then 'scaduta'
                  else pr.stato end,
    'da_pagare_cent', (select coalesce(sum(totale_cent - ingresso_cent - evento_cent), 0) from o where o.stato = 'da_pagare' and (o.scade_at is null or o.scade_at > now())),
    'ingresso_cent', (select coalesce(sum(ingresso_cent), 0) from o where o.stato <> 'annullata' and o.ingresso_incassato_at is null),
    'evento_cent', (select coalesce(sum(evento_cent), 0) from o where o.stato <> 'annullata'),
    'nome', pr.nome, 'cognome', pr.cognome, 'posti', (select sum(posti) from o where o.stato <> 'annullata'),
    'pizze', (select sum(pizze) from o where o.stato <> 'annullata'),
    'totale_cent', (select sum(totale_cent - ingresso_cent - evento_cent) from o where o.stato <> 'annullata'),   -- da pagare online (promemoria, Stripe)
    'allievo', pr.allievo_nome, 'scade_at', (select min(scade_at) from o where o.stato = 'da_pagare'), 'partecipanti', pr.partecipanti,
    'spettacolo', s.titolo, 'inizio', s.inizio, 'evento', b.titolo, 'slug', b.slug,
    'link_pagamento', b.link_pagamento, 'istruzioni_pagamento', b.istruzioni_pagamento, 'stripe', b.stripe, 'biglietto', b.biglietto,
    'paga_in_segreteria', b.paga_in_segreteria, 'giorni_per_pagare', b.giorni_per_pagare,
    'eventi', (select jsonb_agg(jsonb_build_object('spettacolo', o.spettacolo, 'inizio', o.inizio, 'posti', o.posti, 'pizze', o.pizze, 'extra_testo', biglietteria_extra_testo(o.extra, o.pizze),
                                                   'totale_cent', o.totale_cent - o.ingresso_cent - o.evento_cent, 'ingresso_cent', o.ingresso_cent, 'evento_cent', o.evento_cent, 'allievo', o.allievo_nome, 'stato', o.stato) order by o.inizio)
                 from o where o.stato <> 'annullata'),
    'biglietti', case when true then coalesce((
        select jsonb_agg(jsonb_build_object('numero', x.numero, 'di', o.posti, 'codice', x.codice, 'nome', x.nome, 'entrato', x.entrato_at is not null,
                                            'spettacolo', o.spettacolo, 'inizio', o.inizio, 'allievo', o.allievo_nome, 'n_evento', o.n_evento, 'colore', o.colore_evento,
                                            'tariffa', case when (o.partecipanti -> (x.numero - 1) ->> 'incluso')::boolean then 'Incluso' else o.partecipanti -> (x.numero - 1) ->> 'tariffa_nome' end,
                                            'pizze', case when x.numero = 1 then o.pizze else 0 end, 'extra_testo', case when x.numero = 1 then biglietteria_extra_testo(o.extra, o.pizze) end) order by o.inizio, x.numero)
          from o join biglietteria_biglietti x on x.prenotazione_id = o.id where o.stato in ('pagata', 'gratis')), '[]'::jsonb) else '[]'::jsonb end)
    from pr join biglietteria_spettacoli s on s.id = pr.spettacolo_id join biglietterie b on b.id = s.biglietteria_id;
$$;
revoke all on function biglietteria_biglietti(uuid) from public, anon, authenticated;
grant execute on function biglietteria_biglietti(uuid) to service_role;

create or replace function biglietteria_svuota_prenotazioni(p_biglietteria uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_pal uuid; n_pren int; n_big int; n_pag int := 0; n_tenuti int := 0; r record;
begin
  select palestra_id into v_pal from biglietterie where id = p_biglietteria;
  if v_pal is null then raise exception 'biglietteria_non_trovata'; end if;
  if not is_gestione(v_pal) then raise exception 'non_autorizzato'; end if;
  create temp table if not exists _svuota (id uuid, pagamento_id uuid) on commit drop;
  alter table _svuota add column if not exists ingresso_pagamento_id uuid;
  delete from _svuota where true;
  insert into _svuota
    select p.id, p.pagamento_id, p.ingresso_pagamento_id from biglietteria_prenotazioni p
      join biglietteria_spettacoli s on s.id = p.spettacolo_id
     where s.biglietteria_id = p_biglietteria;
  delete from biglietteria_biglietti where prenotazione_id in (select id from _svuota);
  get diagnostics n_big = row_count;
  delete from messaggi_coda where palestra_id = v_pal and stato = 'in_coda'
     and split_part(chiave, ':', 2) in (select id::text from _svuota);
  -- prima si staccano i "capi" degli ordini, poi si cancella tutto
  update biglietteria_prenotazioni set gruppo_id = null where id in (select id from _svuota) and gruppo_id is not null;
  delete from biglietteria_prenotazioni where id in (select id from _svuota);
  get diagnostics n_pren = row_count;
  for r in select distinct x.pid as pagamento_id from (select pagamento_id as pid from _svuota union select ingresso_pagamento_id from _svuota) x where x.pid is not null loop
    begin
      delete from pagamenti where id = r.pagamento_id;
      n_pag := n_pag + 1;
    exception when foreign_key_violation then
      n_tenuti := n_tenuti + 1;   -- collegato ad altro (es. ricevuta): resta negli Incassi
    end;
  end loop;
  return jsonb_build_object('prenotazioni', n_pren, 'biglietti', n_big, 'incassi', n_pag, 'incassi_tenuti', n_tenuti);
end $$;
revoke all on function biglietteria_svuota_prenotazioni(uuid) from public, anon;
grant execute on function biglietteria_svuota_prenotazioni(uuid) to authenticated;

notify pgrst, 'reload schema';
