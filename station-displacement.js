/** Post-eruption observed ENU vectors. Raw charts keep their original datum. */
export const VECTOR_MAGNIFICATION = 10000;
export const VECTOR_START_DATE = '2009-01-01';
const referenceCache = new WeakMap();
const cumulativeEpochCache = new WeakMap();

/** First unambiguous, complete ENU epoch on/after the common start date. */
export function displacementReference(station) {
  if (!station) return null;
  if (referenceCache.has(station)) return referenceCache.get(station);
  const counts = new Map();
  for (const row of station.rows || []) counts.set(row[0],(counts.get(row[0])||0)+1);
  let reference=null;
  for (let i=0;i<(station.rows?.length||0);i++) {
    const row=station.rows[i];
    if(row[0]<VECTOR_START_DATE||counts.get(row[0])!==1||!row.slice(1,4).every(Number.isFinite))continue;
    if(!reference||row[0]<reference.date)reference={date:row[0],rowIndex:i,enuMm:row.slice(1,4)};
  }
  referenceCache.set(station,reference);
  return reference;
}

export function observationDates(station, [start, end]) {
  const reference=displacementReference(station);
  if(!reference)return [];
  return [...new Set((station?.rows || []).filter(row => {
    const t=Date.parse(`${row[0]}T00:00:00Z`);
    return row[0]>=reference.date&&t>=start&&t<=end&&row.slice(1,4).some(Number.isFinite);
  }).map(row=>row[0]))].sort();
}

/** Dates present anywhere in the network, restricted to the chart's date window. */
export function networkObservationDates(stations, window) {
  return [...new Set((stations || []).flatMap(station => observationDates(station, window)))].sort();
}

/** Exact same-day vectors, with each station's own post-eruption reference.
 * Missing or ambiguous epochs remain missing; no nearest-day lookup or averaging.
 */
export function networkDisplacements(stations, selectedDate, rowSelections = {}) {
  return (stations || []).map(station => displacementForDate(station, selectedDate,
    rowSelections instanceof Map ? rowSelections.get(station.id) ?? null : rowSelections[station.id] ?? null));
}

export function displacementForDate(station, selectedDate, rowIndex = null) {
  const reference=displacementReference(station);
  const result={stationId:station?.id,date:selectedDate,count:0,status:'missing',rowIndex:null,
    referenceDate:reference?.date??null,referenceRowIndex:reference?.rowIndex??null,
    eastMm:null,northMm:null,upMm:null,horizontalMm:null,azimuthDegrees:null};
  if(selectedDate&&selectedDate<(reference?.date||VECTOR_START_DATE)){result.status='before-reference';return result;}
  if(!reference){result.status=station?'unavailable-reference':'missing';return result;}
  const matches=(station.rows||[]).map((row,index)=>({row,index})).filter(item=>item.row[0]===selectedDate);
  result.count=matches.length;result.status=matches.length?'ambiguous':'missing';
  const selected=Number.isInteger(rowIndex)?matches.find(item=>item.index===rowIndex):matches.length===1?matches[0]:null;
  if(!selected)return result;
  result.status='observed';result.rowIndex=selected.index;
  [result.eastMm,result.northMm,result.upMm]=selected.row.slice(1,4).map((value,j)=>Number.isFinite(value)?Math.round((value-reference.enuMm[j])*1e5)/1e5:null);
  if(Number.isFinite(result.eastMm)&&Number.isFinite(result.northMm)){
    result.horizontalMm=Math.hypot(result.eastMm,result.northMm);
    result.azimuthDegrees=result.horizontalMm?(Math.atan2(result.eastMm,result.northMm)*180/Math.PI+360)%360:null;
  }
  return result;
}

/** Immutable observation exports are indexed once for repeated timeline scrubbing. */
function cumulativeEpochs(station) {
  if(cumulativeEpochCache.has(station))return cumulativeEpochCache.get(station);
  const grouped=new Map();
  for(const [index,row] of (station.rows||[]).entries()) {
    if(!grouped.has(row[0]))grouped.set(row[0],[]);
    grouped.get(row[0]).push({row,index});
  }
  const epochs=[...grouped].map(([date,rows])=>({date,rows})).sort((a,b)=>a.date.localeCompare(b.date));
  cumulativeEpochCache.set(station,epochs);
  return epochs;
}

/** Normalize bounds to the first and last UTC observation epochs inside them. */
function normalizeIntervalWindow(window) {
  if(!Array.isArray(window)||window.length!==2)return null;
  const millis=value=>typeof value==='number'?value:typeof value==='string'?Date.parse(value):NaN;
  const start=millis(window[0]),end=millis(window[1]),day=86400000;
  if(!Number.isFinite(start)||!Number.isFinite(end))return null;
  const first=new Date(Math.ceil(Math.max(start,Date.parse(`${VECTOR_START_DATE}T00:00:00Z`))/day)*day);
  const last=new Date(Math.floor(end/day)*day);
  if(!Number.isFinite(first.getTime())||!Number.isFinite(last.getTime()))return null;
  return {start:first.toISOString().slice(0,10),end:last.toISOString().slice(0,10),valid:first.getTime()<=last.getTime()};
}

function selectedEpochRow(station, epoch, rowChoices) {
  const key=`${station.id}:${epoch.date}`;
  const choice=typeof rowChoices?.get==='function'?rowChoices.get(key):rowChoices?.[key];
  return Number.isInteger(choice)?epoch.rows.find(item=>item.index===choice):epoch.rows.length===1?epoch.rows[0]:null;
}

/** First complete measured ENU row inside the selected interval, never an older datum. */
export function intervalDisplacementReference(station, window, rowChoices = new Map()) {
  const interval=normalizeIntervalWindow(window);
  if(!station||!interval?.valid)return null;
  const epochs=cumulativeEpochs(station);
  let lo=0,hi=epochs.length;
  while(lo<hi){const mid=(lo+hi)>>>1;if(epochs[mid].date<interval.start)lo=mid+1;else hi=mid;}
  for(let i=lo;i<epochs.length&&epochs[i].date<=interval.end;i++) {
    const selected=selectedEpochRow(station,epochs[i],rowChoices);
    if(!selected||![selected.row[1],selected.row[2],selected.row[3]].every(Number.isFinite))continue;
    return {date:epochs[i].date,rowIndex:selected.index,enuMm:selected.row.slice(1,4),intervalStart:interval.start,intervalEnd:interval.end};
  }
  return null;
}

/** Retain the most recent measured cumulative displacement at/before the cutoff.
 * H uses a complete E/N pair from one row; U may have a different source epoch.
 * These held measurements are not interpolated or extrapolated predictions.
 * Explicit duplicate choices use full `${station.id}:${date}` keys.
 * Optional window rezeros the vector at the first eligible complete row inside it.
 */
export function cumulativeDisplacementForDate(station, selectedDate, rowChoices = new Map(), window = null) {
  const interval=window===null?null:normalizeIntervalWindow(window);
  const reference=window===null?displacementReference(station):intervalDisplacementReference(station,window,rowChoices);
  const result={stationId:station?.id,date:selectedDate,count:0,status:'missing',rowIndex:null,
    referenceDate:reference?.date??null,referenceRowIndex:reference?.rowIndex??null,
    observationDate:null,horizontalDate:null,verticalDate:null,horizontalRowIndex:null,verticalRowIndex:null,
    eastMm:null,northMm:null,upMm:null,horizontalMm:null,azimuthDegrees:null};
  if(window!==null) {
    result.intervalStart=interval?.start??null;result.intervalEnd=interval?.end??null;
    if(selectedDate&&selectedDate<VECTOR_START_DATE){result.status='before-reference';return result;}
    if(!interval?.valid){result.status=station?'unavailable-reference':'missing';return result;}
    if(selectedDate&&(selectedDate<interval.start||selectedDate>interval.end)){result.status='outside-range';return result;}
  }
  if(selectedDate&&selectedDate<(reference?.date||VECTOR_START_DATE)){result.status='before-reference';return result;}
  if(!reference){result.status=station?'unavailable-reference':'missing';return result;}
  if(typeof selectedDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(selectedDate))return result;
  const epochs=cumulativeEpochs(station);
  // Upper bound excludes future measurements even when scrubbing backwards.
  let lo=0,hi=epochs.length;
  while(lo<hi){const mid=(lo+hi)>>>1;if(epochs[mid].date<=selectedDate)lo=mid+1;else hi=mid;}
  if(lo&&epochs[lo-1].date===selectedDate)result.count=epochs[lo-1].rows.length;
  for(let i=lo-1;i>=0&&epochs[i].date>=reference.date;i--) {
    const epoch=epochs[i];
    const selected=selectedEpochRow(station,epoch,rowChoices);
    // An unresolved repeated epoch supplies neither axis; never choose or average it silently.
    if(!selected)continue;
    const {row,index}=selected;
    const offset=j=>Math.round((row[j+1]-reference.enuMm[j])*1e5)/1e5;
    if(result.horizontalDate===null&&Number.isFinite(row[1])&&Number.isFinite(row[2])) {
      result.eastMm=offset(0);result.northMm=offset(1);
      result.horizontalMm=Math.hypot(result.eastMm,result.northMm);
      result.azimuthDegrees=result.horizontalMm?(Math.atan2(result.eastMm,result.northMm)*180/Math.PI+360)%360:null;
      result.horizontalDate=epoch.date;result.horizontalRowIndex=index;
    }
    if(result.verticalDate===null&&Number.isFinite(row[3])) {
      result.upMm=offset(2);result.verticalDate=epoch.date;result.verticalRowIndex=index;
    }
    if(result.horizontalDate!==null&&result.verticalDate!==null)break;
  }
  const sourceDates=[result.horizontalDate,result.verticalDate].filter(Boolean);
  if(sourceDates.length) {
    result.observationDate=sourceDates.reduce((latest,value)=>value>latest?value:latest);
    result.status=sourceDates.every(value=>value===selectedDate)?'observed':'held';
    result.rowIndex=result.horizontalRowIndex===result.verticalRowIndex?result.horizontalRowIndex:null;
  }
  return result;
}

export function networkCumulativeDisplacements(stations, selectedDate, rowChoices = new Map(), window = null) {
  return (stations||[]).map(station=>cumulativeDisplacementForDate(station,selectedDate,rowChoices,window));
}

export function sceneDisplacement(vector,unitsPerMm) {
  return {
    horizontal:Number.isFinite(vector?.horizontalMm)?[vector.eastMm*unitsPerMm,0,-vector.northMm*unitsPerMm]:null,
    vertical:Number.isFinite(vector?.upMm)?[0,vector.upMm*unitsPerMm,0]:null,
  };
}
