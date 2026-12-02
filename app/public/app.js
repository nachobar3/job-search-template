// app.js — UI de revisión. Vanilla, sin build.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => (s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const api = async (url, opts) => {
  const r = await fetch(url, opts && { method: opts.method || 'GET', headers: { 'content-type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || r.status); }
  return r.json();
};
let current = null;
let pollTimer = null;
let templates = null;
async function getTemplates() { if (!templates) templates = await api('/api/templates'); return templates; }

function toast(msg) {
  let t = $('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 2200);
}

async function loadQueue() {
  const list = await api('/api/postings');
  const q = $('#queue');
  if (!list.length) { q.innerHTML = '<div class="empty">Base vacía. Corré el pipeline para poblarla.</div>'; return; }
  q.innerHTML = list.map((p) => `
    <div class="qitem ${p.id === current ? 'active' : ''}" data-id="${p.id}">
      <div class="co">${esc(p.empresa)}</div>
      <div class="ro">${esc(p.rol)}</div>
      <div class="badges">
        <span class="badge ats">${esc(p.ats)}</span>
        <span class="badge st-${esc(p.estado)}">${esc(p.estado)}</span>
        ${p.flags_pendientes ? `<span class="badge flags">${p.flags_pendientes} flags</span>` : ''}
        <span class="badge ${p.n_aprobadas === p.n_answers && p.n_answers ? 'ok' : ''}">${p.n_aprobadas}/${p.n_answers} aprob.</span>
      </div>
    </div>`).join('');
  q.querySelectorAll('.qitem').forEach((el) => el.onclick = () => loadDetail(+el.dataset.id));
}

function findingsHtml(diag, source) {
  if (!diag) return `<p class="overall">Sin diagnóstico de ${source}.</p>`;
  const fs = diag.findings || [];
  const model = diag.model ? ` <span class="tag">${esc(diag.model)}</span>` : '';
  const items = fs.length ? `<ul class="findings">${fs.map((f) => `
    <li><span class="sev ${esc((f.severity || '').toLowerCase())}">${esc(f.severity || '?')}</span><b>${esc(f.pattern)}</b>
    <div class="quote">“${esc(f.quote)}”</div><div class="mut">${esc(f.why)}</div><div class="sug">→ ${esc(f.suggestion)}</div></li>`).join('')}</ul>`
    : '<p class="overall">Sin findings ✓</p>';
  return `<h4>🔎 ${source}${model}</h4>${diag.overall ? `<p class="overall">${esc(diag.overall)}</p>` : ''}${items}`;
}

function briefHtml(b) {
  if (!b) return '';
  const about = (b.about_us || []).map((x) => `<li><b>${esc(x.punto)}</b>${x.unico ? ` — <span class="mut">${esc(x.unico)}</span>` : ''}${x.referenciable ? `<div class="ref">↳ referenciable: ${esc(x.referenciable)}</div>` : ''}</li>`).join('');
  const news = (b.actualidad || []).map((x) => `<li><span class="tag">${esc(x.fuente || '?')}</span> ${x.fecha ? `<span class="mut">${esc(x.fecha)}</span> ` : ''}${x.url ? `<a href="${esc(x.url)}" target="_blank">${esc(x.item)}</a>` : `<b>${esc(x.item)}</b>`}${x.resonancia ? `<div class="ref">↳ resuena: ${esc(x.resonancia)}</div>` : ''}</li>`).join('');
  const usado = (b.usado_en_carta || []).map((x) => `<li><b>${esc(x.input)}</b><div class="mut">→ en la carta: “${esc(x.en_la_carta)}”</div></li>`).join('');
  const fuentes = (b.fuentes || []).map((u) => `<a href="${esc(u)}" target="_blank">${esc(u.replace(/^https?:\/\//, '').slice(0, 38))}</a>`).join(' · ');
  return `<div class="brief">
    <h4>🏢 Research de empresa <span class="tag">pre-cover letter</span></h4>
    ${about ? `<div class="brief-sec"><label>About Us — qué los hace únicos</label><ul class="brief-list">${about}</ul></div>` : ''}
    ${news ? `<div class="brief-sec"><label>Actualidad (blog / X) que resuena</label><ul class="brief-list">${news}</ul></div>` : ''}
    ${usado ? `<div class="brief-sec used"><label>✅ Cómo se usó en la cover letter</label><ul class="brief-list">${usado}</ul></div>` : ''}
    ${fuentes ? `<div class="pmeta">fuentes: ${fuentes}</div>` : ''}
  </div>`;
}

// las 7 combinaciones de dominio (orden + etiqueta); la key = nombre del .md en app/templates/
const TPLS = [
  ['pagos', '💳 Pagos'], ['cripto', '🪙 Cripto'], ['ia', '🤖 IA'],
  ['pagos-cripto', '💳🪙 Pagos+Cripto'], ['pagos-ia', '💳🤖 Pagos+IA'], ['cripto-ia', '🪙🤖 Cripto+IA'],
  ['pagos-cripto-ia', '💳🪙🤖 Las 3'],
];

// Editor grande de cover letter: cargar template por dominio, escribir en español,
// corregir gramática y traducir. Reemplaza el bloque viejo para respuestas tipo carta.
function coverEditorHtml(a) {
  return `
  <div class="answer cover-editor" data-answer="${a.id}">
    <h3>✍️ Cover letter <span class="tag">escribí en español</span></h3>
    <div class="tpl-row">
      <span class="mut">Cargar template:</span>
      ${TPLS.map(([k, label]) => `<button class="tpl-btn" data-tpl="${k}" data-answer="${a.id}">${label}</button>`).join('')}
    </div>
    <textarea class="final big" data-answer="${a.id}" placeholder="Escribí tu cover en español, o cargá un template arriba…">${esc(a.v_final)}</textarea>
    <div class="editbar">
      <button class="save-final" data-answer="${a.id}">💾 Guardar</button>
      <span class="saved" data-saved="${a.id}"></span>
      <span class="spacer"></span>
      <button class="ghost btn-grammar" data-answer="${a.id}">✅ Corregir gramática (ES)</button>
      <button class="primary btn-translate" data-answer="${a.id}">🌐 Traducir a inglés</button>
    </div>
    <div class="tool-out hidden" data-out="${a.id}">
      <label class="out-label"></label>
      <textarea class="out-text big" readonly></textarea>
      <div class="editbar">
        <button class="out-copy">📋 Copiar</button>
        <button class="ghost out-replace hidden">↑ Reemplazar arriba (ES)</button>
        <button class="primary out-usefinal hidden">✅ Usar como respuesta final (se envía esto)</button>
      </div>
    </div>
  </div>`;
}

function answerHtml(a) {
  if (/cover|carta/i.test(a.tipo || a.pregunta || '')) return coverEditorHtml(a);
  const gpt = Array.isArray(a.diag_gpt) ? { findings: a.diag_gpt } : a.diag_gpt;
  const claude = a.diag_claude ? { findings: a.diag_claude } : null;
  const flags = a.flags || [];
  const flagsHtml = flags.length ? `<div class="flagbox"><h4>⚑ Decisiones (flags)</h4>${flags.map((f) => {
    const opts = (f.opciones || '').split('|').map((o) => o.trim()).filter(Boolean);
    return `<div class="flag ${f.resolucion || f.nota ? 'resuelto' : ''}" data-flag="${f.id}">
      <button class="flag-del" data-flag="${f.id}" title="Eliminar este dilema (ya no aplica)">🗑</button>
      <b>${esc(f.claim)}</b><div class="mut">${esc(f.duda)}</div>
      <div class="opts">${opts.map((o) => `<button class="opt ${f.resolucion === o ? 'sel' : ''}" data-val="${esc(o)}">${esc(o)}</button>`).join('')}</div>
      <input class="flag-nota" data-flag="${f.id}" placeholder="tu instrucción para este cambio (opcional)…" value="${esc(f.nota)}">
    </div>`;
  }).join('')}</div>` : '';
  return `
  <div class="answer" data-answer="${a.id}">
    <h3>${esc(a.pregunta)} <span class="tag">${esc(a.tipo)}</span></h3>
    <div class="cols">
      <div class="col v1"><label>v1 — writer (voz)</label><div class="text">${esc(a.v1_writer)}</div></div>
      <div class="col"><label>v_final — editable</label>
        <textarea class="final" data-answer="${a.id}">${esc(a.v_final)}</textarea>
        <div class="editbar">
          <button class="save-final" data-answer="${a.id}">Guardar</button>
          <span class="saved" data-saved="${a.id}"></span>
          <span class="spacer"></span>
          <button class="ghost btn-grammar" data-answer="${a.id}">✅ Corregir gramática (ES)</button>
          <button class="primary btn-translate" data-answer="${a.id}">🌐 Traducir a inglés</button>
        </div>
        <div class="tool-out hidden" data-out="${a.id}">
          <label class="out-label"></label>
          <textarea class="out-text" readonly></textarea>
          <div class="editbar">
            <button class="out-copy">📋 Copiar</button>
            <button class="ghost out-replace hidden">↑ Reemplazar arriba (ES)</button>
          </div>
        </div>
        ${a.v_prev ? `<details class="vprev"><summary>ver versión anterior (antes de "Actualizar cover letter")</summary><div class="text">${esc(a.v_prev)}</div></details>` : ''}
      </div>
    </div>
    <div class="diags"><div class="diag">${findingsHtml(gpt, 'Diagnóstico GPT')}</div><div class="diag">${findingsHtml(claude, 'Diagnóstico Claude')}</div></div>
    ${a.notas_deslop ? `<div class="notas"><b>Notas de-slop:</b> ${esc(a.notas_deslop)}</div>` : ''}
    ${flagsHtml}
    <div class="approve-row">
      <label><input type="checkbox" class="approve" data-answer="${a.id}" ${a.aprobado ? 'checked' : ''}> <b>Aprobar esta respuesta</b></label>
    </div>
  </div>`;
}

async function loadDetail(id) {
  current = id;
  const p = await api(`/api/postings/${id}`);
  const ready = p.answers.length && p.answers.every((a) => a.aprobado) &&
    p.answers.every((a) => (a.flags || []).every((f) => f.resolucion));
  $('#detail').innerHTML = `
    <div class="phead">
      <div><h2><a href="${esc(p.url)}" target="_blank">${esc(p.empresa)} — ${esc(p.rol)}</a></h2>
        <div class="pmeta">${esc((p.idioma || '').toUpperCase())} · CV ${esc(p.cv)} · ${esc(p.salario_pedido || 'salario a definir')} · <b>${esc(p.ats)}</b> · estado: <b>${esc(p.estado)}</b></div>
      </div>
    </div>
    ${p.que_falta ? `<div class="falta"><b>Falta para enviar:</b> ${esc(p.que_falta)}</div>` : ''}
    ${briefHtml(p.company_brief)}
    <div class="actions">
      <button class="ghost" id="btn-rewrite">✍️ Actualizar cover letter</button>
      <button class="ghost" id="btn-deslop">🔎 Re-correr detector GPT</button>
      <button class="ghost" id="btn-preview">👁 Preview de envío</button>
      <button id="btn-dry">🧪 Dry-run (llenar, no enviar)</button>
      <button class="primary" id="btn-send" ${ready ? '' : 'disabled'}>✅ Aprobar y enviar</button>
      <button class="ghost" id="btn-sent" title="La saca de esta lista y la registra en el tracker (estado.html)">📮 Marcar como enviado</button>
    </div>
    <div class="pmeta" id="ready-note">${ready ? 'Listo: todas las respuestas aprobadas y flags resueltos.' : 'Para habilitar el envío: aprobá todas las respuestas y resolvé los flags.'}</div>
    ${p.answers.map(answerHtml).join('')}
  `;
  wireDetail(p);
  loadQueue();
}

function wireDetail(p) {
  $('#detail').querySelectorAll('.save-final').forEach((b) => b.onclick = async () => {
    const id = b.dataset.answer;
    const ta = $(`textarea.final[data-answer="${id}"]`);
    await api(`/api/answers/${id}`, { method: 'PUT', body: { v_final: ta.value } });
    $(`[data-saved="${id}"]`).textContent = '✓ guardado'; setTimeout(() => ($(`[data-saved="${id}"]`).textContent = ''), 1500);
  });
  $('#detail').querySelectorAll('.approve').forEach((c) => c.onchange = async () => {
    await api(`/api/answers/${c.dataset.answer}/approve`, { method: 'POST', body: { approved: c.checked } });
    loadDetail(current);
  });
  $('#detail').querySelectorAll('.flag .opt').forEach((btn) => btn.onclick = async () => {
    const flagId = btn.closest('.flag').dataset.flag;
    const val = btn.classList.contains('sel') ? '' : btn.dataset.val; // click de nuevo = des-elegir
    await api(`/api/flags/${flagId}/resolve`, { method: 'POST', body: { resolucion: val } });
    loadDetail(current);
  });
  $('#detail').querySelectorAll('.flag-nota').forEach((inp) => inp.onchange = async () => {
    await api(`/api/flags/${inp.dataset.flag}/nota`, { method: 'POST', body: { nota: inp.value } });
    toast('Nota guardada');
  });
  $('#detail').querySelectorAll('.flag-del').forEach((btn) => btn.onclick = async () => {
    if (!confirm('¿Eliminar este dilema? Se borra de la lista de decisiones.')) return;
    await api(`/api/flags/${btn.dataset.flag}`, { method: 'DELETE' });
    loadDetail(current);
  });
  // --- editor de cover letter: templates + gramática + traducción ---
  $('#detail').querySelectorAll('.tpl-btn').forEach((btn) => btn.onclick = async () => {
    const ta = $(`textarea.final[data-answer="${btn.dataset.answer}"]`);
    if (ta.value.trim() && !confirm('Esto reemplaza lo que hay en el editor por el template. ¿Seguir?')) return;
    const tpls = await getTemplates();
    ta.value = tpls[btn.dataset.tpl] || '';
    await api(`/api/answers/${btn.dataset.answer}`, { method: 'PUT', body: { v_final: ta.value } });
    toast('Template cargado y guardado');
  });
  const showOut = (aid, label, text, canReplace, canUseFinal) => {
    const box = $(`[data-out="${aid}"]`);
    box.classList.remove('hidden');
    box.querySelector('.out-label').textContent = label;
    box.querySelector('.out-text').value = text;
    box.querySelector('.out-replace').classList.toggle('hidden', !canReplace);
    box.querySelector('.out-usefinal').classList.toggle('hidden', !canUseFinal);
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  $('#detail').querySelectorAll('.btn-grammar').forEach((btn) => btn.onclick = async () => {
    const aid = btn.dataset.answer;
    const ta = $(`textarea.final[data-answer="${aid}"]`);
    if (!ta.value.trim()) return toast('El editor está vacío');
    btn.disabled = true; btn.textContent = '✅ Corrigiendo… (~30s)';
    try {
      const r = await api('/api/tools/grammar', { method: 'POST', body: { text: ta.value } });
      showOut(aid, 'Español corregido (revisá y reemplazá arriba si te gusta):', r.text, true);
    } catch (e) { toast('Error: ' + e.message); }
    btn.disabled = false; btn.textContent = '✅ Corregir gramática (ES)';
  });
  $('#detail').querySelectorAll('.btn-translate').forEach((btn) => btn.onclick = async () => {
    const aid = btn.dataset.answer;
    const ta = $(`textarea.final[data-answer="${aid}"]`);
    if (!ta.value.trim()) return toast('El editor está vacío');
    btn.disabled = true; btn.textContent = '🌐 Traduciendo… (~30s)';
    try {
      const r = await api('/api/tools/translate', { method: 'POST', body: { text: ta.value, to: 'inglés' } });
      showOut(aid, 'Inglés (revisá y fijalo como respuesta final — es lo que se envía):', r.text, false, true);
    } catch (e) { toast('Error: ' + e.message); }
    btn.disabled = false; btn.textContent = '🌐 Traducir a inglés';
  });
  $('#detail').querySelectorAll('.out-copy').forEach((btn) => btn.onclick = () => {
    const txt = btn.closest('.tool-out').querySelector('.out-text').value;
    navigator.clipboard.writeText(txt).then(() => toast('Copiado')).catch(() => toast('No pude copiar'));
  });
  $('#detail').querySelectorAll('.out-replace').forEach((btn) => btn.onclick = async () => {
    const box = btn.closest('.tool-out');
    const aid = box.dataset.out;
    const ta = $(`textarea.final[data-answer="${aid}"]`);
    ta.value = box.querySelector('.out-text').value;
    await api(`/api/answers/${aid}`, { method: 'PUT', body: { v_final: ta.value } });
    toast('Reemplazado y guardado');
  });
  // fija la traducción como v_final (lo que se envía); archiva el ES en v_prev (recuperable)
  $('#detail').querySelectorAll('.out-usefinal').forEach((btn) => btn.onclick = async () => {
    const box = btn.closest('.tool-out');
    const aid = box.dataset.out;
    const text = box.querySelector('.out-text').value;
    if (!confirm('Esto fija el inglés como la respuesta FINAL (lo que llena el worker y muestra el preview). Tu español queda guardado como versión anterior. ¿Seguir?')) return;
    await api(`/api/answers/${aid}/final`, { method: 'POST', body: { text } });
    toast('Traducción fijada como respuesta final');
    loadDetail(current);
  });
  const rw = $('#btn-rewrite'); if (rw) rw.onclick = () => runRewrite(current);
  $('#btn-deslop').onclick = async () => { toast('Corriendo detector GPT…'); try { await api(`/api/postings/${current}/deslop`, { method: 'POST' }); toast('Detector actualizado'); loadDetail(current); } catch (e) { toast('Error: ' + e.message); } };
  $('#btn-preview').onclick = () => showPreview(current);
  $('#btn-dry').onclick = () => runFill(current, 'dry');
  $('#btn-send').onclick = () => confirmSend(current);
  $('#btn-sent').onclick = () => markSent(current);
}

// marca la postulación como ENVIADA: la registra en el tracker (estado.html) y la saca de la cola
async function markSent(id) {
  if (!confirm('Marcar como ENVIADA: la saca de esta lista y la registra en el tracker (pipeline/estado.html). ¿Seguir?')) return;
  try {
    const r = await api(`/api/postings/${id}/sent`, { method: 'POST' });
    toast(r.tracker ? 'Marcada enviada y registrada en el tracker' : '⚠️ Marcada enviada, pero el tracker no se actualizó');
    if (current === id) { current = null; $('#detail').innerHTML = '<div class="empty">Elegí un posting de la izquierda.</div>'; }
    loadQueue();
  } catch (e) { toast('Error: ' + e.message); }
}

async function showPreview(id) {
  const pv = await api(`/api/postings/${id}/preview`);
  const fijos = Object.entries(pv.campos_fijos).map(([k, v]) => `<tr><td class="k">${esc(k)}</td><td>${esc(v)}</td></tr>`).join('');
  const ans = pv.respuestas.map((a) => `<div class="pv-ans"><h5>${esc(a.pregunta)} ${a.aprobado ? '✅' : '⚠️ sin aprobar'}</h5>${esc(a.texto)}</div>`).join('');
  openModal('Preview — exactamente lo que se enviaría', `
    <table class="pv-table">${fijos}</table>
    <h4>Respuestas</h4>${ans}
    ${pv.listo.ok ? '' : `<div class="warn">⚠️ No está listo para enviar: ${pv.listo.aprob}/${pv.listo.total} aprobadas, ${pv.listo.flagsPend} flags sin resolver.</div>`}`);
}

async function confirmSend(id) {
  const pv = await api(`/api/postings/${id}/preview`);
  const ans = pv.respuestas.map((a) => `<div class="pv-ans"><h5>${esc(a.pregunta)}</h5>${esc(a.texto)}</div>`).join('');
  openModal('Aprobar y enviar', `
    <div class="warn">Tu <b>Aprobar</b> es el OK explícito. El agente va a llenar el form en <b>${esc(pv.posting.ats)}</b> con lo de abajo.
    Si hay captcha, llena todo y <b>frena</b> para tu click final; si no hay, <b>envía</b>.</div>
    <table class="pv-table">${Object.entries(pv.campos_fijos).map(([k, v]) => `<tr><td class="k">${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
    ${ans}
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:8px">
      <button id="cancel-send" class="ghost">Cancelar</button>
      <button id="do-send" class="primary">Confirmar: aprobar y enviar</button>
    </div>`);
  $('#cancel-send').onclick = closeModal;
  $('#do-send').onclick = async () => { closeModal(); runFill(id, 'auto'); };
}

async function runRewrite(id) {
  const btn = $('#btn-rewrite');
  if (btn) { btn.disabled = true; btn.textContent = '✍️ Reescribiendo con Claude… (~1 min)'; }
  toast('Actualizando la cover con tus decisiones…');
  try {
    const r = await api(`/api/postings/${id}/rewrite`, { method: 'POST' });
    const oks = r.results.filter((x) => x.ok).length;
    const fails = r.results.filter((x) => !x.ok);
    await loadDetail(id);
    if (fails.length) toast(`Actualizada (${oks} ok, ${fails.length} con error: ${fails[0].error || ''})`);
    else toast(`Cover actualizada (${oks} respuesta/s). Revisá el v_final.`);
  } catch (e) {
    toast('Error: ' + e.message);
    if (btn) { btn.disabled = false; btn.textContent = '✍️ Actualizar cover letter'; }
  }
}

async function runFill(id, mode) {
  try {
    await api(`/api/postings/${id}/run`, { method: 'POST', body: { mode } });
    toast(mode === 'dry' ? 'Dry-run iniciado — el agente está llenando…' : 'Envío iniciado — seguí el estado…');
    startPolling(id);
  } catch (e) { toast('Error: ' + e.message); }
}

function startPolling(id) {
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    const p = await api(`/api/postings/${id}`);
    if (current === id) { const note = $('#ready-note'); if (note) note.textContent = 'estado: ' + p.estado + ' · último evento: ' + (p.events[0]?.type || '—'); }
    if (['enviado', 'lleno_frenado', 'error'].includes(p.estado)) {
      clearInterval(pollTimer);
      toast('Worker: ' + p.estado);
      loadDetail(id);
    }
  }, 2000);
}

function openModal(title, html) { $('#modal-title').textContent = title; $('#modal-body').innerHTML = html; $('#modal').classList.remove('hidden'); }
function closeModal() { $('#modal').classList.add('hidden'); }
$('#modal-close').onclick = closeModal;
$('#modal').onclick = (e) => { if (e.target.id === 'modal') closeModal(); };

loadQueue();
