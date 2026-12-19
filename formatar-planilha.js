const fs = require('fs');
const path = require('path');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* sem .env: usa o ambiente */ }

const SHEET_ID = (process.env.GOOGLE_SHEET_ID || '').trim();
const ABA = (process.env.GOOGLE_SHEET_TAB || 'Convidados').trim();
const TITULO = 'Kick-off Biocore · Convidados · Hydra FRC 9163';

// Cores (as mesmas da identidade do site)
const VERMELHO = '#B3121A';
const FAIXA = '#FBF1F1';
const BRANCO = '#FFFFFF';

const cor = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return { red: ((n >> 16) & 255) / 255, green: ((n >> 8) & 255) / 255, blue: (n & 255) / 255 };
};

function lerCredenciais() {
  try {
    if (process.env.GOOGLE_CREDENTIALS_FILE) {
      const arq = path.resolve(__dirname, process.env.GOOGLE_CREDENTIALS_FILE);
      const j = JSON.parse(fs.readFileSync(arq, 'utf8'));
      return { email: j.client_email, key: j.private_key };
    }
    if (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && process.env.GOOGLE_PRIVATE_KEY) {
      return {
        email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
        key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n')
      };
    }
  } catch (err) {
    throw new Error(`Não consegui ler o arquivo de credenciais do Google: ${err.message}`);
  }
  return null;
}

// Largura de cada coluna, escolhida pelo texto do cabeçalho (funciona mesmo se as colunas mudarem).
function largura(titulo) {
  const t = String(titulo).toLowerCase();
  if (t.includes('crachá') || t.includes('cracha')) return 170;
  if (t.includes('código') || t.includes('codigo')) return 110;
  if (t.includes('e-mail') || t.includes('email')) return 250;
  if (t.includes('empresa') || t.includes('institui')) return 210;
  if (t.includes('categoria')) return 170;
  if (t.includes('restri')) return 230;
  if (t.includes('acessib')) return 230;
  if (t.includes('status')) return 115;
  if (t.includes('acompanh')) return 130;
  if (t.includes('inscrito') || t.includes('atualizado')) return 150;
  if (t.includes('nome')) return 210;
  return 150;
}

function letraDaColuna(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

async function formatar(opcoes = {}) {
  let getToken = opcoes.getToken;
  const doFetch = opcoes.fetch || globalThis.fetch;

  if (!getToken) {
    if (!SHEET_ID) throw new Error('Falta o GOOGLE_SHEET_ID no arquivo .env.');
    const cred = lerCredenciais();
    if (!cred || !cred.email || !cred.key) {
      throw new Error('Faltam as credenciais do Google (confira o credenciais-google.json e o .env).');
    }
    let JWT;
    try { ({ JWT } = require('google-auth-library')); }
    catch { throw new Error('Rode antes: npm install google-auth-library'); }
    const cliente = new JWT({ email: cred.email, key: cred.key, scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
    getToken = async () => (await cliente.getAccessToken()).token;
  }

  const raiz = `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}`;

  async function chamar(metodo, url, corpo) {
    const r = await doFetch(url, {
      method: metodo,
      headers: { Authorization: `Bearer ${await getToken()}`, 'Content-Type': 'application/json' },
      body: corpo ? JSON.stringify(corpo) : undefined
    });
    if (!r.ok) throw new Error(`O Google respondeu ${r.status}: ${String(await r.text()).slice(0, 300)}`);
    return r.json();
  }

  // 1) descobre a aba e o que já existe nela (para poder refazer sem duplicar)
  const campos = 'sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)),bandedRanges(bandedRangeId),conditionalFormats)';
  const meta = await chamar('GET', `${raiz}?fields=${encodeURIComponent(campos)}`);
  const aba = (meta.sheets || []).find((s) => s.properties.title === ABA);
  if (!aba) throw new Error(`Não achei a aba "${ABA}" na planilha. Confira o nome (GOOGLE_SHEET_TAB).`);
  const sheetId = aba.properties.sheetId;
  const totalLinhas = aba.properties.gridProperties.rowCount;

  // 2) lê o cabeçalho para saber quantas colunas existem e o que cada uma é
  const lido = await chamar('GET', `${raiz}/values/${encodeURIComponent(`'${ABA}'!1:1`)}`);
  const cab = ((lido.values || [])[0] || []).map((c) => String(c));
  if (!cab.length) {
    throw new Error('A linha 1 da planilha está vazia. Ligue o servidor uma vez (node server.js): ele escreve o cabeçalho sozinho. Depois rode este script de novo.');
  }
  const colunas = cab.length;
  const intervalo = (l0, l1, c0 = 0, c1 = colunas) => ({
    sheetId, startRowIndex: l0, endRowIndex: l1, startColumnIndex: c0, endColumnIndex: c1
  });

  const pedidos = [];

  // 3) limpa o que o script fez antes
  for (const b of aba.bandedRanges || []) pedidos.push({ deleteBanding: { bandedRangeId: b.bandedRangeId } });
  const nRegras = (aba.conditionalFormats || []).length;
  for (let i = nRegras - 1; i >= 0; i--) pedidos.push({ deleteConditionalFormatRule: { sheetId, index: i } });

  // 4) título do arquivo, cor da aba e cabeçalho congelado (fica fixo ao rolar)
  pedidos.push({ updateSpreadsheetProperties: { properties: { title: TITULO }, fields: 'title' } });
  pedidos.push({
    updateSheetProperties: {
      properties: { sheetId, tabColor: cor(VERMELHO), gridProperties: { frozenRowCount: 1 } },
      fields: 'tabColor,gridProperties.frozenRowCount'
    }
  });

  // 5) corpo da tabela: texto alinhado ao meio e quebra de linha dentro da célula
  pedidos.push({
    repeatCell: {
      range: intervalo(1, totalLinhas),
      cell: { userEnteredFormat: { verticalAlignment: 'MIDDLE', wrapStrategy: 'WRAP', textFormat: { fontSize: 10 } } },
      fields: 'userEnteredFormat(verticalAlignment,wrapStrategy,textFormat)'
    }
  });

  // 6) cabeçalho vermelho, texto branco em negrito
  pedidos.push({
    repeatCell: {
      range: intervalo(0, 1),
      cell: {
        userEnteredFormat: {
          backgroundColor: cor(VERMELHO),
          textFormat: { foregroundColor: cor(BRANCO), bold: true, fontSize: 11 },
          horizontalAlignment: 'LEFT',
          verticalAlignment: 'MIDDLE',
          wrapStrategy: 'WRAP'
        }
      },
      fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,verticalAlignment,wrapStrategy)'
    }
  });
  pedidos.push({
    updateDimensionProperties: {
      range: { sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 },
      properties: { pixelSize: 40 },
      fields: 'pixelSize'
    }
  });

  // 7) linhas alternadas (branco e rosado bem claro)
  pedidos.push({
    addBanding: {
      bandedRange: {
        range: intervalo(0, totalLinhas),
        rowProperties: { headerColor: cor(VERMELHO), firstBandColor: cor(BRANCO), secondBandColor: cor(FAIXA) }
      }
    }
  });

  // 8) filtro nas setas do cabeçalho
  pedidos.push({ setBasicFilter: { filter: { range: intervalo(0, totalLinhas) } } });

  // 9) largura de cada coluna
  cab.forEach((titulo, i) => {
    pedidos.push({
      updateDimensionProperties: {
        range: { sheetId, dimension: 'COLUMNS', startIndex: i, endIndex: i + 1 },
        properties: { pixelSize: largura(titulo) },
        fields: 'pixelSize'
      }
    });
  });

  // 10) cores do status
  const iStatus = cab.findIndex((c) => c.toLowerCase().includes('status'));
  if (iStatus >= 0) {
    const letra = letraDaColuna(iStatus);
    const colStatus = intervalo(1, totalLinhas, iStatus, iStatus + 1);
    pedidos.push({
      repeatCell: {
        range: colStatus,
        cell: { userEnteredFormat: { horizontalAlignment: 'CENTER', textFormat: { bold: true, fontSize: 10 } } },
        fields: 'userEnteredFormat(horizontalAlignment,textFormat)'
      }
    });
    // Confirmado = verde
    pedidos.push({
      addConditionalFormatRule: {
        index: 0,
        rule: {
          ranges: [colStatus],
          booleanRule: {
            condition: { type: 'TEXT_EQ', values: [{ userEnteredValue: 'Confirmado' }] },
            format: { backgroundColor: cor('#D6F0E0'), textFormat: { foregroundColor: cor('#13633B'), bold: true } }
          }
        }
      }
    });
    // Cancelado = cinza, e a linha inteira fica apagada e riscada
    pedidos.push({
      addConditionalFormatRule: {
        index: 1,
        rule: {
          ranges: [intervalo(1, totalLinhas)],
          booleanRule: {
            condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: `=$${letra}2="Cancelado"` }] },
            format: { backgroundColor: cor('#EEEEEE'), textFormat: { foregroundColor: cor('#8A8A8A'), strikethrough: true } }
          }
        }
      }
    });
  }

  await chamar('POST', `${raiz}:batchUpdate`, { requests: pedidos });
  return { colunas, pedidos: pedidos.length, titulo: TITULO };
}

module.exports = { formatar };

if (require.main === module) {
  formatar()
    .then((r) => console.log(`Pronto! Planilha formatada (${r.colunas} colunas). Atualize a página da planilha (F5).`))
    .catch((err) => { console.error('\nNão deu certo:', err.message, '\n'); process.exit(1); });
}