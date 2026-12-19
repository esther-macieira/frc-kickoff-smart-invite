const path = require('path');
const fs = require('fs');

// Lê o arquivo .env (precisa do Node 20.12 ou mais novo). Se o servidor já recebe as
// variáveis de outro jeito (por exemplo, no painel da hospedagem), isto não muda nada.
try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* sem .env: usa o ambiente */ }

const express = require('express');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const nodemailer = require('nodemailer');
const sheets = require('./sheets');
const montarAdmin = require('./admin');

const PORT = process.env.PORT || 3000;
// Endereço FINAL do site (ex.: https://kickoff.exemplo.com.br). Aparece nos e-mails, no arquivo
// de calendário e na prévia do link no WhatsApp. Enquanto testa no seu computador, pode ficar assim.
const SITE_URL = (process.env.SITE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'kickoff.db');
const MAX_VAGAS = Number(process.env.MAX_VAGAS) || 0; // 0 = sem limite
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SMTP_USER = process.env.SMTP_USER || '';
const SMTP_PASS = process.env.SMTP_PASS || '';

const PERFIS = ['Patrocinador', 'Engenheiro', 'Ex-membro (Mentor)'];

// ---- Painel e planilha são OBRIGATÓRIOS: sem eles o servidor não liga ----
const pendencias = [];
if (ADMIN_PASSWORD.length < 8) {
  pendencias.push('ADMIN_PASSWORD: defina a senha do painel /admin (mínimo de 8 caracteres).');
}
if (pendencias.length) {
  console.error('\nO servidor NÃO foi iniciado. Falta configurar no arquivo .env:\n');
  pendencias.forEach((p) => console.error('  - ' + p));
  console.error('\nUse o arquivo .env.example como modelo.\n');
  process.exit(1);
}

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS convidados (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    codigo TEXT NOT NULL UNIQUE,
    nome TEXT NOT NULL,
    nome_credencial TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL UNIQUE,
    organizacao TEXT NOT NULL,
    perfil TEXT NOT NULL,
    restricoes TEXT NOT NULL DEFAULT '',
    acessibilidade TEXT NOT NULL DEFAULT '',
    consentimento_em TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'Confirmado',
    criado_em TEXT NOT NULL,
    atualizado_em TEXT NOT NULL
  )
`);

const qPorEmail = db.prepare('SELECT * FROM convidados WHERE email = ?');
const qPorCodigo = db.prepare('SELECT * FROM convidados WHERE codigo = ?');
const qTotal = db.prepare("SELECT COUNT(*) AS total FROM convidados WHERE status = 'Confirmado'");
const qInserir = db.prepare(`
  INSERT INTO convidados
    (codigo, nome, nome_credencial, email, organizacao, perfil,
     restricoes, acessibilidade, consentimento_em, status, criado_em, atualizado_em)
  VALUES
    (@codigo, @nome, @nomeCredencial, @email, @organizacao, @perfil,
     @restricoes, @acessibilidade, @agora, 'Confirmado', @agora, @agora)
`);

const qReativar = db.prepare(`
  UPDATE convidados SET
    codigo = @codigo, nome = @nome, nome_credencial = @nomeCredencial,
    organizacao = @organizacao, perfil = @perfil,
    restricoes = @restricoes, acessibilidade = @acessibilidade,
    consentimento_em = @agora, status = 'Confirmado', atualizado_em = @agora
  WHERE email = @email
`);
const qCancelar = db.prepare(
  "UPDATE convidados SET status = 'Cancelado', atualizado_em = ? WHERE codigo = ?"
);

const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sem 0/O, 1/I/L para evitar confusão

function gerarCodigo() {
  for (;;) {
    const bytes = crypto.randomBytes(8);
    let codigo = '';
    for (const b of bytes) codigo += ALFABETO[b % ALFABETO.length];
    if (!qPorCodigo.get(codigo)) return codigo;
  }
}

function limpar(valor, max) {
  return String(valor ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
}

function validar(body = {}) {
  const nome = limpar(body.nome, 100);
  const nomeCredencial = limpar(body.nomeCredencial, 60);
  const email = limpar(body.email, 254).toLowerCase();
  const organizacao = limpar(body.organizacao, 120);
  const perfil = limpar(body.perfil, 40);
  const restricoes = limpar(body.restricoes, 300);
  const acessibilidade = limpar(body.acessibilidade, 300);

  if (nome.length < 2) return { erro: 'Informe seu nome.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { erro: 'Informe um e-mail válido.' };
  if (!organizacao) return { erro: 'Informe sua empresa ou instituição.' };
  if (!PERFIS.includes(perfil)) return { erro: 'Escolha como você vem ao evento.' };
  if (!(body.consentimento === true || body.consentimento === 'true')) {
    return { erro: 'É preciso concordar com o uso dos dados para confirmar a presença.' };
  }

  return {
    dados: { nome, nomeCredencial, email, organizacao, perfil, restricoes, acessibilidade }
  };
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const transporte =
  SMTP_USER && SMTP_PASS
    ? nodemailer.createTransport({
        service: 'gmail',
        auth: { user: SMTP_USER, pass: SMTP_PASS },
        // Se o Gmail não responder, desiste em poucos segundos (o site mostra o código na tela).
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000
      })
    : null;

if (!transporte) {
  console.warn('[aviso] SMTP_USER/SMTP_PASS não definidos: e-mails de confirmação NÃO serão enviados.');
}

async function enviarConfirmacao(d, codigo) {
  if (!transporte) return false;
  const texto = [
    `Olá, ${d.nome}!`,
    '',
    'Sua presença no Kick-off Biocore está confirmada.',
    '',
    `Seu código de confirmação: ${codigo}`,
    '(guarde-o: é com ele que você retira a presença, se precisar)',
    '',
    'Quando: sábado, 9 de janeiro de 2027, das 13h às 17h30 (lançamento do desafio às 14h)',
    'Onde: Escola SESI Djalma Pessoa, Av. Orlando Gomes, 1737, Piatã, Salvador',
    'Estacionamento: o do SESI (não o do SENAI). Entrada pela portaria da escola.',
    '',
    `Adicionar ao calendário: ${SITE_URL}/kickoff-biocore.ics`,
    `Retirar presença: ${SITE_URL}/#gerenciar`,
    '',
    'Equipe Hydra FRC 9163',
    'ae.frc.hydra@gmail.com'
  ].join('\n');

  const html = `
    <div style="font-family:system-ui,Arial,sans-serif;max-width:520px;margin:auto;color:#222">
      <h2 style="color:#b3121a">Presença confirmada!</h2>
      <p>Olá, ${esc(d.nome)}! Sua presença no <strong>Kick-off Biocore</strong> está confirmada.</p>
      <p style="background:#f4eaea;border-radius:8px;padding:12px 16px">
        Seu código de confirmação:<br>
        <strong style="font-size:1.6rem;letter-spacing:.15em">${esc(codigo)}</strong><br>
        <small>Guarde-o: é com ele que você retira a presença, se precisar.</small>
      </p>
      <p><strong>Quando:</strong> sábado, 9 de janeiro de 2027, das 13h às 17h30<br>
         (lançamento do desafio às 14h)<br>
         <strong>Onde:</strong> Escola SESI Djalma Pessoa, Av. Orlando Gomes, 1737, Piatã, Salvador<br>
         <strong>Estacionamento:</strong> o do SESI (não o do SENAI). Entrada pela portaria da escola.</p>
      <p><a href="${SITE_URL}/kickoff-biocore.ics">Adicionar ao calendário</a> ·
         <a href="${SITE_URL}/#gerenciar">Retirar minha presença</a></p>
      <p style="color:#666">Equipe Hydra FRC 9163 · ae.frc.hydra@gmail.com</p>
    </div>`;

  await transporte.sendMail({
    from: `"Equipe Hydra FRC 9163" <${SMTP_USER}>`,
    to: d.email,
    replyTo: SMTP_USER,
    subject: `Presença confirmada — Kick-off Biocore (código ${codigo})`,
    text: texto,
    html,
    // Convite de calendário: o iPhone (Mail) e o Gmail mostram o botão "Adicionar ao calendário".
    icalEvent: { filename: 'kickoff-biocore.ics', method: 'PUBLISH', content: gerarICS() }
  });
  return true;
}

const app = express();
app.set('trust proxy', 1); // necessário em hospedagens que ficam atrás de proxy (Render, Railway...)
app.use(express.json({ limit: '20kb' }));

// Página inicial: troca %SITE_URL% pelo endereço do site (usado na prévia do link no WhatsApp etc.).
function paginaInicial(req, res) {
  const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8')
    .replaceAll('%SITE_URL%', SITE_URL);
  res.type('html').send(html);
}
app.get(['/', '/index.html'], paginaInicial);
app.use(express.static(path.join(__dirname, 'public')));

// Consultar/cancelar por código: limite contra quem tenta adivinhar códigos.
const tentativas = new Map();
setInterval(() => tentativas.clear(), 60 * 60 * 1000).unref();
app.use('/api/rsvp', (req, res, next) => {
  if (req.method === 'POST') return next(); // inscrições têm o limite próprio, abaixo
  const agora = Date.now();
  const lista = (tentativas.get(req.ip) || []).filter((t) => agora - t < 10 * 60 * 1000);
  lista.push(agora);
  tentativas.set(req.ip, lista);
  if (lista.length > 30) {
    return res.status(429).json({ erro: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.' });
  }
  next();
});

// Inscrições novas: no máximo 10 por hora por endereço (protege o Gmail da equipe contra abuso).
const inscricoesPorIp = new Map();
setInterval(() => inscricoesPorIp.clear(), 60 * 60 * 1000).unref();
function podeInscrever(ip) {
  const agora = Date.now();
  const lista = (inscricoesPorIp.get(ip) || []).filter((t) => agora - t < 60 * 60 * 1000);
  if (lista.length >= 10) { inscricoesPorIp.set(ip, lista); return false; }
  lista.push(agora);
  inscricoesPorIp.set(ip, lista);
  return true;
}

app.post('/api/rsvp', async (req, res) => {
  // Campo escondido que só robôs preenchem: finge que deu certo, sem salvar nem enviar e-mail.
  if (req.body && req.body.nm_ctl_7) {
    return res.status(201).json({ codigo: 'AAAAAAAA', nome: 'Convidado', status: 'Confirmado', emailEnviado: true });
  }

  const v = validar(req.body);
  if (v.erro) return res.status(400).json({ erro: v.erro });
  const d = v.dados;

  const existente = qPorEmail.get(d.email);
  if (existente && existente.status === 'Confirmado') {
    return res.status(409).json({
      erro: 'Já existe uma inscrição confirmada com esses dados.',
      jaInscrito: true
    });
  }

  if (MAX_VAGAS) {
    const { total } = qTotal.get();
    if (total + 1 > MAX_VAGAS) {
      return res.status(409).json({
        erro: 'As vagas estão esgotadas. Escreva para ae.frc.hydra@gmail.com para entrar em contato com a equipe.',
        esgotado: true
      });
    }
  }

  if (!podeInscrever(req.ip)) {
    return res.status(429).json({
      erro: 'Muitas inscrições deste endereço. Tente de novo mais tarde ou escreva para ae.frc.hydra@gmail.com.'
    });
  }

  const codigo = gerarCodigo();
  const registro = { ...d, codigo, agora: new Date().toISOString() };
  if (existente) qReativar.run(registro);
  else qInserir.run(registro);

  sheets.agendarSincronizacao(db);

  let emailEnviado = false;
  try {
    emailEnviado = await enviarConfirmacao(d, codigo);
  } catch (err) {
    console.error('Falha ao enviar e-mail:', err.message);
  }

  res.status(201).json({ codigo, nome: d.nome, status: 'Confirmado', emailEnviado });
});

app.get('/api/rsvp/:codigo', (req, res) => {
  const item = qPorCodigo.get(String(req.params.codigo).trim().toUpperCase());
  if (!item) return res.status(404).json({ erro: 'Código não encontrado.' });
  res.json({ nome: item.nome, perfil: item.perfil, status: item.status });
});

app.patch('/api/rsvp/:codigo/cancelar', (req, res) => {
  const codigo = String(req.params.codigo).trim().toUpperCase();
  const item = qPorCodigo.get(codigo);
  if (!item) return res.status(404).json({ erro: 'Código não encontrado. Confira se digitou igual ao e-mail.' });
  if (item.status !== 'Cancelado') qCancelar.run(new Date().toISOString(), codigo);
  sheets.agendarSincronizacao(db);
  res.json({ status: 'Cancelado' });
});


function gerarICS() {
  const agora = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
  const linhas = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Equipe Hydra FRC 9163//Kickoff Biocore//PT-BR',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    'UID:kickoff-biocore-20270109@hydra9163',
    `DTSTAMP:${agora}`,
    'DTSTART:20270109T160000Z',
    'DTEND:20270109T203000Z',
    'SUMMARY:Kick-off Biocore • Equipe Hydra FRC 9163',
    'LOCATION:Escola SESI Djalma Pessoa\\, Avenida Orlando Gomes\\, 1737\\, Piatã\\, Salvador\\, BA',
    'DESCRIPTION:Recepção a partir das 13h. Lançamento do desafio Biocore às 14h. ' +
      'Encerramento às 17h30.\\nTraje casual.\\nEstacionamento no SESI (não é o do SENAI)\\; ' +
      'entrada pela portaria da escola.\\nDúvidas: ae.frc.hydra@gmail.com',
    `URL:${SITE_URL}`,
    'BEGIN:VALARM',
    'TRIGGER:-P1D',
    'ACTION:DISPLAY',
    'DESCRIPTION:Amanhã: Kick-off Biocore (recepção às 13h)',
    'END:VALARM',
    'BEGIN:VALARM',
    'TRIGGER:-PT2H',
    'ACTION:DISPLAY',
    'DESCRIPTION:Kick-off Biocore hoje: recepção às 13h',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR'
  ];
  return linhas.join('\r\n') + '\r\n';
}

app.get('/kickoff-biocore.ics', (req, res) => {
  res.set('Content-Type', 'text/calendar; charset=utf-8');
  res.set('Content-Disposition', 'inline; filename="kickoff-biocore.ics"');
  res.send(gerarICS());
});

function exigirAdmin(req, res, next) {
  const [tipo, b64] = (req.headers.authorization || '').split(' ');
  if (tipo === 'Basic' && b64) {
    const senha = Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':');
    const a = crypto.createHash('sha256').update(senha).digest();
    const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
    if (crypto.timingSafeEqual(a, b)) return next();
  }
  res.set('WWW-Authenticate', 'Basic realm="Hydra FRC 9163"');
  res.status(401).send('Acesso restrito.');
}

montarAdmin(app, { db, exigirAdmin, maxVagas: MAX_VAGAS });

// Rota simples para o UptimeRobot "cutucar" o site e impedir que a hospedagem gratuita durma.
app.get('/health', (req, res) => res.type('text').send('ok'));

// Liga o servidor. Antes, se o banco estiver vazio (hospedagem gratuita apaga o disco ao reiniciar),
// recupera a lista de inscritos a partir da planilha do Google.
(async () => {
  await sheets.restaurar(db);

  app.listen(PORT, () => {
    console.log(`Rodando em ${SITE_URL}`);
    if (process.env.NODE_ENV === 'production' && /localhost|127\.0\.0\.1/.test(SITE_URL)) {
      console.warn('[aviso] SITE_URL ainda aponta para localhost: os links dos e-mails vão sair errados. Defina o endereço final do site.');
    }
  });

  sheets.iniciar(db); // sincroniza com a planilha ao ligar e repete a cada 2 minutos
})();