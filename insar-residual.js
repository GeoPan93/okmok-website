// Residuals are numerical exports, never differences between rendered colours.
let manifestRequest;
export async function loadResidualManifest() {
  if (!manifestRequest) manifestRequest = fetch('data/insar-residuals.json', {cache:'no-cache'})
    .then(response => { if (!response.ok) throw new Error('Residual data unavailable'); return response.json(); })
    .catch(error => { manifestRequest = null; throw error; });
  return manifestRequest;
}

const sameNumber = (a,b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a-b) <= 1e-7;
export function residualForAcquisition(manifest, epoch, model, identity) {
  if (!model || !identity?.runId || !identity?.stateSha256 || manifest?.operation !== 'obs-model' ||
      manifest.modelRunId !== identity.runId || manifest.modelStateSha256 !== identity.stateSha256) return null;
  const record = manifest.epochs?.find(item => item.acquisitionId === epoch.id);
  if (!record || record.operation !== 'obs-model' || record.units !== 'mm' ||
      record.date !== epoch.date || String(record.track) !== String(epoch.track) ||
      record.modelAsset !== (model.asset || model.imageUrl) ||
      record.observationAsset !== (epoch.asset || epoch.imageUrl) ||
      record.referenceDate !== epoch.referenceDate || record.referenceDate !== model.referenceDate ||
      record.width !== epoch.width || record.height !== epoch.height ||
      record.width !== model.width || record.height !== model.height ||
      record.validPixelCount !== model.validPixelCount ||
      !sameNumber(record.rmseMm,model.rmseMm) || !record.asset) return null;
  for (const key of ['west','south','east','north']) {
    if (!sameNumber(record.bounds?.[key],model.bounds?.[key])) return null;
  }
  for (const key of ['latitude','longitude']) {
    if (!sameNumber(record.referencePoint?.[key],model.referencePoint?.[key])) return null;
  }
  const scale = record.colorScale;
  if (!scale || !Number.isFinite(scale.min) || !Number.isFinite(scale.max) ||
      scale.min >= 0 || scale.max !== -scale.min || scale.unit !== 'mm' ||
      !Number.isFinite(record.rangeMm?.min) || !Number.isFinite(record.rangeMm?.max) ||
      !Array.isArray(scale.stops) || scale.stops.length < 2) return null;
  // One physical value must have the same colour in all three panels. Values
  // outside the fixed display limits remain in the numerical residuals.
  for (const other of [epoch.colorScale,model.colorScale]) {
    if (!other || !sameNumber(scale.min,other.min) || !sameNumber(scale.max,other.max) ||
        scale.unit !== other.unit || !Array.isArray(other.stops) || other.stops.length !== scale.stops.length ||
        !scale.stops.every((stop,i)=>sameNumber(stop.at,other.stops[i].at) &&
          sameNumber(stop.value,other.stops[i].value) && typeof stop.color==='string' && typeof other.stops[i].color==='string' &&
          stop.color.toLowerCase()===other.stops[i].color.toLowerCase())) return null;
  }
  const below=record.belowScalePixelCount,above=record.aboveScalePixelCount;
  if (![below,above,record.clippedPixelCount].every(value=>Number.isInteger(value)&&value>=0) ||
      below+above !== record.clippedPixelCount || record.clippedPixelCount > record.validPixelCount ||
      (below>0) !== (record.rangeMm.min<scale.min) || (above>0) !== (record.rangeMm.max>scale.max) ||
      scale.clipping !== (record.clippedPixelCount?'saturates_to_shared_limits':'none')) return null;
  return record;
}

/** A small number of composited layers communicate subtraction explicitly.
 * All source and residual images remain unchanged. The moving reveal exposes
 * the precomputed Obs - EnKF raster; CSS colour blending is never the result.
 */
export async function animateSubtraction({stage,comparison,card,maps,target,images,residualImage,signal}) {
  if (signal.aborted || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // Batch layout reads before adding any animation elements.
  const stageRect=stage.getBoundingClientRect(), destination=target.getBoundingClientRect();
  const origins=maps.map(map=>map.getBoundingClientRect());
  if (!destination.width || origins.some(rect=>!rect.width)) return;
  const backgrounds=maps.map(map=>getComputedStyle(map).backgroundColor);
  const targetBackground=getComputedStyle(target).backgroundColor;
  const height=Math.max(comparison.offsetHeight,card.offsetHeight);
  const left=destination.left-stageRect.left, top=destination.top-stageRect.top;
  const duration=1320, sweepDelay=540, sweepDuration=640;
  const layer=document.createElement('div');
  layer.className='insar-subtraction-layer';layer.setAttribute('aria-hidden','true');
  const animations=[], planes=[];
  const imageCopy=(image,className)=>{
    const copy=document.createElement('img');
    copy.src=image.src;copy.alt='';copy.draggable=false;copy.className=className;
    return copy;
  };
  for (let side=0;side<2;side++) {
    const plane=document.createElement('div');
    plane.className=`insar-subtract-plane${side?' is-model':''}`;
    plane.style.cssText=`left:${left}px;top:${top}px;width:${destination.width}px;height:${destination.height}px;background:${backgrounds[side]};`;
    plane.append(imageCopy(images[side],'insar-subtract-image'));
    planes.push(plane);layer.append(plane);
  }
  const reveal=document.createElement('div');reveal.className='insar-subtract-reveal';
  reveal.style.cssText=`left:${left}px;top:${top}px;width:${destination.width}px;height:${destination.height}px;`;
  const revealWindow=document.createElement('div');revealWindow.className='insar-subtract-window';
  const result=document.createElement('div');result.className='insar-subtract-result';result.style.background=targetBackground;
  result.append(imageCopy(residualImage,'insar-subtract-image'));revealWindow.append(result);reveal.append(revealWindow);
  const scan=document.createElement('span');scan.className='insar-subtract-scan';reveal.append(scan);layer.append(reveal);
  const equation=document.createElement('div');equation.className='insar-subtract-equation';
  equation.style.cssText=`left:${left}px;top:${Math.max(0,top-46)}px;width:${destination.width}px;`;
  for (const [label,kind] of [['Obs','observation'],['−','minus'],['EnKF','model'],['=','equals'],['Residual','result']]) {
    const item=document.createElement('span');item.textContent=label;item.className=`equation-${kind}`;equation.append(item);
  }
  layer.append(equation);
  stage.style.minHeight=`${height}px`;stage.classList.add('is-subtracting');stage.append(layer);
  const add=(node,frames,options)=>{
    const animation=node.animate(frames,{fill:'both',...options});animations.push(animation);return animation;
  };
  const settle='cubic-bezier(.22,.68,.24,1)', sweep='cubic-bezier(.4,0,.2,1)';
  const finish=()=>animations.forEach(animation=>animation.cancel());
  try {
    for (let side=0;side<2;side++) {
      const origin=origins[side], sx=origin.width/destination.width, sy=origin.height/destination.height;
      const dx=origin.left+origin.width/2-(destination.left+destination.width/2);
      const dy=origin.top+origin.height/2-(destination.top+destination.height/2);
      const start=`translate3d(${dx}px,${dy}px,0) scale(${sx},${sy})`;
      const aligned='translate3d(0,0,0) scale(1,1)';
      const removed=side?'translate3d(22px,-12px,0) scale(1,1)':aligned;
      add(planes[side],[
        {transform:start,opacity:1,offset:0,easing:settle},
        {transform:aligned,opacity:side ? .42 : 1,offset:.36},
        {transform:aligned,opacity:side ? .42 : 1,offset:.43,easing:sweep},
        {transform:removed,opacity:0,offset:.9},
        {transform:removed,opacity:0,offset:1},
      ],{duration});
    }
    // Inverse translations expose fixed geographical pixels without repainting
    // a changing clip path or building hundreds of independent texture layers.
    add(revealWindow,[{transform:'translate3d(-100%,0,0)'},{transform:'translate3d(0,0,0)'}],{duration:sweepDuration,delay:sweepDelay,easing:sweep});
    add(result,[{transform:'translate3d(100%,0,0)'},{transform:'translate3d(0,0,0)'}],{duration:sweepDuration,delay:sweepDelay,easing:sweep});
    add(scan,[{transform:'translate3d(0,0,0)'},{transform:`translate3d(${destination.width}px,0,0)`}],{duration:sweepDuration,delay:sweepDelay,easing:sweep});
    add(scan,[{opacity:0},{opacity:.8,offset:.12},{opacity:.8,offset:.86},{opacity:0}],{duration:sweepDuration,delay:sweepDelay});
    add(equation,[{opacity:0},{opacity:1}],{duration:180,delay:80});
    add(equation.lastElementChild,[{opacity:.15},{opacity:1}],{duration:440,delay:sweepDelay});
    add(comparison,[{opacity:1},{opacity:0}],{duration:220});
    add(card,[{opacity:0},{opacity:1}],{duration:340,delay:260});
    signal.addEventListener('abort',finish,{once:true});
    window.addEventListener('resize',finish,{once:true});
    await Promise.allSettled(animations.map(animation=>animation.finished));
  } finally {
    signal.removeEventListener('abort',finish);window.removeEventListener('resize',finish);
    finish();layer.remove();stage.classList.remove('is-subtracting');stage.style.minHeight='';
  }
}
