const path = require('path');
const sheets = require('./sheets');

const JANELA = 15 * 60 * 1000;
const MAX_FALHAS = 10;
const falhas = new Map();
setInterval(() => falhas.clear(), 60 * 60 * 1000).unref();

const seguroPlanilha = (v) => (typeof v === 'string' && /^[=+\-@]/.test(v) ? `'${v}` : v);

module.exports = function montarAdmin(app, { db, exigirAdmin, maxVagas = 0 }) {
  // Senha com bloqueio contra tentativa e erro (10 erros em 15 min bloqueiam o IP).
  function protegido(req, res, next) {
    const agora = Date.now();
    const recentes = (falhas.get(req.ip) || []).filter((t) => agora - t < JANELA);
    falhas.set(req.ip, recentes);
    if (recentes.length >= MAX_FALHAS) {
      return res.status(429).send('Muitas tentativas. Aguarde alguns minutos.');
    }
    res.on('finish', () => {
      if (res.statusCode === 401 && req.headers.authorization) {
        const l = falhas.get(req.ip) || [];
        l.push(Date.now());
        falhas.set(req.ip, l);
      }
    });
    exigirAdmin(req, res, next);
  }

  const privado = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    next();
  };

  const todos = () => db.prepare('SELECT * FROM convidados ORDER BY criado_em DESC').all();

  function totais(linhas) {
    const conf = linhas.filter((c) => c.status === 'Confirmado');
    const acomp = conf.reduce((s, c) => s + c.acompanhantes, 0);
    const porPerfil = {};
    for (const c of conf) {
      const p = (porPerfil[c.perfil] ||= { confirmados: 0, pessoas: 0 });
      p.confirmados += 1;
      p.pessoas += 1 + c.acompanhantes;
    }
    return {
      confirmados: conf.length,
      cancelados: linhas.length - conf.length,
      acompanhantes: acomp,
      pessoas: conf.length + acomp,
      vagas: maxVagas,
      comRestricao: conf.filter((c) => c.restricoes).length,
      comAcessibilidade: conf.filter((c) => c.acessibilidade).length,
      porPerfil
    };
  }

  app.get('/admin', privado, protegido, (req, res) => {
    res.sendFile(path.join(__dirname, 'admin', 'admin.html'));
  });

  app.get('/api/admin/convidados', privado, protegido, (req, res) => {
    const linhas = todos();
    res.json({
      geradoEm: new Date().toISOString(),
      totais: totais(linhas),
      planilha: sheets.status(),
      convidados: linhas.map((c) => ({
        codigo: c.codigo,
        nome: c.nome,
        nomeCredencial: c.nome_credencial,
        email: c.email,
        organizacao: c.organizacao,
        perfil: c.perfil,
        acompanhantes: c.acompanhantes,
        restricoes: c.restricoes,
        acessibilidade: c.acessibilidade,
        status: c.status,
        criadoEm: c.criado_em,
        atualizadoEm: c.atualizado_em
      }))
    });
  });

  app.post('/api/admin/sincronizar', privado, protegido, async (req, res) => {
    res.json(await sheets.sincronizarAgora(db));
  });

  app.get('/api/admin/export.csv', privado, protegido, (req, res) => {
    const cab = ['Código', 'Nome', 'Nome no crachá', 'E-mail', 'Empresa/Instituição', 'Categoria',
      'Acompanhantes', 'Restrições alimentares', 'Acessibilidade', 'Status', 'Inscrito em', 'Atualizado em'];
    const cel = (v) => `"${String(seguroPlanilha(v ?? '')).replace(/"/g, '""')}"`;
    const corpo = todos().map((c) => [
      c.codigo, c.nome, c.nome_credencial || c.nome, c.email, c.organizacao, c.perfil,
      c.acompanhantes, c.restricoes, c.acessibilidade, c.status, c.criado_em, c.atualizado_em
    ].map(cel).join(';'));
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="kickoff-convidados.csv"');
    res.send('\ufeff' + [cab.map(cel).join(';'), ...corpo].join('\r\n'));
  });

  return { protegido };
};
