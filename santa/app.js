/* Pixora Secret Santa — organizer-led, like a classic name draw.
   - The organizer types everyone's names (slots), sets exclusions and taps Draw. Their phone works out the
     matches and writes matches/<giverSlot> and santas/<giftSlot>; the app never shows them back.
   - A friend opens the invite link, taps their name, signs in with email + 4-digit PIN, then taps Draw a name.
   - Who can read what is enforced by firestore.rules (apps/santa/groups): your match only by you, your
     wishlist only by you and the person who drew you, everything visible after the organizer's reveal.
   - The small private copy (which exchanges you're in) is encrypted with a key made from the PIN. */
(function(){
"use strict";
var $=function(s){return document.querySelector(s);};
var esc=function(v){return String(v==null?"":v).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});};
var S={st:null,uid:null,email:"",db:null,key:null,salt:null,invite:null,pending:null,
  gid:null,k:null,g:null,slots:{},me:null,match:null,matchLoaded:false,giftWish:null,myWish:null,wishDraft:null,allMatches:{},
  qaIn:[],qaOut:[],thanksMine:null,thanksIn:null,cover:null,home:{},homeBusy:false,tab:"giftee",cfgDraft:null,cfgDirty:false,loaded:false,err:"",subs:[],sub2:{},rolling:false};
function T(f){try{if(window.PixoraUsage)PixoraUsage.track(f);}catch(e){}}

/* ---------- crypto for the private copy ---------- */
var te=new TextEncoder(),td=new TextDecoder();
function b64(u){var a=new Uint8Array(u),s="",i;for(i=0;i<a.length;i+=0x8000)s+=String.fromCharCode.apply(null,a.subarray(i,i+0x8000));return btoa(s);}
function ub(s){var b=atob(s),o=new Uint8Array(b.length),i;for(i=0;i<b.length;i++)o[i]=b.charCodeAt(i);return o;}
function randId(n){var a="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",r=crypto.getRandomValues(new Uint8Array(n)),s="",i;for(i=0;i<n;i++)s+=a[r[i]%62];return s;}
async function sha(s){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",te.encode(s)))).map(function(x){return x.toString(16).padStart(2,"0");}).join("");}
async function aesEnc(key,obj){var iv=crypto.getRandomValues(new Uint8Array(12));return {iv:b64(iv),c:b64(await crypto.subtle.encrypt({name:"AES-GCM",iv:iv},key,te.encode(JSON.stringify(obj))))};}
async function aesDec(key,o){return JSON.parse(td.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:ub(o.iv)},key,ub(o.c))));}
async function pinKey(pin,salt){var base=await crypto.subtle.importKey("raw",te.encode(pin),"PBKDF2",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"PBKDF2",salt:ub(salt),iterations:300000,hash:"SHA-256"},base,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);}

/* ---------- private copy ---------- */
function str(v,n){return typeof v==="string"?v.slice(0,n):"";}
function clean(s){s=s&&typeof s==="object"?s:{};
  return {groups:(Array.isArray(s.groups)?s.groups:[]).filter(function(g){return g&&/^[A-Za-z0-9]{20}$/.test(g.id);}).map(function(g){return {id:g.id,k:str(g.k,40),title:str(g.title,60),seen:str(g.seen,40),qin:+g.qin||0,qout:+g.qout||0};}).slice(0,30),ts:+s.ts||0};}
var saveT=null,saving=false,saveAgain=false;
function save(){S.st.ts=Date.now();clearTimeout(saveT);saveT=setTimeout(push,400);}
async function push(){
  if(!S.key||!S.uid)return;if(saving){saveAgain=true;return;}saving=true;
  try{var box=await aesEnc(S.key,S.st);await S.db.doc("apps/santa/users/"+S.uid).set({v:2,salt:S.salt,iv:box.iv,c:box.c,ts:S.st.ts});}catch(e){}
  saving=false;if(saveAgain){saveAgain=false;push();}
}
function myGroup(gid){return S.st&&S.st.groups.find(function(x){return x.id===gid;});}

/* ---------- helpers ---------- */
function cfg(){return S.g||{};}
function nameOf(sid){return (S.slots[sid]&&S.slots[sid].name)||"Someone";}
function slotIds(){return Object.keys(S.slots).sort(function(a,b){return nameOf(a).localeCompare(nameOf(b));});}
function money(){return cfg().budget?(cfg().currency||"CAD")+" "+cfg().budget:"";}
function parseDay(d){if(!d||!/^\d{4}-\d{2}-\d{2}$/.test(d))return null;var p=d.split("-").map(Number);return new Date(p[0],p[1]-1,p[2]);}
function daysLeft(){var d=parseDay(cfg().date);if(!d)return null;var t=new Date();t.setHours(0,0,0,0);return Math.round((d-t)/864e5);}
function fmtDay(d){var x=parseDay(d);return x?x.toLocaleDateString(undefined,{weekday:"short",month:"short",day:"numeric"}):"";}
function ships(){return cfg().mode==="ship"||cfg().mode==="both";}
function flash(id,msg,bad){var n=document.getElementById(id);if(n){n.style.color=bad?"var(--bad)":"";n.textContent=msg;setTimeout(function(){if(n.textContent===msg)n.textContent="";},5000);}}
function isOwner(){return !!S.uid&&!!S.g&&S.g.owner===S.uid;}
function status(){return cfg().status||"open";}
function inviteLink(){return S.gid&&S.k?location.origin+location.pathname+"#j="+S.gid+"."+S.k:"";}
function gRef(p){return S.db.doc("apps/santa/groups/"+S.gid+(p?"/"+p:""));}
function gCol(c){return S.db.collection("apps/santa/groups/"+S.gid+"/"+c);}
function drawnSet(){return Object.keys(S.slots).sort().join(",");}
function staleDraw(){return status()!=="open"&&cfg().drawnSlots&&cfg().drawnSlots!==drawnSet();}
var ABOUT=[["colors","Favourite colours","Navy, forest green"],["hobbies","Hobbies and interests","Baking, hiking, board games"],["snacks","Favourite snacks or drinks","Dark chocolate, chai"],["brands","Shops or brands I like","Indigo, Lululemon, Uniqlo"]];
var SIZES=[["top","Top","M"],["bottom","Bottom / waist","32"],["shoe","Shoe","9"]];
function nIdeas(){var n=parseInt(cfg().ideas,10);return n>=1&&n<=5?n:3;}
function okImg(v){return typeof v==="string"&&v.indexOf("data:image/jpeg;base64,")===0&&/^[A-Za-z0-9+\/=]+$/.test(v.slice(23));}
function myQa(list){var d=cfg().drawId;return list.filter(function(m){return m.d===d;});}
function newest(list,by){var t=0;list.forEach(function(m){if(m.by===by&&m.at>t)t=m.at;});return t;}
function hasWish(w){if(!w)return false;return w.items.some(function(x){return x&&x.trim();})||ABOUT.some(function(a){return (w.about[a[0]]||"").trim();})||SIZES.some(function(a){return (w.sizes[a[0]]||"").trim();})||!!(w.avoid||"").trim();}
function nudgeDue(){var n=S.nudge;return !!n&&n.at>0&&(!hasWish(S.myWish)||(S.myWishAt||0)<n.at);}
function nudgeBox(withBtn){if(!nudgeDue())return "";var org=S.nudge.by==="organizer";
  return '<div class="card nudge"><h2>'+(org?"The organizer asked for your wishlist":"Your Secret Santa is waiting for your wishlist!")+'</h2><p>'+(org?"Add a few gift ideas and a bit about you so your Santa knows what to get you.":"Add a few gift ideas and a bit about you so they know what to get you.")+"</p>"+(withBtn?'<button class="btn" data-tab="wish">Fill in my wishlist</button>':"")+"</div>";}
function ago(t){var m=Math.round((Date.now()-t)/60000);return m<1?"just now":m<60?m+" min ago":m<1440?Math.round(m/60)+" h ago":fmtWhen(t);}
function dotIn(){var g=myGroup(S.gid);return nudgeDue()||(!!g&&newest(myQa(S.qaIn),"santa")>(g.qin||0));}
function dotOut(){var g=myGroup(S.gid);return !!g&&newest(myQa(S.qaOut),"giftee")>(g.qout||0);}
function markRead(key,list,by){var g=myGroup(S.gid);if(!g)return;var t=newest(myQa(list),by);if(t>(g[key]||0)){g[key]=t;save();}}
function mySanta(){var r=null;Object.keys(S.allMatches).forEach(function(g){if(S.allMatches[g].to===S.me)r=g;});return r;}
function fmtWhen(t){try{return new Date(t).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});}catch(e){return "";}}
function blankWish(){return {items:["","","","",""],about:{colors:"",hobbies:"",snacks:"",brands:""},sizes:{top:"",bottom:"",shoe:""},avoid:"",address:""};}
function wishFrom(d){var w=blankWish();if(!d)return w;var it=Array.isArray(d.items)?d.items:[];w.items=[0,1,2,3,4].map(function(i){return str(it[i],160);});
  if(d.loves&&typeof d.loves==="object")ABOUT.forEach(function(a){w.about[a[0]]=str(d.loves[a[0]],200);});else w.about.hobbies=str(d.loves,200);
  if(d.sizes&&typeof d.sizes==="object")SIZES.forEach(function(a){w.sizes[a[0]]=str(d.sizes[a[0]],30);});else w.sizes.top=str(d.sizes,30);
  w.avoid=str(d.avoid,300);w.address=str(d.address,300);return w;}

/* ---------- header ---------- */
function header(){
  var inGroup=!!S.gid;
  $("#backWrap").innerHTML=inGroup&&S.uid?'<button class="back" data-a="home">‹ My exchanges</button>':"";
  $("#title").textContent=inGroup?(cfg().title||"Secret Santa"):"Secret Santa";
  var f=[];
  if(inGroup&&S.g){var dl=daysLeft();
    if(cfg().date)f.push(fmtDay(cfg().date)+(cfg().time?" · "+cfg().time:""));
    if(dl!=null)f.push(dl>1?dl+" days to go":dl===1?"Tomorrow":dl===0?"Today":"Done");
    if(money())f.push("Budget "+money());
    if(cfg().place)f.push(cfg().place);}
  if(!inGroup)f.push("Draw names, share wishlists, keep it secret");
  $("#facts").innerHTML=f.map(function(x){return "<span>"+esc(x)+"</span>";}).join("");
  var tabs=[];
  if(inGroup&&S.me){tabs=[["giftee","Giftee",dotOut()],["wish","Wishlist",dotIn()],["group","Group"]];if(isOwner())tabs.push(["setup","Setup"]);}
  $("#tabs").innerHTML=tabs.map(function(t){return '<button role="tab" data-tab="'+t[0]+'" aria-selected="'+(S.tab===t[0])+'">'+t[1]+(t[2]&&S.tab!==t[0]?'<i class="dot" aria-label="new"></i>':"")+"</button>";}).join("");
  var cv=$("#cover");if(cv){var show=inGroup&&okImg(S.cover);cv.hidden=!show;if(show&&cv.getAttribute("src")!==S.cover)cv.setAttribute("src",S.cover);}
}

/* ---------- views ---------- */
function foot(){return S.uid?'<p class="foot">Signed in as '+esc(S.email||"")+' · <button data-a="signout">Sign out</button></p>':"";}
var GIFTS_SVG='<svg class="bgifts" viewBox="0 0 360 74" aria-hidden="true"><g><rect x="6" y="34" width="78" height="40" rx="5" fill="#4f7fd6"/><rect x="38" y="34" width="14" height="40" fill="#e2b13c"/><circle cx="37" cy="22" r="10" fill="none" stroke="#e2b13c" stroke-width="7"/><circle cx="55" cy="22" r="10" fill="none" stroke="#e2b13c" stroke-width="7"/></g><g><rect x="76" y="40" width="74" height="34" rx="5" fill="#cf4a3f"/><rect x="106" y="40" width="13" height="34" fill="#e2b13c"/><circle cx="104" cy="28" r="9" fill="none" stroke="#e2b13c" stroke-width="6.5"/><circle cx="121" cy="28" r="9" fill="none" stroke="#e2b13c" stroke-width="6.5"/></g><g><rect x="142" y="38" width="70" height="36" rx="5" fill="#e48173"/><rect x="170" y="38" width="13" height="36" fill="#e2b13c"/><circle cx="168" cy="26" r="9" fill="none" stroke="#e2b13c" stroke-width="6.5"/><circle cx="185" cy="26" r="9" fill="none" stroke="#e2b13c" stroke-width="6.5"/></g><g><rect x="204" y="36" width="80" height="38" rx="5" fill="#4f7fd6"/><rect x="237" y="36" width="14" height="38" fill="#e2b13c"/><circle cx="235" cy="24" r="10" fill="none" stroke="#e2b13c" stroke-width="7"/><circle cx="253" cy="24" r="10" fill="none" stroke="#e2b13c" stroke-width="7"/></g><g><rect x="276" y="42" width="78" height="32" rx="5" fill="#cf4a3f"/><rect x="308" y="42" width="13" height="32" fill="#e2b13c"/><circle cx="306" cy="30" r="9" fill="none" stroke="#e2b13c" stroke-width="6.5"/><circle cx="323" cy="30" r="9" fill="none" stroke="#e2b13c" stroke-width="6.5"/></g></svg>';
async function loadHome(){
  if(S.homeBusy||!S.st)return;S.homeBusy=true;
  var ids=S.st.groups.map(function(g){return g.id;});
  await Promise.all(ids.map(async function(id){
    try{var gs=await S.db.doc("apps/santa/groups/"+id).get();var cs=null;try{cs=await S.db.doc("apps/santa/groups/"+id+"/cover/img").get();}catch(e){}
      S.home[id]={g:gs.exists?gs.data():null,img:cs&&cs.exists?cs.data().img:null};}catch(e){}
  }));
  S.homeBusy=false;if(!S.gid)render();
}
function homeLine(id,g){
  var mg=myGroup(id),st=g.status||"open",t=[];
  var d=parseDay(g.date);if(d){var n=Math.round((d-new Date(new Date().toDateString()))/864e5);t.push(d.toLocaleDateString(undefined,{month:"short",day:"numeric"})+(n>1?" · "+n+" days to go":n===1?" · tomorrow":n===0?" · today":""));}
  var s=st==="open"?"Names not drawn yet":st==="revealed"?"The reveal is on":mg&&mg.seen===g.drawId?"You've drawn your name":"Draw your name!";
  return {when:t.join(""),status:s,hot:st==="drawn"&&!(mg&&mg.seen===g.drawId),past:!!d&&d<new Date(new Date().toDateString())||st==="revealed"};
}
function vHome(){
  var gs=S.st.groups,have=gs.length>0;
  if(have&&!S.homeBusy&&gs.some(function(g){return !S.home[g.id];}))setTimeout(loadHome,0);
  var cards=gs.map(function(gr){var h=S.home[gr.id]||{},g=h.g||{title:gr.title},L=homeLine(gr.id,g);return {gr:gr,g:g,img:h.img,L:L};});
  cards.sort(function(a,b){return (a.L.past?1:0)-(b.L.past?1:0);});
  var list=cards.map(function(c){var big=!c.L.past;
    return '<button class="banner'+(big?" big":"")+'" data-open="'+esc(c.gr.id)+'">'+
      (okImg(c.img)?'<img src="'+c.img+'" alt="">':GIFTS_SVG)+
      '<span class="shade"></span><span class="bt"><b>'+esc(c.g.title||c.gr.title||"Secret Santa")+"</b>"+(c.L.when?"<span>"+esc(c.L.when)+"</span>":"")+
      '<span class="bs'+(c.L.hot?" hot":"")+'">'+esc(c.L.status)+" ›</span></span></button>";}).join("");
  var start='<label for="nt">Name of the exchange</label><input id="nt" maxlength="60" placeholder="Friendsmas 2026">'+
    '<label for="nn">Your name</label><input id="nn" maxlength="40" autocomplete="nickname" placeholder="Sachin">'+
    '<button class="btn" data-a="create">Create</button><div class="note" id="hnote"></div>';
  var inv='<label for="il">Paste the invite link</label><input id="il" autocapitalize="off" placeholder="https://spoolsync.github.io/pixora/santa/#j=…"><button class="btn ghost" data-a="paste">Open invite</button><div class="note" id="inote"></div>';
  if(!have)return '<div class="card"><h2>Start a new Secret Santa</h2><p class="mut">You add everyone\'s names, set the budget and date, then send one link.</p>'+start+"</div>"+
    '<div class="card"><h2>Got an invite?</h2>'+inv+"</div>"+foot();
  return '<h2 class="hh">Your exchanges</h2>'+list+
    '<details class="card mini"><summary>Start a new Secret Santa</summary>'+start+"</details>"+
    '<details class="card mini"><summary>Got an invite?</summary>'+inv+"</details>"+foot();
}
function vPick(){
  var ids=slotIds();
  var rows=ids.map(function(sid){var s=S.slots[sid],taken=!!s.claimedBy;
    return '<button class="grp'+(taken?" joined":"")+'" data-pick="'+esc(sid)+'"><span>'+esc(s.name)+"</span><span>"+(taken?'<span class="pill ok">Joined</span> ›':"›")+"</span></button>";}).join("");
  return '<div class="card"><h2>Who are you?</h2>'+(ids.length?'<p class="mut">Tap your name. Then sign in with your email and a 4-digit PIN. Joined before? Tap your name again to get back in.</p>'+rows:'<p class="mut">The organizer hasn\'t added names yet. Check back soon.</p>')+
  '<div class="note" id="pnote" style="color:var(--bad)">'+esc(S.pickMsg||"")+'</div>'+(S.uid?"":'<button class="btn ghost" data-a="signin">Already joined? Sign in</button>')+'</div>'+
  (cfg().notes||money()||cfg().date?'<div class="card"><h2>The plan</h2><p>'+esc([money()&&"Budget "+money(),cfg().date&&fmtDay(cfg().date),cfg().place].filter(Boolean).join(" · "))+"</p>"+(cfg().notes?"<p>"+esc(cfg().notes)+"</p>":"")+"</div>":"")+foot();
}
function confetti(){var c=["#e2b13c","#cf4a3f","#4f7fd6","#1f8a4c","#e48173"],o="",i;
  for(i=0;i<26;i++){var x=(i*37)%97,y=i%2?(i*7)%12:88+(i*5)%10;o+='<rect x="'+x+'%" y="'+y+'%" width="7" height="11" rx="1.5" fill="'+c[i%5]+'" style="animation-delay:'+(i%8)*60+'ms"/>';}
  return '<svg class="confetti" aria-hidden="true">'+o+"</svg>";}
function vGiftee(){
  var st=status();
  if(st==="open")return '<div class="card"><h2>Names aren\'t drawn yet</h2><p class="mut">'+(isOwner()?"Add everyone's names in Setup, then tap Draw names.":"The organizer will draw soon. Fill in your wishlist meanwhile, so your Santa knows what to get you.")+"</p>"+
    '<button class="btn" data-tab="'+(isOwner()?"setup":"wish")+'">'+(isOwner()?"Go to setup":"Fill in my wishlist")+"</button></div>";
  if(!S.matchLoaded)return '<div class="card"><p class="mut">Loading…</p></div>';
  if(!S.match)return '<div class="card warn"><h2>You\'re not in this draw yet</h2><p class="mut">You were added after names were drawn. Ask the organizer to draw again.</p></div>';
  var g=myGroup(S.gid),seen=g&&g.seen===cfg().drawId;
  if(S.rolling)return '<div class="drawn"><div class="k">Drawing…</div><div class="box"><div class="nm" id="roll">…</div></div></div>';
  if(!seen)return '<div class="drawn">'+'<div class="k">Your turn</div><div class="box"><div class="nm">?</div></div><div class="sub">Tap below to draw the name of the person you\'ll buy a gift for.</div>'+
    '<button class="btn" data-a="drawMine">Draw a name</button></div>';
  var to=S.match.to,w=S.giftWish,wl;
  var gn=S.giftNudge,recent=gn&&gn.by==="santa"&&Date.now()-gn.at<3600000;
  var nudgeBtn=hasWish(w)?"":'<button class="btn ghost" data-a="nudgeGift"'+(recent?" disabled":"")+">"+(recent?"Nudged "+esc(ago(gn.at)):"Nudge "+esc(nameOf(to)))+'</button><p class="small mut">'+esc(nameOf(to))+" sees a reminder next time they open the app. They won't know it's you.</p><div class=\"note\" id=\"gnnote\"></div>";
  if(!w)wl='<p class="mut">'+esc(nameOf(to))+" hasn't filled in a wishlist yet.</p>"+nudgeBtn;
  else{var items=w.items.slice(0,nIdeas()).filter(function(x){return x&&x.trim();});
    var rows=ABOUT.filter(function(a){return w.about[a[0]];}).map(function(a){return "<li><span>"+a[1]+"</span><b>"+esc(w.about[a[0]])+"</b></li>";});
    var sz=SIZES.filter(function(a){return w.sizes[a[0]];}).map(function(a){return a[1]+" "+w.sizes[a[0]];});
    if(sz.length)rows.push("<li><span>Sizes</span><b>"+esc(sz.join(" · "))+"</b></li>");
    if(w.avoid)rows.push('<li class="avoid"><span>Allergies or please avoid</span><b>'+esc(w.avoid)+"</b></li>");
    if(ships()&&w.address)rows.push("<li><span>Ship to</span><b>"+esc(w.address).replace(/\n/g,"<br>")+"</b></li>");
    wl='<h3 class="sh">Gift ideas</h3>'+(items.length?'<ul class="wl">'+items.map(function(i){return "<li>"+esc(i)+"</li>";}).join("")+"</ul>":'<p class="mut">No gift ideas listed yet.</p>')+
      (rows.length?'<h3 class="sh">About '+esc(nameOf(to))+'</h3><ul class="about">'+rows.join("")+"</ul>":"")+nudgeBtn;}
  var by=cfg().mode==="ship"&&cfg().shipBy?cfg().shipBy:cfg().date,ready=!!(S.slots[S.me]&&S.slots[S.me].ready);
  return nudgeBox(true)+'<div class="drawn">'+confetti()+'<div class="k">My drawn name</div><div class="box"><div class="nm">'+esc(nameOf(to))+'</div></div><div class="sub">'+esc([money()&&"Spend about "+money(),by&&"by "+fmtDay(by)].filter(Boolean).join(" · "))+"</div></div>"+
    (cfg().theme?'<div class="card"><b>Theme:</b> '+esc(cfg().theme)+"</div>":"")+
    '<div class="card"><h2>'+esc(nameOf(to))+"'s wishlist</h2>"+wl+
    '<label class="chk"><input type="checkbox" id="ready"'+(ready?" checked":"")+"> I've got the gift</label><p class=\"small mut\">The group only sees that you're ready, never what you bought or for whom.</p></div>"+
    vAsk(to)+vThanks(to)+
    '<p class="small mut">Keep this screen to yourself. Nobody else can see who you drew.</p>';
}
function thread(list,meBy,otherName){
  var l=myQa(list).slice().sort(function(a,b){return a.at-b.at;});
  if(!l.length)return "";
  return '<ul class="chat">'+l.map(function(m){var mine=m.by===meBy;return '<li class="'+(mine?"me":"them")+'"><span>'+(mine?"You":esc(otherName))+" · "+esc(fmtWhen(m.at))+"</span><p>"+esc(m.text)+"</p></li>";}).join("")+"</ul>";
}
function vAsk(to){
  markRead("qout",S.qaOut,"giftee");
  return '<div class="card"><h2>Ask '+esc(nameOf(to))+' a question</h2><p class="small mut">'+esc(nameOf(to))+" won't know it's you. They'll see it as \"Your Santa asks\".</p>"+
    thread(S.qaOut,"santa",nameOf(to))+
    '<label for="qa" class="sr">Your question</label><textarea id="qa" maxlength="300" placeholder="What\'s your ring size? Do you already have this book?"></textarea>'+
    '<button class="btn" data-a="ask">Send anonymously</button><div class="note" id="qnote"></div></div>';
}
function vThanks(to){
  if(status()!=="revealed")return "";
  var santa=mySanta(),inn=S.thanksIn,mine=S.thanksMine;
  return (inn&&inn.text?'<div class="card thanks"><h2>A note from '+esc(nameOf(to))+'</h2><p>'+esc(inn.text)+"</p></div>":"")+
    (santa?'<div class="card"><h2>Say thanks to '+esc(nameOf(santa))+'</h2><p class="small mut">'+esc(nameOf(santa))+" was your Secret Santa. Only they see this note.</p>"+
      '<label for="ty" class="sr">Your note</label><textarea id="ty" maxlength="500" placeholder="Thank you, I love it!">'+esc(mine&&mine.text||"")+"</textarea>"+
      '<button class="btn" data-a="thanks">'+(mine&&mine.text?"Update my note":"Send my thanks")+'</button><div class="note" id="tnote"></div></div>':"");
}
function vQs(){
  if(status()==="open")return "";
  markRead("qin",S.qaIn,"santa");
  var l=myQa(S.qaIn);
  return '<div class="card"><h2>Questions from your Santa</h2><p class="small mut">Your Santa asks without saying who they are. Your reply goes only to them.</p>'+
    (l.length?thread(S.qaIn,"giftee","Your Santa")+'<label for="qr" class="sr">Your reply</label><textarea id="qr" maxlength="300" placeholder="Type your reply"></textarea><button class="btn" data-a="reply">Send reply</button><div class="note" id="rnote"></div>':'<p class="mut">No questions yet.</p>')+"</div>";
}
function vWish(){
  var w=S.wishDraft||blankWish(),n=nIdeas(),nb=nudgeBox(false);
  var inp=function(id,key,lab,ph,val,max){return '<label for="'+id+'">'+lab+'</label><input id="'+id+'" data-w="'+key+'" value="'+esc(val)+'" maxlength="'+max+'" placeholder="'+esc(ph)+'">';};
  return nb+'<div class="card"><h2>My wishlist</h2><p class="mut">Only the person who draws your name can see this.</p>'+
  '<h3 class="sh">Gift ideas</h3><p class="small mut">Up to '+n+(n===1?" idea":" ideas")+". Add a link if you like.</p>"+
  w.items.slice(0,n).map(function(v,i){return inp("wi"+i,"items."+i,"Idea "+(i+1),i===0?"A cozy wool scarf in navy":"",v,160);}).join("")+
  '<h3 class="sh">About me</h3>'+
  ABOUT.map(function(a){return inp("wa_"+a[0],"about."+a[0],a[1],a[2],w.about[a[0]],200);}).join("")+
  '<label>My sizes</label><div class="row3">'+SIZES.map(function(a){return '<div><label for="wz_'+a[0]+'" class="sub">'+a[1]+'</label><input id="wz_'+a[0]+'" data-w="sizes.'+a[0]+'" value="'+esc(w.sizes[a[0]])+'" maxlength="30" placeholder="'+a[2]+'"></div>';}).join("")+"</div>"+
  inp("wav","avoid","Allergies or things to avoid","Nuts (allergy), candles, mugs",w.avoid,300)+
  (ships()?'<label for="wad">Shipping address</label><textarea id="wad" data-w="address" maxlength="300">'+esc(w.address)+"</textarea>":"")+
  '<button class="btn" data-a="saveWish">Save wishlist</button><div class="note" id="wnote"></div></div>'+vQs();
}
function inviteCard(){var link=inviteLink();if(!link)return "";
  return '<div class="card"><h2>Invite your friends</h2><p class="mut small">Send this link to the group. Each person taps their name, signs in, and draws.</p><div class="link">'+esc(link)+'</div><button class="btn" data-a="share">Share invite</button><button class="btn ghost" data-a="copy">Copy link</button><div class="note" id="gnote"></div></div>';}
function vGroup(){
  var ids=slotIds(),st=status(),rdy=ids.filter(function(i){return S.slots[i].ready;}).length,rev="";
  if(st==="revealed")rev='<div class="card"><h2>The big reveal</h2><ul class="people">'+ids.map(function(g){var m=S.allMatches[g];return "<li><span>"+esc(nameOf(g))+" → "+(m?esc(nameOf(m.to)):"…")+"</span></li>";}).join("")+"</ul></div>";
  var mode={person:"In person",ship:"Shipping gifts",both:"In person + shipping"}[cfg().mode]||"";
  return rev+'<div class="card"><h2>'+ids.length+" in the group</h2>"+(st!=="open"?'<p class="mut">'+rdy+" of "+ids.length+" have their gift.</p>":"")+
  '<ul class="people">'+ids.map(function(i){var s=S.slots[i];
    var base=!s.claimedBy?'<span class="pill">Not joined yet</span>':st!=="open"?'<span class="pill'+(s.ready?" ok":"")+'">'+(s.ready?"Ready":"Shopping")+"</span>":'<span class="pill ok">Joined</span>';
    if(!isOwner())return "<li><span>"+esc(s.name)+(i===S.me?" (you)":"")+"</span>"+base+"</li>";
    var stt=S.statusAll[i],nd=S.nudgesAll[i];
    var wl=!s.claimedBy?"":stt&&stt.wished?'<span class="pill ok">Wishlist ✓</span>':stt?'<span class="pill warnp">No wishlist yet</span>':'<span class="pill">Wishlist unknown</span>';
    var canNudge=s.claimedBy&&i!==S.me&&!(stt&&stt.wished),recent=nd&&Date.now()-nd.at<3600000;
    return '<li class="pp"><span class="pn"><b>'+esc(s.name)+(i===S.me?" (you)":"")+"</b>"+base+wl+(nd&&canNudge?'<span class="small mut">Nudged '+esc(ago(nd.at))+"</span>":"")+"</span>"+
      (canNudge?'<span class="pb"><button class="x nudgex" data-nudge="'+esc(i)+'"'+(recent?" disabled":"")+">"+(recent?"Nudged":"Nudge")+"</button></span>":"")+"</li>";}).join("")+"</ul>"+
  (isOwner()?(ids.some(function(i){return S.slots[i].claimedBy&&!S.statusAll[i];})?'<p class="small mut">Only you see the wishlist status. "Wishlist unknown" turns into ✓ or "No wishlist yet" the next time that person opens the app.</p>':'<p class="small mut">Only you see the wishlist status.</p>')+
    (st!=="open"&&S.k?'<button class="btn ghost" data-a="copyNudge">Copy a reminder for the group chat</button><div class="note" id="cnnote"></div>':"")+'<div class="note" id="anote2"></div>':"")+"</div>"+
  inviteCard()+
  '<div class="card"><h2>The plan</h2><p>'+esc([mode,money()&&"Budget "+money(),cfg().date&&fmtDay(cfg().date)+(cfg().time?" at "+cfg().time:""),cfg().place].filter(Boolean).join(" · ")||"Waiting on the organizer.")+"</p>"+
  (cfg().mode!=="person"&&cfg().shipBy?"<p><b>Ship by:</b> "+esc(fmtDay(cfg().shipBy))+"</p>":"")+(cfg().theme?"<p><b>Theme:</b> "+esc(cfg().theme)+"</p>":"")+(cfg().notes?"<p>"+esc(cfg().notes)+"</p>":"")+"</div>"+foot();
}
function vSetup(){
  var c=S.cfgDraft,ids=slotIds(),st=status();
  var opt=function(sel){return ids.map(function(i){return '<option value="'+esc(i)+'"'+(sel===i?" selected":"")+">"+esc(nameOf(i))+"</option>";}).join("");};
  var ex=(c.exclusions||[]).map(function(p){return p.split("|");}).filter(function(p){return S.slots[p[0]]&&S.slots[p[1]];});
  var f=function(id,key,lab,attrs){return '<label for="'+id+'">'+lab+'</label><input id="'+id+'" data-c="'+key+'" value="'+esc(c[key])+'" '+(attrs||"")+">";};
  var people='<div class="card"><h2>1. Who\'s in?</h2><p class="mut small">Add everyone\'s name, including yours. Friends pick their name from this list when they open your link.</p><ul class="people">'+
    ids.map(function(i){var s=S.slots[i];return "<li><span>"+esc(s.name)+(i===S.me?" (you)":"")+' <span class="small mut">'+(s.claimedBy?"joined":"not joined yet")+"</span></span><span>"+
      (s.claimedBy&&i!==S.me?'<button class="x" data-reset="'+esc(i)+'">Reset</button> ':"")+(i!==S.me?'<button class="x" data-rm="'+esc(i)+'">Remove</button>':"")+"</span></li>";}).join("")+"</ul>"+
    '<label for="an">Add names</label><input id="an" maxlength="200" placeholder="Savetha, Ravi, Mimmi"><p class="small mut">Add one, or several separated by commas.</p><button class="btn ghost" data-a="addNames">Add</button><div class="note" id="anote"></div></div>';
  var excl='<div class="card"><h2>2. Who can\'t draw whom</h2><p class="mut small">Couples, roommates, siblings: they\'ll never draw each other.</p><ul class="people">'+
    (ex.map(function(p){return "<li><span>"+esc(nameOf(p[0]))+" ↔ "+esc(nameOf(p[1]))+'</span><button class="x" data-unex="'+esc(p.join("|"))+'">Remove</button></li>';}).join("")||'<li class="mut">No exclusions.</li>')+"</ul>"+
    (ids.length>1?'<div class="row"><div><label for="ea">Person</label><select id="ea">'+opt(ids[0])+'</select></div><div><label for="eb">Can\'t draw</label><select id="eb">'+opt(ids[1])+'</select></div></div><button class="btn ghost" data-a="addEx">Add exclusion</button><div class="note" id="enote"></div>':"")+
    '<label class="chk"><input type="checkbox" id="noswap"'+(c.noSwap?" checked":"")+"> Avoid two people drawing each other</label></div>";
  var details='<div class="card"><h2>3. Event details</h2>'+
    '<label for="coverIn">Banner image (optional)</label>'+(okImg(S.cover)?'<img class="cprev" src="'+S.cover+'" alt="Current banner">':'<p class="small mut">Shows on everyone\'s home screen and at the top of the exchange.</p>')+
    '<input id="coverIn" type="file" accept="image/*">'+(okImg(S.cover)?'<button class="btn ghost" data-a="rmCover">Remove banner</button>':"")+'<div class="note" id="cvnote"></div>'+
    f("ct","title","Event name",'maxlength="60"')+
    '<label for="ci">Gift ideas each person can add</label><select id="ci" data-c="ideas">'+[1,2,3,4,5].map(function(x){return '<option value="'+x+'"'+(+c.ideas===x?" selected":"")+">"+x+(x===3?" (default)":"")+"</option>";}).join("")+"</select>"+
    '<div class="row"><div>'+f("cb","budget","Budget per gift",'inputmode="decimal" maxlength="8" placeholder="40"')+'</div><div><label for="cc">Currency</label><select id="cc" data-c="currency">'+["CAD","USD","INR","GBP","EUR"].map(function(x){return "<option"+(c.currency===x?" selected":"")+">"+x+"</option>";}).join("")+"</select></div></div>"+
    '<div class="row"><div>'+f("cd","date","Exchange date",'type="date"')+"</div><div>"+f("ctm","time","Time",'type="time"')+"</div></div>"+
    '<label for="cm">How are gifts exchanged?</label><select id="cm" data-c="mode">'+[["person","Everyone in person"],["ship","Everyone ships gifts"],["both","Mix of in person and shipping"]].map(function(o){return '<option value="'+o[0]+'"'+(c.mode===o[0]?" selected":"")+">"+o[1]+"</option>";}).join("")+"</select>"+
    (c.mode!=="person"?f("csb","shipBy","Ship gifts by",'type="date"'):"")+
    f("cp","place","Place",'maxlength="100" placeholder="Sachin\'s place"')+
    f("cth","theme","Theme (optional)",'maxlength="100" placeholder="Something handmade + a snack"')+
    '<label for="cn">Notes for everyone</label><textarea id="cn" data-c="notes" maxlength="400">'+esc(c.notes)+"</textarea>"+
    '<button class="btn ghost" data-a="saveCfg">Save details</button><div class="note" id="cnote"></div></div>';
  var draw='<div class="card'+(staleDraw()?" warn":"")+'"><h2>4. Draw names</h2><p class="mut">'+
    (st==="open"?ids.length+" names. Draw when the list is complete. You won't see anyone's match, including your own until you draw it yourself.":
     staleDraw()?"The names changed since the draw. Draw again so everyone is included.":
     st==="drawn"?"Names are drawn. Everyone draws their own name from the link.":"The reveal is on: everyone can see who had whom.")+"</p>"+
    (st==="open"?'<button class="btn" data-a="draw"'+(ids.length<3?" disabled":"")+">Draw names</button>"+(ids.length<3?'<p class="small mut">Add at least 3 names.</p>':""):"")+
    (st!=="open"?(staleDraw()?'<button class="btn" data-a="draw">Draw again</button>':'<button class="btn ghost" data-a="redo">Draw again</button>'):"")+
    (st==="drawn"?'<button class="btn ghost" data-a="reveal">Start the reveal</button>':"")+
    (st==="revealed"?'<button class="btn ghost" data-a="hide">Hide the reveal</button>':"")+
    '<div class="note" id="dnote"></div></div>';
  return people+excl+details+draw+(st!=="open"?inviteCard():"")+
    '<div class="card"><h2>Delete this exchange</h2><p class="mut small">Removes it for everyone.</p><button class="btn ghost" data-a="delete">Delete exchange</button></div>'+foot();
}
function render(force){
  header();
  var a=document.activeElement;
  if(!force&&a&&$("#view").contains(a)&&a.matches("input,textarea,select"))return;
  if(S.rolling&&!force)return;
  var h;
  if(!S.gid)h=S.st?vHome():"";
  else if(S.err)h='<div class="card warn"><p>'+esc(S.err)+"</p>"+(S.uid?'<button class="btn ghost" data-a="home">Back</button>':"")+"</div>";
  else if(!S.loaded)h='<div class="card"><p class="mut">Opening…</p></div>';
  else if(!S.me)h=vPick();
  else h=({giftee:vGiftee,wish:vWish,group:vGroup,setup:isOwner()?vSetup:vGiftee}[S.tab]||vGiftee)();
  $("#view").innerHTML=h;
}

/* ---------- live data for one exchange ---------- */
function unsubAll(){S.subs.forEach(function(u){try{u();}catch(e){}});S.subs=[];Object.keys(S.sub2).forEach(function(k){try{S.sub2[k]();}catch(e){}});S.sub2={};}
function closeGroup(){unsubAll();S.nudge=null;S.giftNudge=null;S.statusAll={};S.nudgesAll={};S.wishSent=null;S.myWishAt=0;S.qaIn=[];S.qaOut=[];S.thanksMine=null;S.thanksIn=null;S.cover=null;S.home={};S.pickMsg="";retries={};S.gid=null;S.k=null;S.g=null;S.slots={};S.me=null;S.match=null;S.matchLoaded=false;S.giftWish=null;S.myWish=null;S.wishDraft=null;S.allMatches={};
  S.loaded=false;S.err="";S.cfgDraft=null;S.cfgDirty=false;S.rolling=false;}
function draftCfg(){var g=S.g||{};return {ideas:String(g.ideas||3),title:g.title||"",budget:g.budget||"",currency:g.currency||"CAD",date:g.date||"",time:g.time||"",mode:g.mode||"person",shipBy:g.shipBy||"",place:g.place||"",theme:g.theme||"",notes:g.notes||"",exclusions:(g.exclusions||[]).slice(),noSwap:g.noSwap!==false};}
function sub(key,make){if(S.sub2[key])return;S.sub2[key]=make();}
var retries={};
function retry(key,gid){drop(key);retries[key]=(retries[key]||0)+1;if(retries[key]>6)return false;setTimeout(function(){if(S.gid===gid)afterSlots();},1200*retries[key]);return true;}
function drop(key){if(S.sub2[key]){try{S.sub2[key]();}catch(e){}delete S.sub2[key];}}
function openGroup(gid,k){
  closeGroup();S.gid=gid;S.k=k||((myGroup(gid)||{}).k)||null;S.tab="giftee";render(true);
  var t=setTimeout(function(){if(!S.loaded){S.err="Can't reach this exchange. Check your connection.";render(true);}},12000);
  var gotG=false,gotS=false;
  function ready(){if(gotG&&gotS&&!S.loaded){S.loaded=true;clearTimeout(t);if(isOwner()&&status()==="open")S.tab="setup";}}
  S.subs.push(gRef().onSnapshot(function(s){
    if(S.gid!==gid)return;
    if(!s.exists){clearTimeout(t);if(S.st){S.st.groups=S.st.groups.filter(function(x){return x.id!==gid;});save();}S.err="This exchange doesn't exist anymore.";S.loaded=true;return render(true);}
    var prevDraw=S.g&&S.g.drawId,prevStatus=S.g&&S.g.status;S.g=s.data();gotG=true;
    if(!S.cfgDraft||!S.cfgDirty)S.cfgDraft=draftCfg();
    var mg=myGroup(gid);if(mg&&mg.title!==S.g.title){mg.title=S.g.title;save();}
    if(prevDraw!==S.g.drawId||prevStatus!==S.g.status){drop("match");drop("gift");drop("qin");drop("qout");drop("thx");drop("mythx");S.qaFor=null;S.match=null;S.matchLoaded=false;drop("all");S.allMatches={};}
    ready();if(S.loaded)afterSlots();render();
  },function(){clearTimeout(t);S.err="Couldn't open this exchange. Ask for a fresh invite link.";S.loaded=true;render(true);}));
  S.subs.push(gRef("cover/img").onSnapshot(function(s){if(S.gid!==gid)return;S.cover=s.exists?s.data().img:null;render();},function(){}));
  S.subs.push(gCol("slots").onSnapshot(function(q){
    if(S.gid!==gid)return;var o={};q.docs.forEach(function(d){o[d.id]=d.data();});S.slots=o;gotS=true;
    ready();if(S.loaded)afterSlots();render();
  },function(){}));
}
function afterSlots(){
  if(!S.uid)return;
  var me=null;Object.keys(S.slots).forEach(function(sid){if(S.slots[sid].claimedBy===S.uid)me=sid;});
  if(me!==S.me){S.me=me;drop("match");drop("mywish");drop("gift");S.match=null;S.matchLoaded=false;S.giftWish=null;S.wishDraft=null;}
  if(S.me&&!myGroup(S.gid)&&S.k){S.st.groups.unshift({id:S.gid,k:S.k,title:cfg().title||"",seen:""});save();}
  if(!S.me){if(S.pending&&S.pending.gid===S.gid){var p=S.pending;S.pending=null;claim(p.sid);}return;}
  if(S.pending&&S.pending.gid===S.gid)S.pending=null;
  var gid=S.gid,me2=S.me;
  sub("mynudge",function(){return gRef("nudges/"+me2).onSnapshot(function(s){if(S.gid!==gid)return;S.nudge=s.exists?s.data():null;render();},function(){retry("mynudge",gid);});});
  if(isOwner()){
    sub("statusAll",function(){return gCol("status").onSnapshot(function(q){if(S.gid!==gid)return;var o={};q.docs.forEach(function(d){o[d.id]=d.data();});S.statusAll=o;render();},function(){retry("statusAll",gid);});});
    sub("nudgesAll",function(){return gCol("nudges").onSnapshot(function(q){if(S.gid!==gid)return;var o={};q.docs.forEach(function(d){o[d.id]=d.data();});S.nudgesAll=o;render();},function(){retry("nudgesAll",gid);});});
  }
  sub("mywish",function(){return gRef("wishlists/"+me2).onSnapshot(function(s){if(S.gid!==gid)return;S.myWish=s.exists?wishFrom(s.data()):null;S.myWishAt=s.exists?(+s.data().at||0):0;syncWished(me2,gid);if(!S.wishDraft)S.wishDraft=S.myWish||blankWish();render();},function(){if(retry("mywish",gid))return;if(!S.wishDraft){S.wishDraft=blankWish();render();}});});
  if(status()!=="open"&&cfg().drawId)sub("match",function(){return gRef("matches/"+me2).onSnapshot(function(s){
    if(S.gid!==gid)return;var d=s.exists?s.data():null;S.match=d&&d.drawId===cfg().drawId?d:null;S.matchLoaded=true;
    if(S.match&&S.qaFor!==S.match.to)setTimeout(afterSlots,0);
    if(S.match){var to=S.match.to;if(S.giftFor!==to){drop("gift");S.giftFor=to;S.giftWish=null;}sub("gift",function(){return gRef("wishlists/"+to).onSnapshot(function(w){if(S.gid!==gid)return;S.giftWish=w.exists?wishFrom(w.data()):null;render();},function(){if(retry("gift",gid))return;S.giftWish=null;render();});});}
    retries.match=0;render();},function(){if(retry("match",gid))return;S.match=null;S.matchLoaded=true;render();});});
  if(status()!=="open"&&cfg().drawId){
    sub("qin",function(){return gCol("qa/"+me2+"/m").onSnapshot(function(q){if(S.gid!==gid)return;S.qaIn=q.docs.map(function(d){return d.data();});render();},function(){retry("qin",gid);});});
    if(S.match){var to2=S.match.to;if(S.qaFor!==to2){drop("qout");drop("thx");drop("giftnudge");S.giftNudge=null;S.qaFor=to2;S.qaOut=[];S.thanksIn=null;}
      sub("giftnudge",function(){return gRef("nudges/"+to2).onSnapshot(function(n){if(S.gid!==gid)return;S.giftNudge=n.exists?n.data():null;render();},function(){retry("giftnudge",gid);});});
      sub("qout",function(){return gCol("qa/"+to2+"/m").onSnapshot(function(q){if(S.gid!==gid)return;S.qaOut=q.docs.map(function(d){return d.data();});render();},function(){retry("qout",gid);});});
      if(status()==="revealed")sub("thx",function(){return gRef("thanks/"+to2).onSnapshot(function(t){if(S.gid!==gid)return;S.thanksIn=t.exists?t.data():null;render();},function(){retry("thx",gid);});});}
    if(status()==="revealed")sub("mythx",function(){return gRef("thanks/"+me2).onSnapshot(function(t){if(S.gid!==gid)return;S.thanksMine=t.exists?t.data():null;render();},function(){retry("mythx",gid);});});
  }
  if(status()==="revealed")sub("all",function(){return gCol("matches").onSnapshot(function(q){if(S.gid!==gid)return;var o={};q.docs.forEach(function(d){o[d.id]=d.data();});S.allMatches=o;render();},function(){retry("all",gid);});});
}

/* ---------- actions ---------- */
async function create(){
  var t=$("#nt").value.trim(),n=$("#nn").value.trim();
  if(!t||!n)return flash("hnote","Add a name for the exchange and your name.",1);
  flash("hnote","Creating…");
  try{
    var gid=randId(20),k=randId(24),jh=await sha(k),sid=randId(12),db=S.db,base="apps/santa/groups/"+gid;
    await db.doc(base).set({owner:S.uid,jh:jh,title:t.slice(0,60),currency:"CAD",mode:"person",ideas:3,status:"open",exclusions:[],noSwap:true,at:Date.now()});
    var b=db.batch();
    b.set(db.doc(base+"/slots/"+sid),{name:n.slice(0,40),claimedBy:S.uid,ready:false,at:Date.now()});
    b.set(db.doc(base+"/members/"+S.uid),{slot:sid,t:k,at:Date.now()});
    await b.commit();
    S.st.groups.unshift({id:gid,k:k,title:t.slice(0,60),seen:""});save();T("create_group");
    openGroup(gid,k);
  }catch(e){flash("hnote","Couldn't create it. Check your connection and try again.",1);}
}
async function claim(sid){
  var s=S.slots[sid];if(!s)return;
  if(s.claimedBy&&s.claimedBy!==S.uid){S.pickMsg=s.name+" is signed in with a different email. If that's you, sign out below and use the email you joined with, or ask the organizer to reset it.";return render(true);}
  if(!S.k){S.err="Open the invite link from the organizer to join.";return render(true);}
  try{var b=S.db.batch();b.update(gRef("slots/"+sid),{claimedBy:S.uid});b.set(gRef("members/"+S.uid),{slot:sid,t:S.k,at:Date.now()});await b.commit();T("join_group");}
  catch(e){S.pickMsg="Couldn't pick that name. It may have just been taken, or the link is old.";render(true);}
}
function pick(sid){
  var s=S.slots[sid];if(!s)return;S.pickMsg="";
  if(S.uid){
    return claim(sid);
  }
  S.pending={gid:S.gid,sid:sid,name:nameOf(sid),back:!!s.claimedBy};gateSignIn("");
}
async function addNames(){
  var raw=$("#an").value,names=raw.split(/[,\n]/).map(function(x){return x.trim().slice(0,40);}).filter(Boolean);
  if(!names.length)return flash("anote","Type a name first.",1);
  var have={};Object.keys(S.slots).forEach(function(i){have[S.slots[i].name.toLowerCase()]=1;});
  names=names.filter(function(n){if(have[n.toLowerCase()])return false;have[n.toLowerCase()]=1;return true;});
  if(!names.length)return flash("anote","Already on the list.",1);
  try{var b=S.db.batch();names.forEach(function(n){b.set(gRef("slots/"+randId(12)),{name:n,claimedBy:null,ready:false,at:Date.now()});});await b.commit();
    var inp=$("#an");if(inp)inp.value="";T("add_names");flash("anote","Added.");}catch(e){flash("anote","Couldn't add. Check your connection.",1);}
}
async function removeSlot(sid){
  var s=S.slots[sid];if(!s)return;
  try{var b=S.db.batch();if(s.claimedBy)b.delete(gRef("members/"+s.claimedBy));
    ["matches","santas","wishlists"].forEach(function(c){b.delete(gRef(c+"/"+sid));});b.delete(gRef("slots/"+sid));
    var ex=(S.cfgDraft.exclusions||[]).filter(function(p){return p.split("|").indexOf(sid)<0;});
    if(ex.length!==(S.cfgDraft.exclusions||[]).length){S.cfgDraft.exclusions=ex;b.update(gRef(),{exclusions:ex});}
    await b.commit();}catch(e){flash("dnote","Couldn't remove. Check your connection.",1);}
}
async function resetSlot(sid){
  var s=S.slots[sid];if(!s||!s.claimedBy)return;
  try{var b=S.db.batch();b.delete(gRef("members/"+s.claimedBy));b.update(gRef("slots/"+sid),{claimedBy:null,ready:false});await b.commit();}catch(e){}
}
function syncWished(me,gid){
  var f=hasWish(S.myWish);if(S.wishSent===f)return;S.wishSent=f;
  gRef("status/"+me).set({wished:f,at:Date.now()}).catch(function(){if(S.gid===gid)S.wishSent=null;});
}
async function nudge(sid,by,note){
  try{await gRef("nudges/"+sid).set({by:by,at:Date.now()});T("nudge_"+by);flash(note,"Nudged. "+nameOf(sid)+" sees a reminder next time they open the app.");}
  catch(e){flash(note,"Couldn't nudge. Check your connection.",1);}
}
async function saveWish(){
  var w=S.wishDraft,n=nIdeas(),lv={},sz={};
  ABOUT.forEach(function(a){lv[a[0]]=String(w.about[a[0]]||"").slice(0,200);});
  SIZES.forEach(function(a){sz[a[0]]=String(w.sizes[a[0]]||"").slice(0,30);});
  try{await gRef("wishlists/"+S.me).set({items:w.items.slice(0,n).map(function(x){return String(x).slice(0,160);}),loves:lv,sizes:sz,avoid:String(w.avoid||"").slice(0,300),address:ships()?String(w.address||"").slice(0,300):"",at:Date.now()});
    T("save_wish");flash("wnote","Saved. Only your Santa can see it.");}catch(e){flash("wnote","Couldn't save. Check your connection.",1);}
}
async function saveCfg(){
  var c=S.cfgDraft,b=String(c.budget||"").replace(/[^0-9.]/g,"").slice(0,8);
  var up={ideas:Math.min(5,Math.max(1,parseInt(c.ideas,10)||3)),title:(c.title||"Secret Santa").slice(0,60),budget:b,currency:c.currency,date:c.date||"",time:c.time||"",mode:c.mode,shipBy:c.shipBy||"",place:(c.place||"").slice(0,100),theme:(c.theme||"").slice(0,100),notes:(c.notes||"").slice(0,400),exclusions:c.exclusions||[],noSwap:!!c.noSwap};
  try{await gRef().update(up);S.cfgDirty=false;flash("cnote","Saved.");return true;}catch(e){flash("cnote","Couldn't save. Check your connection.",1);return false;}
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
  var ids=Object.keys(S.slots),ex={};
  if(ids.length<3)return flash("dnote","Add at least 3 names.",1);
  (S.cfgDraft.exclusions||[]).forEach(function(p){var a=p.split("|");ex[a[0]+"|"+a[1]]=1;ex[a[1]+"|"+a[0]]=1;});
  var res=solve(ids,ex,S.cfgDraft.noSwap);
  if(!res)return flash("dnote","No draw works with these exclusions. Remove one and try again.",1);
  flash("dnote","Drawing…");
  var drawId=randId(16);
  try{
    if(S.cfgDirty)await saveCfg();
    var b=S.db.batch();
    ids.forEach(function(g){b.set(gRef("matches/"+g),{to:res[g],drawId:drawId});b.set(gRef("santas/"+res[g]),{from:g,drawId:drawId});});
    await b.commit();
    await gRef().update({status:"drawn",drawId:drawId,drawnAt:Date.now(),drawnSlots:ids.slice().sort().join(",")});
    res=null;T("draw");S.tab="group";render(true);
  }catch(e){flash("dnote","The draw didn't finish. Tap Draw again.",1);}
}
function drawMine(){
  var names=slotIds().filter(function(i){return i!==S.me;}).map(nameOf),n=0;
  S.rolling=true;render(true);
  var el=$("#roll"),iv=setInterval(function(){if(el)el.textContent=names[n++%names.length]||"";},90);
  setTimeout(function(){clearInterval(iv);S.rolling=false;var g=myGroup(S.gid);if(g){g.seen=cfg().drawId;save();}T("draw_mine");render(true);},matchMedia("(prefers-reduced-motion: reduce)").matches?50:1800);
}
async function delGroup(){
  var gid=S.gid,ids=Object.keys(S.slots);
  try{
    for(var i=0;i<ids.length;i++){var b=S.db.batch();["matches","santas","wishlists"].forEach(function(c){b.delete(gRef(c+"/"+ids[i]));});await b.commit();}
    var mq=await gCol("members").get();for(var m=0;m<mq.docs.length;m++)if(mq.docs[m].id!==S.uid)await mq.docs[m].ref.delete();
    for(var j=0;j<ids.length;j++)await gRef("slots/"+ids[j]).delete();
    await gRef("members/"+S.uid).delete().catch(function(){});
    await gRef().delete();
  }catch(e){return flash("dnote","Couldn't delete. Check your connection.",1);}
  closeGroup();S.st.groups=S.st.groups.filter(function(x){return x.id!==gid;});save();T("delete_group");render(true);
}
async function sendMsg(sid,by,id,note){
  var el=$("#"+id),text=(el&&el.value||"").trim();if(!text)return flash(note,"Type something first.",1);
  try{await gCol("qa/"+sid+"/m").add({by:by,text:text.slice(0,300),at:Date.now(),d:cfg().drawId});if($("#"+id))$("#"+id).value="";T(by==="santa"?"ask":"reply");flash(note,"Sent.");}
  catch(e){flash(note,"Couldn't send. Check your connection.",1);}
}
async function sendThanks(){
  var el=$("#ty"),text=(el&&el.value||"").trim();if(!text)return flash("tnote","Write a short note first.",1);
  try{await gRef("thanks/"+S.me).set({text:text.slice(0,500),at:Date.now()});T("thanks");flash("tnote","Sent. Only your Santa sees it.");}
  catch(e){flash("tnote","Couldn't send. Check your connection.",1);}
}
async function shrink(file){
  var url=URL.createObjectURL(file);
  try{var img=await new Promise(function(res,rej){var i=new Image();i.onload=function(){res(i);};i.onerror=rej;i.src=url;});
    var tries=[[1200,0.8],[1000,0.7],[800,0.6],[640,0.55]];
    for(var t=0;t<tries.length;t++){var mw=tries[t][0],sc=Math.min(1,mw/img.naturalWidth,(mw*0.75)/img.naturalHeight),c=document.createElement("canvas");
      c.width=Math.max(1,Math.round(img.naturalWidth*sc));c.height=Math.max(1,Math.round(img.naturalHeight*sc));
      c.getContext("2d").drawImage(img,0,0,c.width,c.height);var d=c.toDataURL("image/jpeg",tries[t][1]);if(d.length<600000)return d;}
    return null;}finally{URL.revokeObjectURL(url);}
}
async function setCover(file){
  if(!file)return;if(!/^image\//.test(file.type||"image/"))return flash("cvnote","Pick a photo.",1);
  flash("cvnote","Uploading…");
  try{var d=await shrink(file);if(!okImg(d))return flash("cvnote","That photo is too big. Try another one.",1);
    await gRef("cover/img").set({img:d,at:Date.now()});T("cover");flash("cvnote","Banner saved.");}
  catch(e){flash("cvnote","Couldn't use that photo. Try a JPG or PNG.",1);}
}
function armed(b,text){if(b.dataset.sure)return true;b.dataset.sure="1";b.textContent=text;return false;}
function parseInvite(s){var m=String(s||"").match(/#j=([A-Za-z0-9]{20})\.([A-Za-z0-9]{24})/);return m?{gid:m[1],k:m[2]}:null;}

/* ---------- events ---------- */
document.addEventListener("click",async function(e){
  var b=e.target.closest("button,input[type=checkbox]");if(!b||$("#gate").contains(b))return;
  if(b.dataset.tab){S.tab=b.dataset.tab;T("tab_"+S.tab);return render(true);}
  if(b.dataset.open)return openGroup(b.dataset.open);
  if(b.dataset.pick)return pick(b.dataset.pick);
  if(b.id==="ready"){try{await gRef("slots/"+S.me).update({ready:b.checked});}catch(x){}return;}
  if(b.id==="noswap"){S.cfgDraft.noSwap=b.checked;S.cfgDirty=true;return saveCfg();}
  if(b.dataset.unex){S.cfgDraft.exclusions=S.cfgDraft.exclusions.filter(function(p){return p!==b.dataset.unex;});await saveCfg();return render(true);}
  if(b.dataset.nudge){b.disabled=true;return nudge(b.dataset.nudge,"organizer","anote2");}
  if(b.dataset.rm){if(!armed(b,"Tap to remove"))return;return removeSlot(b.dataset.rm);}
  if(b.dataset.reset){if(!armed(b,"Tap to reset"))return;return resetSlot(b.dataset.reset);}
  switch(b.dataset.a){
    case "home":closeGroup();history.replaceState(null,"",location.pathname);render(true);return loadHome();
    case "create":return create();
    case "paste":{var inv=parseInvite($("#il").value);if(!inv)return flash("inote","That doesn't look like a Secret Santa invite link.",1);return openGroup(inv.gid,inv.k);}
    case "addNames":return addNames();
    case "saveWish":return saveWish();
    case "saveCfg":return saveCfg();
    case "addEx":{var a=$("#ea").value,c=$("#eb").value;if(a===c)return flash("enote","Pick two different people.",1);
      if(S.cfgDraft.exclusions.indexOf(a+"|"+c)<0&&S.cfgDraft.exclusions.indexOf(c+"|"+a)<0)S.cfgDraft.exclusions.push(a+"|"+c);await saveCfg();return render(true);}
    case "draw":return doDraw();
    case "redo":if(!armed(b,"Tap again: everyone draws a new name"))return;return doDraw();
    case "drawMine":return drawMine();
    case "reveal":try{await gRef().update({status:"revealed"});T("reveal");}catch(x){}return;
    case "hide":try{await gRef().update({status:"drawn"});}catch(x){}return;
    case "delete":if(!armed(b,"Tap again to delete for everyone"))return;return delGroup();
    case "copy":try{await navigator.clipboard.writeText(inviteLink());flash("gnote","Copied.");}catch(x){flash("gnote","Press and hold the link to copy it.");}return;
    case "share":try{if(navigator.share)await navigator.share({title:cfg().title||"Secret Santa",text:"Join our Secret Santa: tap your name and draw!",url:inviteLink()});else{await navigator.clipboard.writeText(inviteLink());flash("gnote","Copied. Paste it in your group chat.");}}catch(x){}return;
    case "signin":S.pending=null;return gateSignIn("");
    case "ask":return S.match&&sendMsg(S.match.to,"santa","qa","qnote");
    case "reply":return sendMsg(S.me,"giftee","qr","rnote");
    case "thanks":return sendThanks();
    case "nudgeGift":return S.match&&nudge(S.match.to,"santa","gnnote");
    case "copyNudge":{var msg="Hi everyone! Please add your Secret Santa wishlist so your Santa knows what to get you: "+inviteLink();
      try{await navigator.clipboard.writeText(msg);flash("cnnote","Copied. Paste it in your group chat.");}catch(x){flash("cnnote",msg);}return;}
    case "rmCover":if(!armed(b,"Tap again to remove"))return;try{await gRef("cover/img").delete();}catch(x){}return;
    case "signout":var keep=S.gid&&!S.me?{gid:S.gid,k:S.k}:null;closeGroup();await signOut();if(keep){showApp();openGroup(keep.gid,keep.k);}return;
  }
});
document.addEventListener("error",function(e){var t=e.target;if(t&&t.tagName==="IMG")t.style.display="none";},true);
document.addEventListener("change",function(e){if(e.target.id==="coverIn"){var f=e.target.files&&e.target.files[0];setCover(f);}});
document.addEventListener("input",function(e){
  var t=e.target;
  if(t.dataset.w&&S.wishDraft){var p=t.dataset.w.split(".");if(p[0]==="items")S.wishDraft.items[+p[1]]=t.value;else if(p[1]!=null)S.wishDraft[p[0]][p[1]]=t.value;else S.wishDraft[p[0]]=t.value;}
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
function gate(html){$("#app").hidden=true;var g=$("#gate");g.hidden=false;g.innerHTML='<div class="card">'+html+"</div>";var f=g.querySelector("input");if(f)try{f.focus();}catch(e){}}
function gateSignIn(email,msg,withPw){
  var p=S.pending;
  gate("<h2>"+(p?(p.back?"Welcome back, ":"Hi ")+esc(p.name)+"!":"Secret Santa")+'</h2><p class="mut">'+(p?(p.back?"Sign in with the email and PIN you used before.":"Sign in with your email and a 4-digit PIN to draw your name. First time? Just pick any PIN."):"Type your email and your 4-digit PIN. First time? Just pick any PIN.")+"</p>"+
    '<label for="ge">Email</label><input id="ge" type="email" autocomplete="username" autocapitalize="off" inputmode="email" value="'+esc(email||"")+'">'+
    '<label for="gp">4-digit PIN</label><input id="gp" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="current-password">'+
    (withPw?'<label for="gw">Your Pixora password</label><input id="gw" type="password" autocomplete="current-password"><p class="small mut">Only needed once on this phone.</p>':"")+
    '<button class="btn" id="gGo">Continue</button><p class="note" id="gErr" style="color:var(--bad)">'+esc(msg||"")+"</p>"+
    (p?'<button class="btn ghost" id="gBack">Not '+esc(p.name)+"? Go back</button>":S.gid?'<button class="btn ghost" id="gBack">Back to the names</button>':""));
  $("#gGo").onclick=signIn;$("#gate").onkeydown=function(e){if(e.key==="Enter")signIn();};
  if(p||S.gid)$("#gBack").onclick=function(){S.pending=null;showApp();render(true);};
}
function gateUnlock(msg,fresh){
  gate('<h2>Welcome back</h2><p class="mut">Signed in as '+esc(S.email)+". Type your 4-digit PIN.</p>"+
    '<label for="gp">4-digit PIN</label><input id="gp" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="current-password">'+
    '<button class="btn" id="gGo">Open</button><p class="note" id="gErr" style="color:var(--bad)">'+esc(msg||"")+"</p>"+
    (fresh?'<button class="btn ghost" id="gFresh">Start fresh with this PIN</button><p class="small mut">Your list of exchanges resets. Open your invite links again; your names, draws and wishlists stay.</p>':"")+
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
    if(!snap.exists||fresh){S.st=st;save();await push();}
    start(st);
  }catch(e){gateUnlock("No connection. Check your internet and try again.");}
}
async function signOut(){if(S.uid)await kvDel("key:"+S.uid);S.key=null;S.st=null;S.uid=null;S.pending=null;try{await firebase.auth().signOut();}catch(e){}gateSignIn(S.email||"");}

/* ---------- start ---------- */
function showApp(){$("#gate").hidden=true;$("#gate").innerHTML="";$("#app").hidden=false;}
function start(state){
  S.st=state;showApp();T("open_app");
  S.db.doc("apps/santa/users/"+S.uid).onSnapshot(async function(sn){
    if(!sn.exists||sn.metadata.hasPendingWrites)return;var d=sn.data();if((d.ts||0)<=(S.st.ts||0)||d.salt!==S.salt)return;
    try{S.st=clean(await aesDec(S.key,d));if(!S.gid)render();}catch(e){}
  },function(){});
  if(S.pending&&S.gid===S.pending.gid&&S.loaded){afterSlots();return render(true);}
  if(S.pending){var p=S.pending;return openGroup(p.gid,S.k);}
  if(S.invite){var inv=S.invite;S.invite=null;return openGroup(inv.gid,inv.k);}
  if(S.gid&&S.loaded){afterSlots();return render(true);}
  render(true);
}
function boot(){
  if(!window.isSecureContext||!window.crypto||!crypto.subtle){gate("<p>Open this from its https address in a current browser.</p>");return;}
  firebase.initializeApp(window.PIXORA_CLOUD);S.db=firebase.firestore();
  if(window.PIXORA_EMULATOR){S.db.useEmulator("127.0.0.1",PIXORA_EMULATOR.db);firebase.auth().useEmulator("http://127.0.0.1:"+PIXORA_EMULATOR.auth,{disableWarnings:true});}
  if(window.PixoraUsage)PixoraUsage.init("santa","2.0.0",function(){return S.uid?S.db:null;});
  S.invite=parseInvite(location.hash);if(S.invite)history.replaceState(null,"",location.pathname);
  var first=true;
  firebase.auth().onAuthStateChanged(async function(u){
    if(!first)return;first=false;
    if(!u){if(S.invite){showApp();var inv=S.invite;S.invite=null;return openGroup(inv.gid,inv.k);}return gateSignIn("");}
    S.uid=u.uid;S.email=u.email;
    var saved=await kvGet("key:"+u.uid);
    if(saved&&saved.key){S.key=saved.key;S.salt=saved.salt;
      try{var sn=await S.db.doc("apps/santa/users/"+u.uid).get();
        if(sn.exists&&sn.data().salt===saved.salt)return start(clean(await aesDec(saved.key,sn.data())));}catch(e){}}
    gateUnlock();
  });
  if("serviceWorker" in navigator)navigator.serviceWorker.register("sw.js").catch(function(){});
}
boot();
addEventListener("hashchange",function(){var inv=parseInvite(location.hash);if(!inv)return;history.replaceState(null,"",location.pathname);
  if(S.st||!S.uid){showApp();openGroup(inv.gid,inv.k);}else S.invite=inv;});
})();
