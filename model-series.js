const indices = {east:1, north:2, up:3};
const day = 86400000;
export const epochTime = value => Date.parse(`${value}T00:00:00Z`);

export function modelStation(results, stationId) {
  return results?.gnss?.stations?.find(station => station.id === stationId) || null;
}

export function modelSeries(results, stationId, component, window, observations = null) {
  const station = modelStation(results,stationId), index = indices[component];
  if (!station || index === undefined || !Array.isArray(station.rows)) return [];
  const maxGap = (station.maxGapDays ?? results.gnss.maxGapDays ?? 45) * day;
  const observedDates = Array.isArray(observations)
    ? new Set(observations.filter(row => Number.isFinite(row[index])).map(row => row[0])) : null;
  const exclusions = (results.run?.exclusions || []).map(item => [epochTime(item.start),epochTime(item.end)]);
  const excludedEpochs = new Set((results.run?.qualityExclusions || [])
    .filter(item => item.station === stationId && (!item.components || item.components.includes(component))).map(item => item.date));
  const fittedObservations = Array.isArray(station.fitObservationRows)
    ? new Map(station.fitObservationRows.map(row => [row[0],row[index]])) : null;
  let previous = null;
  return station.rows.flatMap(row => {
    const time = epochTime(row[0]), value = row[index];
    if (!Number.isFinite(time) || !Number.isFinite(value) || (observedDates && !observedDates.has(row[0])) || excludedEpochs.has(row[0]) || exclusions.some(([start,end]) => time >= start && time <= end)) { previous = null; return []; }
    const start = previous === null || time - previous > maxGap || time <= previous;
    previous = time;
    if (time < window[0] || time > window[1]) return [];
    const point = {date:row[0],time,value,start};
    if (fittedObservations) point.observedValue = fittedObservations.get(row[0]);
    return [point];
  });
}

export function insarModelIdentity(results) {
  return {
    runId:results?.insar?.runIdentity?.id ?? results?.run?.id,
    stateSha256:results?.insar?.stateSource?.sha256
  };
}

export function modelAcquisition(results, epoch) {
  return results?.insar?.epochs?.find(item =>
    item.date === epoch.date && String(item.track) === String(epoch.track) &&
    (!item.acquisitionId || item.acquisitionId === epoch.id)
  ) || null;
}

export function modelResidualStats(points, observations, component) {
  const index = indices[component], daily = new Map();
  if (index === undefined) return {count:0,rmseMm:null};
  for (const row of observations || []) {
    if (!Number.isFinite(row[index])) continue;
    const item = daily.get(row[0]) || {sum:0,count:0};
    item.sum += row[index]; item.count += 1; daily.set(row[0],item);
  }
  let squared = 0, count = 0;
  for (const point of points) {
    const dailyObserved = daily.get(point.date);
    const observed = Object.hasOwn(point,'observedValue') ? point.observedValue
      : dailyObserved ? dailyObserved.sum / dailyObserved.count : null;
    if (!Number.isFinite(observed) || !Number.isFinite(point.value)) continue;
    squared += (point.value - observed) ** 2; count += 1;
  }
  return {count,rmseMm:count ? Math.sqrt(squared/count) : null};
}
