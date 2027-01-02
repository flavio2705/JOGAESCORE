'use strict';
/* JogaêScore — servidor standalone (Vercel + local).
   Fontes públicas gratuitas: ESPN PT/EN, TheSportsDB, Wikipédia/Wikidata,
   Transfermarkt público (valor de mercado) e busca web pública de reserva
   (transmissão/árbitro). Sem furar login/paywall. Cache em memória com TTL
   curto no ao vivo; valor de mercado com cache de 7 dias e retry do cliente
   a cada 5s quando a fonte limita. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const conta = require('./conta.js');

const PORT = process.env.PORT || 4173;
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36';

/* ---------------- catálogo de esportes/ligas (importantes primeiro) ---------------- */
const SPORTS = {
  futebol: { label: 'Futebol', espn: 'soccer', leagues: [
    ['bra.1','Brasileirão Série A'],['conmebol.libertadores','Libertadores'],['bra.copa_do_brazil','Copa do Brasil'],
    ['eng.1','Premier League'],['esp.1','La Liga'],['uefa.champions','Champions League'],['ita.1','Serie A (Itália)'],
    ['ger.1','Bundesliga'],['fra.1','Ligue 1'],['bra.2','Brasileirão Série B'],['arg.1','Liga Argentina'],
    ['por.1','Liga Portugal'],['ned.1','Eredivisie'],['usa.1','MLS'],['mex.1','Liga MX'],
    ['conmebol.sudamericana','Sul-Americana'],['bra.carioca','Carioca'],['bra.paulista','Paulistão'],
    ['eng.2','Championship'],['esp.2','La Liga 2'],['fifa.world','Copa do Mundo'],['fifa.friendly','Amistosos de seleções'],
    ['ksa.1','Liga Saudita'],['aus.1','A-League'],['jpn.1','J-League'],['bra.3','Brasileirão Série C']]},
  'futebol-americano': { label: 'Futebol A.', espn: 'football', leagues: [
    ['nfl','NFL'],['college-football','NCAA Football'],['cfl','CFL']]},
  basquete: { label: 'Basquete', espn: 'basketball', leagues: [
    ['nba','NBA'],['wnba','WNBA'],['mens-college-basketball','NCAA Masculino'],['womens-college-basketball','NCAA Feminino']]},
  hoquei: { label: 'Hóquei', espn: 'hockey', leagues: [['nhl','NHL']]},
  beisebol: { label: 'Beisebol', espn: 'baseball', leagues: [['mlb','MLB']]},
  tenis: { label: 'Tênis', espn: 'tennis', leagues: [['atp','ATP'],['wta','WTA']]},
  handebol: { label: 'Handebol', espn: null, tsdb: 'Handball', leagues: [] },
  rugby: { label: 'Rugby', espn: 'rugby', leagues: [['270559','Top 14 (França)'],['242041','Super Rugby Pacific'],['180659','Six Nations'],['164205','Copa do Mundo de Rugby'],['289262','Major League Rugby']] },
  volei: { label: 'Vôlei', espn: null, tsdb: 'Volleyball', leagues: [] },
};

/* ---------------- cache ---------------- */
const cache = new Map();
function cacheGet(k){ const e=cache.get(k); if(!e) return null; if(Date.now()>e.exp){cache.delete(k);return null;} return e.v; }
function cacheSet(k,v,ttlMs){ if(ttlMs>0) cache.set(k,{v,exp:Date.now()+ttlMs}); return v; }

const lastGood = new Map(); // última resposta boa por URL: liga que falha não some da lista
/* Busca igual já em voo é reaproveitada: clique rápido + tick de 1s +
   várias telas pedindo a mesma URL não multiplicam chamada na fonte
   (era parte da lentidão que fazia a navegação travar). */
const emVoo = new Map();
function dedupe(url,fn){
  if(emVoo.has(url)) return emVoo.get(url);
  const p=fn();
  emVoo.set(url,p);
  const limpar=()=>{ if(emVoo.get(url)===p) emVoo.delete(url); };
  p.then(limpar,limpar);
  return p;
}
async function fetchJson(url, ttlMs=30000, timeoutMs=9000, headersExtra){
  const hit = cacheGet(url); if(hit) return hit;
  return dedupe(url,async()=>{
    try{
      const r = await fetch(url,{headers:{'User-Agent':UA,'Accept':'application/json',...(headersExtra||{})},signal:AbortSignal.timeout(timeoutMs)});
      if(!r.ok) throw new Error('HTTP '+r.status+' '+url);
      const j = await r.json();
      lastGood.set(url,j);
      return cacheSet(url,j,ttlMs);
    }catch(e){
      if(lastGood.has(url)) return lastGood.get(url); // serve a última boa, sem piscar/sumir
      throw e;
    }
  });
}
async function fetchText(url, ttlMs=0, timeoutMs=9000){
  const hit = cacheGet(url); if(hit) return hit;
  return dedupe('txt:'+url,async()=>{
    const r = await fetch(url,{headers:{'User-Agent':UA,'Accept-Language':'pt-BR,pt;q=0.9,en;q=0.8'},signal:AbortSignal.timeout(timeoutMs)});
    if(!r.ok) throw new Error('HTTP '+r.status);
    const t = await r.text();
    return cacheSet(url,t,ttlMs);
  });
}
const espn = (sport,league,rest,ttl,timeoutMs)=>fetchJson(
  `https://site.api.espn.com/apis/site/v2/sports/${SPORTS[sport].espn}/${league}/${rest}`+
  (rest.includes('?')?'&':'?')+'lang=pt&region=br', ttl, timeoutMs);

/* ---------------- normalização ---------------- */
function teamOf(c){
  const t=c.team||{};
  return { id:String(t.id||''), name:t.displayName||t.name||'—', short:t.shortDisplayName||t.abbreviation||'',
    abbr:t.abbreviation||'', logo:(t.logos&&t.logos[0]&&t.logos[0].href)||t.logo||'',
    score:(()=>{const v=(c.score&&typeof c.score==='object')?(c.score.value!=null?c.score.value:c.score.displayValue):c.score;return(v!==undefined&&v!==null&&v!=='')?Number(v):null;})(),
    winner:!!c.winner, record:(c.records&&c.records[0]&&c.records[0].summary)||'' };
}
/* Logo da competição onde o nome dela aparecer (pedido do Flávio):
   ESPN core (variante dark pro fundo escuro) -> TheSportsDB -> vazio limpo. */
const logoLigaCache=new Map();
function logoDosLogos(logos){
  const lista=logoss=>Array.isArray(logoss)?logoss:[];
  const l=lista(logos);
  const dark=l.find(x=>(x.rel||[]).includes('dark'));
  return (dark&&dark.href)||(l[0]&&l[0].href)||'';
}
/* Logo/escudo buscando em todo canto (pedido do Flávio): TheSportsDB e
   Wikipédia PT/EN como reserva quando a fonte principal não manda imagem. */
async function wikiLogo(nome){
  for(const lang of ['pt','en']){
    try{
      const j=await fetchJson(`https://${lang}.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrsearch=${encodeURIComponent(nome)}&gsrlimit=3&prop=pageimages&piprop=thumbnail&pithumbsize=200`,7*24*3600*1000,3500);
      const pages=Object.values(((j.query||{}).pages)||{}).sort((a,b)=>(a.index||9)-(b.index||9));
      const genericas=new Set(['campeonato','liga','copa','league','cup','futebol','football','clube','club','de','da','do','the','fc','sc','ec']);
      const alvo=normNome(nome).split(' ').filter(w=>w.length>2&&!genericas.has(w));
      const boa=pages.find(pg=>pg.thumbnail&&alvo.length
        &&alvo.every(w=>normNome(pg.title).includes(w)));
      if(boa)return boa.thumbnail.source;
    }catch(e){}
  }
  return '';
}
const logoTimeCache=new Map();
async function logoTime(nome){
  const chave=normNome(nome); if(!chave)return '';
  if(logoTimeCache.has(chave))return logoTimeCache.get(chave);
  const trabalho=(async()=>{
    try{
      const j=await fetchJson(`https://www.thesportsdb.com/api/v1/json/123/searchteams.php?t=${encodeURIComponent(nome)}`,7*24*3600*1000,3500);
      const times=j.teams||[];
      const alvo=normNome(nome);
      const achado=times.find(t=>normNome(t.strTeam)===alvo)
        ||times.find(t=>normNome(t.strTeam).includes(alvo)||alvo.includes(normNome(t.strTeam)));
      if(achado&&achado.strBadge)return achado.strBadge;
    }catch(e){}
    return wikiLogo(nome);
  })();
  const comTeto=Promise.race([trabalho,new Promise(r=>setTimeout(()=>r(''),4500))]);
  logoTimeCache.set(chave,comTeto);
  const logo=await comTeto;
  logoTimeCache.set(chave,logo);
  if(!logo)setTimeout(()=>logoTimeCache.delete(chave),3600*1000);
  return logo;
}
async function logoLiga(sport,league,leagueName){
  const chave=sport+'|'+league;
  if(logoLigaCache.has(chave))return logoLigaCache.get(chave);
  const trabalho=(async()=>{
    const S=SPORTS[sport];
    if(S&&S.espn&&league){
      try{
        const j=await fetchJson(`https://sports.core.api.espn.com/v2/sports/${S.espn}/leagues/${encodeURIComponent(league)}?lang=pt&region=br`,7*24*3600*1000,3500);
        const logo=logoDosLogos(j.logos); if(logo)return logo;
      }catch(e){}
    }
    // TheSportsDB: badge/logo da liga pelo nome (variantes: nome cheio,
    // sem o país depois do ·, id da liga)
    const nome=leagueName||league;
    try{
      /* TheSportsDB: lista geral de ligas (cache 7d) -> badge da liga */
      const j=await fetchJson('https://www.thesportsdb.com/api/v1/json/123/all_leagues.php',7*24*3600*1000,5000);
      const ligas=(j.leagues||[]).filter(l=>!S||!S.tsdb||normNome(l.strSport)===normNome(S.tsdb));
      const alvo=normNome(String(nome||'').split('·')[0]);
      const candidatas=ligas.filter(l=>{const n=normNome(l.strLeague);
        return n===alvo||n.includes(alvo)||alvo.includes(n);})
        .sort((a,b)=>a.strLeague.length-b.strLeague.length);
      if(candidatas.length){
        const d=await fetchJson(`https://www.thesportsdb.com/api/v1/json/123/lookupleague.php?id=${candidatas[0].idLeague}`,7*24*3600*1000,3500);
        const liga=(d.leagues||[])[0];
        if(liga&&(liga.strBadge||liga.strLogo))return liga.strBadge||liga.strLogo;
      }
    }catch(e){}
    // Wikipédia PT/EN: imagem da página da competição
    if(nome){const w=await wikiLogo(nome); if(w)return w;}
    return '';
  })();
  const comTeto=Promise.race([trabalho,new Promise(r=>setTimeout(()=>r(''),4000))]);
  logoLigaCache.set(chave,comTeto);
  const logo=await comTeto;
  logoLigaCache.set(chave,logo);
  if(!logo)setTimeout(()=>logoLigaCache.delete(chave),3600*1000); // tenta de novo em 1h
  return logo;
}
function matchOf(ev, sport, league, leagueName, priority, leagueLogo){
  const comp=(ev.competitions||[])[0]||{};
  const cs=comp.competitors||[];
  const home=cs.find(c=>c.homeAway==='home')||cs[0]||{};
  const away=cs.find(c=>c.homeAway==='away')||cs[1]||{};
  const st=ev.status||comp.status||{};
  const type=st.type||{};
  const pre=(type.state||'pre')==='pre';
  const homeT=teamOf(home), awayT=teamOf(away);
  if(pre){homeT.score=null;awayT.score=null;} // jogo futuro não mostra 0 x 0
  return { id:String(ev.id), sport, league, leagueName, leagueLogo:leagueLogo||'', priority,
    date:ev.date, name:ev.name||'', shortName:ev.shortName||'',
    state:type.state||'pre', completed:!!type.completed,
    statusText:type.shortDetail||type.detail||type.description||'',
    clock:st.displayClock||'', period:st.period||0,
    home:homeT, away:awayT,
    venue:(comp.venue&&comp.venue.fullName)||'',
    broadcast:((comp.broadcasts||[]).map(b=>(b.names||[]).join(', ')).filter(Boolean).join(' · '))||'' };
}

/* TheSportsDB (handebol/vôlei e busca) */
async function tsdbMatches(sport, dateStr){
  const name=SPORTS[sport].tsdb;
  const j=await fetchJson(`https://www.thesportsdb.com/api/v1/json/123/eventsday.php?d=${dateStr}&s=${encodeURIComponent(name)}`,60000).catch(()=>({events:null}));
  const eventos=j.events||[];
  const logos={};
  await Promise.allSettled([...new Set(eventos.map(e=>e.strLeague).filter(Boolean))].slice(0,12)
    .map(async l=>{logos[l]=await logoLiga(sport,l,l);}));
  return eventos.map((e,i)=>({
    id:'tsdb-'+e.idEvent, sport, league:e.strLeague||name, leagueName:e.strLeague||name,
    leagueLogo:logos[e.strLeague]||'',
    priority:/superliga|mundial|world|champions|liga nacional/i.test(e.strLeague||'')?0:5,
    date:(e.dateEvent||dateStr)+'T'+(e.strTime||'00:00:00')+'Z', name:e.strEvent||'', shortName:'',
    state:/match finished|ft/i.test(e.strStatus||'')?'post':(e.intHomeScore!==null&&e.intHomeScore!==undefined?'in':'pre'),
    completed:/match finished|ft/i.test(e.strStatus||''), statusText:e.strStatus||'', clock:'', period:0,
    home:{id:String(e.idHomeTeam||''),name:e.strHomeTeam||'—',short:'',abbr:'',logo:e.strHomeTeamBadge||'',score:e.intHomeScore!=null?Number(e.intHomeScore):null,winner:false,record:''},
    away:{id:String(e.idAwayTeam||''),name:e.strAwayTeam||'—',short:'',abbr:'',logo:e.strAwayTeamBadge||'',score:e.intAwayScore!=null?Number(e.intAwayScore):null,winner:false,record:''},
    venue:e.strVenue||'', broadcast:e.strTVStation||'' }));
}

/* Lista sem duplicados (todos os esportes): a ESPN devolve os mesmos
   jogos de tênis nos endpoints ATP e WTA (só muda o prefixo do id) e
   ligas/fontes diferentes podem repetir a mesma partida. Chave: id
   normalizado e, com nomes reais, confronto + horário exato. */
function dedupeMatches(matches){
  const ids=new Set(),confrontos=new Set(),out=[];
  for(const m of matches||[]){
    const id=String(m.id||'').replace(/^tenis-(atp|wta)-/,'tenis-');
    const nomes=[normNome(m.home&&m.home.name),normNome(m.away&&m.away.name)];
    const reais=nomes.every(n=>n&&n!=='tbd');
    const confronto=reais?nomes.slice().sort().join('|')+'|'+String(m.date||'').slice(0,16):'';
    if((id&&ids.has(id))||(confronto&&confrontos.has(confronto)))continue;
    if(id)ids.add(id);
    if(confronto)confrontos.add(confronto);
    out.push(m);
  }
  return out;
}
async function getMatches(sport, dateStr){
  const S=SPORTS[sport]; if(!S) throw new Error('esporte inválido');
  if(sport==='tenis') return { matches: dedupeMatches(await tenisMatches(dateStr)), updatedAt:Date.now() };
  if(!S.espn){ // handebol/vôlei: 365scores (lista real) + TheSportsDB de reserva
    const [m365,mtsdb]=await Promise.all([matches365(sport,dateStr).catch(()=>[]),
      tsdbMatches(sport,dateStr).catch(()=>[])]);
    const vistos=new Set(m365.map(m=>normNome(m.home.name)+'|'+normNome(m.away.name)));
    const extras=mtsdb.filter(m=>!vistos.has(normNome(m.home.name)+'|'+normNome(m.away.name)));
    return { matches: dedupeMatches(m365.concat(extras)), updatedAt:Date.now() };
  }
  const ymd=dateStr.replace(/-/g,'');
  const results=await Promise.allSettled(S.leagues.map(async ([league,name],i)=>{
    const j=await espn(sport,league,`scoreboard?dates=${ymd}&limit=100`, 1000);
    const ligaEspn=(j.leagues&&j.leagues[0])||{};
    const logo=logoDosLogos(ligaEspn.logos)
      ||await Promise.race([logoLiga(sport,league,name),new Promise(r=>setTimeout(()=>r(''),700))]);
    return (j.events||[]).map(ev=>matchOf(ev,sport,league,name,i,logo));
  }));
  let matches=[];
  for(const r of results) if(r.status==='fulfilled') matches=matches.concat(r.value);
  matches=dedupeMatches(matches);
  matches.sort((a,b)=>a.priority-b.priority ||
    (a.state==='in'?0:1)-(b.state==='in'?0:1) || new Date(a.date)-new Date(b.date));
  return { matches, updatedAt:Date.now() };
}


/* Estatística sempre em português (igual ao app de dentro): traduz pelo
   nome interno da ESPN; rótulo desconhecido passa por dicionário de texto. */
const STAT_PT={possessionPct:'Posse de bola (%)',totalShots:'Chutes',shotsOnTarget:'Chutes no gol',
wonCorners:'Escanteios',foulsCommitted:'Faltas',yellowCards:'Cartões amarelos',redCards:'Cartões vermelhos',
offsides:'Impedimentos',saves:'Defesas do goleiro',accuratePasses:'Passes certos',totalPasses:'Passes',
passPct:'Precisão de passe',shotPct:'Precisão dos chutes',penaltyKickGoals:'Gols de pênalti',
penaltyKickShots:'Pênaltis batidos',accurateCrosses:'Cruzamentos certos',totalCrosses:'Cruzamentos',
crossPct:'Precisão dos cruzamentos',accurateLongBalls:'Lançamentos certos',totalLongBalls:'Lançamentos',
longballPct:'Precisão dos lançamentos',blockedShots:'Chutes bloqueados',effectiveTackles:'Desarmes certos',
totalTackles:'Desarmes',tacklePct:'Precisão dos desarmes',interceptions:'Interceptações',
effectiveClearance:'Cortes certos',totalClearance:'Cortes',fieldGoalPct:'Aproveitamento de arremessos (%)',
threePointFieldGoalPct:'Bolas de 3 (%)',freeThrowPct:'Lances livres (%)',totalRebounds:'Rebotes',
assists:'Assistências',steals:'Roubos de bola',blocks:'Tocos',turnovers:'Erros (turnovers)',
offensiveRebounds:'Rebotes ofensivos',defensiveRebounds:'Rebotes defensivos',
'fieldGoalsMade-fieldGoalsAttempted':'Arremessos (certos-tentados)',
'threePointFieldGoalsMade-threePointFieldGoalsAttempted':'Bolas de 3 (certas-tentadas)',
'freeThrowsMade-freeThrowsAttempted':'Lances livres (certos-tentados)',pointsInPaint:'Pontos no garrafão',
fastBreakPoints:'Pontos de contra-ataque',turnoverPoints:'Pontos após erro do rival',largestLead:'Maior vantagem',
leadChanges:'Trocas de liderança',fouls:'Faltas',technicalFouls:'Faltas técnicas',teamTurnovers:'Erros do time',
totalTurnovers:'Erros totais',totalTechnicalFouls:'Faltas técnicas (total)',flagrantFouls:'Faltas flagrantes',
leadPercentage:'Tempo na liderança (%)',totalYards:'Jardas totais',passingYards:'Jardas de passe',
rushingYards:'Jardas corridas',firstDowns:'First downs',hits:'Rebatidas',errors:'Erros',homeRuns:'Home runs',
shotsTotal:'Chutes a gol',powerPlayGoals:'Gols em power play',faceoffsWon:'Faceoffs vencidos',
faceoffPercent:'Faceoffs vencidos (%)',powerPlayOpportunities:'Power plays',
powerPlayPct:'Aproveitamento no power play (%)',shortHandedGoals:'Gols em inferioridade',penalties:'Penalidades',
penaltyMinutes:'Minutos de penalidade',giveaways:'Perdas de puck',takeaways:'Roubos de puck',
possessionTime:'Tempo de posse',thirdDownEff:'Conversões de 3ª descida',fourthDownEff:'Conversões de 4ª descida',
totalDrives:'Campanhas ofensivas',yardsPerPlay:'Jardas por jogada',interceptionsThrown:'Interceptações sofridas',
sacks:'Sacks',fumblesLost:'Fumbles perdidos',penaltiesYards:'Jardas de penalidade',runs:'Corridas',
leftOnBase:'Jogadores deixados em base',strikeouts:'Strikeouts',walks:'Walks',doubles:'Duplas',triples:'Triplas',
rbis:'Corridas impulsionadas (RBI)',tries:'Tries',conversions:'Conversões',penaltyGoals:'Penais convertidos',
lineoutsWon:'Lineouts vencidos',scrumsWon:'Scrums vencidos',tackles:'Tackles',metres:'Metros ganhos',
defendersBeaten:'Defensores batidos',cleanBreaks:'Quebras limpas',totalGoals:'Gols',goalAssists:'Assistências',
ownGoals:'Gols contra',shotsFaced:'Chutes sofridos',foulsSuffered:'Faltas sofridas',shotsOffTarget:'Chutes para fora',
expectedGoals:'Gols esperados (xG)',touches:'Toques na bola',points:'Pontos',minutes:'Minutos',
fieldGoalsMade:'Arremessos certos',fieldGoalsAttempted:'Arremessos tentados',freeThrowsMade:'Lances livres certos',
threePointFieldGoalsMade:'Bolas de 3 certas',personalFouls:'Faltas pessoais',plusMinus:'Mais/menos (+/-)',
goals:'Gols',savePct:'Defesas (%)',shotsAgainst:'Chutes sofridos',goalsAgainst:'Gols sofridos',
completionPct:'Passes completos (%)',yardsPerAttempt:'Jardas por tentativa',quarterbackRating:'Rating do QB',
receptions:'Recepções',targets:'Alvos',rushingAttempts:'Corridas tentadas',passingAttempts:'Passes tentados',
completions:'Passes completos',aces:'Aces',doubleFaults:'Duplas faltas',firstServePct:'Primeiro saque (%)',
breakPointsWon:'Break points vencidos',winners:'Winners',unforcedErrors:'Erros não forçados',
totalPointsWon:'Pontos vencidos',accurateShots:'Chutes certos',aerialsWon:'Duelos aéreos vencidos',
battingAverage:'Média de rebatida',bigChanceCreated:'Grandes chances criadas',
bigChanceMissed:'Grandes chances perdidas',blockedShotsHockey:'Chutes bloqueados',
duelsWon:'Duelos vencidos',earnedRunAverage:'ERA',earnedRuns:'Corridas merecidas',
inningsPitched:'Entradas arremessadas',onBasePct:'Chegadas em base (%)',
penaltyKicksConceded:'Pênaltis cometidos',penaltyKicksWon:'Pênaltis sofridos',
pitchesThrown:'Arremessos',powerPlaySavePct:'Defesas em power play (%)',
sluggingPct:'Slugging (%)'};
const STAT_LABEL_PT={'corner kicks':'Escanteios','possession':'Posse de bola (%)','shots':'Chutes',
'on goal':'Chutes no gol','on target %':'Precisão dos chutes (%)','penalty goals':'Gols de pênalti',
'penalty kicks taken':'Pênaltis batidos','accurate passes':'Passes certos','passes':'Passes',
'pass completion %':'Precisão de passe (%)','accurate crosses':'Cruzamentos certos','crosses':'Cruzamentos',
'cross %':'Precisão dos cruzamentos (%)','long balls':'Lançamentos','accurate long balls':'Lançamentos certos',
'long balls %':'Precisão dos lançamentos (%)','blocked shots':'Chutes bloqueados',
'effective tackles':'Desarmes certos','tackles':'Desarmes','tackle %':'Precisão dos desarmes (%)',
'interceptions':'Interceptações','effective clearances':'Cortes certos','clearances':'Cortes',
'fouls':'Faltas','yellow cards':'Cartões amarelos','red cards':'Cartões vermelhos','offsides':'Impedimentos',
'saves':'Defesas do goleiro','rebounds':'Rebotes','assists':'Assistências','steals':'Roubos de bola',
'blocks':'Tocos','turnovers':'Erros (turnovers)','points':'Pontos'};
const STAT_ORDER=['possessionPct','totalShots','shotsOnTarget','blockedShots','wonCorners','offsides',
'foulsCommitted','yellowCards','redCards','saves','totalPasses','accuratePasses','passPct','accurateCrosses',
'totalCrosses','effectiveTackles','totalTackles','interceptions','effectiveClearance','totalClearance',
'fieldGoalsMade-fieldGoalsAttempted','fieldGoalPct','threePointFieldGoalPct','freeThrowPct','totalRebounds',
'assists','steals','blocks','turnovers','pointsInPaint','fastBreakPoints','shotsTotal','powerPlayGoals',
'faceoffPercent','penalties','totalYards','passingYards','rushingYards','firstDowns','runs','hits','errors','homeRuns'];
function statPt(x){
  const label=STAT_PT[x.name]||STAT_LABEL_PT[String(x.label||'').toLowerCase()]||x.label||x.name;
  let value=x.displayValue;
  /* Igual ao app de dentro: a ESPN manda algumas precisões como fração
     (0.83); na tela isso é 83, nunca 0,8%. */
  if(/Pct$/.test(x.name||'')){
    const n=Number(String(value).replace('%','').replace(',','.'));
    if(Number.isFinite(n)&&n<=1)value=String(Math.round(n*100));
  }else if(/Percent/.test(x.name||'')||/%/.test(label)){
    let n=parseFloat(String(value).replace('%','').replace(',','.'));
    if(!isNaN(n)){
      if(n<=1)n*=100;
      value=n.toLocaleString('pt-BR',{maximumFractionDigits:1})+'%';
    }
  }
  return {name:x.name,label,value};
}

/* ---------------- detalhe da partida ---------------- */
/* Posições POR ESPORTE: a mesma sigla muda de significado (G = goleiro no
   futebol, armador/guard no basquete; F = atacante no futebol, ala no
   basquete). Misturar gerava "GOLEIROS: Trae Young" na NBA. */
const POS_POR_ESPORTE={
 futebol:{pos:{G:'Goleiro',GK:'Goleiro',ZE:'Zagueiro',ZCD:'Zagueiro',ZCE:'Zagueiro',ZC:'Zagueiro',
   CD:'Zagueiro','CD-L':'Zagueiro','CD-R':'Zagueiro',CB:'Zagueiro',LCB:'Zagueiro',RCB:'Zagueiro',
   LB:'Lateral esquerdo',LE:'Lateral esquerdo',RB:'Lateral direito',LD:'Lateral direito',
   LWB:'Ala esquerdo',RWB:'Ala direito',WB:'Ala',D:'Defensor',DF:'Defensor',
   VOL:'Volante',DM:'Volante',CDM:'Volante',MC:'Meia central',MCE:'Meia central',MCD:'Meia central',
   CM:'Meia central','CM-L':'Meia central','CM-R':'Meia central',
   ME:'Meia esquerda',MD:'Meia direita',LM:'Meia esquerda',RM:'Meia direita',
   MA:'Meia-atacante',AM:'Meia-atacante','AM-L':'Meia-atacante','AM-R':'Meia-atacante',CAM:'Meia-atacante',
   M:'Meia',MF:'Meia',PE:'Ponta esquerda',PD:'Ponta direita',LW:'Ponta esquerda',RW:'Ponta direita',
   A:'Atacante',CA:'Centroavante',CF:'Centroavante','CF-L':'Atacante','CF-R':'Atacante',
   ACI:'Atacante',ACD:'Atacante',ATCE:'Atacante',ATCD:'Atacante',SA:'Segundo atacante',ST:'Centroavante',
   F:'Atacante',FW:'Atacante',SUB:'Reserva'},
  grupos:[['Goleiros',['G','GK']],
   ['Defensores',['ZE','ZCD','ZCE','ZC','CD','CD-L','CD-R','CB','LCB','RCB','LB','LE','RB','LD','LWB','RWB','WB','D','DF']],
   ['Meias',['VOL','DM','CDM','MC','MCE','MCD','CM','CM-L','CM-R','ME','MD','LM','RM','MA','AM','AM-L','AM-R','CAM','M','MF']],
   ['Atacantes',['PE','PD','LW','RW','A','CA','CF','CF-L','CF-R','ACI','ACD','ATCE','ATCD','SA','ST','F','FW']]]},
 basquete:{pos:{PG:'Armador',SG:'Ala-armador',SF:'Ala',PF:'Ala-pivô',C:'Pivô',G:'Armador/ala-armador',F:'Ala',
   A:'Ala','G-F':'Armador/ala','F-G':'Ala/armador','F-C':'Ala-pivô','C-F':'Pivô/ala'},
  grupos:[['Armadores',['PG','G','SG','G-F','F-G']],['Alas',['SF','F','A','PF','F-C']],['Pivôs',['C','C-F']]]},
 'futebol-americano':{pos:{QB:'Quarterback',RB:'Running back',FB:'Fullback',WR:'Wide receiver',
   TE:'Tight end',OL:'Linha ofensiva',OT:'Tackle ofensivo',OG:'Guard ofensivo',C:'Center',
   DL:'Linha defensiva',DE:'Defensive end',DT:'Defensive tackle',LB:'Linebacker',
   ILB:'Linebacker interno',OLB:'Linebacker externo',CB:'Cornerback',S:'Safety',SS:'Strong safety',
   FS:'Free safety',DB:'Defensive back',K:'Kicker',PK:'Kicker',P:'Punter',G:'Guard ofensivo',LS:'Long snapper'},
  grupos:[['Ataque',['QB','RB','FB','WR','TE','OL','OT','OG','G','C']],
   ['Defesa',['DL','DE','DT','LB','ILB','OLB','CB','S','SS','FS','DB']],
   ['Times especiais',['K','PK','P','LS']]]},
 hoquei:{pos:{G:'Goleiro',GK:'Goleiro',D:'Defensor',LD:'Defensor esquerdo',RD:'Defensor direito',
   C:'Centro',LW:'Ponta esquerda',RW:'Ponta direita',F:'Atacante',W:'Ponta'},
  grupos:[['Goleiros',['G','GK']],['Defensores',['D','LD','RD']],['Atacantes',['C','LW','RW','F','W']]]},
 beisebol:{pos:{P:'Arremessador',SP:'Arremessador titular',RP:'Arremessador reserva',CP:'Arremessador',
   C:'Receptor','1B':'Primeira base','2B':'Segunda base','3B':'Terceira base',SS:'Interbases',
   IF:'Campo interno',OF:'Campo externo',LF:'Campo esquerdo',CF:'Campo central',RF:'Campo direito',
   DH:'Rebatedor designado'},
  grupos:[['Arremessadores',['P','SP','RP','CP']],['Receptores',['C']],
   ['Campo interno',['1B','2B','3B','SS','IF']],['Campo externo',['OF','LF','CF','RF','DH']]]},
 handebol:{pos:{GK:'Goleiro',G:'Goleiro',LW:'Ponta esquerda',RW:'Ponta direita',
   LB:'Lateral esquerdo',RB:'Lateral direito',CB:'Central',PV:'Pivô',P:'Pivô'},
  grupos:[['Goleiros',['GK','G']],['Pontas',['LW','RW']],['Laterais e central',['LB','RB','CB']],['Pivôs',['PV','P']]]},
 rugby:{pos:{PR:'Pilar',P:'Pilar',HK:'Hooker',H:'Hooker',LK:'Segunda linha',L:'Segunda linha',
   FL:'Asa',PON:'Asa','N8':'Oitavo',SH:'Scrum-half',FH:'Abertura',CE:'Centro',C:'Centro',
   WG:'Ponta',W:'Ponta',FB:'Fullback',F:'Avançado',B:'Linha',R:'Reserva'},
  grupos:[['Avançados',['PR','P','HK','H','LK','L','FL','PON','N8','F']],
   ['Linha',['SH','FH','CE','C','WG','W','FB','B']]]},
 volei:{pos:{S:'Levantador',OP:'Oposto',O:'Oposto',OH:'Ponteiro',MB:'Central',L:'Líbero',LI:'Líbero'},
  grupos:[['Levantadores',['S']],['Opostos e ponteiros',['OP','O','OH']],['Centrais',['MB']],['Líberos',['L','LI']]]},
 tenis:{pos:{},grupos:[]},
};
function posPt(sport,c){const e=POS_POR_ESPORTE[sport];return (e&&e.pos[c])||traduzPosicao(sport,c);}
function grupoPos(sport,c){const e=POS_POR_ESPORTE[sport];if(!e)return '';
  for(const [rotulo,siglas] of e.grupos)if(siglas.includes(c))return rotulo;return '';}
function ordemGrupo(sport,grupo){const e=POS_POR_ESPORTE[sport];if(!e)return 99;
  const i=e.grupos.findIndex(g=>g[0]===grupo);return i<0?99:i;}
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
function traduzPosicao(sport,valor){
  const bruto=String(valor||'').trim();if(!bruto)return '';
  const esp=ESPORTE_ALIAS_POS[String(sport||'').toLowerCase()]||sport;
  const tabela=(typeof POS_POR_ESPORTE!=='undefined'&&POS_POR_ESPORTE[esp])||null;
  if(tabela&&tabela.pos[bruto])return tabela.pos[bruto]; // sigla conhecida do esporte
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
/* Nome da posição (PT do 365scores ou EN do TheSportsDB) -> código do esporte */
const COD_POR_NOME_POS={
  'Quarterback':'QB','Running back':'RB','Running Back':'RB','Wide receiver':'WR',
  'Tight end':'TE','Tight End':'TE','Defensive Tackle':'DT','Defensive tackle':'DT',
  'Defensive end':'DE','Linebacker':'LB','Cornerback':'CB','Safety':'S','Center':'C',basquete:{'Armador':'PG','Ala-armador':'SG','Ala':'SF','Ala-pivô':'PF','Pivô':'C',
  'Point Guard':'PG','Shooting Guard':'SG','Small Forward':'SF','Power Forward':'PF','Center':'C',
  'Guard':'G','Forward':'F'}};
function codigoPosNome(sport,nome){return (COD_POR_NOME_POS[sport]||{})[nome]||'';}
/* Posição real pelo TheSportsDB (reserva quando o 365 não tem o jogo) */
const posRealCache=new Map();
async function posicaoRealTSDB(sport,nome){
  const chave=sport+'|'+normNome(nome);
  if(posRealCache.has(chave))return posRealCache.get(chave);
  const trabalho=(async()=>{
    try{
      const j=await fetchJson(`https://www.thesportsdb.com/api/v1/json/123/searchplayers.php?p=${encodeURIComponent(nome)}`,7*24*3600*1000,3500);
      const alvo=normNome(nome);
      const p=(j.player||[]).find(x=>normNome(x.strPlayer)===alvo
        &&(sport!=='basquete'||/basketball/i.test(x.strSport||'')));
      if(p&&p.strPosition){
        const cod=codigoPosNome(sport,p.strPosition);
        if(cod)return {position:posPt(sport,cod),grupo:grupoPos(sport,cod),posCod:cod};
        const traduzida=traduzPosicao(sport,p.strPosition);
        if(traduzida&&traduzida!==p.strPosition)return {position:traduzida,grupo:'',posCod:''};
      }
    }catch(e){}
    return null;
  })();
  posRealCache.set(chave,trabalho);
  const r=await trabalho;
  posRealCache.set(chave,r);
  if(!r)setTimeout(()=>posRealCache.delete(chave),3600*1000);
  return r;
}
const EVENTO_PT={kickoff:'Início de jogo',goal:'Gol!',penaltyGoal:'Gol de pênalti!',ownGoal:'Gol contra!',
  yellowCard:'Cartão amarelo',redCard:'Cartão vermelho',substitution:'Substituição',
  cornerAwarded:'Escanteio',foul:'Falta',offside:'Impedimento',shotOnTarget:'Chute no gol',
  shotOffTarget:'Chute para fora',shotBlocked:'Chute bloqueado',save:'Defesa do goleiro',
  endRegularTime:'Fim de jogo',startSecondHalf:'Início do 2º tempo',halftime:'Intervalo',
  penaltyMissed:'Pênalti perdido',penaltySaved:'Pênalti defendido',var:'VAR'};
function minutoDe(clock){
  const m=String(clock||'').match(/(\d+)\s*'?(?:\+(\d+))?/);
  return m?Number(m[1])+(m[2]?Number(m[2])/100:0):0;
}
const TIPO_FA={'Pass Reception':'Passe completo','Pass Incompletion':'Passe incompleto',
  'Passing Touchdown':'Touchdown de passe!','Rushing Touchdown':'Touchdown correndo!',
  Rush:'Corrida','Field Goal Good':'Field goal!','Field Goal Missed':'Field goal perdido',
  Punt:'Punt',Kickoff:'Kickoff',Sack:'Sack!','Pass Interception Return':'Interceptação!',
  'Fumble Recovery (Own)':'Fumble recuperado','Fumble Recovery (Opponent)':'Fumble recuperado!',
  'Fumble Return Touchdown':'Touchdown de fumble!','Interception Return Touchdown':'Touchdown de interceptação!',
  Penalty:'Falta',Timeout:'Tempo técnico','End Period':'Fim do quarto','End of Game':'Fim de jogo',
  'Two-minute warning':'Aviso dos 2 minutos','Extra Point Good':'Ponto extra!',
  'Extra Point Missed':'Ponto extra perdido','Two Point Pass':'Conversão de 2 pontos',
  'Two Point Rush':'Conversão de 2 pontos',Safety:'Safety!','Blocked Punt':'Punt bloqueado',
  'Blocked Field Goal':'Field goal bloqueado','Kickoff Return (Offense)':'Retorno de kickoff',
  'Punt Return':'Retorno de punt'};
const TIPO_HOQUEI={'Goal':'Gol!','Shot':'Chute','Missed Shot':'Chute pra fora','Missed':'Chute pra fora',
  'Blocked Shot':'Chute bloqueado','Blocked':'Chute bloqueado','Face Off':'Faceoff','Hit':'Body check','Penalty':'Penalidade',
  'Stoppage':'Paralisação','Giveaway':'Perda de posse','Takeaway':'Roubo de puck',
  'Period Start':'Início do período','Period End':'Fim do período','Game End':'Fim de jogo',
  'Shootout Goal':'Gol no shootout','Shootout Miss':'Erro no shootout'};
/* Basquete na ESPN: type.text vem em inglês ("Driving Floating Jump
   Shot") e ia cru pra tela — interno mostra o lance em PT. O texto PT da
   ESPN diz se entrou ("anota") ou errou ("erra") e se foi de 3 pontos. */
function traduzTipoBasquete(tipo,texto,pontuou){
  const t=String(tipo||'').replace(/\s+/g,' ').trim();
  const txt=String(texto||'').toLowerCase();
  const errou=/\berra\b/.test(txt);
  if(/free throw/i.test(t)){
    const m=t.match(/(\d+)\s+of\s+(\d+)/i);
    return 'Lance livre'+(m?` ${m[1]} de ${m[2]}`:'')+(errou?' errado':'');}
  if(/timeout/i.test(t))return /official/i.test(t)?'Tempo oficial':'Tempo técnico';
  if(/offensive rebound/i.test(t))return 'Rebote ofensivo';
  if(/defensive rebound/i.test(t))return 'Rebote defensivo';
  if(/team rebound|rebound/i.test(t))return 'Rebote';
  if(/offensive foul/i.test(t))return 'Falta de ataque'; // + "turnover" = mesmo lance, dedupe junta
  if(/shooting foul/i.test(t))return 'Falta no arremesso';
  if(/technical foul/i.test(t))return 'Falta técnica';
  if(/flagrant/i.test(t))return 'Falta flagrante';
  if(/loose ball foul/i.test(t))return 'Falta na bola solta';
  if(/clear path/i.test(t))return 'Falta clara no contra-ataque';
  if(/away from play/i.test(t))return 'Falta sem bola';
  if(/personal foul|foul/i.test(t))return 'Falta';
  if(/bad pass/i.test(t))return 'Passe errado';
  if(/lost ball|turnover/i.test(t))return 'Perda de bola';
  if(/traveling|travelling/i.test(t))return 'Andou com a bola';
  if(/shot clock/i.test(t))return 'Violação dos 24 segundos';
  if(/3 second|three second|defensive 3/i.test(t))return 'Violação dos 3 segundos';
  if(/lane violation/i.test(t))return 'Violação do garrafão';
  if(/kicked ball/i.test(t))return 'Bola chutada';
  if(/jump ?ball/i.test(t))return 'Bola ao alto';
  if(/end (of )?(period|quarter)|fim do (período|quarto)/i.test(t))return 'Fim do quarto';
  if(/start (of )?(period|quarter)|início do (período|quarto)/i.test(t))return 'Início do quarto';
  if(/end (of )?game/i.test(t))return 'Fim de jogo';
  if(/alley oop/i.test(t))return errou?'Ponte aérea errada':'Ponte aérea';
  if(/dunk/i.test(t))return errou?'Enterrada errada':'Enterrada';
  if(/layup|finger roll/i.test(t))return errou?'Bandeja errada':'Bandeja';
  if(/hook/i.test(t))return errou?'Gancho errado':'Gancho';
  if(/tip shot|putback/i.test(t))return errou?'Tapinha errado':'Tapinha';
  if(/shot/i.test(t)){
    if(/3 pontos|três pontos/.test(txt))return pontuou?'Cesta de 3':'Arremesso de 3 errado';
    return errou?'Arremesso errado':'Cesta';}
  if(/block/i.test(t))return 'Toco';
  if(/steal/i.test(t))return 'Roubo de bola';
  if(/substitution/i.test(t))return 'Substituição';
  return t;
}
function playsOf(summary,base,sport){
  let raw=summary.plays||summary.scoringPlays||[];
  /* Futebol americano na ESPN não tem plays soltos: vem em drives
     (campanhas), cada uma com suas jogadas — sem isso era "sem lances". */
  if(!raw.length&&summary.drives){
    const vistos=new Set();raw=[];
    for(const d of [...(summary.drives.previous||[]),summary.drives.current].filter(Boolean))
      for(const p of d.plays||[]){
        if(vistos.has(p.id))continue;vistos.add(p.id);
        raw.push({...p,team:{id:String(((p.start||{}).team||{}).id||(d.team||{}).id||'')}});
      }
  }
  /* Elenco da partida p/ achar o jogador citado no commentary (minuto a
     minuto vem sem participants — sem isso o lance ficava só com ponto). */
  const elenco=[];
  for(const r of summary.rosters||[])for(const p of r.roster||[]){
    const a=p.athlete||{};if(a.displayName)elenco.push({name:a.displayName,id:String(a.id||''),
      teamId:String((r.team||{}).id||'')});}
  for(const t of (summary.boxscore||{}).players||[])for(const g of t.statistics||[])
    for(const a of g.athletes||[]){const at=a.athlete||{};
      if(at.displayName&&!elenco.some(e=>e.name===at.displayName))
        elenco.push({name:at.displayName,id:String(at.id||'')});}
  elenco.sort((a,b)=>b.name.length-a.name.length); // nome mais longo primeiro
  const jogadorNoTexto=texto=>{
    if(!texto)return null;
    /* o sujeito do lance é o PRIMEIRO nome citado ("Okafor finaliza...
       passe de Gudmundsson" — o chute é do Okafor) */
    let direto=null,melhor=Infinity;
    for(const e of elenco){const i=texto.indexOf(e.name);
      if(i>=0&&i<melhor){melhor=i;direto=e;}}
    if(direto)return direto;
    // sobrenome único no elenco (ex.: "Falta de Shaughnessy")
    const porSobrenome=elenco.filter(e=>{
      const s=e.name.split(/\s+/).slice(-1)[0];
      return s.length>3&&new RegExp('\\b'+s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\b').test(texto);});
    return porSobrenome.length===1?porSobrenome[0]:null;
  };
  const tipoNoTexto=texto=>{
    const t=(texto||'').toLowerCase();
    if(/^escanteio|escanteio,/.test(t))return 'Escanteio';
    if(/^substitui/.test(t))return 'Substituição';
    if(/cartão amarelo|cartao amarelo/.test(t))return 'Cartão amarelo';
    if(/cartão vermelho|cartao vermelho/.test(t))return 'Cartão vermelho';
    if(/^gol/.test(t))return 'Gol';
    if(/oportunidade perdida|pra fora|para fora|por cima|ao lado|passa perto|raspando/.test(t))return 'Chute pra fora';
    if(/defendid|espalma|defesa do goleiro/.test(t))return 'Chute no gol';
    if(/bloquead/.test(t))return 'Chute bloqueado';
    if(/finaliza|chute| cabeceio/.test(t))return 'Finalização';
    if(/defesa|defende|espalma/.test(t))return 'Defesa';
    if(/impedimento/.test(t))return 'Impedimento';
    if(/falta/.test(t))return 'Falta';
    if(/pênalti|penalti/.test(t))return 'Pênalti';
    if(/lesão|lesao|atendimento/.test(t))return 'Atendimento';
    if(/\bvar\b|revisão do var/.test(t))return 'VAR';
    /* fim/início pelo commentary casa com o keyEvent do mesmo minuto e o
       dedupe junta — sem isso vinha "Fim do segundo tempo, Leeds 3,
       Everton 1." E "Fim do Tempo Regulamentar" duplicados */
    if(/fim do (segundo|2º) tempo|fim de jogo|apita o fim/.test(t))return 'Fim de jogo';
    if(/fim do (primeiro|1º) tempo|intervalo/.test(t))return 'Intervalo';
    if(/começa o (segundo|2º) tempo|início do (segundo|2º) tempo/.test(t))return 'Início do 2º tempo';
    if(/começa o jogo|início do (primeiro|1º) tempo|bola rolando/.test(t))return 'Início de jogo';
    return '';
  };
  /* Futebol na ESPN não tem plays: tem keyEvents + commentary. Sem isso os
     lances ficavam vazios em jogo ao vivo com gol. */
  if(!raw.length&&(summary.keyEvents||summary.commentary)){
    const com=(summary.commentary||[]).filter(c=>c.text).map(c=>({
      id:'com-'+c.sequence,period:minutoDe(c.time&&c.time.displayValue)<=45.99?1:2,
      clock:c.time||{},text:c.text,type:{text:''}}));
    const evs=(summary.keyEvents||[]).map(p=>{
      const tipo=(p.type&&p.type.type)||'';
      const ath=(p.participants&&p.participants[0]&&p.participants[0].athlete)||{};
      const nome=ath.displayName||'';
      const rotulo=EVENTO_PT[tipo]||(p.type&&p.type.text)||'Lance';
      // descrição rica: commentary do mesmo minuto citando o jogador
      const relogio=p.clock&&p.clock.displayValue;
      const sobrenome=nome.split(/\s+/).slice(-1)[0];
      const desc=com.find(c=>(c.clock&&c.clock.displayValue)===relogio&&sobrenome&&c.text.includes(sobrenome));
      return {...p,period:(p.period&&p.period.number)||(minutoDe(relogio)<=45.99?1:2),
        text:desc?desc.text:(nome?nome:''),
        type:{text:rotulo},_descId:desc?desc.id:''};
    });
    const usados=new Set(evs.map(e=>e._descId).filter(Boolean));
    raw=evs.concat(com.filter(c=>!usados.has(c.id)));
  }
  const seen=new Set(); const out=[];
  raw=raw.slice().sort((a,b)=>
    (/sofre uma falta/i.test(a.text||'')?1:0)-(/sofre uma falta/i.test(b.text||'')?1:0));
  for(const p of raw){
    const text=(p.text||p.shortText||'').trim();
    const tipo=(p.type&&p.type.text)||'';
    if(!text&&!tipo) continue;
    const ath=(p.participants&&p.participants[0]&&p.participants[0].athlete)||{};
    const clock=(p.clock&&p.clock.displayValue)||'';
    /* Sem participants (commentary): jogador e tipo saem do próprio texto,
       pra foto do jogador aparecer no lance igual ao app de dentro. */
    const citado=ath.displayName?null:jogadorNoTexto(text);
    const player=ath.displayName||(citado?citado.name:'');
    const playerId=ath.id?String(ath.id):(citado?citado.id:'');
    let tipoFinal=tipo||tipoNoTexto(text);
    /* commentary de enchimento ("o quarto árbitro anunciou 3 minutos de
       acréscimo") não é lance — interno só mostra lance de verdade */
    if(sport==='futebol'&&!tipo&&!tipoFinal)continue;
    if(sport==='basquete')tipoFinal=traduzTipoBasquete(tipoFinal,text,!!p.scoringPlay);
    if(sport==='futebol-americano'&&TIPO_FA[tipoFinal])tipoFinal=TIPO_FA[tipoFinal];
    if(sport==='hoquei'&&TIPO_HOQUEI[tipoFinal])tipoFinal=TIPO_HOQUEI[tipoFinal];
    if(sport==='beisebol')tipoFinal={'Resultado da jogada':'Resultado da rebatida',
      'Start Batter/Pitcher':'Novo rebatedor','Batter Reached On Error - Batter To First':'Erro de campo',
      'Strikeout':'Strikeout','Single':'Simples','Double':'Dupla','Triple':'Tripla',
      'Duplo':'Dupla','Triplo':'Tripla','Hit By Pitch':'Atingido pelo arremesso',
      'Wild pitch':'Arremesso selvagem','Pop Out':'Eliminado por fly',
      'Batters Fielders Choice - Runner Out':'Escolha da defesa',
      'Home Run':'Home run!','Walk':'Walk','Field Out':'Eliminado em campo'}[tipoFinal]||tipoFinal;
    if(tipoFinal==='Gol!')tipoFinal='Gol';
    /* mesmo evento, dois rótulos (keyEvent × commentary): um só na tela */
    if(sport==='futebol'){
      if(/fim do tempo regulamentar|fim de jogo|fim do jogo/i.test(tipoFinal))tipoFinal='Fim de jogo';
      else if(/intervalo|fim do (primeiro|1º) tempo/i.test(tipoFinal))tipoFinal='Intervalo';
      else if(/início do (segundo|2º) tempo|começa o (segundo|2º) tempo/i.test(tipoFinal))tipoFinal='Início do 2º tempo';
      else if(/início de jogo|início do (primeiro|1º) tempo/i.test(tipoFinal))tipoFinal='Início de jogo';
    }
    if(tipoFinal==='Finalização'||tipoFinal==='Chute para fora')
      tipoFinal=tipoNoTexto(text)||'Finalização';
    /* time do lance: participants, "(Time)" no texto, "Escanteio, Time."
       ou o time do jogador citado — sem isso faltava o (LEE)/(EVE) */
    let teamId=p.team?String(p.team.id):'';
    if(!teamId&&base){
      for(const t of [base.home,base.away])
        if(text.includes('('+t.name+')')||new RegExp('^(escanteio|impedimento|falta),?\\s+'+t.name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'i').test(text))
          teamId=String(t.id);
      if(!teamId&&citado&&citado.teamId)teamId=citado.teamId;
    }
    /* Dedupe forte: mesmo minuto + mesmo tipo + mesmo jogador é o mesmo
       lance (a ESPN duplica "Jogo atrasado" um por time). */
    /* falta vem em dobro (quem cometeu + quem sofreu): um lance só */
    const key=clock+'|'+(tipoFinal||text.slice(0,40))+'|'
      +(tipoFinal==='Escanteio'?teamId:tipoFinal==='Falta'?'':player);
    if(seen.has(key)) continue; seen.add(key);
    out.push({ id:String(p.id||key), period:(p.period&&p.period.number)||p.period||0,
      clock:clock||(sport==='beisebol'&&((p.period&&p.period.number)||p.period)
        ?((p.period&&p.period.number)||p.period)+'ª entrada':''),
      text, type:tipoFinal, scoring:!!p.scoringPlay,
      homeScore:p.homeScore!=null?p.homeScore:null, awayScore:p.awayScore!=null?p.awayScore:null,
      teamId, player:tipoFinal==='Escanteio'?'':player,
      playerId,
      ...(()=>{const c=p.coordinate||{};
        if(typeof c.x!=='number'||Math.abs(c.x)>1000||Math.abs(c.y)>1000)return {x:null,y:null};
        if(sport==='hoquei')return {x:50+c.x/2,y:50-c.y/0.85}; // rink -100..100 / -42..42
        /* basquete ESPN: x=largura 0..50 pés, y=comprimento 0..94 —
           telinha é horizontal, então troca os eixos (antes a bola
           ficava grudada no topo, em cima do placar) */
        if(sport==='basquete')return (c.x>=0&&c.x<=50&&c.y>=0&&c.y<=94)
          ?{x:c.y/94*100,y:c.x/50*100}:{x:null,y:null};
        return {x:c.x,y:c.y};})(),
      yardLine:(p.end&&p.end.yardLine!=null)?p.end.yardLine:null,
      downTexto:(p.end&&p.end.downDistanceText)||'' });
  }
  /* Ordem cronológica real: futebol/rugby/handebol pelo minuto;
     basquete/FA pelo período + relógio restante (decresce); hóquei pelo
     período + relógio decorrido (cresce). A ordem crua da ESPN embaralha
     (ids fora de sequência) e o lance novo caía no meio da lista. */
  const segRelogio=c=>{const m=String(c||'').match(/(\d+):(\d{2})/);
    return m?Number(m[1])*60+Number(m[2]):null;};
  out.forEach((p,i)=>p._ord=i);
  if(['basquete','futebol-americano'].includes(sport))
    out.sort((a,b)=>(a.period-b.period)
      ||((segRelogio(b.clock)??-1)-(segRelogio(a.clock)??-1))||(a._ord-b._ord));
  else if(sport==='hoquei')
    out.sort((a,b)=>(a.period-b.period)
      ||((segRelogio(a.clock)??0)-(segRelogio(b.clock)??0))||(a._ord-b._ord));
  else if(!['beisebol','tenis','volei'].includes(sport))
    out.sort((a,b)=>(minutoDe(a.clock)-minutoDe(b.clock))||(a._ord-b._ord));
  let gh=0,ga=0,ph=null,pa=null;
  const homeId=String((((summary.header||{}).competitions||[])[0]||{}).competitors?.find(c=>c.homeAway==='home')?.team?.id||'');
  for(const p of out){
    delete p._ord;
    /* ponto marcado pelo placar corrido: drives/scoringPlays do FA vêm
       sem scoringPlay — touchdown/field goal ficavam sem destaque e
       fora do filtro "Só pontos" */
    if(p.homeScore!=null&&p.awayScore!=null){
      if(ph!=null&&(p.homeScore>ph||p.awayScore>pa))p.scoring=true;
      else if(ph==null&&(p.homeScore+p.awayScore>0)
        &&/touchdown|field goal!|ponto extra!|conversão|safety!|home run|^gol|cesta|bandeja|enterrada|gancho|tapinha|ponte aérea/i.test(p.type)
        &&!/errad|perdid/i.test(p.type))p.scoring=true;
      ph=p.homeScore;pa=p.awayScore;
    }
    if(p.scoring&&p.homeScore==null){
      if(p.teamId&&p.teamId===homeId)gh++;else if(p.teamId)ga++;
      p.homeScore=gh;p.awayScore=ga;ph=gh;pa=ga;
    }else if(p.scoring){gh=p.homeScore;ga=p.awayScore;}
  }
  return out.reverse(); // mais recente primeiro
}
/* Detalhes que a ESPN não publica e o app de dentro mostra: árbitro,
   capacidade do estádio e desfalques (365scores PT) + clima no local/hora
   do jogo (Open-Meteo). Tudo com cache e teto — a partida atualiza a cada
   segundo e nada disso pode segurar a tela. */
function mesmoTime365(nome365,nomeEspn){
  const a=normNome(nome365),b=normNome(nomeEspn);
  if(!a||!b)return false;
  if(a===b||a.includes(b)||b.includes(a))return true;
  const fortes=s=>s.split(' ').filter(w=>w.length>=4&&!['united','city','real','club','atletico'].includes(w));
  const fa=fortes(a),fb=fortes(b);
  /* "Wolves" x "Wolverhampton": apelido casa pelo prefixo comum */
  return fa.some(w=>fb.some(v=>v===w||v.startsWith(w.slice(0,4))&&w.startsWith(v.slice(0,4))));
}
async function detalhes365(sport,base){
  const vazio={officials:[],capacity:null,venue:'',injuries:[],tv:[],shots:[],plays:[],stages:[],lineups:[]};
  if(!SPORT365[sport])return vazio;
  const dia=String(base.date).slice(0,10).split('-').reverse().join('/');
  const q='appTypeId=5&langId=31&timezoneName=America/Boa_Vista';
  const lista=await fetchJson(
    `https://webws.365scores.com/web/games/?${q}&sports=${SPORT365[sport]}&startDate=${dia}&endDate=${dia}`,
    10*60*1000,3500).catch(()=>({games:[]}));
  const g=(lista.games||[]).find(x=>
    mesmoTime365((x.homeCompetitor||{}).name,base.home.name)
    &&mesmoTime365((x.awayCompetitor||{}).name,base.away.name));
  if(!g)return vazio;
  const d=await fetchJson(`https://webws.365scores.com/web/game/?${q}&gameId=${g.id}`,
    base.state==='in'?5*60*1000:30*60*1000,3500).catch(()=>({}));
  const jogo=d.game||{};
  const membros=new Map((jogo.members||[]).map(m=>[String(m.id),m]));
  const injuries=[];
  for(const [lado,time] of [['homeCompetitor',base.home],['awayCompetitor',base.away]]){
    const comp=jogo[lado]||{};
    const lista2=((comp.lineups||{}).members||[]).filter(m=>m.status===3)
      .map(m=>{
        const atleta=membros.get(String(m.id))||{};
        const lesao=m.injury||{};
        return {player:atleta.name||'',position:traduzPosicao(sport,(m.position||{}).name||''),
          status:lesao.reason||'Desfalque',detail:lesao.reason||'',
          retorno:lesao.expectedReturn||''};
      }).filter(i=>i.player);
    if(lista2.length)injuries.push({team:time.name,logo:time.logo,list:lista2});
  }
  const shots=(((jogo.chartEvents||{}).events)||[]).map(e=>{
    const casa=e.competitorNum===1;
    const x=casa?Number(e.side):100-Number(e.side);
    const y=Number(e.line);
    if(isNaN(x)||isNaN(y))return null;
    const atleta=membros.get(String(e.playerId))||{};
    return {min:parseInt(e.time)||0,team:casa?'home':'away',
      x:Math.max(3,Math.min(97,x)),y:Math.max(5,Math.min(95,y)),
      gol:((e.outcome||{}).name||'')==='Gol',player:atleta.name||''};
  }).filter(Boolean);
  /* Escalação do 365: posição exata em PT (Armador/Ala-armador/Ala/
     Ala-pivô/Pivô no basquete) e status titular(1)/reserva(2)/fora(3).
     A ESPN manda só G/F/C genérico no basquete — Bilal Coulibaly, ala,
     aparecia como "Armador". */
  const normPos365=n=>traduzPosicao(sport,n);
  const lineups=[];
  for(const [lado,time] of [['homeCompetitor',base.home],['awayCompetitor',base.away]]){
    const comp=jogo[lado]||{};
    const lista=((comp.lineups||{}).members||[]).filter(m=>m.status!==4).map(m=>{
      const atleta=membros.get(String(m.id))||{};
      return {name:atleta.name||'',team:time.name,
        position:normPos365((m.formation||{}).name||(m.position||{}).name||''),
        starter:m.status===1,bench:m.status===2,jersey:m.jerseyNumber||''};
    }).filter(p=>p.name);
    if(lista.length)lineups.push({team:time.name,players:lista});
  }
  return {
    lineups,
    plays:plays365(jogo,base),
    stages:(jogo.stages||[]).filter(st=>st.homeCompetitorScore>=0)
      .map(st=>({nome:st.name,home:st.homeCompetitorScore,away:st.awayCompetitorScore})),
    shots,
    officials:(jogo.officials||[]).map(o=>o.name).filter(Boolean),
    capacity:(jogo.venue&&jogo.venue.capacity)||null,
    venue:(jogo.venue&&jogo.venue.name)||'',
    attendance:jogo.attendance||null,
    injuries,
    tv:(jogo.tvNetworks||[]).map(tv=>tv.name||tv.networkName).filter(Boolean)
      .map(nome=>({nome,rotulo:''})),
  };
}
const CLIMA_PT={0:'Céu limpo',1:'Predominantemente limpo',2:'Parcialmente nublado',3:'Nublado',
  45:'Neblina',48:'Neblina',51:'Garoa leve',53:'Garoa',55:'Garoa forte',56:'Garoa gelada',57:'Garoa gelada',
  61:'Chuva leve',63:'Chuva',65:'Chuva forte',66:'Chuva gelada',67:'Chuva gelada',
  71:'Neve leve',73:'Neve',75:'Neve forte',77:'Neve',80:'Pancadas de chuva',81:'Pancadas de chuva',
  82:'Pancadas fortes',85:'Pancadas de neve',86:'Pancadas de neve',95:'Trovoada',96:'Trovoada com granizo',99:'Trovoada com granizo'};
async function climaDaPartida(sport,cidade,pais,dataISO){
  if(!['futebol','rugby','beisebol','tenis','futebol-americano'].includes(sport))return '';
  if(!cidade||!dataISO)return '';
  const quando=new Date(dataISO);
  const dias=(quando-Date.now())/864e5;
  if(isNaN(quando.getTime())||dias>15||dias<-3)return '';
  const geo=await fetchJson(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cidade)}&count=5&language=pt`,
    30*24*3600*1000,3500).catch(()=>({}));
  const lugar=(geo.results||[]).find(r=>!pais||normNome(r.country)===normNome(pais)
    ||normNome(r.admin1||'')===normNome(pais))||(geo.results||[])[0];
  if(!lugar)return '';
  const dia=String(dataISO).slice(0,10);
  const prev=await fetchJson(
    `https://api.open-meteo.com/v1/forecast?latitude=${lugar.latitude}&longitude=${lugar.longitude}`+
    `&hourly=temperature_2m,precipitation_probability,weather_code,wind_speed_10m&timezone=UTC`+
    `&start_date=${dia}&end_date=${dia}`,3600*1000,3500).catch(()=>({}));
  const h=prev.hourly||{};const horas=h.time||[];
  if(!horas.length)return '';
  let idx=0,menor=Infinity;
  horas.forEach((t,i)=>{const dif=Math.abs(new Date(t+'Z').getTime()-quando.getTime());
    if(dif<menor){menor=dif;idx=i;}});
  const temp=h.temperature_2m&&h.temperature_2m[idx];
  if(temp==null)return '';
  const partes=[CLIMA_PT[h.weather_code&&h.weather_code[idx]]||'',
    Math.round(temp)+'°C'];
  const chuva=h.precipitation_probability&&h.precipitation_probability[idx];
  if(chuva!=null)partes.push('chuva '+Math.round(chuva)+'%');
  const vento=h.wind_speed_10m&&h.wind_speed_10m[idx];
  if(vento!=null)partes.push('vento '+Math.round(vento)+' km/h');
  return partes.filter(Boolean).join(' · ');
}
/* ============ cobertura por esporte (pedido 01/01: nenhum esporte sem
   cobertura — vasculhar ESPN, 365scores, TheSportsDB e APIs públicas
   oficiais de sites/apps semelhantes, sempre atualizado) ============ */
const Q365='appTypeId=5&langId=31&timezoneName=America/Boa_Vista';
const fmt365=d=>`${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()}`;
function estado365(g){
  const t=(g.statusText||'')+' '+(g.shortStatusText||'');
  if(/fim|encerrad|final/i.test(t))return 'post';
  if(g.gameTime>0||/intervalo|ao vivo|set|tempo|quarto|período|periodo/i.test(t))return 'in';
  return (g.homeCompetitor&&g.homeCompetitor.score>=0&&g.awayCompetitor&&g.awayCompetitor.score>=0
    &&new Date(g.startTime)<new Date())?'in':'pre';
}
function match365(sport,g,compLogo){
  const h=g.homeCompetitor||{},a=g.awayCompetitor||{};
  const estado=estado365(g);
  const logo=c=>c.imageVersion?`https://imagecache.365scores.com/image/upload/f_png,w_96,h_96,c_limit,q_auto:eco,dpr_2,d_Competitors:default1.png/v${c.imageVersion}/Competitors/${c.id}`:'';
  const abbr=n=>(n||'').split(/\s+/).filter(w=>w.length>2).slice(0,2).map(w=>w[0]).join('').toUpperCase()
    ||(n||'').slice(0,3).toUpperCase();
  return { id:'365-'+g.id, sport, league:g.competitionDisplayName||SPORTS[sport].label,
    leagueName:g.competitionDisplayName||SPORTS[sport].label, leagueLogo:compLogo||'',
    priority:/superliga|mundial|champions|liga nacional|brasileir/i.test(g.competitionDisplayName||'')?0:5,
    date:g.startTime, name:(h.name||'')+' x '+(a.name||''), shortName:'',
    state:estado, completed:estado==='post',
    statusText:g.statusText||g.shortStatusText||'', clock:g.gameTimeDisplay||'',
    period:(()=>{const t=(g.statusText||'')+' '+(g.shortStatusText||'');
      const m=t.match(/(\d+)\s*º\s*(set|tempo|quarto|período)/i)||t.match(/\bS(\d)\b/);
      if(m)return Number(m[1]);
      if((sport==='handebol'||sport==='rugby')&&g.gameTime>0)return g.gameTime<=30?1:2;
      return 0;})(),
    home:{id:String(h.id||''),name:h.name||'—',short:'',abbr:abbr(h.name),logo:logo(h),
      score:estado==='pre'||h.score<0?null:h.score,winner:!!h.isWinner,record:''},
    away:{id:String(a.id||''),name:a.name||'—',short:'',abbr:abbr(a.name),logo:logo(a),
      score:estado==='pre'||a.score<0?null:a.score,winner:!!a.isWinner,record:''},
    venue:(g.venue&&g.venue.name)||'', broadcast:'' };
}
async function matches365(sport,dateStr){
  const dia=new Date(dateStr+'T12:00:00Z');
  const j=await fetchJson(`https://webws.365scores.com/web/games/?${Q365}&sports=${SPORT365[sport]}`+
    `&startDate=${fmt365(dia)}&endDate=${fmt365(dia)}`,30000,6000);
  const compLogos={};
  for(const c of j.competitions||[])if(c.id&&c.imageVersion)
    compLogos[c.id]=`https://imagecache.365scores.com/image/upload/f_png,w_96,h_96,c_limit,q_auto:eco,dpr_2,d_Competitions:default1.png/v${c.imageVersion}/Competitions/${c.id}`;
  return (j.games||[]).map(g=>match365(sport,g,compLogos[g.competitionId]))
    .sort((x,y)=>x.priority-y.priority||(x.state==='in'?0:1)-(y.state==='in'?0:1)
      ||new Date(x.date)-new Date(y.date));
}
/* Lances do 365scores (events): gol/ponto/cartão/substituição/set etc. */
function plays365(jogo,base){
  const membros=new Map((jogo.members||[]).map(m=>[String(m.id),m]));
  const homeId=String((jogo.homeCompetitor||{}).id||'');
  let gh=0,ga=0;
  const evs=(jogo.events||[]).slice().sort((x,y)=>(x.order||0)-(y.order||0));
  const out=evs.map((e,i)=>{
    const casa=String(e.competitorId)===homeId;
    const tipo=((e.eventType||{}).name)||'Lance';
    const atleta=membros.get(String(e.playerId))||{};
    const pontua=/gol|ponto|try|try|convers|penalidade|field goal|touchdown|home run|corrida/i.test(tipo);
    if(pontua){if(casa)gh++;else ga++;}
    return { id:'365ev-'+i+'-'+(e.gameTime||''),
      period:(()=>{const t=Number(e.gameTime)||0;
        if(base.sport==='volei'||base.sport==='tenis')
          return (e.stageId>=92&&e.stageId<=96)?e.stageId-91:1;
        const metade={futebol:45,handebol:30,rugby:40}[base.sport];
        if(metade)return t<=metade?1:2;
        return e.stageId===7||e.stageId===102?1:2;})(),
      clock:e.gameTimeDisplay||(e.gameTime!=null?e.gameTime+"'":''), text:atleta.name||'',
      type:tipo, scoring:pontua, homeScore:pontua?gh:null, awayScore:pontua?ga:null,
      teamId:casa?String(base.home.id):String(base.away.id),
      player:atleta.name||'', playerId:'', x:null, y:null };
  });
  return out.reverse();
}
/* Tênis: a ESPN agrupa por torneio; cada partida individual vira um jogo */
async function tenisMatches(dateStr){
  const ymd=dateStr.replace(/-/g,'');
  const partes=await Promise.allSettled(['atp','wta'].map(lg=>
    espn('tenis',lg,`scoreboard?dates=${ymd}&limit=100`,30000,6000)));
  const out=[];
  const logosLiga={atp:await logoLiga('tenis','atp','ATP').catch(()=>''),wta:await logoLiga('tenis','wta','WTA').catch(()=>'' )};
  partes.forEach((parte,li)=>{
    if(parte.status!=='fulfilled')return;
    const league=li===0?'atp':'wta';
    for(const ev of parte.value.events||[])
      for(const grp of ev.groupings||[])
        for(const comp of grp.competitions||[]){
          const cs=comp.competitors||[];if(cs.length<2)continue;
          const lado=c=>{const at=c.athlete||{};
            const sets=(c.linescores||[]).map(x=>x.value);
            return {id:String(c.id||''),name:at.displayName||'—',short:at.shortName||'',
              abbr:(at.displayName||'').split(/\s+/).slice(-1)[0].slice(0,3).toUpperCase(),
              logo:(at.flag||{}).href||'',
              score:sets.filter(v=>v!=null).length?sets.reduce((s2,v)=>s2+(v||0),0):null,
              sets,winner:!!c.winner,record:''};};
          const home=lado(cs.find(c=>c.homeAway==='home')||cs[0]);
          const away=lado(cs.find(c=>c.homeAway==='away')||cs[1]);
          const st=(comp.status||{}).type||{};
          out.push({id:'tenis-'+league+'-'+comp.id,sport:'tenis',league,
            leagueName:ev.name||league.toUpperCase(),leagueLogo:logosLiga[league]||'',priority:0,
            date:comp.date||ev.date,name:home.name+' x '+away.name,shortName:'',
            state:st.state||'pre',completed:!!st.completed,
            statusText:st.shortDetail||st.description||'',clock:'',period:(comp.status||{}).period||0,
            home,away,venue:(comp.venue&&comp.venue.fullName)||'',
            court:(comp.venue&&comp.venue.court)||'',
            agrupamento:(grp.grouping||{}).displayName||'',broadcast:''});
        }
  });
  return dedupeMatches(out).sort((x,y)=>(x.state==='in'?0:1)-(y.state==='in'?0:1)||new Date(x.date)-new Date(y.date)).slice(0,160);
}
/* Beisebol: play-by-play oficial da MLB (statsapi pública) quando a ESPN
   não traz plays — entrada, contagem, bases, descrição de cada rebatida */
const EVENTO_MLB={strikeout:'Strikeout',single:'Simples',double:'Dupla',triple:'Tripla',
  home_run:'Home run!',walk:'Walk (base por bolas)',hit_by_pitch:'Atingido pelo arremesso',
  field_out:'Eliminado em campo',force_out:'Force out',grounded_into_double_play:'Double play',
  double_play:'Double play',triple_play:'Triple play',sac_fly:'Sacrifice fly',
  sac_bunt:'Sacrifice bunt',field_error:'Erro de campo',stolen_base:'Base roubada',
  caught_stealing:'Pego roubando base',wild_pitch:'Wild pitch',passed_ball:'Passed ball',
  balk:'Balk',intent_walk:'Walk intencional',runner_double_play:'Double play'};
async function playsMlb(base){
  const diaBase=new Date(String(base.date).slice(0,10)+'T12:00:00Z');
  let jogos=[];
  for(const delta of [0,-1,1]){
    const dia=new Date(diaBase.getTime()+delta*864e5).toISOString().slice(0,10);
    const sched=await fetchJson(`https://statsapi.mlb.com/api/v1/schedule?sportId=1&date=${dia}`,3600*1000,5000).catch(()=>null);
    jogos=((sched&&sched.dates&&sched.dates[0]&&sched.dates[0].games)||[]);
    if(jogos.some(x=>mesmoTime365(x.teams.home.team.name,base.home.name)))break;
  }
  const g=jogos.find(x=>mesmoTime365(x.teams.home.team.name,base.home.name)
    &&mesmoTime365(x.teams.away.team.name,base.away.name));
  if(!g)return null;
  const feed=await fetchJson(`https://statsapi.mlb.com/api/v1.1/game/${g.gamePk}/feed/live`,
    base.state==='in'?4000:3600*1000,6000).catch(()=>null);
  const all=(feed&&feed.liveData&&feed.liveData.plays&&feed.liveData.plays.allPlays)||[];
  if(!all.length)return null;
  const plays=all.filter(p=>p.result&&p.result.description).map(p=>({
    id:'mlb-'+p.about.atBatIndex, period:p.about.inning,
    clock:p.about.inning+'ª '+(p.about.isTopInning?'alta':'baixa'),
    text:p.result.description, type:EVENTO_MLB[p.result.eventType]||p.result.event||'Lance',
    scoring:!!p.about.isScoringPlay, homeScore:p.result.homeScore, awayScore:p.result.awayScore,
    teamId:p.about.isTopInning?String(base.away.id):String(base.home.id),
    player:(p.matchup&&p.matchup.batter&&p.matchup.batter.fullName)||'', playerId:'',
    x:null,y:null, outs:p.count&&p.count.outs }));
  const ls=(feed.liveData&&feed.liveData.linescore)||{};
  const off=(ls.offense||{});
  return { plays:plays.reverse(),
    situacao:{entrada:ls.currentInning||0, metade:ls.isTopInning?'alta':'baixa',
      bolas:ls.balls,strikes:ls.strikes,outs:ls.outs,
      bases:{primeira:!!off.first,segunda:!!off.second,terceira:!!off.third},
      rebatedor:(off.batter||{}).fullName||'', arremessador:(off.pitcher||{}).fullName||''} };
}
/* Futebol americano: situação (down/distância/posse) e campanha atual */
function situacaoFA(summary,base){
  const drives=summary.drives||{};
  const atual=drives.current||(drives.previous||[]).slice(-1)[0];
  if(!atual)return null;
  const plays=atual.plays||[];
  const ultimo=plays[plays.length-1]||{};
  const fim=ultimo.end||ultimo.start||{};
  const posseId=String((atual.team||{}).id||'');
  const corridas=plays.filter(p=>/rush/i.test((p.type||{}).text||'')).length;
  const passes=plays.filter(p=>/pass|sack/i.test((p.type||{}).text||'')).length;
  return { posseId, posseAbbr:(atual.team||{}).abbreviation||'',
    down:fim.down||null, distancia:fim.distance!=null?fim.distance:null,
    jardasProGol:fim.yardsToEndzone!=null?fim.yardsToEndzone:null,
    yardLine:fim.yardLine!=null?fim.yardLine:null,
    textoPosse:fim.possessionText||'', textoDown:fim.downDistanceText||'',
    campanha:{descricao:atual.description||'', resultado:atual.result||'',
      inicioYardLine:atual.start&&atual.start.yardLine!=null?atual.start.yardLine:null,
      inicioTexto:(atual.start&&atual.start.text)||'',
      jogadas:plays.length, corridas, passes,
      jardas:plays.reduce((s2,p)=>s2+(p.statYardage||0),0)} };
}

/* ===== nada em branco (pedido 02/01): lances, destaques e estatísticas
   preenchidos em partida passada, ao vivo ou prevista, buscando em todo
   canto — Sofascore (estatísticas + ponto a ponto do tênis) e, onde não
   houver lance a lance, montado com o que existe (sets/parciais, placar,
   forma recente, contexto), sem inventar dado. ===== */
const STAT_SOFA_PT={aces:'Aces',doubleFaults:'Duplas faltas',
  firstServeAccuracy:'Primeiro saque',secondServeAccuracy:'Segundo saque',
  firstServePointsAccuracy:'Pontos no 1º saque',secondServePointsAccuracy:'Pontos no 2º saque',
  serviceGamesTotal:'Games de saque',breakPointsSaved:'Break points salvos',
  breakPointsConverted:'Break points convertidos',pointsTotal:'Pontos totais',
  servicePointsScored:'Pontos de saque vencidos',receiverPointsScored:'Pontos de devolução vencidos',
  maxPointsInRow:'Maior sequência de pontos',maxGamesInRow:'Maior sequência de games',
  points:'Pontos',blocks:'Bloqueios',errors:'Erros',attackPoints:'Pontos de ataque',
  servePoints:'Pontos de saque',reception:'Recepção',digs:'Defesas',sets:'Levantamentos',
  goals:'Gols',shots:'Chutes',saves:'Defesas do goleiro',assists:'Assistências',
  turnovers:'Perdas de bola',steals:'Roubos de bola',fouls:'Faltas',
  twoPointers:'Bolas de 2',threePointers:'Bolas de 3',freeThrows:'Lances livres'};
async function eventoSofascore(sport,base){
  if(!['tenis','handebol','volei'].includes(sport))return null;
  const UA_DESKTOP={'User-Agent':'Mozilla/5.0'};
  const tokens=n=>normNome(nomeLimpoBusca(n)).split(' ').filter(w=>w.length>=4);
  const tokCasa=tokens(base.home.name),tokFora=tokens(base.away.name);
  const casaCom=n=>tokCasa.some(w=>normNome(n).includes(w));
  const foraCom=n=>tokFora.some(w=>normNome(n).includes(w));
  for(const e of (await timesSofascore(sport,base.home.name)).slice(0,3)){
    const [ult,prox]=await Promise.all(['last','next'].map(dir=>fetchJson(
      `https://www.sofascore.com/api/v1/team/${e.id}/events/${dir}/0`,
      base.state==='in'?30000:10*60*1000,4500,UA_DESKTOP).catch(()=>({events:[]})))); 
    const evs=[...(ult.events||[]),...(prox.events||[])];
    const alvo=evs.filter(ev=>{
      const hn=(ev.homeTeam||{}).name||'',an=(ev.awayTeam||{}).name||'';
      const direto=casaCom(hn)&&foraCom(an),invertido=casaCom(an)&&foraCom(hn);
      if(!direto&&!invertido)return false;
      const dif=Math.abs(ev.startTimestamp*1000-new Date(base.date).getTime());
      if(dif<4*864e5)return true;
      /* data divergente entre fontes: placar dos sets idêntico confirma */
      const setsBase=(base.home.sets||[]).filter(v=>v!=null);
      if(setsBase.length){
        const hs=ev.homeScore||{},as=ev.awayScore||{};
        const periodos=[1,2,3,4,5].map(i=>[hs['period'+i],as['period'+i]])
          .filter(x=>x[0]!=null&&x[1]!=null);
        if(periodos.length===setsBase.length)
          return periodos.every((x,i)=>direto
            ?x[0]===setsBase[i]&&x[1]===(base.away.sets||[])[i]
            :x[1]===setsBase[i]&&x[0]===(base.away.sets||[])[i]);
      }
      return false;
    }).sort((a,b)=>Math.abs(a.startTimestamp*1000-new Date(base.date).getTime())
      -Math.abs(b.startTimestamp*1000-new Date(base.date).getTime()))[0];
    if(alvo)return {ev:alvo,invertido:casaCom((alvo.awayTeam||{}).name||'')};
  }
  return null;
}
async function dadosSofascore(sport,base){
  const achado=await eventoSofascore(sport,base).catch(()=>null);
  if(!achado)return null;
  const {ev,invertido}=achado;
  const UA_DESKTOP={'User-Agent':'Mozilla/5.0'};
  const ttl=base.state==='in'?30000:3600*1000;
  const [st,pbp]=await Promise.all([
    fetchJson(`https://www.sofascore.com/api/v1/event/${ev.id}/statistics`,ttl,4500,UA_DESKTOP).catch(()=>null),
    sport==='tenis'?fetchJson(`https://www.sofascore.com/api/v1/event/${ev.id}/point-by-point`,ttl,4500,UA_DESKTOP).catch(()=>null):null]);
  let stats=[];
  const tudo=((st&&st.statistics)||[]).find(x=>x.period==='ALL')||((st&&st.statistics)||[])[0];
  if(tudo){
    const itens=[];
    for(const g of tudo.groups||[])for(const it of g.statisticsItems||[]){
      const pct=v=>{const m=String(v).match(/\((\d+)%\)/);return m?m[1]+'%':String(v);};
      const casa=pct(invertido?it.away:it.home),fora=pct(invertido?it.home:it.away);
      if(casa==null||fora==null||casa==='null'||fora==='null')continue;
      itens.push({label:STAT_SOFA_PT[it.key]||it.name,casa,fora});
    }
    if(itens.length)stats=[
      {teamId:String(base.home.id),stats:itens.map(i=>({label:i.label,value:i.casa}))},
      {teamId:String(base.away.id),stats:itens.map(i=>({label:i.label,value:i.fora}))}];
  }
  let plays=[];
  if(pbp&&pbp.pointByPoint){
    /* ponto a ponto -> um lance por game: quem venceu e o placar do set */
    for(const set of pbp.pointByPoint){
      let gh=0,ga=0;
      const games=(set.games||[]).slice().sort((a,b)=>a.game-b.game);
      for(const game of games){
        const sc=game.score||{};
        const venceuCasa=invertido?sc.scoring===2:sc.scoring===1;
        const casaGames=invertido?sc.awayScore:sc.homeScore;
        const foraGames=invertido?sc.homeScore:sc.awayScore;
        if(casaGames==null||foraGames==null)continue;
        const setsAntesH=plays.filter(x=>x._setWin==='home').length;
        plays.push({id:`sofa-s${set.set}g${game.game}`,period:set.set,
          clock:casaGames+'×'+foraGames,
          text:`${venceuCasa?base.home.name:base.away.name} vence o game ${game.game} do ${set.set}º set (${casaGames}×${foraGames})`,
          type:'Game',scoring:true,homeScore:null,awayScore:null,
          teamId:venceuCasa?String(base.home.id):String(base.away.id),
          player:venceuCasa?base.home.name:base.away.name,playerId:'',x:null,y:null});
      }
      /* fecha o set com o placar final dele */
      const ultimo=games[games.length-1];
      if(ultimo&&ultimo.score){
        const ch=invertido?ultimo.score.awayScore:ultimo.score.homeScore;
        const ca=invertido?ultimo.score.homeScore:ultimo.score.awayScore;
        if(ch!=null&&ca!=null&&(ch>=6||ca>=6)&&Math.abs(ch-ca)>=1)
          plays.push({id:`sofa-set${set.set}`,period:set.set,clock:ch+'×'+ca,
            text:`${base.home.name} ${ch} × ${ca} ${base.away.name}`,
            type:(achada.state==='in'&&i===sets.filter(x=>x.home!=null).length-1)?'Parcial do set':'Fim do set',scoring:true,homeScore:null,awayScore:null,
            teamId:ch>ca?String(base.home.id):String(base.away.id),
            player:'',playerId:'',x:null,y:null,_setWin:ch>ca?'home':'away'});
      }
    }
    /* placar de sets acumulado nos lances de fim de set */
    let sh=0,sa=0;
    for(const pl of plays)if(pl._setWin){if(pl._setWin==='home')sh++;else sa++;
      pl.homeScore=sh;pl.awayScore=sa;delete pl._setWin;}
    plays=plays.reverse();
  }
  return {stats,plays};
}
function parciaisDe(d){
  const m=d.match;
  let sets=(d.sets||[]).filter(x=>x&&x.home!=null&&x.away!=null&&!/atual|sets/i.test(x.nome||''));
  if(!sets.length&&(m.home.sets||[]).length)
    sets=m.home.sets.map((v,i)=>({nome:(i+1)+'º '+(m.sport==='tenis'||m.sport==='volei'?'set':'período'),
      home:v,away:(m.away.sets||[])[i]})).filter(x=>x.home!=null&&x.away!=null);
  return sets;
}
async function preencherBlocos(d){
  const m=d.match;if(!m)return d;
  const sets=parciaisDe(d);
  const unidade={tenis:'Games',volei:'Pontos',handebol:'Gols',futebol:'Gols',rugby:'Pontos'}[m.sport]||'Pontos';
  const nomeParcial=m.sport==='tenis'||m.sport==='volei'?'set':m.sport==='futebol'||m.sport==='rugby'||m.sport==='handebol'?'tempo':'período';
  /* ---- lances nunca vazios ---- */
  if(!(d.plays||[]).length){
    if(sets.length&&(m.state!=='pre')){
      let accH=0,accA=0;
      d.plays=sets.map((st,i)=>{
        const acumula=!['tenis','volei'].includes(m.sport);
        if(acumula){accH+=Number(st.home)||0;accA+=Number(st.away)||0;}
        const vencH=sets.slice(0,i+1).filter(x=>x.home>x.away).length;
        const vencA=sets.slice(0,i+1).filter(x=>x.away>x.home).length;
        return {id:'parcial-'+i,period:i+1,clock:st.home+'×'+st.away,
          text:`${m.home.name} ${st.home} × ${st.away} ${m.away.name}`,
          type:(m.state==='in'&&i===sets.length-1?'Parcial do ':'Fim do ')+(i+1)+'º '+nomeParcial,scoring:true,
          homeScore:acumula?accH:vencH,awayScore:acumula?accA:vencA,
          teamId:st.home>st.away?String(m.home.id):st.away>st.home?String(m.away.id):'',
          player:'',playerId:'',x:null,y:null};
      }).reverse();
    }else{
      const quando=new Date(m.date);
      const dataTxt=isNaN(quando.getTime())?'':quando.toLocaleString('pt-BR',
        {timeZone:'America/Boa_Vista',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
      const linhas=[];
      if(m.state==='pre'){
        linhas.push({type:'Pré-jogo',text:`${m.home.name} x ${m.away.name}${m.leagueName?' · '+m.leagueName:''}`});
        if(dataTxt)linhas.push({type:'Data e hora',text:dataTxt+' (horário de Boa Vista)'});
        if(d.venue||m.venue)linhas.push({type:'Local',text:d.venue||m.venue});
        if(m.court)linhas.push({type:'Quadra',text:m.court});
        if(m.agrupamento)linhas.push({type:'Chave',text:m.agrupamento});
        if(m.home.record||m.away.record)
          linhas.push({type:'Campanha',text:`${m.home.name} ${m.home.record||'—'} · ${m.away.name} ${m.away.record||'—'}`});
      }else{
        linhas.push({type:m.state==='post'?'Fim de jogo':'Placar atual',
          text:`${m.home.name} ${m.home.score==null?'':m.home.score} × ${m.away.score==null?'':m.away.score} ${m.away.name}`,
          scoring:true,homeScore:m.home.score,awayScore:m.away.score});
        if(m.leagueName)linhas.push({type:'Competição',text:m.leagueName});
        if(d.venue||m.venue)linhas.push({type:'Local',text:d.venue||m.venue});
        if(dataTxt)linhas.push({type:'Data',text:dataTxt});
      }
      d.plays=linhas.map((l,i)=>({id:'contexto-'+i,period:0,clock:'',text:l.text,type:l.type,
        scoring:!!l.scoring,homeScore:l.homeScore!=null?l.homeScore:null,
        awayScore:l.awayScore!=null?l.awayScore:null,teamId:'',player:'',playerId:'',x:null,y:null})).reverse();
    }
  }
  /* ---- estatísticas nunca vazias (nem ralas: sofa com 1 item só
     ganha o complemento das parciais) ---- */
  const statsExistentes=(d.stats||[]).filter(t=>(t.stats||[]).length);
  if(!statsExistentes.length||Math.max(...statsExistentes.map(t=>t.stats.length))<4){
    const itens=[];
    if(sets.length&&m.state!=='pre'){
      const soma=lado=>sets.reduce((s2,x)=>s2+(Number(x[lado])||0),0);
      const vencidos=lado=>sets.filter(x=>lado==='home'?x.home>x.away:x.away>x.home).length;
      const melhor=lado=>Math.max(...sets.map(x=>Number(x[lado])||0));
      if(['tenis','volei'].includes(m.sport))
        itens.push({label:'Sets vencidos',casa:String(vencidos('home')),fora:String(vencidos('away'))});
      itens.push({label:unidade+(m.sport==='tenis'?' vencidos':' no jogo'),casa:String(soma('home')),fora:String(soma('away'))});
      itens.push({label:'Melhor '+nomeParcial+' ('+unidade.toLowerCase()+')',casa:String(melhor('home')),fora:String(melhor('away'))});
      sets.forEach((st,i)=>itens.push({label:(i+1)+'º '+nomeParcial,casa:String(st.home),fora:String(st.away)}));
      if(m.sport==='tenis'){
        const tb=lado=>sets.filter(x=>lado==='home'?x.home===7&&x.away===6:x.away===7&&x.home===6).length;
        if(tb('home')+tb('away')>0)itens.push({label:'Tie-breaks vencidos',casa:String(tb('home')),fora:String(tb('away'))});
      }
    }
    if(!itens.length&&(m.home.record||m.away.record)){
      if(/^[VDE]+$/i.test(m.home.record||'')||/^[VDE]+$/i.test(m.away.record||'')){
        const conta=(r,c)=>(String(r||'').toUpperCase().split(c).length-1);
        itens.push({label:'Vitórias nos últimos jogos',casa:String(conta(m.home.record,'V')),fora:String(conta(m.away.record,'V'))});
        itens.push({label:'Derrotas nos últimos jogos',casa:String(conta(m.home.record,'D')),fora:String(conta(m.away.record,'D'))});
        if(conta(m.home.record,'E')||conta(m.away.record,'E'))
          itens.push({label:'Empates nos últimos jogos',casa:String(conta(m.home.record,'E')),fora:String(conta(m.away.record,'E'))});
      }else{
        const rec=r=>{const p=String(r||'').split('-').map(Number);return{v:p[0]||0,d:p[1]||0,e:p[2]||0};};
        const rh=rec(m.home.record),ra=rec(m.away.record);
        itens.push({label:'Vitórias na temporada',casa:String(rh.v),fora:String(ra.v)});
        itens.push({label:'Derrotas na temporada',casa:String(rh.d),fora:String(ra.d)});
        if(rh.e||ra.e)itens.push({label:'Empates na temporada',casa:String(rh.e),fora:String(ra.e)});
      }
    }
    if(!itens.length&&m.state==='pre'){
      /* prevista sem campanha: forma recente dos dois (últimas partidas) */
      try{
        const [rh,ra]=await Promise.all([
          teamRecent(m.sport,m.league,m.home.id,m.home.name).catch(()=>({recent:[]})),
          teamRecent(m.sport,m.league,m.away.id,m.away.name).catch(()=>({recent:[]}))]);
        const ult=r=>(r.recent||[]).slice(-10);
        const media=(r,k)=>{const l=ult(r);return l.length?(l.reduce((s2,x)=>s2+(Number(x[k])||0),0)/l.length):null;};
        const vit=r=>ult(r).filter(x=>x.result==='V').length;
        const mh=media(rh,'gf'),ma=media(ra,'gf'),sh=media(rh,'ga'),sa=media(ra,'ga');
        if(mh!=null&&ma!=null){
          itens.push({label:'Vitórias nas últimas 10',casa:String(vit(rh)),fora:String(vit(ra))});
          const rotuloForma=['tenis','volei'].includes(m.sport)?'Sets vencidos por jogo (últimas 10)':unidade+' por jogo (últimas 10)';
          const rotuloFormaSofrido=['tenis','volei'].includes(m.sport)?'Sets perdidos por jogo (últimas 10)':unidade+' sofridos por jogo (últimas 10)';
          itens.push({label:rotuloForma,casa:mh.toFixed(1).replace('.',','),fora:ma.toFixed(1).replace('.',',')});
          itens.push({label:rotuloFormaSofrido,casa:sh.toFixed(1).replace('.',','),fora:sa.toFixed(1).replace('.',',')});
        }
      }catch(e){}
    }
    if(!itens.length&&m.home.score!=null&&m.away.score!=null)
      itens.push({label:unidade+' no jogo',casa:String(m.home.score),fora:String(m.away.score)});
    if(itens.length){
      if(statsExistentes.length){
        const rotulos=new Set(statsExistentes.flatMap(t=>t.stats.map(x=>x.label)));
        const novos=itens.filter(i=>!rotulos.has(i.label));
        d.stats=statsExistentes.map((t,lado)=>({...t,stats:[...t.stats,
          ...novos.map(i=>({label:i.label,value:lado===0?i.casa:i.fora}))]}));
      }else d.stats=[
        {teamId:String(m.home.id),stats:itens.map(i=>({label:i.label,value:i.casa}))},
        {teamId:String(m.away.id),stats:itens.map(i=>({label:i.label,value:i.fora}))}];
    }
  }
  /* ---- destaques nunca vazios ---- */
  if(!(d.leaders||[]).filter(t=>(t.list||[]).length).length){
    const porTime=[[],[]];
    /* quem pontuou nos lances (gol/ponto/game) vira destaque real */
    const contagem=new Map();
    for(const p of d.plays||[]){
      if(!p.player||!p.scoring)continue;
      const lado=String(p.teamId)===String(m.home.id)?0:String(p.teamId)===String(m.away.id)?1:null;
      if(lado==null)continue;
      const chave=lado+':'+p.player;
      const atual=contagem.get(chave)||{nome:p.player,id:p.playerId||'',lado,n:0};
      atual.n++;contagem.set(chave,atual);
    }
    const catPonto={futebol:'gols',handebol:'gols',tenis:'games vencidos',volei:'pontos'}[m.sport]||'pontos';
    for(const c of contagem.values())
      porTime[c.lado].push({cat:catPonto,value:String(c.n),player:c.nome,id:c.id,jersey:'',position:''});
    porTime.forEach(l=>l.sort((a,b)=>Number(b.value)-Number(a.value)));
    /* tênis: os próprios jogadores, com sets/games (e aces se houver) */
    if(m.sport==='tenis'&&(!porTime[0].length||!porTime[1].length)){
      const statDe=(lado,label)=>{const t=(d.stats||[])[lado];
        const s=t&&(t.stats||[]).find(x=>x.label===label);return s?s.value:null;};
      [m.home,m.away].forEach((t,lado)=>{
        if(porTime[lado].length)return;
        const lista=[];
        const setsV=statDe(lado,'Sets vencidos'),games=statDe(lado,'Games vencidos'),aces=statDe(lado,'Aces');
        if(setsV!=null)lista.push({cat:'Sets vencidos',value:setsV,player:t.name,id:'',jersey:'',position:''});
        if(games!=null)lista.push({cat:'Games vencidos',value:games,player:t.name,id:'',jersey:'',position:''});
        if(aces!=null)lista.push({cat:'Aces',value:aces,player:t.name,id:'',jersey:'',position:''});
        if(!lista.length)lista.push({cat:m.state==='pre'?'Em quadra':'Games vencidos',value:m.state==='pre'?'—':String(t.score==null?'—':t.score),player:t.name,id:'',jersey:'',position:''});
        porTime[lado]=lista;
      });
    }
    /* elenco: titulares pra ficar de olho (prevista) ou quem entrou */
    if(!porTime[0].length||!porTime[1].length){
      (d.rosters||[]).forEach(r=>{
        const lado=String(r.teamId)===String(m.home.id)?0:String(r.teamId)===String(m.away.id)?1:null;
        if(lado==null||porTime[lado].length)return;
        const lista=(r.roster||[]).filter(p=>p.name)
          .sort((a,b)=>(b.starter?1:0)-(a.starter?1:0)).slice(0,3)
          .map(p=>({cat:(p.starter?'Titular':'Elenco')+(p.position?' · '+p.position:''),value:p.jersey?'nº '+p.jersey:'—',
            player:p.name,id:p.id||'',jersey:p.jersey||'',position:p.position||''}));
        if(lista.length)porTime[lado]=lista;
      });
    }
    [m.home,m.away].forEach((t,lado)=>{
      if(!porTime[lado].length)
        porTime[lado]=[{cat:m.state==='pre'?'Equipe':'Placar',
          value:t.score==null?(t.record||'—'):String(t.score),
          player:t.name,id:'',jersey:'',position:''}];
    });
    const leaders=porTime.map((list,i)=>({teamId:String(i===0?m.home.id:m.away.id),
      abbr:(i===0?m.home:m.away).abbr||'',list:list.slice(0,4)})).filter(t=>t.list.length);
    if(leaders.length)d.leaders=leaders;
  }
  return d;
}

/* Partida handebol/vôlei (365scores) no mesmo formato das outras */
async function getMatch365(sport,id){
  const gid=String(id).replace(/^365-/,'');
  const d=await fetchJson(`https://webws.365scores.com/web/game/?${Q365}&gameId=${gid}`,4000,6000);
  const jogo=d.game||{};
  const comp365=(d.competitions||[]).find(c=>String(c.id)===String(jogo.competitionId));
  const compLogo365=comp365&&comp365.imageVersion
    ?`https://imagecache.365scores.com/image/upload/f_png,w_96,h_96,c_limit,q_auto:eco,dpr_2,d_Competitions:default1.png/v${comp365.imageVersion}/Competitions/${comp365.id}`
    :await logoLiga(sport,jogo.competitionDisplayName||'',jogo.competitionDisplayName||'').catch(()=>'');
  const base=match365(sport,jogo,compLogo365);
  const membros=new Map((jogo.members||[]).map(m=>[String(m.id),m]));
  const rosters=[['homeCompetitor',base.home],['awayCompetitor',base.away]].map(([lado,time])=>{
    const comp=jogo[lado]||{};
    const lista=((comp.lineups||{}).members||[]).filter(m=>m.status!==4).map(m=>{
      const at=membros.get(String(m.id))||{};
      const cod=(m.formation||{}).shortName||(m.position||{}).name||'';
      return {id:String(m.id),name:at.name||'',
        position:traduzPosicao(sport,(m.formation||{}).name||'')||posPt(sport,cod),
        grupo:grupoPos(sport,cod),posCod:cod,
        lugar:(m.yardFormation||{}).fieldPosition||0,
        jersey:m.jerseyNumber||'',starter:m.status===1,headshot:'',stats:{}};
    }).filter(p=>p.name);
    return {teamId:String(time.id),formation:'',provavel:!lista.length,roster:lista};
  });
  const stages=(jogo.stages||[]).filter(st=>st.homeCompetitorScore>=0);
  const stageAtual=(jogo.stages||[]).find(st=>st.isLive&&!/sets/i.test(st.name));
  if(base.state==='in'&&stageAtual){
    const idx=(jogo.stages||[]).indexOf(stageAtual);
    if(idx>=0)base.period=idx+1;
    if(sport==='volei')base.clock=stageAtual.homeCompetitorScore+'×'+stageAtual.awayCompetitorScore;
    base.home.sets=(jogo.stages||[]).filter(st=>!/sets/i.test(st.name))
      .map(st=>st.homeCompetitorScore>=0?st.homeCompetitorScore:null);
    base.away.sets=(jogo.stages||[]).filter(st=>!/sets/i.test(st.name))
      .map(st=>st.awayCompetitorScore>=0?st.awayCompetitorScore:null);
  }
  const sets=stages.filter(st=>!/atual|sets/i.test(st.name)).map(st=>
    ({nome:st.name,home:st.homeCompetitorScore,away:st.awayCompetitorScore}));
  if(rosters.some(r=>!r.roster.length)){
    /* 365 sem escalação: Sofascore e, se ainda vazio, TheSportsDB —
       projeção de jogadores nunca vazia quando há elenco em alguma fonte */
    const elencos=await Promise.all([base.home,base.away].map(t=>elencoReserva(sport,t.name)));
    rosters.forEach((r,i)=>{
      if(!r.roster.length&&elencos[i].lista.length){
        r.roster=elencos[i].lista;r.provavel=true;r.fonteElenco=elencos[i].fonte;}
    });
  }
  const news=await noticiasDaPartida(sport,base.league,base,{}).catch(()=>[]);
  const sofa=await Promise.race([dadosSofascore(sport,base).catch(()=>null),
    new Promise(r=>setTimeout(()=>r(null),4500))]);
  return preencherBlocos({ match:base, venue:(jogo.venue&&jogo.venue.name)||base.venue||'', city:'',
    attendance:jogo.attendance||null, capacity:(jogo.venue&&jogo.venue.capacity)||null,
    weather:'', officials:(jogo.officials||[]).map(o=>o.name).filter(Boolean),
    broadcast:[], venueImage:'', stats:(sofa&&sofa.stats)||[], players:[], rosters, injuries:[], news,
    leaders:[], shots:[], plays:(()=>{const p=plays365(jogo,base);
      if(p.length)return p;
      return sets.filter(st=>st.home>0||st.away>0).map((st,i)=>({
        id:'set-'+i,period:i+1,clock:st.home+'×'+st.away,text:`${base.home.name} ${st.home} × ${st.away} ${base.away.name}`,
        type:(base.state==='in'&&i===sets.filter(x=>x.home>0||x.away>0).length-1)?'Parcial do '+(sport==='volei'?'set':'tempo'):'Fim do '+(sport==='volei'?'set':'tempo'),scoring:true,
        homeScore:sets.slice(0,i+1).filter(x=>x.home>x.away).length,
        awayScore:sets.slice(0,i+1).filter(x=>x.away>x.home).length,
        teamId:st.home>st.away?String(base.home.id):String(base.away.id),
        player:'',playerId:'',x:null,y:null})).reverse();})(), sets,
    situacao:{sets}, updatedAt:Date.now() });
}

/* Elenco reserva com cache próprio: sucesso guarda 24h, vazio só 3min.
   Em produção a 1ª tentativa pode voltar vazia (fonte limitando IP de
   datacenter) e o cache longo das buscas envenenava o elenco pra sempre
   na instância — local tinha 16/17 e produção "não disponível". Fontes
   em paralelo (sequencial estourava o tempo do cliente), prioridade
   Sofascore > TheSportsDB > Wikipédia. */
const elencoCache=new Map();
async function elencoReserva(sport,nomeTime){
  const chave=sport+':'+normNome(nomeLimpoBusca(nomeTime));
  const hit=elencoCache.get(chave);
  if(hit&&Date.now()<hit.exp)return hit.v;
  const [sofa,tsdb,wiki]=await Promise.all([
    elencoSofascore(sport,nomeTime).catch(()=>[]),
    elencoTsdb(sport,nomeTime).catch(()=>[]),
    elencoWikipedia(sport,nomeTime).catch(()=>[])]);
  const v=sofa.length?{lista:sofa,fonte:'sofascore'}
    :tsdb.length?{lista:tsdb,fonte:'tsdb'}
    :{lista:wiki,fonte:wiki.length?'wikipedia':''};
  elencoCache.set(chave,{v,exp:Date.now()+(v.lista.length?24*3600e3:3*60e3)});
  return v;
}
/* Nome de busca sem o marcador de gênero do 365 ("Osaka Marvelous (F)"):
   com "(F)" a busca do 365scores e do Sofascore volta vazia — era o
   elenco/recentes vazios do vôlei japonês. Variantes: nome limpo e o
   token distintivo (Osaka Marvelous = "JT Marvelous" no Sofascore). */
const nomeLimpoBusca=nome=>String(nome||'').replace(/\s*\((?:F|W|M|fem|masc)\)\s*/gi,' ')
  .replace(/\s+/g,' ').trim();
function variantesBusca(nome){
  const limpo=nomeLimpoBusca(nome);
  const tokens=normNome(limpo).split(' ').filter(w=>w.length>=4);
  const vars=[limpo];
  if(tokens.length>1)vars.push(tokens[tokens.length-1]);
  if(tokens.length>2)vars.push(tokens[0]+' '+tokens[tokens.length-1]);
  return [...new Set(vars.filter(Boolean))];
}
const generoDoNome=nome=>/\((?:F|W|fem)\)/i.test(nome||'')?'F'
  :/\((?:M|masc)\)/i.test(nome||'')?'M':'';
/* Time no Sofascore (handebol/vôlei) por variantes do nome, com gênero e
   esporte conferidos — token distintivo em comum, sem pegar time errado. */
async function timesSofascore(sport,nomeTime){
  const slug={handebol:'handball',volei:'volleyball',tenis:'tennis'}[sport];if(!slug)return [];
  const UA_DESKTOP={'User-Agent':'Mozilla/5.0'}; // UA completo cai no challenge do Sofascore
  const genero=generoDoNome(nomeTime);
  const alvoTokens=normNome(nomeLimpoBusca(nomeTime)).split(' ').filter(w=>w.length>=4);
  const vistos=new Map();
  for(const q of variantesBusca(nomeTime)){
    const busca=await fetchJson(
      `https://www.sofascore.com/api/v1/search/all?q=${encodeURIComponent(q)}`,
      30*60*1000,4000,UA_DESKTOP).catch(()=>({results:[]}));
    for(const r of busca.results||[]){
      const e=r.entity;
      if(!e||e.type!==0||!e.sport||e.sport.slug!==slug)continue;
      if(genero&&e.gender&&e.gender!==genero)continue;
      const nomeE=normNome((e.name||'')+' '+(e.shortName||''));
      const pontos=alvoTokens.filter(w=>nomeE.includes(w)).length;
      if(!pontos)continue;
      const exato=normNome(nomeLimpoBusca(nomeTime))===normNome(e.name)?3:0;
      const atual=vistos.get(e.id);
      if(!atual||pontos+exato>atual.pontos)vistos.set(e.id,{e,pontos:pontos+exato});
    }
    if([...vistos.values()].some(x=>x.pontos>=2))break;
  }
  return [...vistos.values()].sort((a,b)=>b.pontos-a.pontos).map(x=>x.e);
}
/* Elenco pelo Sofascore (API pública) quando o 365 não traz escalação —
   handebol quase nunca traz. Posição real por jogador, sem chutar. */
async function elencoSofascore(sport,nomeTime){
  try{
    const UA_DESKTOP={'User-Agent':'Mozilla/5.0'};
    let jogadores=[];
    for(const e of (await timesSofascore(sport,nomeTime)).slice(0,4)){
      const j=await fetchJson(`https://www.sofascore.com/api/v1/team/${e.id}/players`,
        60*60*1000,4000,UA_DESKTOP).catch(()=>({}));
      jogadores=(j.players||[]).map(x=>x.player||x).filter(p=>p&&p.name);
      if(jogadores.length>=7)break;
    }
    return jogadores.map(p=>{
      const cod=p.position||'';
      return {id:String(p.id||''),name:p.name,position:traduzPosicao(sport,cod),
        grupo:grupoPos(sport,cod),posCod:cod,jersey:p.jerseyNumber||'',
        starter:false,headshot:'',stats:{}};
    }).sort((a,b)=>(ordemGrupo(sport,a.grupo)-ordemGrupo(sport,b.grupo))
      ||((Number(a.jersey)||99)-(Number(b.jersey)||99)));
  }catch(e){return [];}
}
/* Elenco pelo TheSportsDB (reserva do reserva): busca o time pelo nome
   limpo/variante, confere o esporte e lista os jogadores cadastrados. */
async function elencoTsdb(sport,nomeTime){
  const esporteTsdb={handebol:'handball',volei:'volleyball'}[sport];if(!esporteTsdb)return [];
  const alvoTokens=normNome(nomeLimpoBusca(nomeTime)).split(' ').filter(w=>w.length>=4);
  let melhor=null;
  for(const q of variantesBusca(nomeTime)){
    const j=await fetchJson(`https://www.thesportsdb.com/api/v1/json/123/searchteams.php?t=${encodeURIComponent(q)}`,
      30*60*1000,4000).catch(()=>({teams:null}));
    for(const t of j.teams||[]){
      if(normNome(t.strSport||'')!==esporteTsdb)continue;
      const pontos=alvoTokens.filter(w=>normNome(t.strTeam||'').includes(w)).length;
      if(pontos&&(!melhor||pontos>melhor.pontos))melhor={t,pontos};
    }
    if(melhor&&melhor.pontos>=2)break;
  }
  if(!melhor)return [];
  const j=await fetchJson(`https://www.thesportsdb.com/api/v1/json/123/lookup_all_players.php?id=${melhor.t.idTeam}`,
    60*60*1000,4500).catch(()=>({player:null}));
  return (j.player||[]).filter(p=>p&&p.strPlayer).map(p=>{
    const cod=p.strPosition||'';
    return {id:String(p.idPlayer||''),name:p.strPlayer,position:traduzPosicao(sport,cod),
      grupo:grupoPos(sport,cod),posCod:cod,jersey:p.strNumber||p.intNumber||'',
      starter:false,headshot:p.strCutout||p.strThumb||'',stats:{}};
  }).sort((a,b)=>(ordemGrupo(sport,a.grupo)-ordemGrupo(sport,b.grupo))
    ||((Number(a.jersey)||99)-(Number(b.jersey)||99)));
}
/* Elenco pela Wikipédia (última reserva): página do time com quadro
   "Current squad" — nome, posição e número reais. Só aceita página com
   token distintivo do time e quadro com posições do esporte. */
async function elencoWikipedia(sport,nomeTime){
  const esporteEn={handebol:'handball',volei:'volleyball'}[sport];if(!esporteEn)return [];
  const posicoes=sport==='volei'
    ?/(setter|outside hitter|middle blocker|opposite( hitter)?|libero|wing spiker)/i
    :/(goalkeeper|left wing|right wing|left back|right back|centre back|center back|pivot|line player)/i;
  const alvoTokens=normNome(nomeLimpoBusca(nomeTime)).split(' ').filter(w=>w.length>=4);
  const headers={'User-Agent':'JogaeScore/1.0 (https://jogaescore.vercel.app; placar ao vivo em 9 esportes)',
    'Api-User-Agent':'JogaeScore/1.0 (https://jogaescore.vercel.app)'};
  const consultas=[nomeLimpoBusca(nomeTime)+' '+esporteEn,
    ...variantesBusca(nomeTime).slice(1).map(v=>v+' '+esporteEn+' team')];
  const buscas=await Promise.all(consultas.map(q=>fetchJson(
    'https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&formatversion=2&srlimit=8&srsearch='
    +encodeURIComponent(q),0,6000,headers).catch(()=>null)));
  const titulos=[...new Set(buscas.flatMap(b=>((b&&b.query&&b.query.search)||[]).map(x=>x.title)))]
    .map(t=>({t,pontos:alvoTokens.filter(w=>normNome(t).includes(w)).length}))
    .filter(x=>x.pontos>0).sort((a,b)=>b.pontos-a.pontos).slice(0,3);
  const limpaCelula=c=>String(c||'')
    .replace(/\{\{flagicon[^}]*\}\}/gi,' ').replace(/\{\{flag[^}]*\}\}/gi,' ')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g,'$2').replace(/\[\[([^\]]+)\]\]/g,'$1')
    .replace(/<ref[^>]*>.*?<\/ref>/gi,' ').replace(/<[^>]+>/g,' ')
    .replace(/\{\{[^}]*\}\}/g,' ').replace(/\(c\)/gi,' ')
    .replace(/\s+/g,' ').trim();
  for(const {t} of titulos){
    const j=await fetchJson('https://en.wikipedia.org/w/api.php?action=parse&prop=wikitext&format=json&formatversion=2&page='
      +encodeURIComponent(t),0,7000,headers).catch(()=>null);
    const texto=(j&&j.parse&&j.parse.wikitext)||'';
    if(!texto||!posicoes.test(texto))continue;
    /* só a seção do elenco atual, pra não pegar ex-jogador */
    const secoes=texto.split(/\n==[^=]/);
    const secao=secoes.find(x=>/current squad|current roster|squad|elenco/i.test(x.slice(0,80))
      &&posicoes.test(x))||texto;
    const jogadores=[];const vistos=new Set();
    const add=(nome,posicao,numero)=>{
      nome=limpaCelula(nome);
      if(!nome||nome.length<4||vistos.has(normNome(nome)))return;
      if(!/^[A-ZÀ-Þ]/.test(nome)||/\d{4}|coach|manager/i.test(nome))return;
      vistos.add(normNome(nome));
      jogadores.push({id:'wiki-'+normNome(nome).replace(/ /g,'-'),name:nome,
        position:traduzPosicao(sport,limpaCelula(posicao)),grupo:'',posCod:'',
        jersey:String(numero||'').replace(/\D/g,''),starter:false,headshot:'',stats:{}});
    };
    /* template de elenco: {{... roster player | no=1 | name=... | pos=...}} */
    for(const m of secao.matchAll(/\{\{[^}]*roster[^}]*\}\}/gi)){
      const params={};
      for(const pm of m[0].matchAll(/\|\s*(\w+)\s*=\s*([^|}]+)/g))params[pm[1].toLowerCase()]=pm[2];
      if(params.name&&posicoes.test(params.pos||params.position||''))
        add(params.name,params.pos||params.position,params.no||params.number||params.num);
    }
    /* tabela wikitext: | número || nome || posição || ... */
    for(const linha of secao.split('\n')){
      if(!linha.includes('||')||!posicoes.test(linha))continue;
      const celulas=linha.replace(/^\|/,'').split('||').map(c=>c.trim().replace(/^(align|style|class|width|bgcolor|colspan|rowspan)[^|]*\|/i,''));
      const idxPos=celulas.findIndex(c=>posicoes.test(limpaCelula(c)));
      if(idxPos<1)continue;
      const numero=(celulas[0].match(/\d+/)||[])[0]||'';
      add(celulas[idxPos-1],celulas[idxPos],numero);
    }
    /* tabela célula por linha:
       |-
       | align="center" |1
       | {{flagicon|JPN}} [[Nome]]
       | align="center" |Middle Blocker */
    for(const bloco of secao.split(/\n\|-/)){
      const celulas=bloco.split('\n').map(l=>l.trim())
        .filter(l=>l.startsWith('|')&&!l.startsWith('|}')&&!l.startsWith('|-'))
        .map(l=>l.replace(/^\|/,'').trim()
          .replace(/^(align|style|class|width|bgcolor|colspan|rowspan)[^|]*\|/i,''));
      const idxPos=celulas.findIndex(c=>posicoes.test(limpaCelula(c)));
      if(idxPos<1)continue;
      const numero=(celulas[0].match(/\d+/)||[])[0]||'';
      add(celulas[idxPos-1],celulas[idxPos],numero);
    }
    if(jogadores.length>=6)
      return jogadores.sort((a,b)=>((Number(a.jersey)||99)-(Number(b.jersey)||99)));
  }
  return [];
}
/* Partida de tênis individual + lances do 365scores quando existirem */
async function getMatchTenis(league,id){
  const compId=String(id).replace(/^tenis-(atp|wta)-/,'');
  const hoje=new Date();let achada=null;
  for(const delta of [0,-1,1,-2,2]){
    const dia=new Date(hoje.getTime()+delta*864e5).toISOString().slice(0,10);
    const lista=await tenisMatches(dia).catch(()=>[]);
    achada=lista.find(m=>m.id==='tenis-'+league+'-'+compId);
    if(achada)break;
  }
  if(!achada)throw new Error('partida de tênis não encontrada');
  const det=await detalhes365('tenis',achada).catch(()=>({plays:[],officials:[],capacity:null,venue:'',injuries:[],tv:[],shots:[],stages:[]}));
  const news=await noticiasDaPartida('tenis',league,achada,{}).catch(()=>[]);
  const sets=(achada.home.sets||[]).map((v,i)=>({nome:(i+1)+'º set',home:v,away:(achada.away.sets||[])[i]}));
  const sofa=await Promise.race([dadosSofascore('tenis',achada).catch(()=>null),
    new Promise(r=>setTimeout(()=>r(null),4500))]);
  return preencherBlocos({ match:achada, venue:achada.venue||'', city:'', attendance:null, capacity:null,
    weather:'', officials:det.officials||[], broadcast:[], venueImage:'',
    stats:(sofa&&sofa.stats)||[], players:[], rosters:[], injuries:[], news, leaders:[], shots:[],
    plays:(sofa&&sofa.plays&&sofa.plays.length)?sofa.plays:(det.plays&&det.plays.length)?det.plays:sets.filter(st=>st.home!=null).map((st,i)=>({
      id:'set-'+i,period:i+1,clock:st.home+'×'+st.away,
      text:`${achada.home.name} ${st.home} × ${st.away} ${achada.away.name}`,
      type:(achada.state==='in'&&i===sets.filter(x=>x.home!=null).length-1)?'Parcial do set':'Fim do set',scoring:true,
      homeScore:sets.slice(0,i+1).filter(x=>x.home>x.away).length,
      awayScore:sets.slice(0,i+1).filter(x=>x.away>x.home).length,
      teamId:st.home>st.away?String(achada.home.id):String(achada.away.id),
      player:'',playerId:'',x:null,y:null})).reverse(),
    sets, situacao:{sets,quadra:achada.court||''}, updatedAt:Date.now() });
}

async function getMatch(sport,league,id){
  if(sport==='tenis')return getMatchTenis(league,id);
  if(!SPORTS[sport]||!SPORTS[sport].espn)return getMatch365(sport,id);
  const s=await espn(sport,league,`summary?event=${encodeURIComponent(id)}`,1000);
  const comp=((s.header||{}).competitions||[])[0]||{};
  const leagueName=((SPORTS[sport]||{}).leagues||[]).find(l=>l[0]===league)?.[1]||league;
  const base=matchOf({id, date:comp.date, competitions:[comp], status:comp.status, name:(s.header||{}).name},sport,league,leagueName,0);
  const gi=s.gameInfo||{};
  /* Enriquecimento disparado JÁ, em paralelo com a montagem do elenco:
     sequencial, abrir a partida somava summary + elenco + teto do
     enriquecimento (2,7-4,9s medidos) — clique parecia travado. */
  const comTeto=(p,ms,fallback)=>Promise.race([p.catch(()=>fallback),
    new Promise(r=>setTimeout(()=>r(fallback),ms))]);
  const teto=base.state==='in'?900:base.state==='pre'?3000:2000;
  const venueNomeCedo=(gi.venue&&gi.venue.fullName)||base.venue||'';
  const cidadeCedo=(gi.venue&&gi.venue.address&&gi.venue.address.city)||'';
  const paisCedo=(gi.venue&&gi.venue.address&&gi.venue.address.country)||'';
  const enriquecimento=Promise.all([
    comTeto(noticiasDaPartida(sport,league,base,s),teto,[]),
    comTeto(detalhes365(sport,base),teto,{officials:[],capacity:null,venue:'',injuries:[],tv:[],shots:[],plays:[],stages:[]}),
    comTeto(climaDaPartida(sport,cidadeCedo,paisCedo,base.date),teto,''),
    comTeto(logoLiga(sport,league,base.leagueName),teto,''),
    venueNomeCedo?comTeto(fetchJson(`https://www.thesportsdb.com/api/v1/json/123/searchvenues.php?v=${encodeURIComponent(venueNomeCedo)}`,7*24*3600*1000,3000)
      .then(j=>{const v=(j.venues||[])[0];return (v&&(v.strThumb||v.strFanart1))||'';}),Math.min(teto,2500),''):'',
    comTeto(transmissaoDaPartida(sport,league,id,base,s,[]),teto,[]),
  ]);
  /* ORDEM MANDANTE/VISITANTE: o boxscore da ESPN vem [visitante, mandante]
     nos esportes americanos (basquete/FA/hóquei/beisebol) e [mandante,
     visitante] no futebol — assumir a ordem crua invertia estatísticas,
     posse e destaques (DET 51×36 ORL com stats do ORL sob o rótulo DET).
     Normaliza tudo pra [mandante, visitante] pelo teamId, em todo esporte. */
  const mandantePrimeiro=lista=>{
    const peso=t=>String(t.teamId)===String(base.home.id)?0
      :String(t.teamId)===String(base.away.id)?1:2;
    return lista.sort((a,b)=>peso(a)-peso(b));};
  const stats=mandantePrimeiro(((s.boxscore||{}).teams||[]).map(t=>({teamId:String((t.team||{}).id||''),
    name:(t.team||{}).displayName||'', stats:(t.statistics||[]).map(statPt).sort((a,b)=>{
      const ia=STAT_ORDER.indexOf(a.name),ib=STAT_ORDER.indexOf(b.name);
      return (ia<0?99:ia)-(ib<0?99:ib);}) })));
  const players=mandantePrimeiro(((s.boxscore||{}).players||[]).map(t=>({teamId:String((t.team||{}).id||''),
    groups:(t.statistics||[]).map(g=>({labels:g.labels||[],names:g.names||[],
      athletes:(g.athletes||[]).map(a=>({id:String((a.athlete||{}).id||''),name:(a.athlete||{}).displayName||'',
        position:posPt(sport,((a.athlete||{}).position||{}).abbreviation||''), starter:!!a.starter,
        stats:a.stats||[], headshot:((a.athlete||{}).headshot||{}).href||''}))}))})));
  let rosters=mandantePrimeiro((s.rosters||[]).map(r=>({teamId:String((r.team||{}).id||''), formation:r.formation||'', provavel:false,
    roster:(r.roster||[]).map(p=>{
      /* posição no esquema (formationPlace) manda na ordem do campinho;
         código cru (CD-L, MCE...) manda no lado esquerdo/direito da linha */
      const cod=(p.position||{}).abbreviation||'';
      return {id:String((p.athlete||{}).id||''),name:(p.athlete||{}).displayName||'',
      position:posPt(sport,cod), grupo:grupoPos(sport,cod), posCod:cod,
      lugar:Number(p.formationPlace)||0, jersey:p.jersey||'', starter:!!p.starter,
      headshot:((p.athlete||{}).headshot||{}).href||'',
      stats:Object.fromEntries((p.stats||[]).map(x=>[x.name,x.displayValue])) };})})));
  /* Escalação oficial ainda não saiu (jogo futuro): mostra o ELENCO dos dois
     times como escalação provável, igual ao app de dentro — nunca bloco vazio. */
  const fotoFallback=(sport2,athId)=>sport2==='futebol'&&athId?`https://a.espncdn.com/i/headshots/soccer/players/full/${athId}.png`:'';
  const ordemPos={G:0,GK:0,D:1,DF:1,M:2,MF:2,F:3,FW:3,A:3};
  const elencoDe=async teamId=>{
    try{
      const j=await espn(sport,league,`teams/${teamId}/roster`,30*60*1000);
      const brutos=(j.athletes||[]).flatMap(a=>a.items?a.items.map(i=>({...i,_grupo:a.position})):a);
      const atletas=brutos.map(a=>({id:String(a.id),name:a.displayName||'',
        position:posPt(sport,(a.position||{}).abbreviation||''), grupo:grupoPos(sport,(a.position||{}).abbreviation||''),
        posCod:(a.position||{}).abbreviation||'', jersey:a.jersey||'', starter:false,
        headshot:(a.headshot||{}).href||fotoFallback(sport,String(a.id)), stats:{}}))
        .filter(a=>a.name)
        .sort((a,b)=>(ordemGrupo(sport,a.grupo)-ordemGrupo(sport,b.grupo))||((Number(a.jersey)||99)-(Number(b.jersey)||99)));
      return {teamId:String(teamId),formation:'',provavel:true,roster:atletas};
    }catch(e){return {teamId:String(teamId),formation:'',provavel:true,roster:[]};}
  };
  if(!rosters.length||rosters.some(r=>!r.roster.length)){
    const ids=[base.home.id,base.away.id];
    const completos=await Promise.all(ids.map((tid,i)=>
      (rosters[i]&&rosters[i].roster.length)?rosters[i]:elencoDe(tid)));
    rosters=completos;
  }
  /* Banco vinha só como "Reserva" (ESPN manda SUB pra quem não é titular):
     a posição de verdade vem do elenco do time, casada pelo id. */
  if(rosters.some(r=>r.roster.some(p=>['SUB','R'].includes(p.posCod)||p.position==='Reserva'||!p.position))){
    const ids=[base.home.id,base.away.id];
    const elencos=await Promise.all(ids.map(tid=>elencoDe(tid).catch(()=>null)));
    rosters.forEach((r,i)=>{
      const porId=new Map(((elencos[i]||{}).roster||[]).map(p=>[p.id,p]));
      for(const p of r.roster){
        if(!['SUB','R'].includes(p.posCod)&&p.position&&p.position!=='Reserva')continue;
        const real=porId.get(p.id);
        if(real&&real.position&&real.position!=='Reserva'){p.position=traduzPosicao(sport,real.position);p.grupo=real.grupo;p.posCod=real.posCod||p.posCod;}
      }
    });
  }
  /* Esporte sem roster oficial na ESPN (NBA/FA/hóquei...): o boxscore diz
     quem é titular — marca no elenco em vez de chamar tudo de "provável"
     com o jogo já rolando. */
  if(rosters.some(r=>r.provavel)&&players.length){
    rosters.forEach(r=>{
      const box=players.find(t=>String(t.teamId)===String(r.teamId))||{};
      const titulares=new Set();
      for(const g of box.groups||[])
        for(const a of g.athletes||[])if(a.starter)titulares.add(a.id);
      if(!titulares.size)return;
      for(const p of r.roster)p.starter=titulares.has(p.id);
      r.provavel=false;
      r.roster.sort((a,b)=>(b.starter-a.starter)
        ||(ordemGrupo(sport,a.grupo)-ordemGrupo(sport,b.grupo))
        ||((Number(a.jersey)||99)-(Number(b.jersey)||99)));
    });
  }
  for(const r of rosters)for(const p of r.roster)if(!p.headshot)p.headshot=fotoFallback(sport,p.id);
  /* Quem jogou (boxscore) entra no elenco se a ESPN não listou — ex.:
     Gunner Stockton, QB titular da Georgia, fora do roster do time. */
  if(['beisebol','futebol-americano','hoquei','basquete'].includes(sport)&&players.length){
    rosters.forEach(r=>{
      const box=players.find(t=>String(t.teamId)===String(r.teamId))||{};
      const ids=new Set(r.roster.map(p=>p.id));
      for(const g of box.groups||[])for(const a of g.athletes||[]){
        if(ids.has(a.id))continue;
        let cod=Object.keys((POS_POR_ESPORTE[sport]||{}).pos||{})
          .find(c=>POS_POR_ESPORTE[sport].pos[c]===a.position)||'';
        /* boxscore FA não traz posição do atleta: grupo de passes (C/T) é QB */
        if(!cod&&sport==='futebol-americano'&&(g.labels||[]).includes('C/T'))cod='QB';
        const posicao=traduzPosicao(sport,a.position)||(cod?posPt(sport,cod):'');
        r.roster.push({id:a.id,name:a.name,position:posicao,grupo:grupoPos(sport,cod),
          posCod:cod,jersey:'',starter:!!a.starter,headshot:a.headshot||'',stats:{}});
        ids.add(a.id);
      }
    });
  }
  /* Titulares que a ESPN não marca: rugby = camisa 1–15 (16+ é reserva);
     hóquei = linha mais usada (TOI do boxscore); FA = ataque mais usado
     (QB/RB/WR/TE pelas estatísticas + linha ofensiva do elenco). */
  if(sport==='rugby')for(const r of rosters){
    if(r.roster.some(p=>p.starter))continue;
    for(const p of r.roster)p.starter=Number(p.jersey)>=1&&Number(p.jersey)<=15&&p.posCod!=='R';
    if(r.roster.some(p=>p.starter))r.provavel=false;
  }
  if((sport==='hoquei'||sport==='futebol-americano')&&base.state!=='pre'&&players.length){
    rosters.forEach(r=>{
      const box=players.find(t=>String(t.teamId)===String(r.teamId))||{};
      const porId=new Map(r.roster.map(p=>[p.id,p]));
      const jogaram=[];
      for(const g of box.groups||[])for(const a of g.athletes||[]){
        const p=porId.get(a.id);if(!p)continue;
        const toiIdx=(g.labels||[]).indexOf('TOI');
        const toi=toiIdx>=0?String(a.stats[toiIdx]||'0:00').split(':').reduce((s2,v)=>s2*60+(Number(v)||0),0):0;
        const uso=(a.stats||[]).reduce((s2,v)=>s2+(parseFloat(String(v).replace(',','.'))||0),0);
        const ja=jogaram.find(x=>x.p===p);
        if(ja){ja.toi=Math.max(ja.toi,toi);ja.uso=Math.max(ja.uso,uso);}
        else jogaram.push({p,toi,uso});
      }
      if(!jogaram.length)return;
      const pegar=(cods,n,ordem)=>{
        const cand=jogaram.filter(x=>cods.includes(x.p.posCod)&&!x.p.starter)
          .sort((a,b)=>(b[ordem]-a[ordem]));
        cand.slice(0,n).forEach(x=>{x.p.starter=true;});
      };
      if(sport==='hoquei'){pegar(['G','GK'],1,'toi');pegar(['D','LD','RD'],2,'toi');
        pegar(['LW'],1,'toi');pegar(['C'],1,'toi');pegar(['RW'],1,'toi');}
      else{pegar(['QB'],1,'uso');pegar(['RB','FB'],1,'uso');pegar(['WR'],3,'uso');
        pegar(['TE'],1,'uso');
        const linha=r.roster.filter(p=>['OL','OT','OG','G','C'].includes(p.posCod)&&!p.starter)
          .sort((a,b)=>(Number(a.jersey)||99)-(Number(b.jersey)||99));
        linha.slice(0,5).forEach(p=>{p.starter=true;});
        /* vaga que o boxscore não preencheu (ex.: 3º WR sem recepção):
           completa com o próximo da posição no elenco */
        const vagas=[['QB',1],['RB',1],['WR',3],['TE',1]];
        for(const [cod,n] of vagas){
          let faltam=n-r.roster.filter(p=>p.starter&&p.posCod===cod).length;
          for(const p of r.roster){
            if(faltam<=0)break;
            if(!p.starter&&p.posCod===cod){p.starter=true;faltam--;}
          }
        }}
      if(r.roster.some(p=>p.starter)){
        r.provavel=false;
        r.roster.sort((a,b)=>(b.starter-a.starter)
          ||(ordemGrupo(sport,a.grupo)-ordemGrupo(sport,b.grupo))
          ||((Number(a.jersey)||99)-(Number(b.jersey)||99)));
      }
    });
  }
  const injuriesEspn=(s.injuries||[]).map(t=>({team:(t.team||{}).displayName||'',
    logo:(((t.team||{}).logos||[])[0]||{}).href||(t.team||{}).logo||'',
    list:(t.injuries||[]).map(i=>({player:(i.athlete||{}).displayName||'',status:i.status||'',
      detail:((i.details||{}).type)||i.shortComment||'',retorno:''}))}))
    .filter(t=>t.list.length);
  const venueNome=(gi.venue&&gi.venue.fullName)||base.venue||'';
  const cidade=(gi.venue&&gi.venue.address&&gi.venue.address.city)||'';
  const pais=(gi.venue&&gi.venue.address&&gi.venue.address.country)||'';
  const [news,det365,clima,leagueLogo,venueImage,broadcastBase]=await enriquecimento;
  base.leagueLogo=leagueLogo||base.leagueLogo||'';
  /* Posição exata e titular/reserva do 365scores por cima do genérico da
     ESPN (basquete G/F vira Armador/Ala-armador/Ala/Ala-pivô/Pivô de
     verdade). Futebol mantém a posição detalhada oficial da ESPN. */
  if((det365.lineups||[]).length){
    const porNome=new Map();
    for(const t of det365.lineups)for(const p of t.players)porNome.set(normNome(p.name),p);
    const generica=p=>!p.position||p.position==='Reserva'
      ||(sport==='basquete'&&['G','F','A'].includes(p.posCod));
    for(const r of rosters){
      let mexeu=false;
      for(const p of r.roster){
        const real=porNome.get(normNome(p.name));if(!real)continue;
        if(real.position&&(generica(p)||sport==='basquete')){
          const cod=codigoPosNome(sport,real.position);
          p.position=cod?posPt(sport,cod):traduzPosicao(sport,real.position);
          if(cod){p.posCod=cod;p.grupo=grupoPos(sport,cod);}
          mexeu=true;
        }
        /* titular do 365 só manda no basquete: no FA/hóquei o status 1
           dele é "relacionado" (dezenas), não os 11/6 em campo */
        if(sport==='basquete'&&(real.starter||real.bench)){p.starter=!!real.starter;mexeu=true;}
      }
      if(mexeu&&r.roster.some(p=>p.starter)){
        r.provavel=false;
        r.roster.sort((a,b)=>(b.starter-a.starter)
          ||(ordemGrupo(sport,a.grupo)-ordemGrupo(sport,b.grupo))
          ||((Number(a.jersey)||99)-(Number(b.jersey)||99)));
      }
    }
    for(const t of players)for(const g of t.groups||[])for(const a of g.athletes||[]){
      const real=porNome.get(normNome(a.name));
      if(real&&real.position&&(sport==='basquete'||!a.position))a.position=traduzPosicao(sport,real.position);
      if(sport==='basquete'&&real&&(real.starter||real.bench))a.starter=!!real.starter;
    }
  }
  /* Basquete ainda genérico (365 sem o jogo): posição real no TheSportsDB,
     com teto — o que não chegar entra no próximo ciclo pelo cache. */
  if(sport==='basquete'){
    const genericos=[];
    for(const r of rosters)for(const p of r.roster)
      if(['G','F','A'].includes(p.posCod))genericos.push(p);
    if(genericos.length)await comTeto(Promise.all(genericos.map(async p=>{
      const real=await posicaoRealTSDB(sport,p.name);
      if(real&&!['G','F'].includes(real.posCod)){
        p.position=traduzPosicao(sport,real.position);p.grupo=real.grupo;p.posCod=real.posCod;}
    })),base.state==='in'?700:6000,null);
  }
  const broadcast=broadcastBase.slice();
  for(const t of det365.tv||[]){
    if(!t||!t.nome)continue;
    /* 365scores PT confirmando canal brasileiro promove o detentor de
       "jogos selecionados" pra confirmado; canal de fora não duplica
       nome que já tem versão Brasil. */
    const rotulo=t.rotulo||rotuloCanal365(t.nome,sport,league);
    const atual=broadcast.find(c=>normNome(c.nome)===normNome(t.nome)
      &&/Brasil/.test(c.rotulo)===/Brasil/.test(rotulo));
    if(atual){
      if(/selecionados/.test(atual.rotulo)&&rotulo&&!/selecionados/.test(rotulo))
        atual.rotulo=rotulo;
    }else if(/Brasil/.test(rotulo)
      ||!broadcast.some(c=>normNome(c.nome)===normNome(t.nome)&&/Brasil/.test(c.rotulo)))
      broadcast.push({nome:t.nome,rotulo});
  }
  broadcast.sort((a,b)=>(/Brasil/.test(b.rotulo)?1:0)-(/Brasil/.test(a.rotulo)?1:0));
  const officials=[...new Set([...(gi.officials||[]).map(o=>o.displayName||o.fullName).filter(Boolean),
    ...(det365.officials||[])])];
  /* Desfalques: ESPN + 365scores juntos, sem duplicar jogador */
  const injuries=[];
  for(const fonte of [injuriesEspn,det365.injuries||[]])
    for(const t of fonte){
      let grupo=injuries.find(x=>normNome(x.team)===normNome(t.team));
      if(!grupo){grupo={team:t.team,logo:t.logo||'',list:[]};injuries.push(grupo);}
      if(!grupo.logo&&t.logo)grupo.logo=t.logo;
      for(const i of t.list)
        if(i.player&&!grupo.list.some(x=>normNome(x.player)===normNome(i.player)))
          grupo.list.push(i);
    }
  const CAT_DESTAQUE={totalShots:'Chutes',accuratePasses:'Passes certos',
    defensiveInterventions:'Intervenções defensivas',totalGoals:'Gols',goals:'Gols',
    goalAssists:'Assistências',assists:'Assistências',saves:'Defesas do goleiro',
    passingYards:'Jardas de passe',rushingYards:'Jardas corridas',receivingYards:'Jardas recebidas',
    points:'Pontos',rebounds:'Rebotes',steals:'Roubos de bola',blocks:'Tocos',
    hits:'Rebatidas',homeRuns:'Home runs',RBIs:'Corridas impulsionadas',strikeouts:'Strikeouts',
    shots:'Chutes',plusMinus:'Plus/minus',tries:'Tries',tackles:'Tackles'};
  const leaders=mandantePrimeiro((s.leaders||[]).map(t=>({teamId:String((t.team||{}).id||''),
    abbr:(t.team||{}).abbreviation||'',
    list:(t.leaders||[]).flatMap(c=>(c.leaders||[]).slice(0,1).map(l=>({
      cat:CAT_DESTAQUE[c.name]||c.displayName||c.name,value:l.displayValue,
      player:(l.athlete||{}).displayName||'',id:String((l.athlete||{}).id||''),
      jersey:(l.athlete||{}).jersey||'',
      position:posPt(sport,((l.athlete||{}).position||{}).abbreviation||'')})))}))
    .filter(t=>t.list.length));
  /* Lances com cobertura total: ESPN -> 365scores -> MLB oficial.
     Nunca "sem lances" com jogo rolando se existe lance em algum canto. */
  let playsFinais=playsOf(s,base,sport);
  /* feed PT às vezes atrasa um quarto inteiro nos lances (placar no 2º,
     lances ainda no 1º): aí o feed EN, que anda junto, assume */
  const lanceAtrasado=base.state==='in'&&base.period>0&&playsFinais.length
    &&playsFinais[0].period>0&&playsFinais[0].period<base.period;
  if((playsFinais.length<3||lanceAtrasado)&&SPORTS[sport]&&SPORTS[sport].espn&&base.state!=='pre'){
    const sEn=await comTeto(fetchJson(
      `https://site.api.espn.com/apis/site/v2/sports/${SPORTS[sport].espn}/${league}/summary?event=${encodeURIComponent(id)}&lang=en&region=us`,
      4000,4000),4500,null);
    if(sEn){const pEn=playsOf(sEn,base,sport);
      if(pEn.length>playsFinais.length
        ||(lanceAtrasado&&pEn.length&&(pEn[0].period||0)>(playsFinais[0].period||0)))
        playsFinais=pEn;}
  }
  let situacao=sport==='futebol-americano'?situacaoFA(s,base):null;
  if(playsFinais.length<3&&(det365.plays||[]).length>playsFinais.length)
    playsFinais=det365.plays;
  if(sport==='beisebol'&&playsFinais.length<3){
    const mlb=await comTeto(playsMlb(base),9000,null);
    if(mlb&&mlb.plays.length){playsFinais=mlb.plays;situacao=mlb.situacao;}
  }
  if(!playsFinais.length&&base.state!=='pre'){
    const comps=comp.competitors||[];
    const casa=comps.find(c=>c.homeAway==='home')||{},fora=comps.find(c=>c.homeAway==='away')||{};
    const lsH=casa.linescores||[],lsA=fora.linescores||[];
    let accH=0,accA=0;
    playsFinais=lsH.map((l,i)=>{
      const vH=Number(l.value!=null?l.value:l.displayValue)||0;
      const vA=Number((lsA[i]||{}).value!=null?(lsA[i]||{}).value:(lsA[i]||{}).displayValue)||0;
      if(sport==='rugby'){accH=vH;accA=vA;}else{accH+=vH;accA+=vA;}
      return {id:'periodo-'+i,period:i+1,
        clock:(i+1)+'º '+({basquete:'quarto','futebol-americano':'quarto',hoquei:'período',
          rugby:'tempo',futebol:'tempo'}[sport]||'período'),
        text:`${base.home.name} ${accH} × ${accA} ${base.away.name}`,
        type:'Fim do período',scoring:true,homeScore:accH,awayScore:accA,
        teamId:'',player:'',playerId:'',x:null,y:null};}).reverse();
  }
  const weatherEspn=s.weather?[s.weather.condition,
    s.weather.temperature!=null?Math.round(s.weather.temperature)+'°C':null].filter(Boolean).join(' · '):'';
  return preencherBlocos({ match:base, venue:venueNome||det365.venue||'',
    city:[cidade,pais].filter(Boolean).join(', '),
    attendance:gi.attendance||det365.attendance||null,
    capacity:(gi.venue&&gi.venue.capacity)||det365.capacity||null,
    weather:clima||weatherEspn, officials,
    broadcast, venueImage, stats, players, rosters, injuries, news,
    leaders, shots:det365.shots||[], plays:playsFinais, situacao, sets:det365.stages||[],
    updatedAt:Date.now() });
}


/* Notícias DOS TIMES da partida (igual ao app de dentro): nada de notícia
   genérica da liga. ESPN por time + RSS públicos filtrados pelo nome dos
   dois times; manchete estrangeira marcada com a fonte. */
const FEEDS_NOTICIA=[
  {name:'ESPN Brasil',url:'https://www.espn.com.br/espn/rss/soccer/news',sports:['futebol']},
  {name:'ESPN Brasil',url:'https://www.espn.com.br/espn/rss/news',sports:'all'},
  {name:'ESPN Brasil',url:'https://www.espn.com.br/espn/rss/nba/news',sports:['basquete']},
  {name:'ESPN Brasil',url:'https://www.espn.com.br/espn/rss/nfl/news',sports:['futebol-americano']},
  {name:'Metrópoles',url:'https://www.metropoles.com/esportes/futebol/feed',sports:['futebol']},
  {name:'Trivela',url:'https://trivela.com.br/feed/',sports:['futebol']},
  {name:'BBC Sport',url:'https://feeds.bbci.co.uk/sport/football/rss.xml',sports:['futebol'],countries:['eng','sco','ger','fra','ned','uefa','fifa']},
  {name:'The Guardian',url:'https://www.theguardian.com/football/rss',sports:['futebol'],countries:['eng','sco','uefa']},
  {name:'Sky Sports',url:'https://www.skysports.com/rss/11095',sports:['futebol'],countries:['eng','sco','uefa']},
  {name:'BBC Sport',url:'https://feeds.bbci.co.uk/sport/rss.xml',sports:'all'},
  {name:'Marca',url:'https://e00-marca.uecdn.es/rss/portada.xml',sports:['futebol','basquete'],countries:['esp','uefa']},
  {name:'Record',url:'https://www.record.pt/rss',sports:['futebol'],countries:['por']},
  {name:'Olé',url:'https://www.ole.com.ar/rss/ultimas-noticias/',sports:['futebol'],countries:['arg','conmebol']},
  {name:'ESPN',url:'https://www.espn.com/espn/rss/soccer/news',sports:['futebol'],countries:['usa','mex','concacaf']},
  {name:'ESPN',url:'https://www.espn.com/espn/rss/nba/news',sports:['basquete'],countries:['usa']},
  {name:'CBS Sports',url:'https://www.cbssports.com/rss/headlines/',sports:['basquete','futebol-americano','beisebol','hoquei'],countries:['usa']},
  {name:'Yahoo Sports',url:'https://sports.yahoo.com/rss/',sports:['basquete','futebol-americano','beisebol','hoquei','tenis'],countries:['usa']},
];
const normTxt=s=>(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
function frasesDoTime(name){
  const base=normTxt(name).replace(/\b(fc|ec|sc|cf|ac|club|clube|de|do|da|futebol|regatas|esporte)\b/g,' ').replace(/\s+/g,' ').trim();
  const out=new Set(); if(base.length>=3)out.add(base);
  const fortes=base.split(' ').filter(w=>w.length>=5&&!['united','city','real','atletico','sporting','racing','nacional','america'].includes(w));
  if(fortes.length===1&&base.split(' ').length>1)out.add(fortes[0]);
  return [...out];
}
function mencionaTime(headline,description,frases){
  const t=' '+normTxt(headline)+' ', d=' '+normTxt(description||'')+' ';
  return frases.some(ph=>ph.includes(' ')?(t.includes(ph)||d.includes(ph))
    :new RegExp('[^a-z0-9]'+ph+'[^a-z0-9]').test(t));
}
function parseRss(xml){
  const limpa=s=>(s||'').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1')
    .replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"')
    .replace(/&#0?39;|&apos;/g,"'").replace(/&nbsp;/g,' ')
    .replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n))).replace(/&amp;/g,'&')
    .replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
  const items=[];
  for(const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)){
    const b=m[0];const tag=n=>{const t=b.match(new RegExp('<'+n+'(?:\\s[^>]*)?>([\\s\\S]*?)</'+n+'>'));return t?limpa(t[1]):'';};
    const headline=tag('title'); if(!headline||items.length>=60)continue;
    const pub=tag('pubDate')||tag('dc:date');const when=pub?new Date(pub):null;
    items.push({headline,description:tag('description').slice(0,240),
      published:when&&!isNaN(when.getTime())?when.toISOString():'',link:tag('link')});
  }
  return items;
}
async function noticiasDaPartida(sport,league,base,summary){
  const key=`news-match:${sport}:${league}:${base.id}`;
  const hit=cacheGet(key); if(hit)return hit;
  const times=[base.home,base.away];
  const frases=times.map(t=>frasesDoTime(t.name));
  const todasFrases=frases.flat();
  const achadas=[];
  // 1) artigos do summary só se mencionarem um dos times
  for(const a of ((summary.news||{}).articles)||[]){
    if(mencionaTime(a.headline,a.description,todasFrases))
      achadas.push({headline:a.headline,description:a.description||'',published:a.published||'',
        link:((a.links||{}).web||{}).href||'',source:'ESPN'});
  }
  // 2) ESPN notícias por time
  if(SPORTS[sport]&&SPORTS[sport].espn){
    const porTime=await Promise.allSettled(times.map(t=>
      espn(sport,league,`news?team=${t.id}&limit=8`,30*60*1000)));
    for(const r of porTime)if(r.status==='fulfilled')
      for(const a of r.value.articles||[])
        if(mencionaTime(a.headline,a.description,todasFrases))
          achadas.push({headline:a.headline,description:a.description||'',published:a.published||'',
            link:((a.links||{}).web||{}).href||'',source:'ESPN'});
  }
  // 3) RSS públicos do país da liga + Brasil, filtrados pelos times
  const country=String(league).split('.')[0];
  const feeds=FEEDS_NOTICIA.filter(f=>(f.sports==='all'||f.sports.includes(sport))
    &&(!f.countries||f.countries.includes(country)||f.name==='ESPN Brasil'||f.name==='Metrópoles'||f.name==='Trivela')).slice(0,8);
  const listas=await Promise.allSettled(feeds.map(async f=>({f,items:parseRss(await fetchText(f.url,15*60*1000))})));
  for(const r of listas)if(r.status==='fulfilled')
    for(const it of r.value.items)
      if(mencionaTime(it.headline,it.description,todasFrases))
        achadas.push({...it,source:r.value.f.name});
  // 4) internet avulsa (busca pública) + redes sociais públicas indexadas:
  // só entra manchete que menciona um dos times
  try{
    const q=`"${base.home.name}" "${base.away.name}" notícias`;
    const html=await fetchText(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,30*60*1000);
    for(const m of html.matchAll(/result__a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)){
      const headline=m[2].replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
      if(!headline||!mencionaTime(headline,'',todasFrases))continue;
      let link=m[1].replace(/&amp;/g,'&');
      const ud=link.match(/uddg=([^&]+)/); if(ud)link=decodeURIComponent(ud[1]);
      let host='internet'; try{host=new URL(link).hostname.replace(/^www\./,'');}catch(e){}
      if(/bet365|betano|betway|aposta/i.test(host))continue;
      achadas.push({headline,description:'',published:'',link,source:host});
      if(achadas.length>24)break;
    }
  }catch(e){}
  const vistos=new Set();const porFonte={};
  const out=achadas
    .filter(n=>!n.published||Date.now()-new Date(n.published).getTime()<60*864e5)
    .sort((a,b)=>String(b.published).localeCompare(String(a.published)))
    .filter(n=>{const k=normTxt(n.headline).slice(0,90);
      if(vistos.has(k)||(n.link&&vistos.has(n.link)))return false;
      if((porFonte[n.source]||0)>=4)return false;
      vistos.add(k);if(n.link)vistos.add(n.link);porFonte[n.source]=(porFonte[n.source]||0)+1;return true;})
    .slice(0,10);
  return cacheSet(key,out,10*60*1000);
}
/* Transmissão igual ao app de dentro: canais do Brasil primeiro com selo
   TV/Streaming (ESPN PT + busca web pública confirmando o confronto),
   depois os de fora com região (ESPN EN). Nunca inventa canal: na busca,
   o trecho precisa citar os DOIS times. */
const CANAIS_BR={'ESPN':'TV','Disney+':'Streaming','SporTV':'TV','Premiere':'TV',
  'Globo':'TV','Record':'TV','SBT':'TV','Band':'TV','CazéTV':'Streaming','TNT':'TV',
  'HBO Max':'Streaming','Max':'Streaming','Prime Video':'Streaming','Paramount+':'Streaming',
  'Combate':'TV','Nosso Futebol':'TV','Zapping':'Streaming',
  'Apple TV':'Streaming','NBA League Pass':'Streaming','NFL+':'Streaming','DAZN':'Streaming',
  'Xsports':'TV','SportyNet':'Streaming','Canal GOAT':'Streaming','GE TV':'Streaming',
  'BandSports':'TV','TNT Sports':'Streaming','MLB.TV':'Streaming','NFL Game Pass':'Streaming',
  'WNBA League Pass':'Streaming','Globoplay':'Streaming'};
/* Direitos de transmissão no Brasil por competição (ciclos vigentes em
   2026/27–2027, conferidos em guias de direitos). É a base que NÃO depende
   de busca web — do IP da Vercel o DuckDuckGo/Bing limita e o canal do
   Brasil sumia (Leeds×Everton só com canais EUA). 'todos' = detentor exibe
   todos os jogos; 'sel' = pacote de jogos selecionados, exibido como
   "jogos selecionados" e confirmado p/ esta partida só quando ESPN PT,
   365scores ou a busca web confirmam o confronto. Sem regra = sem chute. */
const DIREITOS_BR={
  'futebol:eng.1':[['ESPN','sel'],['Disney+','todos'],['CazéTV','sel']],
  'futebol:eng.2':[['ESPN','sel'],['Disney+','sel']],
  'futebol:esp.1':[['CazéTV','sel'],['SportyNet','sel']],
  'futebol:esp.2':[['ESPN','sel'],['Disney+','sel']],
  'futebol:ita.1':[['ESPN','sel'],['Disney+','todos'],['CazéTV','sel'],['SportyNet','sel']],
  'futebol:ger.1':[['SporTV','sel'],['CazéTV','sel'],['Canal GOAT','sel'],['Xsports','sel']],
  'futebol:fra.1':[['CazéTV','todos'],['Xsports','sel']],
  'futebol:uefa.champions':[['HBO Max','todos'],['TNT','sel'],['SBT','sel']],
  'futebol:por.1':[['ESPN','sel'],['Disney+','sel']],
  'futebol:ned.1':[['ESPN','sel'],['Disney+','sel']],
  'futebol:arg.1':[['ESPN','sel'],['Disney+','sel']],
  'futebol:usa.1':[['Apple TV','todos']],
  'futebol:ksa.1':[['Canal GOAT','sel'],['Xsports','sel'],['BandSports','sel']],
  'futebol:bra.1':[['Premiere','sel'],['Globo','sel'],['SporTV','sel'],['Prime Video','sel'],['Record','sel'],['CazéTV','sel']],
  'futebol:bra.2':[['ESPN','sel'],['Disney+','sel'],['SporTV','sel'],['Premiere','sel']],
  'futebol:bra.3':[['Band','sel'],['SportyNet','sel']],
  'futebol:bra.copa_do_brazil':[['Globo','sel'],['SporTV','sel'],['Premiere','sel'],['Prime Video','sel'],['ESPN','sel'],['Disney+','sel']],
  'futebol:conmebol.libertadores':[['ESPN','sel'],['Disney+','sel'],['Globo','sel'],['Paramount+','sel'],['SporTV','sel']],
  'futebol:conmebol.sudamericana':[['ESPN','sel'],['Disney+','sel'],['TNT Sports','sel']],
  'futebol:bra.paulista':[['HBO Max','todos'],['Record','sel'],['CazéTV','sel'],['TNT','sel']],
  'futebol:bra.carioca':[['Premiere','todos'],['Globo','sel'],['SporTV','sel'],['GE TV','sel']],
  'futebol:fifa.world':[['CazéTV','todos'],['Globo','sel'],['SporTV','sel']],
  'basquete:nba':[['NBA League Pass','todos'],['ESPN','sel'],['Disney+','sel'],['Prime Video','sel']],
  'basquete:wnba':[['Prime Video','sel']],
  'basquete:mens-college-basketball':[['ESPN','sel'],['Disney+','sel']],
  'basquete:womens-college-basketball':[['ESPN','sel'],['Disney+','sel']],
  'futebol-americano:nfl':[['NFL Game Pass','todos'],['ESPN','sel'],['Disney+','sel'],['SporTV','sel'],['GE TV','sel']],
  'futebol-americano:college-football':[['ESPN','sel'],['Disney+','sel']],
  'hoquei:nhl':[['Disney+','sel'],['ESPN','sel']],
  'beisebol:mlb':[['MLB.TV','todos'],['ESPN','sel'],['Disney+','sel']],
  'tenis:atp':[['ESPN','sel'],['Disney+','sel']],
  'tenis:wta':[['CazéTV','sel']],
};
function direitosBr(sport,league){
  return (DIREITOS_BR[sport+':'+league]||[]).map(([nome,cobertura])=>({nome,
    rotulo:(CANAIS_BR[nome]||'TV')+' (Brasil)'+(cobertura==='sel'?' · jogos selecionados':'')}));
}
/* Canal vindo do 365scores (PT): se é detentor da competição ou canal
   brasileiro conhecido, entra como Brasil; senão fica sem região (nunca
   rotula canal de fora como brasileiro). */
function rotuloCanal365(nome,sport,league){
  /* só detentor da competição vira Brasil: DAZN/YouTube/Prime existem em
     vários países e o 365scores pode listar o canal de outro país. */
  const direito=direitosBr(sport,league).find(c=>normNome(c.nome)===normNome(nome));
  if(direito)return direito.rotulo.replace(' · jogos selecionados','');
  return '';
}
async function canaisBrasilWeb(base){
  const key='tvbr:'+normNome(base.home.name)+'|'+normNome(base.away.name)+'|'+String(base.date).slice(0,10);
  const hit=cacheGet(key); if(hit)return hit;
  const consultas=[
    `${base.home.name} x ${base.away.name} onde assistir transmissão`,
    `${base.home.name} x ${base.away.name} onde assistir ao vivo TV streaming Brasil`];
  const achados=new Map(); // nome -> nº de trechos confirmando
  const tokenForte=nome=>normNome(nome).split(' ')
    .filter(w=>w.length>=4&&!['united','city','real','club','atletico'].includes(w))[0]
    ||normNome(nome).split(' ')[0];
  const th=tokenForte(base.home.name),ta=tokenForte(base.away.name);
  const analisar=htmlBruto=>{
    const texto=String(htmlBruto).replace(/<[^>]+>/g,' ').replace(/\s+/g,' ')
      .replace(/Disney\s*\+/gi,'Disney+').replace(/Paramount\s*\+/gi,'Paramount+');
    if(/bet365|betano|betway|betfair/i.test(texto)&&texto.length<2000)return;
    const nt=normNome(texto);
    if(!nt.includes(th)||!nt.includes(ta))return; // precisa citar os dois times
    for(const c of Object.keys(CANAIS_BR)){
      const canal=c.replace(/[+]/g,'\\+');
      /* canal só conta em contexto de transmissão (nome de portal no
         título, tipo "SBT News", não é canal do jogo) */
      const contexto=new RegExp('(transmiss|ao vivo|canal|streaming|tv fechada|televis|onde assistir)[^.]{0,90}(?<![\\w])'+canal+'(?![\\w])'
        +'|(?<![\\w])'+canal+'(?![\\w])[^.]{0,50}(tv|streaming|transmiss|ao vivo)','i');
      /* menção marcada p/ outro país ("DAZN (PT)") não é canal do Brasil */
      const outroPais=new RegExp('(?<![\\w])'+canal+'\\s*\\((pt|portugal|es|eua|us)\\)','i');
      const portal=new RegExp('(?<![\\w])'+canal+'\\s+(news|not[ií]cias|esporte)\\b','i');
      if(contexto.test(texto)&&!outroPais.test(texto)&&!portal.test(texto))
        achados.set(c,(achados.get(c)||0)+1);
    }
  };
  /* Varredura em TODO lugar possível, tudo em paralelo (sequencial
     estourava o teto e, do IP da Vercel, um buscador limita mas outro
     passa): DuckDuckGo html+lite, Bing, Brave, Yahoo, consulta mirando
     redes sociais públicas indexadas (YouTube/X/Instagram dos canais) e
     abertura das páginas de "onde assistir" dos resultados. Só reforço:
     a base são os direitos da competição + ESPN PT/EN + 365scores. */
  const q0=encodeURIComponent(consultas[0]),q1=encodeURIComponent(consultas[1]);
  const qSocial=encodeURIComponent(`${base.home.name} x ${base.away.name} ao vivo (site:youtube.com OR site:x.com OR site:instagram.com)`);
  const fontes=[
    [`https://html.duckduckgo.com/html/?q=${q0}`,/result__body/],
    [`https://html.duckduckgo.com/html/?q=${q1}`,/result__body/],
    [`https://lite.duckduckgo.com/lite/?q=${q0}`,/result-link/],
    [`https://www.bing.com/search?q=${q0}&setlang=pt-BR&cc=BR`,/b_algo/],
    [`https://search.brave.com/search?q=${q0}&country=br`,/snippet/],
    [`https://br.search.yahoo.com/search?p=${q0}`,/algo/],
    [`https://html.duckduckgo.com/html/?q=${qSocial}`,/result__body/],
    [`https://www.bing.com/search?q=${qSocial}&setlang=pt-BR&cc=BR`,/b_algo/],
  ];
  const htmls=await Promise.all(fontes.map(([u])=>fetchText(u,0,3200).catch(()=>'')));
  htmls.forEach((html,i)=>{
    if(!html)return;
    for(const bloco of html.split(fontes[i][1]).slice(1,14))analisar(bloco);
  });
  /* abre as páginas de onde assistir dos resultados (guias de TV) */
  const urls=[...new Set(htmls.flatMap(h=>[...String(h).matchAll(/href="(https?:\/\/[^"]+)"/g)].map(m=>m[1])))]
    .filter(u=>/mantosdofutebol|onefootball|bolavip|trivela|ge\.globo|espn\.com\.br|livesoccertv|flashscore|ondeassistir|futebolnatv|guiadetv/i.test(u))
    .slice(0,4);
  if(urls.length){
    const paginas=await Promise.all(urls.map(u=>fetchText(u,0,3000).catch(()=>'')));
    for(const p of paginas)if(p){
      /* página inteira é grande: analisa em janelas ao redor dos times */
      const texto=String(p).replace(/<[^>]+>/g,' ');
      const nt=normNome(texto);
      let idx=nt.indexOf(th);
      let voltas=0;
      while(idx>=0&&voltas<6){analisar(texto.slice(Math.max(0,idx-400),idx+900));
        idx=nt.indexOf(th,idx+900);voltas++;}
    }
  }
  // canal solto num trecho só pode ser ruído; com 2+ canais, exige repetição
  // ou mantém os dois mais citados (ex.: ESPN + Disney+ da Premier League)
  let nomes=[...achados.entries()].sort((a,b)=>b[1]-a[1]);
  if(nomes.length>4)nomes=nomes.filter(([,n])=>n>=2).slice(0,4);
  const canais=nomes.map(([nome])=>({nome,rotulo:CANAIS_BR[nome]+' (Brasil)'}));
  return cacheSet(key,canais,canais.length?6*3600*1000:10*60*1000);
}
async function transmissaoDaPartida(sport,league,id,base,summary,tv365){
  const canais=[];
  /* dedupe por nome+lado: "ESPN (Brasil)" e "ESPN (EUA)" são entradas
     distintas; no fim, se há versão Brasil, a de fora do mesmo nome sai.
     Confirmação posterior (web/365/ESPN PT) promove "jogos selecionados"
     pra canal confirmado desta partida. */
  const add=(nome,rotulo)=>{
    if(!nome)return;
    const brasil=/Brasil/.test(rotulo||'');
    const atual=canais.find(c=>normNome(c.nome)===normNome(nome)
      &&/Brasil/.test(c.rotulo)===brasil);
    if(atual){
      if(brasil&&/selecionados/.test(atual.rotulo)&&!/selecionados/.test(rotulo||''))
        atual.rotulo=rotulo;
      else if(!atual.rotulo&&rotulo)atual.rotulo=rotulo;
      return;
    }
    canais.push({nome,rotulo:rotulo||''});
  };
  const rotuloDe=(b,regiaoPadrao)=>{
    const regiao=String(b.region||(b.media||{}).region||regiaoPadrao||'').toLowerCase();
    const tipo=/stream/i.test(((b.type||{}).shortName||'')+' '+((b.type||{}).longName||''))?'Streaming':'TV';
    const pais={br:'Brasil',us:'EUA',uk:'Reino Unido',gb:'Reino Unido'}[regiao];
    return pais?tipo+' ('+pais+')':'';
  };
  // 1) Base instantânea, sem rede: direitos da competição no Brasil.
  //    Mesmo com busca web bloqueada/lenta na Vercel, o Brasil aparece.
  for(const c of direitosBr(sport,league))add(c.nome,c.rotulo);
  // 2) ESPN PT: só rotula Brasil com região br ou canal brasileiro que
  //    não é nome compartilhado com os EUA (ESPN/Disney+ existem nos dois).
  const NOMES_AMBOS_LADOS=new Set(['espn','disney+','prime video','paramount+','apple tv','dazn','youtube']);
  const addEspnPt=b=>{
    const nome=(b.media||{}).shortName||(b.media||{}).name;
    if(!nome)return;
    const regiao=String(b.region||(b.media||{}).region||'').toLowerCase();
    if(regiao==='br'||(!regiao&&CANAIS_BR[nome]&&!NOMES_AMBOS_LADOS.has(normNome(nome))))
      add(nome,(CANAIS_BR[nome]||'TV')+' (Brasil)');
    else add(nome,rotuloDe(b,''));
  };
  for(const b of summary.broadcasts||[])addEspnPt(b);
  for(const b of ((summary.header||{}).competitions||[])[0]?.broadcasts||[])addEspnPt(b);
  // 3) Reforços EM PARALELO (antes era sequencial: busca web 4,5s + ESPN EN
  //    estourava o teto de 5s da partida e zerava a transmissão inteira).
  const buscaWeb=Promise.race([canaisBrasilWeb(base).catch(()=>[]),
    new Promise(r=>setTimeout(()=>r([]),4000))]);
  const buscaEn=(SPORTS[sport]&&SPORTS[sport].espn)
    ?fetchJson(`https://site.api.espn.com/apis/site/v2/sports/${SPORTS[sport].espn}/${league}/summary?event=${encodeURIComponent(id)}&lang=en&region=us`,10*60*1000,3000).catch(()=>null)
    :Promise.resolve(null);
  const [brWeb,en]=await Promise.all([buscaWeb,buscaEn]);
  /* Com regra de direitos, a busca web só CONFIRMA detentor da lista
     (página velha cita canal que já perdeu o direito, ex.: ESPN na
     LaLiga 2026/27). Sem regra, a web é a fonte do canal brasileiro. */
  const detentores=new Set(direitosBr(sport,league).map(c=>normNome(c.nome)));
  for(const c of brWeb)
    if(!detentores.size||detentores.has(normNome(c.nome)))add(c.nome,c.rotulo);
  if(en){
    for(const b of en.broadcasts||[])add((b.media||{}).shortName||(b.media||{}).name,rotuloDe(b,'us'));
    for(const b of ((en.header||{}).competitions||[])[0]?.broadcasts||[])
      add((b.media||{}).shortName,rotuloDe(b,'us'));
  }
  for(const t of tv365||[]){
    const nome=typeof t==='string'?t:t.nome;
    add(nome,(t&&t.rotulo)||rotuloCanal365(nome,sport,league));
  }
  if(base.broadcast)for(const n of base.broadcast.split('·'))
    add(n.trim(),rotuloCanal365(n.trim(),sport,league));
  /* mesmo nome dos dois lados: fica só o Brasil */
  const nomesBr=new Set(canais.filter(c=>/Brasil/.test(c.rotulo)).map(c=>normNome(c.nome)));
  const limpos=canais.filter(c=>/Brasil/.test(c.rotulo)||!nomesBr.has(normNome(c.nome)));
  /* Brasil primeiro, igual ao interno */
  limpos.sort((a,b)=>(/Brasil/.test(b.rotulo)?1:0)-(/Brasil/.test(a.rotulo)?1:0));
  return limpos.slice(0,10);
}

/* Forma recente p/ projeções — NUNCA vazia por falta de dado numa fonte só.
   Cadeia: ESPN (temporada atual + anteriores, qualquer competição do
   calendário do time) -> 365scores (busca pelo nome, janelas de 30 dias)
   -> TheSportsDB (últimos eventos). Forma recente sempre entra. */
const SPORT365={futebol:1,basquete:2,tenis:3,hoquei:4,handebol:5,'futebol-americano':6,beisebol:7,volei:8,rugby:9};
const normNome=s=>(s||'').toLowerCase().replace(/ł/g,'l').replace(/đ/g,'d').replace(/ø/g,'o').replace(/æ/g,'ae').replace(/ß/g,'ss').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9 ]/g,' ').replace(/\s+/g,' ').trim();
function rowsEspn(events,teamId,league){
  return (events||[]).filter(e=>{const c=(e.competitions||[])[0]||{};return c.status&&c.status.type&&c.status.type.completed;})
    .map(e=>{
      const c=(e.competitions||[])[0];const cs=c.competitors||[];
      const me=cs.find(x=>String(x.team.id)===String(teamId))||{};
      const op=cs.find(x=>String(x.team.id)!==String(teamId))||{};
      const gf=Number(me.score&&me.score.value!=null?me.score.value:me.score);
      const ga=Number(op.score&&op.score.value!=null?op.score.value:op.score);
      const casa=cs.find(x=>x.homeAway==='home')||me, fora=cs.find(x=>x.homeAway==='away')||op;
      const lado=x=>({id:String((x.team||{}).id||''),name:(x.team||{}).displayName||'',
        abbr:(x.team||{}).abbreviation||'',
        logo:((x.team||{}).logos&&x.team.logos[0]&&x.team.logos[0].href)||'',
        score:Number(x.score&&x.score.value!=null?x.score.value:x.score)});
      /* id+liga+times: tocar na partida passada no Confronto abre ela */
      return {id:String(e.id||''),league:league||'',date:e.date,gf:isNaN(gf)?null:gf,ga:isNaN(ga)?null:ga,home:me.homeAway==='home',
        opp:(op.team||{}).displayName||'',oppId:String((op.team||{}).id||''),oppLogo:((op.team||{}).logos&&op.team.logos[0]&&op.team.logos[0].href)||'',
        casa:lado(casa),fora:lado(fora),
        result:gf>ga?'V':gf<ga?'D':'E',fonte:'ESPN'};
    }).filter(r=>r.gf!==null&&r.ga!==null);
}
async function recent365(sport,name,compId){
  /* handebol/vôlei: o id do time já é o competitor do 365 — usa direto,
     sem depender da busca por nome (que volta vazia com "(F)") */
  let comp=compId?{id:compId}:null;
  if(!comp){
    if(!name||name==='—')return [];
    const alvo=normNome(nomeLimpoBusca(name));
    for(const q of variantesBusca(name)){
      const busca=await fetchJson(`https://webws.365scores.com/web/search/?appTypeId=5&langId=31&timezoneName=America/Boa_Vista&query=${encodeURIComponent(q)}`,60*60*1000,3500).catch(()=>({competitors:[]}));
      const cand=(busca.competitors||[]).filter(c=>c.sportId===SPORT365[sport]);
      comp=cand.find(c=>normNome(nomeLimpoBusca(c.name))===alvo)
        ||cand.find(c=>alvo.includes(normNome(nomeLimpoBusca(c.name)))
          ||normNome(nomeLimpoBusca(c.name)).includes(alvo))
        ||(q===nomeLimpoBusca(name)?cand[0]:null);
      if(comp)break;
    }
    if(!comp)return [];
  }
  const fmt=d=>`${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()}`;
  const rows=[];
  for(let lote=0;lote<3&&rows.length<8;lote++){ // até 540 dias pra trás se precisar
  const janelas=[];
  for(let i=lote*6;i<lote*6+6;i++){const fim=new Date(Date.now()-i*30*864e5);const ini=new Date(fim.getTime()-30*864e5);
    janelas.push([ini,fim]);}
  const partes=await Promise.allSettled(janelas.map(([ini,fim])=>fetchJson(
    `https://webws.365scores.com/web/games/?appTypeId=5&langId=31&timezoneName=America/Boa_Vista&competitors=${comp.id}&startDate=${fmt(ini)}&endDate=${fmt(fim)}`,30*60*1000,3500)));
  for(const parte of partes){
    if(parte.status!=='fulfilled')continue;
    for(const g of parte.value.games||[]){
      const h=g.homeCompetitor||{},a=g.awayCompetitor||{};
      if(h.score==null||a.score==null||h.score<0||a.score<0)continue; // só encerrado
      /* jogo de hoje ainda rolando não é "última partida" */
      if(!/fim|encerrad|final/i.test((g.statusText||'')+' '+(g.shortStatusText||''))
        &&Date.now()-new Date(g.startTime).getTime()<5*3600e3)continue;
      const souCasa=String(h.id)===String(comp.id);
      const gf=souCasa?h.score:a.score,ga=souCasa?a.score:h.score;
      rows.push({id:'365-'+g.id,league:g.competitionDisplayName||'',date:g.startTime,gf,ga,home:souCasa,
        opp:souCasa?a.name:h.name,oppId:String((souCasa?a:h).id||''),
        casa:{id:String(h.id||''),name:h.name||'',abbr:'',logo:'',score:h.score},
        fora:{id:String(a.id||''),name:a.name||'',abbr:'',logo:'',score:a.score},
        result:gf>ga?'V':gf<ga?'D':'E',fonte:'365scores'});
    }
  }
  }
  return rows;
}
/* Recentes pelo Sofascore (handebol/vôlei): últimos jogos do time quando
   o 365 não entrega — últimas 10 nunca vazias havendo fonte. */
async function recentSofascore(sport,name){
  if(sport!=='handebol'&&sport!=='volei')return [];
  const UA_DESKTOP={'User-Agent':'Mozilla/5.0'};
  for(const e of (await timesSofascore(sport,name)).slice(0,2)){
    const j=await fetchJson(`https://www.sofascore.com/api/v1/team/${e.id}/events/last/0`,
      30*60*1000,4500,UA_DESKTOP).catch(()=>({events:[]}));
    const rows=(j.events||[]).filter(ev=>ev.status&&ev.status.type==='finished'
      &&ev.homeScore&&ev.homeScore.display!=null&&ev.awayScore&&ev.awayScore.display!=null)
      .map(ev=>{
        const souCasa=String(ev.homeTeam.id)===String(e.id);
        const gf=souCasa?ev.homeScore.display:ev.awayScore.display;
        const ga=souCasa?ev.awayScore.display:ev.homeScore.display;
        const lado=t=>({id:String(t.id||''),name:t.name||'',abbr:t.nameCode||'',logo:'',
          score:t===ev.homeTeam?ev.homeScore.display:ev.awayScore.display});
        return {id:'',league:(ev.tournament||{}).name||'',
          date:new Date(ev.startTimestamp*1000).toISOString(),gf,ga,home:souCasa,
          opp:souCasa?ev.awayTeam.name:ev.homeTeam.name,
          oppId:String((souCasa?ev.awayTeam:ev.homeTeam).id||''),oppLogo:'',
          casa:lado(ev.homeTeam),fora:lado(ev.awayTeam),
          result:gf>ga?'V':gf<ga?'D':'E',fonte:'Sofascore'};
      });
    if(rows.length)return rows;
  }
  return [];
}
async function recentTsdb(name){
  if(!name||name==='—')return [];
  const j=await fetchJson(`https://www.thesportsdb.com/api/v1/json/123/searchteams.php?t=${encodeURIComponent(nomeLimpoBusca(name))}`,60*60*1000,3500).catch(()=>({teams:null}));
  const t=(j.teams||[])[0];if(!t)return [];
  const e=await fetchJson(`https://www.thesportsdb.com/api/v1/json/123/eventslast.php?id=${t.idTeam}`,30*60*1000,3500).catch(()=>({results:null}));
  return (e.results||[]).filter(x=>x.intHomeScore!=null&&x.intAwayScore!=null).map(x=>{
    const souCasa=String(x.idHomeTeam)===String(t.idTeam);
    const gf=Number(souCasa?x.intHomeScore:x.intAwayScore),ga=Number(souCasa?x.intAwayScore:x.intHomeScore);
    return {date:x.dateEvent,gf,ga,home:souCasa,opp:souCasa?x.strAwayTeam:x.strHomeTeam,oppId:'',
      result:gf>ga?'V':gf<ga?'D':'E',fonte:'TheSportsDB'};
  });
}
const recentEmAndamento=new Map(); // mesmo time pedido 2x = uma busca só
async function teamRecent(sport,league,teamId,name){
  const key=`recent5:${sport}:${league}:${teamId}:${normNome(name)}`;
  const hit=cacheGet(key);if(hit)return hit;
  if(recentEmAndamento.has(key))return recentEmAndamento.get(key);
  const trabalho=(async()=>{
    const estado={rows:[],fontes:[]};
    const juntar=(novas,fonte)=>{if(novas&&novas.length){
      if(!estado.fontes.includes(fonte))estado.fontes.push(fonte);
      estado.rows=estado.rows.concat(novas);}};
    const buscar=async()=>{
      const temEspn=SPORTS[sport]&&SPORTS[sport].espn&&teamId;
      if(temEspn){
        /* Temporadas em PARALELO com timeout curto por fonte — antes era
           sequencial (4 temporadas + 14 ligas x 9s) e a Análise ficava
           presa no carregando por mais de 45s. */
        const ano=new Date().getFullYear();
        const partes=await Promise.allSettled([null,ano-1].map(season=>
          espn(sport,league,`teams/${teamId}/schedule${season?`?season=${season}`:''}`,10*60*1000,3500)));
        for(const parte of partes)
          if(parte.status==='fulfilled')juntar(rowsEspn(parte.value.events,teamId,league),'ESPN');
      }
      if(estado.rows.length<8&&temEspn){
        // mesmo time em outra competição da ESPN, tudo em paralelo
        const outras=SPORTS[sport].leagues.slice(0,14).map(l=>l[0]).filter(l=>l!==league);
        const partes=await Promise.allSettled(outras.map(outraLiga=>
          espn(sport,outraLiga,`teams/${teamId}/schedule`,10*60*1000,3000)));
        partes.forEach((parte,i)=>{
          if(parte.status==='fulfilled')juntar(rowsEspn(parte.value.events,teamId,outras[i]),'ESPN');});
      }
      if(estado.rows.length<8&&(name||teamId)){
        /* 365scores (por id no handebol/vôlei), Sofascore e TheSportsDB
           ao mesmo tempo — últimas 10 buscando em todo canto */
        const id365=(sport==='handebol'||sport==='volei')&&teamId?teamId:null;
        const [r365,rsofa,rts]=await Promise.allSettled([
          recent365(sport,name,id365),recentSofascore(sport,name),recentTsdb(name)]);
        if(r365.status==='fulfilled')juntar(r365.value,'365scores');
        if(rsofa.status==='fulfilled')juntar(rsofa.value,'Sofascore');
        if(rts.status==='fulfilled')juntar(rts.value,'TheSportsDB');
      }
    };
    /* Teto duro de ~7s: responde com o que já tiver (a projeção nunca fica
       vazia — amostra curta é puxada pra média do esporte no cliente — e
       nunca infinita). O que chegar depois entra no cache da fonte. */
    let estourou=false;
    await Promise.race([buscar(),new Promise(r=>setTimeout(()=>{estourou=true;r();},7000))]);
    /* dedupe entre fontes: mesmo adversário+placar em até 36h é o mesmo
       jogo (365 no fuso daqui, Sofascore em UTC virando o dia) */
    const rows=[];const idsVistos=new Set();
    for(const r of estado.rows.slice().sort((a,b)=>new Date(a.date)-new Date(b.date))){
      if(r.id&&idsVistos.has(r.id))continue; // mesmo jogo, janela/fonte repetida
      const chave=normNome(nomeLimpoBusca(r.opp)).replace(/ /g,'')+'|'+r.gf+'x'+r.ga;
      const tokens=normNome(nomeLimpoBusca(r.opp)).split(' ').filter(w=>w.length>=4);
      if(rows.some(x=>x.gf===r.gf&&x.ga===r.ga
        &&Math.abs(new Date(x.date)-new Date(r.date))<36*3600e3
        &&(x._chave===chave||x._chave.endsWith(chave)||chave.endsWith(x._chave)
          ||tokens.some(w=>x._tokens.some(w2=>w===w2||(w.length>=5&&w2.length>=5&&(w.startsWith(w2)||w2.startsWith(w))))))))continue;
      if(r.id)idsVistos.add(r.id);
      rows.push({...r,_chave:chave,_tokens:tokens});
    }
    rows.forEach(r=>{delete r._chave;delete r._tokens;});
    const rowsFinal=rows.slice(-20);
    const out={recent:rowsFinal,fontes:estado.fontes};
    // estourou o teto: cache curto pra tentar de novo logo; completo: 10min
    return cacheSet(key,out,estourou?60*1000:(rowsFinal.length?10*60*1000:60*1000));
  })();
  recentEmAndamento.set(key,trabalho);
  try{return await trabalho;}finally{recentEmAndamento.delete(key);}
}


/* ---------------- projeção individual por jogador (Premium) ----------------
   Forma recente + média da temporada + minutos + confronto direto contra
   o adversário + mando, cruzados por jogador dos dois times. Fonte:
   gamelog da ESPN (esportes ESPN, incl. tênis) e médias da temporada do
   Sofascore (handebol/vôlei, quando o elenco vem de lá — id prefixado
   's'). Sem amostra na fonte, o cliente distribui por posição. */
const numStat=v=>{
  if(v==null)return null;
  const s=String(v).trim();
  if(!s||s==='-'||s==='--')return null;
  const feito=s.match(/^(-?\d+(?:\.\d+)?)\s*-\s*\d+(?:\.\d+)?$/); // "7-16" = feitos-tentados
  if(feito)return Number(feito[1]);
  const n=parseFloat(s.replace('%','').replace(',','.'));
  return isNaN(n)?null:n;
};
function projetarSerie(jogos){ // jogos: [{data,oppId,casa,stats:{nome:valor}}] cronológico
  const nomes=new Set();
  for(const j of jogos)for(const k of Object.keys(j.stats))nomes.add(k);
  const media=(lista,k)=>{
    const vs=lista.map(j=>j.stats[k]).filter(v=>v!=null);
    return vs.length?vs.reduce((a,b)=>a+b,0)/vs.length:null;};
  const ult5=jogos.slice(-5),ult10=jogos.slice(-10);
  const stats={};
  for(const k of nomes){
    if(/pct|percentage/i.test(k))continue;
    const temporada=media(jogos,k),recente=media(ult5,k),dez=media(ult10,k);
    if(temporada==null)continue;
    /* forma recente manda, temporada segura a amostra */
    let proj=recente!=null&&dez!=null?0.45*recente+0.25*dez+0.30*temporada:temporada;
    stats[k]={temporada:+temporada.toFixed(2),
      ult5:recente!=null?+recente.toFixed(2):null,proj:+proj.toFixed(2)};
  }
  return stats;
}
async function gamelogEspn(sport,league,athleteId,oppId,casa){
  const espnSport=(SPORTS[sport]||{}).espn;if(!espnSport||!athleteId)return null;
  const j=await fetchJson(
    `https://site.web.api.espn.com/apis/common/v3/sports/${espnSport}/${league}/athletes/${athleteId}/gamelog`,
    30*60*1000,4500).catch(()=>null);
  if(!j||!j.names||!j.seasonTypes)return null;
  const eventos=j.events||{};
  const jogos=[];
  for(const st of j.seasonTypes)for(const cat of st.categories||[])
    for(const ev of cat.events||[]){
      const info=eventos[ev.eventId]||{};
      const stats={};
      (j.names||[]).forEach((nome,i)=>{const v=numStat((ev.stats||[])[i]);if(v!=null)stats[nome]=v;});
      if(!Object.keys(stats).length)continue;
      jogos.push({data:info.gameDate||'',oppId:String((info.opponent||{}).id||''),
        casa:info.atVs==='vs',stats});
    }
  jogos.sort((a,b)=>new Date(a.data)-new Date(b.data));
  /* só a temporada corrente (últimos 12 meses) pra forma não misturar ano velho */
  const corte=Date.now()-370*864e5;
  const recentes=jogos.filter(j2=>!j2.data||new Date(j2.data).getTime()>=corte);
  const amostra=recentes.length>=3?recentes:jogos.slice(-20);
  if(!amostra.length)return null;
  const stats=projetarSerie(amostra);
  /* confronto direto + mando: ajuste pequeno e só com amostra */
  const contra=amostra.filter(j2=>oppId&&j2.oppId===String(oppId));
  const mando=amostra.filter(j2=>j2.casa===!!casa);
  for(const k of Object.keys(stats)){
    const mediaDe=lista=>{
      const vs=lista.map(j2=>j2.stats[k]).filter(v=>v!=null);
      return vs.length?vs.reduce((a,b)=>a+b,0)/vs.length:null;};
    const vsOpp=contra.length?mediaDe(contra):null;
    const vsMando=mando.length>=3?mediaDe(mando):null;
    if(vsOpp!=null)stats[k].contra=+vsOpp.toFixed(2);
    let proj=stats[k].proj;
    if(vsOpp!=null)proj=proj*0.85+vsOpp*0.15;
    if(vsMando!=null)proj=proj*0.9+vsMando*0.1;
    stats[k].proj=+proj.toFixed(2);
  }
  const minutos=stats.minutes||stats.minutesPlayed||null;
  return {jogos:amostra.length,fonte:'ESPN',
    minutos:minutos?{temporada:minutos.temporada,ult5:minutos.ult5,proj:minutos.proj}:null,
    stats};
}
async function mediasSofascore(playerId){
  const UA_DESKTOP={'User-Agent':'Mozilla/5.0'};
  const temporadas=await fetchJson(
    `https://www.sofascore.com/api/v1/player/${playerId}/statistics/seasons`,
    24*3600*1000,4500,UA_DESKTOP).catch(()=>null);
  const ligas=(temporadas&&temporadas.uniqueTournamentSeasons)||[];
  for(const liga of ligas.slice(0,3)){
    const season=(liga.seasons||[])[0];if(!season)continue;
    const j=await fetchJson(
      `https://www.sofascore.com/api/v1/player/${playerId}/unique-tournament/${liga.uniqueTournament.id}/season/${season.id}/statistics/overall`,
      6*3600*1000,4500,UA_DESKTOP).catch(()=>null);
    const st=j&&j.statistics;
    if(!st||!st.appearances)continue;
    const stats={};
    for(const [k,v] of Object.entries(st)){
      if(typeof v!=='number'||/percentage|^id$/.test(k))continue;
      const media=v/st.appearances;
      if(media>0)stats[k]={temporada:+media.toFixed(2),ult5:null,proj:+media.toFixed(2)};
    }
    if(Object.keys(stats).length)
      return {jogos:st.appearances,fonte:'Sofascore',minutos:null,stats};
  }
  return null;
}
async function projecoesJogadores(sport,league,homeId,awayId,idsHome,idsAway){
  const um=async(id,oppId,casa)=>{
    const cru=String(id||'').trim();if(!cru)return null;
    try{
      if(cru.startsWith('s'))return await mediasSofascore(cru.slice(1));
      if(sport==='handebol'||sport==='volei')return null; // id 365 não é Sofascore
      return await gamelogEspn(sport,league,cru,oppId,casa);
    }catch(e){return null;}
  };
  const [casa,fora]=await Promise.all([
    Promise.all((idsHome||[]).slice(0,16).map(id=>um(id,awayId,true))),
    Promise.all((idsAway||[]).slice(0,16).map(id=>um(id,homeId,false)))]);
  const montar=(ids,lista)=>Object.fromEntries((ids||[]).slice(0,16)
    .map((id,i)=>[String(id).replace(/^s/,''),lista[i]]).filter(([,v])=>v));
  return {casa:montar(idsHome,casa),fora:montar(idsAway,fora)};
}

/* ---------------- tabelas / clube / busca ---------------- */
async function getStandings(sport,league){
  const j=await fetchJson(`https://site.api.espn.com/apis/v2/sports/${SPORTS[sport].espn}/${league}/standings?lang=pt&region=br`,5*60*1000);
  const groups=[];
  /* ESPN manda o nome do grupo truncado ("Premiership da Inglaterra
     2026/2"); a abreviação traz a temporada inteira ("2026/2027") */
  const nomeGrupo=(node,name)=>{
    let n=name||node.name||'';
    const abrev=String(node.abbreviation||'');
    if(/\d{4}\/\d$/.test(n)){
      const m=abrev.match(/^(\d{4})\/(\d{4})$/);
      n=m?n.replace(/\d{4}\/\d$/,m[1]+'/'+m[2].slice(2))
        :n.replace(/(\d{4})\/(\d)$/,(t,y,d)=>y+'/'+String(Number(y)+1).slice(2));
    }
    return n;
  };
  const walk=(node,name)=>{
    if(node.standings&&node.standings.entries){
      groups.push({name:nomeGrupo(node,name), entries:node.standings.entries.map(e=>({
        team:{id:String(e.team.id),name:e.team.displayName,logo:(e.team.logos&&e.team.logos[0]&&e.team.logos[0].href)||''},
        stats:Object.fromEntries((e.stats||[]).map(s=>[s.name,s.displayValue])) }))});
    }
    (node.children||[]).forEach(c=>walk(c,c.name));
  };
  walk(j,j.name);
  const leagueName=((SPORTS[sport]||{}).leagues||[]).find(l=>l[0]===league)?.[1]||j.name||league;
  return { groups, leagueName, leagueLogo:await logoLiga(sport,league,leagueName) };
}
async function getTeam(sport,league,id,season){
  const [teamJ,schedJ,rosterJ,newsJ]=await Promise.allSettled([
    espn(sport,league,`teams/${id}`,10*60*1000),
    espn(sport,league,`teams/${id}/schedule${season?`?season=${season}`:''}`,5*60*1000),
    espn(sport,league,`teams/${id}/roster${season?`?season=${season}`:''}`,10*60*1000),
    espn(sport,league,`news?limit=15`,10*60*1000),
  ]);
  const t=(teamJ.status==='fulfilled'&&teamJ.value.team)||{};
  let events=(schedJ.status==='fulfilled'&&schedJ.value.events)||[];
  if(!events.length){ // virada de ano: temporada atual pode vir vazia na fonte
    const ano=new Date().getFullYear();
    for(const cand of [season?season-1:ano-1,season?season+1:ano,ano-2]){
      try{const j=await espn(sport,league,`teams/${id}/schedule?season=${cand}`,5*60*1000);
        if(j.events&&j.events.length){events=j.events;break;}}catch(e){}
    }
  }
  const nomeLiga=((SPORTS[sport]||{}).leagues||[]).find(l=>l[0]===league)?.[1]||league;
  const logoDaLiga=await Promise.race([logoLiga(sport,league,nomeLiga),
    new Promise(r=>setTimeout(()=>r(''),700))]);
  const matches=events.map(ev=>matchOf(ev,sport,league,nomeLiga,0,logoDaLiga));
  const roster=((rosterJ.status==='fulfilled'&&rosterJ.value.athletes)||[]).map(a=>({
    id:String(a.id),name:a.displayName,position:posPt(sport,(a.position||{}).abbreviation||''),grupo:grupoPos(sport,(a.position||{}).abbreviation||''),jersey:a.jersey||'',
    age:a.age||null,height:a.displayHeight||'',weight:a.displayWeight||'',
    headshot:(a.headshot||{}).href||'', nationality:(a.citizenship||a.birthPlace&&a.birthPlace.country)||'',
    salary:(a.contract&&a.contract.salary)||null, status:(a.status||{}).name||''}));
  const nameLow=(t.displayName||'').toLowerCase();
  const news=(((newsJ.status==='fulfilled'&&newsJ.value.articles)||[])
    .filter(a=>(a.headline+' '+(a.description||'')).toLowerCase().includes(nameLow.split(' ').pop())))
    .slice(0,10).map(a=>({headline:a.headline,description:a.description||'',published:a.published,
      link:((a.links||{}).web||{}).href||'',source:'ESPN'}));
  return { team:{id:String(t.id||id),name:t.displayName||'',logo:(t.logos&&t.logos[0]&&t.logos[0].href)||'',
      venue:(t.venue&&t.venue.fullName)||'', location:t.location||'', color:t.color||'',
      record:((t.record||{}).items&&t.record.items[0]&&t.record.items[0].summary)||'',
      standingSummary:t.standingSummary||'', links:(t.links||[]).map(l=>({text:l.text,href:l.href}))},
    matches, roster, news, season:season||null };
}
async function searchAll(q){
  const out=[];
  /* ESPN: busca nos elencos de times das ligas principais (cache 1h) */
  const ligasBusca=[['futebol','bra.1'],['futebol','eng.1'],['futebol','esp.1'],['basquete','nba'],['futebol-americano','nfl'],['hoquei','nhl'],['beisebol','mlb']];
  const ql=q.toLowerCase();
  /* TheSportsDB em paralelo com a ESPN, não depois dela */
  const tsdbTimes=fetchJson(`https://www.thesportsdb.com/api/v1/json/123/searchteams.php?t=${encodeURIComponent(q)}`,10*60*1000).catch(()=>({teams:null}));
  const tsdbJogadores=fetchJson(`https://www.thesportsdb.com/api/v1/json/123/searchplayers.php?p=${encodeURIComponent(q)}`,10*60*1000).catch(()=>({player:null}));
  await Promise.allSettled(ligasBusca.map(async ([sport,league])=>{
    const j=await espn(sport,league,'teams?limit=100',60*60*1000);
    const teams=((((j.sports||[])[0]||{}).leagues||[])[0]||{}).teams||[];
    for(const t of teams){const tm=t.team||t;
      if((tm.displayName||'').toLowerCase().includes(ql)){
        const rot=(SPORTS[sport].leagues.find(l=>l[0]===league)||[])[1]||league;
        out.push({kind:'team',name:tm.displayName,league,leagueLabel:rot,sport,logo:(tm.logos&&tm.logos[0]&&tm.logos[0].href)||'',id:String(tm.id),country:''});}}
  }));
  const j=await tsdbTimes;
  const LIGA_PT={'Brazilian Serie A':'Brasileirão Série A','Brazilian Serie B':'Brasileirão Série B','English Premier League':'Premier League','Spanish La Liga':'La Liga','Italian Serie A':'Serie A (Itália)','German Bundesliga':'Bundesliga','French Ligue 1':'Ligue 1'};
  for(const t of (j.teams||[]).slice(0,12)){
    if(out.some(x=>x.kind==='team'&&normNome(x.name)===normNome(t.strTeam)))continue; // sem duplicar o que a ESPN já trouxe
    out.push({kind:'team',name:t.strTeam,league:t.strLeague||'',leagueLabel:LIGA_PT[t.strLeague]||t.strLeague||'',
    sport:t.strSport||'',logo:t.strBadge||'',id:String(t.idTeam),tsdb:true,country:t.strCountry||''});}
  const p=await tsdbJogadores;
  for(const pl of (p.player||[]).slice(0,8)) out.push({kind:'player',name:pl.strPlayer,team:pl.strTeam||'',
    sport:pl.strSport||'',logo:pl.strCutout||pl.strThumb||'',id:String(pl.idPlayer),tsdb:true});
  return { results:out };
}
/* Ficha do jogador buscando em TODO canto, nunca vazia: contexto da tela
   (clube/posição/número que já sabemos), ESPN (busca + atleta), 365scores,
   TheSportsDB, Wikipédia PT/EN. Campo que não existe em nenhum canto é
   omitido no cliente — nada de "Sem dados". */
async function getPlayer(name,ctx={}){
  const alvo=normNome(name);
  const player={name,team:ctx.team||'',position:traduzPosicao(ctx.sport,ctx.position||''),number:ctx.number||'',
    nationality:'',born:'',age:'',birthplace:'',height:'',weight:'',photo:'',foot:'',
    description:'',signing:'',wage:'',career:[]};
  const preenche=(campo,valor)=>{if(campo==='position')valor=traduzPosicao(ctx.sport,valor);
    if(valor&&!player[campo])player[campo]=valor;};
  const espnSport=(SPORTS[ctx.sport]||{}).espn;
  const tarefas=[];
  // ESPN: pelo id da tela ou achando o atleta na busca da ESPN
  tarefas.push((async()=>{
    let id=ctx.id&&/^\d+$/.test(ctx.id)?ctx.id:'';
    if(!id){
      const j=await fetchJson(`https://site.web.api.espn.com/apis/search/v2?query=${encodeURIComponent(name)}&limit=5`,24*3600*1000,4000);
      for(const r of j.results||[])if(r.type==='player')
        for(const c of r.contents||[])
          if(normNome(c.displayName)===alvo){const m=String(c.uid||'').match(/a:(\d+)/);if(m)id=m[1];}
    }
    if(!id)return;
    const esportes=espnSport?[espnSport]:['soccer','basketball','football','hockey','baseball','rugby','tennis'];
    for(const esp of esportes){
      try{
        const a=await fetchJson(`https://sports.core.api.espn.com/v2/sports/${esp}/athletes/${id}?lang=pt&region=br`,24*3600*1000,4000);
        if(normNome(a.displayName||a.fullName||'')!==alvo)continue;
        preenche('position',(a.position||{}).displayName||'');
        preenche('number',a.jersey||'');
        preenche('nationality',a.citizenship||'');
        preenche('born',a.dateOfBirth?a.dateOfBirth.slice(0,10):'');
        preenche('age',a.age?String(a.age):'');
        preenche('height',a.displayHeight||'');
        preenche('weight',a.displayWeight||'');
        const bp=a.birthPlace||{};
        preenche('birthplace',[bp.city,bp.state,bp.country].filter(Boolean).join(', '));
        if(a.headshot&&a.headshot.href)preenche('photo',a.headshot.href);
        // clube atual pelo defaultTeam
        const ref=((a.defaultTeam||{}).$ref||'').replace('http://','https://');
        if(ref&&!player.team){
          try{const t=await fetchJson(ref,24*3600*1000,4000);
            preenche('team',t.displayName||t.name||'');}catch(e){}
        }
        return;
      }catch(e){}
    }
  })());
  // 365scores: clube, posição detalhada, nacionalidade, idade
  tarefas.push((async()=>{
    const q='appTypeId=5&langId=31&timezoneName=America/Boa_Vista&userCountryId=21';
    const j=await fetchJson(`https://webws.365scores.com/web/search/?${q}&query=${encodeURIComponent(name)}`,24*3600*1000,4000);
    const at=(j.athletes||[]).find(a=>normNome(a.shortName||a.name)===alvo||normNome(a.name)===alvo);
    if(!at)return;
    preenche('team',at.clubName||'');
    const d=await fetchJson(`https://webws.365scores.com/web/athletes/?${q}&athletes=${at.id}`,24*3600*1000,4000);
    const a=(d.athletes||[])[0]||{};
    preenche('position',(a.formationPosition||{}).name||(a.position||{}).name||'');
    preenche('nationality',a.nationalityName||'');
    preenche('age',a.age?String(a.age):'');
  })());
  // TheSportsDB
  tarefas.push((async()=>{
    const j=await fetchJson(`https://www.thesportsdb.com/api/v1/json/123/searchplayers.php?p=${encodeURIComponent(name)}`,24*3600*1000,4000);
    const p=(j.player||[]).find(x=>normNome(x.strPlayer)===alvo);
    if(!p)return;
    preenche('team',p.strTeam||'');preenche('position',p.strPosition||'');
    preenche('nationality',p.strNationality||'');preenche('born',p.dateBorn||'');
    preenche('birthplace',p.strBirthLocation||'');preenche('height',p.strHeight||'');
    preenche('weight',p.strWeight||'');preenche('number',p.strNumber||'');
    preenche('foot',p.strSide||'');preenche('signing',p.strSigning||'');
    preenche('wage',p.strWage||'');
    if(p.strCutout||p.strThumb)preenche('photo',p.strCutout||p.strThumb);
    if(p.strDescriptionEN)preenche('description',p.strDescriptionEN);
  })());
  await Promise.allSettled(tarefas);
  // Wikipédia PT, senão EN: resumo + foto
  let wiki=null;
  for(const lang of ['pt','en']){
    try{
      const w=await fetchJson(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(name.replace(/ /g,'_'))}`,24*3600*1000,4000);
      if(normNome(w.title||'')!==alvo)continue;
      if(w.extract){wiki={extract:w.extract,link:(w.content_urls&&w.content_urls.desktop&&w.content_urls.desktop.page)||''};}
      if(w.thumbnail)preenche('photo',w.thumbnail.source);
      if(wiki)break;
    }catch(e){}
  }
  if(!player.age&&player.born){
    const anos=Math.floor((Date.now()-new Date(player.born).getTime())/(365.25*24*3600*1000));
    if(anos>5&&anos<70)player.age=String(anos);
  }
  return {player,wiki};
}
/* valor de mercado — Transfermarkt público; falha = pending (cliente tenta a cada 5s) */
async function playerValue(name){
  const key='tmvalue:'+name.toLowerCase(); const hit=cacheGet(key); if(hit) return hit;
  try{
    const html=await fetchText(`https://www.transfermarkt.com.br/schnellsuche/ergebnis/schnellsuche?query=${encodeURIComponent(name)}&x=0&y=0`);
    const m=html.match(/€\s*([\d.,]+)\s*(mi|mil)/i);
    if(!m) return { pending:true };
    const v={ pending:false, value:`€ ${m[1]} ${m[2]}`, source:'Transfermarkt', checkedAt:Date.now() };
    return cacheSet(key,v,7*24*60*60*1000);
  }catch(e){ return { pending:true }; }
}
/* busca web pública de reserva: transmissão/árbitro (sem inventar) */
const CHANNELS=['Globo','SporTV','Premiere','ESPN','Disney+','TNT','HBO Max','Max','Record','CazéTV','Prime Video','Paramount+','SBT','Band','YouTube','Apple TV','NBA League Pass','NFL+','Star+','Combate','Nosso Futebol','Zapping','Sky Sports','TNT Sports','DAZN','beIN Sports','Peacock','Fox Sports','NBC','CBS','ABC','Sky','ITV','BBC'];
async function webInfo(q){
  const key='webinfo2:'+q.toLowerCase(); const hit=cacheGet(key); if(hit) return hit;
  // várias consultas (PT + EN + guia onde assistir); canal só entra se o
  // trecho mencionar o confronto ou a liga — nada de canal solto/inventado
  const consultas=[q, q.replace('onde assistir transmissão','onde assistir ao vivo TV streaming'),
    q+' how to watch TV channel'];
  const achados=new Set(); let fonte='';
  for(const consulta of [...new Set(consultas)]){
    try{
      const html=await fetchText(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(consulta)}`);
      const blocos=html.split(/result__body|result\s/).slice(1,14);
      for(const bloco of blocos){
        const texto=bloco.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
        if(/bet365|betano|betway|betfair|aposta/i.test(texto))continue;
        for(const c of CHANNELS)
          if(new RegExp('\\b'+c.replace(/[+]/g,'\\+')+'\\b','i').test(texto))achados.add(c);
      }
      if(achados.size){fonte='busca web pública';break;}
    }catch(e){}
  }
  const v={ channels:[...achados].slice(0,6), source:fonte||'busca web pública', checkedAt:Date.now() };
  return cacheSet(key,v,achados.size?6*3600*1000:30*60*1000);
}


/* Foto do jogador buscando em todo canto: ESPN headshot (muitas dão 404 no
   futebol), TheSportsDB (cutout/thumb) e Wikipédia PT/EN. Proxy no servidor
   pra não quebrar por hotlink; cache longo. */
const fotoCache=new Map();
const fotoEmAndamento=new Map();
async function baixarFoto(u){
  try{
    const r=await fetch(u,{headers:{'User-Agent':UA},signal:AbortSignal.timeout(4000)});
    const tipo=r.headers.get('content-type')||'';
    if(r.ok&&tipo.startsWith('image/'))
      return {bytes:Buffer.from(await r.arrayBuffer()),tipo};
  }catch(e){}
  return null;
}
async function resolverFoto(nome,id,sport){
  const chave=(sport||'')+'|'+(id||'')+'|'+normNome(nome);
  if(fotoCache.has(chave))return fotoCache.get(chave);
  if(fotoEmAndamento.has(chave))return fotoEmAndamento.get(chave);
  const trabalho=(async()=>{
    /* 1) Headshot ESPN direto pelo id (rápido). Antes o servidor buscava
       TheSportsDB + Wikipédia PT + EN em sequência antes de tentar a foto. */
    const diretas=[];
    if(id&&sport==='futebol')diretas.push(`https://a.espncdn.com/i/headshots/soccer/players/full/${id}.png`);
    if(id&&sport==='basquete')diretas.push(`https://a.espncdn.com/i/headshots/nba/players/full/${id}.png`);
    for(const u of diretas){const f=await baixarFoto(u);if(f)return f;}
    // 2) TheSportsDB, Wikipédia PT/EN e 365scores em paralelo, timeout curto
    const q365='appTypeId=5&langId=31&timezoneName=America/Boa_Vista&userCountryId=21';
    const buscas=await Promise.allSettled([
      fetchJson(`https://www.thesportsdb.com/api/v1/json/123/searchplayers.php?p=${encodeURIComponent(nome)}`,7*24*3600*1000,3500),
      fetchJson(`https://pt.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(nome.replace(/ /g,'_'))}`,7*24*3600*1000,3500),
      fetchJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(nome.replace(/ /g,'_'))}`,7*24*3600*1000,3500),
      fetchJson(`https://webws.365scores.com/web/search/?${q365}&query=${encodeURIComponent(nome)}`,7*24*3600*1000,3500)]);
    const urls=[];
    const alvo=normNome(nome);
    if(buscas[0].status==='fulfilled')
      /* Nome exato + esporte bastam: o idESPN do TheSportsDB às vezes é
         outro (ex.: Charly Alcaraz) e vetar por ele deixava o jogador
         nas iniciais mesmo com foto disponível. */
      for(const p of (buscas[0].value.player||[]).filter(p=>normNome(p.strPlayer)===alvo
        &&(sport!=='futebol'||/soccer/i.test(p.strSport||''))
        &&(sport!=='basquete'||/basketball/i.test(p.strSport||'')))){
        if(p.strCutout)urls.push(p.strCutout);if(p.strThumb)urls.push(p.strThumb);}
    for(const b of buscas.slice(1,3))
      if(b.status==='fulfilled'&&b.value.thumbnail&&normNome(b.value.title||'')===alvo)
        urls.push(b.value.thumbnail.source);
    if(buscas[3].status==='fulfilled'){
      const at=(buscas[3].value.athletes||[]).find(a=>normNome(a.shortName||a.name)===alvo||normNome(a.name)===alvo);
      if(at&&at.id&&at.imageVersion)
        urls.push(`https://imagecache.365scores.com/image/upload/f_png,w_192,h_192,c_limit,q_auto:eco,dpr_2,d_Athletes:default.png/v${at.imageVersion}/Athletes/${at.id}`);
    }
    /* Baixa as candidatas em paralelo e fica com a primeira que chegar:
       em sequência, cada 404/lentidão somava segundos de círculo vazio. */
    if(urls.length){
      const achada=await new Promise(resolve=>{
        let restantes=urls.length,pronto=false;
        for(const u of urls)baixarFoto(u).then(f=>{
          if(pronto)return;
          if(f){pronto=true;resolve(f);}
          else if(--restantes===0)resolve(null);
        });
      });
      if(achada)return achada;
    }
    return null;
  })();
  // teto geral: foto nunca segura a tela; sem foto cai nas iniciais
  const comTeto=Promise.race([trabalho,new Promise(r=>setTimeout(()=>r(null),8000))]);
  trabalho.then(f=>{if(f)fotoCache.set(chave,f);}).catch(()=>{}); // chegou atrasado, guarda pra próxima
  fotoEmAndamento.set(chave,comTeto);
  try{
    const achada=await comTeto;
    fotoCache.set(chave,achada);
    if(!achada)setTimeout(()=>fotoCache.delete(chave),10*60*1000); // falha tenta de novo em 10min
    return achada;
  }finally{fotoEmAndamento.delete(chave);}
}

/* Estatísticas de temporada do time (médias por jogo) p/ projeções por
   esporte: ESPN core API. Temporada atual pode estar vazia (ex.: Brasileirão
   em janeiro) — cai pra anterior. Cache longo: média de temporada muda devagar. */
async function teamSeasonStats(sport,league,teamId){
  const S=SPORTS[sport]; if(!S||!S.espn||!teamId) return {stats:{},games:0};
  const key=`teamstats:${sport}:${league}:${teamId}`;
  const hit=cacheGet(key); if(hit) return hit;
  let ano=new Date().getFullYear();
  try{const j=await espn(sport,league,`teams/${teamId}/statistics`,6*3600*1000,4000);
    if(j.season&&j.season.year)ano=j.season.year;}catch(e){}
  for(const y of [ano,ano-1,ano+1])for(const tipo of [2,1,3]){
    try{
      const j=await fetchJson(`https://sports.core.api.espn.com/v2/sports/${S.espn}/leagues/${league}/seasons/${y}/types/${tipo}/teams/${teamId}/statistics/0?lang=pt&region=br`,6*3600*1000,4000);
      const stats={};
      for(const c of ((j.splits||{}).categories||[]))for(const st of c.stats||[])
        if(typeof st.value==='number')stats[st.name]=st.value;
      const games=stats.appearances||stats.gamesPlayed||stats.teamGamesPlayed||0;
      if(games>0&&Object.keys(stats).length>5)
        return cacheSet(key,{stats,games,season:y},6*3600*1000);
    }catch(e){}
  }
  return cacheSet(key,{stats:{},games:0},30*60*1000);
}

/* ---------------- HTTP ---------------- */
const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
  '.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon'};
function send(res,code,body,type='application/json; charset=utf-8'){
  res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store'}); res.end(body);
}
async function handler(req,res){
  const url=new URL(req.url,'http://x'); const p=url.pathname; const q=url.searchParams;
  try{
    if(p==='/api/health') return send(res,200,JSON.stringify({ok:true,app:'JogaêScore',banco:conta.temBanco(),time:Date.now()}));
    if(p==='/api/sports'){
      /* montado uma vez e cacheado: montar logo de todas as ligas a cada
         abertura levava ~2,5s e segurava o boot do app */
      const sports=await dedupe('sports:montado',async()=>{
        const hit=cacheGet('sports:montado'); if(hit) return hit;
        const montado=await Promise.all(Object.entries(SPORTS).map(async ([id,s])=>({id,label:s.label,
          leagues:await Promise.all(s.leagues.map(async ([lid,name])=>({id:lid,name,
            logo:await Promise.race([logoLiga(id,lid,name),new Promise(r=>setTimeout(()=>r(''),2500))])})))})));
        return cacheSet('sports:montado',montado,6*3600*1000);
      });
      return send(res,200,JSON.stringify({sports}));
    }
    if(p==='/api/matches') return send(res,200,JSON.stringify(await getMatches(q.get('sport')||'futebol', q.get('date')||new Date().toISOString().slice(0,10))));
    if(p==='/api/match') return send(res,200,JSON.stringify(await getMatch(q.get('sport'),q.get('league'),q.get('id'))));
    if(p==='/api/team-stats') return send(res,200,JSON.stringify(await teamSeasonStats(q.get('sport'),q.get('league'),q.get('team'))));
    if(p==='/api/recent') return send(res,200,JSON.stringify(await teamRecent(q.get('sport'),q.get('league'),q.get('team'),q.get('name')||'')));
    if(p==='/api/player-projections') return send(res,200,JSON.stringify(await projecoesJogadores(
      q.get('sport'),q.get('league'),q.get('home'),q.get('away'),
      (q.get('idsHome')||'').split(',').filter(Boolean),
      (q.get('idsAway')||'').split(',').filter(Boolean))));
    if(p==='/api/feedback'&&req.method==='POST'){
      let corpo={};const partes=[];for await(const c of req)partes.push(c);
      try{corpo=JSON.parse(Buffer.concat(partes).toString()||'{}');}catch(e){corpo={};}
      const ip=(req.headers['x-forwarded-for']||'').split(',')[0].trim()||req.socket.remoteAddress;
      await conta.pronto();
      const r=await conta.registrarFeedback({...corpo,ip});
      return send(res,r&&r.erro?400:200,JSON.stringify(r));
    }
    if(p==='/api/standings') return send(res,200,JSON.stringify(await getStandings(q.get('sport'),q.get('league'))));
    if(p==='/api/team') return send(res,200,JSON.stringify(await getTeam(q.get('sport'),q.get('league'),q.get('id'),q.get('season'))));
    if(p==='/api/search') return send(res,200,JSON.stringify(await searchAll(q.get('q')||'')));
    if(p==='/api/player') return send(res,200,JSON.stringify(await getPlayer(q.get('name')||'',{id:q.get('id')||'',sport:q.get('sport')||'',team:q.get('team')||'',position:q.get('position')||'',number:q.get('number')||''})));
    if(p==='/api/player-value') return send(res,200,JSON.stringify(await playerValue(q.get('name')||'')));
    if(p==='/api/foto-jogador'){
      const foto=await resolverFoto(q.get('name')||'',q.get('id')||'',q.get('sport')||'');
      if(!foto)return send(res,404,'{}');
      res.writeHead(200,{'Content-Type':foto.tipo,'Cache-Control':'public, max-age=604800'});
      return res.end(foto.bytes);
    }
    if(p==='/api/logo-time'||p==='/api/logo-liga'){
      const nome=q.get('name')||'';
      const logo=p==='/api/logo-time'?await logoTime(nome)
        :await logoLiga(q.get('sport')||'',q.get('league')||nome,nome);
      if(!logo)return send(res,404,'{}');
      /* Serve os bytes pelo nosso servidor (igual foto de jogador): a
         imagem carrega mesmo se o CDN da fonte estiver bloqueado/lento
         na rede do celular. */
      try{
        const r=await fetch(logo,{headers:{'User-Agent':UA},signal:AbortSignal.timeout(6000)});
        if(!r.ok)throw new Error('HTTP '+r.status);
        const bytes=Buffer.from(await r.arrayBuffer());
        res.writeHead(200,{'Content-Type':r.headers.get('content-type')||'image/png',
          'Cache-Control':'public, max-age=604800'});
        return res.end(bytes);
      }catch(e){
        res.writeHead(302,{Location:logo,'Cache-Control':'public, max-age=3600'});
        return res.end();
      }
    }
    if(p==='/api/webinfo') return send(res,200,JSON.stringify(await webInfo(q.get('q')||'')));
    if(p.startsWith('/api/conta/')){
      let corpo={};
      if(req.method==='POST'){const partes=[];for await(const c of req)partes.push(c);
        try{corpo=JSON.parse(Buffer.concat(partes).toString()||'{}');}catch(e){corpo={};}}
      const ip=(req.headers['x-forwarded-for']||'').split(',')[0].trim()||req.socket.remoteAddress;
      const token=(req.headers.authorization||'').replace(/^Bearer\s+/i,'')||corpo.token||q.get('token');
      const ops={'/api/conta/cadastro':()=>conta.cadastrar({...corpo,ip}),
        '/api/conta/verificar':()=>conta.verificarEmail(corpo),
        '/api/conta/entrar':()=>conta.entrar(corpo),
        '/api/conta/status':()=>conta.status(token),
        '/api/conta/sair':()=>conta.sair(token),
        '/api/conta/assinar':()=>conta.assinar(token)};
      if(!ops[p]) return send(res,404,JSON.stringify({erro:'Rota não encontrada.'}));
      await conta.pronto();
      const r=await ops[p]();
      return send(res,r&&r.erro?400:200,JSON.stringify(r));
    }
    /* estáticos (flat, igual Torre Maluca) */
    const file=p==='/'?'index.html':p.slice(1);
    if(!/^[a-zA-Z0-9._-]+$/.test(file)) return send(res,404,'{}');
    if(/^(contas\.json|conta\.js|index\.js|smoke\.js|package\.json)$/.test(file)) return send(res,404,'{}'); // nunca servir dado/código do servidor
    const fp=path.join(__dirname,file);
    if(fs.existsSync(fp)&&fs.statSync(fp).isFile()){
      return send(res,200,fs.readFileSync(fp),MIME[path.extname(fp)]||'application/octet-stream');
    }
    return send(res,200,fs.readFileSync(path.join(__dirname,'index.html')),'text/html; charset=utf-8');
  }catch(e){
    return send(res,502,JSON.stringify({error:String(e&&e.message||e)}));
  }
}
if(require.main===module){
  http.createServer(handler).listen(PORT,()=>console.log('JogaêScore em http://localhost:'+PORT));
}
module.exports=handler;
