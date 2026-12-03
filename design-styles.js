// Presentation-only style layer. Original classes, transforms and data stay intact.
const EDITOR_SELECTOR = '#site-editor,.site-editor,.site-edit-launch,[data-design-editor],[data-design-ui],.moveable-control-box,.selecto-selection';
const EXCLUDED_SELECTOR = '#site-editor,#site-editor *,.site-editor,.site-editor *,.site-edit-launch,[data-design-editor],[data-design-editor] *,[data-design-ui],[data-design-ui] *,.moveable-control-box,.moveable-control-box *,.selecto-selection';
const NUMERIC_RANGES = {
  x:[-4000,4000], y:[-4000,4000], width:[8,4000], height:[8,4000],
  rotate:[-180,180], radius:[0,500], borderWidth:[0,40], opacity:[0,1],
  zIndex:[0,100], fontSize:[6,200], letterSpacing:[-5,40],
  lineHeight:[0.5,4], paddingX:[0,100], paddingY:[0,100], pointRadius:[0.3,8], markerSize:[3,28],
  arrowScale:[.25,3], arrowWidth:[.3,3], arrowThickness:[.25,3], arrowOpacity:[.1,1],
  arrowFlowSpeed:[0,3], arrowFlowStrength:[0,1], arrowIridescence:[0,1]
};
const ARROW_COLORS = ['arrowColorStart','arrowColorMid','arrowColorEnd'];
const arrowProperty = key => '--'+key.replace(/[A-Z]/g,letter=>'-'+letter.toLowerCase());
const FONTS = new Set(['inherit','system','helvetica','avenir','georgia']);
const WEIGHTS = new Set(['inherit','300','400','500','600','700']);
const TEXT_ALIGNMENTS = new Set(['left','center','right','justify']);
const SHADOWS = {
  none:'none',
  soft:'0 4px 16px #19332614',
  medium:'0 10px 32px #19332626',
  strong:'0 20px 60px #19332640'
};
const TRACKED_ATTRIBUTES = ['data-design-id','data-design-position','data-design-display'];
const own = (object,key) => Object.prototype.hasOwnProperty.call(object,key);
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// A second allow-list protects passive rendering as well as the save endpoint.
function cleanStyle(value,target) {
  if (!plainObject(value)) return {};
  const result = {};
  for (const [key,bounds] of Object.entries(NUMERIC_RANGES)) {
    const number = value[key];
    if (typeof number !== 'number' || !Number.isFinite(number) || number < bounds[0] || number > bounds[1]) continue;
    if (['x','y','rotate'].includes(key) && !target.movable) continue;
    if (key === 'rotate' && target.rotatable === false) continue;
    if (['width','height'].includes(key) && !target.resizable) continue;
    if (key === 'pointRadius' && target.pointStyle !== true) continue;
    if (key === 'markerSize' && target.markerStyle !== true) continue;
    if (key === 'arrowScale' && target.arrowScaleStyle !== true) continue;
    if (key.startsWith('arrow') && key !== 'arrowScale' && target.arrowStyle !== true) continue;
    result[key] = number;
  }
  for (const key of ['color','background','borderColor']) {
    if (typeof value[key] === 'string' && /^(?:transparent|#[\da-fA-F]{6}(?:[\da-fA-F]{2})?)$/.test(value[key])) result[key] = value[key];
  }
  if (target.arrowStyle === true) for (const key of ARROW_COLORS) {
    if (typeof value[key] === 'string' && /^#[\da-fA-F]{6}$/.test(value[key])) result[key] = value[key];
  }
  if (FONTS.has(value.font)) result.font = value.font;
  if (WEIGHTS.has(value.fontWeight)) result.fontWeight = value.fontWeight;
  if (TEXT_ALIGNMENTS.has(value.textAlign)) result.textAlign = value.textAlign;
  if (typeof value.shadow === 'string' && own(SHADOWS,value.shadow)) result.shadow = value.shadow;
  return result;
}

function fontFamily(name,fonts) {
  if (name === 'inherit') return 'inherit';
  const item = fonts?.[name];
  const value = typeof item === 'string' ? item : item?.css;
  return typeof value === 'string' && value && !/[;{}<>\n\r]/.test(value) ? value : null;
}

function styleRules(target,style,fonts) {
  const selector = `:is(${target.selector}):not(${EXCLUDED_SELECTOR})`;
  const declarations = [];
  const put = (property,value) => declarations.push(`${property}:${value}!important`);
  if (own(style,'x') || own(style,'y')) put('translate',`${style.x ?? 0}px ${style.y ?? 0}px`);
  if (own(style,'rotate')) put('rotate',`${style.rotate}deg`);
  for (const axis of ['width','height']) {
    if (!own(style,axis)) continue;
    // Exact dimensions also work for flex items and authored max-size constraints.
    for (const property of [axis,`min-${axis}`,`max-${axis}`]) put(property,`${style[axis]}px`);
  }
  if (own(style,'radius')) put('border-radius',`${style.radius}px`);
  if (own(style,'pointRadius')) put('--plot-point-radius',`${style.pointRadius}px`);
  if (own(style,'markerSize')) put('--plot-marker-size',`${style.markerSize}px`);
  for (const key of [...Object.keys(NUMERIC_RANGES).filter(key=>key.startsWith('arrow')),...ARROW_COLORS]) {
    if (own(style,key)) put(arrowProperty(key),style[key]);
  }
  if (own(style,'borderWidth')) {
    put('border-width',`${style.borderWidth}px`);
    if (style.borderWidth > 0) put('border-style','solid');
  }
  if (own(style,'opacity')) put('opacity',style.opacity);
  if (own(style,'zIndex')) put('z-index',Math.round(style.zIndex));
  if (own(style,'fontSize')) put('font-size',`${style.fontSize}px`);
  if (own(style,'fontWeight')) put('font-weight',style.fontWeight);
  if (own(style,'letterSpacing')) put('letter-spacing',`${style.letterSpacing}px`);
  if (own(style,'lineHeight')) put('line-height',style.lineHeight);
  if (own(style,'textAlign')) put('text-align',style.textAlign);
  if (own(style,'paddingX')) {
    put('padding-left',`${style.paddingX}px`);
    put('padding-right',`${style.paddingX}px`);
  }
  if (own(style,'paddingY')) {
    put('padding-top',`${style.paddingY}px`);
    put('padding-bottom',`${style.paddingY}px`);
  }
  if (own(style,'font')) {
    const family = fontFamily(style.font,fonts);
    if (family) put('font-family',family);
  }
  for (const [key,property] of [['color','color'],['background','background'],['borderColor','border-color']]) {
    if (own(style,key)) put(property,style[key]);
  }
  if (own(style,'shadow')) put('box-shadow',SHADOWS[style.shadow]);
  if (!declarations.length) return '';
  const rules = [`${selector}{${declarations.join(';')}}`];
  if ((style.x || style.y) && target.movable) {
    rules.push(`:is(.observation-card,.chart-controls,.chart-summary,.chart-footer,.vector-controls):has(${selector}){overflow:visible!important}`);
  }
  if (own(style,'x') || own(style,'y') || own(style,'zIndex')) {
    rules.push(`${selector}[data-design-position="static"]{position:relative!important}`);
  }
  if (['x','y','rotate','width','height'].some(key => own(style,key))) {
    rules.push(`${selector}[data-design-display="inline"]:not([hidden]){display:inline-block!important}`);
  }
  return rules.join('\n');
}

export function createDesignStyler(registryArray,fontsMap = {}) {
  const registry = [];
  const stylesheet = document.createElement('style');
  stylesheet.dataset.designStyles = 'saved-layout';
  document.head.append(stylesheet);
  const tracked = new Map();
  let disposed = false;
  let scheduled = 0;
  let activeBreakpoint = null;
  let lastDesign = {};

  function setRegistry(entries) {
    if (disposed) return;
    const next = [];
    const ids = new Set();
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (!entry || typeof entry.id !== 'string' || !entry.id || ids.has(entry.id) || typeof entry.selector !== 'string') continue;
      try { document.querySelectorAll(entry.selector); } catch { continue; }
      ids.add(entry.id);
      next.push({...entry,movable:entry.movable === true,resizable:entry.resizable === true});
    }
    registry.splice(0,registry.length,...next);
    // Keep one stylesheet and restore any targets removed by undo or deletion.
    refreshTargets();
    apply(lastDesign,activeBreakpoint || 'desktop');
  }

  function remember(node) {
    if (tracked.has(node)) return;
    tracked.set(node,{
      attributes:Object.fromEntries(TRACKED_ATTRIBUTES.map(name => [name,node.getAttribute(name)])),
      hadClass:node.classList.contains('design-target')
    });
  }

  function restore(node,original) {
    for (const [name,value] of Object.entries(original.attributes)) {
      if (value === null) node.removeAttribute(name);
      else node.setAttribute(name,value);
    }
    if (!original.hadClass) node.classList.remove('design-target');
  }

  function refreshTargets() {
    if (disposed) return [];
    if (scheduled) { cancelAnimationFrame(scheduled); scheduled = 0; }
    const matches = new Map();
    for (const entry of registry) {
      for (const node of document.querySelectorAll(entry.selector)) {
        if (node.closest(EDITOR_SELECTOR) || matches.has(node)) continue;
        matches.set(node,entry);
      }
    }
    for (const [node,original] of tracked) {
      if (!matches.has(node)) { restore(node,original); tracked.delete(node); }
    }
    // Read authored positioning/display without our previous overrides feeding
    // back into the next drag, reset, breakpoint change or dynamic render.
    stylesheet.disabled = true;
    try {
      for (const [node,entry] of matches) {
        remember(node);
        if (node.dataset.designId !== entry.id) node.dataset.designId = entry.id;
        if (!node.classList.contains('design-target')) node.classList.add('design-target');
        const computed = getComputedStyle(node);
        if (computed.position === 'static') node.dataset.designPosition = 'static';
        else node.removeAttribute('data-design-position');
        if (computed.display === 'inline') node.dataset.designDisplay = 'inline';
        else node.removeAttribute('data-design-display');
      }
    } finally { stylesheet.disabled = false; }
    return [...matches.keys()];
  }

  function scheduleRefresh() {
    if (!disposed && !scheduled) scheduled = requestAnimationFrame(() => { scheduled = 0; refreshTargets(); });
  }

  function apply(design,breakpoint = 'desktop') {
    if (disposed) return;
    lastDesign = design;
    const nextBreakpoint = breakpoint === 'mobile' ? 'mobile' : 'desktop';
    if (activeBreakpoint !== nextBreakpoint) {
      refreshTargets();
      activeBreakpoint = nextBreakpoint;
    }
    const layout = plainObject(design?.[nextBreakpoint]) ? design[nextBreakpoint] : {};
    const rules = [];
    for (const target of registry) {
      const desktopStyle = cleanStyle(design?.desktop?.[target.id],target);
      const sharedAppearance = nextBreakpoint === 'mobile' ? Object.fromEntries(Object.entries(desktopStyle).filter(([key]) => !['x','y','width','height','rotate','zIndex','fontSize','letterSpacing','lineHeight','paddingX','paddingY'].includes(key))) : {};
      const style = {...sharedAppearance,...cleanStyle(own(layout,target.id) ? layout[target.id] : null,target)};
      const rule = styleRules(target,style,fontsMap);
      if (rule) rules.push(rule);
    }
    const css = rules.join('\n');
    if (stylesheet.textContent !== css) stylesheet.textContent = css;
  }

  const observer = new MutationObserver(records => {
    if (records.some(record => !record.target.closest?.(EDITOR_SELECTOR))) scheduleRefresh();
  });
  setRegistry(registryArray);
  if (document.body) observer.observe(document.body,{
    subtree:true,childList:true,attributes:true,attributeFilter:['class','id','data-edit-key','hidden']
  });
  window.addEventListener('resize',scheduleRefresh);

  function destroy() {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    window.removeEventListener('resize',scheduleRefresh);
    if (scheduled) cancelAnimationFrame(scheduled);
    scheduled = 0;
    stylesheet.remove();
    for (const [node,original] of tracked) restore(node,original);
    tracked.clear();
  }

  return {apply,refreshTargets,setRegistry,destroy};
}
