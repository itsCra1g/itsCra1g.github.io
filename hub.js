/* itsCRA1G hub: shared profile. (c) 2026 itsCRA1G, see /terms/
   One profile (name, colour, socials, Streamer.bot address) saved once in this browser
   and used by every tool's setup page. Overlays in OBS never read it: they keep using
   their own links. */
(function(){
  "use strict";
  var KEY="hub_profile";
  var DEF={name:"",colour:"4DA3FF",socials:[],sb:{h:"127.0.0.1",p:"8080"},t:0};
  function ls(k,v){try{if(v===undefined)return localStorage.getItem(k);if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}catch(e){return null}}
  function hex(v){v=String(v||"").replace("#","").toUpperCase();return /^[0-9A-F]{6}$/.test(v)?v:""}
  function clone(o){return JSON.parse(JSON.stringify(o))}

  function get(){var p=null;try{p=JSON.parse(ls(KEY)||"null")}catch(e){}
    if(!p||typeof p!=="object")return null;
    var o=clone(DEF);o.name=String(p.name||"").slice(0,40);o.colour=hex(p.colour)||DEF.colour;
    o.socials=Array.isArray(p.socials)?p.socials.filter(function(s){return s&&s.p&&s.h}).map(function(s){return {p:String(s.p),h:String(s.h).slice(0,80)}}).slice(0,12):[];
    if(p.sb){o.sb.h=String(p.sb.h||DEF.sb.h).slice(0,80);o.sb.p=String(p.sb.p||DEF.sb.p).replace(/\D/g,"").slice(0,5)||DEF.sb.p}
    o.t=+p.t||0;return o}
  function save(o){o.t=Date.now();ls(KEY,JSON.stringify(o));return o}
  function handle(o,p){for(var i=0;i<o.socials.length;i++)if(o.socials[i].p===p)return o.socials[i].h;return ""}

  // Best guess from what this browser already has, for people who used the tools before the profile existed.
  function guess(){var o=clone(DEF),j;
    function rd(k){try{return JSON.parse(ls(k)||"null")}catch(e){return null}}
    if((j=rd("br_cfg"))){if(j.name&&j.name!=="YourName")o.name=j.name;if(hex(j.m))o.colour=hex(j.m)}
    ["sc_cfg","sn_cfg"].forEach(function(k){if((j=rd(k))){if(!o.name&&j.n)o.name=j.n;if(!o.socials.length&&Array.isArray(j.list))o.socials=j.list.filter(function(s){return s&&s.h});if(o.colour===DEF.colour&&hex(j.g))o.colour=hex(j.g)}});
    if(!o.socials.length&&(j=rd("so_cfg"))&&Array.isArray(j.list))o.socials=j.list.filter(function(s){return s&&s.h});
    if((j=rd("dl_cfg"))){if(!o.name&&j.name)o.name=j.name;[["twitch","tw"],["kick","kk"],["youtube","yt"]].forEach(function(x){if(j[x[1]]&&!handle(o,x[0]))o.socials.push({p:x[0],h:j[x[1]]})})}
    ["cc_cfg","al_cfg","af_cfg","gb_cfg","pl_cfg","sg_style","sq_cfg","cr_cfg","sn_cfg"].some(function(k){j=rd(k);if(j&&j.h&&j.p&&(j.h!==DEF.sb.h||j.p!==DEF.sb.p)){o.sb={h:j.h,p:String(j.p)};return true}return false});
    return o}

  // How each tool's settings line up with the profile. Keys are the tool's own setting names.
  var MAP={
    "activity":{g:"col",h:"sbh",p:"sbp"},"alerts":{g:"col",h:"sbh",p:"sbp"},"chat":{g:"col",h:"sbh",p:"sbp"},
    "goals":{g:"col",h:"sbh",p:"sbp"},"poll":{g:"col",h:"sbh",p:"sbp"},"sub-goal":{g:"col",h:"sbh",p:"sbp"},
    "squad":{g:"col",h:"sbh",p:"sbp",ch:"tw"},"credits":{g:"col",h:"sbh",p:"sbp",n:"name"},
    "scenes":{n:"name",list:"list",g:"col",h:"sbh",p:"sbp"},"screens":{n:"name",list:"list",g:"col"},
    "socials":{list:"list"},"now-playing":{g:"col"},
    "discord-live":{name:"name",tw:"tw",kk:"kk",yt:"yt",g:"col"},"stream-report":{name:"name",g:"col"},
    "brand":{name:"name",m:"col"},"panels":{col:"col"},"schedule":{name:"name",col:"col"},
    "media-kit":{name:"name",col:"col"},"discord-starter":{handle:"name"}
  };
  var STORE={"activity":"af_cfg","alerts":"al_cfg","chat":"cc_cfg","goals":"gb_cfg","poll":"pl_cfg","sub-goal":"sg_style","squad":"sq_cfg","credits":"cr_cfg","scenes":"sn_cfg","screens":"sc_cfg","socials":"so_cfg","now-playing":"np_style","discord-live":"dl_cfg","stream-report":"rp_cfg","brand":"br_cfg","panels":"pm_cfg","schedule":"sg_cfg","media-kit":"mk_cfg","discord-starter":"dc_cfg"};
  var NAMES={"activity":"Activity Feed","alerts":"Alerts","chat":"Combined Chat","goals":"Goal Bars","poll":"Chat Poll","sub-goal":"Sub Goal","squad":"Squad Picker","credits":"Credits","scenes":"Scene Pack","screens":"Screens","socials":"Socials","now-playing":"Now Playing","discord-live":"Discord Live","stream-report":"Stream Report","brand":"Brand Guide","panels":"Panel Maker","schedule":"Schedule Maker","media-kit":"Media Kit","discord-starter":"Discord Starter"};

  // Put profile values into a tool's settings object. Returns true if anything changed.
  function put(S,page,o){var m=MAP[page];if(!m||!o||!S)return false;var ch=false;
    Object.keys(m).forEach(function(k){if(!(k in S))return;var f=m[k],v=null,cur=S[k];
      if(f==="col"){if(typeof cur!=="string")return;if(/^#[0-9A-F]{6}$/i.test(cur))v="#"+o.colour;else if(/^[0-9A-F]{6}$/i.test(cur))v=o.colour;else return}
      else if(f==="sbh")v=o.sb.h;else if(f==="sbp")v=o.sb.p;
      else if(f==="name"){if(!o.name)return;v=o.name}
      else if(f==="list"){if(!o.socials.length)return;v=clone(o.socials)}
      else if(f==="tw"||f==="kk"||f==="yt"){v=handle(o,{tw:"twitch",kk:"kick",yt:"youtube"}[f]);if(!v)return}
      if(v!==null&&JSON.stringify(v)!==JSON.stringify(cur)){S[k]=v;ch=true}});
    return ch}

  function page(){var seg=location.pathname.replace(/\/index\.html$/,"").split("/").filter(Boolean);return seg.length?seg[seg.length-1]:""}
  var filled=false;

  // Called by each setup page right after it loads its own saved settings.
  // First visit (nothing saved yet): start from the profile. Otherwise leave the tool's own choices alone.
  function fill(S,saved){var o=get(),pg=page();if(!o||saved)return;if(put(S,pg,o))filled=true}

  // Copy the profile into every tool this browser has already set up.
  function applyAll(){var o=get();if(!o)return [];var done=[];
    Object.keys(STORE).forEach(function(pg){var k=STORE[pg],j=null;try{j=JSON.parse(ls(k)||"null")}catch(e){}
      if(!j||typeof j!=="object")return;if(put(j,pg,o)){ls(k,JSON.stringify(j));done.push(NAMES[pg])}});
    return done}
  function applyHere(){var o=get(),pg=page(),k=STORE[pg];if(!o||!k)return false;var j=null;try{j=JSON.parse(ls(k)||"null")}catch(e){}
    if(!j)return false;var ch=put(j,pg,o);if(ch)ls(k,JSON.stringify(j));return ch}

  // A slim strip on setup pages that use the profile.
  function strip(){
    if(/\bov\b/.test(document.documentElement.className))return;
    var pg=page();if(!MAP[pg])return;
    var o=get(),hero=document.querySelector(".hero");if(!hero)return;
    var css=document.createElement("style");
    css.textContent=".hubp{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 18px;padding:10px 12px;border:1px solid #1C2028;border-radius:12px;background:#0B0C0F;font:500 13.5px/1.4 Inter,system-ui,sans-serif;color:#C3CAD5}"+
      ".hubp .dot{width:14px;height:14px;border-radius:50%;flex:0 0 auto;box-shadow:0 0 10px currentColor}.hubp b{color:#E8ECF2}.hubp .sp{flex:1;min-width:180px}"+
      ".hubp a,.hubp button{font:600 13px Inter,system-ui,sans-serif;color:#4DA3FF;background:none;border:1px solid #2A303B;border-radius:8px;padding:5px 10px;cursor:pointer;text-decoration:none;white-space:nowrap}"+
      ".hubp a:hover,.hubp button:hover{border-color:#4DA3FF;color:#8CC4FF}.hubp .ok{color:#3DDC97;font-weight:600}";
    document.head.appendChild(css);
    var d=document.createElement("div");d.className="hubp";
    if(!o){d.innerHTML='<span class="dot" style="color:#4DA3FF;background:#4DA3FF"></span><span class="sp">Save your name, colour, socials and Streamer.bot address once and every tool on this site starts with them.</span><a href="../profile/">Set up my profile</a>';}
    else{
      var bits=[];if(o.name)bits.push("<b></b>");
      d.innerHTML='<span class="dot"></span><span class="sp">'+(filled?'<span class="ok">Filled in from your profile.</span> ':'Your profile: ')+'<b class="nm"></b><span class="ex"></span></span>'+
        '<button type="button" class="use" title="Put your profile name, colour, socials and Streamer.bot address into this tool">Use my profile here</button><a href="../profile/">Edit profile</a>';
      d.querySelector(".dot").style.cssText="color:#"+o.colour+";background:#"+o.colour;
      d.querySelector(".nm").textContent=o.name||"(no name)";
      var ex=[];if(MAP[pg].h)ex.push("Streamer.bot "+o.sb.h+":"+o.sb.p);if(o.socials.length&&(MAP[pg].list||MAP[pg].tw))ex.push(o.socials.length+" socials");
      d.querySelector(".ex").textContent=ex.length?" · "+ex.join(" · "):"";
      var use=d.querySelector(".use");if(filled)use.hidden=true;
      use.addEventListener("click",function(){var j=null;try{j=JSON.parse(ls(STORE[pg])||"null")}catch(e){}
        if(!j){use.textContent="Change any setting first";return}
        if(applyHere()){location.reload()}else{use.textContent="Already matches";setTimeout(function(){use.textContent="Use my profile here"},1600)}});
    }
    hero.parentNode.insertBefore(d,hero.nextSibling);
  }
  window.HUB={get:get,save:save,guess:guess,fill:fill,applyAll:applyAll,names:NAMES,store:STORE,handle:handle,hex:hex};
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",strip);else setTimeout(strip,0);
})();
