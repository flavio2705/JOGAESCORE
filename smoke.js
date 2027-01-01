'use strict';
/* Smoke test local: sobe o servidor e confere rotas + dado real. */
const http=require('http');const handler=require('./index.js');const conta=require('./conta.js');
const server=http.createServer(handler);
function get(port,path){return new Promise((res,rej)=>{
  http.get({host:'127.0.0.1',port,path},r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>res({code:r.statusCode,body:b}));}).on('error',rej);});}
(async()=>{
  await new Promise(r=>server.listen(0,r));const port=server.address().port;
  const falhas=[];
  const check=(nome,ok)=>{console.log((ok?'OK  ':'FALHA ')+nome);if(!ok)falhas.push(nome);};
  const home=await get(port,'/');check('home carrega com logo JogaêScore',home.code===200&&home.body.includes('Jogaê'));
  const health=JSON.parse((await get(port,'/api/health')).body);check('/api/health ok',health.ok===true);
  const sports=JSON.parse((await get(port,'/api/sports')).body);
  check('9 esportes',sports.sports.length===9);
  const hoje=new Date().toLocaleDateString('en-CA',{timeZone:'America/Boa_Vista'});
  const basq=JSON.parse((await get(port,'/api/matches?sport=basquete&date='+hoje)).body);
  check('basquete retorna jogos (NBA primeiro ou vazio honesto)',
    Array.isArray(basq.matches)&&(!basq.matches.length||basq.matches[0].priority===0));
  console.log('  basquete hoje:',basq.matches.length,'jogos',basq.matches[0]?('· primeiro: '+basq.matches[0].leagueName+' '+basq.matches[0].home.name+' x '+basq.matches[0].away.name):'');
  const fut=JSON.parse((await get(port,'/api/matches?sport=futebol&date='+hoje)).body);
  check('futebol retorna lista',Array.isArray(fut.matches));
  console.log('  futebol hoje:',fut.matches.length,'jogos',fut.matches[0]?('· primeiro: '+fut.matches[0].leagueName):'');
  if(fut.matches.length){const m=fut.matches[0];
    const det=JSON.parse((await get(port,`/api/match?sport=futebol&league=${m.league}&id=${m.id}`)).body);
    check('detalhe da partida abre',!!(det.match&&det.match.home));}
  const busca=JSON.parse((await get(port,'/api/search?q=Flamengo')).body);
  check('busca encontra Flamengo',busca.results.some(r=>/flamengo/i.test(r.name)));
  /* conta + Premium R$ 5,99 + semana grátis com amarras */
  const post=(path,body,token)=>new Promise((res,rej)=>{
    const dados=JSON.stringify(body||{});
    const req=http.request({host:'127.0.0.1',port,path,method:'POST',
      headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(dados),
        ...(token?{Authorization:'Bearer '+token}:{})}},
      r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>res({code:r.code||r.statusCode,body:JSON.parse(b||'{}')}));});
    req.on('error',rej);req.end(dados);});
  const suf=Date.now().toString(36);
  const email1='teste.'+suf+'@gmail.com', aparelho1='aparelho-'+suf+'-1';
  const cad=await post('/api/conta/cadastro',{email:email1,senha:'segredo1',nome:'Teste',deviceId:aparelho1});
  check('cadastro pede verificação de e-mail',cad.body.ok===true&&cad.body.precisaVerificar===true);
  const ver=await post('/api/conta/verificar',{email:email1,codigo:cad.body.codigoSimulacao,deviceId:aparelho1});
  check('semana grátis ativada (7 dias)',ver.body.teste&&ver.body.teste.concedido===true&&ver.body.conta.diasRestantes===7&&ver.body.conta.premium===true);
  check('preço Premium R$ 5,99',ver.body.conta.precoPremium===5.99);
  const st=await post('/api/conta/status',{},ver.body.token);
  check('status mostra plano teste',st.body.conta.plano==='teste');
  /* amarra aparelho: conta nova no mesmo aparelho não ganha outra semana */
  const email2='outro.'+suf+'@gmail.com';
  const cad2=await post('/api/conta/cadastro',{email:email2,senha:'segredo1',deviceId:aparelho1});
  const ver2=await post('/api/conta/verificar',{email:email2,codigo:cad2.body.codigoSimulacao,deviceId:aparelho1});
  check('mesmo aparelho não renova o teste',ver2.body.teste.concedido===false&&ver2.body.teste.motivo==='aparelho-ja-usou-teste'&&ver2.body.conta.premium===false);
  /* amarra e-mail: variação com +apelido e pontos do Gmail é o mesmo e-mail */
  const emailVar='t.e.s.t.e.'+suf+'+promo@gmail.com';
  const cad3=await post('/api/conta/cadastro',{email:emailVar,senha:'segredo1',deviceId:'aparelho-'+suf+'-9'});
  check('e-mail com +apelido/pontos reconhecido como já cadastrado',!!cad3.body.erro);
  /* fim do teste: volta pro grátis */
  const reg=conta._db.contas[conta.normalizarEmail(email1)];
  reg.testeAte=Date.now()-1000;conta._salvar();
  const st2=await post('/api/conta/status',{},ver.body.token);
  check('teste vencido volta pro grátis',st2.body.conta.premium===false&&st2.body.conta.testeExpirado===true);
  const ass=await post('/api/conta/assinar',{},ver.body.token);
  check('assinar aponta Pix no lançamento (R$ 5,99)',ass.body.pendente==='pagamento'&&ass.body.preco===5.99);
  const login=await post('/api/conta/entrar',{email:email1,senha:'segredo1'});
  check('login funciona',login.body.ok===true&&!!login.body.token);
  const vazou=await get(port,'/contas.json');
  check('contas.json nunca é servido',vazou.code===404);
  server.close();
  if(falhas.length){console.error('FALHAS:',falhas.join(', '));process.exit(1);}
  console.log('Smoke test passou.');
})().catch(e=>{console.error(e);process.exit(1);});
