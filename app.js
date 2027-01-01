'use strict';
/* JogaêScore — cliente standalone. Estado restaurado ao recarregar,
   botão voltar desfaz um nível por vez, placar a cada segundo. */
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store={get(k,d){try{const v=localStorage.getItem('jogaescore:'+k);return v?JSON.parse(v):d}catch(e){return d}},
  set(k,v){try{localStorage.setItem('jogaescore:'+k,JSON.stringify(v))}catch(e){}}};

let SPORTS=[]; let timer=null; let lastScores={};
const S=Object.assign({sport:'futebol',aba:'jogos',date:hoje(),filtro:'todos',view:'lista',
  match:null,matchTab:'aovivo',club:null,clubTab:'temporada',seasonOffset:0,busca:''},
  store.get('estado',{}));
let premium=false;               // derivado da conta (teste de 7 dias ou Premium pago)
let contaAtual=store.get('conta',null); // última visão da conta (pra abrir já certo)
let tokenConta=store.get('tokenConta',null);
function deviceId(){let d=store.get('deviceId',null);
  if(!d){d=(crypto.randomUUID?crypto.randomUUID():'dev-'+Date.now()+'-'+Math.random().toString(36).slice(2));
    store.set('deviceId',d);}return d;}
let favoritos=store.get('favoritos',[]); // {sport,league,id,name,logo}
let objetivos=store.get('objetivos',{}); // matchId -> [{rotulo,alvo,escopo}]
let recolhidos=store.get('recolhidos',{});
let avisos=store.get('avisos',false);
let cacheCliente={}; let ultimaAtualizacao=Date.now();
function relogioAtualizado(){const el=$('#atualizado');if(!el)return;
  const s=Math.max(0,Math.round((Date.now()-ultimaAtualizacao)/1000));
  el.textContent='atualizado há '+(s<60?s+'s':Math.round(s/60)+'min');}
setInterval(relogioAtualizado,1000);

function hoje(){const d=new Date();return d.toLocaleDateString('en-CA',{timeZone:'America/Boa_Vista'});}
function salvar(){store.set('estado',{sport:S.sport,aba:S.aba,date:S.date,filtro:S.filtro,view:S.view,
  match:S.match,matchTab:S.matchTab,club:S.club,clubTab:S.clubTab,seasonOffset:S.seasonOffset,busca:S.busca,
  scroll:window.scrollY});}
function api(path,timeoutMs){return fetch(path,timeoutMs?{signal:AbortSignal.timeout(timeoutMs)}:undefined)
  .then(r=>{if(!r.ok)throw new Error('HTTP '+r.status);return r.json();});}
function hora(iso){return new Date(iso).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit',timeZone:'America/Boa_Vista'});}
function diaLabel(iso){const d=new Date(iso+'T12:00:00');const h=hoje();
  if(iso===h)return'Jogos de hoje';const ontem=new Date(Date.now()-864e5).toLocaleDateString('en-CA',{timeZone:'America/Boa_Vista'});
  if(iso===ontem)return'Jogos de ontem';const amanha=new Date(Date.now()+864e5).toLocaleDateString('en-CA',{timeZone:'America/Boa_Vista'});
  if(iso===amanha)return'Jogos de amanhã';
  return d.toLocaleDateString('pt-BR',{weekday:'long',day:'2-digit',month:'2-digit'});}
const fmt1=n=>Number(n).toFixed(1).replace('.',',');
const carregando=()=>'<div class="carregando" role="status" aria-label="Carregando"><span class="bolinhas"><i></i><i></i><i></i></span>Carregando</div>';
const bolinhas=()=>'<span class="bolinhas" role="status" aria-label="Carregando"><i></i><i></i><i></i></span>';
function toast(msg){const t=$('#toast');t.textContent=msg;t.hidden=false;clearTimeout(t._h);t._h=setTimeout(()=>t.hidden=true,6000);
  if(navigator.vibrate)navigator.vibrate([120,60,120]);}
function notificar(titulo,corpo){toast(titulo+' — '+corpo);
  if(avisos&&'Notification'in window&&Notification.permission==='granted'){try{new Notification(titulo,{body:corpo,icon:'icon-192.png'});}catch(e){}}}

/* ---------- navegação / voltar do celular ---------- */
function empurrar(){history.pushState({n:Date.now()},'');salvar();}
window.addEventListener('popstate',()=>{
  if(!$('#modal').hidden){fecharModal(true);return;}
  if(S.view==='partida'||S.view==='clube'){S.view='lista';render();return;}
  if(S.aba!=='jogos'){S.aba='jogos';render();return;}
});
function ir(view,extra){Object.assign(S,extra||{});S.view=view;empurrar();render();window.scrollTo(0,0);}

/* ---------- blocos com setinha ---------- */
function bloco(id,titulo,conteudo){
  const rec=!!recolhidos[id];
  return `<section class="bloco"><div class="bloco-cab"><span>${esc(titulo)}</span>
    <button class="setinha" data-recolher="${esc(id)}" aria-label="Minimizar">${rec?'⌄':'⌃'}</button></div>
    ${rec?'':`<div class="cartao">${conteudo}</div>`}</section>`;
}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-recolher]');if(!b)return;
  recolhidos[b.dataset.recolher]=!recolhidos[b.dataset.recolher];store.set('recolhidos',recolhidos);
  // na partida redesenha direto (a assinatura do jogo não muda ao minimizar)
  if(S.view==='partida'&&partidaAtual)desenharPartida();else render(false);
});

/* ---------- topo ---------- */
function renderTopo(){
  $('#esportes').innerHTML=SPORTS.map(s=>`<button class="chip ${S.sport===s.id?'ativo':''}" data-esporte="${s.id}">${esc(s.label)}</button>`).join('');
  document.querySelectorAll('#abas button').forEach(b=>b.classList.toggle('ativo',S.aba===b.dataset.aba&&S.view==='lista'));
  $('#btn-sino').textContent=avisos?'🔔':'🔕';
  $('#btn-premium').classList.toggle('ativo',premium);
  const estreito=window.innerWidth<=560; // rótulo curto pra o topo não estourar
  $('#btn-premium').textContent=!contaAtual?'👑 Premium'
    :contaAtual.plano==='teste'?'👑 Premium · '+contaAtual.diasRestantes+'d'+(estreito?'':' grátis')
    :contaAtual.plano==='premium'?'👑 Premium'+(estreito?'':' ativo')
    :'👑 Premium'+(estreito?'':' R$ 5,99');
  const bc=$('#btn-conta');
  if(bc)bc.textContent=contaAtual?'👤 '+(contaAtual.nome?contaAtual.nome.split(' ')[0]:'Conta'):'👤 Entrar';
}
$('#esportes').addEventListener('click',e=>{const b=e.target.closest('[data-esporte]');if(!b)return;
  S.sport=b.dataset.esporte;S.view='lista';empurrar();render();});
$('#abas').addEventListener('click',e=>{const b=e.target.closest('[data-aba]');if(!b)return;
  S.aba=b.dataset.aba;S.view='lista';empurrar();render();});
$('#btn-sino').addEventListener('click',async()=>{
  avisos=!avisos;store.set('avisos',avisos);
  if(avisos&&'Notification'in window&&Notification.permission==='default')await Notification.requestPermission();
  renderTopo();toast(avisos?'Avisos de gol ligados 🔔':'Avisos desligados');});
$('#btn-premium').addEventListener('click',abrirPremium);
$('#btn-atualizar').addEventListener('click',()=>{ultimaAtualizacao=Date.now();render(false);});
$('#btn-conta').addEventListener('click',()=>{
  if(!contaAtual)return abrirConta('cadastro');
  abrirModal(`<button class="fechar" data-fechar aria-label="Fechar">✕</button>
    <h2 style="text-align:center">👤 Minha conta</h2>
    <p style="text-align:center;color:var(--mut)">${esc(contaAtual.email)}</p>
    <p style="text-align:center">${contaAtual.plano==='teste'?`👑 Premium grátis ativo · faltam <b>${contaAtual.diasRestantes} dias</b>`
      :contaAtual.plano==='premium'?'👑 Premium ativo':contaAtual.testeExpirado?'Teu teste grátis acabou':'Conta no plano grátis'}</p>
    <div class="form-conta">
      ${premium?'':'<button class="btn-premium-cta" id="conta-ver-premium">👑 Ver o Premium</button>'}
      <button class="btn-claro" id="conta-sair" style="width:100%">Sair da conta</button>
    </div>`);
  const vp=$('#conta-ver-premium');if(vp)vp.addEventListener('click',abrirPremium);
  $('#conta-sair').addEventListener('click',async()=>{await apiConta('sair').catch(()=>{});
    tokenConta=null;store.set('tokenConta',null);aplicarConta(null);fecharModal();render(false);
    toast('Tu saiu da conta.');});
});

const ICO={
  coroa:'<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 8.5 7.5 12 12 5.5 16.5 12 21 8.5l-1.6 9.5H4.6L3 8.5Zm1.8 11.5h14.4v1.6H4.8V20Z"/></svg>',
  grafico:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-8M22 20H2" transform="translate(-1 0)"/></svg>',
  alvo:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/></svg>',
  jogador:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c1.4-3.4 4.2-5 7.5-5s6.1 1.6 7.5 5"/></svg>',
  sino:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 16v-5a6 6 0 1 1 12 0v5l1.5 3h-15L6 16Z"/><path d="M10 21a2.2 2.2 0 0 0 4 0"/></svg>',
  escudo:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 2.5V11c0 4.8-3 8.2-7 10-4-1.8-7-5.2-7-10V5.5L12 3Z"/><path d="m9 11.5 2.2 2.2L15.5 9.5"/></svg>',
  check:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 12.5 5 5 10-11"/></svg>'};
const BENEFICIOS=`<ul class="premium-lista">
      <li><span class="premium-ico">${ICO.grafico}</span><span><b>Projeções completas</b><small>Faixa provável, confiança e verde/vermelho ao vivo</small></span></li>
      <li><span class="premium-ico">${ICO.alvo}</span><span><b>Meu objetivo ilimitado</b><small>Acompanha quantos quiser, com aviso quando bater</small></span></li>
      <li><span class="premium-ico">${ICO.jogador}</span><span><b>Ficha completa do jogador</b><small>Valor de mercado, contrato e carreira</small></span></li>
      <li><span class="premium-ico">${ICO.sino}</span><span><b>Avisos inteligentes</b><small>Escalação, projeção que bateu e fim de jogo</small></span></li>
      <li><span class="premium-ico">${ICO.escudo}</span><span><b>Sem anúncios</b><small>Experiência limpa, só o jogo</small></span></li>
    </ul>
    <p class="premium-gratis">${ICO.check} Placar ao vivo, tabela e escalação básica são grátis pra sempre.</p>`;
const PREMIUM_TOPO=`<div class="premium-hero">
    <div class="premium-logo"><span class="logo-selo">J<span class="logo-ponto"></span></span><span class="logo-nome">Jogaê<strong>Score</strong><i>.</i></span></div>
    <span class="premium-selo">${ICO.coroa} PREMIUM</span>
  </div>`;

function aplicarConta(conta){
  const eraPremium=premium;
  contaAtual=conta||null; store.set('conta',contaAtual);
  premium=!!(contaAtual&&contaAtual.premium);
  renderTopo();
  if(eraPremium&&!premium&&contaAtual&&contaAtual.testeExpirado)
    toast('Tua semana grátis acabou 👑 Assina por R$ 5,99/mês pra continuar no Premium.');
}
async function apiConta(rota,corpo){
  const r=await fetch('/api/conta/'+rota,{method:'POST',
    headers:{'Content-Type':'application/json',...(tokenConta?{Authorization:'Bearer '+tokenConta}:{})},
    body:JSON.stringify(corpo||{})});
  return r.json();
}
async function atualizarConta(){
  if(!tokenConta){aplicarConta(null);return;}
  try{const r=await apiConta('status');aplicarConta(r.conta);
    if(!r.conta){tokenConta=null;store.set('tokenConta',null);}}
  catch(e){aplicarConta(contaAtual);} // sem rede: mantém última visão conhecida
}

function cadeadoHtml(texto){
  return contaAtual
    ?`<div class="cadeado">🔒 ${texto}<br><button onclick="document.querySelector('#btn-premium').click()">👑 Liberar no Premium</button></div>`
    :`<div class="cadeado">👑 ${texto}<br><b>Cadastra-te e testa o Premium por 7 dias grátis</b> — sem cartão, depois é só R$ 5,99/mês.<br>
      <button onclick="document.querySelector('#btn-conta').click()">Criar conta e ganhar 7 dias grátis</button></div>`;
}
function abrirPremium(){
  const c=contaAtual;
  const contaLinha=c?`<p class="premium-conta">${esc(c.email)} · <a href="#" id="sair-conta">sair da conta</a></p>`:'';
  let acao='';
  if(!c){
    acao=`<div class="premium-oferta"><span class="premium-oferta-num">7 dias</span><span class="premium-oferta-txt">grátis</span></div>
      <p class="premium-sub">Cria tua conta e ganha <b>1 semana de Premium</b> pra testar, sem cartão.<br>Depois é só <b class="premium-preco-inline">R$ 5,99/mês</b>, valor único.</p>
      ${BENEFICIOS}
      <button class="btn-premium-cta" id="ir-cadastro">Criar conta e ganhar 7 dias</button>
      <button class="btn-premium-ghost" id="ir-entrar">Já tenho conta</button>`;
  }else if(c.plano==='teste'){
    acao=`<div class="premium-oferta"><span class="premium-oferta-num">${c.diasRestantes} ${c.diasRestantes===1?'dia':'dias'}</span><span class="premium-oferta-txt">de teste</span></div>
      <p class="premium-sub">Tua semana grátis tá ativa. Depois é só <b class="premium-preco-inline">R$ 5,99/mês</b>, valor único.</p>
      ${BENEFICIOS}
      <button class="btn-premium-cta" id="assinar">Assinar por R$ 5,99/mês</button>
      ${contaLinha}`;
  }else if(c.plano==='premium'){
    acao=`<div class="premium-oferta"><span class="premium-oferta-num">Premium</span><span class="premium-oferta-txt">ativo</span></div>
      <p class="premium-sub">Renova em <b>${c.diasRestantes} dias</b> · <b class="premium-preco-inline">R$ 5,99/mês</b></p>
      ${BENEFICIOS}
      ${contaLinha}`;
  }else{
    acao=`<div class="premium-oferta"><span class="premium-oferta-num">R$ 5,99</span><span class="premium-oferta-txt">/mês</span></div>
      <p class="premium-sub">${c.testeExpirado?'Tua semana grátis acabou. ':''}Valor único, sem pegadinha. Cancela quando quiser.</p>
      ${BENEFICIOS}
      <button class="btn-premium-cta" id="assinar">Assinar Premium</button>
      ${contaLinha}`;
  }
  abrirModal(`<button class="fechar" data-fechar aria-label="Fechar">✕</button>${PREMIUM_TOPO}${acao}`,'premium-cartao');
  const liga=(id,fn)=>{const el=document.getElementById(id);if(el)el.addEventListener('click',fn);};
  liga('ir-cadastro',()=>abrirConta('cadastro'));
  liga('ir-entrar',()=>abrirConta('entrar'));
  liga('assinar',async()=>{const r=await apiConta('assinar');
    toast(r.aviso||r.erro||'Pagamento entra no lançamento.');});
  liga('sair-conta',async e=>{e.preventDefault();await apiConta('sair').catch(()=>{});
    tokenConta=null;store.set('tokenConta',null);aplicarConta(null);fecharModal();render(false);
    toast('Tu saiu da conta.');});
}

function abrirConta(modo,emailPreenchido,codigoSimulacao){
  const cadastro=modo==='cadastro', verificar=modo==='verificar';
  abrirModal(`<button class="fechar" data-fechar>✕</button>
    <h2 style="text-align:center">${verificar?'Confirma teu e-mail':cadastro?'Criar conta':'Entrar'}</h2>
    ${cadastro?'<p style="text-align:center;color:var(--mut)">Cadastro ganha <b>1 semana de Premium grátis</b> 🎁</p>':''}
    ${verificar?`<p style="text-align:center;color:var(--mut)">Mandamos um código de 6 dígitos pra <b>${esc(emailPreenchido||'')}</b>.</p>
      ${codigoSimulacao?`<p style="text-align:center;font-size:12px;color:var(--mut)">Simulação local — teu código é <b>${esc(codigoSimulacao)}</b> (no lançamento chega no e-mail)</p>`:''}`:''}
    <div class="form-conta">
      ${cadastro?'<input id="conta-nome" placeholder="Teu nome" autocomplete="name">':''}
      <input id="conta-email" type="email" placeholder="E-mail" autocomplete="email" value="${esc(emailPreenchido||'')}">
      ${verificar?'<input id="conta-codigo" inputmode="numeric" placeholder="Código de 6 dígitos" maxlength="6">'
        :'<input id="conta-senha" type="password" placeholder="Senha (mín. 6 caracteres)" autocomplete="'+(cadastro?'new-password':'current-password')+'">'}
      <p id="conta-erro" style="color:#f87171;text-align:center" hidden></p>
      <button class="btn-verde" id="conta-enviar" style="width:100%">${verificar?'Confirmar e ativar minha semana grátis':cadastro?'Criar conta':'Entrar'}</button>
      <button class="btn-claro" id="conta-trocar" style="width:100%">${cadastro||verificar?'Já tenho conta':'Ainda não tenho conta'}</button>
    </div>`);
  const erro=m=>{const e=$('#conta-erro');e.textContent=m;e.hidden=false;};
  $('#conta-trocar').addEventListener('click',()=>abrirConta(cadastro||verificar?'entrar':'cadastro'));
  $('#conta-enviar').addEventListener('click',async()=>{
    const email=$('#conta-email').value.trim();
    try{
      if(verificar){
        const r=await apiConta('verificar',{email,codigo:$('#conta-codigo').value.trim(),deviceId:deviceId()});
        if(r.erro)return erro(r.erro);
        tokenConta=r.token;store.set('tokenConta',tokenConta);aplicarConta(r.conta);
        fecharModal();render(false);
        toast(r.teste&&r.teste.concedido?'👑 Semana grátis ativada! Premium por 7 dias.':(r.teste&&r.teste.aviso)||'Conta criada!');
      }else if(cadastro){
        const r=await apiConta('cadastro',{email,senha:$('#conta-senha').value,
          nome:$('#conta-nome').value.trim(),deviceId:deviceId()});
        if(r.erro)return erro(r.erro);
        abrirConta('verificar',email,r.codigoSimulacao);
      }else{
        const r=await apiConta('entrar',{email,senha:$('#conta-senha').value});
        if(r.erro)return erro(r.erro);
        tokenConta=r.token;store.set('tokenConta',tokenConta);aplicarConta(r.conta);
        fecharModal();render(false);
        toast(r.conta.plano==='teste'?'👑 Teste ativo · faltam '+r.conta.diasRestantes+' dias':'Bem-vindo de volta!');
      }
    }catch(e){erro('Sem conexão agora. Tenta de novo.');}
  });
}

/* ---------- modal / ficha do jogador ---------- */
function abrirModal(html,classe){const m=$('#modal');m.innerHTML=`<div class="modal-cartao${classe?' '+classe:''}">${html}</div>`;m.hidden=false;empurrar();}
function fecharModal(doVoltar){$('#modal').hidden=true;$('#modal').innerHTML='';}
document.addEventListener('click',e=>{if(e.target.closest('[data-fechar]'))history.back();
  if(e.target.id==='modal')history.back();});

async function abrirJogador(nome,aoVivoStats,matchInfo){
  const statsHtml=aoVivoStats?`<div class="stats-grandes">${aoVivoStats.map(s=>`<div><b>${esc(s.v)}</b><span>${esc(s.l)}</span></div>`).join('')}</div>
    <p style="text-align:center;color:var(--mut)">${esc(matchInfo||'')}</p>`:'';
  abrirModal(`<button class="fechar" data-fechar>✕</button>
    <div class="ficha-topo"><h2>${esc(nome)}</h2>${statsHtml}${bolinhas()}</div>`);
  try{
    const {player,wiki}=await api('/api/player?name='+encodeURIComponent(nome));
    const dados=[['Time',player.team],['Posição',player.position],['Número',player.number],
      ['Nacionalidade',player.nationality],['Nascimento',player.born],['Natural de',player.birthplace],
      ['Altura',player.height],['Peso',player.weight],['Pé dominante',player.foot]]
      .filter(x=>x[1]).map(x=>`<div class="linha-info"><span>${x[0]}</span><b>${esc(x[1])}</b></div>`).join('');
    const valorBloco=premium
      ?`<div class="linha-info"><span>Valor de mercado</span><b id="valor-jogador">${bolinhas()}</b></div>
        ${player.wage?`<div class="linha-info"><span>Salário</span><b>${esc(player.wage)}</b></div>`:''}
        ${player.signing?`<div class="linha-info"><span>Contratação</span><b>${esc(player.signing)}</b></div>`:''}`
      :cadeadoHtml('Valor de mercado, contrato e carreira completa são do Premium.');
    const recolherDados=!!aoVivoStats; // ao vivo: dados minimizados, estatística em destaque
    $('#modal .modal-cartao').innerHTML=`<button class="fechar" data-fechar>✕</button>
      <div class="ficha-topo">${player.photo?`<img src="${esc(player.photo)}" alt="" onerror="this.src='/api/foto-jogador?name='+encodeURIComponent('${esc(nome)}')">`:`<img src="/api/foto-jogador?name=${encodeURIComponent(nome)}" alt="" onerror="this.remove()">`}
      <h2>${esc(player.name)}</h2><p style="color:var(--mut)">${esc(player.team)}${player.position?' · '+esc(player.position):''}</p>
      ${statsHtml}</div>
      ${bloco('ficha-dados','Dados do jogador',dados||'<div class="vazio">Sem dados.</div>')}
      ${bloco('ficha-valor','Valor e contrato',valorBloco)}
      ${wiki&&wiki.extract?bloco('ficha-sobre','Sobre',`<div style="padding:14px">${esc(wiki.extract)}<br><a href="${esc(wiki.link)}" target="_blank" rel="noopener" style="color:var(--verde)">Wikipédia</a></div>`):''}`;
    if(recolherDados){recolhidos['ficha-dados']=true;recolhidos['ficha-valor']=true;}
    if(premium)buscarValor(nome);
  }catch(e){const el=$('#modal .carregando');if(el)el.textContent='Não consegui carregar agora.';}
}
async function buscarValor(nome){
  // tenta de novo a cada 5 segundos até a fonte responder
  for(let i=0;i<60;i++){
    try{const v=await api('/api/player-value?name='+encodeURIComponent(nome));
      const el=$('#valor-jogador');if(!el)return;
      if(!v.pending){el.textContent=v.value+' ('+v.source+')';return;}
    }catch(e){}
    await new Promise(r=>setTimeout(r,5000));
    if(!$('#valor-jogador'))return;
  }
}

/* ---------- lista de jogos ---------- */
function favKey(m,t){return m.sport+'|'+m.league+'|'+t.id;}
function ehFav(m,t){return favoritos.some(f=>f.key===favKey(m,t));}
function linhaTime(m,t,vencedor){
  return `<div class="time-linha ${vencedor===false?'perdedor':''}">
    ${t.logo?`<img src="${esc(t.logo)}" alt="" loading="lazy" onerror="this.outerHTML='<span class=sem-escudo>${esc((t.name||'?').trim()[0]||'?')}</span>'">`:`<span class="sem-escudo">${esc((t.name||'?').trim()[0]||'?')}</span>`}
    <span class="nome">${esc(t.name)}</span>
    <button class="estrela ${ehFav(m,t)?'fav':''}" data-fav='${esc(JSON.stringify({key:favKey(m,t),sport:m.sport,league:m.league,id:t.id,name:t.name,logo:t.logo}))}' aria-label="Favoritar">★</button>
  </div>`;
}
function cartaoJogo(m){
  const fim=m.state==='post', vivo=m.state==='in';
  const hv=fim&&m.home.score>m.away.score, av=fim&&m.away.score>m.home.score;
  const quando=vivo?`<span class="vivo">● ${esc(m.clock||m.statusText||'Ao vivo')}</span>`
    :fim?'Encerrado':hora(m.date);
  return `<div class="jogo" role="button" tabindex="0" data-jogo='${esc(JSON.stringify({sport:m.sport,league:m.league,id:m.id,leagueName:m.leagueName}))}'>
    <span class="quando">${quando}</span>
    <span>${linhaTime(m,m.home,fim?hv:null)}${linhaTime(m,m.away,fim?av:null)}</span>
    <span class="placar-col"><span class="${fim&&!hv?'perdedor':''}">${m.home.score==null?'':m.home.score}</span>
    <span class="${fim&&!av?'perdedor':''}">${m.away.score==null?'':m.away.score}</span></span></div>`;
}
async function telaJogos(){
  const app=$('#app');
  app.innerHTML=`<div class="dia-nav"><button id="dia-ant">‹</button>
    <div class="dia">${diaLabel(S.date)}<small>${new Date(S.date+'T12:00:00').toLocaleDateString('pt-BR',{weekday:'short',day:'2-digit',month:'2-digit'})}</small></div>
    <button id="dia-prox">›</button></div>
    <div class="filtros">${[['todos','Todos'],['aovivo','Ao vivo'],['porhora','Por hora']]
      .map(([v,l])=>`<button data-filtro="${v}" class="${S.filtro===v?'ativo':''}">${l}</button>`).join('')}</div>
    <div id="lista-jogos">${cacheCliente.listaHtml&&cacheCliente.listaChave===S.sport+'|'+S.date+'|'+S.filtro
      ?cacheCliente.listaHtml:carregando()}</div>`;
  const mudaDia=n=>{const d=new Date(S.date+'T12:00:00');d.setDate(d.getDate()+n);
    S.date=d.toLocaleDateString('en-CA');salvar();telaJogos();};
  $('#dia-ant').onclick=()=>mudaDia(-1);$('#dia-prox').onclick=()=>mudaDia(1);
  document.querySelectorAll('[data-filtro]').forEach(b=>b.onclick=()=>{S.filtro=b.dataset.filtro;salvar();telaJogos();});
  if(cacheCliente.listaHtml&&cacheCliente.listaChave===S.sport+'|'+S.date+'|'+S.filtro)ligarJogos($('#lista-jogos'));
  await atualizarJogos();
}
let buscandoJogos=false;
async function atualizarJogos(){
  const el=$('#lista-jogos');if(!el||buscandoJogos)return; // sem buscas sobrepostas fora de ordem
  buscandoJogos=true;
  try{
    const {matches}=await api(`/api/matches?sport=${S.sport}&date=${S.date}`);
    ultimaAtualizacao=Date.now();
    detectarGols(matches);
    let lista=matches;
    if(S.filtro==='aovivo')lista=matches.filter(m=>m.state==='in');
    if(S.filtro==='porhora')lista=[...matches].sort((a,b)=>new Date(a.date)-new Date(b.date));
    let html;
    if(!lista.length)html='<div class="vazio">Nenhum jogo neste dia neste esporte.</div>';
    else if(S.filtro==='porhora')html=bloco('porhora','Por hora',lista.map(cartaoJogo).join(''));
    else{
      const grupos=new Map();
      for(const m of lista){if(!grupos.has(m.leagueName))grupos.set(m.leagueName,[]);grupos.get(m.leagueName).push(m);}
      html=[...grupos.entries()].map(([nome,ms])=>bloco('liga:'+nome,nome,ms.map(cartaoJogo).join(''))).join('');
    }
    if(html!==el.innerHTML){el.innerHTML=html;ligarJogos(el);} // igual = não redesenha, não pisca
    cacheCliente.listaHtml=html;cacheCliente.listaChave=S.sport+'|'+S.date+'|'+S.filtro;
  }catch(e){
    if(!cacheCliente.listaHtml)el.innerHTML='<div class="vazio">Não consegui carregar os jogos. Tentando de novo…</div>';
    // com lista na tela: mantém a última boa, atualiza por trás na próxima
  }finally{buscandoJogos=false;}
}
function ligarJogos(raiz){
  raiz.querySelectorAll('[data-jogo]').forEach(b=>{b.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();b.click();}};b.onclick=e=>{
    if(e.target.closest('[data-fav]'))return;
    const j=JSON.parse(b.dataset.jogo);ir('partida',{match:j,matchTab:'aovivo'});};});
  raiz.querySelectorAll('[data-fav]').forEach(b=>b.onclick=e=>{e.stopPropagation();
    const f=JSON.parse(b.dataset.fav);
    if(favoritos.some(x=>x.key===f.key))favoritos=favoritos.filter(x=>x.key!==f.key);else favoritos.push(f);
    store.set('favoritos',favoritos);render(false);});
}
function detectarGols(matches){
  for(const m of matches){
    if(m.home.score==null)continue;
    const antes=lastScores[m.id];
    const agora=m.home.score+'x'+m.away.score;
    if(antes&&antes!==agora&&m.state==='in'){
      const ehMeu=favoritos.some(f=>f.id===m.home.id||f.id===m.away.id);
      if(avisos&&(ehMeu||premium))notificar('⚽ '+m.home.name+' '+agora+' '+m.away.name,m.leagueName);
    }
    lastScores[m.id]=agora;
  }
}

/* ---------- tabelas / meus times / busca ---------- */
async function telaTabelas(){
  const app=$('#app');const sport=SPORTS.find(s=>s.id===S.sport);
  if(!sport||!sport.leagues.length){app.innerHTML='<div class="vazio">Tabela ainda não disponível neste esporte.</div>';return;}
  app.innerHTML=`<div class="mini-aba">${sport.leagues.slice(0,10).map((l,i)=>
    `<button data-liga="${l.id}" class="${i===0?'ativo':''}">${esc(l.name)}</button>`).join('')}</div><div id="tabela"></div>`;
  const carregar=async liga=>{
    $('#tabela').innerHTML=carregando();
    try{const {groups}=await api(`/api/standings?sport=${S.sport}&league=${liga}`);
      $('#tabela').innerHTML=groups.map(g=>bloco('tab:'+g.name,g.name||'Classificação',
        `<table class="tabela"><tr><th>#</th><th style="text-align:left">Time</th><th>P</th><th>J</th><th>V</th><th>E</th><th>D</th><th>SG</th></tr>
        ${g.entries.map((e,i)=>`<tr><td>${e.stats.rank||i+1}</td>
          <td class="time"><button data-clube='${esc(JSON.stringify({sport:S.sport,league:liga,id:e.team.id,name:e.team.name}))}'>
          ${e.team.logo?`<img src="${esc(e.team.logo)}" alt="">`:''}${esc(e.team.name)}</button></td>
          <td><b>${esc(e.stats.points||'')}</b></td><td>${esc(e.stats.gamesPlayed||'')}</td>
          <td>${esc(e.stats.wins||'')}</td><td>${esc(e.stats.ties||e.stats.draws||'')}</td>
          <td>${esc(e.stats.losses||'')}</td><td>${esc(e.stats.pointDifferential||'')}</td></tr>`).join('')}</table>`)).join('')
        ||'<div class="vazio">Sem tabela nesta liga.</div>';
      ligarClubes($('#tabela'));
    }catch(e){$('#tabela').innerHTML='<div class="vazio">Não consegui carregar a tabela.</div>';}
  };
  document.querySelectorAll('[data-liga]').forEach(b=>b.onclick=()=>{
    document.querySelectorAll('[data-liga]').forEach(x=>x.classList.remove('ativo'));b.classList.add('ativo');carregar(b.dataset.liga);});
  carregar(sport.leagues[0].id);
}
function ligarClubes(raiz){raiz.querySelectorAll('[data-clube]').forEach(b=>b.onclick=()=>{
  ir('clube',{club:JSON.parse(b.dataset.clube),clubTab:'temporada',seasonOffset:0});});}
function telaMeus(){
  const app=$('#app');
  if(!favoritos.length){app.innerHTML='<div class="vazio">Nenhum time favorito ainda.<br>Toque na ★ ao lado de um time na lista de jogos.</div>';return;}
  app.innerHTML=bloco('meus','Meus times',favoritos.map(f=>
    `<button class="jogador-linha" data-clube='${esc(JSON.stringify({sport:f.sport,league:f.league,id:f.id,name:f.name}))}'>
     ${f.logo?`<img src="${esc(f.logo)}" alt="">`:'<span class="sem-foto">★</span>'}
     <span class="info"><b>${esc(f.name)}</b><small>${esc(f.sport)}</small></span></button>`).join(''));
  ligarClubes(app);
}
function telaBusca(){
  const app=$('#app');
  app.innerHTML=`<input class="busca-input" id="busca" placeholder="Buscar time ou jogador…" value="${esc(S.busca||'')}">
    <div id="resultados" style="margin-top:12px"></div>`;
  const input=$('#busca');let t;
  const buscar=async()=>{
    const q=input.value.trim();S.busca=q;salvar();
    if(q.length<3){$('#resultados').innerHTML='';return;}
    $('#resultados').innerHTML=carregando();
    try{const {results}=await api('/api/search?q='+encodeURIComponent(q));
      $('#resultados').innerHTML=results.length?bloco('busca','Resultados',results.map(r=>
        `<button class="jogador-linha" data-resultado='${esc(JSON.stringify(r))}'>
         ${r.kind==='player'?fotoJogador({name:r.name,id:''}):(r.logo?`<img src="${esc(r.logo)}" alt="">`:'<span class="sem-foto">?</span>')}
         <span class="info"><b>${esc(r.name)}</b><small>${r.kind==='team'?esc(r.league)+' · '+esc(r.country):'Jogador · '+esc(r.team)}</small></span></button>`).join(''))
        :'<div class="vazio">Nada encontrado.</div>';
      document.querySelectorAll('[data-resultado]').forEach(b=>b.onclick=()=>{
        const r=JSON.parse(b.dataset.resultado);
        if(r.kind==='player')abrirJogador(r.name);
        else if(!r.tsdb)ir('clube',{club:{sport:r.sport,league:r.league,id:r.id,name:r.name},clubTab:'temporada',seasonOffset:0});
        else toast('Abra o clube pela tabela ou por uma partida para ver a página completa.');});
    }catch(e){$('#resultados').innerHTML='<div class="vazio">Busca falhou, tenta de novo.</div>';}
  };
  input.addEventListener('input',()=>{clearTimeout(t);t=setTimeout(buscar,450);});
  if(S.busca)buscar();
}

/* ---------- partida ---------- */
let partidaAtual=null, buscandoPartida=false, assinaturaPartida='';
async function telaPartida(){
  const app=$('#app');const {sport,league,id}=S.match;
  if(buscandoPartida)return;
  if(!partidaAtual||partidaAtual.match.id!==id){
    app.innerHTML=carregando();assinaturaPartida='';}
  buscandoPartida=true;
  try{
    const nova=await api(`/api/match?sport=${sport}&league=${league}&id=${id}`);
    const m=nova.match;
    const sig=[m.id,m.state,m.clock,m.home.score,m.away.score,(nova.plays||[]).length,
      (nova.plays&&nova.plays[0]&&nova.plays[0].id)||'',
      (nova.rosters||[]).map(r=>r.roster.length).join(',')].join('|');
    partidaAtual=nova;
    if(sig!==assinaturaPartida||!$('#partida-conteudo')){assinaturaPartida=sig;desenharPartida();}
  }catch(e){
    if(!partidaAtual||partidaAtual.match.id!==id)
      app.innerHTML='<div class="vazio">Não consegui abrir a partida. <button class="btn-verde" onclick="render()">Tentar de novo</button></div>';
  }finally{buscandoPartida=false;}
}
function desenharPartida(){
  const d=partidaAtual,m=d.match;const vivo=m.state==='in',fim=m.state==='post';
  // Estrutura IDÊNTICA ao app de dentro: placar, Informações e Meu objetivo
  // fixos acima das abas; 5 abas (Ao vivo/Análise/Escalações/Confronto/Notícias).
  if(!['aovivo','analise','escalacao','confronto','noticias'].includes(S.matchTab))S.matchTab='aovivo';
  const tabs=[['aovivo','Ao vivo'],['analise','Análise'],['escalacao','Escalações'],['confronto','Confronto'],['noticias','Notícias']];
  const abaAntiga=$('#abas-partida');
  const scrollAbas=abaAntiga?abaAntiga.scrollLeft:0; // redesenho ao vivo não embaralha a barra
  const y=window.scrollY;
  $('#app').innerHTML=`
    <button class="voltar" onclick="history.back()">‹ Voltar</button>
    ${bloco('placar','Partida',`<div class="placar-topo">
      <div class="liga">${esc(m.leagueName||m.league)}</div>
      <div class="placar-times">
        <div class="lado"><button data-clube='${esc(JSON.stringify({sport:m.sport,league:m.league,id:m.home.id,name:m.home.name}))}'>
          ${m.home.logo?`<img src="${esc(m.home.logo)}" alt="" onerror="this.outerHTML='<span class=sem-escudo-grande>${esc((m.home.name||'?')[0])}</span>'">`:`<span class="sem-escudo-grande">${esc((m.home.name||'?')[0])}</span>`}<div class="nome">${esc(m.home.name)}</div></button></div>
        <div><div class="placar-grande">${m.home.score==null?'–':m.home.score} × ${m.away.score==null?'–':m.away.score}</div>
        <div class="status-jogo">${vivo?`<span class="vivo">● AO VIVO ${esc(m.clock)}</span>`:fim?'Encerrado':hora(m.date)}</div></div>
        <div class="lado"><button data-clube='${esc(JSON.stringify({sport:m.sport,league:m.league,id:m.away.id,name:m.away.name}))}'>
          ${m.away.logo?`<img src="${esc(m.away.logo)}" alt="" onerror="this.outerHTML='<span class=sem-escudo-grande>${esc((m.away.name||'?')[0])}</span>'">`:`<span class="sem-escudo-grande">${esc((m.away.name||'?')[0])}</span>`}<div class="nome">${esc(m.away.name)}</div></button></div>
      </div></div>`)}
    ${htmlInfoJogo(d)}
    <div id="objetivo-fixo"></div>
    <div class="mini-aba abas-partida" id="abas-partida" role="tablist">${tabs.map(([v,l])=>`<button data-mtab="${v}" role="tab" aria-selected="${S.matchTab===v}" class="${S.matchTab===v?'ativo':''}">${l}</button>`).join('')}</div>
    <div id="partida-conteudo"></div>`;
  ligarClubes($('#app'));
  const barra=$('#abas-partida');barra.scrollLeft=scrollAbas;
  const ativa=barra.querySelector('.ativo');
  if(ativa)ativa.scrollIntoView({block:'nearest',inline:'center',behavior:'instant'});
  document.querySelectorAll('[data-mtab]').forEach(b=>b.onclick=()=>{S.matchTab=b.dataset.mtab;salvar();desenharPartida();});
  const unidade=m.sport==='futebol'?'gols':'pontos';
  $('#objetivo-fixo').innerHTML=htmlObjetivos(d,unidade);ligarObjetivos(d);
  const c=$('#partida-conteudo');
  if(S.matchTab==='aovivo')c.innerHTML=htmlAoVivo(d)+bloco('destaques','Destaques da partida',htmlDestaques(d))+htmlStats(d);
  else if(S.matchTab==='escalacao')c.innerHTML=htmlEscalacao(d)+htmlDesfalques(d);
  else if(S.matchTab==='noticias')c.innerHTML=htmlNoticias(d.news,m);
  else if(S.matchTab==='confronto'||S.matchTab==='analise'){
    /* Jogo ao vivo redesenha a cada segundo: sem cache a aba voltava pro
       "Carregando" sem parar. Mostra o último HTML na hora e atualiza
       por trás (placar muda = projeção recalcula). */
    const chave=S.matchTab+':'+m.id+':'+m.home.score+'x'+m.away.score+':'+premium;
    cacheCliente.abaHtml=cacheCliente.abaHtml||{};
    c.innerHTML=cacheCliente.abaHtml[chave]||carregando();
    const gerar=S.matchTab==='analise'?htmlAnalise(d):htmlConfronto(d);
    gerar.then(h=>{cacheCliente.abaHtml[chave]=h;
      const el=$('#partida-conteudo');
      if(S.view==='partida'&&el&&el.innerHTML!==h){el.innerHTML=h;ligarJogadores(el,d);}})
      .catch(()=>{const el=$('#partida-conteudo');
        if(S.view==='partida'&&el&&!cacheCliente.abaHtml[chave])
          el.innerHTML=bloco('analise-basica',S.matchTab==='analise'?'Análise do confronto':'Confrontos diretos',
            '<div class="vazio">'+(S.matchTab==='analise'?'Projeção indisponível neste jogo agora.':'Sem confronto direto recente.')+'</div>');});}
  ligarLances(c);ligarJogadores(c,d);
  buscarTransmissao(d);
  if(y&&Math.abs(window.scrollY-y)>2)window.scrollTo(0,y);
}
function htmlInfoJogo(d){
  const m=d.match;
  const dataExt=new Date(m.date).toLocaleDateString('pt-BR',{timeZone:'America/Boa_Vista',weekday:'long',day:'2-digit',month:'long'})
    +' às '+hora(m.date)+' (horário de Boa Vista)';
  const linha=(ico,rotulo,valor)=>valor?`<div class="info-linha"><span class="info-ico">${ico}</span>
    <span><small>${rotulo}</small><b>${valor}</b></span></div>`:'';
  const canais=d.broadcast?d.broadcast.split('·').map(c=>`<span class="selo-canal">${esc(c.trim())}</span>`).join(' ')
    :'<span id="transmissao">'+bolinhas()+'</span>';
  return bloco('info','Informações do jogo',
    linha('🏆','Competição',esc(m.leagueName||m.league))+
    linha('📅','Data e hora',esc(dataExt))+
    linha('📍','Local',esc([d.venue,d.city].filter(Boolean).join(' — ')))+
    linha('🕶','Árbitro',esc((d.officials||[]).join(', ')))+
    linha('📺','Onde assistir',canais)+
    linha('👥','Capacidade do estádio',d.capacity?Number(d.capacity).toLocaleString('pt-BR')+' lugares':'')+
    linha('👥','Público',d.attendance?Number(d.attendance).toLocaleString('pt-BR'):'')+
    linha('☁️','Clima',esc(d.weather||'')));
}
function htmlDesfalques(d){
  const desfalques=(d.injuries||[]).flatMap(t=>t.list.map(i=>
    `<div class="linha-info"><span>${esc(t.team)}</span><b>${esc(i.player)} — ${esc(i.status)}</b></div>`)).join('');
  return desfalques?bloco('desfalques','Lesionados e desfalques',desfalques):'';
}
async function recentesDosDois(d){
  const m=d.match;
  /* Teto no cliente também: 9s e a análise monta com o que tiver
     (amostra vazia é puxada pra média do esporte) — nunca carregando eterno. */
  const [rh,ra]=await Promise.all([
    api(`/api/recent?sport=${m.sport}&league=${m.league}&team=${m.home.id}&name=${encodeURIComponent(m.home.name)}`,9000).then(x=>x.recent).catch(()=>[]),
    api(`/api/recent?sport=${m.sport}&league=${m.league}&team=${m.away.id}&name=${encodeURIComponent(m.away.name)}`,9000).then(x=>x.recent).catch(()=>[])]);
  return [rh,ra];
}
function linhaForma(nome,rows){
  return `<div class="linha-info"><span>${esc(nome)}</span><b><span class="forma">${
    rows.slice(-5).map(r=>`<i class="${r.result}" title="${esc(r.opp)} ${r.gf}x${r.ga}">${r.result}</i>`).join('')||'—'}</span></b></div>`+
    rows.slice(-5).reverse().map(r=>`<div class="linha-info"><span>${r.home?'Casa':'Fora'} · ${esc(r.opp)}</span><b>${r.gf} × ${r.ga}</b></div>`).join('');
}
async function htmlConfronto(d){
  const m=d.match;const [rh,ra]=await recentesDosDois(d);
  const ultimas=(time,rows)=>`<div class="ultimas-cab">${time.logo?`<img src="${esc(time.logo)}" alt="">`:''}<b>${esc(time.name)}</b>
      <span class="forma">${rows.slice(-5).map(r=>`<i class="${r.result}">${r.result}</i>`).join('')}</span></div>`+
    rows.slice(-10).reverse().map(r=>`<div class="ultima-linha">
      <i class="chip-resultado ${r.result}">${r.result}</i>
      <span class="ultima-data">${new Date(r.date).toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',year:'2-digit'})}</span>
      ${r.oppLogo?`<img src="${esc(r.oppLogo)}" alt="">`:'<span class="sem-escudo">?</span>'}
      <span class="ultima-opp">${esc(r.opp)} <small>${r.home?'casa':'fora'}</small></span>
      <b>${r.gf} × ${r.ga}</b></div>`).join('');
  const diretos=rh.filter(r=>r.oppId===String(m.away.id)||normNomeCli(r.opp)===normNomeCli(m.away.name));
  let resumo='';
  if(diretos.length){
    const ult=diretos.slice(-5);
    const vh=ult.filter(r=>r.result==='V').length, e=ult.filter(r=>r.result==='E').length, va=ult.filter(r=>r.result==='D').length;
    resumo=`<div class="separador" style="text-transform:none;font-size:14px;color:var(--txt)">Últimos ${ult.length} confrontos: ${esc(m.home.abbr||'')} ${vh}V · ${e}E · ${esc(m.away.abbr||'')} ${va}V</div>`;
  }
  const h2h=diretos.length?resumo+diretos.slice(-8).reverse().map(r=>
    `<div class="h2h-linha"><span>${new Date(r.date).toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',year:'2-digit'})}</span>
     <span class="h2h-casa">${esc(r.home?m.home.name:m.away.name)}</span>
     <b class="selo-placar">${r.home?r.gf+' × '+r.ga:r.ga+' × '+r.gf}</b>
     <span>${esc(r.home?m.away.name:m.home.name)}</span></div>`).join('')
    :'<div class="vazio">Sem confronto direto recente.</div>';
  return bloco('ultimas10','Últimas 10 partidas',ultimas(m.home,rh)+ultimas(m.away,ra))+
    bloco('h2h','Confrontos diretos',h2h);
}
const normNomeCli=s=>(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim();
async function buscarTransmissao(d){
  const el=$('#transmissao');if(!el)return;
  try{const q=`${d.match.home.name} x ${d.match.away.name} onde assistir transmissão`;
    const v=await api('/api/webinfo?q='+encodeURIComponent(q));
    el.textContent=v.channels.length?v.channels.join(', ')+' ('+v.source+')':'não confirmado ainda';
  }catch(e){el.textContent='ainda não confirmado';}
}
function notaJogador(stats){
  const n=k=>Number((stats||{})[k]||0);
  let nota=6.4+n('totalGoals')*1.1+n('goalAssists')*.7+n('shotsOnTarget')*.18+n('totalShots')*.05
    +n('saves')*.35-n('yellowCards')*.4-n('redCards')*1.2-n('ownGoals')*1.2;
  return Math.max(4.5,Math.min(10,nota));
}
function htmlDestaques(d){
  const linhas=[];
  for(const t of d.players||[])for(const g of t.groups)for(const a of g.athletes){
    const ptsIdx=g.names.findIndex(n=>/points|goals/i.test(n));
    if(ptsIdx>=0&&Number(a.stats[ptsIdx])>0)linhas.push({nome:a.name,id:a.id,v:a.stats[ptsIdx],rotulo:'pts'});
  }
  if(!linhas.length){ // futebol: destaques dos rosters com nota da partida
    for(const r of d.rosters||[])for(const p of r.roster){
      const st=p.stats||{};
      const impacto=Number(st.totalGoals||0)*3+Number(st.goalAssists||0)*2+Number(st.shotsOnTarget||0)
        +Number(st.saves||0)*1.5+Number(st.totalShots||0)*.3;
      if(impacto>0)linhas.push({nome:p.name,id:p.id,v:fmt1(notaJogador(st)),rotulo:'nota',impacto});
    }
    linhas.sort((a,b)=>b.impacto-a.impacto);
  }else linhas.sort((a,b)=>Number(b.v)-Number(a.v));
  if(!linhas.length)return '<div class="vazio">Sem destaques ainda.</div>';
  return linhas.slice(0,6).map(l=>`<button class="jogador-linha" data-jogador="${esc(l.nome)}">
    ${fotoJogador({name:l.nome,id:l.id})}
    <span class="info"><b>${esc(l.nome)}</b><small>${l.rotulo==='nota'?'Nota na partida':''}</small></span><span class="num">${esc(l.v)}</span></button>`).join('');
}
function campoSvg(m,plays){
  const basquete=m.sport==='basquete';
  const ultimo=(plays||[]).find(p=>p.x!=null);
  const bx=ultimo?Math.max(4,Math.min(96,ultimo.x)):50, by=ultimo?Math.max(6,Math.min(94,ultimo.y)):50;
  const fundo=basquete?'#8a5a2b':'#14532d';
  const faixas=basquete?'':[0,1,2,3,4,5,6,7].map(i=>`<rect x="${i*12.5}" width="12.5" height="62" fill="${i%2?'rgba(255,255,255,.045)':'transparent'}"/>`).join('');
  return `<div class="campo"><svg viewBox="0 0 100 62" role="img" aria-label="Telinha da partida">
    <rect width="100" height="62" fill="${fundo}"/>${faixas}
    <g stroke="rgba(255,255,255,.8)" fill="none" stroke-width=".5">
      <rect x="2" y="2" width="96" height="58"/><line x1="50" y1="2" x2="50" y2="60"/>
      <circle cx="50" cy="31" r="8"/>
      ${basquete?'<circle cx="10" cy="31" r="3" stroke="#f5c518"/><circle cx="90" cy="31" r="3" stroke="#f5c518"/><rect x="2" y="20" width="16" height="22"/><rect x="82" y="20" width="16" height="22"/><path d="M18 14 A17 17 0 0 1 18 48"/><path d="M82 14 A17 17 0 0 0 82 48"/>'
        :'<rect x="2" y="15" width="15" height="32"/><rect x="83" y="15" width="15" height="32"/><rect x="2" y="24" width="6" height="14"/><rect x="92" y="24" width="6" height="14"/><path d="M17 25 A8 8 0 0 1 17 37"/><path d="M83 25 A8 8 0 0 0 83 37"/><path d="M2 5 A3 3 0 0 0 5 2"/><path d="M95 2 A3 3 0 0 0 98 5"/><path d="M98 57 A3 3 0 0 0 95 60"/><path d="M5 60 A3 3 0 0 0 2 57"/>'}
    </g>
    <circle cx="50" cy="31" r=".8" fill="#fff"/>
    ${basquete?'':'<circle cx="12" cy="31" r=".8" fill="#fff"/><circle cx="88" cy="31" r=".8" fill="#fff"/>'}
    <g font-size="3.4" font-weight="800" fill="#fff">
      <rect x="2.5" y="3" width="15" height="6.5" rx="3.25" fill="rgba(0,0,0,.55)"/>
      ${m.home.logo?`<image href="${esc(m.home.logo)}" x="3.5" y="3.7" width="5" height="5"/>`:''}
      <text x="9.5" y="7.6">${esc(m.home.abbr||'')}</text>
      <rect x="82.5" y="3" width="15" height="6.5" rx="3.25" fill="rgba(0,0,0,.55)"/>
      <text x="84" y="7.6">${esc(m.away.abbr||'')}</text>
      ${m.away.logo?`<image href="${esc(m.away.logo)}" x="91.5" y="3.7" width="5" height="5"/>`:''}
    </g>
    <rect x="34" y="3" width="32" height="7.5" rx="3.75" fill="rgba(0,0,0,.45)"/>
    <text x="50" y="8.6" text-anchor="middle" fill="#fff" font-size="4.6" font-weight="800">${m.home.score==null?'':m.home.score} × ${m.away.score==null?'':m.away.score}${m.state==='post'?' · Encerrado':m.state==='in'?' · '+esc(m.clock):''}</text>
    <circle cx="${bx}" cy="${by*0.62}" r="3.4" fill="rgba(255,255,255,.25)"/>
    <circle cx="${bx}" cy="${by*0.62}" r="2.1" fill="#fff" stroke="#0b0f14" stroke-width=".6"/>
  </svg></div>`;
}
function htmlPosse(d){
  const [a,b]=d.stats||[];if(!a||!b)return '';
  const pa=(a.stats||[]).find(x=>x.name==='possessionPct'),pb=(b.stats||[]).find(x=>x.name==='possessionPct');
  if(!pa||!pb)return '';
  const va=parseFloat(String(pa.value).replace(',','.'))||0,vb=parseFloat(String(pb.value).replace(',','.'))||0;
  return `<div class="posse"><div class="posse-nums"><span>${esc(d.match.home.abbr||'')} ${esc(pa.value)}</span>
    <span>Posse de bola</span><span>${esc(pb.value)} ${esc(d.match.away.abbr||'')}</span></div>
    <div class="barra"><i style="width:${va}%"></i><b style="width:${vb}%"></b></div></div>`;
}
function iconeLance(p){
  const t=(p.type||'').toLowerCase();
  if(p.scoring||t.includes('gol'))return '<span class="ico-lance gol">⚽</span>';
  if(t.includes('amarelo'))return '<span class="ico-lance cartao-amarelo"></span>';
  if(t.includes('vermelho'))return '<span class="ico-lance cartao-vermelho"></span>';
  if(t.includes('substitui'))return '<span class="ico-lance">⇄</span>';
  if(t.includes('escanteio'))return '<span class="ico-lance">⚑</span>';
  if(t.includes('defesa'))return '<span class="ico-lance">🧤</span>';
  return '<span class="ico-lance">•</span>';
}
function htmlAoVivo(d){
  const m=d.match;const filtro=store.get('filtroLances','todos');
  let plays=d.plays||[];
  if(filtro==='pontos')plays=plays.filter(p=>p.scoring);
  let ultimoPeriodo=null;let linhas='';
  for(const p of plays.slice(0,filtro==='pontos'?14:40)){
    if(p.period!==ultimoPeriodo){ultimoPeriodo=p.period;
      linhas+=`<div class="separador">${m.sport==='futebol'?(p.period===1?'1º tempo':'2º tempo'):p.period+'º período'}</div>`;}
    const titulo=p.type?(p.player?p.type+' · '+p.player:p.type):'';
    const desc=p.text&&p.text!==p.type&&p.text!==p.player?p.text:'';
    linhas+=`<div class="lance ${p.scoring?'':'comum'}">
      <span class="tempo">${esc(p.clock)}</span>
      <span class="lance-ico">${iconeLance(p)}${p.player?`<button data-jogador="${esc(p.player)}">${fotoJogador({name:p.player,id:p.playerId})}</button>`:''}</span>
      <span>${p.scoring?`<span class="selo">${m.sport==='futebol'?'GOL':'PONTO'}</span> `:''}${titulo?`<b>${esc(titulo)}</b>`:''}${desc?`${titulo?'<br>':''}<small style="color:var(--mut)">${esc(desc)}</small>`:''}</span>
      <span class="placar-momento">${p.scoring&&p.homeScore!=null?p.homeScore+' × '+p.awayScore:(p.teamId===String(m.home.id)?'('+(m.home.abbr||'')+')':p.teamId===String(m.away.id)?'('+(m.away.abbr||'')+')':'')}</span></div>`;
  }
  return bloco('telinha','Telinha do jogo',campoSvg(m,d.plays)+htmlPosse(d))+
    `<div class="filtros"><button data-flance="todos" class="${filtro==='todos'?'ativo':''}">Todos</button>
     <button data-flance="pontos" class="${filtro==='pontos'?'ativo':''}">${m.sport==='futebol'?'Só gols':'Só pontos'}</button></div>`+
    bloco('lances','Lances',linhas||'<div class="vazio">Sem lances ainda.</div>');
}
function ligarLances(raiz){raiz.querySelectorAll('[data-flance]').forEach(b=>b.onclick=()=>{
  store.set('filtroLances',b.dataset.flance);desenharPartida();});}
function htmlStats(d){
  const [a,b]=d.stats||[];
  if(!a||!b)return bloco('stats','Estatísticas','<div class="vazio">Estatísticas ainda não disponíveis.</div>');
  const mapaB=Object.fromEntries(b.stats.map(s=>[s.label,s.value]));
  const linhas=a.stats.filter(s=>mapaB[s.label]!==undefined).map(s=>{
    const va=parseFloat(String(s.value).replace('%',''))||0, vb=parseFloat(String(mapaB[s.label]).replace('%',''))||0;
    const tot=va+vb||1;
    return `<div class="stat-linha"><div class="stat-nums"><span>${esc(s.value)}</span><span>${esc(mapaB[s.label])}</span></div>
      <div class="stat-nome">${esc(s.label)}</div>
      <div class="barra"><i style="width:${va/tot*100}%"></i><b style="width:${vb/tot*100}%"></b></div></div>`;}).join('');
  return bloco('stats',`Estatísticas · ${d.match.home.name} × ${d.match.away.name}`,linhas||'<div class="vazio">Sem estatísticas comparáveis.</div>');
}
function fotoJogador(p){
  const ini=esc((p.name||'?').trim().split(/\s+/).map(x=>x[0]).slice(0,2).join('').toUpperCase());
  const src='/api/foto-jogador?name='+encodeURIComponent(p.name||'')+'&id='+encodeURIComponent(p.id||'')+'&sport='+encodeURIComponent(S.sport||'futebol');
  return `<img src="${src}" alt="" loading="lazy" onerror="this.outerHTML='<span class=sem-foto>${ini}</span>'">`;
}
function linhasFormacao(titulares,formacao){
  const goleiro=titulares.filter(p=>p.grupo==='G'||p.position==='Goleiro');
  const resto=titulares.filter(p=>!(p.grupo==='G'||p.position==='Goleiro'));
  const lf=(formacao||'').split('-').map(Number).filter(n=>n>0);
  let linhas;
  if(lf.length&&lf.reduce((a,b)=>a+b,0)===resto.length){
    linhas=[];let i=0;for(const n of lf){linhas.push(resto.slice(i,i+n));i+=n;}
  }else{
    const porPos={D:[],M:[],F:[],X:[]};
    for(const p of resto)porPos[['D','M','F'].includes(p.grupo)?p.grupo:'X'].push(p);
    linhas=[porPos.D,porPos.M.concat(porPos.X),porPos.F].filter(l=>l.length);
  }
  return [goleiro,...linhas].filter(l=>l.length);
}
function pontoCampo(p){
  const st=p.stats||{};
  const gol=Number(st.totalGoals||0)>0, cartao=Number(st.redCards||0)>0?'vermelho':Number(st.yellowCards||0)>0?'amarelo':'';
  return `<button class="ponto-campo" data-jogador="${esc(p.name)}" title="${esc(p.name)}">
    <span class="ponto-foto">${fotoJogador(p)}${gol?'<i class="selo-gol"></i>':''}${cartao?`<i class="selo-cartao ${cartao}"></i>`:''}${p.jersey?`<i class="selo-num">${esc(p.jersey)}</i>`:''}</span>
    <small>${esc(p.name.split(/\s+/).slice(-1)[0])}</small></button>`;
}
function campinhoEscalacao(d){
  // campinho VERTICAL único: mandante em cima, visitante embaixo espelhado
  const [rh,ra]=d.rosters||[];
  const metade=(r,time,inverter)=>{
    if(!r)return '';
    const titulares=r.roster.filter(p=>p.starter);
    let linhas=linhasFormacao(titulares,r.formation);
    if(inverter)linhas=[...linhas].reverse();
    return `<div class="metade-campo"><span class="pill-time">${time.logo?`<img src="${esc(time.logo)}" alt="">`:''}${esc(time.abbr||time.name)}${r.formation?' · '+esc(r.formation):''}</span>
      ${linhas.map(l=>`<div class="linha-campo">${l.map(pontoCampo).join('')}</div>`).join('')}</div>`;
  };
  return `<div class="campo-escalacao vertical">
    <svg class="campo-linhas" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><g stroke="rgba(255,255,255,.55)" fill="none" stroke-width=".5"><rect x="3" y="3" width="94" height="94" rx="2"/><line x1="3" y1="50" x2="97" y2="50"/><circle cx="50" cy="50" r="11"/><rect x="28" y="3" width="44" height="14"/><rect x="40" y="3" width="20" height="6"/><rect x="28" y="83" width="44" height="14"/><rect x="40" y="91" width="20" height="6"/></g></svg>
    ${metade(rh,d.match.home,false)}${metade(ra,d.match.away,true)}</div>
    <div class="legenda-campo">Toque num jogador pra ver a ficha</div>`;
}
function htmlEscalacao(d){
  const times=[d.match.home,d.match.away];
  const temJogadores=(d.rosters||[]).some(r=>r.roster&&r.roster.length)||(d.players||[]).length;
  if(!temJogadores)
    return bloco('esc','Escalações','<div class="vazio">Escalação e elenco ainda não disponíveis.</div>');
  const oficiais=(d.rosters||[]).length===2&&(d.rosters||[]).every(r=>!r.provavel&&r.roster.some(p=>p.starter));
  let html='';
  if(oficiais)html+=bloco('esc-campo','Escalação no campinho',campinhoEscalacao(d));
  (d.rosters||[]).forEach((r,i)=>{
    const nome=times[i]?times[i].name:'Time';
    const linha=p=>`<button class="jogador-linha" data-jogador="${esc(p.name)}">
      ${fotoJogador(p)}
      <span class="info"><b>${esc(p.name)}</b><small>${esc(p.position)}${p.jersey?' · nº '+esc(p.jersey):''}</small></span>
      ${!r.provavel&&p.stats?`<span class="nota">${fmt1(notaJogador(p.stats))}</span>`:''}</button>`;
    if(r.provavel){
      const grupos=[['Goleiros','G'],['Defensores','D'],['Meias','M'],['Atacantes','F']];
      const usados=new Set();let corpo='<div class="separador">Escalação oficial ainda não saiu — elenco do time</div>';
      for(const [rotulo,g] of grupos){
        const ps=r.roster.filter(p=>p.grupo===g);
        ps.forEach(p=>usados.add(p.id));
        if(ps.length)corpo+=`<div class="separador">${rotulo}</div>`+ps.map(linha).join('');
      }
      const outros=r.roster.filter(p=>!usados.has(p.id));
      if(outros.length)corpo+='<div class="separador">Outros</div>'+outros.map(linha).join('');
      html+=bloco('esc'+i,`${nome} · provável`,corpo);
    }else{
      const titulares=r.roster.filter(p=>p.starter), banco=r.roster.filter(p=>!p.starter);
      // com campinho, lista só o banco (igual ao interno)
      html+=bloco('esc'+i,`${nome}${r.formation?' · '+r.formation:''}`,
        (oficiais?'':titulares.map(linha).join(''))+
        (banco.length?`<div class="separador">Banco</div>`+banco.map(linha).join(''):'')+
        (!titulares.length&&!banco.length?'<div class="vazio">Sem jogadores.</div>':''));
    }
  });
  if(!html){
    (d.players||[]).forEach((t,i)=>{
      const g=t.groups[0];if(!g)return;
      html+=bloco('esc'+i,times[i]?times[i].name:'Time',g.athletes.map(a=>
        `<button class="jogador-linha" data-jogador="${esc(a.name)}" data-stats='${esc(JSON.stringify(g.labels.map((l,j)=>({l,v:a.stats[j]}))))}'>
        ${fotoJogador(a)}
        <span class="info"><b>${esc(a.name)}</b><small>${esc(a.position)}${a.starter?' · titular':''}</small></span>
        <span class="num">${esc(a.stats[0]||'')}</span></button>`).join(''));
    });
  }
  return html;
}
function ligarJogadores(raiz,d){
  raiz.querySelectorAll('[data-jogador]').forEach(b=>b.onclick=()=>{
    const vivo=d&&d.match.state==='in';
    let stats=null;
    if(b.dataset.stats){try{stats=JSON.parse(b.dataset.stats).slice(0,8);}catch(e){}}
    abrirJogador(b.dataset.jogador, vivo?stats:null,
      d?`${d.match.home.name} ${d.match.home.score??''} × ${d.match.away.score??''} ${d.match.away.name} · ${d.match.clock}`:'');
  });
}
function htmlNoticias(news,m){
  const titulo=m?`Últimas notícias · ${m.home.name} e ${m.away.name}`:'Notícias';
  if(!(news||[]).length)return bloco('noticias',titulo,'<div class="vazio">Sem notícias dos times agora.</div>');
  return bloco('noticias',titulo,news.map(n=>`<div class="noticia">
    <a href="${esc(n.link)}" target="_blank" rel="noopener">${esc(n.headline)}</a>
    <small>${esc(n.source)}${n.published?' · '+new Date(n.published).toLocaleDateString('pt-BR'):''}</small>
    ${n.description?`<div style="color:var(--mut)">${esc(n.description)}</div>`:''}</div>`).join(''));
}

/* ---------- análise / projeções / meu objetivo ---------- */
function media(rows,campo,pesoRecencia=true){
  // amostra adaptativa: recência pesa mais; jogos recentes sempre entram
  let soma=0,pesos=0;
  rows.forEach((r,i)=>{const w=pesoRecencia?1+i/rows.length:1;soma+=r[campo]*w;pesos+=w;});
  return pesos?soma/pesos:0;
}
async function htmlAnalise(d){
  const m=d.match;
  const [rh,ra]=await recentesDosDois(d);
  const unidade=m.sport==='futebol'?'gols':'pontos';
  /* Análise nunca vazia: amostra pequena é puxada pra média típica do
     esporte (não inventa forma), e o que foi achado sempre aparece. */
  const BASE={futebol:1.35,basquete:112,'futebol-americano':24,hoquei:3.1,beisebol:4.5,
    handebol:29,volei:22,rugby:24,tenis:12};
  const base=BASE[m.sport]||1.35;
  const ajusta=(rows,campo)=>{
    if(!rows.length)return base;
    const peso=Math.min(1,rows.length/8); // 8+ jogos: média cheia; menos: mistura com a base
    return media(rows,campo)*peso+base*(1-peso);
  };
  const expH=(ajusta(rh,'gf')+ajusta(ra,'ga'))/2, expA=(ajusta(ra,'gf')+ajusta(rh,'ga'))/2;
  const total=expH+expA;
  const fav=expH>expA?m.home.name:expA>expH?m.away.name:'Equilíbrio';
  const amostra=Math.min(rh.length,ra.length);
  const conf=Math.min(92,Math.round((50+Math.abs(expH-expA)*(m.sport==='futebol'?18:2.2))*(amostra>=8?1:amostra>=4?.92:.85)));
  const fontes=[...new Set([...rh,...ra].map(r=>r.fonte).filter(Boolean))];
  const forma=rows=>rows.length?`<span class="forma">${rows.slice(-5).map(r=>`<i class="${r.result}">${r.result}</i>`).join('')}</span>`:'—';
  const atualH=m.home.score||0, atualA=m.away.score||0, atualTotal=atualH+atualA;
  const fim=m.state==='post';
  const projLinha=(rotulo,esperado,atual)=>{
    const bateu=atual>=esperado;
    const cls=fim?(bateu?'bateu':'nao-bateu'):(bateu?'bateu':'');
    const selo=bateu?'✓ bateu':fim?'✕ não bateu':`faltam ${fmt1(esperado-atual)}`;
    return `<div class="proj ${cls}"><div class="cab"><span>${esc(rotulo)}</span>
      <span>${fmt1(esperado)} · ${selo}</span></div>
      <div class="base">agora: ${atual} · faixa provável ${fmt1(esperado*0.7)}–${fmt1(esperado*1.3)}</div>
      <div class="progresso"><i style="width:${Math.min(100,esperado?atual/esperado*100:0)}%"></i></div></div>`;
  };
  const placares=[];
  {const pois0=(l,k)=>Math.exp(-l)*Math.pow(l,k)/[1,1,2,6,24,120,720][k];
   for(let i=0;i<=5;i++)for(let j=0;j<=5;j++)placares.push([pois0(expH,i)*pois0(expA,j),i,j]);
   placares.sort((a,b)=>b[0]-a[0]);}
  const placaresHtml=`<div style="padding:14px;text-align:center">Placares mais prováveis: <b>${
    placares.slice(0,3).map(([pr,i,j])=>`${esc(m.home.abbr||m.home.name)} ${i} × ${j} ${esc(m.away.abbr||m.away.name)} (${Math.round(pr*100)}%)`).join(' · ')}</b></div>`;
  const basico=bloco('analise-basica','Análise do confronto',
    `<div style="padding:14px 14px 4px"><div class="favorito">Favorito pelos números: <span>${esc(fav)}</span></div>
     <div class="barra-prob" id="barra-prob"></div>
     <div class="expectativa">Expectativa de ${unidade}: <b>${esc(m.home.abbr||'')} ${fmt1(expH)} × ${fmt1(expA)} ${esc(m.away.abbr||'')}</b> · total ≈ ${fmt1(total)} ${unidade}</div>
     ${premium?`<div class="pills-premium"><span>Faixa provável total ${fmt1(total*0.7)}–${fmt1(total*1.3)}</span><span>Confiança ${conf>=75?'alta':conf>=60?'média':'baixa'} · ${conf}%</span></div>`
       :`<div class="pill-cadeado">🔒 Faixa provável e confiança no Premium</div>`}
    </div>`);
  // probabilidades (Poisson sobre os gols esperados)
  const pois=(l,k)=>Math.exp(-l)*Math.pow(l,k)/[1,1,2,6,24,120,720,5040,40320][k];
  let pH=0,pE=0,pA=0;
  for(let i=0;i<=8;i++)for(let j=0;j<=8;j++){const pr=pois(expH,i)*pois(expA,j);
    if(i>j)pH+=pr;else if(i<j)pA+=pr;else pE+=pr;}
  const pct=x=>Math.round(x*100)+'%';
  const probabilidades=`<span style="flex:${Math.max(pH,.09)}" class="bp-h">${esc(m.home.abbr||m.home.name)} ${pct(pH)}</span>
       <span style="flex:${Math.max(pE,.09)}" class="bp-e">Empate ${pct(pE)}</span>
       <span style="flex:${Math.max(pA,.09)}" class="bp-a">${esc(m.away.abbr||m.away.name)} ${pct(pA)}</span>`;
  // momentum: lances dos últimos 10 minutos por time
  let momentum='';
  if(m.state==='in'&&m.sport==='futebol'){
    const agora=parseInt(m.clock)||0;
    const recentes=(d.plays||[]).filter(p=>{const mm=parseInt(p.clock);return !isNaN(mm)&&mm>agora-10;});
    const mh=recentes.filter(p=>p.teamId===String(m.home.id)).length;
    const ma=recentes.filter(p=>p.teamId===String(m.away.id)).length;
    const tot=mh+ma||1;
    momentum=bloco('momentum','Momentum · últimos 10 min',
      `<div class="stat-linha"><div class="stat-nums"><span>${esc(m.home.name)}</span><span>${esc(m.away.name)}</span></div>
       <div class="barra"><i style="width:${mh/tot*100}%"></i><b style="width:${ma/tot*100}%"></b></div></div>`);
  }
  const melhores=(m.state!=='pre')?bloco('melhores','Melhores jogadores da partida',htmlDestaques(d)):'';
  /* Projeções completas (bloco que tinha sumido e quebrava a aba Análise
     no carregando eterno): Premium vê tudo; grátis vê placares prováveis
     + prévia borrada com cadeado, igual ao app de dentro. */
  const linhasProj=
    projLinha(`Total de ${unidade}`,total,atualTotal)+
    projLinha(`${m.home.name} — ${unidade}`,expH,atualH)+
    projLinha(`${m.away.name} — ${unidade}`,expA,atualA);
  const completo=bloco('projecoes','Projeções estatísticas',placaresHtml+(premium
    ?linhasProj+
     `<div class="linha-info"><span>${esc(m.home.name)} — últimos jogos</span><b>${forma(rh)}</b></div>`+
     `<div class="linha-info"><span>${esc(m.away.name)} — últimos jogos</span><b>${forma(ra)}</b></div>`
    :`<div class="bloqueio-borrado"><div class="borrado" aria-hidden="true">${linhasProj}</div>
       <div class="bloqueio-centro"><span class="cadeado-circulo">🔒</span>
       <b>Projeções completas no Premium</b>
       <p>Cada estatística projetada por time, com faixa provável, confiança e o verde ✓ / vermelho ✕ do que bateu ao vivo.</p>
       ${contaAtual
         ?'<button class="btn-liberar" onclick="document.querySelector(\'#btn-premium\').click()">👑 Liberar no Premium</button>'
         :'<button class="btn-liberar" onclick="document.querySelector(\'#btn-conta\').click()">Criar conta e ganhar 7 dias grátis</button>'}
       </div></div>`));
  return basico.replace('id="barra-prob"></div>','id="barra-prob">'+probabilidades+'</div>')+momentum+completo+melhores;
}
const ESTATISTICAS_OBJETIVO={futebol:['Gols','Escanteios','Cartões','Chutes','Chutes no gol'],
  basquete:['Pontos','Rebotes','Assistências','Bolas de 3'],default:['Pontos']};
function valorAtualObjetivo(d,o){
  const m=d.match;
  if(!o.estatistica||/gols|pontos/i.test(o.estatistica))
    return o.escopo==='total'?(m.home.score||0)+(m.away.score||0):o.escopo==='home'?(m.home.score||0):(m.away.score||0);
  const [a,b]=d.stats||[];
  const busca=(t)=>{const st=(t&&t.stats||[]).find(x=>x.label.toLowerCase().startsWith(o.estatistica.toLowerCase().slice(0,6)));
    return st?parseFloat(String(st.value).replace(',','.'))||0:0;};
  return o.escopo==='total'?busca(a)+busca(b):o.escopo==='home'?busca(a):busca(b);
}
function htmlObjetivos(d,unidade){
  const m=d.match;const lista=objetivos[m.id]||[];
  const linhas=lista.map((o,i)=>{
    const agora=valorAtualObjetivo(d,o);const bateu=agora>=o.alvo;const fim=m.state==='post';
    return `<div class="proj ${bateu?'bateu':fim?'nao-bateu':''}"><div class="cab">
      <span>${esc(o.estatistica||unidade)} · ${esc(o.rotulo)}: ${o.alvo}</span><span>${bateu?'✓ bateu':fim?'✕ não bateu':'faltam '+(o.alvo-agora)}</span></div>
      <div class="progresso"><i style="width:${Math.min(100,agora/o.alvo*100)}%"></i></div>
      <button data-del-obj="${i}" style="color:var(--mut);font-size:12px;margin-top:6px">remover</button></div>`;
  }).join('');
  const podeCriar=premium||lista.length<1;
  const stats=ESTATISTICAS_OBJETIVO[m.sport]||ESTATISTICAS_OBJETIVO.default;
  const aberto=store.get('objetivoAberto',true);
  const form=podeCriar?`<div class="objetivo-form">
      <label>ESTATÍSTICA</label>
      <div class="seletor" id="obj-estatistica" data-valor="${esc(stats[0])}">
        <button type="button" class="seletor-btn"><span>${esc(stats[0])}</span><i>▾</i></button>
        <div class="seletor-menu" hidden>${stats.map((x,i)=>`<button type="button" data-valor="${esc(x)}" class="${i===0?'ativo':''}">${esc(x)}</button>`).join('')}</div>
      </div>
      <div class="segmentado" id="obj-escopo">
        <button type="button" data-valor="total" class="ativo">Jogo todo</button>
        <button type="button" data-valor="home">${esc(m.home.abbr||m.home.name)}</button>
        <button type="button" data-valor="away">${esc(m.away.abbr||m.away.name)}</button>
      </div>
      <label>NÚMERO-OBJETIVO</label>
      <div class="row"><input id="obj-alvo" type="number" min="1" placeholder="Ex.: 3">
      <button class="btn-verde" id="obj-add">Acompanhar</button></div></div>`
    :cadeadoHtml('No grátis é 1 objetivo por partida. Premium é ilimitado.');
  return `<section class="bloco"><div class="bloco-cab"><span>Meu objetivo nesta partida</span>
    <span><button class="btn-fechar-obj" id="obj-toggle">${aberto?'Fechar':'+ Objetivo'}</button>
    <button class="setinha" data-recolher="objetivos" aria-label="Minimizar">${recolhidos.objetivos?'⌄':'⌃'}</button></span></div>
    ${recolhidos.objetivos?'':`<div class="cartao">${linhas}${aberto?form:''}</div>`}</section>`;
}
function ligarSeletor(sel){
  if(!sel)return;
  const btn=sel.querySelector('.seletor-btn'),menu=sel.querySelector('.seletor-menu');
  btn.onclick=e=>{e.stopPropagation();menu.hidden=!menu.hidden;sel.classList.toggle('aberto',!menu.hidden);};
  menu.querySelectorAll('button').forEach(o=>o.onclick=()=>{
    sel.dataset.valor=o.dataset.valor;btn.querySelector('span').textContent=o.textContent;
    menu.querySelectorAll('button').forEach(x=>x.classList.toggle('ativo',x===o));
    menu.hidden=true;sel.classList.remove('aberto');});
}
function ligarObjetivos(d){
  const m=d.match;
  document.querySelectorAll('[data-del-obj]').forEach(b=>b.onclick=()=>{
    objetivos[m.id].splice(Number(b.dataset.delObj),1);store.set('objetivos',objetivos);desenharPartida();});
  const tog=$('#obj-toggle');
  if(tog)tog.onclick=()=>{store.set('objetivoAberto',!store.get('objetivoAberto',true));desenharPartida();};
  ligarSeletor($('#obj-estatistica'));
  let escopo='total';
  document.querySelectorAll('#obj-escopo button').forEach(b=>b.onclick=()=>{
    escopo=b.dataset.valor;
    document.querySelectorAll('#obj-escopo button').forEach(x=>x.classList.toggle('ativo',x===b));});
  const add=$('#obj-add');if(!add)return;
  add.onclick=()=>{
    const alvo=Number($('#obj-alvo').value);if(!alvo)return;
    const estatistica=$('#obj-estatistica').dataset.valor;
    const rotulo=escopo==='total'?'Jogo todo':escopo==='home'?m.home.name:m.away.name;
    (objetivos[m.id]=objetivos[m.id]||[]).push({rotulo,alvo,escopo,estatistica});
    store.set('objetivos',objetivos);desenharPartida();
  };
}

/* ---------- página do clube ---------- */
async function telaClube(){
  const app=$('#app');const {sport,league,id}=S.club;
  app.innerHTML=carregando();
  try{
    const anoAtual=new Date().getFullYear();
    const season=S.seasonOffset?anoAtual-S.seasonOffset:null;
    const d=await api(`/api/team?sport=${sport}&league=${league}&id=${id}${season?'&season='+season:''}`);
    cacheCliente.clube=d;
    const tabs=[['temporada','Temporada'],['elenco','Elenco'],['noticias','Notícias'],['sobre','Sobre']];
    app.innerHTML=`<button class="voltar" onclick="history.back()">‹ Voltar</button>
      ${bloco('clube-topo','Clube',`<div class="placar-topo">
        ${d.team.logo?`<img src="${esc(d.team.logo)}" alt="" style="width:72px;height:72px;object-fit:contain">`:''}
        <h2 style="margin:8px 0 2px">${esc(d.team.name)}</h2>
        <div style="color:var(--mut)">${esc(d.team.standingSummary||d.team.record||'')}</div></div>`)}
      <div class="mini-aba">${tabs.map(([v,l])=>`<button data-ctab="${v}" class="${S.clubTab===v?'ativo':''}">${l}</button>`).join('')}</div>
      <div id="clube-conteudo"></div>`;
    document.querySelectorAll('[data-ctab]').forEach(b=>b.onclick=()=>{S.clubTab=b.dataset.ctab;salvar();telaClube();});
    const c=$('#clube-conteudo');
    if(S.clubTab==='temporada'){
      const seletor=`<div class="filtros">${[0,1,2,3].map(n=>
        `<button data-season="${n}" class="${S.seasonOffset===n?'ativo':''}">${n===0?'Atual':n+' atrás'}</button>`).join('')}</div>`;
      c.innerHTML=seletor+bloco('clube-jogos','Jogos da temporada',
        d.matches.length?d.matches.map(cartaoJogo).join(''):'<div class="vazio">Sem jogos nesta temporada.</div>');
      document.querySelectorAll('[data-season]').forEach(b=>b.onclick=()=>{S.seasonOffset=Number(b.dataset.season);salvar();telaClube();});
      ligarJogos(c);
    }else if(S.clubTab==='elenco'){
      const salarios=d.roster.filter(p=>p.salary);
      const valores=premium
        ?(salarios.length?`<div class="linha-info"><span>Folha salarial</span><b>${salarios.length} jogadores com salário publicado</b></div>`
          :'<div class="linha-info"><span>Valor de mercado do elenco</span><b id="valor-elenco">${bolinhas()}</b></div>')
        :cadeadoHtml('Valores do elenco são do Premium.');
      c.innerHTML=bloco('valores','Valores',valores)+
        bloco('elenco',`Elenco (${d.roster.length})`,d.roster.length?d.roster.map(p=>
          `<button class="jogador-linha" data-jogador="${esc(p.name)}">
           ${fotoJogador(p)}
           <span class="info"><b>${esc(p.name)}</b><small>${esc(p.position)}${p.age?' · '+p.age+' anos':''}${p.height?' · '+esc(p.height):''}${p.weight?' · '+esc(p.weight):''}</small></span>
           ${p.salary&&premium?`<span class="num" style="font-size:14px">${esc(p.salary)}</span>`:''}</button>`).join('')
          :'<div class="vazio">Elenco ainda não disponível.</div>');
      ligarJogadores(c,null);
      if(premium&&!salarios.length)buscarValorElenco(d.team.name);
    }else if(S.clubTab==='noticias'){c.innerHTML=htmlNoticias(d.news);}
    else{
      c.innerHTML=bloco('sobre','Sobre',
        [['Estádio',d.team.venue],['Cidade',d.team.location],['Campanha',d.team.record],['Posição',d.team.standingSummary]]
        .filter(x=>x[1]).map(x=>`<div class="linha-info"><span>${x[0]}</span><b>${esc(x[1])}</b></div>`).join('')+
        (d.team.links||[]).map(l=>`<div class="linha-info"><span>Link oficial</span><b><a href="${esc(l.href)}" target="_blank" rel="noopener" style="color:var(--verde)">${esc(l.text||l.href)}</a></b></div>`).join(''));
    }
  }catch(e){app.innerHTML='<div class="vazio">Não consegui abrir o clube. <button class="btn-verde" onclick="render()">Tentar de novo</button></div>';}
}
async function buscarValorElenco(nome){
  for(let i=0;i<60;i++){
    try{const v=await api('/api/player-value?name='+encodeURIComponent(nome));
      const el=$('#valor-elenco');if(!el)return;
      if(!v.pending){el.textContent=v.value+' ('+v.source+')';return;}
    }catch(e){}
    await new Promise(r=>setTimeout(r,5000));
    if(!$('#valor-elenco'))return;
  }
}

/* ---------- render principal + relógio de 1s ---------- */
function render(manterScroll=true){
  renderTopo();salvar();
  clearInterval(timer);
  const tick=()=>{
    if(S.view==='lista'&&S.aba==='jogos'&&$('#lista-jogos'))atualizarJogos();
    else if(S.view==='partida'&&partidaAtual&&partidaAtual.match.state==='in')telaPartida();
  };
  timer=setInterval(tick,1000);
  if(S.view==='partida')return telaPartida();
  if(S.view==='clube')return telaClube();
  if(S.aba==='tabelas')return telaTabelas();
  if(S.aba==='meus')return telaMeus();
  if(S.aba==='busca')return telaBusca();
  return telaJogos();
}
window.addEventListener('scroll',()=>{clearTimeout(window._st);window._st=setTimeout(salvar,300);},{passive:true});
(async()=>{
  try{SPORTS=(await api('/api/sports')).sports;}catch(e){SPORTS=[];}
  relogioAtualizado();
  history.replaceState({n:0},'');
  /* Reabriu direto numa partida/clube/aba (estado restaurado): empurra uma
     entrada no histórico pra o voltar do celular cair na lista, não sair
     do site. Na lista de jogos não empurra — voltar sai, como esperado. */
  if(S.view==='partida'||S.view==='clube'||S.aba!=='jogos')
    history.pushState({n:1,restaurado:true},'');
  aplicarConta(contaAtual);          // abre já com o estado salvo da conta
  atualizarConta().then(()=>render(false)); // confere teste/validade no servidor
  await render();
  const st=store.get('estado',{});if(st.scroll)window.scrollTo(0,st.scroll);
  if('serviceWorker'in navigator){try{
    // força a troca quando sai versão nova: confere update ao abrir e
    // recarrega uma vez quando o SW novo assume (sem loop)
    let recarregou=false;
    navigator.serviceWorker.addEventListener('controllerchange',()=>{
      if(recarregou||sessionStorage.getItem('sw-trocou'))return;
      recarregou=true;sessionStorage.setItem('sw-trocou','1');location.reload();});
    const reg=await navigator.serviceWorker.register('sw.js');
    reg.update().catch(()=>{});
  }catch(e){}}
})();
