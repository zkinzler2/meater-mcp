const http=require("http"),crypto=require("crypto"),A=require("assert");
let logins=0,gets=0,empty=false,devices=null;
const mock=http.createServer((q,s)=>{let b="";q.on("data",c=>b+=c).on("end",()=>{const j=(c,o)=>{s.writeHead(c);s.end(JSON.stringify(o))};
 if(q.url=="/login"){logins++;const o=JSON.parse(b);return o.password=="pw"?j(200,{data:{token:"t"+logins}}):j(401,{})}
 gets++; if(q.headers.authorization=="Bearer t1")return j(401,{});
 j(200,{data:{devices:devices||(empty?[]:[{id:"p1",temperature:{internal:54.4,ambient:120},updated_at:Date.now()/1000|0,cook:{name:"Ribeye",state:"Started",temperature:{target:57,peak:54.4},time:{elapsed:1800,remaining:-1}}}])}})})});
mock.listen(4001,async()=>{
 process.env.MEATER_API_BASE="http://127.0.0.1:4001";
 const h=require("../api/index.js");const s=http.createServer(h).listen(4002);
 const B="http://127.0.0.1:4002",f=(p,o={})=>fetch(B+p,{redirect:"manual",...o});
 A.equal((await (await f("/")).json()).ready,false);A.equal((await f("/mcp",{method:"POST"})).status,503);
 Object.assign(process.env,{MEATER_EMAIL:"a@b.c",MEATER_PASSWORD:"pw",ACCESS_PASSPHRASE:"test-passphrase-long"});
 A.equal((await (await f("/")).json()).ready,true);
 let r=await f("/mcp",{method:"POST",body:"{}"});A.equal(r.status,401);A.match(r.headers.get("www-authenticate"),/resource_metadata/);
 const ru="https://claude.ai/api/mcp/auth_callback";
 A.equal((await f("/register",{method:"POST",body:JSON.stringify({redirect_uris:["https://evil.com"]})})).status,400);
 A.equal((await f("/register",{method:"POST",body:JSON.stringify({redirect_uris:[ru]})})).status,201);
 const v=crypto.randomBytes(32).toString("base64url"),cc=crypto.createHash("sha256").update(v).digest("base64url");
 const q={response_type:"code",client_id:"claude",redirect_uri:ru,state:'"><script>',code_challenge:cc,code_challenge_method:"S256"};
 r=await f("/authorize?"+new URLSearchParams(q));A.equal(r.status,200);A(!(await r.text()).includes("<script>"));
 A.equal((await f("/authorize?"+new URLSearchParams({...q,redirect_uri:"https://evil.com"}))).status,400);
 const post=(p,o)=>f(p,{method:"POST",body:new URLSearchParams(o)});
 A.equal((await post("/authorize",{...q,passphrase:"no"})).status,401);
 r=await post("/authorize",{...q,passphrase:"test-passphrase-long"});A.equal(r.status,303);
 const L=new URL(r.headers.get("location"));A.equal(L.searchParams.get("state"),q.state);const code=L.searchParams.get("code");
 A.equal((await post("/token",{grant_type:"authorization_code",code,code_verifier:"x",redirect_uri:ru})).status,400);
 const t=await (await post("/token",{grant_type:"authorization_code",code,code_verifier:v,redirect_uri:ru})).json();A(t.access_token);
 A.equal((await post("/token",{grant_type:"refresh_token",refresh_token:t.access_token})).status,400);
 A.equal((await post("/token",{grant_type:"refresh_token",refresh_token:t.refresh_token})).status,200);
 const call=(m,tok=t.access_token)=>f("/mcp",{method:"POST",headers:{authorization:"Bearer "+tok},body:JSON.stringify(m)});
 A.equal((await call({},t.refresh_token)).status,401);A.equal((await call({},t.access_token.slice(0,-2)+"zz")).status,401);
 A.equal((await (await call({jsonrpc:"2.0",id:0,method:"initialize",params:{protocolVersion:"2025-06-18"}})).json()).result.protocolVersion,"2025-06-18");
 A.equal((await call({jsonrpc:"2.0",method:"notifications/initialized"})).status,202);
 A.equal((await (await call({jsonrpc:"2.0",id:1,method:"tools/list"})).json()).result.tools.length,2);
 const c={jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"get_meater_status",arguments:{}}};
 const o=JSON.parse((await (await call(c)).json()).result.content[0].text);console.log(JSON.stringify(o));
 A.equal(o.probes[0].internal.f,130);A.equal(o.probes[0].cook.remaining_minutes,null);A.equal(logins,2);
 await call(c);A.equal(gets,2);

 // ---- Cook history ----
 const load=()=>{delete require.cache[require.resolve("../api/index.js")];return require("../api/index.js")};
 const step=(name)=>console.log("ok  "+name);
 const logged=[];for(const k of ["log","error"]){const real=console[k];console[k]=(...a)=>{const l=a.join(" ");if(/^(cron|history)/.test(l))logged.push(l);else real(...a)}}
 // Simulated clock, so a long cook takes milliseconds.
 const realNow=Date.now;let skew=0;Date.now=()=>realNow()+skew;
 const sec=()=>Math.floor(Date.now()/1000),wait=(s)=>{skew+=s*1000};
 const SECRET="test-cron-secret-0123456789",TOKEN="test-storage-token";
 const fake=require("./fake-storage.js")(TOKEN);await new Promise(d=>fake.server.listen(4003,d));
 const cron=async(auth="Bearer "+SECRET,o={},base=B)=>{const r=await fetch(base+"/cron/log",{headers:auth?{authorization:auth}:{},...o});return{status:r.status,...await r.json()}};
 let access;const signIn=async()=>{const s=(o)=>{const p=Buffer.from(JSON.stringify(o)).toString("base64url");
   const key=crypto.scryptSync("test-passphrase-long","meater-mcp:pw",32);return p+"."+crypto.createHmac("sha256",key).update(p).digest("base64url")};access=s({typ:"access",exp:sec()+3600})};
 const tool=async(name,args)=>{await signIn();return (await (await call({jsonrpc:"2.0",id:9,method:"tools/call",params:{name,arguments:args}},access)).json()).result};
 const history=async(args)=>{const r=await tool("get_cook_history",args);return r.isError?{error:r.content[0].text}:JSON.parse(r.content[0].text)};
 const probe=(id,internal,cook,at=sec())=>({id,temperature:{internal,ambient:120.4},updated_at:at,cook});
 const cook=(id,name,start,peak,state="Started",target=57)=>({id,name,state,temperature:{target,peak},time:{elapsed:sec()-start,remaining:-1}});

 // Not set up: cron and history refuse, live status is unaffected.
 A.equal((await cron()).status,401);A.equal((await cron("Bearer ")).status,401);A.equal((await cron("Bearer undefined")).status,401);
 process.env.CRON_SECRET="short";A.equal((await cron("Bearer short")).status,401);
 process.env.CRON_SECRET=SECRET;let before=gets;let x=await cron();A.equal(x.status,503);A.equal(gets,before);
 A.match((await history()).error,/not set up/);A(!(await tool("get_meater_status",{})).isError);
 let home=await (await f("/")).json();A.equal(home.ready,true);A.equal(home.history_ready,false);
 Object.assign(process.env,{KV_REST_API_URL:"http://127.0.0.1:4003",KV_REST_API_TOKEN:TOKEN});
 home=await (await f("/")).json();A.equal(home.history_ready,true);A(!JSON.stringify(home).includes(TOKEN)&&!JSON.stringify(home).includes(SECRET));
 step("fails closed when not set up");

 before=gets;for(const a of ["","Bearer wrong-secret-0123456789","Basic "+SECRET,SECRET,"Bearer "+SECRET+"x"])A.equal((await cron(a)).status,401);
 A.equal((await cron(undefined,{method:"POST"})).status,405);A.equal(gets,before);A.equal(fake.requests,0);
 step("cron rejected without the secret");

 x=await history();A.deepEqual(x.cooks,[]);A.match(x.note,/No cooks have been recorded/);A.deepEqual((await history({list:true})).cooks,[]);
 A.deepEqual((await history({cook_id:"nope"})).cooks,[]);
 step("empty history");

 wait(120);devices=[probe("p1",20,null),probe("p2",20,cook("c0","Later",sec(),20,"Not Started")),probe("p3",20,cook("c0","Later",sec(),20,"Configured"))];
 let n=fake.requests;x=await cron();A.deepEqual([x.status,x.saved,x.skipped],[200,0,3]);A.equal(fake.requests,n);
 wait(120);devices=[];x=await cron();A.deepEqual([x.status,x.saved],[200,0]);A.equal(fake.db.size,0);
 step("no active cook writes nothing");

 // A cook that was already running for 71 minutes when logging began.
 wait(120);const s1=sec()-71*60;devices=[probe("p1",40,cook("c1","275",s1,41))];
 x=await cron();A.deepEqual(x,{status:200,ok:true,saved:1,unchanged:0,skipped:0});
 wait(120);x=await cron();A.deepEqual([x.saved,x.unchanged],[0,1]);
 wait(120);devices=[probe("p1",39,cook("c1","275",s1,41),devices[0].updated_at)];x=await cron();A.deepEqual([x.saved,x.unchanged],[0,1]); // same updated_at: first reading wins
 x=(await history()).cooks[0];A.equal(x.cook_id,"c1");A.equal(x.name,"275");A.equal(x.in_progress,true);A.equal(x.started_at,new Date(s1*1000).toISOString());
 A.equal(x.probes[0].readings_recorded,1);A.deepEqual(x.probes[0].points[0].slice(1),[104,40,248.7,120.4]);
 A(x.probes[0].notes.some(t=>/started 71 minutes after/.test(t)));A.equal(x.probes[0].heating_rate_f_per_hour.last_15_min,null);
 step("duplicate readings skipped, late start reported");

 // Two separate server instances logging the same reading at the same moment.
 wait(120);devices=[probe("p1",40.5,cook("c1","275",s1,41))];
 const twin=http.createServer(load());await new Promise(d=>twin.listen(4004,d));
 x=await Promise.all([cron(),cron(undefined,{},"http://127.0.0.1:4004"),cron(),cron(undefined,{},"http://127.0.0.1:4004")]);
 A(x.every(r=>r.status===200));A.equal(x.reduce((a,r)=>a+r.saved,0),1);A.equal((await history()).cooks[0].probes[0].readings_recorded,2);
 step("overlapping runs save a reading once");

 // 18 F per hour: 10 C per hour, 1/3 C every 2 minutes. A gap, then back to normal.
 for(let i=1;i<=20;i++){wait(120);devices=[probe("p1",40.5+i/3,cook("c1","275",s1,40.5+i/3))];A.equal((await cron()).saved,1)}
 x=(await history()).cooks[0].probes[0];A.deepEqual([x.heating_rate_f_per_hour.last_15_min,x.heating_rate_f_per_hour.last_30_min],[18,18]);A.equal(x.gaps.length,0);
 wait(1800);devices=[probe("p1",52,cook("c1","275",s1,52,"Resting",60))];await cron();
 x=(await history({cook_id:"c1"})).cooks[0].probes[0];A.equal(x.gaps.length,1);A.equal(x.gaps[0].minutes,30);A(x.notes.some(t=>/1 gap/.test(t)));
 A.equal(x.heating_rate_f_per_hour.last_15_min,null);A.deepEqual(x.state_changes.map(s=>s.state),["Started","Resting"]);A.deepEqual(x.target_changes.map(t=>t.target.c),[57,60]);
 step("heating rate, gaps, target and state changes");

 // The next cook starts straight away on the same probe.
 wait(120);devices=[probe("p1",5,cook("c2","Brisket",sec(),5))];await cron();
 x=await history();A.deepEqual(x.cooks.map(c=>c.cook_id),["c2"]);
 x=(await history({list:true})).cooks;A.deepEqual(x.map(c=>c.cook_id),["c2","c1"]);A.equal(x[1].peak.c,52);A.equal(x[1].duration_minutes,Math.round((Date.parse(x[1].last_reading_at)/1000-s1)/60));
 A.equal((await history({cook_id:"c1"})).cooks[0].probes[0].readings_recorded,23);
 step("a new cook starting");

 // 14 hours, two probes, each with its own cook, plus an idle probe. The peak falls between evenly spaced points.
 wait(3600);const s3=sec();
 for(let i=0;i<420;i++){wait(120);const hot=i===200?95:0; // 200 is not an evenly spaced point
  devices=[probe("p1",hot||20+i*.15,cook("c3","Pork",s3,hot||20)),probe("p2",30+i*.1,cook("c4","Beef",s3,30)),probe("p3",21,null)];
  x=await cron();A.deepEqual([x.saved,x.skipped],[2,1])}
 x=await history();A.deepEqual(x.cooks.map(c=>c.name).sort(),["Beef","Pork"]);
 A(x.cooks.reduce((a,c)=>a+c.probes[0].points.length,0)<=150);
 x=(await history({cook_id:"c3"})).cooks[0];const p=x.probes[0],all=[...fake.db.get("meater:cook:c3:readings").keys()].map(k=>+k.split("|")[1]).sort((a,b)=>a-b);
 A.equal(p.readings_recorded,420);A(p.points.length<=150&&p.points.length>=148);A.equal(p.gaps.length,0);A.equal(p.heating_rate_f_per_hour.last_30_min,8.1);
 A.equal(p.points[0][0],new Date(all[0]*1000).toISOString());A.equal(p.points.at(-1)[0],new Date(all.at(-1)*1000).toISOString());
 A(p.points.some(r=>r[2]===95&&r[0]===p.peak.at));A.equal(x.peak.c,95);A(p.points.every((r,i)=>!i||r[0]>p.points[i-1][0]));
 step("two probes, long cook trimmed to "+p.points.length+" points ("+JSON.stringify(x).length+" characters)");

 // Two probes sharing one cook id stay separate.
 wait(3600);devices=[probe("p1",30,cook("c5","Lamb",sec(),30)),probe("p2",35,cook("c5","Lamb",sec(),35))];A.equal((await cron()).saved,2);
 x=await history();A.equal(x.cooks.length,1);A.deepEqual(x.cooks[0].probes.map(q=>[q.probe_id,q.points[0][2]]),[["p1",30],["p2",35]]);
 // Odd data is skipped, not fatal.
 wait(120);devices=[{id:"p1",cook:{id:"c5"}},probe("p2",null,cook("c5","Lamb",sec(),1)),probe("p3",9,cook(undefined,"X",sec(),1)),{id:"p4",temperature:{internal:33},updated_at:sec(),cook:{id:"c6"}}];
 x=await cron();A.deepEqual([x.status,x.saved,x.skipped],[200,1,3]);x=(await history({cook_id:"c6"})).cooks[0];A.equal(x.started_at,null);A.equal(x.probes[0].points[0][3],null);
 step("shared cook id and odd data");

 A([...fake.db.keys()].filter(k=>k!=="meater:cooks").every(k=>fake.ttl.get(k)===180*86400));
 wait(1200);x=(await history()).cooks[0];A.equal(x.in_progress,false);A(x.probes[0].notes.some(t=>/not live/.test(t)));
 wait(180*86400);devices=[probe("p1",30,cook("c7","New",sec(),30))];await cron();A.deepEqual([...fake.db.get("meater:cooks").keys()],["c7"]);
 step("180 day expiry");

 for(const args of [{cook_id:""},{cook_id:5},{cook_id:"x".repeat(201)},{list:"yes"}])A((await history(args)).error);
 for(const path of ["/history","/cron","/cron/log/history"])A.equal((await f(path)).status,404);
 A.equal((await f("/mcp",{method:"POST",body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"get_cook_history"}})})).status,401);
 step("history only through the signed-in endpoint");

 // Storage down in every way: cron reports it, history explains it, live status never notices.
 const live=async()=>{wait(31);devices=[probe("p1",31,cook("c7","New",sec(),31))];n=fake.requests;const r=await tool("get_meater_status",{});A(!r.isError);A.equal(JSON.parse(r.content[0].text).probes[0].internal.c,31);A.equal(fake.requests,n)};
 const broken=async()=>{wait(120);devices=[probe("p1",31,cook("c7","New",sec(),31))];x=await cron();A.equal(x.status,502);A.equal(x.error,"log_failed");const e=(await history()).error;A.match(e,/storage/);A.match(e,/not affected/);await live()};
 for(const m of ["error","html","partial"]){fake.mode=m;await broken()}fake.mode="ok";
 process.env.KV_REST_API_TOKEN="wrong-token";await broken();process.env.KV_REST_API_TOKEN=TOKEN;
 process.env.KV_REST_API_URL="http://127.0.0.1:4999";await broken();process.env.KV_REST_API_URL="not a url";await broken();
 process.env.KV_REST_API_URL="http://127.0.0.1:4003/";wait(120);devices=[probe("p1",32,cook("c7","New",sec(),32))];A.equal((await cron()).saved,1);
 step("storage down, then recovered");

 process.env.MEATER_PASSWORD="bad";const other=http.createServer(load());await new Promise(d=>other.listen(4005,d));
 x=await cron(undefined,{},"http://127.0.0.1:4005");A.equal(x.status,502);A.match(x.message,/MEATER rejected/);process.env.MEATER_PASSWORD="pw";
 A(logged.length>400);for(const secret of [SECRET,TOKEN,"wrong-token","test-passphrase-long","internal"+'"'])A(!logged.join("\n").includes(secret));
 step("MEATER errors reported, no secrets logged");
 // The schedule is only deployed once both history settings exist, so free Vercel accounts can deploy.
 const names=["CRON_SECRET","KV_REST_API_URL","KV_REST_API_TOKEN","UPSTASH_REDIS_REST_URL","UPSTASH_REDIS_REST_TOKEN"];let v2=0;
 const config=async(on)=>{for(const k of names)delete process.env[k];for(const k of on)process.env[k]="x";return (await import("../vercel.mjs?"+v2++)).config};
 for(const on of [[],["CRON_SECRET"],["KV_REST_API_URL","KV_REST_API_TOKEN"],["CRON_SECRET","KV_REST_API_URL"]]){const c=await config(on);A.equal(c.crons,undefined);A.equal(c.rewrites.length,1)}
 for(const on of [names.slice(0,3),["CRON_SECRET",...names.slice(3)]])A.deepEqual((await config(on)).crons,[{path:"/cron/log",schedule:"*/2 * * * *"}]);
 step("logger scheduled only when history is set up");
 console.log("ALL PASS");process.exit()});
