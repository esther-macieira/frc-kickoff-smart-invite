const fs = require('fs');

let JWT = null;
try { ({ JWT } = require('google-auth-library')); } catch { /* biblioteca não instalada */ }

const SHEET_ID = process.env.GOOGLE_SHEET_ID || '';
const ABA = process.env.GOOGLE_SHEET_TAB || 'Convidados';

function lerCredenciais() {
  try {
    if (process.env.GOOGLE_CREDENTIALS_FILE) {
      const j = JSON.parse(fs.readFileSync(process.env.GOOGLE_CREDENTIALS_FILE, 'utf8'));
      return { email: j.client_email, key: j.private_key };
    }
    if (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && process.env.GOOGLE_PRIVATE_KEY) {
      return {
        email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
        key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n')
      };
    }
  } catch (err) {
    console.error('[planilha] Não consegui ler as credenciais do Google:', err.message);
  }
  return null;
}

const cred = SHEET_ID ? lerCredenciais() : null;
const ativa = Boolean(JWT && SHEET_ID && cred);

if (SHEET_ID && !JWT) console.warn('[planilha] Rode "npm install google-auth-library" para ligar a planilha.');
if (ativa) console.log(`[planilha] Google Sheets ligado (aba "${ABA}").`);
else console.log('[planilha] Google Sheets desligado (opcional). O painel /admin funciona normalmente.');

const estado = { ultimaSync: null, erro: null };
const CABECALHO = [
  'Código', 'Nome', 'Nome no crachá', 'E-mail', 'Empresa/Instituição', 'Categoria',
  'Acompanhantes', 'Restrições alimentares', 'Acessibilidade', 'Status', 'Inscrito em', 'Atualizado em'
];
const COL_EMAIL = 'D'; // chave de busca: o e-mail é único

const dataBR = (iso) =>
  new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Bahia', dateStyle: 'short', timeStyle: 'short' });

const linha = (c) => [
  c.codigo, c.nome, c.nome_credencial || c.nome, c.email, c.organizacao, c.perfil,
  c.acompanhantes, c.restricoes, c.acessibilidade, c.status, dataBR(c.criado_em), dataBR(c.atualizado_em)
];

let cliente = null;
async function token() {
  if (!cliente) {
    cliente = new JWT({ email: cred.email, key: cred.key, scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  }
  return (await cliente.getAccessToken()).token;
}

async function api(metodo, url, corpo) {
  const r = await fetch(url, {
    method: metodo,
    headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
    body: corpo ? JSON.stringify(corpo) : undefined
  });
  if (!r.ok) throw new Error(`Google Sheets respondeu ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

async function sincronizar(db) {
  const raiz = `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}`;
  const enc = (s) => encodeURIComponent(s);

  const lido = await api('GET', `${raiz}/values/${enc(`'${ABA}'!${COL_EMAIL}:${COL_EMAIL}`)}`);
  const col = (lido.values || []).map((r) => String(r[0] || '').trim().toLowerCase());

  if (col[0] !== 'e-mail') {
    await api('PUT', `${raiz}/values/${enc(`'${ABA}'!A1:L1`)}?valueInputOption=RAW`, {
      majorDimension: 'ROWS', values: [CABECALHO]
    });
    if (col.length === 0) col.push('e-mail');
  }

  const linhaDoEmail = new Map();
  col.forEach((email, i) => { if (i > 0 && email) linhaDoEmail.set(email, i + 1); });

  const convidados = db.prepare('SELECT * FROM convidados ORDER BY criado_em ASC').all();
  const atualizar = [];
  const novos = [];
  for (const c of convidados) {
    const n = linhaDoEmail.get(c.email.toLowerCase());
    if (n) atualizar.push({ range: `'${ABA}'!A${n}:L${n}`, values: [linha(c)] });
    else novos.push(linha(c));
  }

  if (atualizar.length) {
    await api('POST', `${raiz}/values:batchUpdate`, { valueInputOption: 'RAW', data: atualizar });
  }
  if (novos.length) {
    await api('POST', `${raiz}/values/${enc(`'${ABA}'!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
      majorDimension: 'ROWS', values: novos
    });
  }
}

let timer = null, rodando = false, pendente = false;

async function executar(db) {
  if (rodando) { pendente = true; return; }
  rodando = true;
  try {
    await sincronizar(db);
    estado.ultimaSync = new Date().toISOString();
    estado.erro = null;
  } catch (err) {
    estado.erro = err.message;
    console.error('[planilha]', err.message);
  } finally {
    rodando = false;
    if (pendente) { pendente = false; agendar(db); }
  }
}

function agendar(db) {
  if (!ativa) return;
  clearTimeout(timer);
  timer = setTimeout(() => executar(db), 1500);
}

async function sincronizarAgora(db) {
  if (!ativa) return status();
  clearTimeout(timer);
  await executar(db);
  return status();
}

function status() {
  return {
    ativa,
    url: ativa ? `https://docs.google.com/spreadsheets/d/${SHEET_ID}` : null,
    ultimaSync: estado.ultimaSync,
    erro: estado.erro
  };
}

module.exports = { agendarSincronizacao: agendar, sincronizarAgora, status };
