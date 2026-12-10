/* itscra1g.com: on phones, tables turn into stacked cards so nothing is squashed or cut off. */
(function(){
var css='@media (max-width:640px){'+
'table.stk,table.stk>tbody,table.stk tr,table.stk td,table.stk>tbody>tr>th{display:block;width:auto!important;min-width:0!important;max-width:none!important}'+
'table.stk{min-width:0!important;width:100%!important;border:0!important;background:none!important;border-collapse:separate!important}'+
'table.stk>thead,table.stk tr.stk-h{display:none!important}'+
'table.stk tr{border:1px solid var(--edge,#1F232B)!important;border-radius:14px;padding:12px 14px!important;margin:0 0 10px;background:var(--tile,#0B0C0F)}'+
'table.stk td,table.stk>tbody>tr>th{border:0!important;padding:5px 0!important;text-align:left!important;white-space:normal!important}'+
'table.stk td[data-label]::before{content:attr(data-label);display:block;font:700 10.5px/1.4 Inter,system-ui,sans-serif;letter-spacing:1.2px;text-transform:uppercase;color:var(--mute,#8A94A6);margin-bottom:2px}'+
'table.stk td.stk-first::before{display:none}'+
'table.stk td.stk-first{font-weight:600;color:var(--fg,#E8ECF2)}'+
'}';
var st=document.createElement('style');st.textContent=css;document.head.appendChild(st);
function go(){document.querySelectorAll('table').forEach(function(t){
  if(t.classList.contains('nostk'))return;
  var head=[],hr=t.tHead&&t.tHead.rows[0];
  if(!hr&&t.rows[0]&&t.rows[0].querySelectorAll('td').length===0){hr=t.rows[0];hr.classList.add('stk-h')}
  if(hr)for(var i=0;i<hr.cells.length;i++)head.push(hr.cells[i].textContent.trim());
  [].forEach.call(t.rows,function(r){if(r===hr||r.parentNode===t.tHead)return;
    for(var c=0;c<r.cells.length;c++){var cell=r.cells[c];if(c===0)cell.classList.add('stk-first');else if(head[c])cell.setAttribute('data-label',head[c])}});
  t.classList.add('stk')})}
var tm=0;function later(){clearTimeout(tm);tm=setTimeout(go,50)}
function start(){go();try{new MutationObserver(function(ms){for(var i=0;i<ms.length;i++){var t=ms[i].target;if(t&&t.closest&&t.closest('table')||[].some.call(ms[i].addedNodes,function(n){return n.nodeType===1&&(n.tagName==='TABLE'||n.querySelector&&n.querySelector('table'))})){later();return}}}).observe(document.body,{childList:true,subtree:true})}catch(e){}}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();
