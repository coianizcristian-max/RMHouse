-- 204 — Capienza con «gli allievi occupano posti»: contano solo gli allievi in scena (almeno 1 posto).
-- Chi ha 0 posti (PARTECIPA 0 / quota non saldata) non fa l'evento e non toglie posti al pubblico. Si può rilanciare.

create or replace function biglietteria_occupati(p_spettacolo uuid, p_allievo uuid default null)
returns int language sql stable security definer set search_path = public as $$
  select (coalesce((select sum(posti) from biglietteria_prenotazioni
                     where spettacolo_id = p_spettacolo and (p_allievo is null or allievo_id = p_allievo)
                       and (stato in ('pagata', 'gratis') or (stato = 'da_pagare' and (scade_at is null or scade_at > now())))), 0)
        + case when p_allievo is null and (select capienza_con_allievi from biglietteria_spettacoli where id = p_spettacolo)
               then (select count(*) from biglietteria_allievi where spettacolo_id = p_spettacolo and coalesce(posti, 1) <> 0) else 0 end)::int;
$$;
