import { initTerrain } from './terrain.js?v=14713a27517b';
import { networkObservationDates, networkCumulativeDisplacements, displacementForDate, intervalDisplacementReference, VECTOR_START_DATE } from './station-displacement.js';
import { createInsarViewer } from './insar-viewer.js';
import { modelSeries, modelStation, modelAcquisition, modelResidualStats, insarModelIdentity } from './model-series.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const state = { observations: null, terrain: null, station: null, component: 'up', range: 'all', uncertainty: false, enkf: false, models: null, modelStatus: 'loading', viewer: null, pins: true, chart: null, panel: null, insar: null, insarStatus: 'loading', networkOverview: false, detail: null, terrainInteractive: true };
const vectorState = { key:null, stationId:null, range:null, date:null, rowIndex:null, dates:[], vector:null, rowChoices:new Map() };
const components = { east: { index: 1, sigma: 4, label: 'East' }, north: { index: 2, sigma: 5, label: 'North' }, up: { index: 3, sigma: 6, label: 'Vertical' } };
const date = value => new Date(`${value}T00:00:00Z`);
const displayDate = value => date(value).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const coordinates = station => `${Math.abs(station.latitude).toFixed(4)}° ${station.latitude >= 0 ? 'N' : 'S'} · ${Math.abs(station.longitude).toFixed(4)}° ${station.longitude >= 0 ? 'E' : 'W'}`;
const extentLabel = terrain => `${terrain.extentMeters.width / 1000} × ${terrain.extentMeters.height / 1000} km`;
const displayMonth = value => date(value).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const number = value => new Intl.NumberFormat('en-US').format(value);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
async function readJSON(url) { const response = await fetch(url, { cache: 'no-cache' }); if (!response.ok) throw new Error(`${url}: ${response.status}`); return response.json(); }
let toastTimer;
function toast(message) { $('#toast').textContent = message; $('#toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 3500); }

function stationEpochs() {
  if (!state.station || !state.insar) return [];
  return state.insar.epochs.filter(epoch => epoch.date >= state.station.startDate && epoch.date <= state.station.endDate);
}
function observationWindow() {
  if (!state.station) return [0, 1];
  let start = date(state.station.startDate).getTime(), end = date(state.station.endDate).getTime();
  if (state.range === 'insar') {
    const epochs = stationEpochs();
    if (epochs.length) { start = date(epochs[0].date).getTime(); end = date(epochs.at(-1).date).getTime(); }
  } else if (state.range.startsWith('year:')) {
    const year = state.range.slice(5); start = date(`${year}-01-01`).getTime(); end = date(`${year}-12-31`).getTime();
  } else if (state.range !== 'all') {
    const cutoff = new Date(end); cutoff.setUTCFullYear(cutoff.getUTCFullYear() - Number(state.range)); start = Math.max(start, cutoff.getTime());
  }
  return [start, end];
}
function getRows() {
  if (!state.station) return [];
  const [start, end] = observationWindow();
  return state.station.rows.filter(row => { const t = date(row[0]).getTime(); return t >= start && t <= end && Number.isFinite(row[components[state.component].index]); });
}
function updateDisplacementVectors({animate=true}={}) {
  if(!state.station)return;
  const key=`${state.station.id}:${state.range}`;
  const window=observationWindow();
  const stations=state.observations?.stations || [state.station];
  vectorState.dates=networkObservationDates(stations,window);
  const withinWindow=value=>value&&date(value).getTime()>=window[0]&&date(value).getTime()<=window[1];
  const stationChanged=vectorState.stationId!==state.station.id;
  const rangeChanged=vectorState.range!==state.range;
  if(vectorState.key===null||rangeChanged||(stationChanged&&!withinWindow(vectorState.date))) {
    vectorState.date=vectorState.dates.at(-1)||null;
  }
  vectorState.key=key;vectorState.stationId=state.station.id;vectorState.range=state.range;
  const selected=vectorState.date;
  const inside=withinWindow(selected);
  // Choices belong to a station and date; never reuse another station's row index.
  vectorState.rowIndex=vectorState.rowChoices.get(`${state.station.id}:${selected}`)??null;
  const exactVector=inside?displacementForDate(state.station,selected,vectorState.rowIndex):displacementForDate(null,selected);
  vectorState.exactVector=exactVector;
  const network=inside?networkCumulativeDisplacements(stations,selected,vectorState.rowChoices,window):[];
  const vector=network.find(item=>item.stationId===state.station.id)||displacementForDate(null,selected);
  vectorState.vector=vector;
  const dateInput=$('#vector-date'),scrubber=$('#vector-scrubber');
  const arrowReference=intervalDisplacementReference(state.station,window,vectorState.rowChoices);
  const earliest=Math.max(window[0],date(VECTOR_START_DATE).getTime());
  dateInput.min=new Date(Math.min(earliest,window[1])).toISOString().slice(0,10);dateInput.max=new Date(window[1]).toISOString().slice(0,10);
  dateInput.disabled=!vectorState.dates.length;
  $('.vector-topline > span').textContent=arrowReference?`Displacement · since ${displayDate(arrowReference.date)}`:'Displacement vectors';
  dateInput.value=selected||'';
  scrubber.max=String(Math.max(0,vectorState.dates.length-1));scrubber.disabled=vectorState.dates.length<2;
  const nextIndex=vectorState.dates.findIndex(d=>d>=selected);
  scrubber.value=String(nextIndex<0?vectorState.dates.length-1:nextIndex);
  scrubber.setAttribute('aria-valuetext',selected?displayDate(selected):'No observations in this interval');
  const observationField=$('#vector-observation-field'),observationSelect=$('#vector-observation');
  const repeated=inside&&exactVector.count>1;
  observationField.hidden=!repeated;observationSelect.disabled=!repeated;
  let selectedObservation=null;
  if(repeated) {
    const matches=state.station.rows.map((row,index)=>({row,index})).filter(item=>item.row[0]===selected);
    const selectionKey=`${state.station.id}:${selected}`;
    if(observationSelect.dataset.selectionKey!==selectionKey) {
      const placeholder=document.createElement('option');
      placeholder.value='';placeholder.textContent=`Choose one of ${matches.length} observations`;
      const signed=value=>Number.isFinite(value)?`${value>0?'+':''}${value.toFixed(2)}`:'—';
      observationSelect.replaceChildren(placeholder,...matches.map(({row,index},i)=>{
        const option=document.createElement('option');option.value=String(index);
        option.textContent=`${i+1} · E ${signed(row[1])} · N ${signed(row[2])} · U ${signed(row[3])} mm`;
        return option;
      }));
      observationSelect.dataset.selectionKey=selectionKey;
    }
    observationSelect.value=Number.isInteger(exactVector.rowIndex)?String(exactVector.rowIndex):'';
    selectedObservation=matches.findIndex(item=>item.index===exactVector.rowIndex)+1;
  } else {
    observationSelect.replaceChildren();delete observationSelect.dataset.selectionKey;
  }
  $('#vector-horizontal').textContent=Number.isFinite(vector.horizontalMm)?`${vector.horizontalMm.toFixed(1)} mm`:'—';
  $('#vector-vertical').textContent=Number.isFinite(vector.upMm)?`${vector.upMm>0?'+':''}${vector.upMm.toFixed(1)} mm`:'—';
  const sourceLabel=(axis,source)=>source?`${axis} last observed on ${displayDate(source)}`:`${axis} unavailable`;
  const sourceSummary=`${sourceLabel('Horizontal',vector.horizontalDate)}; ${sourceLabel('vertical',vector.verticalDate)}.`;
  $('#vector-horizontal').title=Number.isFinite(vector.horizontalMm)?`East ${vector.eastMm.toFixed(2)} mm · North ${vector.northMm.toFixed(2)} mm${vector.azimuthDegrees!==null?` · ${vector.azimuthDegrees.toFixed(1)}° clockwise from north`:''} · ${sourceLabel('Horizontal',vector.horizontalDate)}`:'';
  $('#vector-vertical').title=sourceLabel('Vertical',vector.verticalDate);
  const reference=`The displacement card is for ${state.station.id}, relative to ${arrowReference?.date||'the first complete observation within the selected interval'}. Changing the selected date range resets all station baselines. Each station starts at zero at its first valid complete observation within that interval, never earlier than 2009-01-01. The map shows signed displacement change from that baseline to its latest valid observation at or before the selected date. Gaps and record endings retain only measurements from the current interval. A station with no valid baseline in the interval has no arrow. Horizontal E/N come from the same observation; vertical can use its own latest valid observation. Unresolved repeated epochs are skipped until explicitly selected. No future observations, interpolation or extrapolation are used. Before a station's reference epoch no arrow is shown. The GNSS chart retains its original observations and reference epoch. All arrows share a 10,000× base display magnification and the same editable length multiplier; terrain height exaggeration does not change their proportions. Below-surface portions appear faintly through the terrain. Every viewing angle shows the same three-dimensional plate with no substitute marker. Arrow length follows signed displacement; width and thickness are presentation settings.`;
  const status=vector.status==='before-reference'?`Arrows begin at ${arrowReference?.date||VECTOR_START_DATE}.`:vector.status==='unavailable-reference'?'No complete reference observation in the selected interval.':vector.status==='missing'?'No valid observation in the selected interval at or before this date.':`${state.station.id} · displacement within the selected interval as of ${selected}${selectedObservation?` · observation ${selectedObservation} of ${exactVector.count}`:''}. ${sourceSummary}${exactVector.status==='ambiguous'?' Repeated observations on the selected date are unresolved; retaining earlier valid measurements.':''}`;
  $('#vector-controls').title=`${status} ${reference}`;
  $('#vector-status').textContent=status;
  state.viewer?.setDisplacements(state.panel==='gnss'&&inside?network:[],{date:selected,animate});
  let guide=$('#vector-date-guide');
  if(!guide){guide=document.createElement('div');guide.id='vector-date-guide';guide.className='vector-date-guide';guide.setAttribute('aria-hidden','true');$('#chart-wrap').append(guide);}
  const chart=state.chart;
  guide.hidden=!inside||!chart?.plot||exactVector.status!=='observed';
  if(!guide.hidden){
    const x=chart.plot.x+(date(selected).getTime()-chart.tMin)/(chart.tMax-chart.tMin)*chart.plot.width;
    guide.style.cssText=`left:${x}px;top:${chart.plot.y}px;height:${chart.plot.height}px`;
  }
}
$('#vector-date').addEventListener('change',event=>{
  vectorState.date=event.target.value||null;vectorState.rowIndex=null;updateDisplacementVectors();
});
$('#vector-scrubber').addEventListener('input',event=>{
  vectorState.date=vectorState.dates[Number(event.target.value)]||null;vectorState.rowIndex=null;updateDisplacementVectors({animate:false});
});
$('#vector-observation').addEventListener('change',event=>{
  const index=event.target.value===''?null:Number(event.target.value);
  const key=`${state.station?.id}:${vectorState.date}`;
  if(Number.isInteger(index)&&state.station?.rows[index]?.[0]===vectorState.date)vectorState.rowChoices.set(key,index);
  else vectorState.rowChoices.delete(key);
  updateDisplacementVectors();
});
$('#displacement-chart').addEventListener('click',event=>{
  if(event.defaultPrevented||!state.chart?.points?.length)return;
  const rect=event.currentTarget.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;
  let nearest=null,best=18*18;
  for(const point of state.chart.points){const d=(point.x-x)**2+(point.y-y)**2;if(d<best){best=d;nearest=point;}}
  if(!nearest)return;
  vectorState.date=nearest.row[0];
  vectorState.rowChoices.set(`${state.station.id}:${vectorState.date}`,state.station.rows.indexOf(nearest.row));
  updateDisplacementVectors();
});
function getModelRows() {
  return state.enkf && state.station ? modelSeries(state.models,state.station.id,state.component,observationWindow(),state.station.rows) : [];
}
function updateModelStatus(rows) {
  const note = $('#enkf-status');
  const run = state.models?.run;
  const coverage = run?.dateRange?.length === 2
    ? `${displayDate(run.dateRange[0])} — ${displayDate(run.dateRange[1])}` : '';
  note.hidden = !state.enkf;
  note.classList.toggle('is-unavailable',!rows.length);
  if (!state.enkf) return;
  if (state.modelStatus === 'loading') note.textContent = 'Loading EnKF results…';
  else if (rows.length) {
    const stats = modelResidualStats(rows,state.station.rows,state.component);
    const source = state.models?.run?.forwardModelName;
    note.textContent = `${run?.geometryPolicy?.applied ? 'Experimental constrained EnKF' : 'EnKF posterior fit'}${source ? ` · ${source}` : ''}${run?.ensembleMembers ? ` · ${number(run.ensembleMembers)} members` : ''} · ${displayDate(rows[0].date)} — ${displayDate(rows.at(-1).date)} · ${number(rows.length)} model epochs. ${stats.count ? `Model–obs RMSE: ${stats.rmseMm.toFixed(1)} mm. ` : ''}Historical reconstruction, not a forecast.`;
  }
  else if (state.modelStatus === 'unavailable') note.textContent = 'EnKF results could not be loaded. Reload to retry.';
  else if (!modelStation(state.models,state.station.id)) note.textContent = `No EnKF result is available for ${state.station.id}.${run?.stationIds?.length ? ` This run includes ${run.stationIds.join(', ')}.` : ''}`;
  else note.textContent = `No fitted points in this interval.${coverage ? ` This run covers ${coverage}.` : ''} Missing observations, reference epochs and days without an assimilation update remain blank.`;
  const [start,end] = observationWindow();
  const omitted = (state.models?.run?.exclusions || []).filter(item => date(item.start).getTime() <= end && date(item.end).getTime() >= start);
  if (omitted.length) {
    note.textContent += ` Eruption onset: ${displayDate(omitted[0].start)}. Model omitted through ${displayDate(omitted[0].end)}; pre- and post-eruption fits are independent.`;
    if (state.models?.run?.postEruptionStart) note.textContent += ` Model restart: ${displayDate(state.models.run.postEruptionStart)} (analysis choice).`;
  }
  const quality = (state.models?.run?.qualityExclusions || []).filter(item => item.station === state.station.id && date(item.date).getTime() >= start && date(item.date).getTime() <= end);
  if (quality.length) note.textContent += ` ${state.station.id} ${displayDate(quality[0].date)} is excluded from the model pending a datum check; the raw observation is retained.`;
}

function updateStationReadout(station = state.station) {
  if (!station) return;
  $('#map-station-name').textContent = station.id;
  $('#map-station-detail').textContent = `${coordinates(station)} · ${number(station.count)} epochs`;
}
function isMechanicsOpen() { return document.body.classList.contains('mechanics-open'); }
function selectStation(id, { focus = false, open = false } = {}) {
  const station = state.observations?.stations.find(item => item.id === id);
  if (!station) return;
  state.station = station;
  updateAcquisitionRanges();
  if (state.detail) returnToGNSS({ restoreFocus: false });
  $('#station-select').value = id;
  updateChart();
  updateStationReadout();
  if (open && state.panel !== 'gnss') openPanel('gnss');
  showStations(true);
  requestAnimationFrame(() => state.viewer?.setSelectedStation(id, { focus: focus && !isMechanicsOpen() }));
}
function showStations(visible) {
  state.pins = visible;
  state.viewer?.setStations(visible);
  $('#toggle-stations').setAttribute('aria-pressed', String(visible));
  $('#toggle-stations').setAttribute('aria-label', `${visible ? 'Hide' : 'Show'} GNSS stations`);
}
function updateStationNavigation() {
  const button = $('#show-stations');
  const label = !state.terrainInteractive ? 'Choose station' : state.networkOverview ? 'Return to caldera' : 'Show station overview';
  button.setAttribute('aria-label',label);
  button.setAttribute('title',label);
  button.classList.toggle('selected',state.networkOverview);
}
function updateObservationPath(epoch = null) {
  const label = document.createElement('span');
  label.dataset.editKey = epoch ? 'pathInsarLabel' : 'pathGnssLabel';
  label.textContent = epoch ? 'InSAR' : 'GNSS record';
  $('#path-view').replaceChildren(label,...(epoch ? [` · ${displayDate(epoch.date)}`] : []));
}
function updateChart() {
  if (!state.station) return;
  const rows = getRows();
  const c = components[state.component];
  $('#observation-title').textContent = state.station.id;
  $('#station-coordinates').textContent = coordinates(state.station);
  $('#station-coverage').textContent = `${displayMonth(state.station.startDate)} — ${displayMonth(state.station.endDate)} · ${number(state.station.count)} epochs`;
  $('#chart-title').dataset.editKey = {up:'chartTitleUp',east:'chartTitleEast',north:'chartTitleNorth'}[state.component];
  $('#chart-title').textContent = `${c.label} displacement`;
  $('#chart-station-label').textContent = `${state.station.id} / ${state.station.referenceStation || 'Source reference'} · millimetres`;
  $('#point-count').textContent = number(rows.length);
  $('#date-range').textContent = rows.length ? `${displayDate(rows[0][0])} — ${displayDate(rows.at(-1)[0])}` : 'No observations in this interval';
  const origin = state.station.originByComponent[state.component].date;
  $('#reference-note').textContent = `Relative to ${displayDate(origin)} at this station. Original epochs; no smoothing. Units follow source workflow. ${state.uncertainty ? '±1σ shows source epoch uncertainty; origin uncertainty is not propagated.' : ''}`;
  $('#displacement-chart').setAttribute('aria-label', `${c.label} GNSS displacement at station ${state.station.id}, ${number(rows.length)} observations in millimetres. ${$('#date-range').textContent}. Source units follow the existing research workflow.`);
  $('#chart-tooltip').hidden = true;
  $('#path-station').textContent = state.station.id;
  const modelRows = getModelRows();
  updateModelStatus(modelRows);
  drawChart(rows,modelRows);
  if (modelRows.length) $('#displacement-chart').setAttribute('aria-label', `${$('#displacement-chart').getAttribute('aria-label')} ${number(modelRows.length)} EnKF posterior model epochs, shown as scatter points.`);
  renderInsarTimeline();
  updateDisplacementVectors();
}

function niceStep(range, count) { const value = range / count; const magnitude = 10 ** Math.floor(Math.log10(value || 1)); const scaled = value / magnitude; return (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10) * magnitude; }
function scatterAppearance(selector, defaultColor, defaultRadius) {
  const swatch = $(selector);
  if (!swatch) return { color: defaultColor, radius: defaultRadius };
  const style = getComputedStyle(swatch);
  const radius = parseFloat(style.getPropertyValue('--plot-point-radius'));
  return { color: style.color || defaultColor, radius: Number.isFinite(radius) ? Math.max(.3, Math.min(8, radius)) : defaultRadius };
}
function drawChart(rows,modelRows = []) {
  const canvas = $('#displacement-chart');
  const width = canvas.parentElement.clientWidth, height = canvas.parentElement.clientHeight;
  if (width < 20 || height < 20) { state.chart = null; return; }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr); ctx.clearRect(0, 0, width, height);
  const mobile = width < 500;
  let [tMin, tMax] = observationWindow();
  if (tMax === tMin) { tMin -= 86400000; tMax += 86400000; }
  const countsByDate = new Map();
  rows.forEach(row => countsByDate.set(row[0], (countsByDate.get(row[0]) || 0) + 1));
  const hasDateOnly = stationEpochs().some(epoch => { const t = date(epoch.date).getTime(); return t >= tMin && t <= tMax && countsByDate.get(epoch.date) !== 1; });
  const plot = { x: mobile ? 57 : 75, y: 25, width: width - (mobile ? 78 : 110), height: height - (hasDateOnly ? 92 : 65) };
  const dateOnlyY = hasDateOnly ? plot.y + plot.height + 20 : null;
  if (!rows.length && !modelRows.length) { $('#chart-empty').hidden = false; $('#chart-empty').textContent = 'No GNSS measurements in this interval.'; state.chart = { points: [], modelPoints: [], plot, width, height, tMin, tMax, dateOnlyY }; return; }
  $('#chart-empty').hidden = true;
  const c = components[state.component];
  const values = rows.map(row => row[c.index]);
  const sigmas = rows.map(row => state.uncertainty && Number.isFinite(row[c.sigma]) ? Math.abs(row[c.sigma]) : 0);
  let yMin = Infinity, yMax = -Infinity;
  rows.forEach((row, i) => { yMin = Math.min(yMin, values[i] - sigmas[i]); yMax = Math.max(yMax, values[i] + sigmas[i]); });
  modelRows.forEach(row => { yMin = Math.min(yMin,row.value); yMax = Math.max(yMax,row.value); });
  const pad = Math.max((yMax - yMin) * .1, 1); yMin -= pad; yMax += pad;
  const step = niceStep(yMax - yMin, 4); yMin = Math.floor(yMin / step) * step; yMax = Math.ceil(yMax / step) * step;
  const x = value => plot.x + (value - tMin) / (tMax - tMin) * plot.width;
  const y = value => plot.y + (yMax - value) / (yMax - yMin) * plot.height;
  if (state.enkf) {
    ctx.fillStyle = '#b98c6114';
    for (const gap of state.models?.run?.exclusions || []) {
      const start = Math.max(tMin,date(gap.start).getTime());
      const end = Math.min(tMax,date(gap.end).getTime()+86400000);
      if (end > start) ctx.fillRect(x(start),plot.y,Math.max(1,x(end)-x(start)),plot.height);
    }
  }
  const chartFont = getComputedStyle(document.body).fontFamily;
  const chartStyle = getComputedStyle(canvas);
  const axisInk = chartStyle.getPropertyValue('--chart-axis-ink').trim() || '#95a09d';
  const gridInk = chartStyle.getPropertyValue('--chart-grid-ink').trim() || '#edf1ef';
  const zeroInk = chartStyle.getPropertyValue('--chart-zero-ink').trim() || '#dce6e0';
  const axisFontSize = mobile ? 10 : 11;
  ctx.font = `${axisFontSize}px ${chartFont}`;
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let tick = yMin; tick <= yMax + step * .01; tick += step) {
    const py = y(tick); ctx.strokeStyle = Math.abs(tick) < step / 100 ? zeroInk : gridInk; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(plot.x, py); ctx.lineTo(plot.x + plot.width, py); ctx.stroke();
    ctx.fillStyle = axisInk; ctx.fillText(number(Math.abs(tick) < step / 100 ? 0 : Number(tick.toFixed(2))), plot.x - 12, py);
  }
  ctx.fillStyle = axisInk; ctx.textAlign = 'left'; ctx.fillText('mm', plot.x - 25, 9);
  let ticks = mobile ? 3 : 5;
  let timeTicks;
  while (ticks >= 1) {
    timeTicks = Array.from({length:ticks + 1}, (_,i) => {
      const time = tMin + (tMax - tMin) * i / ticks;
      const label = new Date(time).toLocaleDateString('en-GB', { month:'short', year:'numeric', timeZone:'UTC' });
      const width = ctx.measureText(label).width;
      const left = x(time) - (i === 0 ? 0 : i === ticks ? width : width / 2);
      return {label,time,left,right:left + width,align:i === 0 ? 'left' : i === ticks ? 'right' : 'center'};
    });
    if (ticks === 1 || timeTicks.every((tick,i) => i === 0 || tick.left >= timeTicks[i - 1].right + 8)) break;
    ticks -= 1;
  }
  for (const tick of timeTicks) {
    ctx.textAlign = tick.align; ctx.fillStyle = axisInk;
    ctx.fillText(tick.label, x(tick.time), plot.y + plot.height + (hasDateOnly ? 48 : 22));
  }
  ctx.save(); ctx.beginPath(); ctx.rect(plot.x - 3, plot.y - 3, plot.width + 6, plot.height + 6); ctx.clip();
  const points = rows.map(row => ({ x: x(date(row[0]).getTime()), y: y(row[c.index]), row }));
  if (state.uncertainty) {
    ctx.strokeStyle = rows.length > 2000 ? '#8db5a532' : '#8db5a55c'; ctx.lineWidth = .65; ctx.beginPath();
    points.forEach(point => { const sigma = point.row[c.sigma]; if (!Number.isFinite(sigma)) return; ctx.moveTo(point.x, y(point.row[c.index] - sigma)); ctx.lineTo(point.x, y(point.row[c.index] + sigma)); }); ctx.stroke();
  }
  const obsAppearance = scatterAppearance('.legend-point', '#2c6653e6', 1.7);
  ctx.fillStyle = obsAppearance.color;
  ctx.beginPath(); const radius = obsAppearance.radius;
  points.forEach(point => { ctx.moveTo(point.x + radius, point.y); ctx.arc(point.x, point.y, radius, 0, Math.PI * 2); }); ctx.fill();
  const modelPoints = modelRows.map(row => ({...row,x:x(row.time),y:y(row.value),kind:'model'}));
  if (modelPoints.length) {
    const modelAppearance = scatterAppearance('.legend-model', '#abc7b6', .95);
    ctx.fillStyle = modelAppearance.color;ctx.beginPath();
    const modelRadius = modelAppearance.radius;
    modelPoints.forEach(point => { ctx.moveTo(point.x+modelRadius,point.y);ctx.arc(point.x,point.y,modelRadius,0,Math.PI*2); });ctx.fill();
  }
  ctx.restore();
  state.chart = { points, modelPoints, plot, width, height, tMin, tMax, dateOnlyY };
}

function updateAcquisitionRanges() {
  const select = $('#range-select');
  select.querySelector('optgroup')?.remove();
  const epochs = stationEpochs();
  select.querySelector('option[value="insar"]').disabled = !epochs.length;
  $('#zoom-insar').disabled = !epochs.length;
  $('#browse-insar').disabled = !state.insar?.epochs?.length;
  if (state.station) {
    const group = document.createElement('optgroup'); group.label = 'Observation years';
    const radarYears = new Set(epochs.map(epoch => epoch.date.slice(0,4)));
    [...new Set(state.station.rows.map(row => row[0].slice(0,4)))].sort().reverse().forEach(year => {
      const option = document.createElement('option'); option.value = `year:${year}`; option.textContent = `${year} · ${radarYears.has(year) ? 'InSAR + GNSS' : 'GNSS'}`; group.append(option);
    });
    select.append(group);
  }
  if (![...select.options].some(option => option.value === state.range && !option.disabled)) state.range = 'all';
  select.value = state.range;
}
let activeEventKey = null;
function closeAcquisitionList({restoreFocus = true} = {}) {
  $('#insar-date-picker').hidden = true;
  const opener = $$('.time-node').find(node => node.dataset.eventKey === activeEventKey);
  $$('.time-node').forEach(node => node.setAttribute('aria-expanded', 'false'));
  if (restoreFocus) opener?.focus({preventScroll:true});
}
function renderInsarTimeline() {
  const rail = $('#insar-time-rail'), guides = $('#chart-insar-guides'), hint = $('#insar-time-hint'), tooltip = $('#insar-marker-tooltip');
  const focusedEpoch = rail.contains(document.activeElement) ? document.activeElement.dataset.epochIds?.split(' ')[0] : null;
  rail.replaceChildren(); guides.replaceChildren(); $('#insar-date-picker').hidden = true; tooltip.hidden = true;
  $('#insar-epoch-count').textContent = '';
  if (state.insarStatus !== 'ready') { hint.textContent = state.insarStatus === 'loading' ? 'Loading acquisition dates…' : 'InSAR acquisitions are unavailable. Reload the local preview to retry.'; return; }
  if (!state.chart) { hint.textContent = 'InSAR markers share the GNSS time axis.'; return; }
  const { tMin, tMax, plot, points, dateOnlyY, width, height } = state.chart;
  const epochs = stationEpochs().filter(epoch => { const t = date(epoch.date).getTime(); return t >= tMin && t <= tMax; });
  $('#insar-epoch-count').textContent = `${epochs.length} maps`;
  if (!epochs.length) { hint.textContent = 'No InSAR acquisitions in this interval.'; return; }
  hint.textContent = 'InSAR dates · marker height follows same-day GNSS; date-only markers have no unique GNSS epoch.';
  const pointsByDate = new Map();
  points.forEach(point => { const key = point.row[0]; if (!pointsByDate.has(key)) pointsByDate.set(key, []); pointsByDate.get(key).push(point); });
  const xAt = epoch => plot.x + (date(epoch.date).getTime() - tMin) / (tMax - tMin) * plot.width;
  const groups = [];
  // Keep dates without a unique GNSS observation outside the numerical y-axis.
  for (const anchored of [true, false]) {
    let group = null;
    for (const epoch of epochs) {
      if ((pointsByDate.get(epoch.date)?.length === 1) !== anchored) continue;
      const x = xAt(epoch);
      if (!group || x - group.firstX > 24) { group = { firstX:x, anchored, epochs:[] }; groups.push(group); }
      group.epochs.push(epoch);
    }
  }
  if (dateOnlyY !== null) {
    const lane = document.createElement('span'); lane.className = 'date-only-axis'; lane.style.cssText = `left:${plot.x}px;top:${dateOnlyY}px;width:${plot.width}px`; rail.append(lane);
    const label = document.createElement('span'); label.className = 'date-only-label'; label.textContent = 'Date only'; label.style.top = `${dateOnlyY}px`; rail.append(label);
  }
  groups.sort((a,b) => a.epochs[0].date.localeCompare(b.epochs[0].date));
  groups.forEach(group => {
    const representative = group.epochs[Math.floor((group.epochs.length - 1) / 2)];
    const x = xAt(representative), anchorPoints = pointsByDate.get(representative.date) || [];
    const y = group.anchored ? anchorPoints[0].y : dateOnlyY;
    const button = document.createElement('button'); button.className = `time-node${group.anchored ? ' is-anchored' : ' is-date-only'}`;
    button.style.left = `${x}px`; button.style.top = `${y}px`;
    button.dataset.epochIds = group.epochs.map(epoch => epoch.id).join(' ');
    button.dataset.eventKey = `${group.anchored ? 'gnss' : 'date'}:${group.epochs[0].id}`;
    button.innerHTML = `<span class="time-diamond"></span>${group.epochs.length > 1 ? `<small>${group.epochs.length}</small>` : ''}`;
    const first = group.epochs[0], last = group.epochs.at(-1);
    const label = first.date === last.date ? displayDate(first.date) : `${displayDate(first.date)} to ${displayDate(last.date)}`;
    const tracks = [...new Set(group.epochs.map(epoch => epoch.track))].join(', ');
    const anchorNote = group.anchored ? `Marker anchored to ${components[state.component].label.toLowerCase()} GNSS on ${displayDate(representative.date)}.` : anchorPoints.length > 1 ? `${anchorPoints.length} GNSS observations on the representative date; no unique anchor.` : 'No same-day GNSS observation for the representative date.';
    button.setAttribute('aria-label', `${label} · ${group.epochs.length} InSAR acquisition${group.epochs.length > 1 ? 's' : ''}`);
    button.setAttribute('aria-description', `Track ${tracks}. ${anchorNote} Marker represents acquisition time, not radar displacement.`);
    button.setAttribute('aria-controls', 'insar-date-picker'); button.setAttribute('aria-expanded', 'false');
    const line = document.createElement('span'); line.className = 'insar-date-guide'; line.style.cssText = `left:${x}px;top:${plot.y}px;height:${plot.height}px;bottom:auto`; guides.append(line);
    function highlight(active) {
      line.classList.toggle('active', active);
      if (!active) { tooltip.hidden = true; return; }
      $('#chart-tooltip').hidden = true;
      if (!$('#insar-date-picker').hidden) return;
      tooltip.innerHTML = `<strong>${escape(label)}</strong><span>${group.epochs.length} InSAR acquisition${group.epochs.length > 1 ? 's' : ''} · Track ${escape(tracks)}</span><small>${escape(anchorNote)}</small>`;
      tooltip.hidden = false;
      tooltip.style.left = `${Math.max(8, Math.min(x - tooltip.offsetWidth / 2, width - tooltip.offsetWidth - 8))}px`;
      tooltip.style.top = `${Math.max(4, Math.min(y - tooltip.offsetHeight - 15, height - tooltip.offsetHeight - 8))}px`;
    }
    button.addEventListener('pointerenter', () => highlight(true)); button.addEventListener('pointerleave', () => highlight(false));
    button.addEventListener('focus', () => highlight(true)); button.addEventListener('blur', () => highlight(false));
    button.addEventListener('click', () => {
      tooltip.hidden = true; activeEventKey = button.dataset.eventKey;
      if (group.epochs.length === 1) { openAcquisition(first); return; }
      $$('.time-node').forEach(node => node.setAttribute('aria-expanded', String(node === button)));
      $('#insar-picker-label').textContent = label;
      $('#insar-date-options').replaceChildren(...group.epochs.map(epoch => {
        const option = document.createElement('button'); option.className = 'acquisition-option';
        option.innerHTML = `<span>${escape(displayDate(epoch.date))}</span><small>Track ${escape(epoch.track)}</small><span aria-hidden="true">↗</span>`;
        option.addEventListener('click', () => openAcquisition(epoch)); return option;
      }));
      const picker = $('#insar-date-picker'); picker.hidden = false;
      picker.style.left = `${Math.max(8, Math.min(x - picker.offsetWidth / 2, width - picker.offsetWidth - 8))}px`;
      picker.style.top = `${Math.max(5, Math.min(y + 16, height - picker.offsetHeight - 5))}px`;
      $('#insar-date-options button').focus({ preventScroll:true });
    });
    rail.append(button);
  });
  if (focusedEpoch) $$('.time-node').find(node => node.dataset.epochIds.split(' ').includes(focusedEpoch))?.focus({ preventScroll:true });
}
$('#close-date-picker').addEventListener('click', () => closeAcquisitionList());
$('#zoom-insar').addEventListener('click', () => { state.range = 'insar'; $('#range-select').value = 'insar'; updateChart(); });

$('#displacement-chart').addEventListener('pointermove', event => {
  if (!state.chart) return;
  const rect = event.currentTarget.getBoundingClientRect(); const px = event.clientX - rect.left, py = event.clientY - rect.top;
  const { points, modelPoints = [], plot, width, height } = state.chart;
  if (px < plot.x || px > plot.x + plot.width || py < plot.y || py > plot.y + plot.height) { $('#chart-tooltip').hidden = true; return; }
  let nearest = null, distance = Infinity;
  for (const point of [...points,...modelPoints]) { const d = (point.x - px) ** 2 + (point.y - py) ** 2; if (d < distance) { distance = d; nearest = point; } }
  if (!nearest || distance > 1500) { $('#chart-tooltip').hidden = true; return; }
  const row = nearest.row, c = components[state.component];
  $('#chart-tooltip').innerHTML = nearest.kind === 'model'
    ? `${escape(displayDate(nearest.date))}<strong>${escape(nearest.value.toFixed(2))} mm</strong><span>${escape(state.station.id)} · ${escape(c.label)} · EnKF posterior</span>`
    : `${escape(displayDate(row[0]))}<strong>${escape(row[c.index].toFixed(2))} mm</strong><span>${escape(state.station.id)} · ${escape(c.label)} · obs${Number.isFinite(row[c.sigma]) ? ` · σ ${row[c.sigma].toFixed(2)} mm` : ''}</span>`;
  const tooltip = $('#chart-tooltip'); tooltip.hidden = false;
  tooltip.style.left = `${Math.max(8, Math.min(nearest.x + 14, width - tooltip.offsetWidth - 12))}px`;
  tooltip.style.top = `${Math.max(5, Math.min(nearest.y - tooltip.offsetHeight - 12, height - tooltip.offsetHeight - 8))}px`;
});
$('#displacement-chart').addEventListener('pointerleave', () => { $('#chart-tooltip').hidden = true; });
$('#station-select').addEventListener('change', event => selectStation(event.target.value));
$('#locate-station').addEventListener('click', () => { if (state.station) selectStation(state.station.id, { focus: true }); });
$('#range-select').addEventListener('change', event => { state.range = event.target.value; updateChart(); });
$('#show-uncertainty').addEventListener('change', event => { state.uncertainty = event.target.checked; updateChart(); });
$('#show-enkf').addEventListener('change', event => { state.enkf = event.target.checked; updateChart(); });
$$('[data-component]').forEach(button => button.addEventListener('click', () => { state.component = button.dataset.component; $$('[data-component]').forEach(item => { const active = item === button; item.classList.toggle('selected', active); item.setAttribute('aria-pressed', String(active)); }); updateChart(); }));
new ResizeObserver(() => { if (state.station) updateChart(); }).observe($('#chart-wrap'));
// Keep selected date-marker nodes mounted while their appearance is edited.
window.addEventListener('site-design-change', () => { if (state.station) drawChart(getRows(), getModelRows()); });

$('#download-data').addEventListener('click', () => {
  if (!state.station) return toast('Observations are still loading.');
  const rows = getRows();
  const lines = [['station', ...state.observations.rowColumns, 'reference_station', 'east_origin', 'north_origin', 'up_origin', 'input_unit_status', 'uncertainty_description', 'origin_uncertainty_propagated', 'source_file', 'source_sha256'], ...rows.map(row => [state.station.id, ...row, state.station.referenceStation, ...['east', 'north', 'up'].map(component => state.station.originByComponent[component].date), state.observations.inputUnitStatus, state.observations.processing.uncertainty, false, state.station.source.file, state.station.source.sha256])];
  const csv = lines.map(row => row.map(value => `"${String(value ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  const rangeName = state.range === 'all' ? 'full-record' : state.range === 'insar' ? 'insar-overlap' : state.range.startsWith('year:') ? state.range.replace(':','-') : `last-${state.range}y`;
  const link = document.createElement('a'); link.href = url; link.download = `okmok-${state.station.id}-${rangeName}.csv`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 3000);
  toast(`${number(rows.length)} observations exported with provenance.`);
});

$$('[data-terrain-mode]').forEach(button => button.addEventListener('click', () => { if (!state.viewer) return; state.viewer.setMode(button.dataset.terrainMode); $$('[data-terrain-mode]').forEach(item => { const selected = item === button; item.classList.toggle('selected', selected); item.setAttribute('aria-pressed', String(selected)); }); }));
$('#reset-terrain').addEventListener('click', () => { if (isMechanicsOpen()) state.viewer?.focusMechanics(); else if (state.panel === 'gnss') state.viewer?.fitStations(); else { setNetworkOverview(false); state.viewer?.reset(); } });
$('#toggle-stations').addEventListener('click', () => { if (state.viewer) showStations(!state.pins); });
$('#terrain-container').addEventListener('terrainviewchange', event => {
  const compass = $('.terrain-compass svg');
  const angle = event.detail.northAngle;
  compass.style.transform = `rotate(${angle}deg)`;
  compass.querySelector('text').setAttribute('transform', `rotate(${-angle} 22 7)`);
});
let resolveTerrain;
export const terrainReady = new Promise(resolve => { resolveTerrain = resolve; });
async function init() {
  const results = await Promise.allSettled([readJSON('./data/observations.json'), readJSON('./data/terrain.json'), readJSON('./data/insar-manifest.json'),readJSON('./data/model-results.json')]);
  if (results[3].status === 'fulfilled') { state.models = results[3].value;state.modelStatus = 'ready'; } else state.modelStatus = 'unavailable';
  if (results[0].status === 'fulfilled') {
    const data = results[0].value;
    if (!Array.isArray(data.stations) || !data.stations.length) throw new Error('The observation export contains no stations.');
    state.observations = data; state.station = data.stations.find(station => station.id === 'OKCE') || data.stations[0];
    $('#station-select').replaceChildren(...data.stations.map(station => { const option = document.createElement('option'); option.value = station.id; option.textContent = station.id; return option; }));
    $('#station-select').value = state.station.id;
    $('#station-count').textContent = data.stationCount;
    $('#record-span').textContent = `${data.dateRange[0].slice(0, 4)} — ${data.dateRange[1].slice(0, 4)}`;
    updateChart();
    updateStationReadout();
  } else {
    $('#chart-empty').hidden = false; $('#chart-empty').textContent = 'Observations unavailable. Check the local data export and reload.';
    $('#reference-note').textContent = 'The observations file could not be loaded.';
    $('#station-select').disabled = true; $('#download-data').disabled = true; $('#record-span').textContent = 'Data unavailable';
  }
  if (results[1].status === 'fulfilled') state.terrain = results[1].value;
  if (results[2].status === 'fulfilled') { state.insar = results[2].value; state.insar.epochs.sort((a,b) => a.date.localeCompare(b.date) || String(a.track).localeCompare(String(b.track))); state.insarStatus = 'ready'; } else state.insarStatus = 'unavailable';
  updateAcquisitionRanges();
  updateChart();
  state.viewer = await initTerrain({ immersive: true, showStations: true, canvas: $('#terrain'), container: $('#terrain-container'), dataUrl: './data/terrain.json', stations: state.observations?.stations || [], fallbackUrl: './assets/terrain-fallback.png', onReady: result => {
    $('#terrain-loading').hidden = true;
    if (result.renderer === 'image') { state.terrainInteractive = false; updateStationNavigation(); $$('.terrain-tools button:not(#show-stations), #locate-station').forEach(button => { button.disabled = true; }); $('#station-link-status').textContent = 'Static terrain preview'; $('#network-heading p').textContent = 'Select a station in the observations panel.'; $('.terrain-compass').hidden = true; $('.terrain-caption').textContent = 'Actual GMRT shaded relief · Plan view'; }
    else $('#terrain-resolution').textContent = `${extentLabel(result.terrain)} · ${result.terrain.width} × ${result.terrain.height} display grid`;
  }, onViewChange: result => {
    const caption = $('.terrain-caption > span:first-child');
    if (caption) caption.textContent = `GMRT topography · Vertical scale ×${result.verticalExaggeration}`;
  }, onStationSelect: station => selectStation(typeof station === 'string' ? station : station.id, { open: true }), onStationHover: station => updateStationReadout(station || state.station) });
  showStations(state.pins);
  if (state.station && state.panel) state.viewer.setSelectedStation(state.station.id);
  if (state.panel === 'gnss' || state.networkOverview) state.viewer.setStationMode(true);
  updateDisplacementVectors();
  resolveTerrain(state.viewer);
}
init().catch(error => { resolveTerrain(null); console.error(error); $('#terrain-loading').hidden = true; toast('Some data could not be loaded. Please reload the local preview.'); });

// Station → GNSS record → dated regional InSAR acquisition.
const exploreDialog = $('#explore-dialog');
const insarViewer = createInsarViewer($('#insar-detail'), { getStations: () => state.observations?.stations || [], onSelectAcquisition: epoch => openAcquisition(epoch) });
let lastInsarEpoch = null;
let panelOpener = null;
let recordScrollTop = 0;
function setRoute(hash) {
  if (location.hash !== hash) history.replaceState(null, '', hash);
  if (parent !== window) parent.postMessage({type:'okmok-route', hash}, location.origin);
}
function setNetworkOverview(enabled) {
  if (enabled) document.dispatchEvent(new CustomEvent('okmok-leave-mechanics'));
  if (enabled && !state.terrainInteractive) { openPanel('gnss'); return; }
  state.networkOverview = enabled;
  document.body.classList.toggle('network-overview', enabled);
  $('#show-stations').setAttribute('aria-pressed', String(enabled));
  updateStationNavigation();
  $('#network-heading').hidden = !enabled && !state.panel;
  if (enabled) { showStations(true); state.viewer?.fitStations(); }
  else if (!state.panel && !isMechanicsOpen()) state.viewer?.setStationMode(false);
}
function openPanel(id = 'gnss', source = null) {
  if (id !== 'gnss') return;
  const chamber = isMechanicsOpen();
  if (chamber) state.viewer?.setView();
  else document.dispatchEvent(new CustomEvent('okmok-leave-mechanics'));
  if (!exploreDialog.open) panelOpener = source || document.activeElement;
  state.panel = 'gnss';
  setNetworkOverview(false);
  document.body.classList.add('panel-open', 'gnss-open');
  exploreDialog.classList.add('linked-panel');
  exploreDialog.setAttribute('aria-modal', 'false');
  $('#network-heading').hidden = false;
  $('#network-readout').hidden = false;
  if (!state.detail) { $('#observations').hidden = false; $('#insar-detail').hidden = true; $('#panel-title').textContent = 'GNSS observations'; }
  if (!exploreDialog.open) exploreDialog.show();
  setRoute('#gnss');
  if (!chamber) state.viewer?.setStationMode(true);
  showStations(true);
  if (state.station) state.viewer?.setSelectedStation(state.station.id);
  requestAnimationFrame(updateChart);
}
function returnToGNSS({restoreFocus = true} = {}) {
  const previousEpoch = state.detail;
  state.detail = null;
  insarViewer.clear();
  $('#observations').hidden = false;
  $('#insar-detail').hidden = true;
  updateObservationPath();
  $('#panel-title').textContent = 'GNSS observations';
  exploreDialog.classList.remove('showing-insar');
  requestAnimationFrame(() => { updateChart(); $('.panel-body').scrollTop = recordScrollTop; if (restoreFocus && previousEpoch) $$('.time-node').find(node => node.dataset.epochIds.split(' ').includes(previousEpoch.id))?.focus({preventScroll:true}); });
}
async function openAcquisition(epoch) {
  if (!state.station || !state.insar) return;
  recordScrollTop = $('.panel-body').scrollTop;
  state.detail = epoch;
  lastInsarEpoch = epoch.id;
  document.dispatchEvent(new CustomEvent('okmok-insar-selected',{detail:{id:epoch.id,date:epoch.date,track:String(epoch.track)}}));
  vectorState.date = epoch.date;vectorState.rowIndex = null;updateDisplacementVectors();
  $('#observations').hidden = true;
  $('#insar-detail').hidden = false;
  updateObservationPath(epoch);
  $('#panel-title').textContent = 'InSAR acquisition';
  exploreDialog.classList.add('showing-insar');
  $('.panel-body').scrollTop = 0;
  await insarViewer.show(epoch, { station: state.station, manifest: state.insar, model:modelAcquisition(state.models,epoch), modelIdentity:insarModelIdentity(state.models), modelUnavailableReason:state.models?.insar?.unsupportedEpochs?.find(item => item.id === epoch.id)?.reason || '' });
}
function closePanel() { if (exploreDialog.open) exploreDialog.close(); finishPanelClose(); }
$$('[data-open-panel]').forEach(button => button.addEventListener('click', event => { event.preventDefault(); openPanel('gnss', button); }));
$('#show-stations').addEventListener('click', () => setNetworkOverview(!state.networkOverview));
$('.immersive-header .brand').addEventListener('click', event => { event.preventDefault(); closePanel(); setNetworkOverview(false); });
$('#close-panel').addEventListener('click', closePanel);
$('#panel-home').addEventListener('click', event => { event.preventDefault(); closePanel(); });
$('#panel-gnss').addEventListener('click', () => returnToGNSS());
$('#browse-insar').addEventListener('click', () => {
  const epochs=state.insar?.epochs||[];
  if(!epochs.length)return;
  const selectedDate=date(vectorState.date||epochs.at(-1).date).getTime();
  const previous=epochs.find(epoch=>epoch.id===lastInsarEpoch);
  const closest=previous||epochs.reduce((best,epoch)=>Math.abs(date(epoch.date).getTime()-selectedDate)<Math.abs(date(best.date).getTime()-selectedDate)?epoch:best);
  openAcquisition(closest);
});
function finishPanelClose() {
  if (exploreDialog.open || state.panel === null) return;
  if (isMechanicsOpen()) state.viewer?.setView();
  state.panel = null;
  state.detail = null;
  state.viewer?.setDisplacements([],{date:vectorState.date});
  insarViewer.clear();
  document.body.classList.remove('panel-open', 'gnss-open');
  exploreDialog.classList.remove('showing-insar');
  updateObservationPath();
  $('#network-heading').hidden = true;
  $('#network-readout').hidden = true;
  setNetworkOverview(false);
  if (!isMechanicsOpen()) state.viewer?.setStationMode(false);
  setRoute('#overview');
  if (panelOpener?.isConnected && !panelOpener.closest('#explore-dialog')) panelOpener.focus({ preventScroll: true });
}
exploreDialog.addEventListener('close', finishPanelClose);
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (!$('#insar-date-picker').hidden && !state.detail) { closeAcquisitionList(); event.preventDefault(); }
  else if (state.detail) { event.preventDefault(); returnToGNSS(); }
  else if (state.panel === 'gnss') { event.preventDefault(); closePanel(); }
  else if (state.networkOverview) setNetworkOverview(false);
});
document.addEventListener('okmok-open-failure-acquisition', event => {
  const epoch = state.insar?.epochs.find(item => item.id === event.detail.id && item.date === event.detail.date && String(item.track) === String(event.detail.track));
  if (!epoch) { toast('The linked InSAR acquisition is unavailable.'); return; }
  if (!exploreDialog.open) openPanel('gnss', $('#open-mechanics'));
  openAcquisition(epoch);
});
document.addEventListener('okmok-mechanics-opened', () => requestAnimationFrame(updateChart));
document.addEventListener('okmok-mechanics-closed', () => { state.viewer?.setStationMode(state.panel === 'gnss' || state.networkOverview); });
function navigateRoute(hash) {
  if (hash === '#gnss') { if (!exploreDialog.open) openPanel(); else setRoute('#gnss'); }
  else { closePanel(); setNetworkOverview(false); setRoute('#overview'); }
}
window.addEventListener('hashchange', () => navigateRoute(location.hash));
window.addEventListener('message', event => {
  if (parent === window || event.source !== parent || event.origin !== location.origin || event.data?.type !== 'okmok-navigate') return;
  if (['#overview', '#gnss'].includes(event.data.hash)) navigateRoute(event.data.hash);
});
updateStationNavigation();
updateObservationPath();
if (location.hash === '#gnss') openPanel();
else setRoute('#overview');
