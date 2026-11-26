/* 神将询问弹窗可复现点击探测：node tools/ui_god_probes.js（需先 python3 tools/serve.py 8899） */
// E3：本脚本用 SGS_UI.freeze 伪造请求，默认退役；仅复现历史缺陷时 LEGACY_FREEZE=1 运行。
if (process.env.LEGACY_FREEZE !== '1') { console.log('SKIP legacy freeze script (E3)：历史证据脚本已退役，不作为本轮证据'); process.exit(0); }
const puppeteer=require('puppeteer-core');const CHROME=process.env.CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{const b=await puppeteer.launch({executablePath:CHROME,headless:'new',args:['--no-sandbox','--disable-gpu']});const p=await b.newPage();
await p.setViewport({width:1280,height:800,deviceScaleFactor:1});
await p.goto('http://127.0.0.1:8899/',{waitUntil:'load'});await sleep(1200);
await p.evaluate(()=>{
 const D=window.SGS_DATA,G=window.SGS.Game;
 const g=new G({mode:'5p',seed:7,humanSeat:0,agents:[],paceFactor:0,mulligan:false,packs:['神'],onUpdate(){}});g.pause=async()=>{};
 g.players=[203,204,205,206].map((id,i)=>{const gd=D.GOD_GENERALS.find(x=>x.id===id);return {seat:i,name:'P'+i,isHuman:i===0,role:'rebel',alive:true,hp:gd.hp,maxHp:gd.hp,general:Object.assign({},gd),skills:gd.skills.slice(),hand:[],equips:{weapon:null,armor:null,offhorse:null,defhorse:null},judges:[],flags:{},marks:{},used:{},once:{},skip:{}};});
 const me=g.players[0];
 me.hand=[g.makeCard('sha','spade',7,991001),g.makeCard('shan','heart',2,991002),g.makeCard('tao','club',9,991003),g.makeCard('wuzhong','diamond',4,991004)];
 me.marks={stars:[g.makeCard('sha','spade',3,991011),g.makeCard('tao','heart',9,991012),g.makeCard('shan','diamond',6,991013)]};
 g.started=true;g.phase='play';g.currentSeat=0;g.turnCount=2;window.__me=me;
 SGS_UI.render(g);
});
const cases=[
 ['dlg_yeyan_alloc',{type:'chooseOption',reason:'【业炎】：为 P1 分配几点伤害？（剩余 3 点）',options:[{id:'2',label:'分配 2 点火焰伤害'},{id:'1',label:'分配 1 点火焰伤害'},{id:'0',label:'不分配伤害'}]},'.modal .option-btn[data-id="2"]'],
 ['dlg_qixing_opt',{type:'chooseOption',reason:'【七星】：是否用任意张手牌替换等量的「星」？',options:[{id:'yes',label:'替换'},{id:'no',label:'不替换'}]},'.modal .option-btn[data-id="yes"]'],
 ['dlg_dawu_x',{type:'chooseOption',reason:'【大雾】：是否将 X 张「星」置入弃牌堆，令至多 X 名角色获得「大雾」标记？（可用「星」3 张）',options:[{id:'2',label:'置入 2 张「星」，令至多 2 名角色获得「大雾」'},{id:'1',label:'置入 1 张「星」，令至多 1 名角色获得「大雾」'},{id:'0',label:'不发动'}]},'.modal .option-btn[data-id="2"]'],
 ['dlg_qinyin',{type:'chooseOption',reason:'【琴音】：是否令所有角色各回复 1 点体力，或令所有角色各失去 1 点体力？',options:[{id:'heal',label:'所有角色各回复 1 点体力'},{id:'lose',label:'所有角色各失去 1 点体力'}]},'.modal .option-btn[data-id="lose"]'],
 ['dlg_guixin',{type:'chooseOption',reason:'【归心】：是否获得每名其他角色区域里的一张牌，然后翻面？2',options:[{id:'yes',label:'发动'},{id:'no',label:'不发动'}]},'.modal .option-btn[data-id="yes"]'],
];
const res=[];
for(const [name,req,sel] of cases){
 await p.evaluate((r)=>{const me=window.__me;const q=Object.assign({},r);q.player=me;SGS_UI.freeze(q);},req);
 await sleep(320);
 await p.screenshot({path:'out/ui/b9/ui_'+name+'.png'});
 const clicked=await p.evaluate((s)=>{const el=document.querySelector(s);if(el){el.click();return true;}return false;},sel);
 await sleep(300);
 const ans=await p.evaluate(()=>SGS_UI._state().lastAnswer);
 res.push({name,clicked,ans});
}
const bad=res.filter(r=>!r.clicked||r.ans==null);
console.log(JSON.stringify(res,null,1));
console.log('SUMMARY pass='+(res.length-bad.length)+' fail='+bad.length+' total='+res.length);
process.exitCode=bad.length?1:0;
await b.close();})().catch(e=>{console.error(e);process.exit(1)});
