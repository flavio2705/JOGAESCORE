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
  rugby: { label: 'Rugby', espn: 'rugby', leagues: [['164205','Top 14'],['270559','Premiership'],['242041','URC']] },
  volei: { label: 'Vôlei', espn: null, tsdb: 'Volleyball', leagues: [] },
};

/* ---------------- cache ---------------- */
const cache = new Map();
function cacheGet(k){ const e=cache.get(k); if(!e) return null; if(Date.now()>e.exp){cache.delete(k);return null;} return e.v; }
function cacheSet(k,v,ttlMs){ if(ttlMs>0) cache.set(k,{v,exp:Date.now()+ttlMs}); return v; }

const lastGood = new Map(); // última resposta boa por URL: liga que falha não some da lista
async function fetchJson(url, ttlMs=30000){
  const hit = cacheGet(url); if(hit) return hit;
  try{
    const r = await fetch(url,{headers:{'User-Agent':UA,'Accept':'application/json'},signal:AbortSignal.timeout(9000)});
    if(!r.ok) throw new Error('HTTP '+r.status+' '+url);
    const j = await r.json();
    lastGood.set(url,j);
    return cacheSet(url,j,ttlMs);
  }catch(e){
    if(lastGood.has(url)) return lastGood.get(url); // serve a última boa, sem piscar/sumir
    throw e;
  }
}
async function fetchText(url, ttlMs=0){
  const hit = cacheGet(url); if(hit) return hit;
  const r = await fetch(url,{headers:{'User-Agent':UA,'Accept-Language':'pt-BR,pt;q=0.9,en;q=0.8'},signal:AbortSignal.timeout(9000)});
  if(!r.ok) throw new Error('HTTP '+r.status);
  const t = await r.text();
  return cacheSet(url,t,ttlMs);
}
const espn = (sport,league,rest,ttl)=>fetchJson(
  `https://site.api.espn.com/apis/site/v2/sports/${SPORTS[sport].espn}/${league}/${rest}`+
  (rest.includes('?')?'&':'?')+'lang=pt&region=br', ttl);

/* ---------------- normalização ---------------- */
function teamOf(c){
  const t=c.team||{};
  return { id:String(t.id||''), name:t.displayName||t.name||'—', short:t.shortDisplayName||t.abbreviation||'',
    abbr:t.abbreviation||'', logo:(t.logos&&t.logos[0]&&t.logos[0].href)||t.logo||'',
    score:(()=>{const v=(c.score&&typeof c.score==='object')?(c.score.value!=null?c.score.value:c.score.displayValue):c.score;return(v!==undefined&&v!==null&&v!=='')?Number(v):null;})(),
    winner:!!c.winner, record:(c.records&&c.records[0]&&c.records[0].summary)||'' };
}
function matchOf(ev, sport, league, leagueName, priority){
  const comp=(ev.competitions||[])[0]||{};
  const cs=comp.competitors||[];
  const home=cs.find(c=>c.homeAway==='home')||cs[0]||{};
  const away=cs.find(c=>c.homeAway==='away')||cs[1]||{};
  const st=ev.status||comp.status||{};
  const type=st.type||{};
  const pre=(type.state||'pre')==='pre';
  const homeT=teamOf(home), awayT=teamOf(away);
  if(pre){homeT.score=null;awayT.score=null;} // jogo futuro não mostra 0 x 0
  return { id:String(ev.id), sport, league, leagueName, priority,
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
  const j=await fetchJson(`https://www.thesportsdb.com/api/v1/json/3/eventsday.php?d=${dateStr}&s=${encodeURIComponent(name)}`,60000).catch(()=>({events:null}));
  return (j.events||[]).map((e,i)=>({
    id:'tsdb-'+e.idEvent, sport, league:e.strLeague||name, leagueName:e.strLeague||name,
    priority:/superliga|mundial|world|champions|liga nacional/i.test(e.strLeague||'')?0:5,
    date:(e.dateEvent||dateStr)+'T'+(e.strTime||'00:00:00')+'Z', name:e.strEvent||'', shortName:'',
    state:/match finished|ft/i.test(e.strStatus||'')?'post':(e.intHomeScore!==null&&e.intHomeScore!==undefined?'in':'pre'),
    completed:/match finished|ft/i.test(e.strStatus||''), statusText:e.strStatus||'', clock:'', period:0,
    home:{id:String(e.idHomeTeam||''),name:e.strHomeTeam||'—',short:'',abbr:'',logo:e.strHomeTeamBadge||'',score:e.intHomeScore!=null?Number(e.intHomeScore):null,winner:false,record:''},
    away:{id:String(e.idAwayTeam||''),name:e.strAwayTeam||'—',short:'',abbr:'',logo:e.strAwayTeamBadge||'',score:e.intAwayScore!=null?Number(e.intAwayScore):null,winner:false,record:''},
    venue:e.strVenue||'', broadcast:e.strTVStation||'' }));
}

async function getMatches(sport, dateStr){
  const S=SPORTS[sport]; if(!S) throw new Error('esporte inválido');
  if(!S.espn) return { matches: await tsdbMatches(sport,dateStr), updatedAt:Date.now() };
  const ymd=dateStr.replace(/-/g,'');
  const results=await Promise.allSettled(S.leagues.map(async ([league,name],i)=>{
    const j=await espn(sport,league,`scoreboard?dates=${ymd}&limit=100`, 2500);
    return (j.events||[]).map(ev=>matchOf(ev,sport,league,(j.leagues&&j.leagues[0]&&j.leagues[0].name)||name,i));
  }));
  let matches=[];
  for(const r of results) if(r.status==='fulfilled') matches=matches.concat(r.value);
  matches.sort((a,b)=>a.priority-b.priority ||
    (a.state==='in'?0:1)-(b.state==='in'?0:1) || new Date(a.date)-new Date(b.date));
  return { matches, updatedAt:Date.now() };
}

/* ---------------- detalhe da partida ---------------- */
function playsOf(summary){
  const raw=summary.plays||summary.scoringPlays||[];
  const seen=new Set(); const out=[];
  for(const p of raw){
    const text=(p.text||p.shortText||'').trim(); if(!text) continue;
    const key=(p.id||'')+'|'+text+'|'+(p.clock&&p.clock.displayValue||'');
    if(seen.has(key)) continue; seen.add(key);
    const ath=(p.participants&&p.participants[0]&&p.participants[0].athlete)||{};
    out.push({ id:String(p.id||key), period:(p.period&&p.period.number)||0,
      clock:(p.clock&&p.clock.displayValue)||'', text,
      type:(p.type&&p.type.text)||'', scoring:!!p.scoringPlay,
      homeScore:p.homeScore!=null?p.homeScore:null, awayScore:p.awayScore!=null?p.awayScore:null,
      teamId:p.team?String(p.team.id):'', player:ath.displayName||'',
      playerId:ath.id?String(ath.id):'',
      x:(p.coordinate&&typeof p.coordinate.x==='number')?p.coordinate.x:null,
      y:(p.coordinate&&typeof p.coordinate.y==='number')?p.coordinate.y:null });
  }
  out.sort((a,b)=>a.period-b.period); // ordem da fonte dentro do período, sem duplicar
  return out.reverse(); // mais recente primeiro
}
async function getMatch(sport,league,id){
  const s=await espn(sport,league,`summary?event=${encodeURIComponent(id)}`,2500);
  const comp=((s.header||{}).competitions||[])[0]||{};
  const leagueName=((SPORTS[sport]||{}).leagues||[]).find(l=>l[0]===league)?.[1]||league;
  const base=matchOf({id, date:comp.date, competitions:[comp], status:comp.status, name:(s.header||{}).name},sport,league,leagueName,0);
  const gi=s.gameInfo||{};
  const stats=((s.boxscore||{}).teams||[]).map(t=>({teamId:String((t.team||{}).id||''),
    name:(t.team||{}).displayName||'', stats:(t.statistics||[]).map(x=>({label:x.label||x.name,value:x.displayValue}))}));
  const players=((s.boxscore||{}).players||[]).map(t=>({teamId:String((t.team||{}).id||''),
    groups:(t.statistics||[]).map(g=>({labels:g.labels||[],names:g.names||[],
      athletes:(g.athletes||[]).map(a=>({id:String((a.athlete||{}).id||''),name:(a.athlete||{}).displayName||'',
        position:((a.athlete||{}).position||{}).abbreviation||'', starter:!!a.starter,
        stats:a.stats||[], headshot:((a.athlete||{}).headshot||{}).href||''}))}))}));
  let rosters=(s.rosters||[]).map(r=>({teamId:String((r.team||{}).id||''), formation:r.formation||'', provavel:false,
    roster:(r.roster||[]).map(p=>({id:String((p.athlete||{}).id||''),name:(p.athlete||{}).displayName||'',
      position:(p.position||{}).abbreviation||'', jersey:p.jersey||'', starter:!!p.starter,
      headshot:((p.athlete||{}).headshot||{}).href||'',
      stats:Object.fromEntries((p.stats||[]).map(x=>[x.name,x.displayValue])) }))}));
  /* Escalação oficial ainda não saiu (jogo futuro): mostra o ELENCO dos dois
     times como escalação provável, igual ao app de dentro — nunca bloco vazio. */
  const fotoFallback=(sport2,athId)=>sport2==='futebol'&&athId?`https://a.espncdn.com/i/headshots/soccer/players/full/${athId}.png`:'';
  const ordemPos={G:0,GK:0,D:1,DF:1,M:2,MF:2,F:3,FW:3,A:3};
  const elencoDe=async teamId=>{
    try{
      const j=await espn(sport,league,`teams/${teamId}/roster`,30*60*1000);
      const atletas=(j.athletes||[]).map(a=>({id:String(a.id),name:a.displayName||'',
        position:(a.position||{}).abbreviation||'', jersey:a.jersey||'', starter:false,
        headshot:(a.headshot||{}).href||fotoFallback(sport,String(a.id)), stats:{}}))
        .filter(a=>a.name)
        .sort((a,b)=>((ordemPos[a.position]??4)-(ordemPos[b.position]??4))||((Number(a.jersey)||99)-(Number(b.jersey)||99)));
      return {teamId:String(teamId),formation:'',provavel:true,roster:atletas};
    }catch(e){return {teamId:String(teamId),formation:'',provavel:true,roster:[]};}
  };
  if(!rosters.length||rosters.some(r=>!r.roster.length)){
    const ids=[base.home.id,base.away.id];
    const completos=await Promise.all(ids.map((tid,i)=>
      (rosters[i]&&rosters[i].roster.length)?rosters[i]:elencoDe(tid)));
    rosters=completos;
  }
  for(const r of rosters)for(const p of r.roster)if(!p.headshot)p.headshot=fotoFallback(sport,p.id);
  const injuries=(s.injuries||[]).map(t=>({team:(t.team||{}).displayName||'',
    list:(t.injuries||[]).map(i=>({player:(i.athlete||{}).displayName||'',status:i.status||'',
      detail:((i.details||{}).type)||i.shortComment||''}))}));
  const news=(((s.news||{}).articles)||[]).slice(0,12).map(a=>({headline:a.headline,description:a.description||'',
    published:a.published,link:((a.links||{}).web||{}).href||'',source:'ESPN'}));
  const officials=(gi.officials||[]).map(o=>o.displayName||o.fullName).filter(Boolean);
  return { match:base, venue:(gi.venue&&gi.venue.fullName)||base.venue,
    city:(gi.venue&&gi.venue.address&&[gi.venue.address.city,gi.venue.address.country].filter(Boolean).join(', '))||'',
    attendance:gi.attendance||null, officials,
    broadcast:base.broadcast, stats, players, rosters, injuries, news,
    plays:playsOf(s), updatedAt:Date.now() };
}

/* Forma recente p/ projeções — NUNCA vazia por falta de dado numa fonte só.
   Cadeia: ESPN (temporada atual + anteriores, qualquer competição do
   calendário do time) -> 365scores (busca pelo nome, janelas de 30 dias)
   -> TheSportsDB (últimos eventos). Forma recente sempre entra. */
const SPORT365={futebol:1,basquete:2,tenis:3,hoquei:4,handebol:5,'futebol-americano':6,beisebol:7,volei:8,rugby:9};
const normNome=s=>(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9 ]/g,' ').replace(/\s+/g,' ').trim();
function rowsEspn(events,teamId){
  return (events||[]).filter(e=>{const c=(e.competitions||[])[0]||{};return c.status&&c.status.type&&c.status.type.completed;})
    .map(e=>{
      const c=(e.competitions||[])[0];const cs=c.competitors||[];
      const me=cs.find(x=>String(x.team.id)===String(teamId))||{};
      const op=cs.find(x=>String(x.team.id)!==String(teamId))||{};
      const gf=Number(me.score&&me.score.value!=null?me.score.value:me.score);
      const ga=Number(op.score&&op.score.value!=null?op.score.value:op.score);
      return {date:e.date,gf:isNaN(gf)?null:gf,ga:isNaN(ga)?null:ga,home:me.homeAway==='home',
        opp:(op.team||{}).displayName||'',oppId:String((op.team||{}).id||''),
        result:gf>ga?'V':gf<ga?'D':'E',fonte:'ESPN'};
    }).filter(r=>r.gf!==null&&r.ga!==null);
}
async function recent365(sport,name){
  if(!name||name==='—')return [];
  const busca=await fetchJson(`https://webws.365scores.com/web/search/?appTypeId=5&langId=1&timezoneName=America/Boa_Vista&query=${encodeURIComponent(name)}`,60*60*1000);
  const alvo=normNome(name);
  const cand=(busca.competitors||[]).filter(c=>c.sportId===SPORT365[sport]);
  const comp=cand.find(c=>normNome(c.name)===alvo)||cand.find(c=>normNome(c.longName||'')===alvo)
    ||cand.find(c=>alvo.includes(normNome(c.name))||normNome(c.name).includes(alvo))||cand[0];
  if(!comp)return [];
  const fmt=d=>`${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()}`;
  const rows=[];
  for(let lote=0;lote<2&&rows.length<8;lote++){ // até 360 dias pra trás se precisar
  const janelas=[];
  for(let i=lote*6;i<lote*6+6;i++){const fim=new Date(Date.now()-i*30*864e5);const ini=new Date(fim.getTime()-30*864e5);
    janelas.push([ini,fim]);}
  const partes=await Promise.allSettled(janelas.map(([ini,fim])=>fetchJson(
    `https://webws.365scores.com/web/games/?appTypeId=5&langId=1&timezoneName=America/Boa_Vista&competitors=${comp.id}&startDate=${fmt(ini)}&endDate=${fmt(fim)}`,30*60*1000)));
  for(const parte of partes){
    if(parte.status!=='fulfilled')continue;
    for(const g of parte.value.games||[]){
      const h=g.homeCompetitor||{},a=g.awayCompetitor||{};
      if(h.score==null||a.score==null||h.score<0||a.score<0)continue; // só encerrado
      const souCasa=String(h.id)===String(comp.id);
      const gf=souCasa?h.score:a.score,ga=souCasa?a.score:h.score;
      rows.push({date:g.startTime,gf,ga,home:souCasa,opp:souCasa?a.name:h.name,oppId:'',
        result:gf>ga?'V':gf<ga?'D':'E',fonte:'365scores'});
    }
  }
  }
  return rows;
}
async function recentTsdb(name){
  if(!name||name==='—')return [];
  const j=await fetchJson(`https://www.thesportsdb.com/api/v1/json/3/searchteams.php?t=${encodeURIComponent(name)}`,60*60*1000).catch(()=>({teams:null}));
  const t=(j.teams||[])[0];if(!t)return [];
  const e=await fetchJson(`https://www.thesportsdb.com/api/v1/json/3/eventslast.php?id=${t.idTeam}`,30*60*1000).catch(()=>({results:null}));
  return (e.results||[]).filter(x=>x.intHomeScore!=null&&x.intAwayScore!=null).map(x=>{
    const souCasa=String(x.idHomeTeam)===String(t.idTeam);
    const gf=Number(souCasa?x.intHomeScore:x.intAwayScore),ga=Number(souCasa?x.intAwayScore:x.intHomeScore);
    return {date:x.dateEvent,gf,ga,home:souCasa,opp:souCasa?x.strAwayTeam:x.strHomeTeam,oppId:'',
      result:gf>ga?'V':gf<ga?'D':'E',fonte:'TheSportsDB'};
  });
}
async function teamRecent(sport,league,teamId,name){
  const key=`recent2:${sport}:${league}:${teamId}:${normNome(name)}`;
  const hit=cacheGet(key);if(hit)return hit;
  let rows=[];const fontes=[];
  if(SPORTS[sport]&&SPORTS[sport].espn&&teamId){
    const ano=new Date().getFullYear();
    for(const season of [null,ano,ano-1,ano-2]){
      if(rows.length>=12)break;
      try{
        const j=await espn(sport,league,`teams/${teamId}/schedule${season?`?season=${season}`:''}`,10*60*1000);
        const novas=rowsEspn(j.events,teamId);
        if(novas.length&&!fontes.includes('ESPN'))fontes.push('ESPN');
        rows=rows.concat(novas);
      }catch(e){}
    }
  }
  if(rows.length<8&&name){
    try{const r365=await recent365(sport,name);
      if(r365.length){fontes.push('365scores');rows=rows.concat(r365);}}catch(e){}
  }
  if(rows.length<5&&name){
    try{const rts=await recentTsdb(name);
      if(rts.length){fontes.push('TheSportsDB');rows=rows.concat(rts);}}catch(e){}
  }
  // dedupe por data+adversário+placar, ordena e fica com os 20 mais recentes
  const vistos=new Set();
  rows=rows.filter(r=>{const k=`${String(r.date).slice(0,10)}|${normNome(r.opp)}|${r.gf}x${r.ga}`;
    if(vistos.has(k))return false;vistos.add(k);return true;})
    .sort((a,b)=>new Date(a.date)-new Date(b.date)).slice(-20);
  const out={recent:rows,fontes};
  return cacheSet(key,out,rows.length?10*60*1000:60*1000);
}

/* ---------------- tabelas / clube / busca ---------------- */
async function getStandings(sport,league){
  const j=await fetchJson(`https://site.api.espn.com/apis/v2/sports/${SPORTS[sport].espn}/${league}/standings?lang=pt&region=br`,5*60*1000);
  const groups=[];
  const walk=(node,name)=>{
    if(node.standings&&node.standings.entries){
      groups.push({name:name||node.name||'', entries:node.standings.entries.map(e=>({
        team:{id:String(e.team.id),name:e.team.displayName,logo:(e.team.logos&&e.team.logos[0]&&e.team.logos[0].href)||''},
        stats:Object.fromEntries((e.stats||[]).map(s=>[s.name,s.displayValue])) }))});
    }
    (node.children||[]).forEach(c=>walk(c,c.name));
  };
  walk(j,j.name); return { groups, leagueName:j.name||league };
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
  const matches=events.map(ev=>matchOf(ev,sport,league,league,0));
  const roster=((rosterJ.status==='fulfilled'&&rosterJ.value.athletes)||[]).map(a=>({
    id:String(a.id),name:a.displayName,position:(a.position||{}).abbreviation||'',jersey:a.jersey||'',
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
  await Promise.allSettled(ligasBusca.map(async ([sport,league])=>{
    const j=await espn(sport,league,'teams?limit=100',60*60*1000);
    const teams=((((j.sports||[])[0]||{}).leagues||[])[0]||{}).teams||[];
    for(const t of teams){const tm=t.team||t;
      if((tm.displayName||'').toLowerCase().includes(ql))
        out.push({kind:'team',name:tm.displayName,league,sport,logo:(tm.logos&&tm.logos[0]&&tm.logos[0].href)||'',id:String(tm.id),country:''});}
  }));
  const j=await fetchJson(`https://www.thesportsdb.com/api/v1/json/3/searchteams.php?t=${encodeURIComponent(q)}`,10*60*1000).catch(()=>({teams:null}));
  for(const t of (j.teams||[]).slice(0,12)) out.push({kind:'team',name:t.strTeam,league:t.strLeague||'',
    sport:t.strSport||'',logo:t.strBadge||'',id:String(t.idTeam),tsdb:true,country:t.strCountry||''});
  const p=await fetchJson(`https://www.thesportsdb.com/api/v1/json/3/searchplayers.php?p=${encodeURIComponent(q)}`,10*60*1000).catch(()=>({player:null}));
  for(const pl of (p.player||[]).slice(0,8)) out.push({kind:'player',name:pl.strPlayer,team:pl.strTeam||'',
    sport:pl.strSport||'',logo:pl.strCutout||pl.strThumb||'',id:String(pl.idPlayer),tsdb:true});
  return { results:out };
}
/* ficha do jogador: TheSportsDB + Wikipédia PT */
async function getPlayer(name){
  const j=await fetchJson(`https://www.thesportsdb.com/api/v1/json/3/searchplayers.php?p=${encodeURIComponent(name)}`,60*60*1000).catch(()=>({player:null}));
  const p=(j.player||[])[0]||{};
  let wiki=null;
  try{
    const busca=await fetchJson(`https://pt.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(name)}&limit=1&format=json`,60*60*1000);
    const titulo=(busca[1]||[])[0]||name;
    const w=await fetchJson(`https://pt.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(titulo.replace(/ /g,'_'))}`,60*60*1000);
    wiki={extract:w.extract||'',link:(w.content_urls&&w.content_urls.desktop&&w.content_urls.desktop.page)||''};
    if(!p.strPlayer&&w.title)p.strPlayer=w.title;
    if(!p.strCutout&&w.thumbnail)p.strCutout=w.thumbnail.source;
  }catch(e){}
  return { player:{ name:p.strPlayer||name, team:p.strTeam||'', position:p.strPosition||'',
      nationality:p.strNationality||'', born:p.dateBorn||'', birthplace:p.strBirthLocation||'',
      height:p.strHeight||'', weight:p.strWeight||'', photo:p.strCutout||p.strThumb||'',
      description:p.strDescriptionEN||'', signing:p.strSigning||'', wage:p.strWage||'',
      number:p.strNumber||'', foot:p.strSide||'' }, wiki };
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
const CHANNELS=['Globo','SporTV','Premiere','ESPN','Disney+','TNT','HBO Max','Max','Record','CazéTV','Prime Video','Paramount+','SBT','Band','YouTube','Apple TV','NBA League Pass','NFL+','Star+','Combate','Nosso Futebol','Zapping'];
async function webInfo(q){
  const key='webinfo:'+q.toLowerCase(); const hit=cacheGet(key); if(hit) return hit;
  try{
    const html=await fetchText(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`);
    const text=html.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
    const found=CHANNELS.filter(c=>new RegExp('\\b'+c.replace(/[+]/g,'\\+')+'\\b','i').test(text));
    const v={ channels:found, source:'busca web pública', checkedAt:Date.now() };
    return cacheSet(key,v,30*60*1000);
  }catch(e){ return { channels:[], source:'busca web pública', checkedAt:Date.now() }; }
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
    if(p==='/api/sports') return send(res,200,JSON.stringify({sports:Object.entries(SPORTS).map(([id,s])=>({id,label:s.label,leagues:s.leagues.map(([lid,name])=>({id:lid,name}))}))}));
    if(p==='/api/matches') return send(res,200,JSON.stringify(await getMatches(q.get('sport')||'futebol', q.get('date')||new Date().toISOString().slice(0,10))));
    if(p==='/api/match') return send(res,200,JSON.stringify(await getMatch(q.get('sport'),q.get('league'),q.get('id'))));
    if(p==='/api/recent') return send(res,200,JSON.stringify(await teamRecent(q.get('sport'),q.get('league'),q.get('team'),q.get('name')||'')));
    if(p==='/api/standings') return send(res,200,JSON.stringify(await getStandings(q.get('sport'),q.get('league'))));
    if(p==='/api/team') return send(res,200,JSON.stringify(await getTeam(q.get('sport'),q.get('league'),q.get('id'),q.get('season'))));
    if(p==='/api/search') return send(res,200,JSON.stringify(await searchAll(q.get('q')||'')));
    if(p==='/api/player') return send(res,200,JSON.stringify(await getPlayer(q.get('name')||'')));
    if(p==='/api/player-value') return send(res,200,JSON.stringify(await playerValue(q.get('name')||'')));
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
