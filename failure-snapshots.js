const dataUrl = new URL('./data/dated-failure.json', import.meta.url);
let pending;
export const failureSelection = {kind:'tf', strengths:{tf:0,cf:0}};

export function validateFailureCatalogue(data) {
  const model = data?.geometry;
  if (data?.schemaVersion !== 1 || data.dateMatching !== 'explicit-acquisition-id' || !model?.isAggregate || model.modelCount !== 100 || model.memberModels?.length !== 100 || !Number.isInteger(model.pointCount) || model.pointCount < 1 || model.points?.length !== model.pointCount * 3 || !model.points.every(Number.isFinite) || !data.registration) throw new Error('Invalid dated failure geometry');
  const ids = new Set();
  for (const snapshot of data.snapshots || []) {
    if (!/^\d{4}-\d{2}$/.test(snapshot.month) || snapshot.track !== '44' || snapshot.acquisitionId !== `${snapshot.track}-${snapshot.acquisitionDate}` || ids.has(snapshot.acquisitionId)) throw new Error('Invalid failure acquisition link');
    ids.add(snapshot.acquisitionId);
    for (const kind of ['tf','cf']) {
      const strengths = data[`${kind}StrengthMPa`], fields = snapshot.criteria?.[kind];
      if (!Array.isArray(fields) || fields.length !== strengths?.length) throw new Error('Missing failure strengths');
      fields.forEach((field,index) => {
        if (field.strengthMPa !== strengths[index] || !Array.isArray(field.indices) || field.indices.length !== field.sampleCount || new Set(field.indices).size !== field.indices.length || field.indices.some(value => !Number.isInteger(value) || value < 0 || value >= model.pointCount)) throw new Error('Invalid failure sample field');
        if (field.reportedValues && ['shallow','deep'].some(depth => !Number.isFinite(field.reportedValues[depth]) || field.reportedValues[depth] < 0 || field.reportedValues[depth] > 100)) throw new Error('Invalid failure percentage');
      });
    }
  }
  if (!ids.size || !data.snapshots.some(snapshot => snapshot.id === data.defaultSnapshotId)) throw new Error('Missing dated failure snapshots');
  return data;
}

export function loadFailureCatalogue() {
  pending ||= fetch(dataUrl).then(response => {
    if (!response.ok) throw new Error(`Dated failure request returned ${response.status}`);
    return response.json();
  }).then(validateFailureCatalogue).catch(error => { pending = null; throw error; });
  return pending;
}

export function snapshotForAcquisition(data, epoch) {
  if (!epoch) return null;
  return data.snapshots.find(snapshot => snapshot.acquisitionId === epoch.id && snapshot.acquisitionDate === epoch.date && snapshot.track === String(epoch.track)) || null;
}

export function datedFailureFrame(data, snapshot, selection = failureSelection) {
  if (!['tf','cf','all'].includes(selection.kind)) throw new Error('Invalid failure criterion');
  const masks = {tf:new Uint8Array(data.geometry.pointCount),cf:new Uint8Array(data.geometry.pointCount)};
  const fields = {};
  let count = 0;
  for (const kind of ['tf','cf']) {
    const index = selection.strengths[kind];
    if (!Number.isInteger(index) || index < 0 || index >= data[`${kind}StrengthMPa`].length) throw new Error('Invalid failure strength');
    const field = snapshot?.criteria[kind][index];
    fields[kind] = field || null;
    if (field && (selection.kind === kind || selection.kind === 'all')) {
      field.indices.forEach(point => { masks[kind][point] = 1; });
      count += field.sampleCount;
    }
  }
  return {masks, fields, count, snapshotId:snapshot?.id || null};
}

export function failureMonthLabel(month) {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'});
}

export function setFailureSelection(kind, strengths) {
  failureSelection.kind = kind;
  Object.assign(failureSelection.strengths, strengths);
  document.dispatchEvent(new CustomEvent('okmok-failure-selection'));
}

export function createFailureSummary(host, epoch, signal) {
  let data, snapshot;
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const header = make('div','failure-summary-heading');
  const controlsSlot = make('div','failure-controls-slot');
  const values = make('div','failure-percentages');
  const controls = document.querySelector('#mechanics-controls');
  const controlsHome = document.querySelector('#mechanics-panel');
  host.append(header,controlsSlot,values);
  const restoreControls = () => {
    if (controls?.parentElement !== controlsSlot) return;
    controls.classList.remove('is-docked');
    controlsHome.append(controls);
  };
  signal?.addEventListener('abort',restoreControls,{once:true});
  const render = () => {
    if (!snapshot || signal?.aborted) return;
    host.hidden = false;
    const field = datedFailureFrame(data,snapshot).fields.tf;
    const label = make('span','', 'Failure extent');
    label.dataset.editKey = 'failureExtentLabel';
    const title = make('span','');
    title.append(label,make('span','failure-source-criterion',`Tensile · ${field.strengthMPa} MPa`));
    header.replaceChildren(title,make('span','failure-snapshot-month',failureMonthLabel(snapshot.month)));
    if (controls && controls.parentElement !== controlsSlot) {
      controlsSlot.append(controls);
      controls.classList.add('is-docked');
    }
    values.replaceChildren();
    for (const [depth,label] of [['deep','Deep'],['shallow','Shallow']]) {
      const item = make('div','failure-percentage');
      const caption = make('span','',label);
      caption.dataset.editKey = `failure${label}Label`;
      item.append(caption,make('strong','',`${field.reportedValues[depth]}%`));
      values.append(item);
    }
    host.dataset.snapshotMonth = snapshot.month;
    host.dataset.strengthMpa = String(field.strengthMPa);
    host.dataset.deepPercent = String(field.reportedValues.deep);
    host.dataset.shallowPercent = String(field.reportedValues.shallow);
  };
  host.hidden = true;
  document.addEventListener('okmok-failure-selection',render,{signal});
  loadFailureCatalogue().then(value => {
    if (signal?.aborted) return;
    data = value;snapshot = snapshotForAcquisition(data,epoch);render();
  }).catch(() => {});
}
