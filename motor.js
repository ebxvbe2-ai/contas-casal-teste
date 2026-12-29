// Motor: reconhece a música (AudD) e busca a letra com tempo (LRCLIB).
const Motor = (() => {
  const seg = t => String(t || '0').split(':').reduce((a, b) => a * 60 + Number(b), 0);
  const limpa = t => String(t || '')
    .replace(/\s*[([][^)\]]*(remaster|live|ao vivo|mono|stereo|version|versão|edit|feat|bonus|deluxe)[^)\]]*[)\]]/gi, '')
    .replace(/\s+-\s+[^-]*(remaster|live|ao vivo|mono|stereo|version|versão|edit|bonus).*$/i, '').trim();
  const norma = t => limpa(t).toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, ' ').trim();

  async function busca(url, op = {}, ms = 20000) {
    const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
    try { return await fetch(url, { ...op, signal: c.signal }); } finally { clearTimeout(t); }
  }

  // Junta os pedaços do microfone num arquivo WAV mono de 16 bits.
  function wav(pcm, taxa) {
    if (taxa >= 44100) {
      const m = new Float32Array(pcm.length >> 1);
      for (let i = 0; i < m.length; i++) m[i] = (pcm[2 * i] + pcm[2 * i + 1]) / 2;
      pcm = m; taxa = taxa / 2;
    }
    let pico = 0; for (const v of pcm) pico = Math.max(pico, Math.abs(v));
    const g = pico ? Math.min(0.9 / pico, 30) : 1;
    const b = new DataView(new ArrayBuffer(44 + pcm.length * 2));
    const s = (o, x) => [...x].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
    s(0, 'RIFF'); b.setUint32(4, 36 + pcm.length * 2, true); s(8, 'WAVEfmt ');
    b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
    b.setUint32(24, taxa, true); b.setUint32(28, taxa * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true);
    s(36, 'data'); b.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i] * g)) * 32767, true);
    return new Blob([b], { type: 'audio/wav' });
  }

  // Devolve a música, null (não achou) ou lança erro com .codigo.
  async function reconhece({ arquivo, url, chave }) {
    const f = new FormData();
    f.append('api_token', chave || 'test');
    f.append('return', 'apple_music,spotify');
    if (arquivo) f.append('file', arquivo, 'som.wav'); else f.append('url', url);
    const r = await (await busca('https://api.audd.io/', { method: 'POST', body: f }, 30000)).json();
    if (r.status !== 'success') {
      const e = new Error(r.error?.error_message || 'Erro no reconhecimento');
      e.codigo = r.error?.error_code; throw e;
    }
    const m = r.result; if (!m) return null;
    const ap = m.apple_music, sp = m.spotify;
    return {
      titulo: m.title, artista: m.artist, album: m.album || '', // Medido: o ponto marca o FIM do trecho, sem os décimos.
      ponto: seg(m.timecode) + 0.8,
      duracao: (ap?.durationInMillis || sp?.duration_ms || 0) / 1000,
      capa: sp?.album?.images?.[0]?.url || ap?.artwork?.url?.replace('{w}', 600).replace('{h}', 600) || ''
    };
  }

  const linhas = lrc => {
    const v = [];
    for (const l of String(lrc || '').split('\n')) {
      const ts = [...l.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
      const texto = l.replace(/\[[^\]]*\]/g, '').trim();
      for (const t of ts) v.push({ t: t[1] * 60 + Number(t[2]), texto });
    }
    return v.sort((a, b) => a.t - b.t);
  };
  const faixa = x => ({
    titulo: x.trackName, artista: x.artistName, album: x.albumName || '', duracao: x.duration || 0,
    linhas: linhas(x.syncedLyrics), simples: x.plainLyrics || '', instrumental: !!x.instrumental
  });
  async function lrclib(p) {
    const r = await busca('https://lrclib.net/api/search?' + new URLSearchParams(p));
    if (!r.ok) throw new Error('Banco de letras fora do ar');
    return (await r.json()).map(faixa);
  }

  async function letra(m) {
    const art = String(m.artista).split(/\s*(?:,|&|;| feat\.? | ft\.? )\s*/i)[0];
    let v = await lrclib({ track_name: limpa(m.titulo), artist_name: art });
    if (!v.some(x => x.linhas.length)) v = v.concat(await lrclib({ q: limpa(m.titulo) + ' ' + art }));
    const nota = x => (x.linhas.length ? 1000 : x.simples ? 100 : 0)
      + (norma(x.titulo) === norma(m.titulo) ? 300 : 0) + (norma(x.artista).includes(norma(art)) ? 300 : 0)
      - (m.duracao ? Math.min(200, Math.abs(x.duracao - m.duracao) * 10) : 0);
    v = v.filter(x => norma(x.titulo).includes(norma(m.titulo)) || norma(m.titulo).includes(norma(x.titulo)));
    return v.sort((a, b) => nota(b) - nota(a))[0] || null;
  }

  const procura = async q => {
    const vistos = new Set();
    return (await lrclib({ q })).filter(x => {
      const k = norma(x.titulo) + '|' + norma(x.artista);
      return x.linhas.length && !vistos.has(k) && vistos.add(k);
    }).slice(0, 12);
  };

  async function capa(m) {
    try {
      const r = await busca('https://itunes.apple.com/search?' + new URLSearchParams({ term: m.artista + ' ' + limpa(m.titulo), entity: 'song', limit: 1, country: 'BR' }), {}, 8000);
      return (await r.json()).results[0]?.artworkUrl100?.replace('100x100', '600x600') || '';
    } catch { return ''; }
  }
  return { wav, reconhece, letra, procura, capa, linhas, seg, limpa };
})();
