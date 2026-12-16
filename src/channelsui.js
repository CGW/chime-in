// Channels, drawn by the Chime In site (0.7.0). The extension only draws the tiny control that asks Chrome
// for site access (allow.html); everything else here (statuses, wording, the Facebook heads-up, Continue)
// changes with a deploy, with no new extension version.
//
// The page talks to the extension through bridge.js: CI.call("state" | "check" | "disable" | "workNow").

export const MIN_EXT = "0.7.0";
// The version live in the Chrome Web Store (S759). Bump it the day a new version is published: browsers below it
// get the "Update now" banner on the Chime In page and a line in their run email. Never set it ahead of the store
// (the button would find nothing to install).
export const LATEST_EXT = "0.8.4"; // published 16 Dec 2026 (S760)
// The extension version that has the one-click "Update now" (older ones are told to restart Chrome).
export const UPDATE_BTN_EXT = "0.8.4";

export const CH_DEFS = [
  { id: "skool", label: "Skool", groupWord: "communities", signIn: "https://www.skool.com/login", switchUrl: "https://www.skool.com/settings", icon: "https://www.skool.com/favicon.ico" },
  { id: "facebook", beta: true, label: "Facebook", groupWord: "groups", signIn: "https://www.facebook.com/", switchUrl: "https://www.facebook.com/", icon: "https://www.facebook.com/favicon.ico", opensWindow: true },
  { id: "instagram", label: "Instagram", signIn: "https://www.instagram.com/accounts/login/", switchUrl: "https://www.instagram.com/", icon: "/icons/instagram.png" },
  { id: "linkedin", beta: true, label: "LinkedIn", signIn: "https://www.linkedin.com/login", switchUrl: "https://www.linkedin.com/feed/", icon: "https://www.linkedin.com/favicon.ico" },
  { id: "youtube", beta: true, label: "YouTube", signIn: "https://accounts.google.com/ServiceLogin?service=youtube&continue=https://www.youtube.com/", switchUrl: "https://www.youtube.com/account", icon: "https://www.youtube.com/favicon.ico" },
  { id: "substack", beta: true, label: "Substack", signIn: "https://substack.com/sign-in", switchUrl: "https://substack.com/settings", icon: "https://substack.com/favicon.ico" },
];

// window.CI: talk to the extension in this browser. CI.ready() resolves {here, version, id} once bridge.js
// has marked the page (or {here:false} after a few seconds).
export const CI_CLIENT = String.raw`
window.CI=(function(){var n=0,wait={},subs=[];
window.addEventListener('message',function(e){var d=e.data||{};if(e.source!==window)return;
  if(d.ci==='res'&&wait[d.id]){wait[d.id](d.result);delete wait[d.id];}
  if(d.ci==='event')subs.forEach(function(f){try{f(d)}catch(x){}});});
function call(type,args){return new Promise(function(res){var id='r'+(++n);wait[id]=res;var m={ci:'req',id:id,type:type};for(var k in (args||{}))m[k]=args[k];window.postMessage(m,location.origin);
  setTimeout(function(){if(wait[id]){delete wait[id];res({ok:false,message:'No answer from the extension.'});}},type==='check'?300000:15000);});}
function ready(){var r=document.documentElement;return new Promise(function(res){var k=0;(function t(){if(r.getAttribute('data-chimein-rpc')==='1'&&r.getAttribute('data-chimein-version'))return res({here:true,version:r.getAttribute('data-chimein-version'),id:r.getAttribute('data-chimein-id')});
  if(++k>40)return res({here:r.getAttribute('data-chimein-ext')==='1',old:r.getAttribute('data-chimein-ext')==='1',version:r.getAttribute('data-chimein-version')||'',id:r.getAttribute('data-chimein-id')||''});setTimeout(t,150);})();});}
function less(a,b){a=String(a||'0').split('.').map(Number);b=String(b).split('.').map(Number);for(var i=0;i<3;i++){if((a[i]||0)!==(b[i]||0))return (a[i]||0)<(b[i]||0);}return false;}
function allowSrc(p){var r=document.documentElement,q=[];for(var k in p)q.push(k+'='+encodeURIComponent(p[k]));return 'chrome-extension://'+r.getAttribute('data-chimein-id')+'/allow.html?'+q.join('&');}
// "Update now" (S759). The Chrome Web Store page has no Update button and removing + re-adding wipes the extension's
// settings, so never send people there. 0.8.4+ installs the store's newest version itself, in one click; older ones
// can't be told to, so the button explains the one step that works: restart Chrome (or chrome://extensions → Update).
var LATEST='${LATEST_EXT}',UPD='${UPDATE_BTN_EXT}';
// The page may name a different newest version (an owner's ?pretend_latest preview): the button follows the page.
function latest(){var a=document.getElementById('acct');return (a&&a.dataset.latest)||LATEST;}
function have(){return document.documentElement.getAttribute('data-chimein-version')||'';}
function behind(){var v=have();return !!v&&less(v,latest());}
// opts.check: the always-there "Check for updates" (S759, Christopher: "there should always be a button").
function updCss(){if(document.getElementById('ci-upd-css'))return;var st=document.createElement('style');st.id='ci-upd-css';st.textContent='.ciupd-w{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.ciupd-w>button{flex:0 0 auto;height:auto}.ciupd-msg{flex:1 1 100%;font-size:14px;line-height:1.5}.ciupd-msg:empty{display:none}.ciupd-msg code{background:#fff;border:1px solid #E4DED4;border-radius:6px;padding:1px 6px}';document.head.appendChild(st);}
function updBtn(wrap,opts){opts=opts||{};updCss();wrap.classList.add('ciupd-w');var r=document.documentElement,b=document.createElement('button'),m=document.createElement('span');b.type='button';b.className=(opts.check?'btn2':'btn3 addc')+' ciupd';m.className='ciupd-msg';
  function label(){var v=have();b.textContent=opts.check?'Check for updates':(behind()&&less(v,UPD)?'How to update':'Update now');}label();
  function manual(){m.textContent='';m.appendChild(document.createTextNode(' Close every Chrome window, then open Chrome again: Chrome installs the update as it starts, and keeps your settings. (Or open '));
    var c=document.createElement('code');c.textContent='chrome://extensions';m.appendChild(c);var cp=document.createElement('button');cp.type='button';cp.className='btn3';cp.textContent='Copy';cp.style.margin='0 4px';cp.addEventListener('click',function(){try{navigator.clipboard.writeText('chrome://extensions');cp.textContent='Copied';}catch(x){}});m.appendChild(cp);
    m.appendChild(document.createTextNode('in a new tab, switch on Developer mode at the top right and click Update.) No need to remove it.'));}
  function newest(){m.textContent=' ✓ You have the newest version ('+have()+').';}
  b.addEventListener('click',function(){var v=have()||'0';
    if(r.getAttribute('data-chimein-rpc')!=='1'||!have()){m.textContent=' The Chime In extension isn’t answering in this browser. Close every Chrome window and open Chrome again, then reload this page.';return;}
    if(less(v,UPD)){if(behind())manual();else newest();return;}
    b.disabled=true;m.textContent=' Asking Chrome for the newest version…';
    call('updateNow').then(function(x){x=x||{};if(x.status==='updating'){try{sessionStorage.setItem('ci-updated',x.version||latest());}catch(e){}m.textContent=' Updating'+(x.version?' to '+x.version:'')+'… this page reloads by itself.';setTimeout(function(){location.reload();},6000);return;}
      b.disabled=false;if(x.status==='throttled')m.textContent=' Chrome asks to wait a little before checking again. Try in a few minutes, or restart Chrome.';
      else if(x.status==='no_update'){if(behind())m.textContent=' Chrome doesn’t have the new version for you yet (the store can take a few hours to hand it out). Try again later, or restart Chrome.';else newest();}else manual();});});
  new MutationObserver(label).observe(r,{attributes:true,attributeFilter:['data-chimein-version']});
  wrap.appendChild(b);wrap.appendChild(m);return b;}
// The pop-up when this browser's extension is behind the store (S759): once per visit, Update now or Later.
// After an update (S760, Christopher: "once it's active, should this turn green?"): a green bar for a few seconds.
function updDone(){var want='';try{want=sessionStorage.getItem('ci-updated')||'';}catch(e){}if(!want)return;var v=have();if(!v)return;if(less(v,want))return;try{sessionStorage.removeItem('ci-updated');}catch(e){}
  var b=document.createElement('div');b.className='ciupd-done';b.setAttribute('role','status');b.textContent='\u2713 Chime In updated to '+v+'. Your settings and sign-ins are kept.';b.style.cssText='position:fixed;left:50%;top:16px;transform:translateX(-50%);background:#ECFDF3;border:1px solid #86EFAC;color:#166534;font:600 14px Inter,sans-serif;padding:10px 16px;border-radius:12px;z-index:9999;box-shadow:0 6px 20px rgba(0,0,0,.08);transition:opacity .6s';document.body.appendChild(b);setTimeout(function(){b.style.opacity='0';setTimeout(function(){b.remove();},700);},6000);}
function updPopup(){updDone();if(!behind())return;try{if(sessionStorage.getItem('ci-upd-later'))return;}catch(x){}
  if(document.getElementById('ci-upd-dlg'))return;var d=document.createElement('dialog');d.id='ci-upd-dlg';d.className='dlg';
  var h=document.createElement('h2');h.textContent='Update your Chime In extension';d.appendChild(h);
  var p=document.createElement('p');p.textContent='You have '+have()+'; the newest is '+LATEST+'. Updating keeps your settings and sign-ins.';d.appendChild(p);
  var row=document.createElement('div');row.className='dbtns';d.appendChild(row);updBtn(row);
  var later=document.createElement('button');later.type='button';later.className='btn3';later.textContent='Later';later.style.marginLeft='8px';later.addEventListener('click',function(){try{sessionStorage.setItem('ci-upd-later','1');}catch(x){}d.close();});row.insertBefore(later,row.children[1]);
  document.body.appendChild(d);try{d.showModal();}catch(x){d.setAttribute('open','');}}
return {call:call,ready:ready,on:function(f){subs.push(f)},less:less,allowSrc:allowSrc,updBtn:updBtn,updPopup:updPopup,behind:behind,latest:LATEST,updDone:updDone};})();
`;

// The channel list. Needs: #chl (list), #chl-msg, #chl-all (button slot), #chl-go (Continue), #fb-dlg + #fb-ok.
export function channelsListJs(defs, minExt, next) {
  return String.raw`
(function(){var DEFS=` + JSON.stringify(defs) + String.raw`,MIN='` + minExt + String.raw`',NEXT='` + next + String.raw`';
var list=document.getElementById('chl'),msg=document.getElementById('chl-msg'),allSlot=document.getElementById('chl-all'),go=document.getElementById('chl-go');
var state={channels:{}},busy={},fbOk=false,fbWait=null,frames={};
function say(t){msg.textContent=t||'';}
function el(tag,cls,txt){var e=document.createElement(tag);if(cls)e.className=cls;if(txt!=null)e.textContent=txt;return e;}
// The Facebook heads-up: Facebook isn't read until they click Got it.
function fbNotice(){if(fbOk)return Promise.resolve();if(fbWait)return fbWait;var d=document.getElementById('fb-dlg');
  fbWait=new Promise(function(res){d.addEventListener('close',function(){fbOk=true;fbWait=null;res();},{once:true});try{d.showModal()}catch(x){d.setAttribute('open','');}});return fbWait;}
document.getElementById('fb-ok').addEventListener('click',function(){document.getElementById('fb-dlg').close();});
function statusOf(ch,c){
  // The extension's raw reason when it couldn't read the account name ("Account not read (background: …)") is for us,
  // not the member (S757): signed in and on, just no name yet.
  ['account','account_name','found'].forEach(function(k){if(/^Account not read \(/.test(c[k]||''))c[k]=k==='found'?'':'your account';});if(c.row&&/^Account not read \(/.test(c.row.account||''))c.row.account='Signed in (name not read yet: press Recheck)';
  if(busy[ch.id])return {t:c.enabled||busy[ch.id]==='on'?(ch.opensWindow?'Reading your '+ch.groupWord+' in a small Facebook window. Leave it open; it closes by itself (up to a minute or two).':'Checking…'):'Switching off…',busy:true};
  if(!c.enabled)return {t:c.state==='no_permission'?'Chrome didn’t get your OK. Switch on to try again.':'Off',cls:c.state==='no_permission'?'warn':''};
  if(c.state==='signed_out')return {t:'You’re not signed in to '+ch.label+' in this browser.',cls:'warn',signIn:true};
  if(c.state==='ready'){var who=c.account?' as '+c.account:'';
    if(c.error)return {t:'Ready'+who+' · '+c.error,cls:/^Couldn/.test(c.error)?'warn':'ok',ready:true};
    if(c.needsRecheck)return {t:'Ready'+who+' · press Recheck to read your '+ch.groupWord,cls:'warn',ready:true};
    if(ch.groupWord)return {t:'Ready'+who+' · found '+(c.groups||0)+' '+ch.groupWord+' you’re in',cls:'ok',ready:true};
    return {t:'Ready'+who,cls:'ok',ready:true};}
  return {t:'Off'};}
function frame(key,params,cls){var f=frames[key],src=CI.allowSrc(params);if(!f){f=document.createElement('iframe');f.className=cls;f.title=params.label||'Switch';frames[key]=f;}if(f.getAttribute('src')!==src)f.setAttribute('src',src);return f;}
var rows={};
function render(){
  DEFS.forEach(function(ch){var c=state.channels[ch.id]||{enabled:false,state:'off'},st=statusOf(ch,c),R=rows[ch.id];
    if(!R){R=rows[ch.id]={row:el('div','chr'),tx:el('div','cht'),act:el('span','cha'),sw:el('span','chsw')};R.row.id='chr-'+ch.id;
      var ic=el('span','chi');var img=el('img');img.src=ch.icon;img.alt='';img.width=24;img.height=24;img.referrerPolicy='no-referrer';img.onerror=function(){ic.textContent=ch.label.slice(0,2);};ic.appendChild(img);
      R.row.appendChild(ic);R.row.appendChild(R.tx);R.row.appendChild(R.act);R.row.appendChild(R.sw);list.appendChild(R.row);}
    R.row.className='chr'+(st.cls==='warn'&&c.enabled?' warn':'');
    var tx=R.tx;tx.textContent='';var nm=el('p','chn',ch.label);if(ch.beta){var bp=el('span','chbeta','Beta');bp.title='Still being tuned: reading and posting here may miss things.';nm.appendChild(bp);}tx.appendChild(nm);var s=el('p','chs '+(st.cls||''));if(st.busy)s.appendChild(el('span','spin'));s.appendChild(document.createTextNode(st.t+' '));tx.appendChild(s);
    if(st.signIn){var a=el('a',null,'Open '+ch.label);a.href=ch.signIn;a.target='_blank';a.rel='noopener';s.appendChild(a);s.appendChild(document.createTextNode(', sign in, then Recheck.'));}
    if(st.ready&&!busy[ch.id]){var sub=el('p','chm');sub.appendChild(document.createTextNode('Not you? '));var b2=el('a',null,'Switch account on '+ch.label);b2.href=ch.switchUrl;b2.target='_blank';b2.rel='noopener';sub.appendChild(b2);sub.appendChild(document.createTextNode(' in this browser, then Recheck.'));tx.appendChild(sub);}
    if(ch.opensWindow&&!c.enabled&&!busy[ch.id])s.appendChild(document.createTextNode('(Opens a small Facebook window for up to a minute or two to read your groups.)'));
    R.act.textContent='';
    if((st.signIn||st.ready)&&!busy[ch.id]){var rb=el('button','ghost','Recheck');rb.type='button';rb.addEventListener('click',function(){checkAll([ch.id]);});R.act.appendChild(rb);}
    var f=frame('sw-'+ch.id,{mode:'switch',ch:ch.id,on:c.enabled||busy[ch.id]==='on'?1:0,label:ch.label,disabled:busy[ch.id]?1:0},'swf');if(f.parentNode!==R.sw)R.sw.appendChild(f);});
  var off=DEFS.filter(function(ch){return !(state.channels[ch.id]||{}).enabled;}).map(function(ch){return ch.id;});
  var keepF=off.length>1?frame('all',{mode:'button',ch:off.join(','),label:'Switch on all '+off.length,look:'secondary',disabled:Object.keys(busy).length?1:0},'btnf'):null;
  Array.prototype.slice.call(allSlot.childNodes).forEach(function(n){if(n!==keepF)allSlot.removeChild(n);});
  if(keepF){if(keepF.parentNode!==allSlot)allSlot.appendChild(keepF);}
  else if(off.length<DEFS.length){var ra=el('button','ghost','Recheck all');ra.type='button';ra.disabled=!!Object.keys(busy).length;ra.addEventListener('click',function(){checkAll(DEFS.filter(function(ch){return (state.channels[ch.id]||{}).enabled;}).map(function(ch){return ch.id;}));});allSlot.appendChild(ra);}
  if(go){var ready=DEFS.filter(function(ch){var c=state.channels[ch.id]||{};return c.enabled&&c.state==='ready';}),checking=DEFS.filter(function(ch){return busy[ch.id];});
    go.disabled=!ready.length||!!checking.length;go.classList.toggle('waiting',!!checking.length);go.textContent='';
    if(checking.length){go.appendChild(el('span','spin'));go.appendChild(document.createTextNode('Checking '+checking.map(function(ch){return ch.label}).join(', ')+'…'));}
    else go.textContent=ready.length?'Continue with '+ready.length+' channel'+(ready.length>1?'s':''):'Switch on at least one channel';}}
function refresh(){return CI.call('state').then(function(s){if(s&&s.channels){state=s;render();}return s;});}
// Check channels one at a time; Facebook last, and only after Got it on the heads-up.
function checkAll(ids){ids=ids.slice().sort(function(a,b){return (a==='facebook')-(b==='facebook');});ids.forEach(function(id){busy[id]='on';});render();say('');
  var fb=ids.indexOf('facebook')>=0?fbNotice():null;
  return ids.reduce(function(p,id){return p.then(function(){return (id==='facebook'&&fb?fb:Promise.resolve()).then(function(){return CI.call('check',{chId:id,groups:true});}).then(function(r){delete busy[id];if(r&&r.channel)state.channels[id]=r.channel;else if(r&&r.message)say(r.message);render();});});},Promise.resolve())
    .then(function(){CI.call('workNow');return refresh();});}
window.addEventListener('message',function(e){var d=e.data||{};if(String(e.origin).indexOf('chrome-extension://')!==0||!d.chimein)return;var ids=(d.ch||[]).filter(function(id){return DEFS.some(function(c){return c.id===id})});
  if(d.chimein==='allowed'){if(!d.granted){say('Chrome didn’t get your OK for '+ids.join(', ')+'. Click again and choose Allow.');return;}ids.forEach(function(id){state.channels[id]=Object.assign({},state.channels[id]||{},{enabled:true});});checkAll(ids);}
  if(d.chimein==='switchoff'){ids.forEach(function(id){busy[id]='off';});render();Promise.all(ids.map(function(id){return CI.call('disable',{chId:id});})).then(function(){ids.forEach(function(id){delete busy[id];});return refresh();});}});
CI.on(function(d){if(d.kind==='channels'&&!Object.keys(busy).length){for(var k in d.channels)state.channels[k]=Object.assign({enabled:false,state:'off'},d.channels[k]);render();}});
if(go)go.addEventListener('click',function(){if(!go.disabled)location.href=NEXT;});
CI.ready().then(function(x){var box=document.getElementById('chl-ext');
  if(x.here&&!x.old&&!CI.less(x.version,MIN)){CI.updPopup();if(CI.behind()&&list&&list.parentNode&&!document.getElementById('chl-upd')){var u=el('div','m');u.id='chl-upd';u.appendChild(el('b',null,'Your Chime In extension needs an update ('+x.version+' → '+CI.latest+'). '));CI.updBtn(u);list.parentNode.insertBefore(u,list);}}
  if(!x.here){box.hidden=false;box.innerHTML='';box.appendChild(el('b',null,'No answer from the Chime In extension (version '+MIN+' or newer).'));box.appendChild(document.createTextNode(' If it isn’t installed yet, add it first. If it is, close every Chrome window and open Chrome again (that also installs any waiting update), then reload this page.'));var a=el('a','btn','Add the extension');a.href='/setup';box.appendChild(el('br'));box.appendChild(a);list.hidden=true;return;}
  if(x.old||CI.less(x.version,MIN)){box.hidden=false;box.textContent='';box.appendChild(el('b',null,'Please update your Chime In extension (you have '+(x.version||'an older version')+', this page needs '+MIN+').'));box.appendChild(el('br'));CI.updBtn(box);list.hidden=true;return;}
  // Not connected to their account (new install or a reset): connect it first, by itself, or switches wouldn't save.
  function connectThenRefresh(){box.hidden=false;box.textContent='';box.appendChild(el('span','spin'));box.appendChild(document.createTextNode('Connecting the Chime In extension in this browser to your account…'));list.hidden=true;
    var root=document.documentElement;root.removeAttribute('data-chimein-pairerr');
    return fetch('/setup/pair',{method:'POST'}).then(function(r){return r.json()}).then(function(j){if(!j.token)throw 0;root.setAttribute('data-chimein-pair',j.token);window.dispatchEvent(new Event('chimein-pair'));
      var k=0;return new Promise(function(res){(function t(){CI.call('state').then(function(s){var err=root.getAttribute('data-chimein-pairerr');if(s&&s.connected){box.hidden=true;list.hidden=false;state=s;render();res(s);}else if(err||++k>20){box.textContent=(err||'Couldn’t connect this browser.')+' Reload this page to try again.';res(s);}else setTimeout(t,700);});})();});
    }).catch(function(){box.textContent='Couldn’t connect this browser. Reload this page to try again.';});}
  refresh().then(function(s){if(s&&s.connected===false)return connectThenRefresh();
    var want=(location.hash.match(/^#ch=([a-z,]+)/)||[])[1];if(want){var r=document.getElementById('chr-'+want.split(',')[0]);if(r)r.scrollIntoView({block:'center'});}});});
})();`;
}

export const CHANNELS_CSS = `<style>
.chl{display:flex;flex-direction:column;gap:10px;max-width:760px}
.chr{display:flex;align-items:center;gap:14px;border:1px solid var(--line);border-radius:14px;padding:14px 16px;background:#fff}.chr.warn{border-color:#F2C9A8;background:#FFFBF7}
.chi{flex:0 0 28px;height:28px;display:flex;align-items:center;justify-content:center;border-radius:6px;background:var(--soft);font-size:11px;font-weight:700;color:var(--mute)}.chi img{border-radius:5px}
.cht{flex:1;min-width:0}.chn{font-weight:700;display:flex;align-items:center;gap:8px}.chbeta{display:inline-block;padding:3px 10px;border-radius:999px;background:#FFEDD5;color:#9A3412;border:1px solid #FDBA74;font:800 12px/1.2 Inter,sans-serif;letter-spacing:.4px;text-transform:uppercase}.chs{font-size:14.5px;color:var(--mute)}.chs.ok{color:#166534}.chs.warn{color:#9A3412}.chm{font-size:13px;color:var(--mute);margin-top:2px}
.cha{flex:none}.chsw{flex:0 0 52px}.swf{border:0;width:52px;height:44px;background:transparent;display:block;color-scheme:normal}
.btnf{border:0;width:240px;height:48px;background:transparent;vertical-align:middle;color-scheme:normal}
.ghost{padding:9px 14px;border-radius:10px;border:1px solid var(--line);background:#fff;font:600 14px Inter,sans-serif;color:var(--ink);cursor:pointer;white-space:nowrap}.ghost:disabled{opacity:.5;cursor:default}
.spin{width:13px;height:13px;border:2px solid #E9E3DA;border-top-color:#C2410C;border-radius:50%;display:inline-block;animation:ci-spin .8s linear infinite;vertical-align:-2px;margin-right:8px}
@keyframes ci-spin{to{transform:rotate(360deg)}}
#chl-go:disabled{background:#E9E3DA;color:#8A8278;cursor:not-allowed}#chl-go.waiting .spin{border-color:#D6CFC4;border-top-color:#8A8278}
.chbar{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.extbox{border:1px dashed var(--acc);background:var(--tint);border-radius:14px;padding:16px 18px;max-width:760px;line-height:1.6}.extbox .btn{margin-top:10px}
dialog.dlg{border:0;border-radius:16px;padding:24px 26px;max-width:440px;box-shadow:0 20px 60px rgba(28,26,23,.25)}dialog.dlg h2{margin:0 0 10px;font:700 22px 'Space Grotesk',Inter,sans-serif}dialog.dlg p{margin:0 0 18px}dialog.dlg .dbtns{text-align:right}
</style>`;

export const FB_DIALOG = `<dialog id="fb-dlg" class="dlg"><h2>Heads up</h2><p>Scanning Facebook requires opening some windows in your browser. If you see small windows pop up for a moment, this is normal: Chime In is reading your groups, and they close by themselves.</p><div class="dbtns"><button type="button" class="btn" id="fb-ok">Got it</button></div></dialog>`;
