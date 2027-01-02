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

/* ---------- período + relógio do jogo, bem esclarecido ----------
   Antes era só o relógio solto ("6:36", "0.0") sem dizer o quarto/
   período/tempo — pedido do Flávio: marcar período E tempo em todos
   os esportes, no placar, na telinha, na lista e em cada lance. */
function rotuloPeriodo(sport,period){
  const n=Number(period)||0;if(!n)return '';
  if(sport==='futebol')return n<=2?n+'º tempo':n<=4?(n-2)+'º tempo da prorrogação':'Pênaltis';
  if(sport==='basquete'||sport==='futebol-americano')
    return n<=4?n+'º quarto':'Prorrogação'+(n>5?' '+(n-4):'');
  if(sport==='hoquei')return n<=3?n+'º período':'Prorrogação';
  if(sport==='beisebol')return n+'ª entrada';
  if(sport==='tenis'||sport==='volei')return n+'º set';
  return n+'º tempo'; // handebol, rugby
}
function rotuloPeriodoCurto(sport,period){
  const n=Number(period)||0;if(!n)return '';
  if(sport==='basquete'||sport==='futebol-americano')return n<=4?n+'ºQ':'OT';
  if(sport==='hoquei')return n<=3?n+'ºP':'OT';
  if(sport==='beisebol')return n+'ª';
  if(sport==='tenis'||sport==='volei')return n+'º set';
  if(sport==='futebol')return n<=2?n+'ºT':n<=4?'Prorr.':'Pên.';
  return n+'ºT';
}
/* segundos do relógio da fonte: "6:36", "19.7", "67'", "45'+2'" */
function segDoRelogio(clock){
  const c=String(clock||'').trim();let m;
  if(m=c.match(/^(\d+):(\d{2})(?:\.(\d))?$/))return Number(m[1])*60+Number(m[2]);
  if(m=c.match(/^(\d+)\.(\d)$/))return Number(m[1]);
  if(m=c.match(/^(\d+)\+?(\d*)'?$/))return (Number(m[1])+(Number(m[2])||0))*60;
  return null;
}
const fmtRelogio=seg=>{seg=Math.max(0,Math.round(seg));
  return Math.floor(seg/60)+':'+String(seg%60).padStart(2,'0');};
/* Relógio local suave: ancora no relógio da fonte e anda segundo a
   segundo aqui, sem esperar a próxima resposta (era o "relógio pulando
   na porrada": parado 3-5s e depois saltava). Reancora só quando a
   fonte discorda de verdade (>2s ou período novo) — fonte atrasada
   não faz o relógio voltar pra trás. */
const _ancorasRelogio=new Map(); // por jogo: lista e partida não se atropelam
function ancorarRelogio(m){
  if(!m||m.state!=='in')return;
  const seg=segDoRelogio(m.clock);
  const conta=['basquete','futebol-americano','hoquei'].includes(m.sport)?-1:1;
  let parado=/intervalo|halftime|\bINT\b/i.test(m.statusText||'')
    ||['tenis','volei','beisebol'].includes(m.sport)||seg==null;
  const prev=_ancorasRelogio.get(String(m.id));
  const agora=Date.now();
  /* relógio da fonte parado (tempo técnico/falta): mesmo valor por 3s+
     = parado de verdade; contar local e depois voltar era o pulo */
  if(prev&&prev.period===m.period&&seg!=null&&seg===prev.serverSeg
     &&agora-prev.serverAt>4000){
    parado=true;
    /* congela onde o relógio local chegou, não volta pro valor da fonte */
    if(!prev.parado)seg=prev.seg+conta*(agora-prev.at)/1000;
    else seg=prev.seg;
  }
  if(prev&&prev.period===m.period&&!parado&&!prev.parado&&seg!=null){
    const previsto=prev.seg+conta*(agora-prev.at)/1000;
    if(Math.abs(previsto-seg)<=2.5)return; // segue o local, sem pulo
    if(conta<0&&seg>previsto&&seg-previsto<=4)return; // fonte atrasada
    if(conta>0&&seg<previsto&&previsto-seg<=4)return;
  }
  const segFonte=segDoRelogio(m.clock);
  _ancorasRelogio.set(String(m.id),{sport:m.sport,period:m.period,seg,conta,parado,
    at:agora,serverSeg:segFonte,
    serverAt:prev&&prev.serverSeg===segFonte&&prev.period===m.period?prev.serverAt:agora});
}
function relogioLocal(m){
  const a=_ancorasRelogio.get(String(m.id));
  if(!a||a.parado||a.seg==null)return null;
  let seg=a.seg+a.conta*(Date.now()-a.at)/1000;
  if(a.conta<0)seg=Math.max(0,seg);
  return fmtRelogio(seg);
}
/* "2º quarto · 6:36" / "2º tempo · 67:23" / "Intervalo" / "2º set · 4×3" */
function tempoJogo(m){
  if(!m||m.state!=='in')return '';
  if(/intervalo|halftime|\bINT\b/i.test(m.statusText||''))return 'Intervalo';
  const per=rotuloPeriodo(m.sport,m.period);
  if(m.sport==='tenis'||m.sport==='volei'){
    const sets=(m.home&&m.home.sets)||[];
    const atual=m.period&&sets[m.period-1]!=null
      ?sets[m.period-1]+'×'+(((m.away||{}).sets||[])[m.period-1]??''):'';
    return [per,atual||m.clock].filter(Boolean).join(' · ')||'Ao vivo';
  }
  if(m.sport==='beisebol'){
    const st=String(m.statusText||'');
    const metade=/top|alta/i.test(st)?'alta':/bot|baixa/i.test(st)?'baixa':'';
    return [per,metade].filter(Boolean).join(' · ')||'Ao vivo';
  }
  const rel=relogioLocal(m)||(segDoRelogio(m.clock)!=null?fmtRelogio(segDoRelogio(m.clock)):m.clock);
  return [per,rel].filter(Boolean).join(' · ')||m.statusText||'Ao vivo';
}
/* Lista: período abreviado em duas linhas centradas na coluna do
   tempo ("● 3ºQ" / "6:49", "● 2ºT" / "67'") — o texto inteiro
   ("3º quarto · 6:49") não cabia nos 64px e sobrepunha os escudos.
   Placar e telinha seguem com o período por extenso, onde há espaço. */
function tempoJogoCurto(m){
  if(!m||m.state!=='in')return '';
  if(/intervalo|halftime|\bINT\b/i.test(m.statusText||''))return 'Intervalo';
  const per=rotuloPeriodoCurto(m.sport,m.period);
  if(m.sport==='tenis'||m.sport==='volei'){
    const sets=(m.home&&m.home.sets)||[];
    const atual=m.period&&sets[m.period-1]!=null
      ?sets[m.period-1]+'×'+(((m.away||{}).sets||[])[m.period-1]??''):'' ;
    return '● '+[per,atual||m.clock].filter(Boolean).join('\n');
  }
  if(m.sport==='beisebol'){
    const st=String(m.statusText||'');
    const metade=/top|alta/i.test(st)?'alta':/bot|baixa/i.test(st)?'baixa':'';
    return '● '+([per,metade].filter(Boolean).join('\n')||'Ao vivo');
  }
  let rel;
  if(['futebol','handebol','rugby'].includes(m.sport)){
    const acrescimo=String(m.clock||'').match(/^(\d+)'?\+(\d+)/);
    const local=relogioLocal(m);
    const seg=segDoRelogio(m.clock);
    const min=local?parseInt(local):(seg!=null?Math.floor(seg/60):null);
    rel=acrescimo?acrescimo[1]+'+'+acrescimo[2]+"'":(min!=null?min+"'":m.clock);
  }else{
    rel=relogioLocal(m)||(segDoRelogio(m.clock)!=null?fmtRelogio(segDoRelogio(m.clock)):m.clock);
  }
  return '● '+([per,rel].filter(Boolean).join('\n')||m.statusText||'Ao vivo');
}
/* anda o relógio na tela a cada 250ms mexendo só no texto — sem
   redesenhar nada (redesenho era o tremor) */
setInterval(()=>{
  if(S.view!=='partida'||!partidaAtual||partidaAtual.match.state!=='in')return;
  const txt=tempoJogo(partidaAtual.match);
  const vivoEl=document.querySelector('.status-jogo .vivo');
  if(vivoEl)vivoEl.childNodes.forEach(n=>{if(n.nodeType===3&&n.textContent!==txt)n.textContent=txt;});
  const tel=document.querySelector('.telinha-placar');
  if(tel)tel.childNodes.forEach(n=>{if(n.nodeType===3&&n.textContent.includes('·')){
    const novo=n.textContent.replace(/·.*$/,'· '+txt);
    if(n.textContent!==novo)n.textContent=novo;}});
},250);

function hoje(){const d=new Date();return d.toLocaleDateString('en-CA',{timeZone:'America/Boa_Vista'});}
function salvar(){store.set('estado',{sport:S.sport,aba:S.aba,date:S.date,filtro:S.filtro,view:S.view,
  match:S.match,matchTab:S.matchTab,club:S.club,clubTab:S.clubTab,seasonOffset:S.seasonOffset,busca:S.busca,
  scroll:window.scrollY});}
function api(path,timeoutMs,signalExterno){
  /* Timeout sempre: busca pendurada sem teto travava a trava antiga
     (buscandoJogos/buscandoPartida) e nenhum clique seguinte andava —
     era o "bugando quando clica em um depois outro botão". */
  const ctl=new AbortController();
  const teto=setTimeout(()=>ctl.abort(new Error('tempo esgotado')),timeoutMs||12000);
  if(signalExterno){
    if(signalExterno.aborted)ctl.abort(signalExterno.reason);
    else signalExterno.addEventListener('abort',()=>ctl.abort(signalExterno.reason),{once:true});
  }
  return fetch(path,{signal:ctl.signal})
    .then(r=>{if(!r.ok)throw new Error('HTTP '+r.status);return r.json();})
    .finally(()=>clearTimeout(teto));
}
const ehAbort=e=>!!e&&(e.name==='AbortError'||/aborted|tempo esgotado/i.test(String(e.message||e)));
/* Canal de busca por tela: clicar em outro botão CANCELA a busca
   anterior e começa a nova na hora, em vez de esperar ela terminar
   (a trava booleana antiga fazia o clique novo voltar sem fazer nada
   e a resposta velha era descartada — tela presa, só refresh resolvia).
   Mesma chave já em andamento = não duplica (tick de 1s). */
const canaisBusca={};
function canalBusca(nome,chave){
  const atual=canaisBusca[nome];
  if(atual&&atual.chave===chave&&!atual.ctl.signal.aborted)return null;
  if(atual)atual.ctl.abort();
  const ctl=new AbortController();
  const seq=(atual?atual.seq:0)+1;
  canaisBusca[nome]={chave,ctl,seq};
  return {signal:ctl.signal,
    atual:()=>!!canaisBusca[nome]&&canaisBusca[nome].seq===seq,
    concluir:()=>{if(canaisBusca[nome]&&canaisBusca[nome].seq===seq)delete canaisBusca[nome];}};
}
function hora(iso){return new Date(iso).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit',timeZone:'America/Boa_Vista'});}
function diaLabel(iso){const d=new Date(iso+'T12:00:00');const h=hoje();
  if(iso===h)return'Jogos de hoje';const ontem=new Date(Date.now()-864e5).toLocaleDateString('en-CA',{timeZone:'America/Boa_Vista'});
  if(iso===ontem)return'Jogos de ontem';const amanha=new Date(Date.now()+864e5).toLocaleDateString('en-CA',{timeZone:'America/Boa_Vista'});
  if(iso===amanha)return'Jogos de amanhã';
  return d.toLocaleDateString('pt-BR',{weekday:'long',day:'2-digit',month:'2-digit'});}
const fmt1=n=>{const v=Number(n);return (Number.isFinite(v)?v:0).toFixed(1).replace('.',',');};
/* Posição sempre em PT na tela (ficha, escalação, desfalques,
   destaques, elenco) — defesa mesmo se a API mandar EN. */
/* Nome da posição como a fonte manda (EN da ESPN/TheSportsDB, PT do
   365scores) -> PT, POR ESPORTE: "Center" é Pivô no basquete, Centro no
   hóquei e Center no futebol americano; "Centre Back" é Zagueiro no
   futebol e Central no handebol. Sem isso a ficha mostrava
   POSIÇÃO "Point Guard". */
const POS_NOME_PT={
 futebol:{'goalkeeper':'Goleiro','defender':'Defensor','centre-back':'Zagueiro','center-back':'Zagueiro',
  'centre back':'Zagueiro','center back':'Zagueiro','left-back':'Lateral esquerdo','right-back':'Lateral direito',
  'left back':'Lateral esquerdo','right back':'Lateral direito','wing-back':'Ala','left wing-back':'Ala esquerdo',
  'right wing-back':'Ala direito','defensive midfield':'Volante','defensive midfielder':'Volante',
  'central midfield':'Meia central','central midfielder':'Meia central','attacking midfield':'Meia-atacante',
  'attacking midfielder':'Meia-atacante','left midfield':'Meia esquerda','right midfield':'Meia direita',
  'midfielder':'Meia','midfield':'Meia','left wing':'Ponta esquerda','right wing':'Ponta direita',
  'winger':'Ponta','forward':'Atacante','striker':'Atacante','centre-forward':'Centroavante',
  'center-forward':'Centroavante','centre forward':'Centroavante','center forward':'Centroavante',
  'second striker':'Segundo atacante','substitute':'Reserva'},
 basquete:{'point guard':'Armador','shooting guard':'Ala-armador','small forward':'Ala',
  'power forward':'Ala-pivô','center':'Pivô','centre':'Pivô','guard':'Armador/ala-armador',
  'forward':'Ala','guard-forward':'Armador/ala','forward-guard':'Ala/armador',
  'forward-center':'Ala-pivô','center-forward':'Pivô/ala','ala armador':'Ala-armador','ala pivô':'Ala-pivô'},
 'futebol-americano':{'quarterback':'Quarterback','running back':'Running back','fullback':'Fullback',
  'wide receiver':'Wide receiver','tight end':'Tight end','offensive lineman':'Linha ofensiva',
  'offensive line':'Linha ofensiva','offensive tackle':'Tackle ofensivo','offensive guard':'Guard ofensivo',
  'center':'Center','defensive lineman':'Linha defensiva','defensive line':'Linha defensiva',
  'defensive end':'Defensive end','defensive tackle':'Defensive tackle','linebacker':'Linebacker',
  'inside linebacker':'Linebacker interno','outside linebacker':'Linebacker externo',
  'cornerback':'Cornerback','safety':'Safety','strong safety':'Strong safety','free safety':'Free safety',
  'defensive back':'Defensive back','kicker':'Kicker','placekicker':'Kicker','punter':'Punter',
  'long snapper':'Long snapper'},
 hoquei:{'goaltender':'Goleiro','goalie':'Goleiro','goalkeeper':'Goleiro','defenseman':'Defensor',
  'defenceman':'Defensor','defender':'Defensor','left defense':'Defensor esquerdo',
  'right defense':'Defensor direito','center':'Centro','centre':'Centro','left wing':'Ponta esquerda',
  'right wing':'Ponta direita','winger':'Ponta','forward':'Atacante'},
 beisebol:{'pitcher':'Arremessador','starting pitcher':'Arremessador titular',
  'relief pitcher':'Arremessador reserva','closer':'Arremessador','catcher':'Receptor',
  'first baseman':'Primeira base','second baseman':'Segunda base','third baseman':'Terceira base',
  'shortstop':'Interbases','infielder':'Campo interno','outfielder':'Campo externo',
  'left fielder':'Campo esquerdo','center fielder':'Campo central','centre fielder':'Campo central',
  'right fielder':'Campo direito','designated hitter':'Rebatedor designado','utility':'Utilitário'},
 handebol:{'goalkeeper':'Goleiro','left wing':'Ponta esquerda','right wing':'Ponta direita',
  'left back':'Lateral esquerdo','right back':'Lateral direito','centre back':'Central',
  'center back':'Central','centre-back':'Central','center-back':'Central','pivot':'Pivô',
  'line player':'Pivô','back':'Lateral','winger':'Ponta'},
 rugby:{'prop':'Pilar','loosehead prop':'Pilar','tighthead prop':'Pilar','hooker':'Hooker',
  'lock':'Segunda linha','second row':'Segunda linha','flanker':'Asa','blindside flanker':'Asa',
  'openside flanker':'Asa','number eight':'Oitavo','no. 8':'Oitavo','scrum-half':'Scrum-half',
  'scrum half':'Scrum-half','fly-half':'Abertura','fly half':'Abertura','inside centre':'Centro',
  'outside centre':'Centro','inside center':'Centro','outside center':'Centro','centre':'Centro',
  'center':'Centro','wing':'Ponta','winger':'Ponta','fullback':'Fullback','forward':'Avançado','back':'Linha'},
 volei:{'setter':'Levantador','opposite':'Oposto','opposite hitter':'Oposto','outside hitter':'Ponteiro',
  'wing spiker':'Ponteiro','middle blocker':'Central','libero':'Líbero','defensive specialist':'Especialista defensivo'},
 tenis:{'singles':'Simples','doubles':'Duplas'}};
const ESPORTE_ALIAS_POS={soccer:'futebol',football:'futebol-americano',basketball:'basquete',
 hockey:'hoquei','ice hockey':'hoquei',baseball:'beisebol',handball:'handebol',volleyball:'volei',tennis:'tenis'};
const SIGLA_POS_PT={PG:'Armador',SG:'Ala-armador',SF:'Ala',PF:'Ala-pivô',GK:'Goleiro',
 QB:'Quarterback',WR:'Wide receiver',TE:'Tight end',RB:'Running back',DH:'Rebatedor designado',
 SS:'Interbases',OP:'Oposto',OH:'Ponteiro',MB:'Central',PV:'Pivô',SH:'Scrum-half',FH:'Abertura'};
function traduzPosicao(sport,valor){
  const bruto=String(valor||'').trim();if(!bruto)return '';
  const esp=ESPORTE_ALIAS_POS[String(sport||'').toLowerCase()]||sport;
    if(SIGLA_POS_PT[bruto]&&bruto!=='SS'||(bruto==='SS'&&esp==='beisebol'))return SIGLA_POS_PT[bruto];
  const chave=bruto.toLowerCase();
  const mapa=POS_NOME_PT[esp]||{};
  if(mapa[chave])return mapa[chave];
  if(!esp||!POS_NOME_PT[esp]){ // esporte desconhecido: só traduz nome sem ambiguidade
    const achados=[...new Set(Object.values(POS_NOME_PT).map(m=>m[chave]).filter(Boolean))];
    if(achados.length===1)return achados[0];
  }
  if(bruto.includes('/')){ // ex.: Guard/Forward
    const partes=bruto.split('/').map(p=>traduzPosicao(esp,p));
    if(partes.every((p,i)=>p&&p!==bruto.split('/')[i].trim()))return partes.join('/');
  }
  if(/^[A-Z0-9-]{1,5}$/.test(bruto))return ''; // sigla crua sem tradução não vai pra tela
  return bruto; // já em PT (365scores) ou termo consagrado
}
const carregando=()=>'<div class="carregando" role="status" aria-label="Carregando"><span class="bolinhas"><i></i><i></i><i></i></span>Carregando</div>';
const bolinhas=()=>'<span class="bolinhas" role="status" aria-label="Carregando"><i></i><i></i><i></i></span>';
function toast(msg){const t=$('#toast');t.textContent=msg;t.hidden=false;clearTimeout(t._h);t._h=setTimeout(()=>t.hidden=true,6000);
  if(navigator.vibrate)navigator.vibrate([120,60,120]);}
function notificar(titulo,corpo){toast(titulo+' — '+corpo);
  if(avisos&&'Notification'in window&&Notification.permission==='granted'){try{new Notification(titulo,{body:corpo,icon:'icon-192.png'});}catch(e){}}}

/* ---------- navegação / voltar do celular ----------
   Cada entrada do histórico guarda a foto da tela (esporte, aba, partida).
   Antes era só {n:Date.now()} e o popstate adivinhava pelo estado atual:
   trocar de esporte dentro da partida empurrava uma entrada "lista" e o
   voltar caía nela sem fazer nada — tela presa no jogo, Voltar morto. */
function fotoNav(){return {sport:S.sport,aba:S.aba,date:S.date,filtro:S.filtro,view:S.view,
  match:S.match,matchTab:S.matchTab,club:S.club,clubTab:S.clubTab,
  seasonOffset:S.seasonOffset,busca:S.busca};}
function empurrar(extra){history.pushState(Object.assign(fotoNav(),extra||{}),'');salvar();}
window.addEventListener('popstate',e=>{
  const st=e.state;
  if(!$('#modal').hidden&&!(st&&st.modal)){fecharModal(true);return;}
  if(st&&st.view){Object.assign(S,{sport:st.sport,aba:st.aba,date:st.date,filtro:st.filtro,
    view:st.view,match:st.match,matchTab:st.matchTab,club:st.club,clubTab:st.clubTab,
    seasonOffset:st.seasonOffset,busca:st.busca});
    render();window.scrollTo(0,0);return;}
  if(S.view==='partida'||S.view==='clube'){S.view='lista';render();return;}
  if(S.aba!=='jogos'){S.aba='jogos';render();return;}
});
function ir(view,extra){Object.assign(S,extra||{});S.view=view;empurrar();render();window.scrollTo(0,0);}

/* ---------- blocos com setinha ---------- */
function bloco(id,titulo,conteudo,opts){
  const rec=!!recolhidos[id];const dentro=opts&&opts.dentro;
  const setinha=`<button class="setinha ${titulo?'':'setinha-abs'}" data-recolher="${esc(id)}" aria-label="${rec?'Expandir':'Minimizar'}" aria-expanded="${!rec}">${rec?'⌄':'⌃'}</button>`;
  const tituloHtml=(opts&&opts.tituloHtml)||esc(titulo);
  if(dentro)return `<section class="bloco" data-bloco="${esc(id)}"><div class="cartao cartao-dentro ${(opts&&opts.classe)||''}">
    <div class="bloco-cab dentro" data-recolher-linha="${esc(id)}"><span>${tituloHtml}</span>${(opts&&opts.extra)||''}${setinha}</div>
    ${rec?'':conteudo}</div></section>`;
  return `<section class="bloco" data-bloco="${esc(id)}">${titulo?`<div class="bloco-cab" data-recolher-linha="${esc(id)}"><span>${tituloHtml}</span>${(opts&&opts.extra)||''}${setinha}</div>`:setinha}
    ${rec?'':`<div class="cartao ${(opts&&opts.classe)||''}">${conteudo}</div>`}</section>`;
}
document.addEventListener('click',e=>{
  /* Minimizar/expandir clicando em QUALQUER ponto da linha do título,
     não só na setinha (pedido dele). Botão/link dentro da linha (ex.:
     "+ Objetivo") continua sendo dele, não recolhe o bloco. */
  let b=e.target.closest('[data-recolher]');
  if(!b){
    const linha=e.target.closest('[data-recolher-linha]');
    if(!linha||e.target.closest('button,a,input,select,textarea'))return;
    b=linha.querySelector('[data-recolher]');if(!b)return;
  }
  const id=b.dataset.recolher;
  recolhidos[id]=!recolhidos[id];store.set('recolhidos',recolhidos);
  /* Minimizar/expandir SEM redesenhar a tela: só esconde/mostra o conteúdo
     do bloco no lugar — a posição da tela fica onde ele tá, sem pular. */
  const sec=b.closest('.bloco');
  const conteudo=sec&&(sec.querySelector(':scope > .cartao:not(.cartao-dentro)')
    ||sec.querySelector('.cartao-dentro > :not(.bloco-cab)'));
  if(sec&&conteudo&&sec.querySelectorAll('.cartao-dentro > :not(.bloco-cab), :scope > .cartao').length){
    const alvo=sec.querySelector('.cartao-dentro')
      ?[...sec.querySelector('.cartao-dentro').children].filter(el=>!el.classList.contains('bloco-cab'))
      :[conteudo];
    if(alvo.length){alvo.forEach(el=>{el.style.display=recolhidos[id]?'none':'';});
      b.textContent=recolhidos[id]?'⌄':'⌃';
      b.setAttribute('aria-expanded',String(!recolhidos[id]));
      b.setAttribute('aria-label',recolhidos[id]?'Expandir':'Minimizar');return;}
  }
  /* Expandindo bloco que nasceu recolhido (conteúdo fora do DOM):
     redesenha ancorando na setinha — ela volta pro mesmo ponto da tela. */
  const topoAntes=b.getBoundingClientRect().top;
  if(S.view==='partida'&&partidaAtual)desenharPartida();else render(false);
  const ancorar=()=>{const nb=document.querySelector(`[data-recolher="${id}"]`);
    if(nb)window.scrollBy(0,nb.getBoundingClientRect().top-topoAntes);};
  requestAnimationFrame(ancorar);setTimeout(ancorar,120);setTimeout(ancorar,350);
});

/* ---------- rolagem preservada no redesenho ao vivo ----------
   Atualizar o lance redesenhava a partida inteira: o documento encolhia
   no meio da troca, o navegador cortava a rolagem e a tela voltava toda
   pra cima. Agora: altura travada durante a troca + âncora no bloco que
   ele tá lendo (o bloco volta pro mesmo ponto, mesmo se um lance novo
   empurrar o conteúdo). Se ele rolar com o dedo no meio, a restauração
   desiste — quem manda na tela é ele. */
let _rolagemUsuario=0;
addEventListener('touchmove',()=>{_rolagemUsuario=Date.now();},{passive:true});
addEventListener('wheel',()=>{_rolagemUsuario=Date.now();},{passive:true});
function capturarAncora(){
  const y=window.scrollY;let blocoId='',topo=0;
  for(const sec of document.querySelectorAll('#app .bloco[data-bloco]')){
    const r=sec.getBoundingClientRect();
    if(r.top<=140){blocoId=sec.dataset.bloco;topo=r.top;}
    else break;
  }
  return {y,blocoId,topo,t:Date.now()};
}
function restaurarAncora(a){
  if(!a||_rolagemUsuario>a.t)return;
  const sec=a.blocoId&&document.querySelector(`#app .bloco[data-bloco="${CSS.escape(a.blocoId)}"]`);
  if(sec){const dif=sec.getBoundingClientRect().top-a.topo;
    if(Math.abs(dif)>1)window.scrollBy(0,dif);}
  else if(Math.abs(window.scrollY-a.y)>1)window.scrollTo(0,a.y);
}
function restaurarAncoraDepois(a){
  restaurarAncora(a);
  requestAnimationFrame(()=>restaurarAncora(a));
}

/* ---------- topo ---------- */
function renderTopo(){
  $('#esportes').innerHTML=SPORTS.map(s=>`<button class="chip ${S.sport===s.id&&S.aba==='jogos'&&S.view==='lista'?'ativo':''}" data-esporte="${s.id}">${esc(s.label)}</button>`).join('');
  document.querySelectorAll('#abas button').forEach(b=>b.classList.toggle('ativo',S.aba===b.dataset.aba));
  $('#btn-sino').textContent=avisos?'🔔':'🔕';
  $('#btn-premium').classList.toggle('ativo',premium);
  /* Topo aprovado: Premium é só o quadrinho com a coroa animada;
     o estado (teste/ativo/preço) fica no title/aria, sem texto. */
  const rotuloPremium=!contaAtual?'Premium'
    :contaAtual.plano==='teste'?'Premium grátis · faltam '+contaAtual.diasRestantes+' dias'
    :contaAtual.plano==='premium'?'Premium ativo':'Premium · R$ 5,99/mês';
  $('#btn-premium').title=rotuloPremium;
  $('#btn-premium').setAttribute('aria-label',rotuloPremium);
  const bc=$('#btn-conta');
  if(bc){bc.classList.toggle('logado',!!contaAtual);
    bc.title=contaAtual?'Minha conta':'Entrar';
    bc.setAttribute('aria-label',contaAtual?'Minha conta':'Entrar');}
}
$('#esportes').addEventListener('click',e=>{const b=e.target.closest('[data-esporte]');if(!b)return;
  /* já tá na lista desse esporte: não redesenha nem empilha histórico */
  if(S.view==='lista'&&S.aba==='jogos'&&S.sport===b.dataset.esporte)return;
  /* dentro de partida/clube, trocar de esporte sai pra lista daquele esporte */
  S.sport=b.dataset.esporte;S.aba='jogos';S.view='lista';empurrar();render();window.scrollTo(0,0);});
$('#abas').addEventListener('click',e=>{const b=e.target.closest('[data-aba]');if(!b)return;
  if(S.view==='lista'&&S.aba===b.dataset.aba)return;
  S.aba=b.dataset.aba;S.view='lista';empurrar();render();window.scrollTo(0,0);});
$('#btn-sino').addEventListener('click',async()=>{
  avisos=!avisos;store.set('avisos',avisos);
  if(avisos&&'Notification'in window&&Notification.permission==='default')await Notification.requestPermission();
  renderTopo();toast(avisos?'Avisos de gol ligados 🔔':'Avisos desligados');});
$('#btn-premium').addEventListener('click',abrirPremium);
$('#btn-atualizar').addEventListener('click',()=>{ultimaAtualizacao=Date.now();render(false);});
/* ---------- baixar o app (igual Torre) ---------- */
(function(){
  const btn=$('#btn-instalar');if(!btn)return;
  const instalado=()=>matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
  const mostrar=()=>{btn.hidden=instalado();};
  mostrar();
  addEventListener('beforeinstallprompt',e=>{e.preventDefault();window.__jsInstallPrompt=e;mostrar();});
  addEventListener('appinstalled',()=>{window.__jsInstallPrompt=null;btn.hidden=true;
    toast('Pronto! O JogaêScore tá na tua tela inicial 🎉');});
  btn.addEventListener('click',async()=>{
    const p=window.__jsInstallPrompt;
    if(p){p.prompt();const c=await p.userChoice.catch(()=>null);window.__jsInstallPrompt=null;
      if(c&&c.outcome==='accepted')btn.hidden=true;return;}
    const ios=/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
    toast(ios?'No iPhone: toca em Compartilhar (quadradinho com setinha) e depois em "Adicionar à Tela de Início" 📲'
      :'Toca no menu do navegador (⋮) e escolhe "Instalar app" ou "Adicionar à tela inicial" 📲');
  });
})();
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
  cadeado:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 1 1 8 0v3"/></svg>',
  check:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 12.5 5 5 10-11"/></svg>'};
const BENEFICIOS=`<ul class="premium-lista">
      ${[['Projeções completas','Faixa provável, confiança e verde/vermelho ao vivo'],
         ['Meu objetivo ilimitado','Acompanha quantos quiser, com aviso quando bater'],
         ['Ficha completa do jogador','Valor de mercado, contrato e carreira'],
         ['Avisos inteligentes','Escalação, projeção que bateu e fim de jogo']]
        .map(x=>`<li><span class="premium-check">✓</span><span><b>${x[0]}</b><small>${x[1]}</small></span></li>`).join('')}
    </ul>
    <p class="premium-gratis">Placar ao vivo, tabela e escalação básica são grátis pra sempre.</p>`;
const PREMIUM_TOPO=`<div class="premium-cab">
    <span class="premium-coroa">${ICO.coroa}</span>
    <span class="premium-titulo"><span class="premium-titulo-txt">Jogaê<strong>Score</strong> <em>Premium</em></span>
    <small class="premium-subtitulo">Projeções completas, objetivo ilimitado e ficha completa</small></span>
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
  return `<div class="cadeado"><span class="cadeado-icone">${ICO.cadeado||'🔒'}</span>
    <b class="cadeado-titulo">${texto}</b>
    <span class="cadeado-texto">${contaAtual?'Libera no Premium por R$ 5,99/mês, valor único.':'Cadastra-te e testa o Premium por 7 dias grátis — sem cartão, depois é só R$ 5,99/mês.'}</span>
    <button onclick="document.querySelector('${contaAtual?'#btn-premium':'#btn-conta'}').click()">${contaAtual?'Liberar no Premium':'Criar conta e ganhar 7 dias grátis'}</button></div>`;
}
function abrirPremium(){
  const c=contaAtual;
  const contaLinha=c?`<p class="premium-conta">${esc(c.email)} · <a href="#" id="sair-conta">sair da conta</a></p>`:'';
  let acao='';
  if(!c){
    acao=`<div class="premium-oferta2"><b>7 dias grátis</b><span>no cadastro · depois R$ 5,99/mês, valor único</span></div>
      ${BENEFICIOS}
      <button class="btn-premium-cta" id="ir-cadastro">${ICO.coroa} Criar conta e ganhar 7 dias grátis</button>
      <button class="btn-premium-ghost" id="ir-entrar">Já tenho conta</button>
      <p class="premium-rodape">Cadastro com e-mail confirmado ganha 1 semana de Premium pra testar, sem cartão. O teste é amarrado ao e-mail e ao aparelho.</p>`;
  }else if(c.plano==='teste'){
    acao=`<div class="premium-estado teste"><b>Faltam ${c.diasRestantes} ${c.diasRestantes===1?'dia':'dias'} do teu teste grátis</b>
      <span class="premium-barra"><i style="width:${Math.max(4,Math.min(100,c.diasRestantes/7*100))}%"></i></span>
      <small>Depois é só R$ 5,99/mês, valor único.</small></div>
      ${BENEFICIOS}
      <button class="btn-premium-cta" id="assinar">Assinar por R$ 5,99/mês</button>
      ${contaLinha}`;
  }else if(c.plano==='premium'){
    acao=`<div class="premium-estado ativo"><b>✓ Premium ativo</b><small>Renova em ${c.diasRestantes} dias · R$ 5,99/mês</small></div>
      ${BENEFICIOS}
      ${contaLinha}`;
  }else{
    acao=`${c.testeExpirado?'<div class="premium-estado expirado"><b>Teu teste grátis acabou</b><small>Assina pra continuar com tudo liberado.</small></div>':''}
      <div class="premium-preco2"><b>R$ 5,99</b><span>/mês</span><small>valor único · cancela quando quiser</small></div>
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
function abrirModal(html,classe){const m=$('#modal');m.innerHTML=`<div class="modal-cartao${classe?' '+classe:''}">${html}</div>`;m.hidden=false;empurrar({modal:true});}
function fecharModal(doVoltar){$('#modal').hidden=true;$('#modal').innerHTML='';}
document.addEventListener('click',e=>{if(e.target.closest('[data-fechar]'))history.back();
  if(e.target.id==='modal')history.back();});

async function abrirJogador(nome,aoVivoStats,matchInfo,ctx={}){
  const statsHtml=aoVivoStats?`<div class="ficha-aovivo">
    <div class="ficha-aovivo-cab"><span class="ficha-aovivo-rotulo"><i class="ponto-vivo"></i>AO VIVO</span><span>${esc(matchInfo||'')}</span></div>
    <h3>Estatísticas do jogador</h3>
    <div class="stats-grandes">${aoVivoStats.map(s=>`<div><b>${esc(s.v)}</b><span>${esc(s.l)}</span></div>`).join('')}</div></div>`:'';
  abrirModal(`<button class="fechar" data-fechar>✕</button>
    <div class="ficha-topo"><h2>${esc(nome)}</h2>${statsHtml}${bolinhas()}</div>`);
  const canal=canalBusca('jogador',nome+'|'+(ctx.id||''));
  if(!canal)return;
  try{
    const qs=new URLSearchParams({name:nome,id:ctx.id||'',sport:ctx.sport||S.sport||'',
      team:ctx.team||'',position:ctx.position||'',number:ctx.number||''});
    const {player,wiki}=await api('/api/player?'+qs.toString(),12000,canal.signal);
    if(!canal.atual()||$('#modal').hidden||!$('#modal .modal-cartao'))return;
    const nasc=player.born?new Date(player.born+'T12:00:00').toLocaleDateString('pt-BR')
      +(player.age?' ('+player.age+' anos)':''):(player.age?player.age+' anos':'');
    const posPtFicha=traduzPosicao(ctx.sport||S.sport,player.position);
    const NAC_PT={'Uruguay':'Uruguai','Brazil':'Brasil','Argentina':'Argentina','England':'Inglaterra','Spain':'Espanha','France':'França','Germany':'Alemanha','Italy':'Itália','Portugal':'Portugal','Netherlands':'Holanda','United States':'Estados Unidos','Colombia':'Colômbia','Chile':'Chile','Paraguay':'Paraguai','Peru':'Peru','Ecuador':'Equador','Venezuela':'Venezuela','Mexico':'México'};
    const virgulaF=x=>String(x||'').replace(/(\d)\.(\d)/g,'$1,$2');
    const dados=`<div class="sobre-grade">${[['Time',player.team],['Posição',posPtFicha],['Número',player.number],
      ['Nacionalidade',NAC_PT[player.nationality]||player.nationality],['Nascimento',nasc],['Natural de',player.birthplace],
      ['Altura',virgulaF(player.height)],['Peso',virgulaF(player.weight)],['Pé dominante',player.foot]]
      .filter(x=>x[1]).map(x=>`<div class="sobre-celula ficha-celula"><small>${x[0]}</small><b>${x[0]==='Time'?nomeTimeHtml({name:x[1]},x[1]):esc(x[1])}</b></div>`).join('')}</div>`;
    const valorBloco=premium
      ?`<div class="linha-info"><span>Valor de mercado</span><b id="valor-jogador" data-nome="${esc(nome)}">${bolinhas()}</b></div>
        ${player.wage?`<div class="linha-info"><span>Salário</span><b>${esc(player.wage)}</b></div>`:''}
        ${player.signing?`<div class="linha-info"><span>Contratação</span><b>${esc(player.signing)}</b></div>`:''}`
      :cadeadoHtml('Valor de mercado, contrato e carreira completa são do Premium.');
    const recolherDados=!!aoVivoStats; // ao vivo: dados minimizados, estatística em destaque
    if(recolherDados){recolhidos['ficha-dados']=true;recolhidos['ficha-valor']=true;recolhidos['ficha-sobre']=true;}
    $('#modal .modal-cartao').innerHTML=`<div class="sheet-alca"></div><button class="fechar" data-fechar>✕</button>
      <div class="ficha-cab">
        ${player.photo?`<img class="ficha-foto" src="${esc(player.photo)}" alt="" onerror="this.src='/api/foto-jogador?name='+encodeURIComponent('${esc(nome)}')">`:`<img class="ficha-foto" src="/api/foto-jogador?name=${encodeURIComponent(nome)}" alt="" onerror="this.outerHTML='<span class=sem-foto ficha-foto>${esc((player.name||'?')[0])}</span>'">`}
        <div class="ficha-cab-txt"><h2>${esc(player.name)}</h2>
        <p>${player.team?nomeTimeHtml({name:player.team},player.team):''}${posPtFicha?' · '+esc(posPtFicha):''}${player.number?' · nº '+esc(player.number):''}</p>
        ${aoVivoStats?'':`<div class="ficha-chips">${player.age?`<span>${player.age} anos</span>`:''}${player.foot?`<span>Pé ${esc(player.foot)}</span>`:''}${(NAC_PT[player.nationality]||player.nationality)?`<span>${esc(NAC_PT[player.nationality]||player.nationality)}</span>`:''}</div>`}
        </div></div>
      ${statsHtml}
      ${bloco('ficha-dados','Dados do jogador',dados,{classe:'sem-cartao'})}
      ${bloco('ficha-valor','Valor e contrato',valorBloco,{classe:'sem-cartao'})}
      ${wiki&&wiki.extract?bloco('ficha-sobre','Sobre',`<div class="ficha-sobre">${esc(wiki.extract)}<br><a href="${esc(wiki.link)}" target="_blank" rel="noopener">Wikipédia ↗</a></div>`,{classe:'sem-cartao'}):''}`;
    if(premium)buscarValor(nome);
  }catch(e){if(canal.atual()){const el=$('#modal .carregando');
    if(el)el.textContent='Não consegui carregar agora.';}
  }finally{canal.concluir();}
}
async function buscarValor(nome){
  // tenta de novo a cada 5 segundos até a fonte responder
  for(let i=0;i<60;i++){
    try{const v=await api('/api/player-value?name='+encodeURIComponent(nome),10000);
      const el=$('#valor-jogador');
      if(!el||el.dataset.nome!==nome)return; // ficha trocou: não escreve nela
      if(!v.pending){el.textContent=v.value+' ('+v.source+')';return;}
    }catch(e){}
    await new Promise(r=>setTimeout(r,5000));
    const el=$('#valor-jogador');
    if(!el||el.dataset.nome!==nome)return;
  }
}

/* Logo/escudo SEMPRE ao lado do nome de liga e de time (decisão do
   Flávio, dúvida 2 da auditoria): imagem da fonte; se faltar ou quebrar,
   busca em todo canto via /api/logo-liga e /api/logo-time (TheSportsDB +
   Wikipédia); fallback limpo de iniciais só se não existir em lugar nenhum. */
const imgsCarregadas=new Set(); // src que já pintou uma vez: volta do cache sem piscar
document.addEventListener('load',e=>{
  const img=e.target;
  if(img instanceof HTMLImageElement&&(img.classList.contains('escudo-img')||img.classList.contains('liga-logo'))){
    imgsCarregadas.add(img.getAttribute('src'));img.classList.add('ja-carregada');}
},true);
function logoLigaHtml(logo,nome,classe){
  const ini=esc((nome||'?').trim().split(/\s+/).map(x=>x[0]).slice(0,2).join('').toUpperCase());
  const src=logo||('/api/logo-liga?name='+encodeURIComponent(nome||''));
  return `<span class="liga-nome ${classe||''}"><img class="liga-logo${imgsCarregadas.has(src)?' ja-carregada':''}" src="${esc(src)}" alt="" loading="eager" decoding="async" data-nome="${esc(nome||'')}" data-sigla="${ini}"><span>${esc(nome||'')}</span></span>`;
}
function escudoHtml(logo,nome,sigla,classe){
  const ini=esc(String(sigla||(nome||'?').trim()[0]||'?').slice(0,3));
  const src=logo||('/api/logo-time?name='+encodeURIComponent(nome||''));
  return `<img class="escudo-img ${classe||''}${imgsCarregadas.has(src)?' ja-carregada':''}" src="${esc(src)}" alt="" loading="eager" decoding="async" data-nome="${esc(nome||'')}" data-sigla="${ini}">`;
}
function nomeTimeHtml(time,rotulo,classe){
  const t=time||{};
  return `<span class="nome-com-logo ${classe||''}">${escudoHtml(t.logo,t.name,t.abbr,'mini')}<span>${esc(rotulo!=null?rotulo:(t.name||''))}</span></span>`;
}
document.addEventListener('error',e=>{
  const img=e.target;
  if(!(img instanceof HTMLImageElement))return;
  const ehLiga=img.classList.contains('liga-logo');
  if(!ehLiga&&!img.classList.contains('escudo-img'))return;
  const nome=img.dataset.nome||'';
  if(nome&&!img.dataset.tentou){
    img.dataset.tentou='1';
    img.src=(ehLiga?'/api/logo-liga?name=':'/api/logo-time?name=')+encodeURIComponent(nome);
    return;
  }
  const span=document.createElement('span');
  span.className=ehLiga?'liga-logo-fallback'
    :(img.classList.contains('grande')?'sem-escudo-grande':'sem-escudo');
  span.textContent=img.dataset.sigla||'?';
  img.replaceWith(span);
},true);

/* ---------- lista de jogos ---------- */
function favKey(m,t){return m.sport+'|'+m.league+'|'+t.id;}
function ehFav(m,t){return favoritos.some(f=>f.key===favKey(m,t));}
function linhaTime(m,t,vencedor){
  return `<div class="time-linha ${vencedor===false?'perdedor':''}">
    ${escudoHtml(t.logo,t.name,t.abbr)}
    <span class="nome">${esc(t.name)}</span>
    <button class="estrela ${ehFav(m,t)?'fav':''}" data-fav='${esc(JSON.stringify({key:favKey(m,t),sport:m.sport,league:m.league,id:t.id,name:t.name,logo:t.logo}))}' aria-label="Favoritar">${ehFav(m,t)?'★':'☆'}</button>
  </div>`;
}
function cartaoJogo(m){
  const fim=m.state==='post', vivo=m.state==='in';
  const hv=fim&&m.home.score>m.away.score, av=fim&&m.away.score>m.home.score;
  const diaJogo=new Date(m.date).toLocaleDateString('en-CA',{timeZone:'America/Boa_Vista'});
  const quando=vivo?`<span class="vivo"><span data-relogio="${esc(m.id)}">${esc(tempoJogoCurto(m))}</span></span>`
    :fim?'Encerrado'
    :diaJogo===hoje()?hora(m.date)
    :`<span class="quando-data">${new Date(m.date).toLocaleDateString('pt-BR',{timeZone:'America/Boa_Vista',weekday:'short',day:'2-digit',month:'2-digit'})}</span><span class="quando-hora">${hora(m.date)}</span>`;
  return `<div class="jogo" role="button" tabindex="0" data-jogo='${esc(JSON.stringify({sport:m.sport,league:m.league,id:m.id,leagueName:m.leagueName,leagueLogo:m.leagueLogo||'',state:m.state,date:m.date,period:m.period,clock:m.clock,statusText:m.statusText,home:m.home,away:m.away}))}'>
    <span class="quando">${quando}</span>
    <span>${linhaTime(m,m.home,fim?hv:null)}${linhaTime(m,m.away,fim?av:null)}</span>
    <span class="placar-col"><span class="${vivo?'vivo':fim&&!hv?'perdedor':''}">${m.home.score==null?'':m.home.score}</span>
    <span class="${vivo?'vivo':fim&&!av?'perdedor':''}">${m.away.score==null?'':m.away.score}</span></span></div>`;
}
async function telaJogos(){
  const app=$('#app');
  app.innerHTML=`<div class="dia-nav"><button id="dia-ant">‹</button>
    <div class="dia">${diaLabel(S.date)}<small>${new Date(S.date+'T12:00:00').toLocaleDateString('pt-BR',{weekday:'short',day:'2-digit',month:'2-digit'})}</small></div>
    <button id="dia-prox">›</button></div>
    <div class="filtros">${[['todos','Todos'],['aovivo','Ao vivo'],['porhora','Por hora']]
      .map(([v,l])=>`<button data-filtro="${v}" class="${v==='aovivo'?'filtro-aovivo ':''}${S.filtro===v?'ativo':''}">${v==='aovivo'?'<i class="ponto-vivo"></i>':''}${l}</button>`).join('')}</div>
    <div id="lista-jogos">${(cacheCliente.listas||{})[S.sport+'|'+S.date+'|'+S.filtro]||carregando()}</div>`;
  const mudaDia=n=>{const d=new Date(S.date+'T12:00:00');d.setDate(d.getDate()+n);
    S.date=d.toLocaleDateString('en-CA');salvar();telaJogos();};
  $('#dia-ant').onclick=()=>mudaDia(-1);$('#dia-prox').onclick=()=>mudaDia(1);
  document.querySelectorAll('[data-filtro]').forEach(b=>b.onclick=()=>{
    if(S.filtro===b.dataset.filtro)return;
    S.filtro=b.dataset.filtro;salvar();telaJogos();});
  if((cacheCliente.listas||{})[S.sport+'|'+S.date+'|'+S.filtro])ligarJogos($('#lista-jogos'));
  await atualizarJogos();
}
function pintarLista(matches,chave,filtro){
  const el=$('#lista-jogos');if(!el)return;
  let lista=matches;
  if(filtro==='aovivo')lista=matches.filter(m=>m.state==='in');
  if(filtro==='porhora')lista=[...matches].sort((a,b)=>new Date(a.date)-new Date(b.date));
  let html;
  if(!lista.length)html=filtro==='aovivo'
    ?'<div class="vazio">Nenhum jogo ao vivo agora.</div>'
    :'<div class="vazio">Nenhum jogo neste dia neste esporte.</div>';
  else if(filtro==='porhora')html=bloco('porhora','Por hora',lista.map(cartaoJogo).join(''));
  else{
    const grupos=new Map();
    for(const m of lista){if(!grupos.has(m.leagueName))grupos.set(m.leagueName,[]);grupos.get(m.leagueName).push(m);}
    html=[...grupos.entries()].map(([nome,ms])=>bloco('liga:'+nome,nome,ms.map(cartaoJogo).join(''),
      {tituloHtml:logoLigaHtml(ms[0].leagueLogo,nome)+(ms.some(m=>m.state==='in')?' <i class="ponto-vivo"></i>':'')})).join('');
  }
  /* relógio fora da comparação: segundo que só anda o relógio atualiza
     o texto no lugar — redesenhar a lista a cada segundo era o tremor */
  const semRelogio=h=>h.replace(/data-relogio="[^"]*">[^<]*/g,'data-relogio="">');
  if(semRelogio(html)!==semRelogio(el.innerHTML)){el.innerHTML=html;ligarJogos(el);}
  else for(const m of lista)if(m.state==='in'){
    ancorarRelogio(m);
    const r=el.querySelector(`[data-relogio="${CSS.escape(String(m.id))}"]`);
    if(r)r.textContent=tempoJogoCurto(m);}
  (cacheCliente.listas=cacheCliente.listas||{})[chave]=html;
}
async function atualizarJogos(){
  const el=$('#lista-jogos');if(!el)return;
  const chave=S.sport+'|'+S.date+'|'+S.filtro,filtro=S.filtro;
  const chaveCrua=S.sport+'|'+S.date;
  /* filtro novo com os jogos já em mãos: pinta na hora, busca por trás */
  const crua=(cacheCliente.jogosCrus||{})[chaveCrua];
  if(crua&&!(cacheCliente.listas||{})[chave])pintarLista(crua,chave,filtro);
  const canal=canalBusca('jogos',chaveCrua);
  if(!canal)return; // mesma busca já em andamento (tick de 1s)
  try{
    const {matches}=await api(`/api/matches?sport=${S.sport}&date=${S.date}`,10000,canal.signal);
    /* trocou de esporte/dia (ou saiu da lista) com a busca em andamento:
       a resposta velha não entra na tela nem no cache novo. Filtro pode
       ter mudado no meio: pinta com o filtro atual, dado é o mesmo. */
    if(!canal.atual()||S.view!=='lista'||S.aba!=='jogos'||chaveCrua!==S.sport+'|'+S.date)return;
    ultimaAtualizacao=Date.now();
    (cacheCliente.jogosCrus=cacheCliente.jogosCrus||{})[chaveCrua]=matches;
    detectarGols(matches);
    pintarLista(matches,S.sport+'|'+S.date+'|'+S.filtro,S.filtro);
  }catch(e){
    if(ehAbort(e)&&!canal.atual())return; // clique novo cancelou: silêncio
    if(el.isConnected&&!(cacheCliente.listas||{})[chave])
      el.innerHTML='<div class="vazio">Não consegui carregar os jogos. Tentando de novo…</div>';
    // com lista na tela: mantém a última boa; o tick tenta de novo em 1s
  }finally{canal.concluir();}
}
function ligarJogos(raiz){
  raiz.querySelectorAll('[data-jogo]').forEach(b=>{b.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();b.click();}};b.onclick=e=>{
    if(e.target.closest('[data-fav]'))return;
    const j=JSON.parse(b.dataset.jogo);ir('partida',{match:j,matchTab:'aovivo'});};});
  raiz.querySelectorAll('[data-fav]').forEach(b=>b.onclick=e=>{e.stopPropagation();
    const f=JSON.parse(b.dataset.fav);
    if(favoritos.some(x=>x.key===f.key))favoritos=favoritos.filter(x=>x.key!==f.key);else favoritos.push(f);
    store.set('favoritos',favoritos);
    /* estrela muda no lugar: redesenhar a lista inteira (e buscar de
       novo) a cada clique era outro travamento da sequência */
    const eh=favoritos.some(x=>x.key===f.key);
    document.querySelectorAll('[data-fav]').forEach(x=>{
      try{if(JSON.parse(x.dataset.fav).key===f.key){
        x.classList.toggle('fav',eh);x.textContent=eh?'★':'☆';}}catch(err){}});
    /* cache da lista guarda a estrela antiga: invalida pra voltar certo */
    cacheCliente.listas={};});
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
    `<button data-liga="${l.id}" class="${i===0?'ativo':''}">${logoLigaHtml(l.logo,l.name)}</button>`).join('')}</div><div id="tabela"></div>`;
  const carregar=async liga=>{
    const esporte=S.sport;
    const cacheTab=(cacheCliente.tabelas||{})[esporte+'|'+liga];
    $('#tabela').innerHTML=cacheTab||carregando(); // troca de liga sem piscar escudo
    if(cacheTab){ligarClubes($('#tabela'));ligarJogos($('#tabela'));}
    const canal=canalBusca('tabela',esporte+'|'+liga);
    if(!canal)return;
    try{const {groups,leagueName,leagueLogo}=await api(`/api/standings?sport=${esporte}&league=${liga}`,10000,canal.signal);
      /* liga clicada depois manda: resposta da liga anterior não
         sobrescreve a tabela com a pílula nova ativa */
      if(!canal.atual()||S.view!=='lista'||S.aba!=='tabelas'||S.sport!==esporte||!$('#tabela'))return;
      const htmlTab=groups.map(g=>bloco('tab:'+g.name,'',
        `<div class="tabela-cab">${logoLigaHtml(leagueLogo,(g.name&&g.name!==leagueName)?leagueName+' · '+g.name:(leagueName||g.name||'Classificação'))}</div>
        <table class="tabela"><tr><th class="pos">#</th><th style="text-align:left">Time</th><th>P</th><th>J</th><th>V</th><th>E</th><th>D</th><th>SG</th><th></th></tr>
        ${g.entries.map((e,i)=>`<tr><td class="pos">${e.stats.rank||i+1}</td>
          <td class="time"><button data-clube='${esc(JSON.stringify({sport:S.sport,league:liga,id:e.team.id,name:e.team.name}))}'>
          ${escudoHtml(e.team.logo,e.team.name,'')}<span class="time-nome">${esc(e.team.name)}</span></button></td>
          <td><b>${esc(e.stats.points||'')}</b></td><td>${esc(e.stats.gamesPlayed||'')}</td>
          <td>${esc(e.stats.wins||'')}</td><td>${esc(e.stats.ties||e.stats.draws||'')}</td>
          <td>${esc(e.stats.losses||'')}</td><td>${esc(e.stats.pointDifferential||'')}</td>
          <td><button class="estrela ${favoritos.some(f=>String(f.id)===String(e.team.id)&&f.sport===S.sport)?'fav':''}" data-fav='${esc(JSON.stringify({key:S.sport+'|'+liga+'|'+e.team.id,sport:S.sport,league:liga,id:e.team.id,name:e.team.name,logo:e.team.logo}))}' aria-label="Favoritar">${favoritos.some(f=>String(f.id)===String(e.team.id)&&f.sport===S.sport)?'★':'☆'}</button></td></tr>`).join('')}</table>`,
        {classe:'cartao-lista'})).join('')
        ||'<div class="vazio">Sem tabela nesta liga.</div>';
      (cacheCliente.tabelas=cacheCliente.tabelas||{})[esporte+'|'+liga]=htmlTab;
      if(htmlTab!==$('#tabela').innerHTML){$('#tabela').innerHTML=htmlTab;
        ligarClubes($('#tabela'));ligarJogos($('#tabela'));}
    }catch(e){if(canal.atual()&&$('#tabela')&&!cacheTab)$('#tabela').innerHTML='<div class="vazio">Não consegui carregar a tabela.</div>';
    }finally{canal.concluir();}
  };
  document.querySelectorAll('[data-liga]').forEach(b=>b.onclick=()=>{
    if(b.classList.contains('ativo'))return;
    document.querySelectorAll('[data-liga]').forEach(x=>x.classList.remove('ativo'));b.classList.add('ativo');carregar(b.dataset.liga);});
  carregar(sport.leagues[0].id);
}
function ligarClubes(raiz){raiz.querySelectorAll('[data-clube]').forEach(b=>b.onclick=()=>{
  ir('clube',{club:JSON.parse(b.dataset.clube),clubTab:'temporada',seasonOffset:0});});}
function telaMeus(){
  const app=$('#app');
  if(!favoritos.length){app.innerHTML=`<div class="meus-vazio"><div class="meus-estrela">☆</div>
    <h2>Nenhum time favorito ainda</h2>
    <p>Toque na estrela ao lado de um time pra acompanhar os jogos dele aqui.</p>
    <button class="btn-verde" onclick="document.querySelector('[data-aba=busca]').click()">Buscar um time</button></div>`;return;}
  app.innerHTML=bloco('meus','Meus times',favoritos.map(f=>
    `<button class="jogador-linha" data-clube='${esc(JSON.stringify({sport:f.sport,league:f.league,id:f.id,name:f.name}))}'>
     ${escudoHtml(f.logo,f.name,'')}
     <span class="info"><b>${esc(f.name)}</b><small>${esc(f.sport)}</small></span></button>`).join(''));
  ligarClubes(app);
}
function telaBusca(){
  const app=$('#app');
  app.innerHTML=`<input class="busca-input" id="busca" placeholder="Buscar time… ex.: Flamengo, Lakers, Chiefs" value="${esc(S.busca||'')}">
    <div id="resultados" style="margin-top:12px"></div>`;
  const input=$('#busca');let t;
  const buscar=async()=>{
    const q=input.value.trim();S.busca=q;salvar();
    if(q.length<3){$('#resultados').innerHTML='';return;}
    $('#resultados').innerHTML=carregando();
    const canal=canalBusca('busca',q);
    if(!canal)return;
    try{const {results}=await api('/api/search?q='+encodeURIComponent(q),10000,canal.signal);
      if(!canal.atual()||S.view!=='lista'||S.aba!=='busca'||!$('#resultados'))return;
      const vistos=new Set();const unicos=results.filter(r=>{const k=(r.kind||'')+'|'+normNomeCli(r.name);if(vistos.has(k))return false;vistos.add(k);return true;});
      $('#resultados').innerHTML=unicos.length?bloco('busca','Resultados',unicos.map(r=>
        `<button class="jogador-linha" data-resultado='${esc(JSON.stringify(r))}'>
         ${r.kind==='player'?fotoJogador({name:r.name,id:''}):escudoHtml(r.logo,r.name,'')}
         <span class="info"><b>${esc(r.name)}</b><small>${r.kind==='team'?logoLigaHtml(r.leagueLogo||'',r.leagueLabel||r.league,'mini')+' · toque pra ver tudo do clube':'Jogador · '+nomeTimeHtml({name:r.team},r.team)}</small></span><span class="jogador-seta">›</span></button>`).join(''))
        :'<div class="vazio">Nada encontrado.</div>';
      document.querySelectorAll('[data-resultado]').forEach(b=>b.onclick=()=>{
        const r=JSON.parse(b.dataset.resultado);
        if(r.kind==='player')abrirJogador(r.name);
        else if(!r.tsdb)ir('clube',{club:{sport:r.sport,league:r.league,id:r.id,name:r.name},clubTab:'temporada',seasonOffset:0});
        else toast('Abra o clube pela tabela ou por uma partida para ver a página completa.');});
    }catch(e){if(canal.atual()&&$('#resultados'))$('#resultados').innerHTML='<div class="vazio">Busca falhou, tenta de novo.</div>';
    }finally{canal.concluir();}
  };
  input.addEventListener('input',()=>{clearTimeout(t);t=setTimeout(buscar,450);});
  if(S.busca)buscar();
}

/* ---------- partida ---------- */
let partidaAtual=null, assinaturaPartida='', assinaturaAba='';
function assinaturaDe(nova){
  const m=nova.match;
  return [m.id,m.state,m.period,m.home.score,m.away.score,(nova.plays||[]).length,
    (nova.plays&&nova.plays[0]&&nova.plays[0].id)||'',
    (nova.rosters||[]).map(r=>r.roster.length).join(','),
    /* dado que entra atrasado pelo cache (clima, árbitro, transmissão
       BR, desfalques, logo) também redesenha quando chegar */
    m.leagueLogo||'',nova.weather||'',nova.capacity||'',(nova.officials||[]).join(','),
    (Array.isArray(nova.broadcast)?nova.broadcast.map(c=>c.nome).join(','):nova.broadcast||''),
    totalDesfalques(nova)].join('|');
}
/* assinatura só do que a aba aberta mostra: lance novo não redesenha
   escalação/notícias/confronto à toa (foto recarregando = tremor) */
function assinaturaDaAba(d){
  const m=d.match;
  if(S.matchTab==='aovivo')return 'aovivo|'+assinaturaDe(d);
  if(S.matchTab==='analise'||S.matchTab==='confronto'||S.matchTab==='jogadores')
    return S.matchTab+'|'+m.id+'|'+m.home.score+'x'+m.away.score+'|'+premium;
  if(S.matchTab==='escalacao')return 'esc|'+m.id+'|'+m.home.score+'x'+m.away.score+'|'
    +(d.rosters||[]).map(r=>r.roster.map(p=>[p.name,(p.stats||{}).totalGoals||0,
      (p.stats||{}).yellowCards||0,(p.stats||{}).redCards||0,p.starter?1:0].join(':')).join(',')).join('|')
    +'|'+totalDesfalques(d);
  if(S.matchTab==='noticias')return 'not|'+m.id+'|'+(d.news||[]).map(n=>n.title).join('|');
  return S.matchTab+'|'+m.id;
}
async function telaPartida(){
  const app=$('#app');const {sport,league,id}=S.match;
  const chave=sport+'|'+league+'|'+id;
  if(!partidaAtual||String(partidaAtual.match.id)!==String(id)){
    /* partida já vista nesta sessão: abre na hora do cache e atualiza
       por trás — voltar/clicar de novo não espera a fonte */
    const guardada=(cacheCliente.partidas||{})[chave];
    if(guardada){partidaAtual=guardada;assinaturaPartida=assinaturaDe(guardada);
      assinaturaAba='';desenharPartida();}
    else if(S.match.home&&S.match.away){
      /* placar provisório com o dado da lista: o clique responde na hora
         (a partida completa leva 2-4s da fonte) e o resto entra atrás */
      partidaAtual={match:{id,sport,league,leagueName:S.match.leagueName,
          leagueLogo:S.match.leagueLogo||'',state:S.match.state,date:S.match.date,
          period:S.match.period,clock:S.match.clock,statusText:S.match.statusText,
          home:S.match.home,away:S.match.away},
        stats:[],players:[],rosters:[],injuries:[],news:[],leaders:[],
        plays:[],broadcast:[],provisoria:true};
      assinaturaPartida='provisoria';assinaturaAba='';desenharPartida();
    }
    else{app.innerHTML=carregando();assinaturaPartida='';assinaturaAba='';}
  }
  const canal=canalBusca('partida',chave);
  if(!canal)return; // mesma partida já buscando (tick de 1s)
  try{
    const nova=await api(`/api/match?sport=${sport}&league=${league}&id=${id}`,10000,canal.signal);
    /* resposta atrasada não redesenha por cima de outra tela/partida:
       sem isso, trocar de esporte com a busca em andamento destacava o
       chip novo mas a partida antiga voltava pra tela e o Voltar morria.
       E o clique novo cancela esta busca (canal), não espera ela. */
    if(!canal.atual()||S.view!=='partida'||!S.match||String(S.match.id)!==String(id))return;
    const m=nova.match;ancorarRelogio(m);ultimaAtualizacao=Date.now();
    (cacheCliente.partidas=cacheCliente.partidas||{})[chave]=nova;
    /* relógio fora da assinatura: segundo que só anda o relógio atualiza
       o texto no lugar, sem redesenhar a tela (redesenho a cada segundo
       era o que jogava a rolagem pra cima) */
    const sig=assinaturaDe(nova);
    const primeira=!partidaAtual||partidaAtual.provisoria
      ||String(partidaAtual.match.id)!==String(m.id)||!$('#partida-conteudo');
    partidaAtual=nova;
    if(primeira){assinaturaPartida=sig;assinaturaAba='';desenharPartida();}
    else if(sig!==assinaturaPartida){
      /* lance/placar novo: atualiza SÓ placar + aba aberta no lugar, e só
         se o conteúdo dela mudou. Redesenhar a página inteira a cada
         lance (info, objetivo, abas, fotos recarregando) era o tremor. */
      assinaturaPartida=sig;
      const pg=document.querySelector('.placar-grande');
      if(pg&&m.home.score!=null)pg.innerHTML=`${m.home.score}<span class="placar-x">×</span>${m.away.score}`;
      const st=document.querySelector('.status-jogo');
      if(st&&m.state==='in')st.innerHTML=`<span class="vivo"><i class="ponto-vivo"></i>${esc(tempoJogo(m))}</span>`;
      else if(st&&m.state==='post')st.textContent='Encerrado';
      atualizarObjetivoAoVivo(nova);
      const sigAba=assinaturaDaAba(nova);
      if(sigAba!==assinaturaAba){assinaturaAba=sigAba;preencherAbaPartida(nova);}
    }
  }catch(e){
    if(ehAbort(e)&&!canal.atual())return;
    if(S.view==='partida'&&S.match&&String(S.match.id)===String(id)
      &&(!partidaAtual||(!partidaAtual.provisoria
        &&String(partidaAtual.match.id)!==String(id))))
      app.innerHTML='<div class="vazio">Não consegui abrir a partida. <button class="btn-verde" onclick="render()">Tentar de novo</button></div>';
    /* com a partida na tela: mantém a última boa, tick tenta de novo */
  }finally{canal.concluir();}
}
function desenharPartida(){
  if(S.view!=='partida'||!partidaAtual)return; // nunca por cima de outra tela
  const d=partidaAtual,m=d.match;const vivo=m.state==='in',fim=m.state==='post';
  if(!['aovivo','analise','jogadores','escalacao','confronto','noticias'].includes(S.matchTab))S.matchTab='aovivo';
  const tabs=[['aovivo','Ao vivo'],['analise','Análise'],['jogadores','Jogadores'],['escalacao','Escalações'],['confronto','Confronto'],['noticias','Notícias']];
  const ancora=capturarAncora();
  const appEl=$('#app');
  /* altura travada durante a troca: o documento nunca encolhe no meio,
     então o navegador não corta a rolagem */
  if(appEl.offsetHeight)appEl.style.minHeight=appEl.offsetHeight+'px';
  const ehFav=t=>favoritos.some(f=>String(f.id)===String(t.id)&&f.sport===m.sport);
  const lado=(t)=>`<div class="placar-lado">
      <button class="placar-escudo" data-clube='${esc(JSON.stringify({sport:m.sport,league:m.league,id:t.id,name:t.name}))}'>
      ${escudoHtml(t.logo,t.name,t.abbr,'grande')}</button>
      <div class="placar-nome">${esc(t.name)}</div>
      <button class="ver-clube" data-clube='${esc(JSON.stringify({sport:m.sport,league:m.league,id:t.id,name:t.name}))}'>ver clube ›</button>
      <button class="estrela-placar ${ehFav(t)?'fav':''}" data-fav='${esc(JSON.stringify({key:m.sport+'|'+m.league+'|'+t.id,sport:m.sport,league:m.league,id:t.id,name:t.name,logo:t.logo}))}' aria-label="Favoritar">${ehFav(t)?'★':'☆'}</button>
    </div>`;
  const centro=m.home.score==null
    ?`<div class="placar-centro"><div class="placar-hora">${hora(m.date)}</div>
      <div class="placar-data">${new Date(m.date).toLocaleDateString('pt-BR',{timeZone:'America/Boa_Vista',weekday:'short',day:'2-digit',month:'short'})}</div></div>`
    :`<div class="placar-centro"><div class="placar-grande">${m.home.score}<span class="placar-x">×</span>${m.away.score}</div>
      <div class="status-jogo">${vivo?`<span class="vivo"><i class="ponto-vivo"></i>${esc(tempoJogo(m))}</span>`:fim?'Encerrado':hora(m.date)}</div></div>`;
  $('#app').innerHTML=`
    <div class="partida-topo-botoes">
      <button class="voltar" onclick="history.back()">‹ Voltar</button>
      <button class="avisar-btn ${avisos?'ligado':''}" id="btn-avisar-jogo">🔔 Avisar neste jogo</button>
    </div>
    ${bloco('placar','',`<div class="placar-topo">
      <div class="liga">${logoLigaHtml(m.leagueLogo,m.leagueName||m.league)}</div>
      <div class="placar-times">${lado(m.home)}${centro}${lado(m.away)}</div>
      ${totalDesfalques(d)?`<button class="selo-desfalques" id="btn-desfalques">${totalDesfalques(d)} ${totalDesfalques(d)===1?'desfalque listado':'desfalques listados'} — ver</button>`:''}
      </div>`,{classe:'cartao-placar sem-titulo'})}
    ${htmlInfoJogo(d)}
    <div id="objetivo-fixo"></div>
    <div class="mini-aba abas-partida" id="abas-partida" role="tablist">${tabs.map(([v,l])=>`<button data-mtab="${v}" role="tab" aria-selected="${S.matchTab===v}" class="${S.matchTab===v?'ativo':''}">${l}</button>`).join('')}</div>
    <div id="partida-conteudo"></div>`;
  ligarClubes($('#app'));
  const bd=$('#btn-desfalques');if(bd)bd.onclick=()=>{
    S.matchTab='escalacao';salvar();desenharPartida();
    _rolagemUsuario=Date.now(); // rolagem de propósito: âncora não briga
    requestAnimationFrame(()=>{const el=document.getElementById('bloco-desfalques');
      if(el)el.scrollIntoView({behavior:'smooth',block:'start'});});};
  document.querySelectorAll('[data-fav]').forEach(b=>b.onclick=()=>{
    const f=JSON.parse(b.dataset.fav);
    const i=favoritos.findIndex(x=>String(x.id)===String(f.id)&&x.sport===f.sport);
    if(i>=0)favoritos.splice(i,1);else favoritos.push(f);
    store.set('favoritos',favoritos);cacheCliente.listas={};
    /* estrela no lugar, sem redesenhar a partida inteira */
    b.classList.toggle('fav',i<0);b.textContent=i<0?'★':'☆';});
  const av=$('#btn-avisar-jogo');if(av)av.onclick=async()=>{
    avisos=!avisos;store.set('avisos',avisos);
    if(avisos&&'Notification'in window&&Notification.permission==='default')await Notification.requestPermission();
    renderTopo();av.classList.toggle('ligado',avisos);
    toast(avisos?'Avisos de gol ligados 🔔':'Avisos desligados');};
  document.querySelectorAll('[data-mtab]').forEach(b=>b.onclick=()=>{
    if(S.matchTab===b.dataset.mtab)return;
    S.matchTab=b.dataset.mtab;salvar();
    document.querySelectorAll('[data-mtab]').forEach(x=>{
      x.classList.toggle('ativo',x.dataset.mtab===S.matchTab);
      x.setAttribute('aria-selected',x.dataset.mtab===S.matchTab);});
    /* partidaAtual, nunca o `d` de quando a tela desenhou: o tick ao vivo
       troca partidaAtual a cada lance/placar, e clicar Confronto/Análise
       com o placar velho gerava com chave velha — a guarda do .then
       comparava com o placar novo, descartava o conteúdo e a aba ficava
       no "Carregando" até atualizar a página ou trocar de aba e voltar
       (aí pintava do cache). */
    const atual=partidaAtual||d;
    assinaturaAba=assinaturaDaAba(atual);
    preencherAbaPartida(atual);}); // só o conteúdo da aba muda: a tela não volta pra cima
  const unidade=m.sport==='futebol'?'gols':'pontos';
  $('#objetivo-fixo').innerHTML=htmlObjetivos(d,unidade);ligarObjetivos(d);
  assinaturaAba=assinaturaDaAba(d);
  preencherAbaPartida(d,ancora);
  if(!d.provisoria)buscarTransmissao(d);
  appEl.style.minHeight='';
  restaurarAncoraDepois(ancora);
}
function preencherAbaPartida(d,ancora){
  const m=d.match;
  const y=window.scrollY;
  const c=$('#partida-conteudo'); if(!c)return;
  /* Altura mínima = altura atual enquanto a aba nova carrega: sem isso o
     documento encolhe, o navegador corta a rolagem e a tela "volta pra cima".
     No redesenho ao vivo a âncora vem de antes da troca (capturar depois
     pegava a rolagem já cortada e restaurava no lugar errado). */
  c.style.minHeight=c.offsetHeight?c.offsetHeight+'px':'';
  const restaurar=()=>{c.style.minHeight='';
    if(ancora)restaurarAncora(ancora);
    else if(Math.abs(window.scrollY-y)>2)window.scrollTo(0,y);};
  if(S.matchTab==='aovivo')c.innerHTML=htmlAoVivo(d)+bloco('destaques','Destaques da partida',htmlDestaques(d),{classe:'sem-cartao'})+htmlStats(d);
  else if(S.matchTab==='escalacao')c.innerHTML=htmlEscalacao(d)+htmlDesfalques(d);
  else if(S.matchTab==='noticias')c.innerHTML=htmlNoticias(d.news,m);
  else if(S.matchTab==='confronto'||S.matchTab==='analise'||S.matchTab==='jogadores'){
    const chave=S.matchTab+':'+m.id+':'+m.home.score+'x'+m.away.score+':'+premium;
    cacheCliente.abaHtml=cacheCliente.abaHtml||{};
    cacheCliente.abaGerando=cacheCliente.abaGerando||{};
    c.innerHTML=cacheCliente.abaHtml[chave]||carregando();
    /* clicar Análise->Escalações->Análise rápido gerava a análise de
       novo a cada clique (2 buscas de recentes + 2 de stats por vez):
       a geração em andamento é reaproveitada */
    if(!cacheCliente.abaHtml[chave]&&!cacheCliente.abaGerando[chave])
      cacheCliente.abaGerando[chave]=(S.matchTab==='analise'?htmlAnalise(d):S.matchTab==='jogadores'?htmlJogadores(d):htmlConfronto(d))
        .then(h=>{cacheCliente.abaHtml[chave]=h;return h;})
        .finally(()=>{delete cacheCliente.abaGerando[chave];});
    const gerar=cacheCliente.abaGerando[chave];
    if(gerar)gerar.then(h=>{
      const el=$('#partida-conteudo');
      /* só escreve se ele ainda tá nesta aba, nesta partida, neste placar:
         resposta velha não pinta por cima do clique seguinte */
      const chaveAtual=S.matchTab+':'+(partidaAtual?partidaAtual.match.id:'')+':'
        +(partidaAtual?partidaAtual.match.home.score+'x'+partidaAtual.match.away.score:'')+':'+premium;
      if(S.view==='partida'&&el&&chaveAtual===chave){
        if(el.innerHTML!==h){el.innerHTML=h;ligarJogadores(el,d);ligarConfronto(el);}
        restaurar();}
      else if(S.view==='partida'&&el&&partidaAtual
        &&String(partidaAtual.match.id)===String(m.id)
        &&chave.split(':')[0]===S.matchTab){
        /* placar/premium mudou durante a geração: descartar sem repintar
           deixava o "Carregando" eterno (tick só repinta se a assinatura
           mudar de novo). Gera/pinta com o dado atual — recentes/stats
           já estão guardados, então entra na hora. */
        assinaturaAba=assinaturaDaAba(partidaAtual);
        preencherAbaPartida(partidaAtual);}})
      .catch(()=>{const el=$('#partida-conteudo');
        const chaveAtual=S.matchTab+':'+(partidaAtual?partidaAtual.match.id:'')+':'
          +(partidaAtual?partidaAtual.match.home.score+'x'+partidaAtual.match.away.score:'')+':'+premium;
        if(S.view==='partida'&&el&&partidaAtual
          &&String(partidaAtual.match.id)===String(m.id)
          &&chave.split(':')[0]===S.matchTab&&chaveAtual!==chave){
          assinaturaAba=assinaturaDaAba(partidaAtual);
          preencherAbaPartida(partidaAtual);}
        else if(S.view==='partida'&&el&&S.matchTab+':'+m.id===chave.split(':').slice(0,2).join(':')
          &&!cacheCliente.abaHtml[chave])
          el.innerHTML=bloco('analise-basica',S.matchTab==='analise'?'Análise do confronto':S.matchTab==='jogadores'?'Projeção dos jogadores':'Confrontos diretos',
            '<div class="vazio">'+(S.matchTab==='confronto'?'Sem confronto direto recente.':'Projeção indisponível neste jogo agora.')+'</div>',{dentro:true,classe:'cartao-analise'});});}
  ligarLances(c);ligarJogadores(c,d);ligarConfronto(c);
  const bola=c.querySelector('.bola');
  if(bola){
    const alvo={x:Number(bola.dataset.bx),y:Number(bola.dataset.by)};
    const antes=window._bolaPos;
    if(antes&&(Math.abs(antes.x-alvo.x)>1||Math.abs(antes.y-alvo.y)>1)){
      bola.style.transition='none';
      bola.style.left=antes.x+'%';bola.style.top=antes.y+'%';
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        bola.style.transition='left 1.4s cubic-bezier(.4,0,.2,1),top 1.4s cubic-bezier(.4,0,.2,1)';
        bola.style.left=alvo.x+'%';bola.style.top=alvo.y+'%';}));
    }
    window._bolaPos=alvo;
  }
  if(!['confronto','analise','jogadores'].includes(S.matchTab))requestAnimationFrame(restaurar);
  else if(cacheCliente.abaHtml&&cacheCliente.abaHtml[S.matchTab+':'+m.id+':'+m.home.score+'x'+m.away.score+':'+premium])
    requestAnimationFrame(restaurar);
}
function htmlInfoJogo(d){
  const m=d.match;
  const dataExt=new Date(m.date).toLocaleDateString('pt-BR',{timeZone:'America/Boa_Vista',weekday:'long',day:'2-digit',month:'long'})
    +' às '+hora(m.date)+' (horário de Boa Vista)';
  const ICO_INFO={
    trofeu:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4h10v5a5 5 0 0 1-10 0V4Z"/><path d="M7 5H4a1 1 0 0 0-1 1c0 2.2 1.8 4 4 4M17 5h3a1 1 0 0 1 1 1c0 2.2-1.8 4-4 4M12 14v3M8.5 20h7M10 17h4l.7 3H9.3L10 17Z"/></svg>',
    calendario:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="3.5" y="5" width="17" height="16" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
    local:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-5.6-7-11a7 7 0 0 1 14 0c0 5.4-7 11-7 11Z"/><circle cx="12" cy="10" r="2.6"/></svg>',
    apito:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="15" r="5.5"/><circle cx="9" cy="15" r="1.6"/><path d="M12.5 11.5 20 9l-1.2 3.4-5 .6"/></svg>',
    tv:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="m8.5 3 3.5 4 3.5-4"/></svg>',
    publico:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="9" cy="8.5" r="3.5"/><path d="M3 20c.8-3.2 3-4.8 6-4.8s5.2 1.6 6 4.8M16 5.6a3.5 3.5 0 0 1 0 5.9M18.6 15.5c1.4.7 2.3 2.1 2.7 4.5"/></svg>',
    clima:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18h9.5a4.5 4.5 0 0 0 .8-8.9A6 6 0 0 0 5.6 11 3.8 3.8 0 0 0 7 18Z"/></svg>'};
  const linha=(ico,rotulo,valor)=>valor?`<div class="info-linha"><span class="info-ico">${ICO_INFO[ico]}</span>
    <span class="info-txt"><small>${rotulo}</small><b>${valor}</b></span></div>`:'';
  const listaCanais=Array.isArray(d.broadcast)?d.broadcast
    :(d.broadcast?d.broadcast.split('·').map(c=>({nome:c.trim(),rotulo:''})):[ ]);
  const caixa=s=>String(s||'').replace(/\b(BRASIL|EUA|REINO UNIDO|STREAMING|TV|JOGOS SELECIONADOS)\b/g,x=>({'BRASIL':'Brasil','EUA':'EUA','REINO UNIDO':'Reino Unido','STREAMING':'Streaming','TV':'TV','JOGOS SELECIONADOS':'jogos selecionados'}[x]));
  const canais=listaCanais.length?listaCanais.map(c=>
      `<span class="selo-canal">${esc(c.nome)}${c.rotulo?` <small>· ${esc(caixa(c.rotulo))}</small>`:''}</span>`).join(' ')
    :'<span id="transmissao">'+bolinhas()+'</span>';
  /* foto que falhou não volta a cada redesenho ao vivo (entrava com
     156px e saía no erro, empurrando a tela) */
  const foto=d.venueImage&&!(window._venueFalhou&&window._venueFalhou.has(d.venueImage))
    ?`<div class="info-foto"><img src="${esc(d.venueImage)}" alt="" loading="lazy" onerror="(window._venueFalhou=window._venueFalhou||new Set()).add(this.src);this.parentNode.remove()">
    ${d.venue?`<span class="info-foto-nome">${esc(d.venue)}</span>`:''}</div>`:'';
  return bloco('info','Informações do jogo',foto+`<div class="info-corpo">`+
    linha('trofeu','Competição',logoLigaHtml(m.leagueLogo,m.leagueName||m.league,'liga-info'))+
    linha('calendario','Data e hora',esc(dataExt))+
    linha('local','Local',esc([d.venue,d.city].filter(Boolean).join(' — ')))+
    linha('apito','Árbitro',esc((d.officials||[]).join(', ')))+
    linha('tv','Onde assistir',canais)+
    linha('publico','Capacidade do estádio',d.capacity?Number(d.capacity).toLocaleString('pt-BR')+' lugares':'')+
    linha('publico','Público',d.attendance?Number(d.attendance).toLocaleString('pt-BR'):'')+
    linha('clima','Clima',esc(d.weather||''))+`</div>`,{dentro:true,classe:'cartao-info'});
}
function totalDesfalques(d){
  return (d.injuries||[]).reduce((n,t)=>n+(t.list||[]).length,0);
}
function htmlDesfalques(d){
  if(!totalDesfalques(d))return '';
  const corpo=(d.injuries||[]).filter(t=>t.list.length).map(t=>
    `<div class="ultimas-cab">${escudoHtml(t.logo,t.team,'')}<b>${esc(t.team)}</b></div>`+
    t.list.map(i=>`<button class="jogador-linha" data-jogador="${esc(i.player)}">
      ${fotoJogador({name:i.player,id:''})}
      <span class="info"><b>${esc(i.player)}</b>
      <small>${esc([traduzPosicao(d.match&&d.match.sport,i.position),i.detail||i.status,i.retorno?'volta: '+i.retorno:''].filter(Boolean).join(' · '))}</small></span>
      <span class="desfalque-selo">fora</span></button>`).join('')).join('');
  return `<div id="bloco-desfalques">${bloco('desfalques','Lesionados e desfalques',corpo,{classe:'cartao-lista'})}</div>`;
}
/* Recentes/stats do time não mudam durante a partida: guarda a promessa
   por 2min pra clicar Análise<->Confronto não refazer as buscas. */
function buscaGuardada(chave,fn){
  cacheCliente.buscas=cacheCliente.buscas||{};
  const g=cacheCliente.buscas[chave];
  if(g&&Date.now()-g.em<120000)return g.promessa;
  const promessa=fn();
  cacheCliente.buscas[chave]={em:Date.now(),promessa};
  promessa.catch(()=>{if(cacheCliente.buscas[chave]&&cacheCliente.buscas[chave].promessa===promessa)
    delete cacheCliente.buscas[chave];});
  return promessa;
}
async function recentesDosDois(d){
  const m=d.match;
  /* Teto no cliente também: 9s e a análise monta com o que tiver
     (amostra vazia é puxada pra média do esporte) — nunca carregando eterno. */
  const busca=t=>buscaGuardada('recent|'+m.sport+'|'+m.league+'|'+t.id,()=>
    api(`/api/recent?sport=${m.sport}&league=${m.league}&team=${t.id}&name=${encodeURIComponent(t.name)}`,9000)
      .then(x=>x.recent).catch(()=>[]));
  return Promise.all([busca(m.home),busca(m.away)]);
}
function statsDoTime(m,t){
  return buscaGuardada('tstats|'+m.sport+'|'+m.league+'|'+t.id,()=>
    api(`/api/team-stats?sport=${m.sport}&league=${m.league}&team=${t.id}`,9000)
      .catch(()=>({stats:{},games:0})));
}
function linhaForma(nome,rows){
  return `<div class="linha-info"><span>${esc(nome)}</span><b><span class="forma">${
    rows.slice(-5).map(r=>`<i class="${r.result}" title="${esc(r.opp)} ${r.gf}x${r.ga}">${r.result}</i>`).join('')||'—'}</span></b></div>`+
    rows.slice(-5).reverse().map(r=>`<div class="linha-info"><span>${r.home?'Casa':'Fora'} · ${esc(r.opp)}</span><b>${r.gf} × ${r.ga}</b></div>`).join('');
}
async function htmlConfronto(d){
  const m=d.match;const [rh,ra]=await recentesDosDois(d);
  /* tocar numa partida já passada abre direto aquela partida */
  const abrir=r=>r.id&&r.casa?` data-partida-passada='${esc(JSON.stringify({
      sport:m.sport,league:r.league||m.league,id:r.id,leagueName:m.leagueName,
      leagueLogo:m.leagueLogo||'',state:'post',date:r.date,home:r.casa,away:r.fora}))}'`:'';
  const ultimas=(time,rows)=>`<div class="ultimas-cab">${escudoHtml(time.logo,time.name,time.abbr)}<b>${esc(time.name)}</b>
      <span class="forma">${rows.slice(-5).map(r=>`<i class="${r.result}">${r.result}</i>`).join('')}</span></div>`+
    rows.slice(-10).reverse().map(r=>`<${r.id&&r.casa?'button':'div'} class="ultima-linha${r.id&&r.casa?' clicavel':''}"${abrir(r)}>
      <i class="chip-resultado ${r.result}">${r.result}</i>
      <span class="ultima-data">${new Date(r.date).toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',year:'2-digit'})}</span>
      ${escudoHtml(r.oppLogo,r.opp,'')}
      <span class="ultima-opp">${esc(r.opp)} <small>${r.home?'em casa':'fora'}</small></span>
      <b>${r.gf} × ${r.ga}</b>${r.id&&r.casa?'<span class="jogador-seta">›</span>':''}</${r.id&&r.casa?'button':'div'}>`).join('');
  const diretos=rh.filter(r=>r.oppId===String(m.away.id)||normNomeCli(r.opp)===normNomeCli(m.away.name));
  let resumo='';
  if(diretos.length){
    const ult=diretos.slice(-5);
    const vh=ult.filter(r=>r.result==='V').length, e=ult.filter(r=>r.result==='E').length, va=ult.filter(r=>r.result==='D').length;
    resumo=`<div class="separador" style="text-transform:none;font-size:14px;color:var(--txt)">Últimos ${ult.length} confrontos: ${nomeTimeHtml(m.home,m.home.abbr||'')} ${vh}V · ${e}E · ${nomeTimeHtml(m.away,m.away.abbr||'')} ${va}V</div>`;
  }
  const h2h=diretos.length?resumo+diretos.slice(-8).reverse().map(r=>
    `<${r.id&&r.casa?'button':'div'} class="h2h-linha${r.id&&r.casa?' clicavel':''}"${abrir(r)}><span>${new Date(r.date).toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',year:'2-digit'})}</span>
     <span class="h2h-casa">${nomeTimeHtml(r.home?m.home:m.away)}</span>
     <b class="selo-placar">${r.home?r.gf+' × '+r.ga:r.ga+' × '+r.gf}</b>
     <span>${nomeTimeHtml(r.home?m.away:m.home)}</span></${r.id&&r.casa?'button':'div'}>`).join('')
    :'<div class="vazio">Sem confronto direto recente.</div>';
  return bloco('ultimas10','Últimas 10 partidas',ultimas(m.home,rh)+ultimas(m.away,ra),{classe:'cartao-lista'})+
    bloco('h2h','Confrontos diretos',
      `<div class="confronto-liga">${logoLigaHtml(m.leagueLogo,m.leagueName||m.league)}</div>`+h2h,
      {classe:'cartao-lista'});
}
function ligarConfronto(raiz){
  if(!raiz)return;
  raiz.querySelectorAll('[data-partida-passada]').forEach(b=>b.onclick=()=>{
    try{const j=JSON.parse(b.dataset.partidaPassada);
      /* a própria partida aberta (confronto direto de hoje): só troca pra Ao vivo */
      if(partidaAtual&&String(partidaAtual.match.id)===String(j.id)){
        const aba=document.querySelector('[data-mtab=aovivo]');if(aba)aba.click();return;}
      ir('partida',{match:j,matchTab:'aovivo'});}catch(e){}
  });
}
const normNomeCli=s=>(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim();
async function buscarTransmissao(d){
  const el=$('#transmissao');if(!el)return;
  const idPartida=String(d.match.id);
  try{const q=`${d.match.home.name} x ${d.match.away.name} onde assistir transmissão`;
    const v=await api('/api/webinfo?q='+encodeURIComponent(q),15000);
    /* trocou de partida no meio: canal da partida velha não entra aqui */
    if(!el.isConnected||!partidaAtual||String(partidaAtual.match.id)!==idPartida)return;
    const caixaWeb=x=>String(x).replace(/\b(BRASIL|STREAMING|JOGOS SELECIONADOS)\b/g,y=>({'BRASIL':'Brasil','STREAMING':'Streaming','JOGOS SELECIONADOS':'jogos selecionados'}[y]));
    el.innerHTML=v.channels.length?v.channels.map(c=>'<span class="selo-canal">'+esc(caixaWeb(c))+'</span>').join(' '):'não confirmado ainda';
  }catch(e){if(el.isConnected)el.textContent='ainda não confirmado';}
}
function notaJogador(stats){
  const n=k=>Number((stats||{})[k]||0);
  let nota=6.4+n('totalGoals')*1.1+n('goalAssists')*.7+n('shotsOnTarget')*.18+n('totalShots')*.05
    +n('saves')*.35-n('yellowCards')*.4-n('redCards')*1.2-n('ownGoals')*1.2;
  return Math.max(4.5,Math.min(10,nota));
}
/* [mandante, visitante] pelo teamId, nunca pela ordem crua da fonte:
   o boxscore da ESPN vem [visitante, mandante] nos esportes americanos
   e [mandante, visitante] no futebol — assumir índice invertia stats,
   posse, destaques e escalação (DET×ORL). Servidor já normaliza; aqui
   é a defesa pra qualquer fonte. */
function porMandante(d,lista){
  const m=d&&d.match;if(!m||!lista)return lista||[];
  const peso=t=>String(t.teamId)===String(m.home.id)?0
    :String(t.teamId)===String(m.away.id)?1:2;
  return lista.slice().sort((a,b)=>peso(a)-peso(b));
}

/* Nada em branco no cliente também (defesa se a fonte falhar): lances,
   destaques e estatísticas montados com sets/parciais, placar, elenco e
   contexto que já vieram na partida — sem inventar dado. */
function parciaisCliente(d){
  const m=d.match;let sets=(d.sets||[]).filter(x=>x&&x.home!=null&&x.away!=null&&!/atual|sets/i.test(x.nome||''));
  if(!sets.length&&(m.home.sets||[]).length)
    sets=m.home.sets.map((v,i)=>({home:v,away:(m.away.sets||[])[i]}))
      .filter(x=>x.home!=null&&x.away!=null);
  return sets;
}
function contextoPlays(d){
  const m=d.match,sets=parciaisCliente(d);
  const parcial=m.sport==='tenis'||m.sport==='volei'?'set':'período';
  if(sets.length&&m.state!=='pre'){
    let sh=0,sa=0;
    return sets.map((st,i)=>{
      if(st.home>st.away)sh++;else if(st.away>st.home)sa++;
      return {id:'ctx-'+i,period:i+1,clock:st.home+'×'+st.away,
        text:`${m.home.name} ${st.home} × ${st.away} ${m.away.name}`,
        type:(m.state==='in'&&i===sets.length-1?'Parcial do ':'Fim do ')+(i+1)+'º '+parcial,scoring:true,
        homeScore:['tenis','volei'].includes(m.sport)?sh:null,
        awayScore:['tenis','volei'].includes(m.sport)?sa:null,
        teamId:st.home>st.away?String(m.home.id):String(m.away.id),player:'',playerId:''};
    }).reverse();
  }
  const quando=new Date(m.date);
  const dataTxt=isNaN(quando.getTime())?'':quando.toLocaleString('pt-BR',
    {timeZone:'America/Boa_Vista',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  const linhas=m.state==='pre'
    ?[{type:'Pré-jogo',text:`${m.home.name} x ${m.away.name}${m.leagueName?' · '+m.leagueName:''}`},
      ...(dataTxt?[{type:'Data e hora',text:dataTxt+' (horário de Boa Vista)'}]:[]),
      ...((d.venue||m.venue)?[{type:'Local',text:d.venue||m.venue}]:[]),
      ...(m.court?[{type:'Quadra',text:m.court}]:[])]
    :[{type:m.state==='post'?'Fim de jogo':'Placar atual',scoring:true,
       homeScore:m.home.score,awayScore:m.away.score,
       text:`${m.home.name} ${m.home.score==null?'':m.home.score} × ${m.away.score==null?'':m.away.score} ${m.away.name}`},
      ...(m.leagueName?[{type:'Competição',text:m.leagueName}]:[]),
      ...((d.venue||m.venue)?[{type:'Local',text:d.venue||m.venue}]:[])];
  return linhas.map((l,i)=>({id:'ctx-'+i,period:0,clock:'',text:l.text,type:l.type,
    scoring:!!l.scoring,homeScore:l.homeScore!=null?l.homeScore:null,
    awayScore:l.awayScore!=null?l.awayScore:null,teamId:'',player:'',playerId:''})).reverse();
}
function htmlDestaquesReserva(d){
  const m=d.match,times=[m.home,m.away],porTime=[[],[]];
  (d.rosters||[]).forEach(r=>{
    const lado=String(r.teamId)===String(m.home.id)?0:String(r.teamId)===String(m.away.id)?1:null;
    if(lado==null)return;
    porTime[lado]=(r.roster||[]).filter(x=>x.name)
      .sort((a,b)=>(b.starter?1:0)-(a.starter?1:0)).slice(0,3)
      .map(x=>({nome:x.name,id:x.id||'',v:x.jersey?'nº '+x.jersey:'—',
        cat:(x.starter?'Titular':'Elenco')+(x.position?' · '+traduzPosicao(m.sport,x.position):'')}));
  });
  const setsRes=parciaisCliente(d);
  times.forEach((t,lado)=>{
    if(porTime[lado].length)return;
    /* tênis: score é a soma dos games — sets vencidos sai das parciais */
    if(['tenis','volei'].includes(m.sport)&&setsRes.length&&m.state!=='pre'){
      const venc=setsRes.filter(x=>lado===0?x.home>x.away:x.away>x.home).length;
      porTime[lado]=[{nome:t.name,id:'',v:String(venc),cat:'Sets vencidos'}];
    }else
      porTime[lado]=[{nome:t.name,id:'',v:t.score==null?'—':String(t.score),
        cat:m.state==='pre'?'Em quadra':(m.sport==='tenis'?'Games vencidos':m.sport==='volei'?'Sets vencidos':'Placar')}];
  });
  return `<div class="destaques-grade">${porTime.map((l,ti)=>`<div class="destaque-time">
    <div class="destaque-sigla">${nomeTimeHtml(times[ti],times[ti].abbr||times[ti].name)}</div>
    ${l.map(x=>`<button class="destaque-linha" data-jogador="${esc(x.nome)}">
      ${fotoJogador({name:x.nome,id:x.id})}
      <span class="info"><b>${esc(x.nome)}</b><small>${esc(x.cat)}</small></span>
      <span class="destaque-valor">${esc(x.v)}</span></button>`).join('')}</div>`).join('')}</div>`;
}
function itensStatsReserva(d){
  const m=d.match,sets=parciaisCliente(d),itens=[];
  const unidade={tenis:'Games',volei:'Pontos',handebol:'Gols',futebol:'Gols'}[m.sport]||'Pontos';
  const parcial=m.sport==='tenis'||m.sport==='volei'?'set':'período';
  if(sets.length&&m.state!=='pre'){
    const soma=l=>sets.reduce((s2,x)=>s2+(Number(x[l])||0),0);
    const venc=l=>sets.filter(x=>l==='home'?x.home>x.away:x.away>x.home).length;
    if(['tenis','volei'].includes(m.sport))
      itens.push({label:'Sets vencidos',casa:String(venc('home')),fora:String(venc('away'))});
    itens.push({label:unidade+(m.sport==='tenis'?' vencidos':' no jogo'),casa:String(soma('home')),fora:String(soma('away'))});
    sets.forEach((st,i)=>itens.push({label:(i+1)+'º '+parcial,casa:String(st.home),fora:String(st.away)}));
  }
  if(!itens.length&&(m.home.record||m.away.record)){
    const rec=r=>String(r||'').split('-').map(Number);
    const rh=rec(m.home.record),ra=rec(m.away.record);
    itens.push({label:'Vitórias na temporada',casa:String(rh[0]||0),fora:String(ra[0]||0)});
    itens.push({label:'Derrotas na temporada',casa:String(rh[1]||0),fora:String(ra[1]||0)});
  }
  if(!itens.length&&m.home.score!=null&&m.away.score!=null)
    itens.push({label:unidade+' no jogo',casa:String(m.home.score),fora:String(m.away.score)});
  if(!itens.length)
    itens.push({label:'Confronto',casa:'—',fora:'—'});
  return itens;
}

function htmlDestaques(d){
  const m=d.match;const times=[m.home,m.away];
  if((d.leaders||[]).length){
    const porTime=times.map(t=>(d.leaders||[]).find(l=>String(l.teamId)===String(t.id)));
    if(porTime.some(Boolean))
      return `<div class="destaques-grade">${porTime.map((l,ti)=>l?`<div class="destaque-time">
        <div class="destaque-sigla">${nomeTimeHtml(times[ti],times[ti].abbr||times[ti].name)}</div>
        ${l.list.map(x=>`<button class="destaque-linha" data-jogador="${esc(x.player)}">
          ${fotoJogador({name:x.player,id:x.id})}
          <span class="info"><b>${esc(x.player)}</b>
          <small>${esc(x.cat)}${x.position?' · '+esc(traduzPosicao(m.sport,x.position)):''}${x.jersey?' · nº '+esc(x.jersey):''}</small></span>
          <span class="destaque-valor">${esc(x.value)}</span></button>`).join('')}</div>`:'').join('')}</div>`;
  }
  const porTime=[[],[]];
  porMandante(d,d.players).forEach((t,ti)=>{for(const g of t.groups)for(const a of g.athletes){
    const ptsIdx=g.names.findIndex(n=>/points|goals/i.test(n));
    if(ptsIdx>=0&&Number(a.stats[ptsIdx])>0)
      porTime[ti].push({nome:a.name,id:a.id,v:a.stats[ptsIdx],cat:m.sport==='futebol'?'gols':'pontos',imp:Number(a.stats[ptsIdx])});
  }});
  if(!porTime[0].length&&!porTime[1].length){
    porMandante(d,d.rosters).forEach((r,ti)=>{for(const p of r.roster){
      const st=p.stats||{};
      const impacto=Number(st.totalGoals||0)*3+Number(st.goalAssists||0)*2+Number(st.shotsOnTarget||0)
        +Number(st.saves||0)*1.5+Number(st.totalShots||0)*.3;
      if(impacto>0)porTime[ti].push({nome:p.name,id:p.id,v:fmt1(notaJogador(st)),
        cat:Number(st.totalGoals||0)>0?st.totalGoals+(Number(st.totalGoals)>1?' gols':' gol'):(traduzPosicao(m.sport,p.position)||'nota'),imp:impacto});
    }});
  }
  porTime.forEach(l=>l.sort((a,b)=>b.imp-a.imp));
  if(porTime.some(l=>!l.length)&&porTime.some(l=>l.length)){
    /* um lado sem destaque: elenco/placar daquele lado, sem ficar torto */
    const reserva=htmlDestaquesReserva(d);
    if(reserva&&!porTime[0].length&&!porTime[1].length)return reserva;
  }
  if(!porTime[0].length&&!porTime[1].length)return htmlDestaquesReserva(d);
  return `<div class="destaques-grade">${porTime.map((l,ti)=>l.length?`<div class="destaque-time">
    <div class="destaque-sigla">${nomeTimeHtml(times[ti],times[ti].abbr||times[ti].name)}</div>
    ${l.slice(0,3).map(x=>`<button class="destaque-linha" data-jogador="${esc(x.nome)}">
      ${fotoJogador({name:x.nome,id:x.id})}
      <span class="info"><b>${esc(x.nome)}</b><small>${esc(x.cat)}</small></span>
      <span class="destaque-valor">${esc(x.v)}</span></button>`).join('')}</div>`:'').join('')}</div>`;
}

/* Onde a bola tá, pelo lance real mais recente (sem inventar posição
   exata): gol/chute/escanteio = área de ataque do time; falta = campo de
   defesa de quem fez; lance comum = momentum dos últimos lances. */
function posicaoBola(m,plays,shots,sit){
  if(m.sport==='futebol-americano'&&sit&&sit.yardLine!=null)
    return {x:10+sit.yardLine*.8,y:50,ataque:sit.posseId===String(m.home.id)?'home':'away'};
  if(m.sport==='beisebol')return {x:50,y:72,ataque:''};
  if(m.sport==='tenis'||m.sport==='volei'){
    const ultimo=(plays||[])[0];
    const casa=ultimo&&String(ultimo.teamId)===String(m.home.id);
    return {x:casa?72:28,y:50,ataque:casa?'home':'away'};}
  const lista=(plays||[]).filter(p=>p.type||p.text);
  const ultimo=lista[0];
  const chute=(shots||[]).slice().sort((a,b)=>b.min-a.min)[0];
  const minUltimo=ultimo?parseInt(ultimo.clock)||0:0;
  if(chute&&chute.min>=minUltimo-1)
    return {x:chute.x,y:chute.y,ataque:chute.team,gol:chute.gol};
  if(ultimo&&ultimo.x!=null)return {x:ultimo.x,y:ultimo.y,
    ataque:String(ultimo.teamId)===String(m.home.id)?'home'
      :String(ultimo.teamId)===String(m.away.id)?'away':''};
  if(!ultimo)return {x:50,y:50,ataque:''};
  const casa=String(ultimo.teamId)===String(m.home.id);
  const fora=String(ultimo.teamId)===String(m.away.id);
  const t=(ultimo.type||'').toLowerCase();
  const yAlt=(minUltimo%3)*14+36; // varia a altura sem inventar lance
  if(/gol|chute|finaliza|defesa|pênalti|penalti/.test(t)&&(casa||fora))
    return {x:casa?88:12,y:yAlt,ataque:casa?'home':'away',gol:!!ultimo.scoring};
  if(/escanteio/.test(t)&&(casa||fora))
    return {x:casa?96:4,y:minUltimo%2?10:90,ataque:casa?'home':'away'};
  if(/impedimento/.test(t)&&(casa||fora))
    return {x:casa?72:28,y:yAlt,ataque:casa?'home':'away'};
  if(/falta|cartão/.test(t)&&(casa||fora))
    return {x:casa?34:66,y:yAlt,ataque:casa?'away':'home'};
  if(/substitui|intervalo|início|fim/.test(t))return {x:50,y:50,ataque:''};
  // momentum: quem apareceu mais nos últimos 10 lances tá com a bola
  const recentes=lista.slice(0,10);
  const nh=recentes.filter(p=>String(p.teamId)===String(m.home.id)).length;
  const na=recentes.filter(p=>String(p.teamId)===String(m.away.id)).length;
  if(nh+na>=3){
    const x=50+((nh-na)/(nh+na))*32;
    return {x,y:yAlt,ataque:nh>na?'home':na>nh?'away':''};
  }
  return {x:casa?62:fora?38:50,y:yAlt,ataque:casa?'home':fora?'away':''};
}
/* Telinha detalhada por esporte (modelo do Flávio): cada campo/quadra
   com suas particularidades — endzones com nome, jardas numeradas, seta
   da campanha, down & distância, quadra de basquete, rink, diamante,
   quadra de tênis/vôlei/handebol, campo de rugby. Animado seguindo o
   lance real: bola se move, seta mostra quem ataca, lance novo pulsa. */
function campoSvg(m,plays,shots,d){
  const sit=(d&&d.situacao)||null;
  const pos=posicaoBola(m,plays,shots,sit);
  const bx=Math.max(3,Math.min(97,pos.x)), by=Math.max(5,Math.min(95,pos.y));
  const selo=(t,cls)=>`<span class="telinha-selo ${cls}">${escudoHtml(t.logo,t.name,t.abbr)}${esc(t.abbr||t.name)}</span>`;
  const chipTime=(rotulo,time)=>`${rotulo} ${nomeTimeHtml(time,time.abbr||time.name)}`;
  const status=m.state==='post'?'Encerrado':m.state==='in'?esc(tempoJogo(m)):hora(m.date);
  const abH=m.home.abbr||m.home.name, abA=m.away.abbr||m.away.name;
  const W='rgba(255,255,255,.6)';
  const faixas=(c1,c2,n=10)=>Array.from({length:n},(_,i)=>`<rect x="${i*(100/n)}" width="${100/n}" height="62" fill="${i%2?c2:c1}"/>`).join('');
  let fundo='',linhas='',extras='',chip='';
  const ataqueDir=pos.ataque==='home'?1:pos.ataque==='away'?-1:0;
  const setaAtaque=(x,y,dir,cor='#f5b83d')=>dir?`<g class="seta-ataque" stroke="${cor}" fill="${cor}" opacity=".9">
    <line x1="${x}" y1="${y}" x2="${x+dir*7}" y2="${y}" stroke-width="1.2"/>
    <path d="M${x+dir*10} ${y} l${-dir*3.4} -2 v4 Z" stroke="none"/></g>`:'';
  switch(m.sport){
  case 'futebol-americano':{
    fundo=faixas('#14532d','#166534',12)
      +`<rect x="0" width="10" height="62" fill="#1e3a8a"/><rect x="90" width="10" height="62" fill="#7f1d1d"/>
        <text x="5" y="31" class="endzone-txt" transform="rotate(-90 5 31)">${esc(abH)}</text>
        <text x="95" y="31" class="endzone-txt" transform="rotate(90 95 31)">${esc(abA)}</text>`;
    let jardas='';
    for(let i=0;i<=10;i++){const x=10+i*8;
      jardas+=`<line x1="${x}" y1="2" x2="${x}" y2="60" stroke="${W}" stroke-width="${i===5?'.9':'.45'}"/>`;
      const num=i<=5?i*10:(10-i)*10;
      if(num>0)jardas+=`<text x="${x}" y="9" class="jarda-txt">${num}</text><text x="${x}" y="57" class="jarda-txt">${num}</text>`;}
    let hashes='';
    for(let i=0;i<=50;i++){const x=10+i*1.6;
      hashes+=`<line x1="${x}" y1="24" x2="${x}" y2="26.4" stroke="${W}" stroke-width=".4"/><line x1="${x}" y1="35.6" x2="${x}" y2="38" stroke="${W}" stroke-width=".4"/>`;}
    linhas=`<rect x="0" y="2" width="100" height="58" fill="none" stroke="${W}" stroke-width=".7"/>${jardas}${hashes}
      <path d="M3 24 v14 M0.6 24 h4.8 M99.4 24 h-4.8 M97 24 v14" stroke="#fde68a" fill="none" stroke-width="1"/>`;
    if(sit&&sit.yardLine!=null){
      const xBola=10+sit.yardLine*.8;
      const dir=sit.posseId===String(m.home.id)?1:-1;
      const xFirst=sit.distancia!=null?xBola+dir*sit.distancia*.8:null;
      if(sit.campanha&&sit.campanha.inicioYardLine!=null){
        const xIni=10+sit.campanha.inicioYardLine*.8;
        extras+=`<line x1="${xIni}" y1="31" x2="${xBola}" y2="31" stroke="#f5b83d" stroke-width="2.2" stroke-dasharray="3 1.6" class="linha-campanha"/>
          <circle cx="${xIni}" cy="31" r="1.5" fill="#f5b83d"/>`+setaAtaque(xBola,31,dir);
      }
      extras+=`<line x1="${xBola}" y1="2" x2="${xBola}" y2="60" stroke="#2563eb" stroke-width="1.1"/>`;
      if(xFirst!=null&&xFirst>10&&xFirst<90)
        extras+=`<line x1="${xFirst}" y1="2" x2="${xFirst}" y2="60" stroke="#f5b83d" stroke-width="1.1"/>`;
      const downTxt=sit.down?`${sit.down}º & ${sit.distancia>=sit.jardasProGol?'G':sit.distancia}`:'';
      chip=chipTime('Posse:',sit.posseId===String(m.home.id)?m.home:m.away)
        +(downTxt?' · '+downTxt:'')+(sit.textoPosse?' na '+esc(sit.textoPosse):'');
    }
    break;}
  case 'basquete':{
    fundo=faixas('#8a5a2b','#96652f',8);
    linhas=`<g stroke="${W}" fill="none" stroke-width=".7">
      <rect x="2" y="2" width="96" height="58"/><line x1="50" y1="2" x2="50" y2="60"/>
      <circle cx="50" cy="31" r="8"/><rect x="2" y="21" width="17" height="20"/><rect x="81" y="21" width="17" height="20"/>
      <circle cx="19" cy="31" r="5.5"/><circle cx="81" cy="31" r="5.5"/>
      <path d="M2 8 h7 A26 26 0 0 1 9 54 H2"/><path d="M98 8 h-7 A26 26 0 0 0 91 54 h7"/>
      <line x1="6" y1="27" x2="6" y2="35" stroke="#f8fafc" stroke-width="1.1"/><line x1="94" y1="27" x2="94" y2="35" stroke="#f8fafc" stroke-width="1.1"/>
      <circle cx="8.5" cy="31" r="1.7" stroke="#fb923c"/><circle cx="91.5" cy="31" r="1.7" stroke="#fb923c"/></g>`;
    extras=setaAtaque(bx-(ataqueDir>0?16:-16),14,ataqueDir);
    chip=pos.ataque?chipTime('Bola com',pos.ataque==='home'?m.home:m.away):'';
    break;}
  case 'hoquei':{
    fundo=`<rect width="100" height="62" fill="#dbeafe"/>`;
    linhas=`<g fill="none">
      <rect x="2" y="2" width="96" height="58" rx="9" stroke="#93c5fd" stroke-width=".8"/>
      <line x1="50" y1="2" x2="50" y2="60" stroke="#dc2626" stroke-width="1.4"/>
      <line x1="36" y1="2" x2="36" y2="60" stroke="#2563eb" stroke-width="3.4" opacity=".75"/>
      <line x1="64" y1="2" x2="64" y2="60" stroke="#2563eb" stroke-width="3.4" opacity=".75"/>
      <line x1="11" y1="2" x2="11" y2="60" stroke="#dc2626" stroke-width=".8"/>
      <line x1="89" y1="2" x2="89" y2="60" stroke="#dc2626" stroke-width=".8"/>
      <circle cx="50" cy="31" r="7" stroke="#2563eb" stroke-width=".7"/>
      ${[20,80].map(x=>[16,46].map(y=>`<circle cx="${x}" cy="${y}" r="6" stroke="#dc2626" stroke-width=".6"/><circle cx="${x}" cy="${y}" r="1" fill="#dc2626"/>`).join('')).join('')}
      <path d="M11 26 a5.5 5.5 0 0 1 0 10 Z" fill="#93c5fd" stroke="#dc2626" stroke-width=".6"/>
      <path d="M89 26 a5.5 5.5 0 0 0 0 10 Z" fill="#93c5fd" stroke="#dc2626" stroke-width=".6"/>
      <rect x="8.6" y="28.4" width="2.4" height="5.2" stroke="#dc2626" fill="none"/>
      <rect x="89" y="28.4" width="2.4" height="5.2" stroke="#dc2626" fill="none"/></g>`;
    extras=setaAtaque(bx-(ataqueDir>0?16:-16),10,ataqueDir,'#dc2626');
    chip=pos.ataque?chipTime('Puck com',pos.ataque==='home'?m.home:m.away):'';
    break;}
  case 'beisebol':{
    fundo=`<rect width="100" height="62" fill="#166534"/><path d="M50 54 L6 12 A58 58 0 0 1 94 12 Z" fill="#14532d"/>
      <path d="M50 54 L38 42 L50 30 L62 42 Z" fill="#b45309" opacity=".85"/>`;
    const base=(x,y,ocupada)=>`<rect x="${x-1.6}" y="${y-1.6}" width="3.2" height="3.2" transform="rotate(45 ${x} ${y})" fill="${ocupada?'#f5b83d':'#f8fafc'}"/>`;
    const bases=(sit&&sit.bases)||{};
    linhas=`<g stroke="${W}" fill="none" stroke-width=".7">
      <path d="M50 54 L6 12 M50 54 L94 12"/><path d="M38 42 L50 30 L62 42 L50 54 Z"/></g>
      <circle cx="50" cy="43" r="2.6" fill="#b45309"/>${base(62,42,bases.primeira)}${base(50,30,bases.segunda)}${base(38,42,bases.terceira)}${base(50,54,false)}`;
    if(sit&&sit.entrada)chip=`${sit.entrada}ª entrada (${sit.metade}) · ${sit.bolas||0} bolas · ${sit.strikes||0} strikes · ${sit.outs||0} outs`;
    break;}
  case 'tenis':{
    fundo=`<rect width="100" height="62" fill="#1d6fb8"/><rect x="8" y="6" width="84" height="50" fill="#2563eb"/>`;
    linhas=`<g stroke="#f8fafc" fill="none" stroke-width=".8">
      <rect x="8" y="6" width="84" height="50"/><line x1="8" y1="13" x2="92" y2="13"/><line x1="8" y1="49" x2="92" y2="49"/>
      <line x1="29" y1="13" x2="29" y2="49"/><line x1="71" y1="13" x2="71" y2="49"/>
      <line x1="29" y1="31" x2="71" y2="31"/></g>
      <line x1="50" y1="3" x2="50" y2="59" stroke="#0f172a" stroke-width="2.2"/>
      <line x1="50" y1="3" x2="50" y2="59" stroke="#f8fafc" stroke-width=".5" stroke-dasharray="1.6 1.6"/>`;
    const sets=(d&&d.sets)||[];
    if(sets.length)chip='Sets: '+sets.map(s2=>s2.home+'–'+s2.away).join(' · ');
    break;}
  case 'volei':{
    fundo=`<rect width="100" height="62" fill="#b45309"/><rect x="6" y="5" width="88" height="52" fill="#d97706"/>`;
    linhas=`<g stroke="#f8fafc" fill="none" stroke-width=".8">
      <rect x="6" y="5" width="88" height="52"/>
      <line x1="35" y1="5" x2="35" y2="57"/><line x1="65" y1="5" x2="65" y2="57"/></g>
      <line x1="50" y1="2" x2="50" y2="60" stroke="#0f172a" stroke-width="2.4"/>
      <line x1="50" y1="2" x2="50" y2="60" stroke="#f8fafc" stroke-width=".5" stroke-dasharray="1.6 1.6"/>
      <rect x="48.6" y="0" width="2.8" height="7" fill="#dc2626"/><rect x="48.6" y="55" width="2.8" height="7" fill="#dc2626"/>`;
    const sets=(d&&d.sets)||[];
    if(sets.length)chip='Sets: '+sets.map(s2=>s2.home+'–'+s2.away).join(' · ');
    extras=setaAtaque(bx-(ataqueDir>0?16:-16),12,ataqueDir);
    break;}
  case 'handebol':{
    fundo=faixas('#1e4d7a','#2563eb',8);
    linhas=`<g stroke="#f8fafc" fill="none" stroke-width=".8">
      <rect x="2" y="2" width="96" height="58"/><line x1="50" y1="2" x2="50" y2="60"/>
      <path d="M2 14 A17 17 0 0 1 2 48"/><path d="M98 14 A17 17 0 0 0 98 48"/>
      <path d="M2 8 A24 24 0 0 1 2 54" stroke-dasharray="2.4 2"/><path d="M98 8 A24 24 0 0 0 98 54" stroke-dasharray="2.4 2"/>
      <line x1="14" y1="31" x2="17" y2="31"/><line x1="83" y1="31" x2="86" y2="31"/></g>
      <rect x="0.6" y="26" width="2.6" height="10" fill="none" stroke="#dc2626" stroke-width="1.1"/>
      <rect x="96.8" y="26" width="2.6" height="10" fill="none" stroke="#dc2626" stroke-width="1.1"/>`;
    extras=setaAtaque(bx-(ataqueDir>0?16:-16),12,ataqueDir);
    chip=pos.ataque?chipTime('Bola com',pos.ataque==='home'?m.home:m.away):'';
    break;}
  case 'rugby':{
    fundo=faixas('#14532d','#166534',12)
      +`<rect x="0" width="8" height="62" fill="#1e3a8a" opacity=".85"/><rect x="92" width="8" height="62" fill="#7f1d1d" opacity=".85"/>
        <text x="4" y="31" class="endzone-txt" transform="rotate(-90 4 31)">${esc(abH)}</text>
        <text x="96" y="31" class="endzone-txt" transform="rotate(90 96 31)">${esc(abA)}</text>`;
    linhas=`<g stroke="${W}" fill="none" stroke-width=".6">
      <rect x="0" y="2" width="100" height="58"/>
      <line x1="8" y1="2" x2="8" y2="60"/><line x1="92" y1="2" x2="92" y2="60"/>
      <line x1="30" y1="2" x2="30" y2="60"/><line x1="70" y1="2" x2="70" y2="60"/>
      <line x1="50" y1="2" x2="50" y2="60" stroke-width=".9"/>
      <line x1="40" y1="2" x2="40" y2="60" stroke-dasharray="2.4 2"/><line x1="60" y1="2" x2="60" y2="60" stroke-dasharray="2.4 2"/>
      <path d="M8 24 v14 M5.4 24 h5.2" stroke="#fde68a" stroke-width="1"/>
      <path d="M92 24 v14 M89.4 24 h5.2" stroke="#fde68a" stroke-width="1"/></g>
      <text x="30" y="9" class="jarda-txt">22</text><text x="70" y="9" class="jarda-txt">22</text>
      <text x="50" y="9" class="jarda-txt">50</text>`;
    extras=setaAtaque(bx-(ataqueDir>0?16:-16),14,ataqueDir);
    chip=pos.ataque?chipTime('Bola com',pos.ataque==='home'?m.home:m.away):'';
    break;}
  default:{ // futebol
    fundo=faixas('#14532d','#166534',10);
    linhas=`<g stroke="${W}" fill="none" stroke-width=".7">
      <rect x="2" y="2" width="96" height="58"/><line x1="50" y1="2" x2="50" y2="60"/>
      <circle cx="50" cy="31" r="8.5"/><rect x="2" y="14" width="14" height="34"/><rect x="84" y="14" width="14" height="34"/>
      <rect x="2" y="22" width="6" height="18"/><rect x="92" y="22" width="6" height="18"/>
      <path d="M16 24 A8.5 8.5 0 0 1 16 38"/><path d="M84 24 A8.5 8.5 0 0 0 84 38"/>
      <path d="M2 6 A4 4 0 0 0 6 2 M98 6 A4 4 0 0 1 94 2 M2 56 A4 4 0 0 1 6 60 M98 56 A4 4 0 0 0 94 60"/></g>
      <circle cx="50" cy="31" r=".7" fill="rgba(255,255,255,.8)"/>
      <circle cx="12" cy="31" r=".7" fill="rgba(255,255,255,.8)"/><circle cx="88" cy="31" r=".7" fill="rgba(255,255,255,.8)"/>`;
    extras=setaAtaque(bx-(ataqueDir>0?16:-16),12,ataqueDir);
    chip=pos.gol?'⚽ GOL!':pos.ataque?chipTime('Bola com',pos.ataque==='home'?m.home:m.away):'';
  }}
  const pontosChute=(m.sport==='futebol'?(shots||[]):[]).map(c=>
    `<span class="ponto-chute ${c.gol?'gol':''} ${c.team}" style="left:${c.x}%;top:${c.y}%" title="${esc(c.player||'Chute')} ${c.min}'"></span>`).join('');
  const campanha=sit&&sit.campanha?`<div class="campanha-resumo">
    <b>Campanha atual · ${nomeTimeHtml(sit.posseId===String(m.home.id)?m.home:m.away,sit.posseAbbr||'')}</b>
    <span>${sit.campanha.jogadas} jogadas · ${sit.campanha.corridas} de corrida · ${sit.campanha.passes} de passe · ${sit.campanha.jardas} jardas</span></div>`:'';
  return `<div class="campo campo-${esc(m.sport)} ${pos.gol&&m.state==='in'?'campo-gol':''}">
    <svg viewBox="0 0 100 62" preserveAspectRatio="none" role="img" aria-label="Telinha da partida">
      ${fundo}${linhas}${extras}
    </svg>
    ${m.state==='in'&&pos.ataque?`<span class="brilho-ataque ${pos.ataque}"></span>`:''}
    ${pontosChute}
    ${selo(m.home,'esq')}${selo(m.away,'dir')}
    <span class="telinha-placar">${m.state==='in'?'<i class="ponto-vivo"></i>':''}${m.home.score==null?'':m.home.score+' × '+m.away.score+' · '}${status}</span>
    ${m.state==='in'&&chip?`<span class="telinha-ataque ${pos.ataque||'centro'}">${chip}</span>`:''}
    ${m.state==='in'?`<span class="bola bola-${esc(m.sport)} ${pos.gol?'bola-gol':''}" data-bx="${bx}" data-by="${by}" style="left:${bx}%;top:${by}%"><i></i></span>`:''}
  </div>${campanha}`;
}

function htmlPosse(d){
  const [a,b]=porMandante(d,d.stats);if(!a||!b)return '';
  const pa=(a.stats||[]).find(x=>x.name==='possessionPct'),pb=(b.stats||[]).find(x=>x.name==='possessionPct');
  if(!pa||!pb)return '';
  const va=parseFloat(String(pa.value).replace(',','.'))||0,vb=parseFloat(String(pb.value).replace(',','.'))||0;
  const pct=v=>String(v).replace('.',',')+(String(v).includes('%')?'':'%');
  return `<div class="posse"><div class="posse-nums"><span>${nomeTimeHtml(d.match.home,d.match.home.abbr||'')} ${pct(pa.value)}</span>
    <span>Posse de bola</span><span>${pct(pb.value)} ${nomeTimeHtml(d.match.away,d.match.away.abbr||'')}</span></div>
    <div class="barra"><i style="width:${va}%"></i><b style="width:${vb}%"></b></div></div>`;
}
function iconeLance(p){
  const t=(p.type||'').toLowerCase();
  const svg=(cor,desenho)=>`<span class="ico-lance"><svg viewBox="0 0 24 24" fill="none" stroke="${cor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${desenho}</svg></span>`;
  if(p.scoring||/^gol/.test(t))
    return svg('#22c55e','<circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/>');
  if(t.includes('amarelo'))return '<span class="ico-lance cartao-amarelo"></span>';
  if(t.includes('vermelho'))return '<span class="ico-lance cartao-vermelho"></span>';
  if(t.includes('escanteio'))
    return svg('#f5b83d','<path d="M6 21V4"/><path d="M6 4h11l-2.5 3.5L17 11H6" fill="#f5b83d" stroke="none"/>');
  if(t.includes('impedimento'))
    return svg('#f472b6','<path d="M6 21V4"/><path d="M6 4h11l-2.5 3.5L17 11H6" fill="#f472b6" stroke="none"/>');
  if(t.includes('pra fora')||t.includes('para fora'))
    return svg('#f472b6','<circle cx="15" cy="12" r="5"/><path d="M2 8h6M2 12h5M2 16h6"/>');
  if(t.includes('chute')||t.includes('finaliza'))
    return svg('#22c55e','<circle cx="15" cy="12" r="5"/><circle cx="15" cy="12" r="1.4" fill="#22c55e"/><path d="M2 8h6M2 12h5M2 16h6"/>');
  if(t.includes('defesa'))
    return svg('#38bdf8','<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3Z"/><path d="m9 12 2 2 4-4"/>');
  if(t.includes('falta'))
    return svg('#fb923c','<circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><circle cx="12" cy="16.5" r=".6" fill="#fb923c"/>');
  if(t.includes('substitui'))
    return svg('#8fa1b3','<path d="M4 8h13M13 4l4 4-4 4M20 16H7M11 12l-4 4 4 4"/>');
  if(t.includes('pênalti')||t.includes('penalti'))
    return svg('#f5b83d','<circle cx="12" cy="12" r="3"/><path d="M3 5v14M3 5h18M21 5v14"/>');
  if(t.includes('var'))
    return svg('#8fa1b3','<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M9 21h6"/>');
  if(t.includes('intervalo')||t.includes('início')||t.includes('fim'))
    return svg('#8fa1b3','<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>');
  if(/touchdown|home run|try|convers/.test(t))
    return svg('#22c55e','<ellipse cx="12" cy="12" rx="9" ry="5.5" transform="rotate(-30 12 12)"/><path d="M9 9.5l6 5M10.5 8.5l1 2M13.5 11.5l1 2"/>');
  if(/sack|intercept|fumble|turnover|roubo/.test(t))
    return svg('#fb923c','<path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z"/>');
  if(/passe|corrida|rush|punt|kickoff|field goal/.test(t))
    return svg('#38bdf8','<path d="M3 18c6-9 12-12 18-12"/><path d="M15 6h6v6"/>');
  if(/strikeout|eliminado|force out|double play/.test(t))
    return svg('#f472b6','<circle cx="12" cy="12" r="9"/><path d="M7 5c3 3 3 11 0 14M17 5c-3 3-3 11 0 14"/>');
  if(/faceoff|body check|penalidade/.test(t))
    return svg('#38bdf8','<path d="M4 4l9 13M20 4l-9 13M10 20h4"/>');
  if(/cesta|bandeja|enterrada|gancho|tapinha|ponte aérea|arremesso|ponto/.test(t))
    return svg(t.includes('errad')?'#f472b6':'#22c55e','<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>');
  if(t.includes('lance livre'))
    return svg('#22c55e','<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1" fill="#22c55e"/>');
  if(t.includes('rebote'))
    return svg('#38bdf8','<path d="M4 20V9M4 9l8-5 8 5v11"/><path d="M9 20v-6h6v6"/>');
  if(/perda de bola|passe errado|andou|violação|roubo/.test(t))
    return svg('#fb923c','<path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z"/>');
  if(t.includes('tempo técnico')||t.includes('tempo oficial')||t.includes('paralisação'))
    return svg('#8fa1b3','<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>');
  if(t.includes('toco'))
    return svg('#38bdf8','<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3Z"/><path d="m9 12 2 2 4-4"/>');
  if(t.includes('bola ao alto')||t.includes('faceoff'))
    return svg('#8fa1b3','<circle cx="12" cy="12" r="9"/><path d="M12 3v18"/>');
  return '<span class="ico-lance">•</span>';
}

/* cada lance marca período + relógio: "2ºQ 6:36", "2ºT 67'", "3ºP 12:04",
   "7ª alta", set com games/pontos — sem depender do separador */
function tempoLance(m,p){
  const per=rotuloPeriodoCurto(m.sport,p.period);
  const rel=String(p.clock||'').trim();
  if(!rel)return per;
  if(/set|entrada|alta|baixa/i.test(rel))return rel;
  if(m.sport==='tenis'||m.sport==='volei')return rel; // games/pontos do set
  return per?per+' '+rel:rel;
}
function htmlAoVivo(d){
  const m=d.match;const filtro=store.get('filtroLances','todos');
  const todos=d.plays||[];
  let plays=todos.filter(p=>p.type||p.text);
  if(filtro==='pontos')plays=plays.filter(p=>p.scoring);
  if(!plays.length)plays=todos.filter(p=>p.type||p.text); // filtro vazio mostra o que há
  if(!plays.length)plays=contextoPlays(d); // nunca "sem lances"
  plays=plays.slice(0,10); // interno: 10 lances mais recentes
  let ultimoPeriodo=null;let linhas='';
  const agoraMin=parseInt(m.clock)||0;
  for(const p of plays){
    if(p.period!==ultimoPeriodo){ultimoPeriodo=p.period;
      if(p.period)linhas+=`<div class="separador-lance"><span>${esc(rotuloPeriodo(m.sport,p.period))}</span></div>`;}
    const titulo=p.type?(p.player?p.type+' · '+p.player:p.type):(p.text||'');
    /* relógio verde só no lance fresquinho: minuto no futebol; nos
       outros esportes (relógio mm:ss) só o lance mais recente */
    const recente=m.state==='in'&&(m.sport==='futebol'
      ?agoraMin-(parseInt(p.clock)||0)<=2&&agoraMin>=(parseInt(p.clock)||0)
      :plays[0]===p);
    const cls=(p.scoring?'gol':(p.type?'medio':'comum'))
      +(window._ultimoLanceId&&p.id!==window._ultimoLanceId&&plays[0]===p?' lance-novo':'');
    const timeLance=p.teamId===String(m.home.id)?m.home:p.teamId===String(m.away.id)?m.away:null;
    linhas+=`<div class="lance ${cls}">
      <span class="tempo ${recente?'recente':''}">${esc(tempoLance(m,p))}</span>
      <span class="lance-ico">${iconeLance(p)}${p.player?`<button data-jogador="${esc(p.player)}" aria-label="Ficha de ${esc(p.player)}">${fotoJogador({name:p.player,id:p.playerId})}</button>`:'<span class="lance-sem-foto"></span>'}</span>
      <span class="lance-txt">${esc(titulo)}</span>
      <span class="lance-dir">${timeLance?nomeTimeHtml(timeLance,'('+(timeLance.abbr||'')+')'):''}${p.scoring&&p.homeScore!=null?`<b class="placar-momento">${p.homeScore} × ${p.awayScore}</b>`:''}</span></div>`;
  }
  /* Campinho e lances em blocos SEPARADOS (pedido dele): cada um
     minimiza/expande sozinho, clicando na linha toda, estado salvo —
     quem quiser só os lances recolhe a telinha, e vice-versa.
     A posse de bola fica com o campinho; os filtros vão na linha
     do título dos lances (botão na linha não recolhe o bloco). */
  const posse=htmlPosse(d);
  return bloco('telinha','Telinha do jogo',
      campoSvg(m,d.plays,d.shots,d)+(posse?`<div class="telinha-baixo">${posse}</div>`:''),
      {classe:'cartao-telinha'})
    +bloco('lances','Lances',
      `<div class="lances-lista">${linhas}</div>`,
      {classe:'cartao-lances',
       extra:`<span class="lances-filtros"><button data-flance="todos" class="${filtro==='todos'?'ativo':''}">Todos</button><button data-flance="pontos" class="${filtro==='pontos'?'ativo':''}">${m.sport==='futebol'?'Só gols':'Só pontos'}</button></span>`});
}
function ligarLances(raiz){
  const primeiro=raiz.querySelector('.lance-novo');
  if(partidaAtual&&(partidaAtual.plays||[])[0])window._ultimoLanceId=partidaAtual.plays[0].id;raiz.querySelectorAll('[data-flance]').forEach(b=>b.onclick=()=>{
  if(store.get('filtroLances','todos')===b.dataset.flance)return;
  store.set('filtroLances',b.dataset.flance);
  if(partidaAtual)preencherAbaPartida(partidaAtual);});}
function htmlStats(d){
  const [a,b]=porMandante(d,d.stats);
  if(!a||!b||!(a.stats||[]).length||!(b.stats||[]).length){
    const itens=itensStatsReserva(d);
    const linhasR=itens.map(i=>{
      const va=parseFloat(String(i.casa).replace('%','').replace(',','.'))||0,
            vb=parseFloat(String(i.fora).replace('%','').replace(',','.'))||0,tot=va+vb||1;
      return `<div class="stat-linha"><span class="stat-valor">${esc(i.casa)}</span>
        <span class="stat-centro"><span class="stat-nome">${esc(i.label)}</span>
        <span class="barra"><i style="width:${va/tot*100}%"></i><b style="width:${vb/tot*100}%"></b></span></span>
        <span class="stat-valor dir">${esc(i.fora)}</span></div>`;}).join('');
    return bloco('stats','Estatísticas',linhasR,
      {classe:'cartao-lista cartao-stats',
       tituloHtml:'Estatísticas · '+nomeTimeHtml(d.match.home,d.match.home.abbr||'')+' × '+nomeTimeHtml(d.match.away,d.match.away.abbr||'')});
  }
  const mapaB=Object.fromEntries(b.stats.map(s=>[s.label,s.value]));
  const virg=v=>String(v).replace(/(\d)\.(\d)/g,'$1,$2');
  const linhas=a.stats.filter(s=>mapaB[s.label]!==undefined).map(s=>{
    const va=parseFloat(String(s.value).replace('%','').replace(',','.'))||0,
          vb=parseFloat(String(mapaB[s.label]).replace('%','').replace(',','.'))||0;
    const tot=va+vb||1;
    return `<div class="stat-linha"><span class="stat-valor">${esc(virg(s.value))}</span>
      <span class="stat-centro"><span class="stat-nome">${esc(s.label)}</span>
      <span class="barra"><i style="width:${va/tot*100}%"></i><b style="width:${vb/tot*100}%"></b></span></span>
      <span class="stat-valor dir">${esc(virg(mapaB[s.label]))}</span></div>`;}).join('');
  if(!linhas)return htmlStats({...d,stats:[]});
  return bloco('stats','Estatísticas',linhas,
    {classe:'cartao-lista cartao-stats',
     tituloHtml:'Estatísticas · '+nomeTimeHtml(d.match.home,d.match.home.abbr||'')+' × '+nomeTimeHtml(d.match.away,d.match.away.abbr||'')});
}
/* Iniciais coloridas como fundo da foto: enquanto o proxy busca em todo
   canto (ESPN/TheSportsDB/Wikipédia/365scores), aparece a inicial do
   jogador sobre cor — nunca círculo branco vazio. Quando a foto chega,
   o fundo sai (headshot transparente não mostra a inicial por trás). */
function iniciaisBg(nome){
  const ini=(nome||'?').trim().split(/\s+/).map(x=>x[0]).slice(0,2).join('').toUpperCase()||'?';
  const cores=['#1d4ed8','#1e3a5f','#7c2d12','#4a044e','#713f12','#134e4a','#581c87','#7f1d1d'];
  let h=0;for(const c of (nome||''))h=(h*31+c.charCodeAt(0))>>>0;
  const svg=`<svg xmlns='http://www.w3.org/2000/svg' width='96' height='96'><rect width='96' height='96' fill='${cores[h%cores.length]}'/><text x='48' y='60' font-family='Archivo,Arial,sans-serif' font-size='36' font-weight='800' fill='#fff' text-anchor='middle'>${ini}</text></svg>`;
  /* aspas simples no url(): as duplas fechariam o atributo style */
  return `background-image:url('data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g,'%27')}');background-size:cover;background-position:center`;
}
function fotoJogador(p,eager){
  const ini=esc((p.name||'?').trim().split(/\s+/).map(x=>x[0]).slice(0,2).join('').toUpperCase());
  const src='/api/foto-jogador?name='+encodeURIComponent(p.name||'')+'&id='+encodeURIComponent(p.id||'')+'&sport='+encodeURIComponent(S.sport||'futebol');
  return `<img class="foto-jogador" src="${src}" alt="" loading="${eager?'eager':'lazy'}" style="${iniciaisBg(p.name)}" onload="this.style.backgroundImage='none'" onerror="this.outerHTML='<span class=sem-foto>${ini}</span>'">`;
}
/* Lado do jogador na linha: código da posição diz esquerda/direita
   (LB/LM/PE... à esquerda, RB/RM/PD... à direita, -L/-R idem). */
function ladoPosicao(p){
  const c=String(p.posCod||'').toUpperCase();
  if(/-L$/.test(c)||['LB','LE','LM','ME','LW','PE','LWB','LCB','ZCE','MCE','ACI','ATCE'].includes(c))return -1;
  if(/-R$/.test(c)||['RB','LD','RM','MD','RW','PD','RWB','RCB','ZCD','MCD','ACD','ATCD'].includes(c))return 1;
  return 0;
}
function linhasFormacao(titulares,formacao){
  const goleiro=titulares.filter(p=>p.grupo==='Goleiros'||p.position==='Goleiro');
  let resto=titulares.filter(p=>!(p.grupo==='Goleiros'||p.position==='Goleiro'));
  /* Profundidade pela posição manda na linha (formationPlace é numeração
     clássica 2=LD, 3=LE..., não ordem de linha): zagueiro/lateral atrás,
     volante, meia, meia-atacante/ponta, centroavante na frente. Sem isso
     o centroavante caía atrás dos meias e o ala virava zagueiro. */
  const prof=p=>{
    const c=String(p.posCod||'').toUpperCase();
    if(['ZE','ZC','ZCD','ZCE','CD','CD-L','CD-R','CB','LCB','RCB','LB','LE','RB','LD','D','DF'].includes(c))return 1;
    if(['VOL','DM','CDM'].includes(c))return 2;
    if(['ME','MD','LM','RM','MC','MCE','MCD','CM','CM-L','CM-R','M','MF','LWB','RWB','WB'].includes(c))return 3;
    if(['MA','AM','AM-L','AM-R','CAM','ACI','ACD'].includes(c))return 4;
    if(['PE','PD','LW','RW','ATCE','ATCD','SA'].includes(c))return 5;
    if(['A','CA','CF','CF-L','CF-R','ST','F','FW'].includes(c))return 6;
    return {Defensores:1,Meias:3,Atacantes:6}[p.grupo]||3;
  };
  resto=[...resto].sort((a,b)=>(prof(a)-prof(b))||((a.lugar||99)-(b.lugar||99)));
  const lf=(formacao||'').split('-').map(Number).filter(n=>n>0);
  let linhas;
  if(lf.length&&lf.reduce((a,b)=>a+b,0)===resto.length){
    linhas=[];let i=0;for(const n of lf){linhas.push(resto.slice(i,i+n));i+=n;}
  }else{
    const ordem={Defensores:0,Meias:1,Atacantes:2};
    const porGrupo=[[],[],[],[]];
    for(const p of resto)porGrupo[ordem[p.grupo]!=null?ordem[p.grupo]:3].push(p);
    linhas=porGrupo.filter(l=>l.length);
  }
  /* dentro da linha: esquerda -> centro -> direita */
  linhas=linhas.map(l=>[...l].sort((a,b)=>ladoPosicao(a)-ladoPosicao(b)));
  return [goleiro,...linhas].filter(l=>l.length);
}
function pontoCampo(p,x,y){
  const st=p.stats||{};
  const gol=Number(st.totalGoals||0)>0, cartao=Number(st.redCards||0)>0?'vermelho':Number(st.yellowCards||0)>0?'amarelo':'';
  return `<button class="ponto-campo" data-jogador="${esc(p.name)}" title="${esc(p.name)}" style="left:${x}%;top:${y}%">
    <span class="ponto-foto">${fotoJogador(p,true)}${gol?'<i class="selo-gol">⚽</i>':''}${cartao?`<i class="selo-cartao ${cartao}"></i>`:''}${p.jersey?`<i class="selo-num">${esc(p.jersey)}</i>`:''}</span>
    <small class="${p.name.split(/\s+/).slice(-1)[0].length>10?'nome-longo':''}">${esc(p.name.split(/\s+/).slice(-1)[0])}</small></button>`;
}
/* Escalação posicionada na quadra/campo do esporte (padrão interno):
   titulares com foto, número e nome no lugar da posição, igual ao
   futebol — nada de só lista de nomes. */
const SLOTS_ESCALACAO={
  basquete:{min:5,titulo:'Escalação na quadra',slots:{
    PG:[50,38],SG:[79,27],SF:[21,27],PF:[69,13],C:[50,9],G:[50,38],F:[21,27],A:[21,27]}},
  hoquei:{min:6,titulo:'Escalação no gelo',slots:{
    G:[50,7],GK:[50,7],D:[32,17],LD:[32,17],RD:[68,17],LW:[20,35],C:[50,39],RW:[80,35],F:[50,39],W:[20,35]}},
  'futebol-americano':{min:11,titulo:'Ataque em campo',denso:true,slots:{
    QB:[50,32],RB:[50,43],FB:[50,43],WR:[11,17],TE:[65,15],
    OL:[33,13],OT:[25,13],OG:[42,13],G:[42,13],C:[50,13]}},
  beisebol:{min:8,titulo:'Escalação no campo',slots:{
    C:[50,7],P:[50,24],SP:[50,24],'1B':[73,19],'2B':[61,31],SS:[39,31],'3B':[27,19],
    LF:[16,43],CF:[50,47],RF:[84,43],OF:[50,47],IF:[39,31],DH:[86,7]}},
  handebol:{min:7,titulo:'Escalação na quadra',slots:{
    GK:[50,6],G:[50,6],LW:[10,15],RW:[90,15],LB:[29,27],RB:[71,27],CB:[50,34],PV:[50,16],P:[50,16]}},
  volei:{min:6,titulo:'Escalação na quadra',slots:{
    S:[72,15],OP:[72,33],O:[72,33],OH:[28,15],MB:[50,13],L:[50,37],LI:[50,37]}},
};
const SLOTS_RUGBY={1:[37,13],2:[50,11],3:[63,13],4:[42,21],5:[58,21],6:[27,27],7:[73,27],
  8:[50,31],9:[46,37],10:[56,40],11:[10,43],12:[37,44],13:[63,44],14:[90,43],15:[50,47]};
function superficieEscalacao(sport){
  const W='rgba(255,255,255,.55)';
  const base=(inner,extra='')=>`<svg class="campo-linhas" viewBox="0 0 100 160" preserveAspectRatio="none" aria-hidden="true"><g stroke="${W}" fill="none" stroke-width=".7">${inner}</g>${extra}</svg>`;
  switch(sport){
    case 'basquete':return base(
      `<rect x="3" y="5" width="94" height="150"/><line x1="3" y1="80" x2="97" y2="80"/>
       <rect x="34" y="5" width="32" height="27"/><rect x="34" y="128" width="32" height="27"/>
       <path d="M14 5 L14 22 A38 38 0 0 0 86 22 L86 5"/>
       <path d="M14 155 L14 138 A38 38 0 0 1 86 138 L86 155"/>`,
      `<circle cx="50" cy="15" r="3" fill="none" stroke="#f97316" stroke-width="1.2"/>
       <circle cx="50" cy="145" r="3" fill="none" stroke="#f97316" stroke-width="1.2"/>`)
      +'<span class="circulo-central" aria-hidden="true"></span>';
    case 'hoquei':return base(
      `<rect x="3" y="5" width="94" height="150"/>
       <line x1="3" y1="80" x2="97" y2="80" stroke="#dc2626" stroke-width="1.6"/>
       <line x1="3" y1="52" x2="97" y2="52" stroke="#2563eb" stroke-width="2.4"/>
       <line x1="3" y1="108" x2="97" y2="108" stroke="#2563eb" stroke-width="2.4"/>
       <circle cx="24" cy="28" r="9"/><circle cx="76" cy="28" r="9"/>
       <circle cx="24" cy="132" r="9"/><circle cx="76" cy="132" r="9"/>
       <path d="M40 5 A10 10 0 0 0 60 5"/><path d="M40 155 A10 10 0 0 1 60 155"/>`,
      `<circle cx="50" cy="80" r="1" fill="#2563eb"/>`)
      +'<span class="circulo-central azul" aria-hidden="true"></span>';
    case 'futebol-americano':{
      let jardas='';for(let y=21;y<160;y+=16)jardas+=`<line x1="3" y1="${y}" x2="97" y2="${y}"/>`;
      let hash='';for(let y=13;y<160;y+=8)hash+=`<line x1="42" y1="${y}" x2="46" y2="${y}"/><line x1="54" y1="${y}" x2="58" y2="${y}"/>`;
      return base(`<rect x="3" y="5" width="94" height="150"/>${jardas}${hash}
        <line x1="3" y1="80" x2="97" y2="80" stroke-width="1.2"/>`,
        `<rect x="3" y="5" width="94" height="16" fill="rgba(30,58,138,.55)"/>
         <rect x="3" y="139" width="94" height="16" fill="rgba(127,29,29,.55)"/>`);}
    case 'beisebol':return base(
      `<path d="M50 12 L16 46 M50 12 L84 46 M50 148 L16 114 M50 148 L84 114"/>
       <path d="M50 12 L73 24 L50 36 L27 24 Z"/><path d="M50 148 L73 136 L50 124 L27 136 Z"/>
       <line x1="3" y1="80" x2="97" y2="80" stroke-dasharray="3 3"/>`,
      `<circle cx="50" cy="24" r="3.4" fill="#b45309"/><circle cx="50" cy="136" r="3.4" fill="#b45309"/>`);
    case 'handebol':return base(
      `<rect x="3" y="5" width="94" height="150"/><line x1="3" y1="80" x2="97" y2="80"/>
       <path d="M14 5 A24 24 0 0 0 86 5"/><path d="M14 155 A24 24 0 0 1 86 155"/>
       <path d="M8 5 A32 32 0 0 0 92 5" stroke-dasharray="2.4 2"/>
       <path d="M8 155 A32 32 0 0 1 92 155" stroke-dasharray="2.4 2"/>`,
      `<rect x="43" y="3" width="14" height="4" fill="none" stroke="#dc2626" stroke-width="1.2"/>
       <rect x="43" y="153" width="14" height="4" fill="none" stroke="#dc2626" stroke-width="1.2"/>`);
    case 'rugby':return base(
      `<rect x="3" y="5" width="94" height="150"/>
       <line x1="3" y1="80" x2="97" y2="80" stroke-width="1.2"/>
       <line x1="3" y1="45" x2="97" y2="45"/><line x1="3" y1="115" x2="97" y2="115"/>
       <line x1="3" y1="21" x2="97" y2="21"/><line x1="3" y1="139" x2="97" y2="139"/>
       <line x1="3" y1="62" x2="97" y2="62" stroke-dasharray="3 3"/>
       <line x1="3" y1="98" x2="97" y2="98" stroke-dasharray="3 3"/>`,
      `<rect x="3" y="5" width="94" height="16" fill="rgba(30,58,138,.45)"/>
       <rect x="3" y="139" width="94" height="16" fill="rgba(127,29,29,.45)"/>`);
    case 'volei':return base(
      `<rect x="6" y="8" width="88" height="144"/>
       <line x1="6" y1="56" x2="94" y2="56"/><line x1="6" y1="104" x2="94" y2="104"/>`,
      `<line x1="2" y1="80" x2="98" y2="80" stroke="#0f172a" stroke-width="2.6"/>
       <line x1="2" y1="80" x2="98" y2="80" stroke="#f8fafc" stroke-width=".6" stroke-dasharray="2 2"/>
       <rect x="4" y="72" width="2.4" height="16" fill="#dc2626"/>
       <rect x="93.6" y="72" width="2.4" height="16" fill="#dc2626"/>`);
    case 'tenis':return base(
      `<rect x="10" y="8" width="80" height="144"/>
       <line x1="22" y1="8" x2="22" y2="152"/><line x1="78" y1="8" x2="78" y2="152"/>
       <line x1="22" y1="48" x2="78" y2="48"/><line x1="22" y1="112" x2="78" y2="112"/>
       <line x1="50" y1="48" x2="50" y2="112"/>`,
      `<line x1="4" y1="80" x2="96" y2="80" stroke="#0f172a" stroke-width="2.6"/>
       <line x1="4" y1="80" x2="96" y2="80" stroke="#f8fafc" stroke-width=".6" stroke-dasharray="2 2"/>`);
    default:return base(
      `<rect x="3" y="5" width="94" height="150"/><line x1="3" y1="80" x2="97" y2="80"/>
       <rect x="26" y="5" width="48" height="22"/><rect x="38" y="5" width="24" height="9"/>
       <rect x="26" y="133" width="48" height="22"/><rect x="38" y="146" width="24" height="9"/>
       <path d="M37.9 27 A14 14 0 0 0 62.1 27"/><path d="M37.9 133 A14 14 0 0 1 62.1 133"/>
       <path d="M3 9 A4 4 0 0 0 7 5 M97 9 A4 4 0 0 1 93 5 M3 151 A4 4 0 0 1 7 155 M97 151 A4 4 0 0 0 93 155"/>`,
      `<circle cx="50" cy="20" r=".8" fill="rgba(255,255,255,.8)"/><circle cx="50" cy="140" r=".8" fill="rgba(255,255,255,.8)"/>`)
      +'<span class="circulo-central" aria-hidden="true"></span>';
  }
}
function pontosEscalacao(d,r,inverter){
  const sport=d.match.sport;
  const titulares=r.roster.filter(p=>p.starter);
  if(sport==='futebol'){
    const linhas=linhasFormacao(titulares,r.formation);
    return linhas.map((l,li)=>{
      const yBase=linhas.length>1?7+li*(36/(linhas.length-1)):25;
      return l.map((p,i)=>{
        const x=(i+1)/(l.length+1)*100;
        return pontoCampo(p,inverter?100-x:x,inverter?100-yBase:yBase);
      }).join('');
    }).join('');
  }
  const cfg=SLOTS_ESCALACAO[sport]||{slots:{}};
  if(sport==='basquete'){
    /* cinco titulares nos cinco lugares clássicos, na ordem das posições */
    const ordem={PG:0,SG:1,SF:2,PF:3,C:4,G:0,F:2,A:2};
    const lugares=[[50,38],[79,27],[21,27],[69,13],[50,9]];
    return titulares.slice().sort((a,b)=>(ordem[a.posCod]??2)-(ordem[b.posCod]??2))
      .map((p,i)=>{const s=lugares[i]||[50,24];
        return pontoCampo(p,inverter?100-s[0]:s[0],inverter?100-s[1]:s[1]);}).join('');
  }
  if(sport==='futebol-americano'){
    const ordem={QB:0,RB:1,FB:1,WR:2,TE:3,OL:4,OT:4,OG:4,G:4,C:4};
    const lugares=[[50,32],[50,44],[11,17],[89,17],[72,25],[66,19],
      [28,12],[39,11],[50,11],[61,11],[72,12]];
    return titulares.slice().sort((a,b)=>(ordem[a.posCod]??5)-(ordem[b.posCod]??5))
      .map((p,i)=>{const s=lugares[i]||[50,24];
        return pontoCampo(p,inverter?100-s[0]:s[0],inverter?100-s[1]:s[1]);}).join('');
  }
  if(sport==='volei'||sport==='hoquei'){
    const ordem=sport==='volei'
      ?{S:0,OH:1,MB:2,OP:3,O:3,L:5,LI:5}
      :{G:0,GK:0,D:1,LD:1,RD:2,LW:3,C:4,RW:5,F:4,W:3};
    const lugares=sport==='volei'
      ?[[72,16],[24,16],[50,12],[72,34],[24,34],[50,38]]
      :[[50,7],[30,18],[70,18],[19,36],[50,40],[81,36]];
    return titulares.slice().sort((a,b)=>(ordem[a.posCod]??3)-(ordem[b.posCod]??3))
      .map((p,i)=>{const s=lugares[i]||[50,24];
        return pontoCampo(p,inverter?100-s[0]:s[0],inverter?100-s[1]:s[1]);}).join('');
  }
  const usados=new Set();const pontos=[];
  const livres=[[50,24],[24,20],[76,20],[24,36],[76,36],[50,42],[36,30],[64,30]];
  for(const p of titulares){
    let slot=null;
    if(sport==='rugby')slot=SLOTS_RUGBY[Number(p.jersey)];
    if(!slot){
      const base=cfg.slots[p.posCod];
      if(base){
        /* mesmo código repetido (2 WR, 2 D, 2 OH): espalha em volta do slot */
        const n=[...usados].filter(u=>u.startsWith(p.posCod+':')).length;
        const desloc=[[0,0],[-17,5],[17,5],[-17,-6],[17,-6],[0,9]][n]||[0,9];
        slot=[Math.max(9,Math.min(91,base[0]+desloc[0])),Math.max(6,Math.min(47,base[1]+desloc[1]))];
        usados.add(p.posCod+':'+n);
      }
    }
    if(!slot)slot=livres.find(l=>!usados.has('livre:'+l[0]+','+l[1]))||[50,24];
    usados.add('livre:'+slot[0]+','+slot[1]);
    pontos.push(pontoCampo(p,inverter?100-slot[0]:slot[0],inverter?100-slot[1]:slot[1]));
  }
  return pontos.join('');
}
function campinhoEscalacao(d){
  const [rh,ra]=porMandante(d,d.rosters);
  const sport=d.match.sport;
  const cfg=SLOTS_ESCALACAO[sport]||{};
  const pill=(r,time,cls)=>r?`<span class="pill-time ${cls}">${escudoHtml(time.logo,time.name,time.abbr)}${esc(time.abbr||time.name)}${r.formation?' · '+esc(r.formation):''}${r.provavel?' · provável':''}</span>`:'';
  return `<div class="campo-escalacao vertical superficie-${esc(sport)}${cfg.denso||sport==='rugby'?' denso':''}">
    ${superficieEscalacao(sport)}
    ${pill(rh,d.match.home,'topo')}${pill(ra,d.match.away,'base')}
    ${sport==='tenis'
      ?pontoCampo({name:d.match.home.name,jersey:''},50,26)+pontoCampo({name:d.match.away.name,jersey:''},50,74)
      :(rh?pontosEscalacao(d,rh,false):'')+(ra?pontosEscalacao(d,ra,true):'')}</div>
    <div class="legenda-campo">Toque num jogador pra ver a ficha completa dele.</div>`;
}
function temCampoEscalacao(d){
  const sport=d.match.sport;
  if(sport==='tenis')return true;
  const min=sport==='futebol'?11:sport==='rugby'?15:(SLOTS_ESCALACAO[sport]||{}).min;
  if(!min)return false;
  return (d.rosters||[]).length===2
    &&d.rosters.every(r=>r.roster.filter(p=>p.starter).length>=min);
}
function htmlEscalacao(d){
  const times=[d.match.home,d.match.away];
  const temJogadores=(d.rosters||[]).some(r=>r.roster&&r.roster.length)||(d.players||[]).length;
  if(!temJogadores)
    return bloco('esc','Escalações','<div class="vazio">Escalação e elenco ainda não disponíveis.</div>',{classe:'cartao-lista'});
  const oficiais=(d.rosters||[]).length===2&&(d.rosters||[]).every(r=>!r.provavel&&r.roster.some(p=>p.starter));
  const comCampo=temCampoEscalacao(d);
  const tituloCampo=d.match.sport==='futebol'?'Escalação no campinho'
    :((SLOTS_ESCALACAO[d.match.sport]||{}).titulo||'Escalação na quadra');
  let html='';
  if(comCampo)html+=bloco('esc-campo',tituloCampo,campinhoEscalacao(d),{classe:'cartao-campinho'});
  const linha=(p,r)=>{
    const st=p.stats||{};
    const entrou=!p.starter&&(Number(st.subIns||0)>0||Number(st.appearances||0)>0);
    const jogou=p.starter||entrou||Number(st.totalGoals||0)+Number(st.goalAssists||0)+Number(st.totalShots||0)
      +Number(st.saves||0)+Number(st.foulsCommitted||0)+Number(st.yellowCards||0)>0;
    return `<button class="jogador-linha ${r&&!r.provavel&&!p.starter&&!jogou?'nao-jogou':''}" data-jogador="${esc(p.name)}" data-ctx='${esc(JSON.stringify({id:p.id||'',position:traduzPosicao(d.match.sport,p.position),number:p.jersey||''}))}'>
      ${fotoJogador(p)}
      <span class="info"><b>${esc(p.name)}</b><small>${esc(traduzPosicao(d.match.sport,p.position))}${p.jersey?' · nº '+esc(p.jersey):''}${entrou?' · entrou':''}</small></span>
      ${r&&!r.provavel&&jogou&&Object.keys(st).length?`<span class="nota">${fmt1(notaJogador(st))}</span>`:''}
      <span class="jogador-seta">›</span></button>`;};
  porMandante(d,d.rosters).forEach((r,i)=>{
    const nome=times[i]?times[i].name:'Time';
    const cab=`<div class="elenco-cab">${escudoHtml(times[i]&&times[i].logo,nome,times[i]&&times[i].abbr)}
      <b>${esc(nome)}</b>${r.formation?`<span class="formacao-pill">${esc(r.formation)}</span>`:''}${r.provavel?'<span class="formacao-pill">provável</span>':''}</div>`;
    if(r.provavel){
      /* Agrupamentos do esporte certo (servidor manda o rótulo: Armadores/
         Alas/Pivôs no basquete, Goleiros/Defensores... só no futebol). */
      const ordem=[];const porGrupo=new Map();
      for(const p of r.roster.filter(p=>!comCampo||!p.starter)){const g=p.grupo||'Outros';
        if(!porGrupo.has(g)){porGrupo.set(g,[]);ordem.push(g);}porGrupo.get(g).push(p);}
      let corpo=cab;
      for(const g of ordem)
        corpo+=`<div class="grupo-rotulo">${esc(g)}</div>`+porGrupo.get(g).map(p=>linha(p,r)).join('');
      html+=bloco('esc'+i,'',corpo,{classe:'cartao-lista sem-titulo-lista'});
    }else{
      const titulares=r.roster.filter(p=>p.starter), banco=r.roster.filter(p=>!p.starter);
      html+=bloco('esc'+i,'',cab+
        (comCampo?'':(titulares.length?`<div class="grupo-rotulo">Titulares</div>`+titulares.map(p=>linha(p,r)).join(''):''))+
        (banco.length?`<div class="grupo-rotulo">Reservas</div>`+banco.map(p=>linha(p,r)).join(''):'')+
        (!titulares.length&&!banco.length?'<div class="vazio">Sem jogadores.</div>':''),
        {classe:'cartao-lista sem-titulo-lista'});
    }
  });
  if(!html){
    porMandante(d,d.players).forEach((t,i)=>{
      const g=t.groups[0];if(!g)return;
      html+=bloco('esc'+i,times[i]?times[i].name:'Time',g.athletes.map(a=>
        `<button class="jogador-linha" data-jogador="${esc(a.name)}" data-stats='${esc(JSON.stringify(g.labels.map((l,j)=>({l,v:a.stats[j]}))))}'>
        ${fotoJogador(a)}
        <span class="info"><b>${esc(a.name)}</b><small>${esc(traduzPosicao(d.match.sport,a.position))}${a.starter?' · titular':''}</small></span>
        <span class="num">${esc(a.stats[0]||'')}</span><span class="jogador-seta">›</span></button>`).join(''),{classe:'cartao-lista'});
    });
  }
  return html;
}
function statsDoJogadorNoJogo(d,nome){
  if(!d)return null;
  const alvo=(nome||'').toLowerCase();
  // boxscore por grupo (basquete/FA/hóquei/beisebol/futebol...)
  for(const t of d.players||[])for(const g of t.groups||[])
    for(const a of g.athletes||[])
      if((a.name||'').toLowerCase()===alvo&&(a.stats||[]).length)
        return g.labels.map((l,j)=>({l,v:a.stats[j]})).filter(x=>x.v!==undefined&&x.v!=='').slice(0,8);
  // elenco com estatísticas do jogo (futebol/rugby...)
  for(const r of d.rosters||[])for(const p of r.roster||[])
    if((p.name||'').toLowerCase()===alvo&&p.stats&&Object.keys(p.stats).length)
      return Object.entries(p.stats).slice(0,8).map(([l,v])=>({l,v}));
  // destaques da partida
  for(const t of d.leaders||[])for(const x of t.list||[])
    if((x.player||'').toLowerCase()===alvo)return [{l:x.cat,v:x.value}];
  return null;
}
function ligarJogadores(raiz,d){
  raiz.querySelectorAll('[data-jogador]').forEach(b=>b.onclick=()=>{
    const vivo=d&&d.match.state==='in';
    let stats=null;
    if(b.dataset.stats){try{stats=JSON.parse(b.dataset.stats).slice(0,8);}catch(e){}}
    if(vivo&&(!stats||!stats.length))stats=statsDoJogadorNoJogo(d,b.dataset.jogador);
    let ctx={};try{ctx=JSON.parse(b.dataset.ctx||'{}');}catch(e){}
    if(d)ctx.sport=d.match.sport;
    abrirJogador(b.dataset.jogador, vivo?stats:null,
      d?`${d.match.home.name} ${d.match.home.score??''} × ${d.match.away.score??''} ${d.match.away.name} · ${d.match.clock}`:'',ctx);
  });
}
function htmlNoticias(news,m){
  const titulo=m?`Últimas notícias · ${m.home.name} e ${m.away.name}`:'Notícias';
  const tituloHtml=m?'Últimas notícias · '+nomeTimeHtml(m.home)+' e '+nomeTimeHtml(m.away):'Notícias';
  if(!(news||[]).length)return bloco('noticias',titulo,'<div class="vazio">Sem notícias dos times agora.</div>',{tituloHtml});
  return bloco('noticias',titulo,news.map(n=>`<div class="noticia">
    <a href="${esc(n.link)}" target="_blank" rel="noopener">${esc(n.headline)}</a>
    ${n.description?`<div class="noticia-desc">${esc(n.description)}</div>`:''}
    <small>${n.teamAbbr?`<span class="noticia-chip">${m?nomeTimeHtml(n.teamAbbr===(m.home.abbr||'')?m.home:m.away,n.teamAbbr):esc(n.teamAbbr)}</span> `:''}${esc(n.source)}${n.published?' · '+new Date(n.published).toLocaleDateString('pt-BR'):''}</small></div>`).join(''),{tituloHtml});
}

/* ---------- análise / projeções / meu objetivo ---------- */
function media(rows,campo,pesoRecencia=true){
  // amostra adaptativa: recência pesa mais; jogos recentes sempre entram
  let soma=0,pesos=0;
  rows.forEach((r,i)=>{const v=Number(r[campo]);if(!Number.isFinite(v))return;
    const w=pesoRecencia?1+i/rows.length:1;soma+=v*w;pesos+=w;});
  return pesos?soma/pesos:0;
}
/* Modelo de projeção POR ESPORTE (espelho do interno): futebol usa Poisson
   (empate existe); os outros usam distribuição normal sobre a diferença —
   basquete/FA/beisebol/hóquei/tênis/vôlei NÃO têm empate, placar provável
   sai na escala do esporte (nada de "5×5" na NBA) e a faixa provável usa o
   desvio típico do esporte (nada de 152–283). Linhas extras vêm das médias
   de temporada do time (/api/team-stats); sem fonte, média típica do
   esporte ajustada pela força do time — projeção nunca limitada/vazia. */
const MODELO_ESPORTE={
 futebol:{unidade:'gols',base:1.35,sigma:1.15,empate:true,poisson:true,
   extras:[['Escanteios','wonCorners',5.2,'escanteios'],['Cartões','cartoes',2.1,'cartoes'],
     ['Chutes','totalShots',12.5,'chutes'],['Chutes no gol','shotsOnTarget',4.3,'chutes no gol'],
     ['Faltas','foulsCommitted',12,'faltas'],['Impedimentos','offsides',1.8,'impedimentos']]},
 basquete:{unidade:'pontos',base:112,sigma:11,empate:false,
   extras:[['Rebotes','avgRebounds',44,'rebotes'],['Assistências','avgAssists',26,'assistencias'],
     ['Bolas de 3','avgThreePointFieldGoalsMade',13,'bolas de 3'],
     ['Roubos de bola','avgSteals',7.5,'roubos'],['Tocos','avgBlocks',5,'tocos'],
     ['Turnovers','avgTurnovers',14,'turnovers'],['Faltas','avgFouls',20,'faltas']]},
 'futebol-americano':{unidade:'pontos',base:23,sigma:10,empate:false,
   extras:[['Jardas totais','totalYards',340,'jardas'],['Jardas de passe','netPassingYards',230,'jardas de passe'],
     ['Jardas corridas','rushingYards',115,'jardas corridas'],['Touchdowns','totalTouchdowns',2.6,'touchdowns'],
     ['Turnovers','totalTurnovers',1.3,'turnovers'],['Sacks','sacks',2.4,'sacks']]},
 hoquei:{unidade:'gols',base:3.1,sigma:1.9,empate:false,
   extras:[['Chutes a gol','shotsTotal',30,'chutes'],['Defesas do goleiro','saves',27,'defesas'],
     ['Gols em power play','powerPlayGoals',0.7,'gols em power play'],
     ['Minutos de penalidade','penaltyMinutes',8,'minutos de penalidade']]},
 beisebol:{unidade:'corridas',base:4.5,sigma:3.1,empate:false,
   extras:[['Rebatidas','hits',8.5,'rebatidas'],['Home runs','homeRuns',1.1,'home runs'],
     ['RBIs','RBIs',4.3,'rbis'],['Bases roubadas','stolenBases',0.7,'bases roubadas'],
     ['Strikeouts','strikeouts',8.5,'strikeouts']]},
 handebol:{unidade:'gols',base:29,sigma:4.5,empate:true,
   extras:[['Defesas do goleiro',null,11,'defesas'],['Exclusões de 2 min',null,2.5,'exclusoes'],
     ['Tiros de 7 metros',null,4,'tiros de 7m']]},
 rugby:{unidade:'pontos',base:24,sigma:11,empate:true,
   extras:[['Tries',null,3.2,'tries'],['Conversões',null,2.4,'conversoes'],
     ['Penais convertidos',null,1.8,'penais']]},
 volei:{unidade:'sets',base:2.3,sigma:1.1,empate:false,sets:true,
   extras:[['Aces',null,5,'aces'],['Bloqueios',null,8,'bloqueios'],['Erros de saque',null,9,'erros de saque']]},
 tenis:{unidade:'games',base:12,sigma:3.4,empate:false,
   extras:[['Aces',null,6,'aces'],['Break points convertidos',null,3,'break points'],
     ['Duplas faltas',null,3,'duplas faltas']]},
};
const cdfNormal=z=>{const t=1/(1+0.2316419*Math.abs(z));
  const d=0.3989423*Math.exp(-z*z/2);
  const p=d*t*(0.3193815+t*(-0.3565638+t*(1.781478+t*(-1.821256+t*1.330274))));
  return z>0?1-p:p;};
const pdfNormal=(x,mu,sigma)=>Math.exp(-((x-mu)**2)/(2*sigma*sigma))/(sigma*Math.sqrt(2*Math.PI));
/* ---------- aba Jogadores: projeção individual (Premium) ----------
   Todos os esportes: forma recente (últimos 5/10) + média da temporada
   + minutos + confronto contra o adversário + mando, por jogador dos
   dois times. Sem amostra na fonte, distribui o total típico do time
   pela posição — nunca aba vazia quando há elenco. */
const STATS_JOGADOR={
  basquete:[['points','Pontos'],['totalRebounds','Rebotes'],['assists','Assistências'],
    ['threePointFieldGoalsMade-threePointFieldGoalsAttempted','Bolas de 3'],['steals','Roubos'],['blocks','Tocos']],
  futebol:[['totalGoals','Gols'],['goalAssists','Assistências'],['totalShots','Chutes'],
    ['shotsOnTarget','Chutes no gol'],['foulsCommitted','Faltas'],['saves','Defesas']],
  'futebol-americano':[['passingYards','Jardas de passe'],['passingTouchdowns','TDs de passe'],
    ['rushingYards','Jardas corridas'],['rushingTouchdowns','TDs corridos'],['receptions','Recepções'],
    ['receivingYards','Jardas recebidas'],['receivingTouchdowns','TDs recebidos'],
    ['totalTackles','Tackles'],['sacks','Sacks'],['interceptions','Interceptações']],
  hoquei:[['goals','Gols'],['assists','Assistências'],['shots','Chutes'],['saves','Defesas'],
    ['plusMinus','+/-'],['penaltyMinutes','Min. de penalidade']],
  beisebol:[['hits','Rebatidas'],['homeRuns','Home runs'],['runsBattedIn','Corridas impulsionadas'],
    ['runs','Corridas'],['stolenBases','Bases roubadas'],['strikeouts','Strikeouts']],
  handebol:[['goals','Gols'],['assists','Assistências'],['shotsTaken','Chutes'],['steals','Roubos'],
    ['saves','Defesas'],['twoMinutePenalties','Exclusões de 2 min']],
  rugby:[['tries','Tries'],['points','Pontos'],['conversions','Conversões'],['penalties','Penais'],
    ['tackles','Tackles'],['carries','Carregadas']],
  volei:[['totalPoints','Pontos'],['points','Pontos'],['attackPoints','Pontos de ataque'],
    ['blockPoints','Bloqueios'],['servicePoints','Aces'],['aces','Aces'],['digs','Defesas']],
  tenis:[['aces','Aces'],['doubleFaults','Duplas faltas'],['breakPointsConverted','Break points'],
    ['winners','Winners'],['totalPointsWon','Pontos ganhos']],
};
const ATUAL_BOX={points:'PTS',totalRebounds:'REB',assists:'AST',
  'threePointFieldGoalsMade-threePointFieldGoalsAttempted':'3PT',steals:'STL',blocks:'BLK',
  turnovers:'TO',goals:'G',hits:'H',homeRuns:'HR',runsBattedIn:'RBI',runs:'R',stolenBases:'SB'};
function atualDoJogador(d,teamId,playerId,chave){
  if(d.match.state==='pre')return null;
  const roster=(d.rosters||[]).find(r=>String(r.teamId)===String(teamId));
  const p=roster&&(roster.roster||[]).find(x=>String(x.id)===String(playerId));
  if(p&&p.stats&&p.stats[chave]!=null){
    const v=parseFloat(String(p.stats[chave]).replace(',','.'));
    if(!isNaN(v))return v;
  }
  const box=(d.players||[]).find(t=>String(t.teamId)===String(teamId));
  for(const g of (box&&box.groups)||[]){
    const nomes=g.names||[],rotulos=g.labels||[];
    let idx=nomes.indexOf(chave);
    if(idx<0&&ATUAL_BOX[chave])idx=Math.max(nomes.indexOf(ATUAL_BOX[chave]),rotulos.indexOf(ATUAL_BOX[chave]));
    if(idx<0)continue;
    const a=(g.athletes||[]).find(x=>String(x.id)===String(playerId));
    if(a&&a.stats&&a.stats[idx]!=null){
      const v=parseFloat(String(a.stats[idx]).split('-')[0].replace(',','.'));
      if(!isNaN(v))return v;
    }
  }
  return null;
}
function jogadoresDoTime(d,lado){
  const m=d.match,team=lado==='casa'?m.home:m.away;
  if(m.sport==='tenis')
    return {team,provavel:false,jogadores:[{id:String(team.id),name:team.name,position:'',starter:true,headshot:''}]};
  const roster=(porMandante(d,d.rosters||[]))[lado==='casa'?0:1];
  let lista=roster?(roster.roster||[]).slice():[];
  if(!lista.length){
    const box=(porMandante(d,d.players||[]))[lado==='casa'?0:1];
    const vistos=new Set();
    for(const g of (box&&box.groups)||[])for(const a of g.athletes||[])
      if(!vistos.has(a.id)){vistos.add(a.id);lista.push(a);}
  }
  lista.sort((a,b)=>(b.starter?1:0)-(a.starter?1:0));
  return {team,provavel:!!(roster&&roster.provavel),
    fonte:(roster&&roster.fonteElenco)||'',
    jogadores:lista.slice(0,m.sport==='futebol-americano'?14:12)};
}
/* sem amostra na fonte: total típico do time distribuído pela posição */
function projecaoPorPosicao(sport,jogadores){
  const total={futebol:1.4,basquete:112,'futebol-americano':23,hoquei:3.1,beisebol:4.5,
    handebol:28,rugby:24,volei:72,tenis:12}[sport]||10;
  const rotulo={futebol:'Gols',basquete:'Pontos','futebol-americano':'Pontos',hoquei:'Gols',
    beisebol:'Corridas',handebol:'Gols',rugby:'Pontos',volei:'Pontos',tenis:'Games'}[sport]||'Pontos';
  const peso=p=>{
    const pos=(p.position||'')+' '+(p.grupo||'');
    if(/goleiro|líbero|libero/i.test(pos))return .15;
    if(/centroavante|atacante|ponta|oposto|quarterback|armador|ala|pivô|central|levantador/i.test(pos))return 1.6;
    if(/meia|volante|lateral|defensor|zagueiro/i.test(pos))return .8;
    return 1;};
  const soma=jogadores.reduce((a,p)=>a+peso(p)*(p.starter?1:.45),0)||1;
  const mapa={};
  for(const p of jogadores)
    mapa[p.id]={jogos:0,fonte:'posição',minutos:null,
      stats:{_principal:{temporada:null,ult5:null,
        proj:+(total*peso(p)*(p.starter?1:.45)/soma).toFixed(2),rotulo}}};
  return mapa;
}
async function htmlJogadores(d){
  const m=d.match;
  const lados=[jogadoresDoTime(d,'casa'),jogadoresDoTime(d,'fora')];
  const cabecalho=`<div class="proj-colunas"><span>${nomeTimeHtml(m.home,m.home.abbr||m.home.name)}</span><span>projeção por jogador</span><span>${nomeTimeHtml(m.away,m.away.abbr||m.away.name)}</span></div>`;
  if(!lados[0].jogadores.length&&!lados[1].jogadores.length)
    return bloco('jogadores','Projeção dos jogadores',
      '<div class="vazio">Elenco ainda não publicado pra este jogo. Assim que sair a escalação, a projeção por jogador aparece aqui.</div>',
      {dentro:true,classe:'cartao-analise'});
  if(!premium){
    const amostra=lados.flatMap(l=>l.jogadores.slice(0,3));
    return bloco('jogadores','Projeção dos jogadores',cabecalho+
      `<div class="bloqueio-borrado">
       <div class="borrado" aria-hidden="true">${amostra.map(p=>
         `<div class="borrado-linha"><span>${esc(p.name)}</span><span>•••</span></div>`).join('')}</div>
       <div class="bloqueio-centro"><span class="cadeado-circulo">${ICO.cadeado}</span>
       <b>Projeção por jogador no Premium</b>
       <p>Pontos, gols, rebotes, chutes e mais — jogador por jogador dos dois times, pela forma recente, média da temporada, minutos e confronto.</p>
       ${contaAtual
         ?'<button class="btn-liberar" onclick="document.querySelector(\'#btn-premium\').click()">Liberar no Premium</button>'
         :'<button class="btn-liberar" onclick="document.querySelector(\'#btn-conta\').click()">Criar conta e ganhar 7 dias grátis</button>'}
       </div></div>`,{dentro:true,classe:'cartao-analise'});
  }
  /* 's' só quando o id é do Sofascore; elenco do TheSportsDB/365 usa a
     distribuição por posição (id de outra fonte não vira média errada) */
  const idBusca=(l,p)=>((m.sport==='handebol'||m.sport==='volei')
    &&(l.fonte==='sofascore'||(!l.fonte&&l.provavel))?'s':'')+p.id;
  const qs=new URLSearchParams({sport:m.sport,league:m.league,home:m.home.id,away:m.away.id,
    idsHome:lados[0].jogadores.map(p=>idBusca(lados[0],p)).join(','),
    idsAway:lados[1].jogadores.map(p=>idBusca(lados[1],p)).join(',')});
  const dados=await api('/api/player-projections?'+qs.toString(),15000)
    .catch(()=>({casa:{},fora:{}}));
  const defs=STATS_JOGADOR[m.sport]||[];
  const cartao=(l,p,proj)=>{
    const stats=proj?(proj.stats||{}):{};
    let linhas=defs.filter(([chave])=>stats[chave]&&stats[chave].proj>0).slice(0,4)
      .map(([chave,rotulo])=>({chave,rotulo,...stats[chave]}));
    if(!linhas.length&&stats._principal)
      linhas=[{chave:'_principal',rotulo:stats._principal.rotulo,...stats._principal}];
    if(!linhas.length){
      const extras=Object.entries(stats).filter(([,v])=>v&&v.proj>0)
        .sort((a,b)=>b[1].proj-a[1].proj).slice(0,4);
      linhas=extras.map(([chave,v])=>({chave,
        rotulo:chave.replace(/([A-Z])/g,' $1').replace(/^./,c=>c.toUpperCase()),...v}));
    }
    const chips=linhas.map(l2=>{
      const atual=atualDoJogador(d,l.team.id,p.id,l2.chave);
      const bateu=atual!=null&&atual>=l2.proj;
      return `<span class="jog-chip ${bateu?'bateu':''}"><small>${esc(l2.rotulo)}</small>
        <b>${fmt1(l2.proj)}</b>${atual!=null?`<i>agora ${fmt1(atual)}${bateu?' ✓':''}</i>`:''}</span>`;}).join('');
    const meta=[p.position||'',
      proj&&proj.minutos?fmt1(proj.minutos.proj)+' min projetados':'',
      proj&&proj.jogos?proj.jogos+' jogos na amostra':''].filter(Boolean).join(' · ');
    return `<div class="jog-proj">
      <button class="jog-proj-cab" data-jogador="${esc(p.name)}"
        data-ctx='${esc(JSON.stringify({id:p.id,team:l.team.name,position:p.position||'',number:p.jersey||''}))}'>
        ${fotoJogador(p)}<span class="jog-proj-nome"><b>${esc(p.name)}</b>
        <small>${esc(meta)}</small></span>${p.starter?'<span class="jog-titular">titular</span>':''}</button>
      <div class="jog-chips">${chips||'<span class="jog-sem">sem amostra na fonte ainda</span>'}</div>
    </div>`;
  };
  const secao=(l,dadosLado)=>{
    const reserva=projecaoPorPosicao(m.sport,l.jogadores);
    const ordenados=[...l.jogadores].sort((a,b)=>{
      const pa=(dadosLado[a.id]||reserva[a.id]||{}).stats||{};
      const pb=(dadosLado[b.id]||reserva[b.id]||{}).stats||{};
      const va=Math.max(0,...Object.values(pa).map(v=>v.proj||0));
      const vb=Math.max(0,...Object.values(pb).map(v=>v.proj||0));
      return (b.starter?1:0)-(a.starter?1:0)||vb-va;});
    return `<div class="ultimas-cab">${escudoHtml(l.team.logo,l.team.name,l.team.abbr)}<b>${esc(l.team.name)}</b></div>`+
      ordenados.map(p=>cartao(l,p,dadosLado[p.id]||reserva[p.id])).join('');
  };
  return bloco('jogadores','Projeção dos jogadores',cabecalho+
    secao(lados[0],dados.casa||{})+secao(lados[1],dados.fora||{})+
    `<p class="metodologia">Projeção cruzando forma recente (últimos 5 e 10 jogos), média da temporada, minutos, confronto contra o adversário e mando. Sem amostra na fonte, distribui pela posição. Leitura dos números pra acompanhar o jogo — não é garantia de resultado.</p>`,
    {dentro:true,classe:'cartao-analise'});
}
async function htmlAnalise(d){
  const m=d.match;
  const mod=MODELO_ESPORTE[m.sport]||MODELO_ESPORTE.futebol;
  const unidade=mod.unidade;
  const [[rh,ra],tsH,tsA]=await Promise.all([recentesDosDois(d),
    statsDoTime(m,m.home),statsDoTime(m,m.away)]);
  const base=mod.base;
  const ajusta=(rows,campo)=>{
    if(!rows.length)return base;
    const peso=Math.min(1,rows.length/8);
    return media(rows,campo)*peso+base*(1-peso);
  };
  const expOk=v=>Number.isFinite(v)&&v>0?Math.min(v,base*2.2):base;
  const expH=expOk((ajusta(rh,'gf')+ajusta(ra,'ga'))/2), expA=expOk((ajusta(ra,'gf')+ajusta(rh,'ga'))/2);
  const total=expH+expA;
  const fav=expH>expA?m.home.name:expA>expH?m.away.name:'Equilíbrio';
  const amostra=Math.min(rh.length,ra.length);
  const conf=Math.min(92,Math.round((55+Math.abs(expH-expA)/mod.sigma*22)*(amostra>=8?1:amostra>=4?.92:.85)));
  const forma=rows=>rows.length?`<span class="forma">${rows.slice(-5).map(r=>`<i class="${r.result}">${r.result}</i>`).join('')}</span>`:'—';
  const atualH=m.home.score||0, atualA=m.away.score||0, atualTotal=atualH+atualA;
  const fim=m.state==='post';
  const faixa=(esperado,sigma)=>`${fmt1(Math.max(0,esperado-0.85*sigma))}–${fmt1(esperado+0.85*sigma)}`;
  const abH=m.home.abbr||m.home.name, abA=m.away.abbr||m.away.name;
  const amostraTxt=`amostra de ${rh.length} jogos do ${abH} e ${ra.length} do ${abA}, ponderada por recência, força dos adversários, mando e intensidade`;
  /* Linha no modelo do interno: valor casa à esquerda, estatística + total
     no centro, valor fora à direita, selo, "agora: BRN x · total y · SHU z",
     barra de progresso e faixa provável + amostra embaixo. */
  const projStat=(rotulo,eH,eA,aH,aA,sigmaTot,detalhe)=>{
    const tot=eH+eA, atualTot=aH+aA;
    const bateu=atualTot>=tot;
    const cls=bateu?'bateu':fim?'nao-bateu':'';
    const selo=bateu?'<span class="selo-proj bateu">✓ bateu</span>'
      :fim?'<span class="selo-proj nao-bateu">✕ não bateu</span>'
      :`<span class="selo-proj">faltam ${fmt1(Math.max(0,tot-atualTot))}</span>`;
    const marca=(a,e)=>a>=e?' ✓':'';
    return `<div class="proj2 ${cls}">
      <div class="proj2-topo"><span class="proj2-valor">${fmt1(eH)}</span>
        <span class="proj2-centro"><b class="${bateu?'verde':''}">${esc(rotulo)}</b> <span class="proj2-total">· total ≈ ${fmt1(tot)}</span></span>
        <span class="proj2-valor dir">${fmt1(eA)}</span></div>
      <div class="proj2-selo">${selo}</div>
      <div class="proj2-agora">agora: <b class="${aH>=eH?'verde':''}">${esc(abH)} ${fmt1(aH)}${marca(aH,eH)}</b> · <b class="${bateu?'verde':''}">total ${fmt1(atualTot)}</b> · <b class="${aA>=eA?'verde':''}">${esc(abA)} ${fmt1(aA)}${marca(aA,eA)}</b></div>
      <span class="progresso"><i style="width:${Math.min(100,tot?atualTot/tot*100:0)}%"></i></span>
      <div class="proj2-faixa">faixa provável do total: ${faixa(tot,sigmaTot).replace('–',' a ')}${detalhe?' · '+detalhe:''}</div>
    </div>`;
  };
  /* probabilidades: Poisson só no futebol; normal nos outros, sem empate
     onde o esporte não empata */
  let pH,pE=0,pA;
  if(mod.poisson){
    const pois=(l,k)=>Math.exp(-l)*Math.pow(l,k)/[1,1,2,6,24,120,720,5040,40320][k];
    pH=0;pA=0;
    for(let i=0;i<=8;i++)for(let j=0;j<=8;j++){const pr=pois(expH,i)*pois(expA,j);
      if(i>j)pH+=pr;else if(i<j)pA+=pr;else pE+=pr;}
  }else{
    const sigmaDif=mod.sigma*Math.SQRT2;
    pH=cdfNormal((expH-expA)/sigmaDif);pA=1-pH;
    if(mod.empate){pE=Math.max(.02,Math.exp(-Math.abs(expH-expA)/mod.sigma)*.06);
      pH*=(1-pE);pA*=(1-pE);}
  }
  const pct=x=>Math.round(Math.min(1,Math.max(0,Number.isFinite(x)?x:0))*100)+'%';
  /* Barra limpa, só o %: escudo+sigla vão uma vez só, na linha de cima —
     escudo dentro da barra e sigla duplicada era o "enrolado" do início. */
  const seg=(cls,p)=>`<span style="flex:${Math.max(p*100,1)}" class="${cls}">${pct(p)}</span>`;
  const probabilidades=seg('bp-h',pH)+(mod.empate?seg('bp-e',pE):'')+seg('bp-a',pA);
  const probRotulos=`<div class="prob-rotulos"><span>${nomeTimeHtml(m.home,abH)}</span>${
    mod.empate?'<span class="prob-empate">Empate</span>':''}<span>${nomeTimeHtml(m.away,abA)}</span></div>`;
  /* placares mais prováveis na escala do esporte */
  const placares=[];
  if(mod.poisson){
    const pois0=(l,k)=>Math.exp(-l)*Math.pow(l,k)/[1,1,2,6,24,120,720][k];
    for(let i=0;i<=5;i++)for(let j=0;j<=5;j++)placares.push([pois0(expH,i)*pois0(expA,j),i,j]);
  }else if(mod.sets){
    const pSetRaw=cdfNormal((expH-expA)/(mod.sigma*Math.SQRT2));
    const pSet=Math.min(.97,Math.max(.03,Number.isFinite(pSetRaw)?pSetRaw:.5));
    /* C(4,2)=6: o array antigo ia só até n=3 e o 3×2/2×3 virava NaN% */
    const fat=n=>n<=1?1:n*fat(n-1);
    const comb=(n,k)=>(k<0||k>n)?0:fat(n)/(fat(k)*fat(n-k));
    for(const [i,j] of [[3,0],[3,1],[3,2],[2,3],[1,3],[0,3]]){
      const venc=i===3?pSet:1-pSet, jogos=i+j;
      placares.push([comb(jogos-1,2)*Math.pow(venc,3)*Math.pow(1-venc,jogos-3),i,j]);}
  }else{
    const passo=mod.sigma>6?2:1, alcance=Math.ceil(mod.sigma*1.6);
    for(let i=Math.max(0,Math.round(expH)-alcance);i<=Math.round(expH)+alcance;i+=passo)
      for(let j=Math.max(0,Math.round(expA)-alcance);j<=Math.round(expA)+alcance;j+=passo){
        if(i===j&&!mod.empate)continue;
        placares.push([pdfNormal(i,expH,mod.sigma)*pdfNormal(j,expA,mod.sigma)*passo*passo,i,j]);}
  }
  placares.forEach(p=>{if(!Number.isFinite(p[0])||p[0]<0)p[0]=0;});
  placares.sort((a,b)=>b[0]-a[0]);
  const pctPlacar=pr=>{const v=Number.isFinite(pr)?Math.max(0,pr):0;
    return v>=.095?Math.round(v*100)+'%':fmt1(v*100)+'%';};
  const placaresHtml=`<div class="placares-provaveis">
    <div class="placares-rotulo">Placares mais prováveis · ${nomeTimeHtml(m.home,abH)} × ${nomeTimeHtml(m.away,abA)}</div>
    <div class="placares-grade">${placares.slice(0,3).map(([pr,i,j])=>
      `<span class="placar-chip"><b>${i} × ${j}</b><small>${pctPlacar(pr)}</small></span>`).join('')}</div></div>`;
  const sigmaTotal=mod.sigma*Math.SQRT2;
  const faixaTotalTxt=m.sport==='futebol'
    ?`${Math.max(0,Math.round(total-0.85*sigmaTotal))} a ${Math.round(total+0.85*sigmaTotal)} ${unidade}`
    :`${faixa(total,sigmaTotal).replace('–',' a ')} ${unidade}`;
  const agoraTxt=m.state==='pre'?''
    :` · <b class="${atualTotal>=total?'verde':''}">agora ${Number.isInteger(atualTotal)?atualTotal:fmt1(atualTotal)}${atualTotal>=total?' ✓ bateu':''}</b>`;
  const basico=bloco('analise-basica',m.state==='pre'?'Análise do confronto':'Análise (como chegavam)',
    `<div class="analise-corpo"><div class="favorito">Favorito pelos números: <span>${fav==='Equilíbrio'?esc(fav):nomeTimeHtml(expH>expA?m.home:m.away,fav)}</span></div>
     ${probRotulos}
     <div class="barra-prob">${probabilidades}</div>
     <div class="expectativa"><span class="expectativa-rotulo">Expectativa de ${unidade}</span>
       <span class="expectativa-placar"><span class="exp-lado">${nomeTimeHtml(m.home,abH)}</span><b>${fmt1(expH)} × ${fmt1(expA)}</b><span class="exp-lado dir">${nomeTimeHtml(m.away,abA)}</span></span>
       <span class="expectativa-total">total ≈ ${fmt1(total)} ${unidade}${agoraTxt}</span></div>
     ${premium?`<div class="pills-premium"><span class="pill-faixa">Faixa provável do total: ${faixaTotalTxt}</span><span class="pill-conf ${conf>=75?'alta':conf>=60?'media':'baixa'}">Confiança da projeção: ${conf>=75?'alta':conf>=60?'média':'baixa'}</span></div>
     <p class="metodologia">Projeção cruzando ${amostraTxt}, confronto direto, desfalques e calendário. Leitura dos números pra acompanhar o jogo — não é garantia de resultado.</p>`
       :`<div class="pill-cadeado-wrap"><span class="pill-cadeado"><span class="pill-cadeado-icone">${ICO.cadeado}</span>Faixa provável e confiança no Premium</span></div>`}
    </div>`,{dentro:true,classe:'cartao-analise'});
  /* linhas extras por esporte: média de temporada do time; sem fonte,
     média típica ajustada pela força (esperado/base) */
  const mediaTime=(ts,chave,tipica,exp)=>{
    const st=(ts&&ts.stats)||{},g=(ts&&ts.games)||0;
    if(chave==='cartoes'&&g>0&&(st.yellowCards!=null))
      return ((st.yellowCards||0)+(st.redCards||0))/g;
    if(chave&&st[chave]!=null){
      const v=st[chave];
      if(/^avg/.test(chave))return v;              // já é média por jogo
      if(g>0)return v/g;                          // total da temporada
    }
    return tipica*Math.max(.55,Math.min(1.7,exp/base));
  };
  const atualStat=(rotulo)=>{
    if(m.state==='pre')return [0,0]; // pré-jogo o boxscore traz média da temporada, não o "agora"
    const [a,b]=porMandante(d,d.stats);
    const busca=t=>{const st=(t&&t.stats||[]).find(x=>
      x.label.toLowerCase().startsWith(rotulo.toLowerCase().slice(0,6)));
      return st?parseFloat(String(st.value).replace('%','').replace(',','.'))||0:0;};
    return [busca(a),busca(b)];
  };
  const rotuloPrincipal={futebol:'Gols esperados',basquete:'Pontos esperados',
    'futebol-americano':'Pontos esperados',hoquei:'Gols esperados',beisebol:'Corridas esperadas',
    handebol:'Gols esperados',rugby:'Pontos esperados',volei:'Sets esperados',tenis:'Games esperados'}[m.sport]||'Esperado';
  let linhasProj=projStat(rotuloPrincipal,expH,expA,atualH,atualA,sigmaTotal,amostraTxt);
  if(m.sport==='futebol'){
    const posseH=(()=>{const st=(tsH.stats||{}).possessionPct;
      if(st)return Math.max(25,Math.min(75,st));
      return Math.max(30,Math.min(70,50+(expH-expA)*6));})();
    const [posseAtualH,posseAtualA]=atualStat('Posse de bola');
    linhasProj+=projStat('Posse de bola %',posseH,100-posseH,posseAtualH,posseAtualA,10,'(amostra ponderada)');
  }
  for(const [rotulo,chave,tipica,busca] of mod.extras){
    const eH=mediaTime(tsH,chave,tipica,expH), eA=mediaTime(tsA,chave,tipica,expA);
    const [aH,aA]=atualStat(busca);
    const sigma=Math.max(.6,(eH+eA)*.24);
    linhasProj+=projStat(rotulo,eH,eA,aH,aA,sigma,
      `${esc(abH)} ${fmt1(eH)} a favor — ${esc(abA)} ${fmt1(eA)} a favor (amostra ponderada)`);
  }
  if(m.sport==='futebol'){
    const pAmbos=(1-Math.exp(-expH))*(1-Math.exp(-expA))*100;
    linhasProj+=projStat('Ambos marcam %',pAmbos/2,pAmbos/2,
      atualH>0?pAmbos/2:0,atualA>0?pAmbos/2:0,18,'(amostra ponderada)');
  }
  const completo=bloco('projecoes','Projeções estatísticas',placaresHtml+(premium
    ?`<div class="proj-colunas"><span>${nomeTimeHtml(m.home,abH)}</span><span>projeção por time · total</span><span>${nomeTimeHtml(m.away,abA)}</span></div>`+linhasProj+
     `<div class="proj-extras">
       <div class="linha-info"><span>${nomeTimeHtml(m.home,m.home.name+' — últimos jogos')}</span><b>${forma(rh)}</b></div>
       <div class="linha-info"><span>${nomeTimeHtml(m.away,m.away.name+' — últimos jogos')}</span><b>${forma(ra)}</b></div></div>`
    :`<div class="bloqueio-borrado">
       <div class="borrado" aria-hidden="true">${mod.extras.slice(0,4).map(x=>
         `<div class="borrado-linha"><span>${x[0]}</span><span>•••</span></div>`).join('')}</div>
       <div class="bloqueio-centro"><span class="cadeado-circulo">${ICO.cadeado}</span>
       <b>Projeções completas no Premium</b>
       <p>Cada estatística projetada por time, com faixa provável, confiança e o verde ✓ / vermelho ✕ do que bateu ao vivo.</p>
       ${contaAtual
         ?'<button class="btn-liberar" onclick="document.querySelector(\'#btn-premium\').click()">Liberar no Premium</button>'
         :'<button class="btn-liberar" onclick="document.querySelector(\'#btn-conta\').click()">Criar conta e ganhar 7 dias grátis</button>'}
       </div></div>`),{dentro:true,classe:'cartao-analise'});
  return basico+completo;
}
const ESTATISTICAS_OBJETIVO={futebol:['Gols','Escanteios','Cartões','Chutes','Chutes no gol'],
  basquete:['Pontos','Rebotes','Assistências','Bolas de 3'],default:['Pontos']};
function valorAtualObjetivo(d,o){
  const m=d.match;
  if(!o.estatistica||/gols|pontos/i.test(o.estatistica))
    return o.escopo==='total'?(m.home.score||0)+(m.away.score||0):o.escopo==='home'?(m.home.score||0):(m.away.score||0);
  const [a,b]=porMandante(d,d.stats);
  const busca=(t)=>{const st=(t&&t.stats||[]).find(x=>x.label.toLowerCase().startsWith(o.estatistica.toLowerCase().slice(0,6)));
    return st?parseFloat(String(st.value).replace(',','.'))||0:0;};
  return o.escopo==='total'?busca(a)+busca(b):o.escopo==='home'?busca(a):busca(b);
}
function linhasObjetivos(d,unidade){
  const m=d.match;const lista=objetivos[m.id]||[];
  return lista.map((o,i)=>{
    const agora=valorAtualObjetivo(d,o);const bateu=agora>=o.alvo;const fim=m.state==='post';
    return `<div class="objetivo-salvo ${bateu?'bateu':fim?'nao-bateu':''}"><div class="cab">
      <span>${esc(o.estatistica||unidade)} · ${o.escopo==='home'?nomeTimeHtml(m.home,o.rotulo):o.escopo==='away'?nomeTimeHtml(m.away,o.rotulo):esc(o.rotulo)}: <b>${o.alvo}</b></span><span>${bateu?'✓ bateu':fim?'✕ não bateu':'faltam '+(o.alvo-agora)}</span></div>
      <div class="progresso"><i style="width:${Math.min(100,agora/o.alvo*100)}%"></i></div>
      <button data-del-obj="${i}" class="objetivo-remover">remover</button></div>`;
  }).join('');
}
function htmlObjetivos(d,unidade){
  const m=d.match;const lista=objetivos[m.id]||[];
  const linhas=linhasObjetivos(d,unidade);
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
        <button type="button" data-valor="home">${nomeTimeHtml(m.home,m.home.abbr||m.home.name)}</button>
        <button type="button" data-valor="away">${nomeTimeHtml(m.away,m.away.abbr||m.away.name)}</button>
      </div>
      <label>NÚMERO-OBJETIVO</label>
      <div class="row"><input id="obj-alvo" type="number" min="1" placeholder="Ex.: 3">
      <button class="btn-verde" id="obj-add">Acompanhar</button></div></div>`
    :cadeadoHtml('No grátis é 1 objetivo por partida. Premium é ilimitado.');
  return bloco('objetivos','Meu objetivo nesta partida',
    (linhas?`<div class="objetivos-salvos">${linhas}</div>`:'')+(aberto?form:''),
    {dentro:true,classe:'cartao-objetivo',
     extra:`<button class="btn-fechar-obj" id="obj-toggle">${aberto?'Fechar':'+ Objetivo'}</button>`});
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
function redesenharObjetivo(d){
  const of=$('#objetivo-fixo');if(!of)return;
  of.innerHTML=htmlObjetivos(d,d.match.sport==='futebol'?'gols':'pontos');
  ligarObjetivos(d);
}
/* Lance novo atualiza o progresso do objetivo SEM apagar o formulário
   que ele tá preenchendo (redesenhar o bloco a cada lance zerava o
   número digitado e a estatística escolhida no meio do clique). */
function atualizarObjetivoAoVivo(d){
  const of=$('#objetivo-fixo');if(!of)return;
  const salvos=of.querySelector('.objetivos-salvos');
  const unidade=d.match.sport==='futebol'?'gols':'pontos';
  if(salvos){salvos.innerHTML=linhasObjetivos(d,unidade);ligarObjetivos(d);return;}
  if(of.querySelector('.objetivo-form'))return; // preenchendo: não mexe
  redesenharObjetivo(d);
}
function ligarObjetivos(d){
  const m=d.match;
  document.querySelectorAll('[data-del-obj]').forEach(b=>b.onclick=()=>{
    objetivos[m.id].splice(Number(b.dataset.delObj),1);store.set('objetivos',objetivos);
    redesenharObjetivo(partidaAtual||d);});
  const tog=$('#obj-toggle');
  if(tog)tog.onclick=()=>{store.set('objetivoAberto',!store.get('objetivoAberto',true));
    redesenharObjetivo(partidaAtual||d);};
  ligarSeletor($('#obj-estatistica'));
  let escopo=(document.querySelector('#obj-escopo button.ativo')||{}).dataset?.valor||'total';
  document.querySelectorAll('#obj-escopo button').forEach(b=>b.onclick=()=>{
    escopo=b.dataset.valor;
    document.querySelectorAll('#obj-escopo button').forEach(x=>x.classList.toggle('ativo',x===b));});
  const add=$('#obj-add');if(!add)return;
  add.onclick=()=>{
    const alvo=Number($('#obj-alvo').value);if(!alvo)return;
    const estatistica=$('#obj-estatistica').dataset.valor;
    const rotulo=escopo==='total'?'Jogo todo':escopo==='home'?m.home.name:m.away.name;
    (objetivos[m.id]=objetivos[m.id]||[]).push({rotulo,alvo,escopo,estatistica});
    store.set('objetivos',objetivos);redesenharObjetivo(partidaAtual||d);
  };
}

/* ---------- página do clube ---------- */
async function telaClube(){
  const app=$('#app');const {sport,league,id}=S.club;
  const chave=sport+'|'+league+'|'+id+'|'+S.seasonOffset;
  /* clube já visto (troca de aba, voltar): desenha do cache na hora,
     sem buscar tudo de novo a cada clique; atualiza por trás */
  const guardado=(cacheCliente.clubes||{})[chave];
  if(guardado)desenharClube(guardado,sport,league);
  else app.innerHTML=carregando();
  const canal=canalBusca('clube',chave);
  if(!canal)return;
  try{
    const anoAtual=new Date().getFullYear();
    const season=S.seasonOffset?anoAtual-S.seasonOffset:null;
    const d=await api(`/api/team?sport=${sport}&league=${league}&id=${id}${season?'&season='+season:''}`,12000,canal.signal);
    /* temporada/clube clicado depois manda: resposta velha não sobrescreve */
    if(!canal.atual()||S.view!=='clube'||!S.club||String(S.club.id)!==String(id)
      ||chave!==sport+'|'+league+'|'+id+'|'+S.seasonOffset)return;
    (cacheCliente.clubes=cacheCliente.clubes||{})[chave]=d;
    cacheCliente.clube=d;
    desenharClube(d,sport,league);
  }catch(e){
    if(ehAbort(e)&&!canal.atual())return;
    if(S.view==='clube'&&!guardado)app.innerHTML='<div class="vazio">Não consegui abrir o clube. <button class="btn-verde" onclick="render()">Tentar de novo</button></div>';
  }finally{canal.concluir();}
}
function desenharClube(d,sport,league){
  const app=$('#app');
  if(S.view!=='clube')return;
    const tabs=[['temporada','Temporada'],['elenco','Elenco'],['noticias','Notícias'],['sobre','Sobre']];
    const ehFavClube=favoritos.some(f=>String(f.id)===String(d.team.id)&&f.sport===sport);
    const ult10=(d.matches||[]).filter(m=>m.state==='post').slice(-10);
    const resClube=m=>{const meu=String(m.home.id)===String(d.team.id)?m.home:m.away;
      const outro=String(m.home.id)===String(d.team.id)?m.away:m.home;
      return meu.score>outro.score?'V':meu.score<outro.score?'D':'E';};
    app.innerHTML=`<button class="voltar" onclick="history.back()">‹ Voltar</button>
      ${bloco('clube-topo','',`<div class="clube-topo">
        <span class="clube-escudo">${escudoHtml(d.team.logo,d.team.name,'','grande')}</span>
        <h2 class="clube-nome">${esc(d.team.name)}</h2>
        <div class="clube-sub">${esc(d.team.standingSummary||d.team.record||'')}</div>
        <div class="clube-chips">
          ${d.team.record?`<span class="clube-chip">Campanha ${esc(d.team.record)}</span>`:''}
          <button class="clube-chip ${ehFavClube?'fav':''}" id="clube-fav">${ehFavClube?'★ Favorito':'☆ Favoritar'}</button>
        </div>
        ${ult10.length?`<div class="clube-ultimos"><span>Últimos 10:</span><span class="forma">${ult10.map(m=>`<i class="${resClube(m)}">${resClube(m)}</i>`).join('')}</span></div>`:''}
        </div>`,{classe:'cartao-placar sem-titulo'})}
      <div class="temporada-seletor"><span class="temporada-rotulo">Temporada</span>
        ${[0,1,2,3].map(n=>`<button data-season="${n}" class="${S.seasonOffset===n?'ativo':''}">${n===0?'Atual':n+' atrás'}</button>`).join('')}</div>
      <div class="mini-aba abas-partida">${tabs.map(([v,l])=>`<button data-ctab="${v}" class="${S.clubTab===v?'ativo':''}">${l}</button>`).join('')}</div>
      <div id="clube-conteudo"></div>`;
    document.querySelectorAll('[data-season]').forEach(b=>b.onclick=()=>{
      if(S.seasonOffset===Number(b.dataset.season))return;
      S.seasonOffset=Number(b.dataset.season);salvar();telaClube();});
    const bf=$('#clube-fav');if(bf)bf.onclick=()=>{
      const f={key:sport+'|'+league+'|'+d.team.id,sport,league,id:d.team.id,name:d.team.name,logo:d.team.logo};
      const i=favoritos.findIndex(x=>String(x.id)===String(f.id)&&x.sport===f.sport);
      if(i>=0)favoritos.splice(i,1);else favoritos.push(f);
      store.set('favoritos',favoritos);cacheCliente.listas={};
      bf.classList.toggle('fav',i<0);bf.textContent=i<0?'★ Favorito':'☆ Favoritar';};
    document.querySelectorAll('[data-ctab]').forEach(b=>b.onclick=()=>{
      if(S.clubTab===b.dataset.ctab)return;
      S.clubTab=b.dataset.ctab;salvar();desenharClube(d,sport,league);});
    const c=$('#clube-conteudo');
    if(S.clubTab==='temporada'){
      const seletor='';
      const comps=[...new Set(d.matches.map(m=>m.leagueName||m.league))];
      const encerrados=d.matches.filter(m=>m.state==='post');
      const v=encerrados.filter(m=>{const meu=String(m.home.id)===String(d.team.id)?m.home:m.away;const o=String(m.home.id)===String(d.team.id)?m.away:m.home;return meu.score>o.score;}).length;
      const e2=encerrados.filter(m=>m.home.score===m.away.score).length;
      const der=encerrados.length-v-e2;
      const gols=encerrados.reduce((n,m)=>n+(String(m.home.id)===String(d.team.id)?m.home.score:m.away.score),0);
      const resumoTemporada=(comps.length?bloco('clube-comps','Competições que disputa',
        `<div class="clube-comps">${comps.map(x=>{const mm=d.matches.find(y=>(y.leagueName||y.league)===x);return `<span class="clube-chip">${logoLigaHtml(mm&&mm.leagueLogo,x,'mini')}</span>`;}).join('')}</div>`,{classe:'sem-cartao'}):'')
        +bloco('clube-numeros','Números da temporada',
        `<div class="numeros-grade">${[['Jogos',encerrados.length],['Vitórias',v],['Empates',e2],['Derrotas',der],['Gols marcados',gols],['Por jogar',d.matches.filter(m=>m.state!=='post').length]]
          .map(x=>`<div class="numero-celula"><b>${x[1]}</b><span>${x[0]}</span></div>`).join('')}</div>`,{classe:'sem-cartao'});
      const gruposClube=new Map();
      for(const m of d.matches){const k=m.leagueName||m.league;
        if(!gruposClube.has(k))gruposClube.set(k,[]);gruposClube.get(k).push(m);}
      c.innerHTML=resumoTemporada+(d.matches.length
        ?[...gruposClube.entries()].map(([nome,ms])=>bloco('clube-jogos:'+nome,nome,
            ms.map(cartaoJogo).join(''),{tituloHtml:logoLigaHtml(ms[0].leagueLogo,nome)})).join('')
        :bloco('clube-jogos','Jogos da temporada','<div class="vazio">Sem jogos nesta temporada.</div>'));
      ligarJogos(c);
    }else if(S.clubTab==='elenco'){
      const salarios=d.roster.filter(p=>p.salary);
      const valores=premium
        ?(salarios.length?`<div class="linha-info"><span>Folha salarial</span><b>${salarios.length} jogadores com salário publicado</b></div>`
          :'<div class="linha-info"><span>Valor de mercado do elenco</span><b id="valor-elenco" data-nome="${esc(d.team.name)}">${bolinhas()}</b></div>')
        :cadeadoHtml('Valores do elenco são do Premium.');
      const virgula=x=>String(x||'').replace(/(\d)\.(\d)/g,'$1,$2');
      const gruposElenco=new Map();
      for(const p of d.roster){const g=traduzPosicao((S.club&&S.club.sport)||S.sport,p.position)||'Elenco';if(!gruposElenco.has(g))gruposElenco.set(g,[]);gruposElenco.get(g).push(p);}
      c.innerHTML=bloco('valores','Valores',valores,{dentro:true,classe:'cartao-analise'})+
        (d.roster.length?[...gruposElenco.entries()].map(([g,ps])=>
          bloco('elenco:'+g,`${g} · ${ps.length}`,ps.map(p=>
          `<button class="jogador-linha" data-jogador="${esc(p.name)}">
           ${fotoJogador(p)}
           <span class="info"><b>${esc(p.name)}${p.jersey?' <small class="num-jersey">nº '+esc(p.jersey)+'</small>':''}</b><small>${p.age?p.age+' anos':''}${p.height?' · '+esc(virgula(p.height)):''}${p.weight?' · '+esc(virgula(p.weight)):''}</small></span>
           ${p.salary&&premium?`<span class="num" style="font-size:14px">${esc(p.salary)}</span>`:''}<span class="jogador-seta">›</span></button>`).join(''),{dentro:true,classe:'cartao-lista grupo-elenco'})).join('')
          :bloco('elenco','Elenco','<div class="vazio">Elenco ainda não disponível.</div>'));
      ligarJogadores(c,null);
      if(premium&&!salarios.length)buscarValorElenco(d.team.name);
    }else if(S.clubTab==='noticias'){c.innerHTML=htmlNoticias(d.news);}
    else{
      const LINK_PT={'Home':'Site oficial','Statistics':'Estatísticas','Stats':'Estatísticas','Schedule':'Calendário','Results':'Resultados','Standings':'Classificação','Roster':'Elenco','Tickets':'Ingressos','News':'Notícias'};
      const linksVistos=new Set();
      const links=(d.team.links||[]).filter(l=>{const k=LINK_PT[l.text]||l.text||'';if(linksVistos.has(k))return false;linksVistos.add(k);return l.href;});
      c.innerHTML=bloco('sobre','Sobre',
        `<div class="sobre-grade">${[['Estádio / arena',d.team.venue],['Cidade',d.team.location&&d.team.location!==d.team.name?d.team.location:''],['Campanha',d.team.record],['Posição',d.team.standingSummary]]
        .filter(x=>x[1]).map(x=>`<div class="sobre-celula"><small>${x[0]}</small><b>${esc(x[1])}</b></div>`).join('')}</div>`
        +(links.length?`<div class="sobre-links">${links.map(l=>`<a class="sobre-link" href="${esc(l.href)}" target="_blank" rel="noopener">${esc(LINK_PT[l.text]||l.text||'Link oficial')} ↗</a>`).join('')}</div>`:''),{classe:'sem-cartao'});
    }
}
async function buscarValorElenco(nome){
  for(let i=0;i<60;i++){
    try{const v=await api('/api/player-value?name='+encodeURIComponent(nome),10000);
      const el=$('#valor-elenco');
      if(!el||el.dataset.nome!==nome)return;
      if(!v.pending){el.textContent=v.value+' ('+v.source+')';return;}
    }catch(e){}
    await new Promise(r=>setTimeout(r,5000));
    const el=$('#valor-elenco');
    if(!el||el.dataset.nome!==nome)return;
  }
}


/* ---------- feedback (botão no final da página) ---------- */
function abrirFeedback(){
  abrirModal(`<button class="fechar" data-fechar aria-label="Fechar">✕</button>
    <h2 style="text-align:center">💬 Feedback</h2>
    <p style="text-align:center;color:var(--mut)">Achou um erro ou bug, quer elogiar ou precisa de ajuda? Conta pra gente.</p>
    <div class="form-conta">
      <div class="segmentado feedback-tipos" id="fb-tipo">
        <button type="button" data-valor="erro">Erro</button>
        <button type="button" data-valor="bug" class="ativo">Bug</button>
        <button type="button" data-valor="elogio">Elogio</button>
        <button type="button" data-valor="ajuda">Ajuda</button>
      </div>
      <textarea id="fb-mensagem" rows="4" maxlength="2000" placeholder="Escreve aqui…"></textarea>
      <input id="fb-contato" type="text" maxlength="120" placeholder="Contato pra resposta (opcional)">
      <button class="btn-premium-cta" id="fb-enviar">Enviar feedback</button>
      <p class="premium-rodape" id="fb-status"></p>
    </div>`);
  let tipo='bug';
  document.querySelectorAll('#fb-tipo button').forEach(b=>b.onclick=()=>{
    tipo=b.dataset.valor;
    document.querySelectorAll('#fb-tipo button').forEach(x=>x.classList.toggle('ativo',x===b));});
  $('#fb-enviar').onclick=async()=>{
    const mensagem=$('#fb-mensagem').value.trim();
    const status=$('#fb-status');
    if(mensagem.length<3){status.textContent='Escreve a mensagem pra gente.';return;}
    const btn=$('#fb-enviar');btn.disabled=true;btn.textContent='Enviando…';
    try{
      const r=await fetch('/api/feedback',{method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({tipo,mensagem,contato:$('#fb-contato').value.trim(),
          pagina:S.view+(S.match?':'+S.match.sport+'/'+S.match.id:'')+':'+(S.matchTab||S.aba),
          deviceId:deviceId()})});
      const j=await r.json().catch(()=>({}));
      if(!r.ok||j.erro)throw new Error(j.erro||'Falhou o envio.');
      fecharModal();toast('Feedback enviado, valeu! 💬');
    }catch(e){
      btn.disabled=false;btn.textContent='Enviar feedback';
      status.textContent=e.message||'Não consegui enviar. Tenta de novo.';
    }
  };
}
const btnFeedback=document.getElementById('btn-feedback');
if(btnFeedback)btnFeedback.addEventListener('click',abrirFeedback);

/* ---------- render principal + relógio de 1s ---------- */
function render(manterScroll=true){
  renderTopo();salvar();
  clearInterval(timer);
  const tick=()=>{
    if(S.view==='lista'&&S.aba==='jogos'&&$('#lista-jogos'))atualizarJogos();
    else if(S.view==='partida'){
      /* ao vivo atualiza direto; partida ainda não carregada (clique
         rápido, falha de rede) tenta de novo sozinha — antes o tick só
         chamava com partida ao vivo já aberta e a tela ficava presa;
         pré-jogo confere a cada 15s pra virar ao vivo sem refresh */
      const carregada=partidaAtual&&!partidaAtual.provisoria&&S.match
        &&String(partidaAtual.match.id)===String(S.match.id);
      if(!carregada||partidaAtual.match.state==='in'
        ||(partidaAtual.match.state==='pre'&&Date.now()-ultimaAtualizacao>15000))
        telaPartida();
    }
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
  /* esportes do cache local abrem na hora; a lista fresca entra por trás
     (/api/sports levava ~2,5s montando logo de liga e segurava o boot) */
  SPORTS=store.get('sportsCache',[])||[];
  const buscarSports=api('/api/sports',10000).then(r=>{
    if(r.sports&&r.sports.length){SPORTS=r.sports;store.set('sportsCache',SPORTS);renderTopo();}
  }).catch(()=>{});
  if(!SPORTS.length)await buscarSports;
  relogioAtualizado();
  /* Reabriu direto numa partida/clube/aba (estado restaurado): a entrada
     de baixo é a lista de jogos e a de cima a tela restaurada, pra o
     voltar do celular (e o botão Voltar) cair na lista, não sair do site.
     Na lista de jogos não empurra — voltar sai, como esperado. */
  if(S.view==='partida'||S.view==='clube'||S.aba!=='jogos'){
    history.replaceState(Object.assign(fotoNav(),{view:'lista',aba:'jogos'}),'');
    history.pushState(fotoNav(),'');
  }else history.replaceState(fotoNav(),'');
  aplicarConta(contaAtual);          // abre já com o estado salvo da conta
  const premiumNaAbertura=premium;
  atualizarConta().then(()=>{if(premium!==premiumNaAbertura)render(false);});
  await render();
  const st=store.get('estado',{});if(st.scroll)window.scrollTo(0,st.scroll);
  if('serviceWorker'in navigator){try{
    // força a troca quando sai versão nova: confere update ao abrir e
    // recarrega quando o SW novo assume — TODA atualização, mesmo outra
    // na mesma sessão (a abertura aparece de novo pela versão dos
    // assets). A trava é só por carregamento, contra loop de reload.
    let recarregou=false;
    navigator.serviceWorker.addEventListener('controllerchange',()=>{
      if(recarregou)return;
      recarregou=true;location.reload();});
    const reg=await navigator.serviceWorker.register('sw.js');
    reg.update().catch(()=>{});
  }catch(e){}}
})();
