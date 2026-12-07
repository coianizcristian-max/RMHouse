-- 196 — Biglietteria: biglietti in più a pagamento, con tariffe (intero, ridotto…)
--   biglietteria_spettacoli.biglietti_extra: oltre ai posti inclusi per ogni allievo (gratuiti) si possono prendere altri
--     biglietti, a pagamento; extra_max = quanti in più al massimo per allievo (vuoto = senza limite, solo capienza).
--   biglietteria_spettacoli.tariffe: [{id, nome, prezzo_cent, nota}] es. Intero 10 €, Ridotto (fino a 12 anni) 6 €.
--     Valgono per i biglietti a pagamento; in un evento SENZA allievi, se ci sono tariffe, ogni biglietto si paga con la sua.
--   Ogni persona della prenotazione ha: incluso (gratuito) oppure tariffa/tariffa_nome/prezzo_cent.
--   I primi posti ancora inclusi per quell'allievo sono gratuiti; gli altri si pagano con la tariffa scelta.
--   biglietteria_prenotazioni.biglietti_cent = somma dei biglietti a pagamento (nel totale insieme a contributo, opzioni, offerta).
-- Va dopo la 195. Si può rilanciare.

alter table biglietteria_spettacoli add column if not exists biglietti_extra boolean not null default false;
alter table biglietteria_spettacoli add column if not exists extra_max int;
alter table biglietteria_spettacoli add column if not exists tariffe jsonb not null default '[]';
alter table biglietteria_prenotazioni add column if not exists biglietti_cent int not null default 0;

-- l'evento ha biglietti a pagamento?
create or replace function biglietteria_con_tariffe(s biglietteria_spettacoli)
returns boolean language sql immutable as $$
  select (s.con_allievi and s.biglietti_extra) or (not s.con_allievi and jsonb_array_length(coalesce(s.tariffe, '[]'::jsonb)) > 0);
$$;

-- prezzi delle persone: p_gratis = quanti posti inclusi restano (i primi della lista sono gratuiti)
create or replace function biglietteria_prezza(s biglietteria_spettacoli, p_gratis int, p_part jsonb)
returns jsonb language plpgsql immutable as $$
declare x jsonb; k int := 0; t jsonb; v_out jsonb := '[]'; v_tot int := 0; v_prezzo int;
begin
  if not biglietteria_con_tariffe(s) then
    return jsonb_build_object('partecipanti', p_part, 'biglietti_cent', 0);   -- come sempre: niente biglietti a pagamento
  end if;
  for x in select * from jsonb_array_elements(coalesce(p_part, '[]'::jsonb)) loop
    k := k + 1;
    if s.con_allievi and k <= greatest(p_gratis, 0) then
      v_out := v_out || jsonb_build_array((x - 'tariffa' - 'tariffa_nome' - 'prezzo_cent') || jsonb_build_object('incluso', true));
      continue;
    end if;
    select o into t from jsonb_array_elements(coalesce(s.tariffe, '[]'::jsonb)) o where o->>'id' = x->>'tariffa' limit 1;
    if t is null then select o into t from jsonb_array_elements(coalesce(s.tariffe, '[]'::jsonb)) o limit 1; end if;   -- di serie la prima
    v_prezzo := coalesce((t->>'prezzo_cent')::int, 0);
    v_out := v_out || jsonb_build_array((x - 'incluso') || jsonb_build_object('tariffa', coalesce(t->>'id', 'biglietto'),
                                        'tariffa_nome', coalesce(t->>'nome', 'Biglietto'), 'prezzo_cent', v_prezzo));
    v_tot := v_tot + v_prezzo;
  end loop;
  return jsonb_build_object('partecipanti', v_out, 'biglietti_cent', v_tot);
end $$;

-- nelle email: «Mario Rossi (Ridotto)», «Anna Rossi (incluso)»
create or replace function biglietteria_dettaglio_persone(p_allievo text, p_partecipanti jsonb)
returns text language sql immutable as $$
  select case when coalesce(p_allievo, '') = '' and coalesce(jsonb_array_length(p_partecipanti), 0) = 0 then '' else
    E'\n   ' || coalesce('per ' || nullif(p_allievo, '') || case when coalesce(jsonb_array_length(p_partecipanti), 0) > 0 then ' · ' else '' end, '')
    || coalesce((select string_agg(btrim(coalesce(e->>'nome', '') || ' ' || coalesce(e->>'cognome', ''))
                   || case when (e->>'incluso')::boolean then ' (incluso)' when e ? 'tariffa_nome' then ' (' || (e->>'tariffa_nome') || ')' else '' end, ', ' order by k)
                   from jsonb_array_elements(coalesce(p_partecipanti, '[]'::jsonb)) with ordinality t(e, k)), '') end;
$$;

create or replace function biglietteria_prenota(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s biglietteria_spettacoli; b biglietterie; al biglietteria_allievi; v_posti int; v_pizze int; v_offerta int;
        v_contr int; v_tot int; v_id uuid; v_cod text; v_stato text; v_occ int; v_email text; v_token uuid; v_ver jsonb;
        v_part jsonb := '[]'; x jsonb; v_doppio text; v_visti text[] := '{}'; v_n text;
        v_extra jsonb := '[]'; v_ext_tot int := 0; ex jsonb; opt jsonb; v_q int; v_prezzi jsonb; v_big int := 0; v_gratis int := 0;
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
    v_extra := v_extra || jsonb_build_object('id', opt->>'id', 'nome', opt->>'nome', 'quantita', v_q, 'prezzo_cent', coalesce((opt->>'prezzo_cent')::int, 0));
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
  v_stato := case when v_tot = 0 or s.paga_ingresso or s.paga_evento then 'gratis' else 'da_pagare' end;   -- si paga all'ingresso = confermata subito
  loop
    v_cod := codice_corto(6);
    exit when not exists (select 1 from biglietteria_prenotazioni where codice = v_cod);
  end loop;
  insert into biglietteria_prenotazioni (palestra_id, spettacolo_id, allievo_id, allievo_nome, nome, cognome, email, telefono,
                                         posti, pizze, offerta_cent, contributo_cent, totale_cent, stato, metodo, codice, scade_at, note, partecipanti, extra, biglietti_cent)
  values (s.palestra_id, s.id, al.id, case when al.id is not null then btrim(al.nome || ' ' || al.cognome) end,
          left(btrim(p->>'nome'), 80), left(btrim(p->>'cognome'), 80), left(v_email, 200), left(nullif(btrim(p->>'telefono'), ''), 30),
          v_posti, v_pizze, v_offerta, v_contr, v_tot, v_stato, case when v_tot = 0 then 'gratis' when s.paga_evento then 'evento' when s.paga_ingresso then 'ingresso' end, v_cod,
          case when v_tot > 0 and not s.paga_ingresso and not s.paga_evento and b.scadenza_attiva then biglietteria_scadenza(b.giorni_per_pagare, now(), s.inizio) end,
          left(nullif(btrim(p->>'note'), ''), 300), v_part, v_extra, v_big)
  returning id, token into v_id, v_token;
  if v_stato = 'gratis' then perform biglietteria_emetti(v_id); end if;
  return jsonb_build_object('id', v_id, 'token', v_token, 'codice', v_cod, 'totale_cent', v_tot, 'stato', v_stato);
end $$;
revoke all on function biglietteria_prenota(jsonb) from public, anon, authenticated;
grant execute on function biglietteria_prenota(jsonb) to service_role;

create or replace function biglietteria_aggiungi(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s biglietteria_spettacoli; b biglietterie; al biglietteria_allievi; x jsonb; v_part jsonb := '[]'; v_visti text[] := '{}'; v_n text;
        v_doppio text; v_posti int; v_extra jsonb := '[]'; v_ext_tot int := 0; v_qta int := 0; v_q int; ex jsonb; opt jsonb;
        v_contr int; v_off int; v_tot int; v_modo text := coalesce(p->>'modo', 'pagata'); v_forza boolean := coalesce((p->>'forza')::boolean, false);
        v_occ int; v_id uuid; v_token uuid; v_cod text; v_email text; v_prezzi jsonb; v_big int := 0; v_gratis int := 0;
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
    v_extra := v_extra || jsonb_build_object('id', opt->>'id', 'nome', opt->>'nome', 'quantita', v_q, 'prezzo_cent', coalesce((opt->>'prezzo_cent')::int, 0));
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
  if v_modo = 'omaggio' then v_contr := 0; v_off := 0; v_big := 0; v_tot := 0; end if;

  loop
    v_cod := codice_corto(6);
    exit when not exists (select 1 from biglietteria_prenotazioni where codice = v_cod);
  end loop;
  insert into biglietteria_prenotazioni (palestra_id, spettacolo_id, allievo_id, allievo_nome, nome, cognome, email, telefono,
                                         posti, pizze, extra, offerta_cent, contributo_cent, totale_cent, stato, metodo, codice, scade_at, note, partecipanti, biglietti_cent)
  values (s.palestra_id, s.id, al.id, case when al.id is not null then btrim(al.nome || ' ' || al.cognome) end,
          left(btrim(p->>'nome'), 80), left(btrim(p->>'cognome'), 80), left(v_email, 200), left(nullif(btrim(coalesce(p->>'telefono', '')), ''), 30),
          v_posti, v_qta, v_extra, v_off, v_contr, v_tot,
          case when v_tot = 0 then 'gratis' else 'da_pagare' end, case when v_tot = 0 then case when v_modo = 'omaggio' then 'omaggio' else 'gratis' end end,
          v_cod, case when v_tot > 0 and b.scadenza_attiva then biglietteria_scadenza(b.giorni_per_pagare, now(), s.inizio) end,
          'aggiunta dalla segreteria', v_part, v_big)
  returning id, token into v_id, v_token;
  if v_tot = 0 then perform biglietteria_emetti(v_id);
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
        v_qta int := 0; v_contr int; v_tot int; v_email text; al biglietteria_allievi; v_prezzi jsonb; v_big int := 0; v_vecchio jsonb;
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
      v_extra := v_extra || jsonb_build_object('id', opt->>'id', 'nome', opt->>'nome', 'quantita', v_q, 'prezzo_cent', coalesce((opt->>'prezzo_cent')::int, 0));
      v_ext_tot := v_ext_tot + v_q * coalesce((opt->>'prezzo_cent')::int, 0);
      v_qta := v_qta + v_q;
    end loop;
    v_contr := case when s.contributo_per_posto then s.contributo_cent * v_posti else r.contributo_cent end;
    -- biglietti: inclusi ancora liberi per l'allievo (senza contare questa prenotazione) gratuiti, gli altri con la tariffa
    if r.allievo_id is not null then select * into al from biglietteria_allievi where id = r.allievo_id; end if;
    v_prezzi := biglietteria_prezza(s, case when al.id is not null then greatest(coalesce(al.posti, s.posti_per_allievo) - (biglietteria_occupati(s.id, al.id) - r.posti), 0) else 0 end, v_part);
    v_part := v_prezzi->'partecipanti'; v_big := (v_prezzi->>'biglietti_cent')::int;
    v_tot := v_contr + v_big + v_ext_tot + r.offerta_cent;
  else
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
         partecipanti = v_part, posti = v_posti, extra = v_extra, pizze = v_qta, contributo_cent = v_contr, totale_cent = v_tot, biglietti_cent = v_big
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

create or replace function biglietteria_verifica(p_allievo uuid, p_nascita date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a biglietteria_allievi; s biglietteria_spettacoli;
begin
  select * into a from biglietteria_allievi where id = p_allievo for update;
  if not found then return jsonb_build_object('ok', false, 'errore', 'allievo_non_trovato'); end if;
  if a.errori_dal is not null and a.errori_dal < now() - interval '1 day' then
    update biglietteria_allievi set errori_nascita = 0, errori_dal = null where id = a.id;
    a.errori_nascita := 0;
  end if;
  select * into s from biglietteria_spettacoli where id = a.spettacolo_id;
  if a.errori_nascita >= 8 and s.chiedi_nascita then return jsonb_build_object('ok', false, 'errore', 'troppi_tentativi'); end if;
  if s.chiedi_nascita and a.data_nascita is not null and a.data_nascita is distinct from p_nascita then
    update biglietteria_allievi set errori_nascita = errori_nascita + 1, errori_dal = coalesce(errori_dal, now()) where id = a.id;
    return jsonb_build_object('ok', false, 'errore', 'nascita_errata');
  end if;
  return jsonb_build_object('ok', true, 'nome', btrim(a.nome || ' ' || a.cognome), 'gruppo', a.gruppo,
                            'spettacolo', s.titolo, 'senza_data', a.data_nascita is null or not s.chiedi_nascita,
                            'rimasti', greatest(coalesce(a.posti, s.posti_per_allievo) - biglietteria_occupati(s.id, a.id), 0),
                            'posti_allievo', coalesce(a.posti, s.posti_per_allievo),
                            'extra_ammessi', case when s.biglietti_extra then coalesce(s.extra_max, 100000) else 0 end,
                            'gia_prenotati', biglietteria_occupati(s.id, a.id),
                            'contributo_gia', not s.contributo_per_posto and s.contributo_cent > 0 and biglietteria_occupati(s.id, a.id) > 0);
end $$;
revoke all on function biglietteria_verifica(uuid, date) from public, anon, authenticated;
grant execute on function biglietteria_verifica(uuid, date) to service_role;

create or replace function biglietteria_pubblica(p_palestra_slug text, p_slug text default null)
returns jsonb language sql stable security definer set search_path = public as $$
  with b as (
    select bi.* from biglietterie bi join palestre p on p.id = bi.palestra_id
     where p.slug = p_palestra_slug and (bi.slug = p_slug or (p_slug is null and bi.aperta))
     order by bi.aperta desc, bi.created_at desc limit 1)
  select jsonb_build_object(
    'id', b.id, 'slug', b.slug, 'titolo', b.titolo, 'sottotitolo', b.sottotitolo, 'aperta', b.aperta,
    'link_pagamento', b.link_pagamento, 'istruzioni_pagamento', b.istruzioni_pagamento, 'stripe', b.stripe,
    'giorni_per_pagare', b.giorni_per_pagare, 'scadenza_pagamento', case when b.scadenza_attiva then biglietteria_scadenza(b.giorni_per_pagare, now(), null) end, 'scadenza_attiva', b.scadenza_attiva, 'paga_in_segreteria', b.paga_in_segreteria, 'testo_conferma', b.testo_conferma, 'testo_riepilogo', b.testo_riepilogo, 'locandina_url', b.locandina_url, 'locandina_mobile_url', b.locandina_mobile_url,
    'spettacoli', coalesce((select jsonb_agg(jsonb_build_object(
        'id', s.id, 'titolo', s.titolo, 'locandina_url', s.locandina_url, 'colore', s.colore, 'descrizione', s.descrizione, 'inizio', s.inizio,
        'con_allievi', s.con_allievi, 'chiedi_nascita', s.chiedi_nascita, 'scelta_allievo', s.scelta_allievo, 'frase_offerta', s.frase_offerta, 'posti_per_allievo', s.posti_per_allievo,
        'limite_allievo', s.con_allievi and (s.liberi_dal is null or current_date < s.liberi_dal),
        'liberi_dal', s.liberi_dal, 'capienza', s.capienza,
        'fase', case when not s.con_allievi then 'aperta' when s.liberi_dal is null or current_date < s.liberi_dal then 'riservata' else 'libera' end,
        'max_per_prenotazione', s.max_per_prenotazione,
        'contributo_cent', s.contributo_cent, 'contributo_per_posto', s.contributo_per_posto,
        'offerta_libera', s.offerta_libera, 'paga_ingresso', s.paga_ingresso and not s.paga_evento, 'paga_evento', s.paga_evento, 'biglietti_extra', s.con_allievi and s.biglietti_extra, 'extra_max', s.extra_max,
        'tariffe', case when biglietteria_con_tariffe(s) then s.tariffe else '[]'::jsonb end,
        'pizza_cent', s.pizza_cent, 'pizza_entro', s.pizza_entro,
        'pizza_aperta', s.pizza_cent is not null and (s.pizza_entro is null or current_date <= s.pizza_entro),
        'extra', coalesce((select jsonb_agg(o || jsonb_build_object('aperta', nullif(o->>'entro', '') is null or current_date <= (o->>'entro')::date) order by ord)
                             from jsonb_array_elements(s.extra) with ordinality t(o, ord)), '[]'::jsonb),
        'chiuso', s.chiuso or s.inizio < now(),
        'posti_liberi', case when s.capienza is null then null else greatest(s.capienza - biglietteria_occupati(s.id), 0) end
      ) order by s.ordine, s.inizio) from biglietteria_spettacoli s where s.biglietteria_id = b.id), '[]'::jsonb))
  from b;
$$;
revoke all on function biglietteria_pubblica(text, text) from public, anon, authenticated;
grant execute on function biglietteria_pubblica(text, text) to service_role;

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
    'da_pagare_cent', (select coalesce(sum(totale_cent), 0) from o where o.stato = 'da_pagare' and (o.scade_at is null or o.scade_at > now())),
    'nome', pr.nome, 'cognome', pr.cognome, 'posti', (select sum(posti) from o where o.stato <> 'annullata'),
    'pizze', (select sum(pizze) from o where o.stato <> 'annullata'),
    'totale_cent', (select sum(totale_cent) from o where o.stato <> 'annullata'),
    'allievo', pr.allievo_nome, 'scade_at', (select min(scade_at) from o where o.stato = 'da_pagare'), 'partecipanti', pr.partecipanti,
    'spettacolo', s.titolo, 'inizio', s.inizio, 'evento', b.titolo, 'slug', b.slug,
    'link_pagamento', b.link_pagamento, 'istruzioni_pagamento', b.istruzioni_pagamento, 'stripe', b.stripe, 'biglietto', b.biglietto,
    'paga_in_segreteria', b.paga_in_segreteria, 'giorni_per_pagare', b.giorni_per_pagare,
    'eventi', (select jsonb_agg(jsonb_build_object('spettacolo', o.spettacolo, 'inizio', o.inizio, 'posti', o.posti, 'pizze', o.pizze, 'extra_testo', biglietteria_extra_testo(o.extra, o.pizze),
                                                   'totale_cent', o.totale_cent, 'allievo', o.allievo_nome, 'stato', o.stato) order by o.inizio)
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
    'da_pagare_cent', case when r.stato = 'gratis' and r.metodo = 'ingresso' then r.totale_cent else 0 end, 'codice_prenotazione', r.codice,
    'tariffa', case when (r.partecipanti -> (x.numero - 1) ->> 'incluso')::boolean then 'Incluso' else r.partecipanti -> (x.numero - 1) ->> 'tariffa_nome' end,
    'entrati', (select count(*) from biglietteria_biglietti y join biglietteria_prenotazioni z on z.id = y.prenotazione_id
                 where z.spettacolo_id = s.id and y.entrato_at is not null),
    'attesi', (select coalesce(sum(posti), 0) from biglietteria_prenotazioni where spettacolo_id = s.id and stato in ('pagata', 'gratis')));
end $$;
grant execute on function biglietteria_ingresso(text, uuid) to authenticated;

notify pgrst, 'reload schema';
