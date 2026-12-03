import { createFailureSummary } from './failure-snapshots.js';
/** Acquisition-level radar map. All values and coverage come from exported source data. */
import {loadResidualManifest,residualForAcquisition,animateSubtraction} from './insar-residual.js';
const dateLabel = value => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.valueOf()) ? String(value || 'Date unavailable') : parsed.toLocaleDateString('en-GB', {day:'numeric',month:'long',year:'numeric',timeZone:'UTC'});
};
const numberLabel = value => Number.isFinite(Number(value)) ? Number(value).toLocaleString('en-GB', {maximumFractionDigits:1}) : '—';
const coordinateLabel = (value, latitude = false) => `${Math.abs(value).toFixed(3)}° ${latitude ? (value >= 0 ? 'N' : 'S') : (value >= 0 ? 'E' : 'W')}`;
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function editableLabel(key,text,className = '') {
  const node = element('span',className,text);
  node.dataset.editKey = key;
  return node;
}
function normalBounds(value) {
  if (!value) return null;
  const bounds = {west:Number(value.west ?? value[0]), south:Number(value.south ?? value[1]), east:Number(value.east ?? value[2]), north:Number(value.north ?? value[3])};
  return Object.values(bounds).every(Number.isFinite) && bounds.east > bounds.west && bounds.north > bounds.south ? bounds : null;
}
function getScale(epoch, manifest) {
  return epoch.colorScale || manifest?.colorScale || manifest?.display?.colorScale || null;
}
function scaleStops(scale) {
  const stops = scale?.stops || scale?.colors;
  if (!Array.isArray(stops) || !stops.length) return [];
  return stops.map((stop, index) => typeof stop === 'string' ? {at:index / Math.max(1,stops.length-1),color:stop} : {at:Number(stop.at ?? stop.position ?? (Number.isFinite(Number(stop.value)) && scale.max > scale.min ? (Number(stop.value)-Number(scale.min))/(Number(scale.max)-Number(scale.min)) : index / Math.max(1,stops.length-1))),color:stop.color});
}
function referenceRows(epoch, manifest) {
  const reference = manifest?.reference || manifest?.referenceFrame || {};
  const track = manifest?.tracks?.find(item => String(item.id) === String(epoch.track));
  const description = value => typeof value === 'object' ? value?.description : value;
  const rows = [];
  const add = (label,value) => {if (value) rows.push([label,String(value)]);};
  add('Acquisition', epoch.date);
  add('Track', epoch.track);
  add('Temporal reference', epoch.referenceDate ? `Cumulative displacement relative to ${epoch.referenceDate}.` : (reference.temporal || reference.temporalReference || manifest?.temporalReference));
  const point = track?.referencePoint;
  const pointNote = point && Number.isFinite(Number(point.latitude)) && Number.isFinite(Number(point.longitude)) ? `Source reference location: ${coordinateLabel(Number(point.latitude),true)}, ${coordinateLabel(Number(point.longitude))}. No GNSS reference-frame alignment is applied.` : null;
  add('Spatial reference', [description(reference.spatial || reference.spatialReference || manifest?.spatialReference || track?.spatialReference),pointNote].filter(Boolean).join(' '));
  add('Sign convention', description(reference.signConvention || manifest?.signConvention));
  add('Units', description(reference.unitStatus || manifest?.unitStatus) || epoch.units || manifest?.units);
  add('Map display', [track?.display?.description || manifest?.display?.description || manifest?.processing?.display || manifest?.samplingDescription || track?.samplingDescription,track?.display?.supportMask || manifest?.display?.supportMask].filter(Boolean).join(' '));
  add('Source', epoch.sourceFile || epoch.source?.file || epoch.source?.filename);
  return rows;
}
function loadImage(url,signal) {
  return new Promise((resolve,reject) => {
    const image = new Image();
    const clean = () => { image.onload = null; image.onerror = null; signal?.removeEventListener('abort',cancel); };
    const cancel = () => { clean(); image.removeAttribute('src'); reject(new DOMException('Superseded acquisition','AbortError')); };
    image.onload = () => { clean(); resolve(image); };
    image.onerror = () => { clean(); reject(new Error('The acquisition map could not be loaded.')); };
    if (signal?.aborted) { cancel(); return; }
    signal?.addEventListener('abort',cancel,{once:true});
    image.src = url;
  });
}

function numericMatch(a,b,tolerance = 1e-7) {
  return Number.isFinite(Number(a)) && Number.isFinite(Number(b)) && Math.abs(Number(a)-Number(b)) <= tolerance;
}
function modelCompatibility(model,epoch,bounds,scale) {
  if (!model) return {ready:false,message:'No EnKF result for this acquisition'};
  const acquisitionId = model.acquisitionId || model.epochId;
  const identityMatches = acquisitionId ? acquisitionId === epoch.id : model.date === epoch.date && String(model.track) === String(epoch.track);
  if (!identityMatches) return {ready:false,message:'No EnKF result for this acquisition'};
  const modelBounds = normalBounds(model.bounds);
  if (!bounds || !modelBounds || !Object.keys(bounds).every(key => numericMatch(bounds[key],modelBounds[key]))) {
    return {ready:false,message:'EnKF result has a different map extent',detail:'A result on the same geographic grid is needed for this comparison.'};
  }
  if (!['width','height'].every(key => Number.isInteger(Number(epoch[key])) && Number(epoch[key]) > 0 && Number(epoch[key]) === Number(model[key]))) {
    return {ready:false,message:'EnKF result has a different raster grid',detail:'The observation and model images must have the same pixel dimensions.'};
  }
  const modelScale = model.colorScale;
  const sameLimits = scale && modelScale && numericMatch(scale.min,modelScale.min) && numericMatch(scale.max,modelScale.max);
  const sameUnits = (scale?.unit || scale?.units || epoch.units) === (modelScale?.unit || modelScale?.units || model.units);
  const observedStops = scaleStops(scale), modelStops = scaleStops(modelScale);
  const samePalette = observedStops.length > 0 && observedStops.length === modelStops.length && observedStops.every((stop,index) => numericMatch(stop.at,modelStops[index].at) && String(stop.color).toLowerCase() === String(modelStops[index].color).toLowerCase());
  if (!sameLimits || !sameUnits || !samePalette) {
    return {ready:false,message:'EnKF result uses a different colour scale',detail:'The model image must use the observation limits, units and colours.'};
  }
  if (epoch.referenceDate && model.referenceDate !== epoch.referenceDate) {
    return {ready:false,message:'EnKF reference date does not match',detail:'The observation and model references must be aligned before comparison.'};
  }
  if (epoch.referencePoint && !['latitude','longitude'].every(key => numericMatch(epoch.referencePoint[key],model.referencePoint?.[key]))) {
    return {ready:false,message:'EnKF spatial reference does not match',detail:'The observation and model must use the same geographic reference point.'};
  }
  const asset = model.asset || model.image || model.imageUrl || model.mapUrl;
  if (!asset) return {ready:false,message:'No EnKF image for this acquisition'};
  return {ready:true,asset};
}
function readableNote(value) {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(readableNote).filter(Boolean).join(' ');
  if (value && typeof value === 'object') return readableNote(value.description || value.note || value.label || value.file || value.path);
  return '';
}
function referencePixelLabel(pixel) {
  if (typeof pixel === 'string') return pixel;
  if (!pixel || typeof pixel !== 'object') return '';
  const row = pixel.row ?? pixel.sourceRow ?? pixel.y;
  const column = pixel.column ?? pixel.sourceColumn ?? pixel.col ?? pixel.x;
  if (Number.isFinite(Number(row)) && Number.isFinite(Number(column))) return `Source row ${row}, column ${column}.`;
  return readableNote(pixel);
}
function mapAspect(map,bounds) {
  if (!bounds) return;
  const latitude = (bounds.north+bounds.south)/2;
  const kmWidth = (bounds.east-bounds.west)*111.32*Math.cos(latitude*Math.PI/180);
  const kmHeight = (bounds.north-bounds.south)*111.32;
  map.style.aspectRatio = `${kmWidth} / ${kmHeight}`;
  return {kmWidth,kmHeight};
}
function addMapContext(map,bounds,station,{model = false} = {}) {
  const {kmWidth} = mapAspect(map,bounds);
  const north = element('span','insar-north','↑ N');
  north.setAttribute('aria-hidden','true');
  map.append(north);
  const distanceTarget = kmWidth*.23;
  const distanceMagnitude = 10**Math.floor(Math.log10(distanceTarget));
  const spanKm = [1,2,5].filter(value => value*distanceMagnitude <= distanceTarget).pop()*distanceMagnitude;
  const scaleBar = element('span','insar-distance',`${spanKm} km`);
  scaleBar.style.width = `${spanKm/kmWidth*100}%`;
  map.append(scaleBar);
  if (!station) return false;
  const longitude = Number(station.longitude),latitude = Number(station.latitude);
  const x = (longitude-bounds.west)/(bounds.east-bounds.west);
  const y = (bounds.north-latitude)/(bounds.north-bounds.south);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x<0 || x>1 || y<0 || y>1) return false;
  const pin = element('span',model?'insar-model-station':'insar-station-pin');
  pin.style.left = `${x*100}%`;pin.style.top = `${y*100}%`;
  if (x>.75) pin.classList.add('label-left');
  pin.append(element('i',''),element('strong','',station.id));
  pin.setAttribute('aria-label',`GNSS station ${station.id}, ${coordinateLabel(latitude,true)}, ${coordinateLabel(longitude)}.`);
  map.append(pin);
  return true;
}
function appendCoordinates(card,bounds) {
  if (!bounds) return;
  const corners = element('div','insar-map-coordinates');
  corners.append(element('span','',coordinateLabel(bounds.west)),element('span','',coordinateLabel(bounds.east)));
  card.append(corners);
}
function colorLegend(scale,units,{saturating=false}={}) {
  if (!scale || !Number.isFinite(Number(scale.min)) || !Number.isFinite(Number(scale.max))) return null;
  const legend = element('div','insar-color-legend');
  const gradient = element('div','insar-color-gradient');
  const stops = scaleStops(scale);
  if (stops.length) gradient.style.background = `linear-gradient(90deg,${stops.map(stop=>`${stop.color} ${stop.at*100}%`).join(',')})`;
  else gradient.hidden = true;
  const labels = element('div','insar-color-labels');
  labels.append(element('span','',`${saturating?'≤ ':''}${numberLabel(scale.min)}`),element('span','',`${scale.min===-scale.max?'0 ':''}${scale.unit || scale.units || units || ''}`),element('span','',`${saturating?'≥ ':''}${numberLabel(scale.max)}`));
  legend.append(gradient,labels);
  return legend;
}

export function createInsarViewer(container, {getStations = () => [], onSelectAcquisition = null} = {}) {
  let revision = 0;
  let controller = null;
  container.classList.add('insar-detail');

  function clear() {
    revision++;
    controller?.abort();
    controller = null;
    container.replaceChildren();
    container.removeAttribute('aria-busy');
  }

  async function show(epoch, {station, manifest = {}, model = null, modelIdentity = null, modelUnavailableReason = ''} = {}) {
    const token = ++revision;
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    container.replaceChildren();
    container.setAttribute('aria-busy','true');
    const shell = element('div','insar-detail-shell');
    const heading = element('div','insar-detail-heading');
    const label = editableLabel('insarAcquisitionLabel','SATELLITE ACQUISITION','small-label');
    const title = element('h2','',dateLabel(epoch.date));
    const subtitle = element('p','insar-detail-subtitle',`${station?.id || 'Okmok'} timeline · Regional radar observation`);
    const track = element('span','insar-track-badge',`Track ${epoch.track}`);
    heading.append(label,title,subtitle,track);
    shell.append(heading);
    if (onSelectAcquisition && manifest.epochs?.length) {
      const navigation=element('div','insar-acquisition-controls');
      navigation.setAttribute('role','group');navigation.setAttribute('aria-label','InSAR track and acquisition');
      const trackLabel=element('label','insar-acquisition-field','Track');
      const trackSelect=element('select');trackSelect.id='insar-track-select';trackSelect.setAttribute('aria-label','InSAR track');
      const tracks=[...new Set(manifest.epochs.map(item=>String(item.track)))].sort((a,b)=>Number(a)-Number(b));
      for(const id of tracks)trackSelect.add(new Option(`Track ${id}`,id));
      trackSelect.value=String(epoch.track);trackLabel.append(trackSelect);
      const dates=manifest.epochs.filter(item=>String(item.track)===String(epoch.track)).slice().sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
      const activeIndex=dates.findIndex(item=>item.id===epoch.id);
      const dateLabelField=element('label','insar-acquisition-field','Date');
      const dateSelect=element('select');dateSelect.id='insar-acquisition-select';dateSelect.setAttribute('aria-label','InSAR acquisition date');
      for(const item of dates)dateSelect.add(new Option(dateLabel(item.date),item.id));
      dateSelect.value=epoch.id;dateLabelField.append(dateSelect);
      const previous=element('button','insar-acquisition-step','‹'),next=element('button','insar-acquisition-step','›');
      previous.type=next.type='button';previous.id='insar-previous-acquisition';next.id='insar-next-acquisition';
      previous.setAttribute('aria-label','Previous acquisition');next.setAttribute('aria-label','Next acquisition');
      previous.disabled=activeIndex<=0;next.disabled=activeIndex<0||activeIndex===dates.length-1;
      const navigate=(target,focusId)=>{
        if(!target)return;
        Promise.resolve(onSelectAcquisition(target)).then(()=>container.querySelector(`#${focusId}`)?.focus({preventScroll:true}));
      };
      trackSelect.addEventListener('change',()=>{
        const choices=manifest.epochs.filter(item=>String(item.track)===trackSelect.value).slice().sort((a,b)=>a.date.localeCompare(b.date));
        const time=Date.parse(epoch.date);
        const closest=choices.reduce((best,item)=>Math.abs(Date.parse(item.date)-time)<Math.abs(Date.parse(best.date)-time)?item:best);
        navigate(closest,'insar-track-select');
      });
      dateSelect.addEventListener('change',()=>navigate(dates.find(item=>item.id===dateSelect.value),'insar-acquisition-select'));
      previous.addEventListener('click',()=>navigate(dates[activeIndex-1],'insar-previous-acquisition'));
      next.addEventListener('click',()=>navigate(dates[activeIndex+1],'insar-next-acquisition'));
      navigation.append(trackLabel,dateLabelField,previous,next);shell.append(navigation);
    }
    const failureSummary = element('section','insar-failure-summary');
    failureSummary.setAttribute('aria-label','Dated tensile failure extent');
    shell.append(failureSummary);
    createFailureSummary(failureSummary,epoch,signal);

    const bounds = normalBounds(epoch.bounds || manifest.bounds);
    const scale = getScale(epoch,manifest);
    const stations = getStations() || [];
    const selectedStation = station || stations.find(item => item.id === epoch.station);
    const matchingModel = modelCompatibility(model,epoch,bounds,scale);
    if (!model && modelUnavailableReason) matchingModel.detail = modelUnavailableReason;
    // One shared legend prevents independent panel limits suggesting false agreement.
    const shared = element('div','insar-comparison-key');
    const summary = element('div','insar-map-summary');
    const summaryHeading = element('strong','');
    summaryHeading.append(editableLabel('insarDisplacementHeading','Line-of-sight displacement'));
    summary.append(summaryHeading);
    const basis = epoch.referenceDate ? `Cumulative · relative to ${dateLabel(epoch.referenceDate)}` : 'Cumulative radar observation';
    summary.append(element('span','',basis));
    shared.append(summary);
    const legend = colorLegend(scale,manifest.units,{saturating:matchingModel.ready});
    if (legend) shared.append(legend);
    shell.append(shared);

    const controls = element('div','insar-view-controls');
    const residualButton = element('button','insar-residual-button');
    residualButton.type='button';residualButton.disabled=true;
    residualButton.setAttribute('aria-pressed','false');
    residualButton.setAttribute('aria-controls','insar-comparison-stage');
    residualButton.title=matchingModel.ready?'Preparing residual…':'A matching EnKF result is required';
    residualButton.append(editableLabel('insarResidualButtonLabel','Residual'));
    const residualMessage = element('span','insar-residual-message');
    residualMessage.setAttribute('role','status');residualMessage.hidden=true;
    controls.append(residualMessage,residualButton);shell.append(controls);

    const stage = element('div','insar-comparison-stage');stage.id='insar-comparison-stage';
    const comparison = element('div','insar-comparison');
    comparison.setAttribute('aria-label','Observed and EnKF displacement maps');
    const makePanel = isModel => {
      // Keep each panel surface independent so its background can be edited.
      const card = element('div',isModel?'insar-model-card':'insar-map-card insar-observation-card');
      const panelHeading = element('div','insar-panel-heading');
      panelHeading.append(editableLabel(isModel?'insarEnkfLabel':'insarObsLabel',isModel?'EnKF':'obs','insar-panel-label'));
      const map = element('div',isModel?'insar-model-map':'insar-map');
      mapAspect(map,bounds);
      const status = element('div',isModel?'insar-model-status':'insar-map-status',isModel&& !matchingModel.ready?'':'Loading acquisition…');
      status.setAttribute('role','status');
      map.append(status);
      card.append(panelHeading,map);
      appendCoordinates(card,bounds);
      comparison.append(card);
      return {card,map,status};
    };
    const observation = makePanel(false), estimate = makePanel(true);
    stage.append(comparison);shell.append(stage);
    const coverage = element('p','insar-coverage-note','');
    coverage.setAttribute('role','status');
    shell.append(coverage);
    if (matchingModel.ready && Number.isFinite(model?.rmseMm)) {
      const clipped = Number(model.clippedPixelCount) || 0;
      shell.append(element('p','insar-coverage-note insar-model-fit-note',`GNSS-only historical projection · Model–obs RMSE: ${model.rmseMm.toFixed(1)} mm.${clipped ? ` ${clipped.toLocaleString('en-US')} pixels exceed the shared colour limits.` : ''}`));
    }
    const notes = element('details','insar-source-notes');
    const notesHeading = element('summary','');
    notesHeading.append(editableLabel('insarReferenceHeading','Reference & source'));
    notes.append(notesHeading);
    const noteList = element('dl','');
    for (const [name,value] of referenceRows(epoch,manifest)) noteList.append(element('dt','',name),element('dd','',value));
    if (model && matchingModel.ready) {
      const modelSource = model.sourceFile || model.source?.file || model.source?.filename;
      if (modelSource) noteList.append(element('dt','','EnKF source'),element('dd','',modelSource));
      const notebook = readableNote(model.notebook || model.source?.notebook);
      if (notebook) noteList.append(element('dt','','EnKF notebook'),element('dd','',notebook));
      const modelNote = readableNote(model.note);
      if (modelNote) noteList.append(element('dt','','EnKF estimate'),element('dd','',modelNote));
      const modelQualification = readableNote(model.qualification);
      if (modelQualification && modelQualification !== modelNote) noteList.append(element('dt','','EnKF qualification'),element('dd','',modelQualification));
      if (model.referenceDate) noteList.append(element('dt','','EnKF reference'),element('dd','',`Temporal reference: ${model.referenceDate}.`));
      const pixel = referencePixelLabel(model.referencePixel);
      if (pixel) noteList.append(element('dt','','Reference pixel'),element('dd','',pixel));
      const point = model.referencePoint;
      if (point && Number.isFinite(Number(point.latitude)) && Number.isFinite(Number(point.longitude))) noteList.append(element('dt','','Model reference'),element('dd','',`${coordinateLabel(Number(point.latitude),true)}, ${coordinateLabel(Number(point.longitude))}.`));
    }
    notes.append(noteList);
    const qualification = manifest.displayQualification || manifest.reference?.displayQualification || (manifest.signConvention?.status === 'unverified'?'Source sign is retained; the toward / away convention has not been verified.':null);
    if (qualification) shell.append(element('p','insar-reference-caution',qualification));
    shell.append(notes);
    container.append(shell);

    if (!matchingModel.ready) {
      estimate.card.classList.add('is-unavailable');
      estimate.status.append(element('span','insar-empty-mark','—'),element('strong','',matchingModel.message));
      estimate.status.append(element('span','insar-empty-detail',matchingModel.detail || `${dateLabel(epoch.date)} · Track ${epoch.track}`));
    }
    const retry = status => {
      const button = element('button','insar-retry','Try again');button.type='button';
      button.addEventListener('click',()=>show(epoch,{station,manifest,model,modelIdentity,modelUnavailableReason}));status.append(button);
    };
    const renderObservation = async () => {
      try {
        const asset = epoch.asset || epoch.image || epoch.imageUrl || epoch.mapUrl;
        if (!asset) throw new Error('No map asset is available for this acquisition.');
        if (!bounds) throw new Error('Geographic bounds are missing for this acquisition.');
        const image = await loadImage(asset,signal);
        if (token !== revision) return;
        observation.status.remove();
        image.className='insar-raster';image.alt='';image.draggable=false;
        observation.map.setAttribute('role','img');
        observation.map.setAttribute('aria-label',`Observed InSAR line-of-sight displacement on ${dateLabel(epoch.date)}, track ${epoch.track}.`);
        observation.map.append(image);
        observation.image=image;
        const covered = addMapContext(observation.map,bounds,selectedStation);
        coverage.textContent = selectedStation ? covered ? `${selectedStation.id} marks the GNSS location. Radar displacements retain their own reference.` : `${selectedStation.id} is outside this acquisition’s mapped area. This is a regional observation from the station timeline.` : 'Regional radar observation with its original source reference.';
      } catch(error) {
        if (token !== revision || error.name==='AbortError') return;
        observation.status.textContent=error.message || 'This acquisition could not be displayed.';
        observation.status.classList.add('is-error');observation.status.setAttribute('role','alert');retry(observation.status);
        coverage.textContent='The GNSS record remains available. Return to the timeline to select another acquisition.';
      }
    };
    const renderModel = async () => {
      if (!matchingModel.ready) return;
      try {
        const image = await loadImage(matchingModel.asset,signal);
        if (token !== revision) return;
        estimate.status.remove();
        image.className='insar-model-raster';image.alt='';image.draggable=false;
        estimate.map.setAttribute('role','img');
        estimate.map.setAttribute('aria-label',`EnKF line-of-sight displacement estimate on ${dateLabel(epoch.date)}, track ${epoch.track}; same map extent and colour scale as the observation.`);
        estimate.map.append(image);
        estimate.image=image;
        addMapContext(estimate.map,bounds,selectedStation,{model:true});
      } catch(error) {
        if (token !== revision || error.name==='AbortError') return;
        estimate.status.textContent='The EnKF image could not be loaded.';
        estimate.status.classList.add('is-error');estimate.status.setAttribute('role','alert');retry(estimate.status);
      }
    };
    await Promise.all([renderObservation(),renderModel()]);
    if (token!==revision) return;
    container.setAttribute('aria-busy','false');
    if (!matchingModel.ready || !observation.image || !estimate.image) return;
    let residual;
    try { residual=residualForAcquisition(await loadResidualManifest(),epoch,model,modelIdentity); }
    catch { /* The original comparison remains usable if residual data is unavailable. */ }
    if (token!==revision) return;
    if (!residual) {residualButton.title='No matching residual for this acquisition';return;}
    noteList.append(element('dt','','Shared colour scale'),element('dd','',`Obs, EnKF and Residual use the same fixed ${numberLabel(scale.min)} to ${numberLabel(scale.max)} mm scale across all model dates. Values outside these limits use the end colours; numerical values are unchanged.`));
    if(residual.clippedPixelCount)noteList.append(element('dt','','Residual colour saturation'),element('dd','',`${residual.clippedPixelCount.toLocaleString('en-GB')} pixels lie outside the display limits. Actual residual range: ${numberLabel(residual.rangeMm.min)} to ${numberLabel(residual.rangeMm.max)} mm.`));
    residualButton.disabled=false;residualButton.title='Show Obs − EnKF';
    const card=element('div','insar-residual-card');card.hidden=true;
    const header=element('div','insar-panel-heading');
    header.append(editableLabel('insarResidualTitle','Residual','insar-panel-label'),editableLabel('insarResidualFormula','Obs − EnKF','insar-residual-formula'));
    const map=element('div','insar-residual-map');mapAspect(map,bounds);
    map.setAttribute('role','img');map.setAttribute('aria-label',`Observed minus EnKF line-of-sight residual on ${dateLabel(epoch.date)}, track ${epoch.track}, in millimetres.`);
    card.append(header,map);appendCoordinates(card,bounds);stage.append(card);
    let image=null,mode='compare';stage.dataset.mode=mode;
    residualButton.addEventListener('click',async()=>{
      if (signal.aborted || mode==='loading' || mode==='animating') return;
      if (mode==='residual') {
        card.hidden=true;comparison.hidden=false;stage.classList.remove('is-residual');
        summary.hidden=false;
        residualButton.setAttribute('aria-pressed','false');residualButton.title='Show Obs − EnKF';
        mode='compare';stage.dataset.mode=mode;return;
      }
      mode='loading';stage.dataset.mode=mode;residualButton.disabled=true;residualButton.setAttribute('aria-busy','true');
      residualMessage.hidden=true;
      try {
        if (!image) {
          image=await loadImage(residual.asset,signal);
          await image.decode?.();
          if (signal.aborted) return;
          image.className='insar-residual-raster';image.alt='';image.draggable=false;
          map.append(image);addMapContext(map,bounds,selectedStation,{model:true});
        }
        controls.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
        card.hidden=false;mode='animating';stage.dataset.mode=mode;
        await animateSubtraction({stage,comparison,card,maps:[observation.map,estimate.map],target:map,images:[observation.image,estimate.image],residualImage:image,signal});
        if (signal.aborted) return;
        comparison.hidden=true;stage.classList.add('is-residual');
        // Keep the very same colour bar in place throughout subtraction.
        summary.hidden=true;
        residualButton.setAttribute('aria-pressed','true');residualButton.title='Return to obs / EnKF';
        mode='residual';stage.dataset.mode=mode;
      } catch (error) {
        if (signal.aborted) return;
        card.hidden=true;mode='compare';stage.dataset.mode=mode;
        residualMessage.textContent='Residual image unavailable. Please try again.';residualMessage.hidden=false;
      } finally {
        if (!signal.aborted) {residualButton.disabled=false;residualButton.removeAttribute('aria-busy');}
      }
    });
  }
  return {show,clear};
}
