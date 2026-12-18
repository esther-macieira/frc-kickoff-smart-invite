const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const nodemailer = require('nodemailer');
const XLSX = require('xlsx');
const sheets = require('./sheets');
const montarAdmin = require('./admin');

const PORT = process.env.PORT || 3000;
const SITE_URL = (process.env.SITE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'kickoff.db');
const MAX_VAGAS = Number(process.env.MAX_VAGAS) || 0; // 0 = sem limite
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SMTP_USER = process.env.SMTP_USER || '';
const SMTP_PASS = process.env.SMTP_PASS || '';

const PERFIS = ['Patrocinador', 'Engenheiro', 'Ex-membro (Mentor)'];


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
    acompanhantes INTEGER NOT NULL DEFAULT 0,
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
const qTotal = db.prepare(
  "SELECT COALESCE(SUM(1 + acompanhantes), 0) AS total FROM convidados WHERE status = 'Confirmado'"
);
const qInserir = db.prepare(`
  INSERT INTO convidados
    (codigo, nome, nome_credencial, email, organizacao, perfil, acompanhantes,
     restricoes, acessibilidade, consentimento_em, status, criado_em, atualizado_em)
  VALUES
    (@codigo, @nome, @nomeCredencial, @email, @organizacao, @perfil, @acompanhantes,
     @restricoes, @acessibilidade, @agora, 'Confirmado', @agora, @agora)
`);

const qReativar = db.prepare(`
  UPDATE convidados SET
    codigo = @codigo, nome = @nome, nome_credencial = @nomeCredencial,
    organizacao = @organizacao, perfil = @perfil, acompanhantes = @acompanhantes,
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
  const acompanhantes = Number.parseInt(body.acompanhantes ?? 0, 10);

  if (nome.length < 2) return { erro: 'Informe seu nome.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { erro: 'Informe um e-mail válido.' };
  if (!organizacao) return { erro: 'Informe sua empresa ou instituição.' };
  if (!PERFIS.includes(perfil)) return { erro: 'Escolha como você vem ao evento.' };
  if (!Number.isInteger(acompanhantes) || acompanhantes < 0 || acompanhantes > 10) {
    return { erro: 'O número de acompanhantes deve ficar entre 0 e 10.' };
  }
  if (!(body.consentimento === true || body.consentimento === 'true')) {
    return { erro: 'É preciso concordar com o uso dos dados para confirmar a presença.' };
  }

  return {
    dados: { nome, nomeCredencial, email, organizacao, perfil, acompanhantes, restricoes, acessibilidade }
  };
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Evita que o Excel execute fórmulas digitadas por convidados (=, +, -, @).
const seguroPlanilha = (v) => (typeof v === 'string' && /^[=+\-@]/.test(v) ? `'${v}` : v);

const transporte =
  SMTP_USER && SMTP_PASS
    ? nodemailer.createTransport({ service: 'gmail', auth: { user: SMTP_USER, pass: SMTP_PASS } })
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
app.use(express.static(path.join(__dirname, 'public')));

const tentativas = new Map();
setInterval(() => tentativas.clear(), 60 * 60 * 1000).unref();
app.use('/api/rsvp', (req, res, next) => {
  const agora = Date.now();
  const lista = (tentativas.get(req.ip) || []).filter((t) => agora - t < 10 * 60 * 1000);
  lista.push(agora);
  tentativas.set(req.ip, lista);
  if (lista.length > 30) {
    return res.status(429).json({ erro: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.' });
  }
  next();
});

app.post('/api/rsvp', async (req, res) => {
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
    if (total + 1 + d.acompanhantes > MAX_VAGAS) {
      return res.status(409).json({
        erro: 'As vagas estão esgotadas. Escreva para ae.frc.hydra@gmail.com para entrar em contato com a equipe.',
        esgotado: true
      });
    }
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
  res.json({ nome: item.nome, perfil: item.perfil, acompanhantes: item.acompanhantes, status: item.status });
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
  if (!ADMIN_PASSWORD) {
    return res.status(503).send('Exportação desativada: defina ADMIN_PASSWORD no .env.');
  }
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

app.get('/api/export.xlsx', exigirAdmin, (req, res) => {
  const linhas = db
    .prepare('SELECT * FROM convidados ORDER BY perfil, nome')
    .all()
    .map((c) => ({
      Código: c.codigo,
      Nome: seguroPlanilha(c.nome),
      'Nome na identificação': seguroPlanilha(c.nome_credencial || c.nome),
      'E-mail': seguroPlanilha(c.email),
      'Empresa/Instituição': seguroPlanilha(c.organizacao),
      Categoria: c.perfil,
      Acompanhantes: c.acompanhantes,
      'Restrições alimentares': seguroPlanilha(c.restricoes),
      Acessibilidade: seguroPlanilha(c.acessibilidade),
      Status: c.status,
      'Inscrito em': c.criado_em,
      'Atualizado em': c.atualizado_em
    }));
  const ws = XLSX.utils.json_to_sheet(linhas);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Convidados');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Disposition', 'attachment; filename="kickoff-convidados.xlsx"');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buffer);
});

montarAdmin(app, { db, exigirAdmin, maxVagas: MAX_VAGAS });

app.listen(PORT, () => console.log(`Rodando em ${SITE_URL}`));