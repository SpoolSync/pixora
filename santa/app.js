/* Pixora Secret Santa.
   - Sign-in is just email + a 4-digit PIN: the first time makes the Pixora account, after that it signs in.
     The private copy (your key pair, your wishlist, your exchanges) is encrypted on the phone with a key made
     from that PIN and kept at apps/santa/users/<uid>.
   - An exchange lives at apps/santa/groups/<gid>. Joining needs the secret in the invite link.
   - The organizer's phone draws names and seals each match to the giver's public key. Each pair gets a fresh
     key; the giftee's phone encrypts their wishlist with it. So only the person who drew you can read your
     list. The organizer, Pixora and the server see only scrambled bytes. */
(function(){
"use strict";
var $=function(s){return document.querySelector(s);};
var esc=function(v){return String(v==null?"":v).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});};
var S={st:null,uid:null,db:null,gid:null,g:null,members:{},pairDoc:null,pair:null,wkDoc:null,wk:null,giftWish:null,reveal:{},tab:"giftee",cfgDraft:null,cfgDirty:false,wishDraft:null,loaded:false,err:"",subs:[],giftSub:null,giftFor:""};
function T(f){try{if(window.PixoraUsage)PixoraUsage.track(f);}catch(e){}}

/* ---------- crypto ---------- */
var te=new TextEncoder(),td=new TextDecoder();
function b64(u){var a=new Uint8Array(u),s="",i;for(i=0;i<a.length;i+=0x8000)s+=String.fromCharCode.apply(null,a.subarray(i,i+0x8000));return btoa(s);}
function ub(s){var b=atob(s),o=new Uint8Array(b.length),i;for(i=0;i<b.length;i++)o[i]=b.charCodeAt(i);return o;}
var RSA={name:"RSA-OAEP",hash:"SHA-256"};
function randKey(){return b64(crypto.getRandomValues(new Uint8Array(32)));}
function randId(n){var a="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",r=crypto.getRandomValues(new Uint8Array(n)),s="",i;for(i=0;i<n;i++)s+=a[r[i]%62];return s;}
async function sha(s){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",te.encode(s)))).map(function(x){return x.toString(16).padStart(2,"0");}).join("");}
async function genKeys(){var kp=await crypto.subtle.generateKey({name:"RSA-OAEP",hash:"SHA-256",modulusLength:2048,publicExponent:new Uint8Array([1,0,1])},true,["encrypt","decrypt"]);
  return {pub:JSON.stringify(await crypto.subtle.exportKey("jwk",kp.publicKey)),priv:JSON.stringify(await crypto.subtle.exportKey("jwk",kp.privateKey))};}
function impPub(j){return crypto.subtle.importKey("jwk",JSON.parse(j),RSA,false,["encrypt"]);}
var privKey=null;
async function myPriv(){if(!privKey)privKey=await crypto.subtle.importKey("jwk",JSON.parse(S.st.priv),RSA,false,["decrypt"]);return privKey;}
async function aesEnc(key,obj){var iv=crypto.getRandomValues(new Uint8Array(12));return {iv:b64(iv),c:b64(await crypto.subtle.encrypt({name:"AES-GCM",iv:iv},key,te.encode(JSON.stringify(obj))))};}
async function aesDec(key,o){return JSON.parse(td.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:ub(o.iv)},key,ub(o.c))));}
async function pinKey(pin,salt){var base=await crypto.subtle.importKey("raw",te.encode(pin),"PBKDF2",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"PBKDF2",salt:ub(salt),iterations:300000,hash:"SHA-256"},base,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);}
async function symEnc(k,obj){var key=await crypto.subtle.importKey("raw",ub(k),"AES-GCM",false,["encrypt"]),iv=crypto.getRandomValues(new Uint8Array(12));
  return {iv:b64(iv),c:b64(await crypto.subtle.encrypt({name:"AES-GCM",iv:iv},key,te.encode(JSON.stringify(obj))))};}
async function symDec(k,o){var key=await crypto.subtle.importKey("raw",ub(k),"AES-GCM",false,["decrypt"]);
  return JSON.parse(td.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:ub(o.iv)},key,ub(o.c))));}
async function seal(pub,obj){var k=randKey(),w=b64(await crypto.subtle.encrypt({name:"RSA-OAEP"},await impPub(pub),ub(k))),box=await symEnc(k,obj);return {w:w,iv:box.iv,c:box.c};}
async function unseal(o){var k=b64(await crypto.subtle.decrypt({name:"RSA-OAEP"},await myPriv(),ub(o.w)));return symDec(k,o);}

/* ---------- private state (encrypted by the kit) ---------- */
function blankWish(){return {items:["","","","",""],sizes:"",loves:"",avoid:"",address:""};}
function str(v,n){return typeof v==="string"?v.slice(0,n):"";}
function clean(s){
  var w=s.wish&&typeof s.wish==="object"?s.wish:{},items=Array.isArray(w.items)?w.items:[];
  return {priv:str(s.priv,5000),pub:str(s.pub,2000),
    wish:{items:[0,1,2,3,4].map(function(i){return str(items[i],160);}),sizes:str(w.sizes,120),loves:str(w.loves,200),avoid:str(w.avoid,200),address:str(w.address,300)},
    groups:(Array.isArray(s.groups)?s.groups:[]).filter(function(g){return g&&/^[A-Za-z0-9]{20}$/.test(g.id);}).map(function(g){return {id:g.id,k:str(g.k,40),title:str(g.title,60)};}).slice(0,30),
    ts:+s.ts||0};
}
var saveT=null,saving=false,saveAgain=false;
function save(){S.st.ts=Date.now();clearTimeout(saveT);saveT=setTimeout(push,500);}
async function push(){
  if(!S.key||!S.uid)return;if(saving){saveAgain=true;return;}saving=true;
  try{var box=await aesEnc(S.key,S.st);await S.db.doc("apps/santa/users/"+S.uid).set({v:1,salt:S.salt,iv:box.iv,c:box.c,ts:S.st.ts});}catch(e){}
  saving=false;if(saveAgain){saveAgain=false;push();}
}

/* ---------- helpers ---------- */
function cfg(){return S.g||{};}
function nameOf(id){return (S.members[id]&&S.members[id].name)||"Someone";}
function money(){return cfg().budget?(cfg().currency||"CAD")+" "+cfg().budget:"";}
function parseDay(d){if(!d||!/^\d{4}-\d{2}-\d{2}$/.test(d))return null;var p=d.split("-").map(Number);return new Date(p[0],p[1]-1,p[2]);}
function daysLeft(){var d=parseDay(cfg().date);if(!d)return null;var t=new Date();t.setHours(0,0,0,0);return Math.round((d-t)/864e5);}
function fmtDay(d){var x=parseDay(d);return x?x.toLocaleDateString(undefined,{weekday:"short",month:"short",day:"numeric"}):"";}
function ships(){return cfg().mode==="ship"||cfg().mode==="both";}
function flash(id,msg){var n=document.getElementById(id);if(n){n.textContent=msg;setTimeout(function(){if(n.textContent===msg)n.textContent="";},4500);}}
function inviteLink(){var mine=S.st.groups.find(function(x){return x.id===S.gid;});return mine&&mine.k?location.origin+location.pathname+"#j="+S.gid+"."+mine.k:"";}
function gRef(p){return S.db.doc("apps/santa/groups/"+S.gid+(p?"/"+p:""));}
function gCol(c){return S.db.collection("apps/santa/groups/"+S.gid+"/"+c);}
var isOwner=function(){return !!S.g&&S.g.owner===S.uid;};

/* ---------- header ---------- */
function header(){
  var home=!S.gid;
  $("#backWrap").innerHTML=home?"":'<button class="back" data-a="home">‹ My exchanges</button>';
  $("#title").textContent=home?"Secret Santa":(cfg().title||"Secret Santa");
  var f=[];
  if(!home&&S.g){var dl=daysLeft();
    if(cfg().date)f.push(fmtDay(cfg().date)+(cfg().time?" · "+cfg().time:""));
    if(dl!=null)f.push(dl>1?dl+" days to go":dl===1?"Tomorrow":dl===0?"Today":"Done");
    if(money())f.push("Budget "+money());
    if(cfg().place)f.push(cfg().place);}
  if(home)f.push("Draw names, share wishlists, keep it secret");
  $("#facts").innerHTML=f.map(function(x){return "<span>"+esc(x)+"</span>";}).join("");
  var tabs=[];
  if(!home&&S.members[S.uid]){tabs=[["giftee","Giftee"],["wish","Wishlist"],["group","Group"]];if(isOwner())tabs.push(["setup","Setup"]);}
  $("#tabs").innerHTML=tabs.map(function(t){return '<button role="tab" data-tab="'+t[0]+'" aria-selected="'+(S.tab===t[0])+'">'+t[1]+"</button>";}).join("");
}

/* ---------- views ---------- */
function vHome(){
  var gs=S.st.groups;
  return '<div class="card"><h2>Your exchanges</h2>'+(gs.length?gs.map(function(g){return '<button class="grp" data-open="'+esc(g.id)+'"><span>'+esc(g.title||"Secret Santa")+'</span><span aria-hidden="true">›</span></button>';}).join(""):'<p class="mut">None yet. Start one, or open the invite link a friend sent you.</p>')+'</div>'+
  '<div class="card"><h2>Start a new Secret Santa</h2><p class="mut">You\'ll set the budget, date and rules, then send your friends one invite link.</p>'+
  '<label for="nt">Name of the exchange</label><input id="nt" maxlength="60" placeholder="Friendsmas 2026">'+
  '<label for="nn">Your name</label><input id="nn" maxlength="40" autocomplete="nickname" placeholder="Sachin">'+
  '<button class="btn red" data-a="create">Create</button><div class="note" id="hnote"></div></div>'+
  '<div class="card"><h2>Got an invite?</h2><label for="il">Paste the invite link</label><input id="il" autocapitalize="off" placeholder="https://spoolsync.github.io/pixora/santa/#j=…"><button class="btn ghost" data-a="paste">Open invite</button><div class="note" id="inote"></div></div>'+foot();
}
function foot(){return '<p class="foot">Signed in as '+esc(S.email||"")+' · <button data-a="signout">Sign out</button> · <a href="../" style="color:inherit">Pixora apps</a></p>';}
function vJoin(){
  return '<div class="card"><h2>Join '+esc(cfg().title||"this Secret Santa")+'</h2><p class="mut">Pick the name your friends know you by. Only the person who draws you will ever see your wishlist.</p>'+
  '<label for="jn">Your name</label><input id="jn" maxlength="40" autocomplete="nickname"><button class="btn" data-a="join">Join</button><div class="note" id="jnote"></div></div>';
}
function vGiftee(){
  var st=cfg().status||"open",n=Object.keys(S.members).length;
  if(st==="open")return '<div class="card"><h2>Names aren\'t drawn yet</h2><p class="mut">'+n+(n===1?" person has":" people have")+" joined. Fill in your wishlist now. It's shared with your Santa automatically after the draw.</p>"+(isOwner()?'<button class="btn" data-tab="setup">Go to setup</button>':"")+"</div>";
  if(!S.pair)return '<div class="card warn"><h2>You\'re not in this draw</h2><p class="mut">You joined after names were drawn. Ask the organizer to redo the draw.</p></div>';
  var g=S.pair.to,w=S.giftWish,wl;
  if(!w)wl='<p class="mut">'+esc(nameOf(g))+" hasn't opened the app since the draw, so their wishlist isn't shared yet. Nudge the group chat.</p>";
  else{var items=(w.items||[]).filter(function(x){return x&&String(x).trim();});
    wl=(items.length?'<ul class="wl">'+items.map(function(i){return "<li>"+esc(i)+"</li>";}).join("")+"</ul>":'<p class="mut">No gift ideas listed yet.</p>')+
      (w.loves?"<p><b>Loves:</b> "+esc(w.loves)+"</p>":"")+(w.sizes?"<p><b>Sizes:</b> "+esc(w.sizes)+"</p>":"")+
      (w.avoid?"<p><b>Please avoid:</b> "+esc(w.avoid)+"</p>":"")+(ships()&&w.address?"<p><b>Ship to:</b><br>"+esc(w.address).replace(/\n/g,"<br>")+"</p>":"");}
  var by=cfg().mode==="ship"&&cfg().shipBy?cfg().shipBy:cfg().date;
  var ready=!!(S.members[S.uid]&&S.members[S.uid].ready);
  return '<div class="drawn">'+confetti()+'<div class="k">My drawn name</div><div class="box"><div class="nm">'+esc(nameOf(g))+'</div></div><div class="sub">'+esc([money()&&"Spend about "+money(),by&&"by "+fmtDay(by)].filter(Boolean).join(" · "))+"</div></div>"+
    (cfg().theme?'<div class="card"><b>Theme:</b> '+esc(cfg().theme)+"</div>":"")+
    '<div class="card"><h2>'+esc(nameOf(g))+"'s wishlist</h2>"+wl+
    '<label class="chk"><input type="checkbox" id="ready"'+(ready?" checked":"")+"> I've got the gift</label><p class=\"small mut\">The group only sees that you're ready, never what you bought or for whom.</p></div>"+
    '<p class="small mut">Keep this screen to yourself. Nobody else, not even the organizer, can see who you drew.</p>';
}
function confetti(){var c=["#e2b13c","#cf4a3f","#4f7fd6","#1f8a4c","#e48173"],o="",i;
  for(i=0;i<26;i++){var x=(i*37)%97,y=i%2?(i*7)%12:88+(i*5)%10;o+='<rect x="'+x+'%" y="'+y+'%" width="7" height="11" rx="1.5" fill="'+c[i%5]+'" style="animation-delay:'+(i%8)*60+'ms;transform-box:fill-box;transform-origin:center"/>';}
  return '<svg class="confetti" aria-hidden="true">'+o+"</svg>";}
function vWish(){
  var w=S.wishDraft,st=cfg().status||"open";
  return '<div class="card"><h2>My wishlist</h2><p class="mut">Only the person who draws your name can read this.'+(st==="open"?" It unlocks for them after the draw.":S.wk?" Your Santa can see it now.":"")+"</p>"+
  w.items.map(function(v,i){return '<label for="wi'+i+'">Gift idea '+(i+1)+'</label><input id="wi'+i+'" data-w="items.'+i+'" value="'+esc(v)+'" maxlength="160"'+(i===0?' placeholder="A cozy wool scarf in navy"':"")+">";}).join("")+
  '<label for="wl">Things I love</label><input id="wl" data-w="loves" value="'+esc(w.loves)+'" maxlength="200" placeholder="Coffee, board games, anything matcha">'+
  '<label for="ws">My sizes</label><input id="ws" data-w="sizes" value="'+esc(w.sizes)+'" maxlength="120" placeholder="Shirt M, shoe 9">'+
  '<label for="wa">Please avoid</label><input id="wa" data-w="avoid" value="'+esc(w.avoid)+'" maxlength="200" placeholder="Candles, mugs">'+
  (ships()?'<label for="wad">Shipping address</label><textarea id="wad" data-w="address" maxlength="300">'+esc(w.address)+"</textarea>":"")+
  '<button class="btn" data-a="saveWish">Save wishlist</button><div class="note" id="wnote"></div><p class="small mut">The same wishlist is used in every exchange you\'re in.</p></div>';
}
function vGroup(){
  var ids=Object.keys(S.members).sort(function(a,b){return nameOf(a).localeCompare(nameOf(b));}),st=cfg().status||"open";
  var rdy=ids.filter(function(i){return S.members[i].ready;}).length,rev="";
  if(st==="revealed")rev='<div class="card"><h2>The big reveal</h2><ul class="people">'+ids.map(function(g){return "<li><span>"+esc(nameOf(g))+" → "+(S.reveal[g]?esc(nameOf(S.reveal[g].to)):'<span class="mut">hasn\'t opened the app yet</span>')+"</span></li>";}).join("")+"</ul></div>";
  var mode={person:"In person",ship:"Shipping gifts",both:"In person + shipping"}[cfg().mode]||"";
  var link=inviteLink();
  return rev+'<div class="card"><h2>'+ids.length+" in the group</h2>"+(st!=="open"?'<p class="mut">'+rdy+" of "+ids.length+" have their gift.</p>":"")+
  '<ul class="people">'+ids.map(function(i){return "<li><span>"+esc(nameOf(i))+(i===S.uid?" (you)":"")+(S.g.owner===i?' <span class="small mut">organizer</span>':"")+"</span>"+(st!=="open"?'<span class="pill'+(S.members[i].ready?" ok":"")+'">'+(S.members[i].ready?"Ready":"Shopping")+"</span>":"")+"</li>";}).join("")+"</ul>"+
  (st==="open"&&link?'<label>Invite friends with this link</label><div class="link">'+esc(link)+'</div><button class="btn" data-a="share">Share invite</button><button class="btn ghost" data-a="copy">Copy link</button><div class="note" id="gnote"></div>':"")+"</div>"+
  '<div class="card"><h2>The plan</h2><p>'+esc([mode,money()&&"Budget "+money(),cfg().date&&fmtDay(cfg().date)+(cfg().time?" at "+cfg().time:""),cfg().place].filter(Boolean).join(" · ")||"Waiting on the organizer.")+"</p>"+
  (cfg().mode!=="person"&&cfg().shipBy?"<p><b>Ship by:</b> "+esc(fmtDay(cfg().shipBy))+"</p>":"")+(cfg().theme?"<p><b>Theme:</b> "+esc(cfg().theme)+"</p>":"")+(cfg().notes?"<p>"+esc(cfg().notes)+"</p>":"")+"</div>"+
  (!isOwner()&&st==="open"?'<button class="btn ghost" data-a="leave">Leave this exchange</button>':"");
}
function vSetup(){
  var c=S.cfgDraft,ids=Object.keys(S.members),st=cfg().status||"open";
  var opt=function(sel){return ids.map(function(i){return '<option value="'+esc(i)+'"'+(sel===i?" selected":"")+">"+esc(nameOf(i))+"</option>";}).join("");};
  var ex=(c.exclusions||[]).map(function(p){return p.split("|");}).filter(function(p){return S.members[p[0]]&&S.members[p[1]];});
  var f=function(id,key,lab,attrs){return '<label for="'+id+'">'+lab+'</label><input id="'+id+'" data-c="'+key+'" value="'+esc(c[key])+'" '+(attrs||"")+">";};
  return '<div class="card"><h2>Event details</h2>'+
  f("ct","title","Event name",'maxlength="60"')+
  '<div class="row"><div>'+f("cb","budget","Budget per gift",'inputmode="decimal" maxlength="8" placeholder="40"')+'</div><div><label for="cc">Currency</label><select id="cc" data-c="currency">'+["CAD","USD","INR","GBP","EUR"].map(function(x){return "<option"+(c.currency===x?" selected":"")+">"+x+"</option>";}).join("")+"</select></div></div>"+
  '<div class="row"><div>'+f("cd","date","Exchange date",'type="date"')+"</div><div>"+f("ctm","time","Time",'type="time"')+"</div></div>"+
  '<label for="cm">How are gifts exchanged?</label><select id="cm" data-c="mode">'+[["person","Everyone in person"],["ship","Everyone ships gifts"],["both","Mix of in person and shipping"]].map(function(o){return '<option value="'+o[0]+'"'+(c.mode===o[0]?" selected":"")+">"+o[1]+"</option>";}).join("")+"</select>"+
  (c.mode!=="person"?f("csb","shipBy","Ship gifts by",'type="date"'):"")+
  f("cp","place","Place",'maxlength="100" placeholder="Sachin\'s place"')+
  f("cth","theme","Theme (optional)",'maxlength="100" placeholder="Something handmade + a snack"')+
  '<label for="cn">Notes for everyone</label><textarea id="cn" data-c="notes" maxlength="400">'+esc(c.notes)+"</textarea>"+
  '<button class="btn" data-a="saveCfg">Save details</button><div class="note" id="cnote"></div></div>'+
  '<div class="card"><h2>Who can\'t draw whom</h2><p class="mut small">Couples, roommates, siblings: they\'ll never draw each other.</p><ul class="people">'+
  (ex.map(function(p){return "<li><span>"+esc(nameOf(p[0]))+" ↔ "+esc(nameOf(p[1]))+'</span><button class="x" data-unex="'+esc(p.join("|"))+'">Remove</button></li>';}).join("")||'<li class="mut">No exclusions.</li>')+"</ul>"+
  (ids.length>1?'<div class="row"><div><label for="ea">Person</label><select id="ea">'+opt(ids[0])+'</select></div><div><label for="eb">Can\'t draw</label><select id="eb">'+opt(ids[1])+'</select></div></div><button class="btn ghost" data-a="addEx">Add exclusion</button><div class="note" id="enote"></div>':'<p class="mut small">Add exclusions once people join.</p>')+
  '<label class="chk"><input type="checkbox" id="noswap"'+(c.noSwap?" checked":"")+"> Avoid two people drawing each other</label></div>"+
  '<div class="card"><h2>Draw names</h2><p class="mut">'+ids.length+" joined. "+(st==="open"?"Draw once everyone is in.":st==="drawn"?"Names are drawn. You only see your own giftee, like everyone else.":"The reveal is on.")+"</p>"+
  (st==="open"?'<ul class="people">'+ids.map(function(i){return "<li><span>"+esc(nameOf(i))+"</span>"+(i!==S.uid?'<button class="x" data-rm="'+esc(i)+'">Remove</button>':"")+"</li>";}).join("")+"</ul>":"")+
  (st==="open"?'<button class="btn red" data-a="draw"'+(ids.length<3?" disabled":"")+">Draw names</button>"+(ids.length<3?'<p class="small mut">Need at least 3 people.</p>':""):"")+
  (st==="drawn"?'<button class="btn" data-a="reveal">Start the reveal</button><button class="btn ghost" data-a="redo">Redo the draw</button>':"")+
  (st==="revealed"?'<button class="btn ghost" data-a="hide">Hide the reveal</button>':"")+
  '<div class="note" id="dnote"></div></div>'+
  '<div class="card"><h2>Delete this exchange</h2><p class="mut small">Removes it for everyone.</p><button class="btn ghost" data-a="delete">Delete exchange</button></div>';
}
function render(force){
  if(!S.st)return;
  header();
  var a=document.activeElement;
  if(!force&&a&&$("#view").contains(a)&&a.matches("input,textarea,select"))return;
  var h;
  if(!S.gid)h=vHome();
  else if(S.err)h='<div class="card warn"><p>'+esc(S.err)+'</p><button class="btn ghost" data-a="home">Back</button></div>';
  else if(!S.loaded)h='<div class="card"><p class="mut">Opening the exchange…</p></div>';
  else if(!S.members[S.uid])h=vJoin();
  else h=({giftee:vGiftee,wish:vWish,group:vGroup,setup:isOwner()?vSetup:vGiftee}[S.tab]||vGiftee)();
  $("#view").innerHTML=h;
}

/* ---------- opening an exchange ---------- */
function closeGroup(){S.subs.forEach(function(u){try{u();}catch(e){}});S.subs=[];if(S.giftSub)S.giftSub();S.giftSub=null;S.giftFor="";
  S.gid=null;S.g=null;S.members={};S.pairDoc=null;S.pair=null;S.wkDoc=null;S.wk=null;S.giftWish=null;S.reveal={};S.loaded=false;S.err="";S.cfgDraft=null;S.cfgDirty=false;S.joinKey=null;}
function draftCfg(){var g=S.g||{};return {title:g.title||"",budget:g.budget||"",currency:g.currency||"CAD",date:g.date||"",time:g.time||"",mode:g.mode||"person",shipBy:g.shipBy||"",place:g.place||"",theme:g.theme||"",notes:g.notes||"",exclusions:(g.exclusions||[]).slice(),noSwap:g.noSwap!==false};}
async function openGroup(gid,joinKey){
  closeGroup();S.gid=gid;S.joinKey=joinKey||null;S.tab="giftee";render(true);
  var tm=setTimeout(function(){if(!S.loaded){S.err="Can't reach this exchange. Check your connection, or ask for a fresh invite link.";render(true);}},12000);
  var mine=S.st.groups.find(function(x){return x.id===gid;});
  /* Member? (a member can read the group) */
  var isMember=false;
  try{var m=await gRef("members/"+S.uid).get();isMember=m.exists;}catch(e){}
  if(!isMember&&!joinKey){
    clearTimeout(tm);
    if(mine){S.st.groups=S.st.groups.filter(function(x){return x.id!==gid;});save();S.err="You're no longer in this exchange.";}
    else S.err="Open the invite link from your friend to join.";
    S.loaded=true;return render(true);
  }
  if(!isMember){ /* not yet a member: we can't read the group, show join */
    clearTimeout(tm);S.g={title:"this Secret Santa"};S.loaded=true;return render(true);
  }
  listenGroup(tm);
}
function listenGroup(tm){
  var gid=S.gid;
  S.subs.push(gRef().onSnapshot(function(s){
    if(S.gid!==gid)return;
    if(!s.exists){clearTimeout(tm);S.st.groups=S.st.groups.filter(function(x){return x.id!==gid;});save();S.err="This exchange was deleted.";S.loaded=true;return render(true);}
    S.g=s.data();if(!S.cfgDraft||!S.cfgDirty)S.cfgDraft=draftCfg();
    var mine=S.st.groups.find(function(x){return x.id===gid;});if(mine&&mine.title!==S.g.title){mine.title=S.g.title;save();}
    if(S.g.owner===S.uid&&S.tab==="giftee"&&!S.loaded&&(S.g.status||"open")==="open")S.tab="setup";
    onPair();publishWish();render();
  },function(){S.err="Couldn't open this exchange.";render(true);}));
  S.subs.push(gCol("members").onSnapshot(function(q){if(S.gid!==gid)return;var o={};q.docs.forEach(function(d){o[d.id]=d.data();});S.members=o;clearTimeout(tm);S.loaded=true;S.err="";render();},function(){}));
  S.subs.push(gRef("pairs/"+S.uid).onSnapshot(function(s){if(S.gid!==gid)return;S.pairDoc=s.exists?s.data():null;onPair();},function(){}));
  S.subs.push(gRef("wishkeys/"+S.uid).onSnapshot(function(s){if(S.gid!==gid)return;S.wkDoc=s.exists?s.data():null;S.wk=null;publishWish();},function(){}));
  S.subs.push(gCol("reveal").onSnapshot(function(q){if(S.gid!==gid)return;var o={};q.docs.forEach(function(d){o[d.id]=d.data();});S.reveal=o;onPair();},function(){}));
}
function watchGift(to,k){
  if(S.giftFor===to+k)return;S.giftFor=to+k;if(S.giftSub)S.giftSub();S.giftWish=null;var gid=S.gid;
  S.giftSub=gRef("wishlists/"+to).onSnapshot(async function(s){
    if(S.gid!==gid)return;var d=s.exists?s.data():null;
    if(d&&d.drawId===cfg().drawId){try{S.giftWish=await symDec(k,d);}catch(e){S.giftWish=null;}}else S.giftWish=null;render();
  },function(){});
}
async function onPair(){
  var p=S.pairDoc;S.pair=null;
  if(p&&p.drawId&&p.drawId===cfg().drawId&&(cfg().status||"open")!=="open"){try{S.pair=await unseal(p.s);watchGift(S.pair.to,S.pair.k);}catch(e){}}
  if(S.pair&&cfg().status==="revealed"&&!S.reveal[S.uid])gRef("reveal/"+S.uid).set({to:S.pair.to}).catch(function(){});
  render();
}
var pubbing=false;
async function publishWish(){
  var w=S.wkDoc;if(!w||!S.gid||w.drawId!==cfg().drawId||(cfg().status||"open")==="open"||pubbing)return;
  pubbing=true;
  try{var k=(await unseal(w.s)).k;S.wk=k;var cur=await gRef("wishlists/"+S.uid).get();var box=await symEnc(k,S.st.wish);
    if(!cur.exists||cur.data().drawId!==w.drawId||cur.data().ts!==S.st.ts)await gRef("wishlists/"+S.uid).set({drawId:w.drawId,iv:box.iv,c:box.c,ts:S.st.ts||0});}
  catch(e){}
  pubbing=false;render();
}

/* ---------- actions ---------- */
async function create(){
  var t=$("#nt").value.trim(),n=$("#nn").value.trim();
  if(!t||!n)return flash("hnote","Add a name for the exchange and your name.");
  flash("hnote","Creating…");
  try{
    var gid=randId(20),k=randId(24),jh=await sha(k);
    await S.db.doc("apps/santa/groups/"+gid).set({owner:S.uid,jh:jh,title:t.slice(0,60),currency:"CAD",mode:"person",status:"open",exclusions:[],noSwap:true,at:Date.now()});
    await S.db.doc("apps/santa/groups/"+gid+"/members/"+S.uid).set({name:n.slice(0,40),pub:S.st.pub,ready:false,t:k,at:Date.now()});
    S.st.groups.unshift({id:gid,k:k,title:t.slice(0,60)});save();T("create_group");
    await openGroup(gid);S.tab="setup";render(true);
  }catch(e){flash("hnote","Couldn't create it. Check your connection and try again.");}
}
async function join(){
  var n=$("#jn").value.trim();if(!n)return flash("jnote","Add your name first.");
  flash("jnote","Joining…");
  try{
    await gRef("members/"+S.uid).set({name:n.slice(0,40),pub:S.st.pub,ready:false,t:S.joinKey,at:Date.now()});
    var g=S.st.groups.find(function(x){return x.id===S.gid;});if(!g)S.st.groups.unshift({id:S.gid,k:S.joinKey,title:""});save();T("join_group");
    var gid=S.gid;closeGroup();S.gid=gid;S.tab="wish";S.wishDraft=JSON.parse(JSON.stringify(S.st.wish));listenGroup(setTimeout(function(){},1));render(true);
  }catch(e){flash("jnote","That invite link doesn't work anymore. Ask for a fresh one.");}
}
function parseInvite(s){var m=String(s||"").match(/#j=([A-Za-z0-9]{20})\.([A-Za-z0-9]{24})/);return m?{gid:m[1],k:m[2]}:null;}
async function saveWish(){
  S.st.wish=JSON.parse(JSON.stringify(S.wishDraft));save();T("save_wish");
  flash("wnote",S.wk?"Saved. Your Santa sees the update.":"Saved.");
  if(S.wk&&S.gid){try{var box=await symEnc(S.wk,S.st.wish);await gRef("wishlists/"+S.uid).set({drawId:cfg().drawId,iv:box.iv,c:box.c,ts:S.st.ts||0});}catch(e){flash("wnote","Saved on your phone. It'll reach your Santa when you're online.");}}
  else publishWish();
}
async function saveCfg(extra){
  var c=Object.assign({},S.cfgDraft,extra||{});
  var b=String(c.budget||"").replace(/[^0-9.]/g,"").slice(0,8);
  var up={title:(c.title||"Secret Santa").slice(0,60),budget:b,currency:c.currency,date:c.date||"",time:c.time||"",mode:c.mode,shipBy:c.shipBy||"",place:(c.place||"").slice(0,100),theme:(c.theme||"").slice(0,100),notes:(c.notes||"").slice(0,400),exclusions:c.exclusions||[],noSwap:!!c.noSwap};
  try{await gRef().update(up);S.cfgDirty=false;flash("cnote","Saved.");return true;}catch(e){flash("cnote","Couldn't save. Check your connection.");return false;}
}
function shuffle(a){for(var i=a.length-1;i>0;i--){var j=Math.floor(Math.random()*(i+1)),t=a[i];a[i]=a[j];a[j]=t;}return a;}
function solve(ids,ex,noSwap){
  for(var t=0;t<300;t++){
    var gs=shuffle(ids.slice()),used={},res={};
    var bad=function(g,r){return g===r||ex[g+"|"+r]||(noSwap&&ids.length>3&&res[r]===g);};
    var go=function(i){if(i===gs.length)return true;var g=gs[i],rs=shuffle(ids.slice());
      for(var x=0;x<rs.length;x++){var r=rs[x];if(used[r]||bad(g,r))continue;used[r]=1;res[g]=r;if(go(i+1))return true;delete used[r];delete res[g];}return false;};
    if(go(0))return res;
  }
  return null;
}
async function doDraw(){
  var ids=Object.keys(S.members),ex={};
  (S.cfgDraft.exclusions||[]).forEach(function(p){var a=p.split("|");ex[a[0]+"|"+a[1]]=1;ex[a[1]+"|"+a[0]]=1;});
  var res=solve(ids,ex,S.cfgDraft.noSwap);
  if(!res)return flash("dnote","No draw works with these exclusions. Remove one and try again.");
  flash("dnote","Drawing and sealing names…");
  var drawId=randId(16);
  try{
    var old=Object.keys(S.reveal);for(var i=0;i<old.length;i++)await gRef("reveal/"+old[i]).delete();
    for(var j=0;j<ids.length;j++){var g=ids[j],r=res[g],k=randKey();
      await gRef("pairs/"+g).set({drawId:drawId,s:await seal(S.members[g].pub,{to:r,k:k})});
      await gRef("wishkeys/"+r).set({drawId:drawId,s:await seal(S.members[r].pub,{k:k})});}
    await saveCfg();
    await gRef().update({status:"drawn",drawId:drawId,drawnAt:Date.now()});
    res=null;T("draw");S.tab="giftee";render(true);
  }catch(e){flash("dnote","The draw didn't finish. Tap Draw again.");}
}
async function delGroup(){
  var gid=S.gid,cols=["members","pairs","wishkeys","wishlists","reveal"];
  try{for(var i=0;i<cols.length;i++){if(cols[i]==="members")continue;var q=await gCol(cols[i]).get();for(var j=0;j<q.docs.length;j++)await q.docs[j].ref.delete();}
    var mq=await gCol("members").get();for(var m=0;m<mq.docs.length;m++)if(mq.docs[m].id!==S.uid)await mq.docs[m].ref.delete();
    await gRef().delete();await gRef("members/"+S.uid).delete().catch(function(){});}
  catch(e){return flash("dnote","Couldn't delete. Check your connection.");}
  closeGroup();S.st.groups=S.st.groups.filter(function(x){return x.id!==gid;});save();T("delete_group");render(true);
}
async function leave(){
  var gid=S.gid;
  try{await gRef("wishlists/"+S.uid).delete().catch(function(){});await gRef("members/"+S.uid).delete();}catch(e){return;}
  closeGroup();S.st.groups=S.st.groups.filter(function(x){return x.id!==gid;});save();render(true);
}
function armed(b,text){if(b.dataset.sure)return true;b.dataset.sure="1";b.textContent=text;return false;}

/* ---------- events ---------- */
document.addEventListener("click",async function(e){
  var b=e.target.closest("button,input[type=checkbox]");if(!b||!$("#app").contains(b))return;
  if(b.dataset.tab){S.tab=b.dataset.tab;if(S.tab==="wish")S.wishDraft=JSON.parse(JSON.stringify(S.st.wish));T("tab_"+S.tab);return render(true);}
  if(b.dataset.open){S.wishDraft=JSON.parse(JSON.stringify(S.st.wish));return openGroup(b.dataset.open);}
  if(b.id==="ready"){try{await gRef("members/"+S.uid).update({ready:b.checked,at:Date.now()});}catch(x){}return;}
  if(b.id==="noswap"){S.cfgDraft.noSwap=b.checked;S.cfgDirty=true;return saveCfg();}
  if(b.dataset.unex){S.cfgDraft.exclusions=S.cfgDraft.exclusions.filter(function(p){return p!==b.dataset.unex;});await saveCfg();return render(true);}
  if(b.dataset.rm){if(!armed(b,"Tap to remove"))return;try{await gRef("members/"+b.dataset.rm).delete();}catch(x){}return;}
  switch(b.dataset.a){
    case "home":closeGroup();history.replaceState(null,"",location.pathname);return render(true);
    case "create":return create();
    case "join":return join();
    case "paste":{var inv=parseInvite($("#il").value);if(!inv)return flash("inote","That doesn't look like a Secret Santa invite link.");return openGroup(inv.gid,inv.k);}
    case "saveWish":return saveWish();
    case "saveCfg":return saveCfg();
    case "addEx":{var a=$("#ea").value,c=$("#eb").value;if(a===c)return flash("enote","Pick two different people.");
      if(S.cfgDraft.exclusions.indexOf(a+"|"+c)<0&&S.cfgDraft.exclusions.indexOf(c+"|"+a)<0)S.cfgDraft.exclusions.push(a+"|"+c);await saveCfg();return render(true);}
    case "draw":return doDraw();
    case "redo":if(!armed(b,"Tap again: everyone gets a new name"))return;return doDraw();
    case "reveal":try{await gRef().update({status:"revealed"});T("reveal");}catch(x){}return;
    case "hide":try{await gRef().update({status:"drawn"});var ks=Object.keys(S.reveal);for(var i=0;i<ks.length;i++)await gRef("reveal/"+ks[i]).delete();}catch(x){}return;
    case "delete":if(!armed(b,"Tap again to delete for everyone"))return;return delGroup();
    case "leave":if(!armed(b,"Tap again to leave"))return;return leave();
    case "copy":try{await navigator.clipboard.writeText(inviteLink());flash("gnote","Copied.");}catch(x){flash("gnote","Press and hold the link to copy it.");}return;
    case "share":try{if(navigator.share)await navigator.share({title:cfg().title||"Secret Santa",text:"Join our Secret Santa:",url:inviteLink()});else{await navigator.clipboard.writeText(inviteLink());flash("gnote","Copied. Paste it in your group chat.");}}catch(x){}return;
    case "signout":closeGroup();return signOut();
  }
});
document.addEventListener("input",function(e){
  var t=e.target;
  if(t.dataset.w&&S.wishDraft){var p=t.dataset.w.split(".");if(p[1]!=null)S.wishDraft.items[+p[1]]=t.value;else S.wishDraft[p[0]]=t.value;}
  if(t.dataset.c&&S.cfgDraft){S.cfgDraft[t.dataset.c]=t.value;S.cfgDirty=true;if(t.dataset.c==="mode")render(true);}
});
document.addEventListener("focusout",function(){setTimeout(function(){if(!$("#view").contains(document.activeElement))render();},0);});

/* ---------- sign-in: email + 4-digit PIN ---------- */
function idb(mode,fn){return new Promise(function(res,rej){var r=indexedDB.open("pixora-santa",1);r.onupgradeneeded=function(){r.result.createObjectStore("kv");};
  r.onerror=function(){rej(r.error);};r.onsuccess=function(){var tx=r.result.transaction("kv",mode),q=fn(tx.objectStore("kv"));tx.oncomplete=function(){res(q?q.result:undefined);};tx.onerror=function(){rej(tx.error);};};});}
function kvGet(k){return idb("readonly",function(st){return st.get(k);}).catch(function(){return null;});}
function kvPut(k,v){return idb("readwrite",function(st){return st.put(v,k);}).catch(function(){});}
function kvDel(k){return idb("readwrite",function(st){return st.delete(k);}).catch(function(){});}
function authPw(email,pin){return "pxsanta1:"+pin+":"+email.trim().toLowerCase();}
var AUTHMSG={"auth/invalid-email":"That email doesn't look right.","auth/too-many-requests":"Too many tries. Wait a few minutes and try again.","auth/network-request-failed":"No connection. Check your internet and try again."};
function gate(html){$("#app").hidden=true;var g=$("#gate");g.hidden=false;g.innerHTML='<div class="card"><h2>Secret Santa</h2>'+html+"</div>";var f=g.querySelector("input");if(f)try{f.focus();}catch(e){}}
function gateSignIn(email,msg,withPw){
  gate('<p class="mut">Type your email and pick a 4-digit PIN. Use the same email and PIN next time, on any phone.</p>'+
    '<label for="ge">Email</label><input id="ge" type="email" autocomplete="username" autocapitalize="off" inputmode="email" value="'+esc(email||"")+'">'+
    '<label for="gp">4-digit PIN</label><input id="gp" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="current-password">'+
    (withPw?'<label for="gw">Your Pixora password</label><input id="gw" type="password" autocomplete="current-password"><p class="small mut">Only needed once on this phone.</p>':"")+
    '<button class="btn red" id="gGo">Continue</button><p class="note" id="gErr" style="color:var(--bad)">'+esc(msg||"")+"</p>");
  $("#gGo").onclick=signIn;$("#gate").onkeydown=function(e){if(e.key==="Enter")signIn();};
}
function gateUnlock(msg,fresh){
  gate('<p class="mut">Signed in as '+esc(S.email)+'. Type your 4-digit PIN to open it on this phone.</p>'+
    '<label for="gp">4-digit PIN</label><input id="gp" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="current-password">'+
    '<button class="btn red" id="gGo">Open</button><p class="note" id="gErr" style="color:var(--bad)">'+esc(msg||"")+"</p>"+
    (fresh?'<button class="btn ghost" id="gFresh">Start fresh with this PIN</button><p class="small mut">Your wishlist resets and you\'ll need to open your invite links again. If names were already drawn, ask the organizer to redo the draw.</p>':"")+
    '<button class="btn ghost" id="gOut">Use a different email</button>');
  $("#gGo").onclick=function(){unlock($("#gp").value);};$("#gate").onkeydown=function(e){if(e.key==="Enter")unlock($("#gp").value);};
  $("#gOut").onclick=signOut;if(fresh)$("#gFresh").onclick=function(){unlock($("#gp").value,true);};
}
var busy=false;
async function signIn(){
  if(busy)return;var em=$("#ge").value.trim(),pin=$("#gp").value,pw=$("#gw")&&$("#gw").value,err=$("#gErr");
  if(!/^\S+@\S+\.\S+$/.test(em)){err.textContent="Type your email.";return;}
  if(!/^\d{4}$/.test(pin)){err.textContent="The PIN is exactly 4 digits.";return;}
  busy=true;$("#gGo").disabled=true;err.style.color="var(--muted)";err.textContent="Opening…";
  var auth=firebase.auth();
  try{
    if(pw)await auth.signInWithEmailAndPassword(em,pw);
    else{try{await auth.signInWithEmailAndPassword(em,authPw(em,pin));}
      catch(e){
        if(e&&e.code&&/too-many|network|invalid-email/.test(e.code))throw e;
        try{await auth.createUserWithEmailAndPassword(em,authPw(em,pin));T("account_create");}
        catch(e2){if(e2&&e2.code==="auth/email-already-in-use"){busy=false;return gateSignIn(em,"Wrong PIN. If this email already has a Pixora account from another app, type its password once below.",true);}throw e2;}}}
    S.email=em;S.uid=auth.currentUser.uid;busy=false;return unlock(pin);
  }catch(x){busy=false;$("#gGo").disabled=false;err.style.color="var(--bad)";
    err.textContent=AUTHMSG[x&&x.code]||(x&&/credential|password|user-not-found/.test(x.code||"")?"That email and password don't match.":"Something went wrong. Try again.");}
}
async function unlock(pin,fresh){
  if(!/^\d{4}$/.test(pin||""))return gateUnlock("The PIN is exactly 4 digits.");
  var err=$("#gErr");if(err){err.style.color="var(--muted)";err.textContent="Opening…";}
  try{
    var ref=S.db.doc("apps/santa/users/"+S.uid),snap=await ref.get(),st=null,key,salt;
    if(snap.exists&&!fresh){var d=snap.data();salt=d.salt;key=await pinKey(pin,salt);
      try{st=clean(await aesDec(key,d));}catch(e){return gateUnlock("That PIN doesn't match the one you picked the first time.",true);}}
    else{salt=b64(crypto.getRandomValues(new Uint8Array(16)));key=await pinKey(pin,salt);st=clean({});}
    S.key=key;S.salt=salt;await kvPut("key:"+S.uid,{key:key,salt:salt});
    await start(st,!snap.exists||fresh);
  }catch(e){gateUnlock("No connection. Check your internet and try again.");}
}
async function signOut(){if(S.uid)await kvDel("key:"+S.uid);S.key=null;S.st=null;S.uid=null;try{await firebase.auth().signOut();}catch(e){}gateSignIn(S.email||"");}

/* ---------- start ---------- */
async function start(state,isNew){
  S.st=state;
  if(!S.st.priv||!S.st.pub){var k=await genKeys();S.st.priv=k.priv;S.st.pub=k.pub;isNew=true;}
  if(isNew){save();await push();}
  privKey=null;S.wishDraft=JSON.parse(JSON.stringify(S.st.wish));
  $("#gate").hidden=true;$("#gate").innerHTML="";$("#app").hidden=false;T("open_app");
  S.db.doc("apps/santa/users/"+S.uid).onSnapshot(async function(sn){
    if(!sn.exists||sn.metadata.hasPendingWrites)return;var d=sn.data();if((d.ts||0)<=(S.st.ts||0)||d.salt!==S.salt)return;
    try{var ns=clean(await aesDec(S.key,d));if(ns.priv!==S.st.priv)privKey=null;S.st=ns;if(!$("#view").contains(document.activeElement))render();}catch(e){}
  },function(){});
  var inv=parseInvite(location.hash);
  if(inv){history.replaceState(null,"",location.pathname);return openGroup(inv.gid,inv.k);}
  render(true);
}
function boot(){
  if(!window.isSecureContext||!window.crypto||!crypto.subtle){gate("<p>Open this from its https address in a current browser.</p>");return;}
  firebase.initializeApp(window.PIXORA_CLOUD);S.db=firebase.firestore();
  if(window.PIXORA_EMULATOR){S.db.useEmulator("127.0.0.1",PIXORA_EMULATOR.db);firebase.auth().useEmulator("http://127.0.0.1:"+PIXORA_EMULATOR.auth,{disableWarnings:true});}
  if(window.PixoraUsage)PixoraUsage.init("santa","1.1.0",function(){return S.uid?S.db:null;});
  var first=true;
  firebase.auth().onAuthStateChanged(async function(u){
    if(!first)return;first=false;
    if(!u)return gateSignIn("");
    S.uid=u.uid;S.email=u.email;
    var saved=await kvGet("key:"+u.uid);
    if(saved&&saved.key){S.key=saved.key;S.salt=saved.salt;
      try{var sn=await S.db.doc("apps/santa/users/"+u.uid).get();
        if(sn.exists&&sn.data().salt===saved.salt){return start(clean(await aesDec(saved.key,sn.data())),false);}}catch(e){}}
    gateUnlock();
  });
  if("serviceWorker" in navigator)navigator.serviceWorker.register("sw.js").catch(function(){});
}
boot();
addEventListener("hashchange",function(){var inv=parseInvite(location.hash);if(inv&&S.st){history.replaceState(null,"",location.pathname);S.wishDraft=JSON.parse(JSON.stringify(S.st.wish));openGroup(inv.gid,inv.k);}});
})();
