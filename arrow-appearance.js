/** Presentation only: one shared length scale, independently styled glass plates. */
export const ARROW_DEFAULTS = Object.freeze({
  scale:1,
  horizontal:{width:1,thickness:1,opacity:.64,flowSpeed:.65,flowStrength:.7,iridescence:.55,colorStart:[69/255,167/255,151/255],colorMid:[148/255,207/255,223/255],colorEnd:[159/255,148/255,212/255]},
  vertical:{width:1,thickness:1,opacity:.64,flowSpeed:.65,flowStrength:.7,iridescence:.55,colorStart:[85/255,148/255,195/255],colorMid:[150/255,204/255,223/255],colorEnd:[180/255,160/255,216/255]},
});
export function readArrowAppearance(root=document) {
  const style=node=>node?getComputedStyle(node):null;
  const number=(s,key,fallback,min,max)=>{const n=parseFloat(s?.getPropertyValue(key));return Number.isFinite(n)?Math.max(min,Math.min(max,n)):fallback;};
  const color=(s,key,fallback)=>{const hex=s?.getPropertyValue(key)?.trim();return /^#[\da-f]{6}$/i.test(hex||'')?[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255):[...fallback];};
  const result={scale:number(style(root.querySelector('#vector-controls')),'--arrow-scale',1,.25,3)};
  for(const [kind,selector] of [['horizontal','.vector-values > span:first-child'],['vertical','.vector-values > span:last-child']]) {
    const s=style(root.querySelector(selector)),d=ARROW_DEFAULTS[kind];
    result[kind]={};
    for(const [key,css,min,max] of [['width','width',.3,3],['thickness','thickness',.25,3],['opacity','opacity',.1,1],['flowSpeed','flow-speed',0,3],['flowStrength','flow-strength',0,1],['iridescence','iridescence',0,1]])result[kind][key]=number(s,`--arrow-${css}`,d[key],min,max);
    for(const [key,css] of [['colorStart','start'],['colorMid','mid'],['colorEnd','end']])result[kind][key]=color(s,`--arrow-color-${css}`,d[key]);
  }
  return result;
}
