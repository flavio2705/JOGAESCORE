'use strict';
/* JogaêScore — conta do usuário + Premium (estrutura pronta pra publicação).
   Decisão do Flávio (2027-01-01): cadastro ganha Premium por 1 semana grátis
   pra teste; Premium custa R$ 5,99/mês, valor único.
   Amarras contra criar conta nova toda hora pra renovar o teste:
   - teste de 7 dias UMA vez por e-mail verificado (e-mail normalizado:
     sem "+apelido" e, no Gmail, sem pontos — ana+1@gmail = a.n.a@gmail);
   - teste UMA vez por aparelho/dispositivo (deviceId gerado no aparelho);
   - registro de quando o teste foi usado (conta + registros de e-mail/aparelho),
     que fica mesmo se a conta for apagada;
   - limite de cadastros por aparelho/IP em janela curta (anti-robô básico).
   Conta real + pagamento Pix (Mercado Pago) entram na publicação: aqui a
   persistência é local (contas.json fora da Vercel / memória nela) atrás de
   uma interface simples, pra trocar por Neon/Postgres sem mexer nas rotas.
   Senha e tokens só guardados com hash (scrypt / sha256). */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PRECO_PREMIUM = 5.99;            // R$/mês, valor único
const TESTE_DIAS = 7;                  // 1 semana grátis no cadastro
const DIA = 24 * 60 * 60 * 1000;

/* ---------------- persistência (trocar por Neon na publicação) ---------------- */
const ARQUIVO = path.join(__dirname, 'contas.json');
let db = { contas: {}, sessoes: {}, testePorEmail: {}, testePorAparelho: {}, feedbacks: [] };
if (!process.env.VERCEL) {
  try { db = Object.assign(db, JSON.parse(fs.readFileSync(ARQUIVO, 'utf8'))); } catch (e) { /* começa vazio */ }
}
/* Produção: Postgres (Neon) via POSTGRES_URL/DATABASE_URL — o estado das
   contas fica numa linha JSONB. Sem banco, arquivo local (teste). */
const DATABASE_URL = process.env.POSTGRES_URL || process.env.DATABASE_URL || '';
let pool = null, carregado = null;
function getPool() {
  if (!pool) { const { Pool } = require('pg');
    pool = new Pool({ connectionString: DATABASE_URL,
      ssl: /localhost|127\.0\.0\.1/.test(DATABASE_URL) ? false : { rejectUnauthorized: false }, max: 3 }); }
  return pool;
}
function pronto() {           // chamar (await) antes de qualquer operação de conta
  if (!DATABASE_URL) return Promise.resolve(false);
  if (!carregado) carregado = (async () => {
    const p = getPool();
    await p.query(`CREATE TABLE IF NOT EXISTS jogaescore_estado (
      id TEXT PRIMARY KEY, dados JSONB NOT NULL, atualizado TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const r = await p.query("SELECT dados FROM jogaescore_estado WHERE id='contas'");
    if (r.rows[0]) db = Object.assign(db, r.rows[0].dados);
    return true;
  })().catch(e => { carregado = null; throw e; });
  return carregado;
}
let salvando = Promise.resolve();
function salvar() {
  if (DATABASE_URL) {
    const copia = JSON.stringify(db);
    salvando = salvando.then(() => getPool().query(
      `INSERT INTO jogaescore_estado (id, dados, atualizado) VALUES ('contas', $1::jsonb, now())
       ON CONFLICT (id) DO UPDATE SET dados = EXCLUDED.dados, atualizado = now()`, [copia])
    ).catch(() => { /* tenta de novo na próxima escrita */ });
    return salvando;
  }
  if (process.env.VERCEL) return Promise.resolve();
  try { fs.writeFileSync(ARQUIVO, JSON.stringify(db)); } catch (e) { /* simulação local */ }
  return Promise.resolve();
}
const temBanco = () => !!DATABASE_URL;

/* ---------------- utilidades ---------------- */
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
function normalizarEmail(email) {
  let [local, dominio] = String(email || '').trim().toLowerCase().split('@');
  if (!local || !dominio) return '';
  local = local.split('+')[0];                       // tira "+apelido"
  if (dominio === 'gmail.com' || dominio === 'googlemail.com') {
    local = local.replace(/\./g, ''); dominio = 'gmail.com'; // pontos não contam no Gmail
  }
  return local + '@' + dominio;
}
const emailValido = e => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(e || '').trim());
function hashSenha(senha) {
  const sal = crypto.randomBytes(16).toString('hex');
  return sal + ':' + crypto.scryptSync(String(senha), sal, 64).toString('hex');
}
function senhaConfere(senha, guardado) {
  const [sal, hash] = String(guardado || '').split(':');
  if (!sal || !hash) return false;
  const calc = crypto.scryptSync(String(senha), sal, 64);
  return crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'));
}
const novoToken = () => crypto.randomBytes(32).toString('hex');

/* limite simples de cadastros por aparelho/IP (janela de 1h) */
const tentativas = new Map();
function passouDoLimite(chave) {
  const agora = Date.now();
  const lista = (tentativas.get(chave) || []).filter(t => agora - t < 60 * 60 * 1000);
  lista.push(agora); tentativas.set(chave, lista);
  return lista.length > 5;
}

/* ---------------- estado Premium da conta ---------------- */
function statusPremium(conta, agora = Date.now()) {
  if (!conta) return { premium: false, plano: 'gratis' };
  if (conta.premiumAte && conta.premiumAte > agora) {
    return { premium: true, plano: 'premium', premiumAte: conta.premiumAte,
      diasRestantes: Math.ceil((conta.premiumAte - agora) / DIA) };
  }
  if (conta.testeAte && conta.testeAte > agora) {
    return { premium: true, plano: 'teste', testeAte: conta.testeAte,
      testeUsadoEm: conta.testeUsadoEm,
      diasRestantes: Math.ceil((conta.testeAte - agora) / DIA) };
  }
  return { premium: false, plano: 'gratis',
    testeUsadoEm: conta.testeUsadoEm || null, testeAte: conta.testeAte || null,
    testeExpirado: !!(conta.testeUsadoEm && conta.testeAte && conta.testeAte <= agora) };
}
function visaoConta(conta) {
  if (!conta) return null;
  return Object.assign({ email: conta.email, nome: conta.nome || '',
    emailVerificado: !!conta.emailVerificado, criadoEm: conta.criadoEm,
    precoPremium: PRECO_PREMIUM, testeDias: TESTE_DIAS }, statusPremium(conta));
}

/* concede o teste se e-mail E aparelho nunca usaram; registra o uso nos dois */
function tentarConcederTeste(conta, deviceId) {
  const emailChave = sha(normalizarEmail(conta.email));
  const aparelhoChave = deviceId ? sha(deviceId) : null;
  if (db.testePorEmail[emailChave]) return { concedido: false, motivo: 'email-ja-usou-teste' };
  if (aparelhoChave && db.testePorAparelho[aparelhoChave]) return { concedido: false, motivo: 'aparelho-ja-usou-teste' };
  const agora = Date.now();
  conta.testeUsadoEm = agora;
  conta.testeAte = agora + TESTE_DIAS * DIA;
  db.testePorEmail[emailChave] = agora;
  if (aparelhoChave) db.testePorAparelho[aparelhoChave] = agora;
  return { concedido: true, testeAte: conta.testeAte };
}

/* ---------------- operações ---------------- */
function cadastrar({ email, senha, nome, deviceId, ip }) {
  if (!emailValido(email)) return { erro: 'E-mail inválido.' };
  if (!senha || String(senha).length < 6) return { erro: 'Senha precisa de pelo menos 6 caracteres.' };
  if (passouDoLimite('cad:' + (deviceId || ip || 'sem-id'))) return { erro: 'Muitos cadastros seguidos. Tenta de novo mais tarde.' };
  const chave = normalizarEmail(email);
  if (db.contas[chave]) return { erro: 'Esse e-mail já tem conta. Entra com ele.' };
  const codigo = String(crypto.randomInt(100000, 1000000));
  const conta = { email: String(email).trim().toLowerCase(), nome: String(nome || '').slice(0, 60),
    senhaHash: hashSenha(senha), criadoEm: Date.now(), emailVerificado: false,
    codigoHash: sha(codigo), codigoAte: Date.now() + 30 * 60 * 1000,
    deviceIdCadastro: deviceId ? sha(deviceId) : null,
    testeUsadoEm: null, testeAte: null, premiumAte: null };
  db.contas[chave] = conta; salvar();
  /* SIMULAÇÃO LOCAL: na publicação o código vai por e-mail de verdade e
     NUNCA volta na resposta. Aqui ele volta pra testar o fluxo sem e-mail. */
  return { ok: true, precisaVerificar: true, codigoSimulacao: codigo,
    aviso: 'Simulação local: na publicação o código chega no e-mail.' };
}

function verificarEmail({ email, codigo, deviceId }) {
  const conta = db.contas[normalizarEmail(email)];
  if (!conta) return { erro: 'Conta não encontrada.' };
  if (conta.emailVerificado) return { erro: 'E-mail já verificado. É só entrar.' };
  if (!conta.codigoAte || conta.codigoAte < Date.now()) return { erro: 'Código vencido. Cadastra de novo pra gerar outro.' };
  if (sha(String(codigo || '').trim()) !== conta.codigoHash) return { erro: 'Código não confere.' };
  conta.emailVerificado = true; conta.codigoHash = null; conta.codigoAte = null;
  const teste = tentarConcederTeste(conta, deviceId);
  const token = novoToken();
  db.sessoes[sha(token)] = { email: normalizarEmail(email), criadoEm: Date.now() };
  salvar();
  return { ok: true, token, conta: visaoConta(conta),
    teste: teste.concedido
      ? { concedido: true, dias: TESTE_DIAS, ate: teste.testeAte }
      : { concedido: false, motivo: teste.motivo,
          aviso: teste.motivo === 'aparelho-ja-usou-teste'
            ? 'A semana grátis já foi usada neste aparelho. O Premium custa R$ 5,99/mês.'
            : 'A semana grátis já foi usada com este e-mail. O Premium custa R$ 5,99/mês.' } };
}

function entrar({ email, senha }) {
  const conta = db.contas[normalizarEmail(email)];
  if (!conta || !senhaConfere(senha, conta.senhaHash)) return { erro: 'E-mail ou senha não conferem.' };
  if (!conta.emailVerificado) return { erro: 'Confirma o código enviado pro teu e-mail primeiro.', precisaVerificar: true };
  const token = novoToken();
  db.sessoes[sha(token)] = { email: normalizarEmail(email), criadoEm: Date.now() };
  salvar();
  return { ok: true, token, conta: visaoConta(conta) };
}

function contaDaSessao(token) {
  const sessao = token && db.sessoes[sha(token)];
  return sessao ? db.contas[sessao.email] : null;
}
function status(token) {
  const conta = contaDaSessao(token);
  return conta ? { ok: true, conta: visaoConta(conta) } : { ok: true, conta: null };
}
function sair(token) { if (token) delete db.sessoes[sha(token)]; salvar(); return { ok: true }; }

/* assinatura: estrutura pronta; cobrança Pix (Mercado Pago) entra na publicação */
function assinar(token) {
  const conta = contaDaSessao(token);
  if (!conta) return { erro: 'Entra na tua conta pra assinar.' };
  return { ok: false, pendente: 'pagamento', preco: PRECO_PREMIUM,
    aviso: 'Pagamento via Pix entra no lançamento. Premium: R$ 5,99/mês, valor único.' };
}
/* chamado pelo webhook do Mercado Pago na publicação (pagamento aprovado) */
function creditarPremium(email, meses = 1) {
  const conta = db.contas[normalizarEmail(email)];
  if (!conta) return false;
  const base = Math.max(Date.now(), conta.premiumAte || 0);
  conta.premiumAte = base + meses * 30 * DIA;
  salvar(); return true;
}

/* ---------------- feedback (botão no final da página) ----------------
   Salva no mesmo estado (Neon em produção, arquivo local no teste).
   Nenhum e-mail do dono aparece no site; contato é opcional, de quem
   manda. Limite simples anti-spam por IP/aparelho. */
const TIPOS_FEEDBACK = ['erro', 'bug', 'elogio', 'ajuda', 'outro'];
async function registrarFeedback({ tipo, mensagem, contato, pagina, deviceId, ip } = {}) {
  const texto = String(mensagem || '').trim();
  if (texto.length < 3) return { erro: 'Escreve a mensagem pra gente.' };
  if (texto.length > 2000) return { erro: 'Mensagem muito longa (máx. 2000 letras).' };
  const agora = Date.now();
  db.feedbacks = Array.isArray(db.feedbacks) ? db.feedbacks : [];
  const chave = String(deviceId || ip || '');
  const recentes = db.feedbacks.filter(f => f.chave === chave && agora - f.em < 3600 * 1000);
  if (chave && recentes.length >= 5)
    return { erro: 'Muitas mensagens seguidas. Tenta de novo daqui a pouco.' };
  const item = {
    id: 'fb-' + agora.toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    tipo: TIPOS_FEEDBACK.includes(tipo) ? tipo : 'outro',
    mensagem: texto,
    contato: String(contato || '').trim().slice(0, 120),
    pagina: String(pagina || '').slice(0, 200),
    chave, em: agora,
  };
  db.feedbacks.push(item);
  if (db.feedbacks.length > 1000) db.feedbacks = db.feedbacks.slice(-1000);
  await salvar();
  return { ok: true, id: item.id };
}

module.exports = { PRECO_PREMIUM, TESTE_DIAS, normalizarEmail, statusPremium, pronto, temBanco,
  cadastrar, verificarEmail, entrar, status, sair, assinar, creditarPremium, registrarFeedback,
  _db: db, _salvar: salvar }; // _db só pro smoke test simular o tempo passando
