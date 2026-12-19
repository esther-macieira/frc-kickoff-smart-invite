const fs = require('fs');

let JWT = null;
try { ({ JWT } = require('google-auth-library')); } catch { /* biblioteca não instalada */ }

const SHEET_ID = (process.env.GOOGLE_SHEET_ID || '').trim();
const ABA = (process.env.GOOGLE_SHEET_TAB || 'Convidados').trim();
const INTERVALO_MS = 2 * 60 * 1000; // sincronização completa a cada 2 min (rede de segurança)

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

const cred = lerCredenciais();

// A planilha é OBRIGATÓRIA: o servidor não liga se algo abaixo estiver faltando.
function problemas() {
  const p = [];
  if (!SHEET_ID) {
    p.push('GOOGLE_SHEET_ID: falta o ID da planilha (é o trecho do endereço entre /d/ e /edit).');
  }
  if (!cred || !cred.email || !cred.key) {
    p.push('Credenciais do Google: defina GOOGLE_CREDENTIALS_FILE (caminho do arquivo .json da conta de serviço) ' +
      'ou GOOGLE_SERVICE_ACCOUNT_EMAIL + GOOGLE_PRIVATE_KEY.');
  }
  if (!JWT) {
    p.push('Biblioteca do Google não instalada: rode "npm install google-auth-library".');
  }
  return p;
}

const ativa = problemas().length === 0;

const estado = { ultimaSync: null, erro: null };
const CABECALHO = [
  'Código', 'Nome', 'Nome no crachá', 'E-mail', 'Empresa/Instituição', 'Categoria',
  'Restrições alimentares', 'Acessibilidade', 'Status', 'Inscrito em', 'Atualizado em'
]; // colunas A a K
const COL_EMAIL = 'D'; // chave de busca: o e-mail é único

const dataBR = (iso) =>
  new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Bahia', dateStyle: 'short', timeStyle: 'short' });

const linha = (c) => [
  c.codigo, c.nome, c.nome_credencial || c.nome, c.email, c.organizacao, c.perfil,
  c.restricoes, c.acessibilidade, c.status, dataBR(c.criado_em), dataBR(c.atualizado_em)
];

let cliente = null;
async function token() {
  try {
    if (!cliente) {
      cliente = new JWT({ email: cred.email, key: cred.key, scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
    }
    return (await cliente.getAccessToken()).token;
  } catch (err) {
    throw new Error(`Não consegui entrar no Google com as credenciais. Confira o arquivo .json. (${String(err.message).slice(0, 150)})`);
  }
}

function explicar(status, corpo) {
  if (status === 403) {
    return `O Google recusou o acesso (403). Compartilhe a planilha, como Editor, com o e-mail ${cred.email} ` +
      'e confirme que a "Google Sheets API" está ativada no projeto do Google Cloud.';
  }
  if (status === 404) return 'Planilha não encontrada (404). Confira o GOOGLE_SHEET_ID.';
  if (status === 400 && /Unable to parse range/i.test(corpo)) {
    return `A planilha não tem uma aba chamada "${ABA}". Crie uma aba com esse nome exato (ou ajuste GOOGLE_SHEET_TAB).`;
  }
  return `Google Sheets respondeu ${status}: ${corpo.slice(0, 200)}`;
}

async function api(metodo, url, corpo) {
  const r = await fetch(url, {
    method: metodo,
    headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
    body: corpo ? JSON.stringify(corpo) : undefined
  });
  if (!r.ok) throw new Error(explicar(r.status, await r.text()));
  return r.json();
}

async function sincronizar(db) {
  const raiz = `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}`;
  const enc = (s) => encodeURIComponent(s);

  // 1) o cabeçalho é sempre reescrito, para ficar igual ao do sistema
  await api('PUT', `${raiz}/values/${enc(`'${ABA}'!A1:K1`)}?valueInputOption=RAW`, {
    majorDimension: 'ROWS', values: [CABECALHO]
  });

  // 2) descobre em que linha cada e-mail já está
  const lido = await api('GET', `${raiz}/values/${enc(`'${ABA}'!${COL_EMAIL}:${COL_EMAIL}`)}`);
  const col = (lido.values || []).map((r) => String(r[0] || '').trim().toLowerCase());
  const linhaDoEmail = new Map();
  col.forEach((email, i) => { if (i > 0 && email) linhaDoEmail.set(email, i + 1); });

  // 3) atualiza quem já está na planilha e acrescenta quem é novo
  const convidados = db.prepare('SELECT * FROM convidados ORDER BY criado_em ASC').all();
  const atualizar = [];
  const novos = [];
  for (const c of convidados) {
    const n = linhaDoEmail.get(c.email.toLowerCase());
    if (n) atualizar.push({ range: `'${ABA}'!A${n}:K${n}`, values: [linha(c)] });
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
// ====================================================================
// COLE ESTE BLOCO NO sheets.js, logo ANTES da linha "let timer = null, rodando = false..."
// Serve para hospedagem gratuita: quando o servidor reinicia e o disco é apagado,
// a lista de inscritos é recuperada a partir da planilha do Google.
// ====================================================================

// "19/12/2026 18:36" (horário da Bahia, como a planilha guarda) -> data ISO
function paraISO(textoBR) {
  const m = String(textoBR || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})\D+(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const [, d, mo, a, h, mi] = m;
  const ano = a.length === 2 ? `20${a}` : a;
  const dt = new Date(`${ano}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}T${h.padStart(2, '0')}:${mi}:00-03:00`);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

// Só age se o banco estiver VAZIO (ou seja, o disco foi apagado). Não altera nada se já houver dados.
async function restaurar(db) {
  if (!ativa) return 0;
  const { total } = db.prepare('SELECT COUNT(*) AS total FROM convidados').get();
  if (total > 0) return 0;

  const raiz = `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}`;
  const enc = (s) => encodeURIComponent(s);
  let ultimoErro = null;

  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    try {
      const lido = await api('GET', `${raiz}/values/${enc(`'${ABA}'!A2:K`)}`);
      const inserir = db.prepare(`
        INSERT OR IGNORE INTO convidados
          (codigo, nome, nome_credencial, email, organizacao, perfil, restricoes, acessibilidade,
           consentimento_em, status, criado_em, atualizado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const agora = new Date().toISOString();
      let n = 0;
      db.transaction(() => {
        for (const linhaPlanilha of lido.values || []) {
          const [codigo, nome, cracha, email, org, perfil, restr, acess, status, criado, atual] =
            Array.from({ length: 11 }, (_, i) => String(linhaPlanilha[i] ?? '').trim());
          if (!codigo || !nome || !email || !org || !perfil) continue;
          const criadoEm = paraISO(criado) || agora;
          n += inserir.run(
            codigo.toUpperCase(), nome, cracha === nome ? '' : cracha, email.toLowerCase(), org, perfil,
            restr, acess, criadoEm, status === 'Cancelado' ? 'Cancelado' : 'Confirmado',
            criadoEm, paraISO(atual) || criadoEm
          ).changes;
        }
      })();
      console.log(`[planilha] ${n} inscrição(ões) recuperada(s) da planilha.`);
      return n;
    } catch (err) {
      ultimoErro = err;
      await new Promise((r) => setTimeout(r, 2000 * tentativa));
    }
  }
  console.error('[planilha] Não consegui recuperar a lista da planilha:', ultimoErro && ultimoErro.message);
  return 0;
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

// Chamado a cada inscrição ou cancelamento: sincroniza em ~1,5 s (agrupa vários de uma vez).
function agendar(db) {
  if (!ativa) return;
  clearTimeout(timer);
  timer = setTimeout(() => executar(db), 1500);
}

// Chamado uma vez quando o servidor liga: sincroniza já e repete de tempos em tempos.
function iniciar(db) {
  if (!ativa) return;
  executar(db);
  setInterval(() => executar(db), INTERVALO_MS).unref();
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

module.exports = { agendarSincronizacao: agendar, iniciar, sincronizarAgora, status, problemas, restaurar };