'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabaseBrowser } from '@/lib/supabase/browser';

// Rimette in coda le email non partite (tutte, o una sola con id): partono al giro successivo, entro 5 minuti (query 195)
export default function RiprovaEmail({ id = null, testo = 'Rimetti in coda tutte le email non partite' }) {
  const router = useRouter();
  const [esito, setEsito] = useState('');
  const [invio, setInvio] = useState(false);
  async function vai() {
    setInvio(true); setEsito('');
    const { data, error } = await supabaseBrowser().rpc('email_riprova', { p_id: id });
    setInvio(false);
    if (error) { setEsito(/email_riprova|function/i.test(error.message) ? 'Manca la query 195 su Supabase.' : `Non riuscito: ${error.message}`); return; }
    setEsito(data ? `${data} rimesse in coda: partono entro 5 minuti.` : 'Niente da rimettere in coda.');
    router.refresh();
  }
  return (
    <span className="riprova-email">
      <button type="button" className={id ? 'link-btn piccolo' : 'btn btn-piccolo'} disabled={invio} onClick={vai}>{invio ? 'Un attimo…' : testo}</button>
      {esito && <span className="piccolo"> {esito}</span>}
    </span>
  );
}
