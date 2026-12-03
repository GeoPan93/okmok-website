import { createColorPicker } from './color-picker.js';
import { createDesignStyler } from './design-styles.js?v=698e66f46f16';
import { createTextLayer, currentTextView } from './custom-text.js';
import { createEditorPositioner } from './editor-position.js';

const fonts = {
  system:{label:'Apple system font',css:'-apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif'},
  helvetica:{label:'Helvetica Neue',css:'"Helvetica Neue", Helvetica, Arial, sans-serif'},
  avenir:{label:'Avenir Next',css:'"Avenir Next", Avenir, "Helvetica Neue", Arial, sans-serif'},
  georgia:{label:'Georgia',css:'Georgia, "Times New Roman", serif'}
};
const arrowNumericFields = {arrowScale:1,arrowWidth:1,arrowThickness:1,arrowOpacity:.64,arrowFlowSpeed:.65,arrowFlowStrength:.7,arrowIridescence:.55};
const arrowColorFields = ['arrowColorStart','arrowColorMid','arrowColorEnd'];
const arrowProperty = key => '--'+key.replace(/[A-Z]/g,letter=>'-'+letter.toLowerCase());
const clone = value => JSON.parse(JSON.stringify(value));
const canonical = value => JSON.stringify(value,(_,item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])) : item);
const empty = () => ({schemaVersion:3,text:{},typography:{font:'system',overrides:{}},design:{desktop:{},mobile:{}},customText:[],hidden:[]});
const migrate = value => ({...clone(value),schemaVersion:3,design:clone(value.design || {desktop:{},mobile:{}}),customText:clone(value.customText||[]),hidden:clone(value.hidden||[])});
const mobileQuery = matchMedia('(max-width:900px) and (orientation:portrait)');
const breakpoint = () => mobileQuery.matches ? 'mobile' : 'desktop';
const isLocal = false;
const publishedDesignNode=document.querySelector('#published-design');
const publishedDesign=publishedDesignNode?JSON.parse(publishedDesignNode.textContent):null;
const textNodes = new Map([...document.querySelectorAll('[data-edit-key]')].map(node=>[node.dataset.editKey,node]));
const originalText = Object.fromEntries([...textNodes].map(([key,node])=>{const copy=node.cloneNode(true);copy.querySelectorAll('br').forEach(br=>br.replaceWith('\n'));return [key,copy.textContent];}));
const textLayer=createTextLayer(),boundTextNodes=new WeakSet();
let content=empty(),saved=empty(),session,registry=[],baseRegistry=[],byId=new Map(),styler;
let panel,launcher,overlay,moveable,selecto,panelPositioner,selected=[],editing=false,designMode=true,inlineNode=null,saving=false,gesture=false;
const colorPickers=new Map();
let undoStack=[],redoStack=[],checkpoint=empty(),commitTimer,renderFrame,discoverFrame,resizeFrame,targetReady;
const $ = id => panel?.querySelector(id);
const dirty = () => canonical(content)!==canonical(saved);
const textValue = key => content.customText.find(item=>item.id===key)?.text ?? content.text[key] ?? originalText[key];
const styleFor = id => content.design[breakpoint()][id] || {};
const typeFor = key => content.typography.overrides[key] || {font:'inherit',scale:1,weight:'inherit'};
const visible = node => !!node?.isConnected && !!node.getClientRects().length && getComputedStyle(node).visibility!=='hidden' && !node.closest('[hidden]');
const uiTarget = target => target instanceof Element && !!target.closest('.site-editor,.site-edit-launch,.design-overlay,.moveable-control-box,.selecto-selection');
const selectedEntry = () => {
  if(selected.length!==1)return null;
  const item=selected[0],entry=byId.get(item.id),key=item.node.dataset.editKey;
  return entry?.textKeys?.includes(key)?{...entry,textKey:key}:entry;
};
function valid(value) {
  return [1,2,3].includes(value?.schemaVersion) && value.text && value.typography && Object.hasOwn(fonts,value.typography.font) && value.typography.overrides;
}
function announce(message,error=false) { if (!panel) return; $('#edit-status').textContent=message; $('#edit-status').classList.toggle('is-error',error); }
function updateState() {
  if (!panel) return;
  $('#edit-save').disabled=!dirty()||saving; $('#edit-revert').disabled=!dirty()||saving;
  $('#edit-save').textContent=saving?'Saving…':'Save changes';
  $('#edit-undo').disabled=!undoStack.length; $('#edit-redo').disabled=!redoStack.length;
  launcher.classList.toggle('has-changes',dirty()); launcher.setAttribute('aria-label',dirty()?'Edit website: unsaved changes':'Edit website');
  $('#edit-breakpoint').textContent=breakpoint()==='mobile'?'Mobile layout':'Desktop layout';
}
function commit() {
  clearTimeout(commitTimer);
  if (canonical(content)!==canonical(checkpoint)) {undoStack.push(checkpoint);if(undoStack.length>60)undoStack.shift();redoStack=[];checkpoint=clone(content);}
  updateState();
}
function changed({defer=false}={}) {
  if(canonical(content)!==canonical(checkpoint))redoStack=[];
  updateState(); announce('Preview updated. Save changes to keep it.');
  if (!gesture) {clearTimeout(commitTimer);if(defer)commitTimer=setTimeout(commit,400);else commit();}
}
function applyTypography() {
  document.body.style.fontFamily=fonts[content.typography.font].css;
  for (const [key,node] of textNodes) {
    const item=typeFor(key);node.style.fontSize='';node.style.fontFamily=item.font==='inherit'?'':fonts[item.font]?.css||'';node.style.fontWeight=item.weight==='inherit'?'':item.weight;
  }
  // Measure inherited responsive sizes without any presentation override sheet.
  const sizes=[...textNodes].filter(([key])=>typeFor(key).scale!==1).map(([key,node])=>[node,parseFloat(getComputedStyle(node).fontSize)*typeFor(key).scale]);
  sizes.forEach(([node,size])=>{node.style.fontSize=`${size}px`;});
}
function applyStyles({notify=true}={}) {
  styler?.apply({desktop:{},mobile:{}},breakpoint());
  applyTypography();styler?.apply(content.design,breakpoint());
  cancelAnimationFrame(renderFrame);renderFrame=requestAnimationFrame(()=>{
    if (notify) window.dispatchEvent(new Event('site-design-change'));
    if (editing && !gesture) moveable?.updateRect();
  });
}
function refreshTextTargets() {
  let newNodes=false;
  const allowed=new Set(registry.flatMap(entry=>[entry.textKey,...(entry.textKeys||[])]).filter(Boolean));
  for(const [key,node] of textNodes)if(!node.isConnected||node.dataset.editKey!==key)textNodes.delete(key);
  for(const node of document.querySelectorAll('[data-edit-key]')) {
    const key=node.dataset.editKey;if(!allowed.has(key))continue;
    if(!Object.hasOwn(originalText,key)&&!key.startsWith('text_')) {
      const copy=node.cloneNode(true);copy.querySelectorAll('br').forEach(br=>br.replaceWith('\n'));originalText[key]=copy.textContent;
    }
    if(textNodes.get(key)!==node){textNodes.set(key,node);bindTextNode(key,node);newNodes=true;}
    // Navigation may regenerate a label. Reapply only its saved copy, leaving
    // station IDs, dates, measurements and the enclosing controls intact.
    if(node!==inlineNode&&Object.hasOwn(content.text,key)&&node.textContent!==content.text[key])node.textContent=content.text[key];
  }
  return newNodes;
}
function applyHiddenTargets() {
  const nodes=new Map();
  for(const entry of baseRegistry.filter(entry=>entry.deletable)) {
    for(const node of document.querySelectorAll(entry.selector)) {
      nodes.set(node,nodes.get(node)||content.hidden.includes(entry.id));
    }
  }
  for(const [node,removed] of nodes) {
    if(removed)node.dataset.designDeleted='true';else delete node.dataset.designDeleted;
  }
}
function parentSelection() {
  const node=selected.length===1?selected[0].node.parentElement?.closest('[data-design-id]'):null;
  return node&&byId.has(node.dataset.designId)?{id:node.dataset.designId,node}:null;
}

function syncDocument() {
  const customEntries=textLayer.sync(content.customText);
  for(const key of textNodes.keys())if(key.startsWith('text_'))textNodes.delete(key);
  for(const entry of customEntries){textNodes.set(entry.id,entry.node);bindTextNode(entry.id,entry.node);}
  registry=[...baseRegistry,...customEntries];byId=new Map(registry.map(entry=>[entry.id,entry]));
  refreshTextTargets();applyHiddenTargets();
  styler?.setRegistry(registry);
  selected=selected.filter(item=>byId.has(item.id)).map(item=>({id:item.id,node:document.querySelector(byId.get(item.id).selector)})).filter(item=>item.node);
  if(panel)rebuildTargetOptions();
}
function applyContent() {syncDocument();for(const [key,node] of textNodes)node.textContent=textValue(key);applyStyles();}
function rebuildTargetOptions() {
  const select=$('#edit-target'),groups=new Map();select.replaceChildren(new Option('Click an element / Shift for multiple',''));
  for(const entry of registry){if(!groups.has(entry.group)){const group=document.createElement('optgroup');group.label=entry.group;groups.set(entry.group,group);select.append(group);}groups.get(entry.group).append(new Option(entry.label,entry.id));}
  select.value=selectedEntry()?.id||'';
}
function addTextBox() {
  if(content.customText.length>=50){announce('You can add up to 50 text boxes.',true);return;}
  finishInline();commit();setMode(true);
  const id='text_'+[...crypto.getRandomValues(new Uint8Array(8))].map(value=>value.toString(16).padStart(2,'0')).join('');
  const view=currentTextView(),offset=content.customText.filter(item=>item.view===view).length%5*20;
  content.customText.push({id,text:'Double-click to edit',view});
  for(const device of ['desktop','mobile'])content.design[device][id]={x:offset,y:offset};
  applyContent();choose([{id,node:textNodes.get(id)}]);switchTab('text');changed();
  announce('Text box added. Double-click its text or type in the editor.');
  $('#edit-text').focus({preventScroll:true});$('#edit-text').select();
}
function deleteSelection() {
  if(!selected.length)return;
  if(selected.some(item=>!byId.get(item.id)?.deletable)){announce('This selection cannot be hidden.');return;}
  finishInline();commit();const ids=new Set(selected.map(item=>item.id));
  for(const item of selected)if(!byId.get(item.id).custom&&!content.hidden.includes(item.id))content.hidden.push(item.id);
  const removedCustom=content.customText.filter(item=>ids.has(item.id));
  content.customText=content.customText.filter(item=>!ids.has(item.id));
  for(const item of removedCustom)for(const device of ['desktop','mobile'])delete content.design[device][item.id];
  choose([]);applyContent();refreshInspector();changed();announce('Element hidden. Use Undo or select it from the list and choose Restore selected.');
}
function restoreSelection() {
  commit();const ids=new Set(selected.map(item=>item.id));content.hidden=content.hidden.filter(id=>!ids.has(id));
  applyContent();refreshInspector();syncControls();changed();announce('Selected elements restored.');
}
function editStyle(ids,patch,{defer=false,refresh=true}={}) {
  for(const id of ids) {
    const entry=byId.get(id);if(!entry)continue;
    const next={...styleFor(id)};
    for(const [key,value] of Object.entries(patch)) {
      if(key==='pointRadius'&&entry.pointStyle!==true)continue;
      if(key==='markerSize'&&entry.markerStyle!==true)continue;
      if(key==='arrowScale'&&entry.arrowScaleStyle!==true)continue;
      if(key.startsWith('arrow')&&key!=='arrowScale'&&entry.arrowStyle!==true)continue;
      if(value===null||value==='')delete next[key];else next[key]=value;
    }
    if(Object.keys(next).length)content.design[breakpoint()][id]=next;else delete content.design[breakpoint()][id];
  }
  applyStyles({notify:!gesture});if(refresh)refreshInspector();changed({defer});
}
function setText(key,value,fromPage=false) {
  const normalized=value.replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ');
  if(normalized.length>2000){if(fromPage)textNodes.get(key).textContent=textValue(key);announce('Text is limited to 2,000 characters.',true);return;}
  const custom=content.customText.find(item=>item.id===key);
  if(custom)custom.text=normalized;else if(normalized===originalText[key])delete content.text[key];else content.text[key]=normalized;
  if(!fromPage)textNodes.get(key).textContent=normalized;
  else if(selectedEntry()?.textKey===key)$('#edit-text').value=normalized;
  changed({defer:true});moveable?.updateRect();
}
function bindTextNode(key,node) {
  if(boundTextNodes.has(node))return;boundTextNodes.add(node);
  node.addEventListener('input',()=>{if(inlineNode===node)setText(node.dataset.editKey,node.innerText,true);});
  node.addEventListener('blur',()=>{if(inlineNode===node)finishInline();});
  node.addEventListener('paste',event=>{
    if(inlineNode!==node)return;event.preventDefault();
    const text=event.clipboardData.getData('text/plain'),selection=getSelection();if(!selection.rangeCount)return;
    const range=selection.getRangeAt(0);if(!node.contains(selection.anchorNode)||!node.contains(selection.focusNode))return;
    if(node.innerText.length-range.toString().length+text.length>2000){announce('Text exceeds 2,000 characters.',true);return;}
    const insertion=document.createTextNode(text);range.deleteContents();range.insertNode(insertion);range.setStartAfter(insertion);range.collapse(true);
    selection.removeAllRanges();selection.addRange(range);setText(node.dataset.editKey,node.innerText,true);
  });
}
function finishInline() {
  if(!inlineNode)return;
  const node=inlineNode;inlineNode=null;node.removeAttribute('contenteditable');node.removeAttribute('spellcheck');node.textContent=textValue(node.dataset.editKey);commit();syncControls();
}
function startInline(node) {
  if(!editing||!designMode||!node?.dataset.editKey)return;
  finishInline();choose([{id:node.dataset.designId,node}]);inlineNode=node;moveable.target=null;
  node.setAttribute('contenteditable','plaintext-only');node.setAttribute('spellcheck','false');node.focus();
  announce('Editing text. Click outside to finish.');
}
function normalizeSelection(items) {
  const unique=items.filter((item,i,all)=>item?.node && byId.has(item.id) && all.findIndex(other=>other.id===item.id)===i);
  return unique.filter(item=>!unique.some(other=>other!==item && item.node.contains(other.node)));
}
function syncSelection({fromSelecto=false}={}) {
  document.querySelectorAll('.design-selected').forEach(node=>node.classList.remove('design-selected'));
  selected.forEach(item=>item.node.classList.add('design-selected'));
  if(!fromSelecto)selecto?.setSelectedTargets(designMode?selected.map(item=>item.node).filter(visible):[]);
}
function choose(items,{fromSelecto=false}={}) {
  if(inlineNode && !items.some(item=>item.node===inlineNode))finishInline();
  colorPickers.forEach(picker=>picker.close());
  selected=normalizeSelection(items);
  syncSelection({fromSelecto});
  if(selected.length&&selected.every(item=>byId.get(item.id).pointStyle===true||byId.get(item.id).markerStyle===true||byId.get(item.id).arrowStyle===true||byId.get(item.id).arrowScaleStyle===true))switchTab('style');
  refreshInspector();syncControls();
}
function syncControls() {
  if(!moveable)return;
  const targets=selected.filter(item=>visible(item.node));
  const usable=editing&&designMode&&!inlineNode;
  moveable.target=usable?(targets.length===1?targets[0].node:targets.map(item=>item.node)):[];
  moveable.draggable=targets.length>0&&targets.every(item=>byId.get(item.id).movable);
  moveable.resizable=targets.length>0&&targets.every(item=>byId.get(item.id).resizable);
  moveable.keepRatio=targets.length>0&&targets.every(item=>byId.get(item.id).glyph);
  const narrow=targets.some(item=>{const rect=item.node.getBoundingClientRect();return rect.width<32||rect.height<24;});
  moveable.renderDirections=narrow?['nw','ne','sw','se']:['nw','n','ne','w','e','sw','s','se'];
  moveable.rotatable=targets.length>0&&targets.every(item=>byId.get(item.id).movable&&byId.get(item.id).rotatable!==false);
  moveable.elementGuidelines=registry.flatMap(entry=>[...document.querySelectorAll(entry.selector)]).filter(node=>visible(node)&&!targets.some(item=>item.node===node||item.node.contains(node)||node.contains(item.node))).slice(0,70);
  moveable.horizontalGuidelines=[innerHeight/2];moveable.verticalGuidelines=[innerWidth/2];
  // A target change recalculates its bounds during render. Calling updateRect
  // here queues the previous target's state and can clear an active first drag.
}
function fillInput(id,value,placeholder='Default') {const input=$(id);if(document.activeElement!==input)input.value=value??'';input.placeholder=placeholder;}
function panelFill() {
  const savedFill=styleFor('observationPanel').background;
  if(/^#[\da-f]{6}([\da-f]{2})?$/i.test(savedFill||'')) {
    return {rgb:savedFill.slice(0,7),alpha:savedFill.length===9?parseInt(savedFill.slice(7),16)/255:1};
  }
  const node=document.querySelector('.linked-panel');
  const channels=node?getComputedStyle(node).backgroundColor.match(/[\d.]+/g)?.map(Number):null;
  if(!channels||channels.length<3)return {rgb:'#f3f6f0',alpha:.58};
  const alpha=channels[3]??1;
  const rgb=alpha===0?'#f3f6f0':'#'+channels.slice(0,3).map(value=>Math.round(value).toString(16).padStart(2,'0')).join('');
  return {rgb,alpha};
}
function refreshPanelTransparency() {
  const field=$('#edit-panel-transparency-field');
  field.hidden=!document.body.classList.contains('gnss-open')||document.querySelector('#observations').hidden;
  const value=Math.round((1-panelFill().alpha)*100);
  $('#edit-panel-transparency').value=String(value);
  $('#edit-panel-transparency').setAttribute('aria-valuetext',`${value}% transparent`);
  $('#edit-panel-transparency-value').value=`${value}%`;
}
function refreshInspector() {
  if(!panel)return;
  const one=selectedEntry(), item=selected[0], style=one?styleFor(one.id):{};
  const volumeSelection=selected.length>0&&selected.every(item=>byId.get(item.id).volumeStyle===true);
  const pointSelection=selected.length>0&&selected.every(item=>byId.get(item.id).pointStyle===true&&byId.get(item.id).volumeStyle!==true);
  const markerSelection=selected.length>0&&selected.every(item=>byId.get(item.id).markerStyle===true);
  const arrowSelection=selected.length>0&&selected.every(item=>byId.get(item.id).arrowStyle===true);
  const scaleSelection=selected.length>0&&selected.every(item=>byId.get(item.id).arrowScaleStyle===true);
  const anyArrowSelection=selected.some(item=>byId.get(item.id).arrowStyle===true||byId.get(item.id).arrowScaleStyle===true);
  const plotSelection=selected.length>0&&selected.every(item=>byId.get(item.id).pointStyle===true||byId.get(item.id).markerStyle===true);
  $('#edit-target').value=one?.id||'';
  refreshPanelTransparency();
  $('#edit-arrow-shortcuts').hidden=!document.body.classList.contains('gnss-open')||document.querySelector('#observations').hidden;
  panel.querySelectorAll('[data-arrow-target]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.arrowTarget===one?.id)));
  $('#edit-selection-label').textContent=selected.length>1?`Selected ${selected.length} elements`:one?.group||'Select an element';
  const canMove=selected.length>0&&selected.every(item=>byId.get(item.id).movable);
  const canResize=selected.length>0&&selected.every(item=>byId.get(item.id).resizable);
  for(const key of ['x','y','rotate'])$(`#edit-${key}`).disabled=!canMove||(key==='rotate'&&selected.some(item=>byId.get(item.id).rotatable===false));
  for(const key of ['width','height'])$(`#edit-${key}`).disabled=!canResize;
  const rect=item?.node.getBoundingClientRect();
  for(const key of ['x','y','rotate','radius','borderWidth','opacity','zIndex','fontSize','letterSpacing','lineHeight','paddingX','paddingY'])fillInput(`#edit-${key}`,style[key],key==='opacity'?'1':key==='x'||key==='y'||key==='rotate'?'0':'Default');
  fillInput('#edit-width',style.width,rect?String(Math.round(rect.width)):'Default');fillInput('#edit-height',style.height,rect?String(Math.round(rect.height)):'Default');
  const defaultPointRadius=one?.pointStyle?parseFloat(getComputedStyle(item.node).getPropertyValue('--plot-point-radius')):NaN;
  fillInput('#edit-pointRadius',style.pointRadius,Number.isFinite(defaultPointRadius)?String(defaultPointRadius):'Default');
  const defaultMarkerSize=one?.markerStyle?parseFloat(getComputedStyle(item.node).getPropertyValue('--plot-marker-size')):NaN;
  fillInput('#edit-markerSize',style.markerSize,Number.isFinite(defaultMarkerSize)?String(defaultMarkerSize):'Default');
  $('#edit-point-style').hidden=!pointSelection;
  $('#edit-marker-style').hidden=!markerSelection;
  $('#edit-box-appearance').hidden=plotSelection;
  $('#edit-opacity-field').hidden=plotSelection&&!volumeSelection;
  $('#edit-arrow-style').hidden=!arrowSelection;
  $('#edit-arrow-scale-style').hidden=!scaleSelection;
  $('#edit-normal-appearance').hidden=anyArrowSelection;
  for(const [key,fallback] of Object.entries(arrowNumericFields)){
    const computed=one?parseFloat(getComputedStyle(item.node).getPropertyValue(arrowProperty(key))):NaN;
    fillInput(`#edit-${key}`,style[key],String(Number.isFinite(computed)?computed:fallback));
  }
  for(const key of arrowColorFields){
    const computed=one?getComputedStyle(item.node).getPropertyValue(arrowProperty(key)).trim():'';
    fillInput(`#edit-${key}`,style[key],/^#[\da-f]{6}$/i.test(computed)?computed:'Default');
    $(`#edit-${key}-swatch`).value=/^#[\da-f]{6}$/i.test(style[key]||'')?style[key]:/^#[\da-f]{6}$/i.test(computed)?computed:'#bfe7ef';
  }
  const colorLabel=volumeSelection?'Chamber color':pointSelection?'Point color':markerSelection?'Diamond color':plotSelection?'Chart marker color':'Text color';
  $('#edit-color-label').textContent=colorLabel;
  $('#edit-color').setAttribute('aria-label',colorLabel);
  $('#edit-color-swatch').setAttribute('aria-label',`${colorLabel} picker`);
  panel.querySelector('[data-reset="color"]').setAttribute('aria-label',`Reset ${colorLabel}`);
  for(const key of ['color','background','borderColor']) {
    const color=style[key];fillInput(`#edit-${key}`,color);
    const computed=item?getComputedStyle(item.node)[key==='background'?'backgroundColor':key]:'';
    const match=computed.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    const base=match?'#'+match.slice(1).map(v=>Number(v).toString(16).padStart(2,'0')).join(''):'#f6f8f3';
    $(`#edit-${key}-swatch`).value=/^#[0-9a-f]{6}/i.test(color||'')?color.slice(0,7):base;
  }
  $('#edit-shadow').value=style.shadow||'';
  $('#edit-textAlign').value=style.textAlign||'';
  $('#edit-font').value=style.font||'inherit';$('#edit-weight').value=style.fontWeight||'inherit';
  $('#edit-global-font').value=content.typography.font;
  $('#edit-text').disabled=!one?.textKey;$('#edit-text').value=one?.textKey?textValue(one.textKey):'';
  $('#edit-text').hidden=!one?.textKey;panel.querySelector('label[for="edit-text"]').hidden=!one?.textKey;
  $('#edit-text').setAttribute('aria-label',one?.textKey?`${one.label} text`:'Text supplied by observation data');
  $('#edit-text-note').textContent=one?.textKey?'You can also double-click the text on the page to edit it.':item?.node.querySelector('[data-edit-key]')?'This is a group. Double-click its text or select a text element from the list to edit it.':'This content updates with data or interactions. You can edit its appearance.';
  $('#edit-target-note').textContent=!one?'Shift drag or Shift-click to select multiple elements.':!visible(item.node)?'This element is in another view. Use Browse to open that view.':!one.movable?'This position follows the data. Appearance and visibility can be changed.':one.shared?'Elements of this type share their appearance.':'Drag freely. Use handles to resize. Shift-click for multiple elements; Alt-click selects the parent.';
  if(!one && selected.length>1)$('#edit-target-note').textContent='Changes apply to all selected elements.';
  if(one?.layoutLocked)$('#edit-target-note').textContent='This frame follows the responsive layout. Text, color and visibility remain editable.';
  if(one?.id==='stationPins')$('#edit-target-note').textContent='Station coordinates follow the data. Font and label styles apply to all stations.';
  if(one?.glyph)$('#edit-target-note').textContent='Move, rotate or delete this decoration. Drag a corner to resize it.';
  if(pointSelection)$('#edit-target-note').textContent='Dates and displacement determine point positions. Adjust point size and color for the selected series.';
  if(volumeSelection)$('#edit-target-note').textContent='100 overlapping chamber volumes. Adjust color and opacity; the model determines geometry.';
  if(markerSelection)$('#edit-target-note').textContent='Dates and observations determine marker positions. Size and color apply to all InSAR markers. Desktop and mobile styles are saved separately.';
  if(plotSelection&&!pointSelection&&!markerSelection&&!volumeSelection)$('#edit-target-note').textContent='Point and marker positions follow the data. Select a series to adjust its size or color.';
  if(arrowSelection)$('#edit-target-note').textContent='Adjust arrow width, thickness, opacity and flow colors. Observed coordinates, directions and relative magnitudes remain data-driven.';
  if(scaleSelection)$('#edit-target-note').textContent='Scale all horizontal and vertical arrows together, preserving relative displacement. 1× corresponds to 10,000 times visual magnification; measured displacement and direction remain unchanged.';
  if(anyArrowSelection&&!arrowSelection&&!scaleSelection)$('#edit-target-note').textContent='Select arrow scale or material separately. Observations determine arrow positions and directions.';
  if(['insarMapBackground','insarModelMapBackground','insarResidualMapBackground'].includes(one?.id))$('#edit-target-note').textContent='Use Appearance > Fill color to change this map background. Observation, EnKF and residual maps have separate styles.';
  if(one&&content.hidden.includes(one.id))$('#edit-target-note').textContent='This element is hidden. Choose Restore selected to show it again.';
  $('#edit-delete').disabled=!selected.length||selected.some(item=>!byId.get(item.id).deletable)||selected.every(item=>content.hidden.includes(item.id));
  $('#edit-restore').hidden=!selected.some(item=>content.hidden.includes(item.id));
  $('#edit-add-text').disabled=content.customText.length>=50;
  $('#edit-parent').disabled=!parentSelection();
  for(const input of panel.querySelectorAll('[data-style]'))if(!selected.length)input.disabled=true;else if(!['x','y','rotate','width','height'].includes(input.dataset.style))input.disabled=false;
  $('#edit-pointRadius').disabled=!pointSelection;
  $('#edit-markerSize').disabled=!markerSelection;
  $('#edit-arrowScale').disabled=!scaleSelection;
  for(const key of [...Object.keys(arrowNumericFields).filter(key=>key!=='arrowScale'),...arrowColorFields])$(`#edit-${key}`).disabled=!arrowSelection;
  for(const key of arrowColorFields)$(`#edit-${key}-swatch`).disabled=!arrowSelection;
  for(const key of ['color','background','borderColor'])$(`#edit-${key}-swatch`).disabled=!selected.length;
  colorPickers.forEach(picker=>picker.sync());
  updateState();
}
function switchTab(name) {
  colorPickers.forEach(picker=>picker.close());
  panel.querySelectorAll('[data-tab]').forEach(button=>{const active=button.dataset.tab===name;button.classList.toggle('active',active);button.setAttribute('aria-selected',String(active));});
  panel.querySelectorAll('[data-section]').forEach(section=>{section.hidden=section.dataset.section!==name;});
}
function setMode(value) {
  finishInline();designMode=value;document.body.classList.toggle('site-design-mode',editing&&value);document.body.classList.toggle('site-editing',editing&&value);
  $('#edit-design-mode').setAttribute('aria-pressed',String(value));$('#edit-browse-mode').setAttribute('aria-pressed',String(!value));
  overlay.hidden=!editing||!value;syncControls();announce(value?'Click to select, drag to move, or double-click to edit text.':'Browse mode: switch stations, dates and images.');
}
function portal() {
  if(!panel)return;
  const host=document.body;
  if(panel.parentNode!==host){panelPositioner?.stop();host.append(panel,launcher,overlay);panelPositioner?.refresh();requestAnimationFrame(syncControls);}
}
async function loadLibrary(path,globalName) {
  if(window[globalName])return;
  await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=path;script.onload=resolve;script.onerror=()=>{script.remove();reject(new Error('Editor tools could not load. Reload and try again.'));};document.body.append(script);});
}
function gestureStart(event,type) {
  commit();finishInline();gesture=true;
  const apply=child=>{
    const style=styleFor(child.target.dataset.designId);
    const start={x:style.x||0,y:style.y||0,rotation:style.rotate||0};
    if(type==='resize'&&byId.get(child.target.dataset.designId)?.glyph){
      start.glyphFontSize=parseFloat(getComputedStyle(child.target).fontSize);
      start.glyphHeight=Math.max(1,child.target.offsetHeight);
    }
    const radians=start.rotation*Math.PI/180;
    // Moveable retains this per-target data throughout single and group gestures.
    child.datas.designStart={...start,cos:Math.cos(radians),sin:Math.sin(radians)};
    if(type==='drag')child.set([start.x,start.y]);
    if((type==='resize'||type==='rotate')&&child.dragStart)child.dragStart.set([start.x,start.y]);
    if(type==='rotate')child.set(start.rotation);
  };
  (event.events||[event]).forEach(apply);
}
function gestureUpdate(event,type) {
  (event.events||[event]).forEach(child=>{
    const id=child.target.dataset.designId,next={...styleFor(id)},entry=byId.get(id);if(!entry)return;
    const bounded=(value,min,max)=>Math.max(min,Math.min(max,Math.round(value*100)/100));
    const start=child.datas.designStart;
    const drag=type==='drag'?child:child.drag;
    if(entry.movable&&start&&drag?.beforeTranslate){
      const dx=drag.beforeTranslate[0]-start.x,dy=drag.beforeTranslate[1]-start.y;
      // beforeTranslate is in Moveable's pre-transform frame, which includes the
      // target's individual CSS rotate. CSS translate needs the parent frame.
      next.x=bounded(start.x+start.cos*dx-start.sin*dy,-4000,4000);
      next.y=bounded(start.y+start.sin*dx+start.cos*dy,-4000,4000);
    }
    if(type==='resize'){
      next.width=bounded(child.width,8,4000);next.height=bounded(child.height,8,4000);
      if(entry.glyph&&start?.glyphFontSize)next.fontSize=bounded(start.glyphFontSize*child.height/start.glyphHeight,6,200);
    }
    if(type==='rotate'){let angle=child.beforeRotation??child.rotation;angle=((angle+180)%360+360)%360-180;next.rotate=bounded(angle,-180,180);}
    content.design[breakpoint()][id]=next;
  });
  // Style-only updates keep typography/layout reads out of the drag loop.
  styler.apply(content.design,breakpoint());refreshInspector();updateState();
}
function gestureEnd() {gesture=false;commit();applyStyles();announce('Layout updated. Save changes to keep it.');}
async function setupTools() {
  if(moveable)return;
  await Promise.all([loadLibrary('vendor/moveable.min.js','Moveable'),loadLibrary('vendor/selecto.min.js','Selecto')]);
  moveable=new window.Moveable(overlay,{container:overlay,rootContainer:document.body,useAccuratePosition:true,target:[],draggable:true,resizable:true,rotatable:true,origin:false,roundable:false,snappable:false,snapThreshold:6,snapDirections:{left:true,right:true,top:true,bottom:true,center:true,middle:true},elementSnapDirections:{left:true,right:true,top:true,bottom:true,center:true,middle:true},keepRatio:false,throttleDrag:0,throttleResize:0,throttleRotate:0,checkInput:true});
  for(const type of ['drag','resize','rotate']) {
    moveable.on(`${type}Start`,e=>gestureStart(e,type)).on(type,e=>gestureUpdate(e,type)).on(`${type}End`,gestureEnd);
    const groupName=`${type}Group`;
    moveable.on(`${groupName}Start`,e=>gestureStart(e,type)).on(groupName,e=>gestureUpdate(e,type)).on(`${groupName}End`,gestureEnd);
  }
  selecto=new window.Selecto({container:overlay,dragContainer:document.body,selectableTargets:['[data-design-id]:not([data-design-id="landscape"])'],selectByClick:false,selectFromInside:true,hitRate:20,continueSelect:false,toggleContinueSelect:'shift',keyContainer:window,checkInput:true,getElementRect:window.Moveable.getElementInfo});
  selecto.on('dragStart',event=>{
    const target=event.inputEvent.target;
    const targetNode=target.closest('[data-design-id]');
    if(!editing||!designMode||inlineNode||uiTarget(target)||moveable.isMoveableElement(target)||(targetNode&&targetNode.dataset.designId!=='landscape')){event.stop();return;}
  });
  selecto.on('select',event=>{targetReady=moveable.waitToChangeTarget();choose(event.selected.filter(visible).map(node=>({id:node.dataset.designId,node})),{fromSelecto:true});});
  selecto.on('selectEnd',event=>{
    if(!editing||!designMode)return;
    if(event.isDragStartEnd && selected.length && selected.every(item=>byId.get(item.id).movable)){
      event.inputEvent.preventDefault();Promise.resolve(targetReady).then(()=>{if(editing&&designMode)moveable.dragStart(event.inputEvent);});
    }
  });
}
async function setEditing(value) {
  if(value) {
    panel.hidden=false;panelPositioner?.refresh();launcher.setAttribute('aria-expanded','true');
    try{await setupTools();}catch(error){announce(error.message,true);return;}
    editing=true;discoverTargets();setMode(true);
    if(!selected.some(item=>visible(item.node))){const id=document.body.classList.contains('gnss-open')?(document.querySelector('#insar-detail').hidden?'observationCard':'insarCard'):'heroTitle';choose([{id,node:document.querySelector(byId.get(id).selector)}]);}
  }else{
    panelPositioner?.stop();finishInline();commit();editing=false;panel.hidden=true;overlay.hidden=true;document.body.classList.remove('site-design-mode','site-editing');
    launcher.setAttribute('aria-expanded','false');moveable&&(moveable.target=[]);selecto?.setSelectedTargets([]);launcher.focus({preventScroll:true});
  }
}
function restore(next,message) {finishInline();content=clone(next);applyContent();refreshInspector();syncControls();updateState();announce(message);}
function undo() {commit();if(!undoStack.length)return;redoStack.push(clone(content));const next=undoStack.pop();checkpoint=clone(next);restore(next,'Last change undone.');}
function redo() {if(!redoStack.length)return;undoStack.push(clone(content));const next=redoStack.pop();checkpoint=clone(next);restore(next,'Change redone.');}
async function saveContent() {
  finishInline();commit();if(!dirty()||saving)return;
  saving=true;updateState();announce('Saving locally…');const submitted=clone(content);
  try {
    let response=await fetch('/__editor/content',{method:'PUT',headers:{'Content-Type':'application/json','X-Editor-Token':session.token},body:JSON.stringify({revision:session.revision,content:submitted})});
    let result=await response.json();
    // A local server restart can renew the token without changing the saved file.
    if(response.status===403 && result.code==='invalid_token') {
      const fresh=await fetch('/__editor/session',{cache:'no-store'}).then(r=>r.json());
      if(fresh.revision===session.revision && fresh.token){session=fresh;response=await fetch('/__editor/content',{method:'PUT',headers:{'Content-Type':'application/json','X-Editor-Token':session.token},body:JSON.stringify({revision:session.revision,content:submitted})});result=await response.json();}
    }
    if(!response.ok)throw new Error(response.status===409?'Another tab saved a newer version. Export your current draft before refreshing.':'Save failed. Your edits remain in this tab. Please try again.');
    session.revision=result.revision;saved=migrate(result.content);announce(dirty()?'Version saved. Newer edits are still unsaved.':'Saved locally. Your edits will remain after reloading.');
  }catch(error){announce(error.message,true);}finally{saving=false;updateState();}
}
function exportDraft() {finishInline();const url=URL.createObjectURL(new Blob([JSON.stringify(content,null,2)],{type:'application/json'}));const link=document.createElement('a');link.href=url;link.download='okmok-design-backup.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);announce('Design backup exported.');}
function discoverTargets() {
  textLayer.updateVisibility();const newTextNodes=refreshTextTargets();applyHiddenTargets();styler?.refreshTargets();portal();
  if(newTextNodes){styler?.apply({desktop:{},mobile:{}},breakpoint());applyTypography();styler?.apply(content.design,breakpoint());}
  if(panel){for(const option of $('#edit-target').options){if(!option.value)continue;const entry=byId.get(option.value);if(!entry)continue;const present=[...document.querySelectorAll(entry.selector)].some(visible);const label=entry.label+(content.hidden.includes(entry.id)?' · Hidden':present?'':' · Other view');if(option.textContent!==label)option.textContent=label;}}
  selected=selected.filter(item=>byId.has(item.id)).map(item=>item.node.isConnected?item:{id:item.id,node:document.querySelector(byId.get(item.id).selector)}).filter(item=>item.node);
  if(editing&&!gesture){syncSelection();refreshInspector();syncControls();}
}
function scheduleDiscovery() {cancelAnimationFrame(discoverFrame);discoverFrame=requestAnimationFrame(discoverTargets);}
function createEditor() {
  launcher=document.createElement('button');launcher.className='site-edit-launch';launcher.setAttribute('aria-expanded','false');launcher.setAttribute('aria-controls','site-editor');launcher.innerHTML='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m3 13 10-10 4 4L7 17H3zM11 5l4 4"/></svg><span>Edit</span>';
  overlay=document.createElement('div');overlay.className='design-overlay';overlay.hidden=true;overlay.style.cssText='position:fixed;inset:0;z-index:44;pointer-events:none';
  panel=document.createElement('aside');panel.id='site-editor';panel.className='site-editor';panel.hidden=true;panel.lang='en';panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','false');panel.setAttribute('aria-labelledby','site-editor-title');
  const numberField=(key,label,min,max,step=1)=>`<label class="design-field">${label}<input id="edit-${key}" data-style="${key}" type="number" min="${min}" max="${max}" step="${step}" aria-label="${label}"></label>`;
  const colorField=(key,label)=>`<label id="edit-${key}-label" for="edit-${key}">${label}</label><div class="design-swatch"><button id="edit-${key}-swatch" type="button" class="design-color-trigger" aria-label="${label} picker" title="Open color picker"></button><input id="edit-${key}" data-style="${key}" type="text" placeholder="Default" aria-label="${label}" maxlength="11"><button data-reset="${key}" aria-label="Reset ${label}">↺</button></div>`;
  panel.innerHTML=`<div class="site-editor-header"><h2><button type="button" class="site-editor-drag" aria-label="Move editor" title="Drag the editor panel. Arrow keys move it; hold Shift for larger steps."><svg viewBox="0 0 12 18" aria-hidden="true"><circle cx="3" cy="4" r="1"/><circle cx="9" cy="4" r="1"/><circle cx="3" cy="9" r="1"/><circle cx="9" cy="9" r="1"/><circle cx="3" cy="14" r="1"/><circle cx="9" cy="14" r="1"/></svg><span id="site-editor-title">Edit website</span></button></h2><div class="design-toolbar"><button class="design-icon-button" id="edit-undo" aria-label="Undo" title="Undo ⌘Z">↶</button><button class="design-icon-button" id="edit-redo" aria-label="Redo" title="Redo ⌘⇧Z">↷</button><button class="site-editor-close" aria-label="Close editor">×</button></div></div>
    <div class="design-mode-bar"><button id="edit-design-mode" aria-pressed="true">Design</button><button id="edit-browse-mode" aria-pressed="false">Browse</button></div>
    <div class="design-element-actions"><button id="edit-add-text">＋ Add text box</button><button id="edit-delete" title="Delete selected: Delete / Backspace">Delete selected</button><button id="edit-restore" hidden>Restore selected</button><button id="edit-parent">Select parent</button></div>
    <div id="edit-panel-transparency-field" class="design-panel-transparency" hidden><div><label for="edit-panel-transparency">Panel transparency</label><output id="edit-panel-transparency-value" for="edit-panel-transparency">42%</output></div><input id="edit-panel-transparency" type="range" min="0" max="100" step="1" aria-describedby="edit-panel-transparency-note"><div class="design-transparency-scale"><span>Solid</span><button type="button" id="edit-panel-transparency-reset">Default</button><span>Transparent</span></div><p id="edit-panel-transparency-note">GNSS background only. Text and chart stay clear.</p></div>
    <div id="edit-arrow-shortcuts" class="design-arrow-shortcuts" hidden><span>Map arrows</span><div><button type="button" data-arrow-target="horizontalArrow">Horizontal</button><button type="button" data-arrow-target="verticalArrow">Vertical</button><button type="button" data-arrow-target="displacementScale">Length</button></div></div>
    <div class="design-context"><span id="edit-selection-label">Select an element</span><span id="edit-breakpoint">Desktop layout</span></div>
    <label for="edit-target">Selected element</label><select id="edit-target"><option value="">Click an element / Shift for multiple</option></select>
    <p class="design-hint" id="edit-target-note">Drag to move; use handles to resize.</p>
    <div class="design-tabs" role="tablist" aria-label="Design properties"><button role="tab" data-tab="layout" aria-selected="true" class="active">Layout</button><button role="tab" data-tab="style" aria-selected="false">Appearance</button><button role="tab" data-tab="text" aria-selected="false">Text</button></div>
    <section class="design-section" data-section="layout"><label class="design-snap-control"><input id="edit-snap" type="checkbox"> Snap to guides</label><div class="design-grid">${numberField('x','Horizontal offset',-4000,4000)}${numberField('y','Vertical offset',-4000,4000)}${numberField('width','Width',8,4000)}${numberField('height','Height',8,4000)}${numberField('rotate','Rotation',-180,180)}${numberField('zIndex','Layer',0,100)}</div><p class="design-hint">Position and size use pixels. Desktop and mobile layouts are saved separately.</p><button id="edit-reset-layout" class="site-editor-subtle">Reset selected layout</button></section>
    <section class="design-section" data-section="style" hidden><div id="edit-arrow-scale-style" hidden>${numberField('arrowScale','Arrow length scale',.25,3,.05)}<p class="design-hint">Horizontal and vertical arrows use the same scale to preserve relative displacement.</p></div><div id="edit-arrow-style" hidden><div class="design-grid">${numberField('arrowWidth','Arrow width scale',.3,3,.05)}${numberField('arrowThickness','Arrow thickness scale',.25,3,.05)}${numberField('arrowOpacity','Glass opacity',.1,1,.05)}${numberField('arrowFlowSpeed','Flow speed',0,3,.05)}${numberField('arrowFlowStrength','Flow intensity',0,1,.05)}${numberField('arrowIridescence','Iridescence',0,1,.05)}</div>${colorField('arrowColorStart','Base color')}${colorField('arrowColorMid','Middle color')}${colorField('arrowColorEnd','Tip color')}<p class="design-hint">Lower opacity makes the arrow more transparent. Flow runs from base to tip; set speed to 0 to stop it. Use #RRGGBB colors.</p></div><div id="edit-normal-appearance"><div id="edit-point-style" class="design-point-style" hidden>${numberField('pointRadius','Point size',.3,8,.1)}<span>Radius in pixels</span></div><div id="edit-marker-style" class="design-marker-style" hidden>${numberField('markerSize','Diamond size',3,28,.5)}<span>Side length in pixels</span></div>${colorField('color','Text color')}<div id="edit-box-appearance">${colorField('background','Fill color')}${colorField('borderColor','Border color')}<div class="design-grid">${numberField('radius','Corner radius',0,500)}${numberField('borderWidth','Border width',0,40)}${numberField('paddingX','Horizontal padding',0,100)}${numberField('paddingY','Vertical padding',0,100)}</div><label for="edit-shadow">Shadow</label><select id="edit-shadow" data-style="shadow"><option value="">Default</option><option value="none">None</option><option value="soft">Soft</option><option value="medium">Medium</option><option value="strong">Strong</option></select></div><div id="edit-opacity-field">${numberField('opacity','Opacity',0,1,.01)}</div><p class="design-hint">Enter #RRGGBB, #RRGGBBAA, or transparent.</p></div></section>
    <section class="design-section" data-section="text" hidden><label for="edit-text">Text content</label><textarea id="edit-text" maxlength="2000" rows="3"></textarea><p class="design-hint" id="edit-text-note"></p><label for="edit-font">Element font</label><select id="edit-font" data-style="font"></select><div class="design-grid">${numberField('fontSize','Font size',6,200)}<label class="design-field">Font weight<select id="edit-weight" data-style="fontWeight"><option value="inherit">Default</option><option value="300">Light</option><option value="400">Regular</option><option value="500">Medium</option><option value="600">Semibold</option><option value="700">Bold</option></select></label></div><div class="design-grid">${numberField('letterSpacing','Letter spacing',-5,40,.1)}${numberField('lineHeight','Line height',.5,4,.05)}</div><label for="edit-textAlign">Text alignment</label><select id="edit-textAlign" data-style="textAlign"><option value="">Default</option><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option><option value="justify">Justify</option></select><label for="edit-global-font">Default website font</label><select id="edit-global-font"></select></section>
    <button id="edit-reset-style" class="site-editor-subtle">Reset selected appearance</button>
    <div class="design-actions"><div class="site-editor-actions"><button id="edit-save" class="site-editor-save">Save changes</button><button id="edit-revert" class="site-editor-revert">Revert unsaved edits</button></div><p id="edit-status" class="site-editor-status" role="status" aria-live="polite"></p><div class="design-inline"><button id="edit-export" class="site-editor-subtle">Export backup</button><button id="edit-done" class="site-editor-subtle">Close editor</button></div></div>`;
  document.body.append(launcher,overlay,panel);
  panelPositioner=createEditorPositioner(panel,$('.site-editor-drag'));
  rebuildTargetOptions();
  $('#edit-font').add(new Option('Inherit','inherit'));for(const [id,font] of Object.entries(fonts)){ $('#edit-font').add(new Option(font.label,id));$('#edit-global-font').add(new Option(font.label,id));}
  launcher.addEventListener('click',()=>setEditing(!editing));$('.site-editor-close').addEventListener('click',()=>setEditing(false));$('#edit-done').addEventListener('click',()=>setEditing(false));
  $('#edit-design-mode').addEventListener('click',()=>setMode(true));$('#edit-browse-mode').addEventListener('click',()=>setMode(false));
  panel.querySelectorAll('[data-arrow-target]').forEach(button=>button.addEventListener('click',()=>{
    const id=button.dataset.arrowTarget,entry=byId.get(id),node=entry&&document.querySelector(entry.selector);
    if(node){choose([{id,node}]);switchTab('style');}
  }));
  $('#edit-panel-transparency').addEventListener('pointerdown',commit);
  $('#edit-panel-transparency').addEventListener('input',event=>{
    const value=Number(event.target.value),fill=panelFill();
    const alpha=Math.round((1-value/100)*255).toString(16).padStart(2,'0');
    editStyle(['observationPanel'],{background:fill.rgb+alpha},{defer:true});
  });
  $('#edit-panel-transparency').addEventListener('change',commit);
  $('#edit-panel-transparency-reset').addEventListener('click',()=>{commit();editStyle(['observationPanel'],{background:null});});
  $('#edit-parent').addEventListener('click',()=>{const item=parentSelection();if(item)choose([item]);});
  $('#edit-snap').addEventListener('change',event=>{if(moveable)moveable.snappable=event.target.checked;});
  $('#edit-add-text').addEventListener('click',addTextBox);$('#edit-delete').addEventListener('click',deleteSelection);$('#edit-restore').addEventListener('click',restoreSelection);
  $('#edit-target').addEventListener('change',()=>{finishInline();const entry=byId.get($('#edit-target').value);if(entry){const node=document.querySelector(entry.selector);choose(node?[{id:entry.id,node}]:[]);}});
  panel.querySelectorAll('[data-tab]').forEach(button=>button.addEventListener('click',()=>switchTab(button.dataset.tab)));
  panel.querySelectorAll('[data-style]').forEach(input=>input.addEventListener(input.tagName==='SELECT'?'change':'input',()=>{
    const key=input.dataset.style,raw=input.value.trim();let value=raw||null;
    if(input.type==='number' && raw){value=Number(raw);if(!Number.isFinite(value)||value<Number(input.min)||value>Number(input.max)){announce('Enter a value within the allowed range.',true);return;}}
    if(['color','background','borderColor'].includes(key)&&raw&&!/^(#[\da-f]{6}([\da-f]{2})?|transparent)$/i.test(raw)){announce('Enter a six- or eight-digit hex color.',true);return;}
    if(arrowColorFields.includes(key)&&raw&&!/^#[\da-f]{6}$/i.test(raw)){announce('Use a six-digit arrow color, such as #68abd9.',true);return;}
    editStyle(selected.map(item=>item.id),{[key]:value},{defer:input.tagName!=='SELECT',refresh:false});
    if(colorPickers.has(key))refreshInspector();
  }));
  for(const key of ['color','background','borderColor',...arrowColorFields])colorPickers.set(key,createColorPicker($(`#edit-${key}-swatch`),{
    readValue:()=>$(`#edit-${key}`).value,
    onOpen:()=>colorPickers.forEach(picker=>picker.close()),
    onChange:value=>editStyle(selected.map(item=>item.id),{[key]:value},{defer:true}),
    onCommit:commit,
  }));
  panel.querySelectorAll('[data-reset]').forEach(button=>button.addEventListener('click',()=>editStyle(selected.map(item=>item.id),{[button.dataset.reset]:null})));
  $('#edit-text').addEventListener('input',event=>{const key=selectedEntry()?.textKey;if(key)setText(key,event.target.value);});
  $('#edit-global-font').addEventListener('change',event=>{content.typography.font=event.target.value;applyStyles();changed();});
  $('#edit-reset-layout').addEventListener('click',()=>editStyle(selected.map(item=>item.id),Object.fromEntries(['x','y','width','height','rotate','zIndex'].map(key=>[key,null]))));
  $('#edit-reset-style').addEventListener('click',()=>{commit();for(const item of selected){delete content.design[breakpoint()][item.id];const entry=byId.get(item.id);for(const key of [entry.textKey,...(entry.textKeys||[])].filter(Boolean))delete content.typography.overrides[key];}applyStyles();refreshInspector();changed();});
  $('#edit-save').addEventListener('click',saveContent);$('#edit-undo').addEventListener('click',undo);$('#edit-redo').addEventListener('click',redo);$('#edit-export').addEventListener('click',exportDraft);
  $('#edit-revert').addEventListener('click',()=>{commit();restore(saved,'Restored the last saved version.');commit();});
  for(const [key,node] of textNodes)bindTextNode(key,node);
  // Selection mode consumes site actions; browse mode restores the live application.
  document.addEventListener('click',event=>{
    if(!editing||!designMode||uiTarget(event.target)||event.target===inlineNode||inlineNode?.contains(event.target))return;
    event.preventDefault();event.stopImmediatePropagation();
    // Selection is handled on mousedown; this only suppresses live site actions.
  },true);
  document.addEventListener('dblclick',event=>{if(!editing||!designMode||uiTarget(event.target))return;const node=event.target.closest('[data-edit-key]');if(node){event.preventDefault();event.stopImmediatePropagation();startInline(node);switchTab('text');}},true);
  // Stop native map orbiting and native controls while Selecto/Moveable own gestures.
  document.addEventListener('pointerdown',event=>{if(!editing||!designMode||uiTarget(event.target)||event.target===inlineNode||inlineNode?.contains(event.target))return;if(event.target.closest('canvas,.terrain-station'))event.stopPropagation();},true);
  document.addEventListener('mousedown',event=>{
    if(!editing||!designMode||uiTarget(event.target)||inlineNode)return;
    if(event.target.closest('select,input,a,button'))event.preventDefault();
    let node=event.target.closest('[data-design-id]');
    if(event.altKey)node=node?.parentElement?.closest('[data-design-id]')||node;
    if(!node||node.dataset.designId==='landscape')return;
    const item={id:node.dataset.designId,node},already=selected.some(entry=>entry.node===node);
    if(event.shiftKey){choose(already?selected.filter(entry=>entry.id!==item.id):[...selected,item]);return;}
    if(already)return;
    event.stopPropagation();
    const ready=moveable.waitToChangeTarget();
    choose([item]);
    if(byId.get(item.id).movable){
      let released=false;
      const release=()=>{released=true;};
      window.addEventListener('mouseup',release,{once:true,capture:true});
      ready.then(()=>{
        window.removeEventListener('mouseup',release,true);
        if(!released&&editing&&designMode&&selected.some(item=>item.node===node))moveable.dragStart(event);
      });
    }
  },true);
  window.addEventListener('keydown',event=>{
    if(!editing)return;
    if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='s'){event.preventDefault();event.stopImmediatePropagation();saveContent();return;}
    if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();if(inlineNode)finishInline();else setEditing(false);return;}
    if(event.target.closest('.site-editor-drag'))return;
    const typing=event.target.closest('input,textarea,select,[contenteditable]');if(typing||!designMode)return;
    if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='z'){event.preventDefault();event.stopImmediatePropagation();event.shiftKey?redo():undo();return;}
    if(['Delete','Backspace'].includes(event.key)&&selected.length){event.preventDefault();event.stopImmediatePropagation();deleteSelection();return;}
    if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)&&selected.length&&selected.every(item=>byId.get(item.id).movable)){
      event.preventDefault();event.stopImmediatePropagation();commit();const amount=event.shiftKey?10:1;
      for(const item of selected){const next={...styleFor(item.id)};const axis=['ArrowLeft','ArrowRight'].includes(event.key)?'x':'y';next[axis]=Math.max(-4000,Math.min(4000,(next[axis]||0)+(['ArrowLeft','ArrowUp'].includes(event.key)?-amount:amount)));content.design[breakpoint()][item.id]=next;}
      applyStyles();refreshInspector();changed();
    }
  },true);
  window.addEventListener('beforeunload',event=>{if(dirty()){event.preventDefault();event.returnValue='';}});
  discoverTargets();updateState();
}

try {const data=publishedDesign?.registry ?? await fetch('data/design-targets.json',{cache:'no-cache'}).then(r=>r.json());registry=data.targets.filter(entry=>entry.retired!==true);baseRegistry=registry;byId=new Map(registry.map(item=>[item.id,item]));styler=createDesignStyler(registry,fonts);}catch(error){console.warn('Design registry unavailable.',error);}
try {const value=publishedDesign?.content ?? await fetch('data/site-content.json',{cache:'no-cache'}).then(response=>response.ok?response.json():null);if(valid(value)){content=migrate(value);saved=clone(content);}}catch{}
checkpoint=clone(content);applyContent();
const refresh=()=>{cancelAnimationFrame(resizeFrame);resizeFrame=requestAnimationFrame(()=>{applyStyles();discoverTargets();refreshInspector();});};
window.addEventListener('scroll',()=>{if(editing&&!gesture)moveable?.updateRect();},{capture:true,passive:true});
window.addEventListener('resize',refresh);mobileQuery.addEventListener('change',()=>{commit();refresh();});
new MutationObserver(refresh).observe(document.body,{attributes:true,attributeFilter:['class']});
const observer=new MutationObserver(records=>{if(records.some(record=>record.type==='attributes'||![panel,overlay].some(node=>node&&(node===record.target||node.contains(record.target)))&& !['STYLE','SCRIPT','OPTION','OPTGROUP'].includes(record.target.nodeName)))scheduleDiscovery();});
observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['data-edit-key']});
for(const id of ['#observations','#insar-detail'])observer.observe(document.querySelector(id),{attributes:true,attributeFilter:['hidden']});
if(isLocal&&registry.length){try{const response=await fetch('/__editor/session',{cache:'no-store'});if(response.ok){const value=await response.json();if(value.enabled&&value.token&&valid(value.content)){session=value;content=migrate(value.content);saved=clone(content);checkpoint=clone(content);applyContent();createEditor();}}}catch(error){console.warn('Local design editor unavailable.',error);}}
