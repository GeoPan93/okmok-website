const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));

export function hexToHsv(hex,previousHue=0) {
  if(!/^#[\da-f]{6}([\da-f]{2})?$/i.test(hex))throw new TypeError('Use a six- or eight-digit hex color.');
  const [r,g,b]=[1,3,5].map(index=>parseInt(hex.slice(index,index+2),16)/255);
  const max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min;
  let hue=previousHue;
  if(delta>0) {
    hue=max===r?(g-b)/delta:max===g?2+(b-r)/delta:4+(r-g)/delta;
    hue=((hue*60)%360+360)%360;
  }
  return {h:hue,s:max===0?0:delta/max,v:max};
}

export function hsvToHex({h,s,v}) {
  if(![h,s,v].every(Number.isFinite))throw new TypeError('Use finite HSV components.');
  const hue=((h%360)+360)%360,saturation=clamp(s,0,1),value=clamp(v,0,1);
  const c=value*saturation,x=c*(1-Math.abs((hue/60)%2-1)),m=value-c;
  const rgb=hue<60?[c,x,0]:hue<120?[x,c,0]:hue<180?[0,c,x]:hue<240?[0,x,c]:hue<300?[x,0,c]:[c,0,x];
  return '#'+rgb.map(channel=>Math.round((channel+m)*255).toString(16).padStart(2,'0')).join('');
}

export function createColorPicker(button,{onChange,onOpen=()=>{},onCommit=()=>{},readValue=()=>button.value}={}) {
  const picker=document.createElement('div');
  picker.className='design-color-picker';picker.id=button.id+'-panel';picker.hidden=true;
  picker.innerHTML='<div class="design-color-header"><span>Drag to choose a color</span><button type="button" class="design-color-close" aria-label="Close color picker">×</button></div><div class="design-color-plane" role="slider" tabindex="0" aria-label="Saturation and brightness" aria-valuemin="0" aria-valuemax="100"><span class="design-color-cursor"></span></div><label class="design-color-hue-label">Hue<input class="design-color-hue" type="range" min="0" max="360" step="1" aria-label="Hue"></label><div class="design-color-presets"></div>';
  button.parentElement.insertAdjacentElement('afterend',picker);
  button.setAttribute('aria-expanded','false');button.setAttribute('aria-controls',picker.id);
  const plane=picker.querySelector('.design-color-plane'),cursor=picker.querySelector('.design-color-cursor'),hue=picker.querySelector('.design-color-hue');
  let hsv={h:0,s:0,v:1},applying=false,dragId=null;
  function paint() {
    const color=hsvToHex(hsv);
    button.style.backgroundColor=color;
    plane.style.backgroundColor=hsvToHex({h:hsv.h,s:1,v:1});
    cursor.style.left=`${hsv.s*100}%`;cursor.style.top=`${(1-hsv.v)*100}%`;
    cursor.style.backgroundColor=color;
    hue.value=String(hsv.h);
    plane.setAttribute('aria-valuenow',String(Math.round(hsv.s*100)));
    plane.setAttribute('aria-valuetext',`Saturation ${Math.round(hsv.s*100)}%, brightness ${Math.round(hsv.v*100)}%`);
  }
  function sync() {
    if(!applying)hsv=hexToHsv(/^#[\da-f]{6}/i.test(button.value||'')?button.value.slice(0,7):'#ffffff',hsv.h);
    paint();
    plane.setAttribute('aria-disabled',String(button.disabled));hue.disabled=button.disabled;
    if(button.disabled)close();
  }
  function close() {
    picker.hidden=true;button.setAttribute('aria-expanded','false');
  }
  function emit() {
    if(button.disabled)return;
    const previous=readValue()||'',suffix=/^#[\da-f]{8}$/i.test(previous)?previous.slice(7):'';
    button.value=hsvToHex(hsv);paint();applying=true;
    try {onChange(button.value+suffix);} finally {applying=false;}
  }
  function pointer(event) {
    const bounds=plane.getBoundingClientRect();
    if(bounds.width<=0||bounds.height<=0)return;
    hsv.s=clamp((event.clientX-bounds.left)/bounds.width,0,1);
    hsv.v=1-clamp((event.clientY-bounds.top)/bounds.height,0,1);emit();
  }
  button.addEventListener('click',()=>{
    if(!picker.hidden){close();return;}
    onOpen();sync();picker.hidden=false;button.setAttribute('aria-expanded','true');
    const editor=button.closest('.site-editor');
    if(editor) {
      const bottom=editor.getBoundingClientRect().bottom-(editor.querySelector('.design-actions')?.getBoundingClientRect().height||0)-16;
      const overflow=picker.getBoundingClientRect().bottom-bottom;
      if(overflow>0)editor.scrollTop+=overflow;
    }
  });
  picker.querySelector('.design-color-close').addEventListener('click',()=>{close();button.focus({preventScroll:true});});
  picker.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();button.focus({preventScroll:true});}
  });
  plane.addEventListener('pointerdown',event=>{
    if(button.disabled||event.button!==0)return;
    event.preventDefault();plane.focus({preventScroll:true});dragId=event.pointerId;plane.setPointerCapture(dragId);pointer(event);
  });
  plane.addEventListener('pointermove',event=>{if(event.pointerId===dragId)pointer(event);});
  const end=event=>{
    if(event.pointerId!==dragId)return;
    if(event.type==='pointerup')pointer(event);
    dragId=null;onCommit();
  };
  for(const event of ['pointerup','pointercancel','lostpointercapture'])plane.addEventListener(event,end);
  plane.addEventListener('keydown',event=>{
    if(button.disabled||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
    event.preventDefault();event.stopPropagation();
    const delta=event.shiftKey ? .1 : .01;
    if(event.key==='ArrowLeft')hsv.s=clamp(hsv.s-delta,0,1);
    if(event.key==='ArrowRight')hsv.s=clamp(hsv.s+delta,0,1);
    if(event.key==='ArrowUp')hsv.v=clamp(hsv.v+delta,0,1);
    if(event.key==='ArrowDown')hsv.v=clamp(hsv.v-delta,0,1);
    if(event.key==='Home')hsv.s=0;
    if(event.key==='End')hsv.s=1;
    emit();onCommit();
  });
  hue.addEventListener('input',()=>{hsv.h=Number(hue.value);emit();});
  hue.addEventListener('change',onCommit);
  for(const color of ['#ffffff','#30343b','#b95358','#f1c500','#77bb41','#32a6ae','#4075ca','#a282c1']) {
    const preset=document.createElement('button');preset.type='button';preset.style.backgroundColor=color;
    preset.setAttribute('aria-label',`Choose color ${color}`);preset.title=color;
    preset.addEventListener('click',()=>{if(button.disabled)return;hsv=hexToHsv(color,hsv.h);emit();onCommit();});
    picker.querySelector('.design-color-presets').append(preset);
  }
  sync();
  return {sync,close,element:picker};
}
