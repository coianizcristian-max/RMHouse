-- 198 — Biglietteria: online si prenotano solo i posti STANDARD dell'allievo
--   Posti dell'allievo oltre lo standard (es. 4 invece di 2, impostati dalla segreteria): online se ne prenotano solo
--   quelli standard; gli altri li aggiunge la segreteria («Aggiungi iscritti a mano»), che li vede tutti.
--   Allievo a 0 posti (quota spettacolo non saldata): online non si può prenotare per lui → errore «quota_non_saldata».
--   biglietteria_verifica restituisce anche posti_segreteria (i posti veri) e non_saldato.
-- Va dopo la 197. Si può rilanciare.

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
                            'rimasti', greatest(least(coalesce(a.posti, s.posti_per_allievo), s.posti_per_allievo) - biglietteria_occupati(s.id, a.id), 0),   -- online solo i posti standard
                            'posti_allievo', least(coalesce(a.posti, s.posti_per_allievo), s.posti_per_allievo),
                            'posti_segreteria', coalesce(a.posti, s.posti_per_allievo), 'non_saldato', a.posti = 0,
                            'extra_ammessi', case when s.biglietti_extra then coalesce(s.extra_max, 100000) else 0 end,
                            'gia_prenotati', biglietteria_occupati(s.id, a.id),
                            'contributo_gia', not s.contributo_per_posto and s.contributo_cent > 0 and biglietteria_occupati(s.id, a.id) > 0);
end $$;
revoke all on function biglietteria_verifica(uuid, date) from public, anon, authenticated;
grant execute on function biglietteria_verifica(uuid, date) to service_role;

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
    if al.posti = 0 then raise exception 'quota_non_saldata'; end if;   -- quota spettacolo non saldata: nessun ingresso
    v_ver := biglietteria_verifica(al.id, nullif(p->>'nascita', '')::date);
    if not (v_ver->>'ok')::boolean then return jsonb_build_object('errore', v_ver->>'errore'); end if;
  end if;
  if s.con_allievi and (s.liberi_dal is null or current_date < s.liberi_dal) then
    if al.id is null then raise exception 'scegli_allievo'; end if;
    -- con i biglietti in più a pagamento il limite è: inclusi + extra_max (senza extra_max, solo capienza e max per prenotazione)
    if biglietteria_occupati(s.id, al.id) + v_posti > least(coalesce(al.posti, s.posti_per_allievo), s.posti_per_allievo) + (case when s.biglietti_extra then coalesce(s.extra_max, 100000) else 0 end) then
      raise exception 'posti_allievo_finiti:%', greatest(least(coalesce(al.posti, s.posti_per_allievo), s.posti_per_allievo) + (case when s.biglietti_extra then coalesce(s.extra_max, 100000) else 0 end) - biglietteria_occupati(s.id, al.id), 0);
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
  v_gratis := case when al.id is not null then greatest(least(coalesce(al.posti, s.posti_per_allievo), s.posti_per_allievo) - biglietteria_occupati(s.id, al.id), 0) else 0 end;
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

notify pgrst, 'reload schema';
