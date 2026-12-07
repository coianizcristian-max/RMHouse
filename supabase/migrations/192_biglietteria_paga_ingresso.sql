-- 192 — Biglietteria: eventi «si paga il giorno dell'evento» (nessun pagamento online)
--   biglietteria_spettacoli.paga_ingresso: se acceso, la prenotazione è confermata SUBITO (biglietti per email), niente
--   promemoria né scadenza; l'importo (contributo, opzioni, offerta) resta scritto e si salda all'ingresso.
--   La prenotazione resta «gratis» (confermata, non incassata) con metodo = 'ingresso' finché la segreteria preme
--   «Pagato all'ingresso» (biglietteria_incassa_ingresso): allora diventa «pagata» e l'incasso va negli Incassi.
-- Va dopo la 191. Si può rilanciare.

alter table biglietteria_spettacoli add column if not exists paga_ingresso boolean not null default false;

create or replace function biglietteria_prenota(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s biglietteria_spettacoli; b biglietterie; al biglietteria_allievi; v_posti int; v_pizze int; v_offerta int;
        v_contr int; v_tot int; v_id uuid; v_cod text; v_stato text; v_occ int; v_email text; v_token uuid; v_ver jsonb;
        v_part jsonb := '[]'; x jsonb; v_doppio text; v_visti text[] := '{}'; v_n text;
        v_extra jsonb := '[]'; v_ext_tot int := 0; ex jsonb; opt jsonb; v_q int;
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
    v_part := v_part || jsonb_build_array(jsonb_build_object('nome', left(btrim(x->>'nome'), 60), 'cognome', left(btrim(x->>'cognome'), 60)));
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
    if biglietteria_occupati(s.id, al.id) + v_posti > coalesce(al.posti, s.posti_per_allievo) then
      raise exception 'posti_allievo_finiti:%', greatest(coalesce(al.posti, s.posti_per_allievo) - biglietteria_occupati(s.id, al.id), 0);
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
  v_tot := v_contr + v_ext_tot + v_offerta;
  v_stato := case when v_tot = 0 or s.paga_ingresso then 'gratis' else 'da_pagare' end;   -- si paga all'ingresso = confermata subito
  loop
    v_cod := codice_corto(6);
    exit when not exists (select 1 from biglietteria_prenotazioni where codice = v_cod);
  end loop;
  insert into biglietteria_prenotazioni (palestra_id, spettacolo_id, allievo_id, allievo_nome, nome, cognome, email, telefono,
                                         posti, pizze, offerta_cent, contributo_cent, totale_cent, stato, metodo, codice, scade_at, note, partecipanti, extra)
  values (s.palestra_id, s.id, al.id, case when al.id is not null then btrim(al.nome || ' ' || al.cognome) end,
          left(btrim(p->>'nome'), 80), left(btrim(p->>'cognome'), 80), left(v_email, 200), left(nullif(btrim(p->>'telefono'), ''), 30),
          v_posti, v_pizze, v_offerta, v_contr, v_tot, v_stato, case when v_tot = 0 then 'gratis' when s.paga_ingresso then 'ingresso' end, v_cod,
          case when v_tot > 0 and not s.paga_ingresso and b.scadenza_attiva then biglietteria_scadenza(b.giorni_per_pagare, now(), s.inizio) end,
          left(nullif(btrim(p->>'note'), ''), 300), v_part, v_extra)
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
    select coalesce(sum(totale_cent) filter (where stato = 'da_pagare'), 0), max(scade_at) into v_tot, v_scade from biglietteria_prenotazioni where id = any(v_ids);   -- solo quello da pagare online
    -- gli eventi gratuiti sono confermati subito, anche se nell'ordine c'è qualcosa da pagare (query 178)
    delete from messaggi_coda where stato = 'in_coda' and chiave in (select 'biglietti:' || unnest(v_ids));
    if v_tot = 0 then perform biglietteria_emetti(v_capo);
    else perform biglietteria_email_gratis(v_capo);       -- subito i biglietti degli eventi gratuiti; gli altri dopo il pagamento
    end if;
  end if;
  return (select jsonb_build_object('id', c.id, 'token', c.token, 'codice', c.codice,
                                    'stato', case when exists (select 1 from biglietteria_prenotazioni where id = any(v_ids) and stato = 'da_pagare') then 'da_pagare' else c.stato end,
                                    'gratuiti', (select count(*) from biglietteria_prenotazioni where id = any(v_ids) and stato = 'gratis'),
                                    'totale_cent', (select coalesce(sum(totale_cent) filter (where stato = 'da_pagare'), 0) from biglietteria_prenotazioni where id = any(v_ids)),
                                    'ingresso_cent', (select coalesce(sum(totale_cent) filter (where stato = 'gratis' and metodo = 'ingresso'), 0) from biglietteria_prenotazioni where id = any(v_ids)),
                                    'eventi', array_length(v_ids, 1))
            from biglietteria_prenotazioni c where c.id = v_capo);
end $$;
revoke all on function biglietteria_prenota_tutto(jsonb) from public, anon, authenticated;
grant execute on function biglietteria_prenota_tutto(jsonb) to service_role;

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
  for q in select o.posti, o.pizze, o.extra, o.allievo_nome, o.partecipanti, o.metodo, o.totale_cent, s.titolo, s.inizio from biglietteria_ordine(r.id) o join biglietteria_spettacoli s on s.id = o.spettacolo_id
            where o.stato in ('pagata', 'gratis') order by s.inizio loop
    v_righe := v_righe || E'\n• ' || q.titolo || ', ' || to_char(q.inizio at time zone 'Europe/Rome', 'DD/MM "alle" HH24:MI') || ': ' ||
               q.posti || case when q.posti = 1 then ' posto' else ' posti' end ||
               coalesce(' · ' || nullif(biglietteria_extra_testo(q.extra, q.pizze), ''), '') ||
               case when q.metodo = 'ingresso' and q.totale_cent > 0 then ' — da pagare all''ingresso: ' || replace(to_char(q.totale_cent / 100.0, 'FM999990.00'), '.', ',') || ' €' else '' end ||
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
  for q in select o.posti, o.pizze, o.extra, o.allievo_nome, o.partecipanti, o.metodo, o.totale_cent, s.titolo, s.inizio from biglietteria_ordine(r.id) o
             join biglietteria_spettacoli s on s.id = o.spettacolo_id where o.stato = 'gratis' order by s.inizio loop
    v_righe := v_righe || E'\n• ' || q.titolo || ', ' || to_char(q.inizio at time zone 'Europe/Rome', 'DD/MM "alle" HH24:MI') || ': ' ||
               q.posti || case when q.posti = 1 then ' posto' else ' posti' end ||
               coalesce(' · ' || nullif(biglietteria_extra_testo(q.extra, q.pizze), ''), '') ||
               case when q.metodo = 'ingresso' and q.totale_cent > 0 then ' — da pagare all''ingresso: ' || replace(to_char(q.totale_cent / 100.0, 'FM999990.00'), '.', ',') || ' €' else '' end ||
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
        'offerta_libera', s.offerta_libera, 'paga_ingresso', s.paga_ingresso,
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

create or replace function biglietteria_riepilogo(p_biglietteria uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(r.dati order by r.ordine, r.inizio), '[]'::jsonb) from (
    select s.ordine, s.inizio, jsonb_build_object(
      'spettacolo_id', s.id, 'titolo', s.titolo, 'capienza', s.capienza,
      'allievi', (select count(*) from biglietteria_allievi a where a.spettacolo_id = s.id),
      'posti_confermati', coalesce(sum(pr.posti) filter (where pr.stato in ('pagata', 'gratis')), 0),
      'posti_in_attesa', coalesce(sum(pr.posti) filter (where pr.stato = 'da_pagare' and (pr.scade_at is null or pr.scade_at > now())), 0),
      'pizze', coalesce(sum(pr.pizze) filter (where pr.stato in ('pagata', 'gratis')), 0),
      'incassato_cent', coalesce(sum(pr.totale_cent) filter (where pr.stato = 'pagata'), 0),
      'da_incassare_cent', coalesce(sum(pr.totale_cent) filter (where pr.stato = 'da_pagare' and (pr.scade_at is null or pr.scade_at > now())), 0),
      'ingresso_cent', coalesce(sum(pr.totale_cent) filter (where pr.stato = 'gratis' and pr.metodo = 'ingresso'), 0),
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
    'da_pagare_cent', case when r.stato = 'gratis' and r.metodo = 'ingresso' then r.totale_cent else 0 end, 'codice_prenotazione', r.codice,
    'entrati', (select count(*) from biglietteria_biglietti y join biglietteria_prenotazioni z on z.id = y.prenotazione_id
                 where z.spettacolo_id = s.id and y.entrato_at is not null),
    'attesi', (select coalesce(sum(posti), 0) from biglietteria_prenotazioni where spettacolo_id = s.id and stato in ('pagata', 'gratis')));
end $$;
grant execute on function biglietteria_ingresso(text, uuid) to authenticated;

-- «Pagato all'ingresso»: la segreteria registra l'incasso (tutto l'ordine, solo gli eventi «si paga all'ingresso»)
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
    continue when not (q.stato = 'gratis' and q.metodo = 'ingresso' and q.totale_cent > 0);
    select * into s from biglietteria_spettacoli where id = q.spettacolo_id;
    insert into pagamenti (palestra_id, causale, descrizione, importo_cent, metodo, stato, pagato_at)
    values (q.palestra_id, 'evento',
            s.titolo || ' · ' || q.nome || ' ' || q.cognome || ' · ' || q.posti || case when q.posti = 1 then ' posto' else ' posti' end
              || coalesce(' + ' || nullif(biglietteria_extra_testo(q.extra, q.pizze), ''), '') || ' (' || v_capo || ', all''ingresso)',
            q.totale_cent, p_metodo, 'pagato', now())
    returning id into v_pag;
    update biglietteria_prenotazioni set stato = 'pagata', metodo = p_metodo, pagata_at = now(), confermata_da = auth.uid(), pagamento_id = v_pag
     where id = q.id;
    n := n + 1; v_tot := v_tot + q.totale_cent;
  end loop;
  return jsonb_build_object('prenotazioni', n, 'totale_cent', v_tot);
end $$;
revoke all on function biglietteria_incassa_ingresso(uuid, text) from public, anon;
grant execute on function biglietteria_incassa_ingresso(uuid, text) to authenticated;

notify pgrst, 'reload schema';
