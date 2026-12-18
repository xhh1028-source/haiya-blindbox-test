'use strict';
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const ROOT=__dirname,PUBLIC=path.join(ROOT,'public'),PORT=Number(process.env.PORT)||3000,ADMIN_KEY=process.env.ADMIN_KEY||'';
const pool=process.env.DATABASE_URL?new (require('pg').Pool)({connectionString:process.env.DATABASE_URL,ssl:process.env.PGSSLMODE==='disable'?false:{rejectUnauthorized:false}}):null;
const empty=()=>({accounts:{},grants:[],vouchers:{}}),key=(p,h)=>p+'::'+h,localFile=path.join(ROOT,'test-data.json');
let data=fs.existsSync(localFile)?JSON.parse(fs.readFileSync(localFile,'utf8')):empty(),queue=Promise.resolve();
const err=(m,status=400)=>Object.assign(new Error(m),{status}),valid=x=>typeof x==='string'&&x.trim().length>0&&x.length<=100;
const stamp=()=>{const d=new Date();return {at:d.toISOString(),when:d.toLocaleString('zh-CN',{timeZone:'Asia/Kuala_Lumpur',hour12:false})}};
const draws=w=>w<5.2?0:Math.floor((w+1e-9)/5);
const pick=a=>{const seen=new Set(a.history.map(x=>x.index)),p=crypto.randomInt(1e6)/1e6;if(p<.02)return 6;const tier=p<.72?[0,2,5]:[1,3,4],w=tier.map(i=>seen.has(i)?1:1.08);let r=crypto.randomInt(1e6)/1e6*w.reduce((a,b)=>a+b,0);for(let j=0;j<3;j++){r-=w[j];if(r<0)return tier[j]}return tier[2]};
async function transaction(f){
 if(pool){const c=await pool.connect();try{await c.query('BEGIN');let r=await c.query('SELECT payload FROM app_state WHERE id=1 FOR UPDATE'),d=r.rows.length?r.rows[0].payload:empty();const result=f(d);await c.query('INSERT INTO app_state(id,payload) VALUES(1,$1::jsonb) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload',[JSON.stringify(d)]);await c.query('COMMIT');return result}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}
 let unlock;const prior=queue;queue=new Promise(resolve=>unlock=resolve);await prior;try{const out=f(data);fs.writeFileSync(localFile+'.tmp',JSON.stringify(data));fs.renameSync(localFile+'.tmp',localFile);return out}finally{unlock()}
}
async function state(){if(pool){const r=await pool.query('SELECT payload FROM app_state WHERE id=1');return r.rows[0]?.payload||empty()}return data}
function reply(res,code,obj){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(obj))}
async function body(req){let s='';for await(const chunk of req){s+=chunk;if(s.length>50000)throw err('请求过大',413)}try{return JSON.parse(s)}catch{throw err('无效请求格式')}}
function admin(req){if(!ADMIN_KEY||req.headers['x-admin-key']!==ADMIN_KEY)throw err('管理密码错误',403)}
async function api(req,res,u){
 if(req.method==='GET'&&u.pathname==='/api/health')return reply(res,200,{ok:true,database:pool?'postgres':'local-test'});
 if(req.method==='GET'&&u.pathname==='/api/account'){const p=u.searchParams.get('playerId'),h=u.searchParams.get('hostId');if(!valid(p)||!valid(h))throw err('请填写ID');const a=(await state()).accounts[key(p,h)];if(!a)throw err('账号不存在',404);return reply(res,200,{account:a})}
 if(req.method==='POST'&&u.pathname==='/api/register'){const v=await body(req),p=String(v.playerId||'').trim(),h=String(v.hostId||'').trim(),pn=String(v.playerName||'').trim(),hn=String(v.hostName||'').trim();if(![p,h,pn,hn].every(valid))throw err('请填写双方姓名和ID');const a=await transaction(d=>{const k=key(p,h);if(!d.accounts[k])d.accounts[k]={playerName:pn,playerId:p,hostName:hn,hostId:h,credits:0,history:[]};else{d.accounts[k].playerName=pn;d.accounts[k].hostName=hn}return structuredClone(d.accounts[k])});return reply(res,200,{account:a})}
 if(req.method==='POST'&&u.pathname==='/api/draw'){const v=await body(req),p=String(v.playerId||'').trim(),h=String(v.hostId||'').trim();if(!valid(p)||!valid(h))throw err('请填写ID');const out=await transaction(d=>{const a=d.accounts[key(p,h)];if(!a)throw err('账号不存在',404);if(a.credits<=0)throw err('抽卡次数不足');const index=pick(a),duplicate=a.history.some(x=>x.index===index);a.credits--;const record={index,duplicate,fragment:duplicate?1:0,...stamp()};a.history.push(record);return {account:structuredClone(a),draw:record}});return reply(res,200,out)}
 if(req.method==='GET'&&u.pathname==='/api/admin/state'){admin(req);return reply(res,200,{db:await state()})}
 if(req.method==='POST'&&u.pathname==='/api/admin/grant'){admin(req);const v=await body(req),p=String(v.playerId||'').trim(),h=String(v.hostId||'').trim(),sp=Number(v.spend),n=Number(v.count),manual=v.manual===true;if(!valid(p)||!valid(h)||!Number.isFinite(sp)||sp<0||!Number.isInteger(n)||n<1||n>100)throw err('发放参数错误');if(!manual&&draws(sp)!==n)throw err('抽卡次数不符');const out=await transaction(d=>{const k=key(p,h);if(!d.accounts[k])d.accounts[k]={playerName:'待填写',playerId:p,hostName:'待填写',hostId:h,credits:0,history:[]};d.accounts[k].credits+=n;d.grants.push({playerId:p,hostId:h,spend:sp,count:n,manual,...stamp()});return {db:structuredClone(d),balance:d.accounts[k].credits}});return reply(res,200,out)}
 throw err('接口不存在',404)
}
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.webp':'image/webp'};
const server=http.createServer(async(req,res)=>{try{const u=new URL(req.url,'http://localhost');if(u.pathname.startsWith('/api/'))return await api(req,res,u);const file=path.resolve(PUBLIC,'.'+decodeURIComponent((u.pathname==='/'||u.pathname==='/admin'||u.pathname==='/admin/')?'/index.html':u.pathname));if(!file.startsWith(PUBLIC+path.sep))throw err('路径无效',403);fs.stat(file,(e,st)=>{if(e||!st.isFile()){res.writeHead(404);res.end('Not found');return}res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Cache-Control':'no-cache'});fs.createReadStream(file).pipe(res)})}catch(e){reply(res,e.status||500,{error:e.status?e.message:'服务器错误'})}}).on('error',console.error);
(async()=>{if(process.env.REQUIRE_DATABASE==='1'&&!pool)throw new Error('DATABASE_URL is required');if(pool){await pool.query('CREATE TABLE IF NOT EXISTS app_state(id integer PRIMARY KEY,payload jsonb NOT NULL)');await pool.query('INSERT INTO app_state VALUES(1,$1::jsonb) ON CONFLICT(id) DO NOTHING',[JSON.stringify(empty())])}if(pool){const reset=await transaction(d=>{if(d.__recordsCleared_20261209)return {alreadyDone:true};const accounts=Object.values(d.accounts||{});let draws=0;for(const a of accounts){draws+=(a.history||[]).length;a.history=[];a.credits=0;}const grants=(d.grants||[]).length;d.grants=[];d.__recordsCleared_20261209=true;return {alreadyDone:false,accounts:accounts.length,draws,grants};});console.log('ONE_TIME_RECORD_CLEAR',JSON.stringify(reset));}if(pool&&process.env.HIYA_IMPORT_JSON){
 const entries=JSON.parse(process.env.HIYA_IMPORT_JSON);
 if(!Array.isArray(entries)||entries.length<1||entries.length>200)throw new Error('Invalid import list');
 const pairs=new Set();
 for(const e of entries){
   if(![e.playerName,e.playerId,e.hostName,e.hostId].every(valid)||!Number.isFinite(e.spend)||e.spend<5.2)throw new Error('Invalid import entry');
   const k=key(e.playerId,e.hostId);
   if(pairs.has(k))throw new Error('Duplicate import pair');
   pairs.add(k);
 }
 const imported=await transaction(d=>{
   if(d.__import_20261218)return {alreadyDone:true,accounts:entries.length};
   let created=0,updated=0,granted=0,skipped=0;
   for(const e of entries){
     const k=key(e.playerId,e.hostId);
     if(!d.accounts[k]){
       d.accounts[k]={playerName:e.playerName,playerId:e.playerId,hostName:e.hostName,hostId:e.hostId,credits:0,history:[]};
       created++;
     }else{
       d.accounts[k].playerName=e.playerName;
       d.accounts[k].hostName=e.hostName;
       updated++;
     }
     const expected=draws(e.spend);
     const already=(d.grants||[]).filter(g=>g.playerId===e.playerId&&g.hostId===e.hostId).reduce((sum,g)=>sum+(Number(g.count)||0),0);
     const additional=Math.max(0,expected-already);
     if(additional>0){
       d.accounts[k].credits+=additional;
       d.grants.push({playerId:e.playerId,hostId:e.hostId,spend:e.spend,count:additional,manual:additional!==expected,source:'batch-20261218',...stamp()});
       granted+=additional;
     }else skipped++;
   }
   d.__import_20261218=true;
   return {alreadyDone:false,created,updated,granted,skipped,total:entries.length};
 });
 console.log('HIYA_BATCH_IMPORT',JSON.stringify(imported));
}
if(!ADMIN_KEY)console.warn('ADMIN_KEY not configured');if(!pool)console.warn('Database not configured, local demo only');server.listen(PORT,'0.0.0.0',()=>console.log('HIYA server on '+PORT))})().catch(e=>{console.error(e);process.exit(1)});
