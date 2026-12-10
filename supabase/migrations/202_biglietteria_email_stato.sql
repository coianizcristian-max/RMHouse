-- 202 — Riepilogo delle email della biglietteria (conferme, biglietti, promemoria): quante consegnate, spedite,
-- in coda, non riuscite, non consegnate. Conta solo l'ultima email per ogni prenotazione e tipo. Si può rilanciare.

create or replace function biglietteria_email_stato(p_biglietteria uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_pal uuid; r jsonb;
begin
  select b.palestra_id into v_pal from biglietterie b where b.id = p_biglietteria;
  if v_pal is null then raise exception 'biglietteria_non_trovata'; end if;
  if not is_gestione(v_pal) then raise exception 'non_autorizzato'; end if;
  with ultime as (
    select distinct on (split_part(m.chiave, ':', 1), split_part(m.chiave, ':', 2)) m.stato::text as stato, m.consegna
      from messaggi_coda m
      join biglietteria_prenotazioni p on p.id::text = split_part(m.chiave, ':', 2)
      join biglietteria_spettacoli s on s.id = p.spettacolo_id and s.biglietteria_id = p_biglietteria
     where m.palestra_id = v_pal and m.canale = 'email'
       and split_part(m.chiave, ':', 1) in ('biglietti', 'promemoria', 'gratis')
     order by split_part(m.chiave, ':', 1), split_part(m.chiave, ':', 2), m.created_at desc
  )
  select jsonb_build_object(
    'totale', count(*),
    'consegnate', count(*) filter (where stato = 'inviato' and consegna in ('delivered', 'opened', 'clicked')),
    'non_consegnate', count(*) filter (where stato = 'inviato' and consegna in ('bounced', 'failed', 'suppressed', 'canceled')),
    'spedite', count(*) filter (where stato = 'inviato' and coalesce(consegna, '') not in ('delivered', 'opened', 'clicked', 'bounced', 'failed', 'suppressed', 'canceled')),
    'in_coda', count(*) filter (where stato = 'in_coda'),
    'errori', count(*) filter (where stato = 'errore'),
    'altre', count(*) filter (where stato not in ('inviato', 'in_coda', 'errore'))
  ) into r from ultime;
  return r;
end $$;
revoke all on function biglietteria_email_stato(uuid) from public, anon;
grant execute on function biglietteria_email_stato(uuid) to authenticated;
