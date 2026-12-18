const $ = (id) => document.getElementById(id);

const rsvpForm = $('rsvp-form');
const manageForm = $('manage-form');
const statusMsg = $('status-msg');
const manageMsg = $('manage-msg');
const dupMsg = $('dup-msg');
const doneBox = $('rsvp-done');
const submitBtn = $('rsvp-submit');

const CHAVE = 'hydra9163:codigo';

function lembrar(codigo) { try { localStorage.setItem(CHAVE, codigo); } catch {} }
function lerCodigo() { try { return localStorage.getItem(CHAVE); } catch { return null; } }
function esquecer() { try { localStorage.removeItem(CHAVE); } catch {} }

function mensagem(el, texto, tipo) {
  el.textContent = texto;
  el.className = texto ? `msg msg--${tipo}` : '';
}

function mostrarConfirmado(codigo, nome) {
  $('done-code').textContent = codigo;
  $('done-name').textContent = nome ? `, ${nome.split(' ')[0]}` : '';
  rsvpForm.hidden = true;
  dupMsg.hidden = true;
  mensagem(statusMsg, '', 'ok');
  doneBox.hidden = false;
}

function mostrarFormulario() {
  doneBox.hidden = true;
  rsvpForm.hidden = false;
}

async function chamar(url, opcoes) {
  try {
    const res = await fetch(url, opcoes);
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, json };
  } catch {
    return { ok: false, status: 0, json: { erro: 'Sem conexão com o servidor. Tente novamente em instantes.' } };
  }
}

async function cancelar(codigo) {
  return chamar(`/api/rsvp/${encodeURIComponent(codigo.trim().toUpperCase())}/cancelar`, { method: 'PATCH' });
}

(async function verificarInscricaoSalva() {
  const codigo = lerCodigo();
  if (!codigo) return;
  const r = await chamar(`/api/rsvp/${encodeURIComponent(codigo)}`);
  if (r.ok && r.json.status === 'Confirmado') {
    mostrarConfirmado(codigo, r.json.nome);
  } else if (r.status === 404 || (r.ok && r.json.status === 'Cancelado')) {
    esquecer();
  }
})();

rsvpForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  dupMsg.hidden = true;
  mensagem(statusMsg, 'Enviando...', 'info');
  submitBtn.disabled = true;

  const dados = Object.fromEntries(new FormData(rsvpForm).entries());
  dados.consentimento = rsvpForm.elements.consentimento.checked;

  const r = await chamar('/api/rsvp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(dados)
  });

  submitBtn.disabled = false;

  if (r.ok) {
    lembrar(r.json.codigo);
    rsvpForm.reset();
    mostrarConfirmado(r.json.codigo, r.json.nome);
    if (!r.json.emailEnviado) {
      mensagem(statusMsg, 'Não conseguimos enviar o e-mail agora. Anote o código acima: você vai precisar dele para retirar a presença.', 'warn');
    }
    return;
  }

  if (r.json.jaInscrito) {
    mensagem(statusMsg, '', 'ok');
    dupMsg.hidden = false;
    return;
  }

  mensagem(statusMsg, r.json.erro || 'Não foi possível confirmar agora. Tente novamente.', 'err');
});

$('btn-retirar').addEventListener('click', async () => {
  const codigo = lerCodigo();
  if (!codigo) return;
  if (!confirm('Tem certeza de que deseja retirar sua presença?')) return;
  const r = await cancelar(codigo);
  if (r.ok) {
    esquecer();
    mostrarFormulario();
    mensagem(statusMsg, 'Presença retirada. Se mudar de ideia, é só se inscrever de novo.', 'ok');
  } else {
    alert(r.json.erro || 'Não foi possível retirar agora. Tente novamente.');
  }
});

manageForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const { codigo } = Object.fromEntries(new FormData(manageForm).entries());
  mensagem(manageMsg, 'Enviando...', 'info');

  const r = await cancelar(codigo);
  if (!r.ok) {
    mensagem(manageMsg, r.json.erro || 'Não foi possível retirar agora.', 'err');
    return;
  }

  manageForm.reset();
  mensagem(manageMsg, 'Presença retirada com sucesso. Obrigado por avisar!', 'ok');

  if (lerCodigo() && lerCodigo().toUpperCase() === codigo.trim().toUpperCase()) {
    esquecer();
    mostrarFormulario();
  }
});

(function montarFaixa() {
  const faixa = document.querySelector('.sponsors .marquee');
  const track = faixa && faixa.querySelector('.marquee__track');
  if (!track) return;

  const originais = Array.from(track.children).map((li) => li.cloneNode(true));
  const reduzir = window.matchMedia('(prefers-reduced-motion: reduce)');
  const VELOCIDADE = 55; // pixels por segundo

  function montar() {
    track.replaceChildren(...originais.map((li) => li.cloneNode(true)));
    faixa.classList.remove('is-ready');
    if (reduzir.matches) return; // sem animação: mostra a lista uma vez, rolável

    const gap = parseFloat(getComputedStyle(track).columnGap) || 16;
    const larguraGrupo = track.scrollWidth + gap;
    const repeticoes = Math.max(1, Math.ceil((window.innerWidth * 1.2) / larguraGrupo));

    const metade = [];
    for (let i = 0; i < repeticoes; i++) originais.forEach((li) => metade.push(li.cloneNode(true)));
    const copia = metade.map((li) => {
      const c = li.cloneNode(true);
      c.setAttribute('aria-hidden', 'true');
      c.querySelector('img')?.setAttribute('alt', '');
      return c;
    });
    track.replaceChildren(...metade, ...copia);

    const duracao = (larguraGrupo * repeticoes) / VELOCIDADE;
    track.style.setProperty('--dur', `${duracao.toFixed(1)}s`);
    faixa.classList.add('is-ready');
  }

  const rodar = () => requestAnimationFrame(montar);
  if (document.readyState === 'complete') rodar();
  else window.addEventListener('load', rodar);

  let timer;
  window.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(montar, 250); });
})();

(function quemSomos() {
  const reduzir = window.matchMedia('(prefers-reduced-motion: reduce)');

  // Números: contam de 0 até o valor quando aparecem na tela
  const numeros = document.querySelectorAll('.stat__num[data-count]');
  function contar(el) {
    const alvo = Number(el.dataset.count);
    const semSeparador = el.dataset.sep === '';
    const fmt = (n) => (semSeparador ? String(n) : n.toLocaleString('pt-BR'));
    if (reduzir.matches) { el.textContent = fmt(alvo); return; }
    const dur = 1400, ini = performance.now();
    (function passo(t) {
      const p = Math.min((t - ini) / dur, 1);
      el.textContent = fmt(Math.round(alvo * (1 - Math.pow(1 - p, 3))));
      if (p < 1) requestAnimationFrame(passo);
    })(ini);
  }
  if ('IntersectionObserver' in window) {
    const obs = new IntersectionObserver((itens) => {
      itens.forEach((i) => { if (i.isIntersecting) { contar(i.target); obs.unobserve(i.target); } });
    }, { threshold: 0.6 });
    numeros.forEach((n) => obs.observe(n));
  } else numeros.forEach(contar);

  const root = document.querySelector('.showcase');
  if (!root) return;
  const stage = root.querySelector('.showcase__stage');
  const slides = Array.from(root.querySelectorAll('.showcase__slide'));
  const legenda = root.querySelector('.showcase__caption');
  const dotsBox = root.querySelector('.showcase__dots');
  const TEMPO = 6000;
  let atual = 0, timer = null, visivel = false, pausado = false;

  root.style.setProperty('--tempo', `${TEMPO / 1000}s`);

  const dots = slides.map((_, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('role', 'tab');
    b.setAttribute('aria-label', `Foto ${i + 1} de ${slides.length}`);
    b.addEventListener('click', () => { ir(i); reiniciar(); });
    dotsBox.appendChild(b);
    return b;
  });

  function ir(i) {
    atual = (i + slides.length) % slides.length;
    slides.forEach((s, k) => s.classList.toggle('is-active', k === atual));
    dots.forEach((d, k) => d.setAttribute('aria-selected', k === atual ? 'true' : 'false'));
    const img = slides[atual].querySelector('img');
    if (img && img.loading === 'lazy') img.loading = 'eager';
    const prox = slides[(atual + 1) % slides.length].querySelector('img');
    if (prox) prox.loading = 'eager';
    legenda.classList.add('is-changing');
    setTimeout(() => { legenda.textContent = slides[atual].dataset.caption || ''; legenda.classList.remove('is-changing'); }, 250);
    // reinicia a barra de progresso
    root.classList.remove('is-playing'); void root.offsetWidth;
    if (timer) root.classList.add('is-playing');
  }

  function parar() { clearInterval(timer); timer = null; root.classList.remove('is-playing'); }
  function iniciar() {
    if (reduzir.matches || pausado || !visivel || timer) return;
    timer = setInterval(() => ir(atual + 1), TEMPO);
    root.classList.add('is-playing');
  }
  function reiniciar() { parar(); iniciar(); }

  root.querySelector('.showcase__nav--prev').addEventListener('click', () => { ir(atual - 1); reiniciar(); });
  root.querySelector('.showcase__nav--next').addEventListener('click', () => { ir(atual + 1); reiniciar(); });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { ir(atual - 1); reiniciar(); }
    if (e.key === 'ArrowRight') { ir(atual + 1); reiniciar(); }
  });

  // pausa com o mouse em cima ou dedo na foto
  stage.addEventListener('mouseenter', () => { pausado = true; parar(); });
  stage.addEventListener('mouseleave', () => { pausado = false; iniciar(); });

  // deslizar o dedo
  let x0 = null;
  stage.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  stage.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (Math.abs(dx) > 40) { ir(atual + (dx < 0 ? 1 : -1)); reiniciar(); }
  });

  if ('IntersectionObserver' in window) {
    new IntersectionObserver((itens) => {
      visivel = itens[0].isIntersecting;
      visivel ? iniciar() : parar();
    }, { threshold: 0.35 }).observe(root);
  } else { visivel = true; iniciar(); }
  document.addEventListener('visibilitychange', () => (document.hidden ? parar() : iniciar()));

  ir(0);
})();

