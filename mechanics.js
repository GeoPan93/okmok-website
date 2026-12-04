import { loadFailureCatalogue, snapshotForAcquisition, datedFailureFrame, failureMonthLabel, setFailureSelection } from './failure-snapshots.js';
import { terrainReady } from './app.js?v=8434be8a7230';

const $ = selector => document.querySelector(selector);
const panel = $('#mechanics-panel');
const controls = $('#mechanics-controls');
const strengthSelect = $('#mechanics-strength');
const shearStrengthSelect = $('#mechanics-shear-strength');
const status = $('#mechanics-status');
let manifest, scene, current, snapshot, currentEpoch = null, openVersion = 0, acquisitionVersion = 0, opener, viewer;
let kind = 'tf', strengthIndex = 0, terrainModeButton;
const strengthIndices = {tf:0, cf:0};

function showStatus(message) {
  status.textContent = message;
  status.hidden = !message;
}

function setBusy(busy) {
  panel.setAttribute('aria-busy', String(busy));
  strengthSelect.disabled = busy;
  shearStrengthSelect.disabled = busy;
  controls.querySelectorAll('[data-failure-kind]').forEach(button => { button.disabled = busy; });
}

function updateStrengths() {
  if (!manifest) return;
  const primaryKind = kind === 'cf' ? 'cf' : 'tf';
  const values = manifest[`${primaryKind}StrengthMPa`];
  strengthIndex = strengthIndices[primaryKind];
  strengthSelect.replaceChildren(...values.map((value, index) => new Option(`${value} MPa`, String(index))));
  strengthSelect.value = String(strengthIndex);
  shearStrengthSelect.replaceChildren(...manifest.cfStrengthMPa.map((value, index) => new Option(`${value} MPa`, String(index))));
  shearStrengthSelect.value = String(strengthIndices.cf);
  $('#mechanics-strength-label').textContent = primaryKind === 'tf' ? 'Tensile strength' : 'Cohesion';
  $('#mechanics-shear-strength-field').hidden = kind !== 'all';
  controls.querySelectorAll('[data-failure-kind]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.failureKind === kind)));
}

function updateFrame() {
  setFailureSelection(kind,strengthIndices);
  if (!current || !manifest || !scene) return;
  snapshot = currentEpoch ? snapshotForAcquisition(manifest,currentEpoch) : manifest.snapshots.find(item => item.id === manifest.defaultSnapshotId);
  const frame = datedFailureFrame(manifest,snapshot,{kind,strengths:strengthIndices});
  $('#mechanics-count').textContent = snapshot ? frame.count.toLocaleString('en-GB') : '—';
  $('#mechanics-snapshot-date').textContent = snapshot ? failureMonthLabel(snapshot.month) : 'No failure snapshot for this acquisition';
  panel.dataset.modelId = current.id;
  panel.dataset.failureCount = String(frame.count);
  panel.dataset.snapshotMonth = snapshot?.month || '';
  panel.dataset.acquisitionId = currentEpoch?.id || snapshot?.acquisitionId || '';
  panel.dataset.failureKind = kind;
  panel.dataset.strengthIndex = String(strengthIndex);
  panel.dataset.tfStrengthIndex = String(strengthIndices.tf);
  panel.dataset.cfStrengthIndex = String(strengthIndices.cf);
  scene.setState({ enabled:true, visible:!panel.hidden, kind, strengthIndex });
  scene.setFrame(kind === 'all' ? frame.masks : frame.masks[kind]);
}

function updateAppearance() {
  if (!scene) return;
  const chamber = getComputedStyle($('#mechanics-chamber-material'));
  const tensile = getComputedStyle($('#mechanics-failure-material'));
  const shear = getComputedStyle($('#mechanics-shear-material'));
  const failure = kind === 'cf' ? shear : tensile;
  const rgb = color => (color.match(/[\d.]+/g) || []).slice(0,3).map(value => Number(value) / 255);
  const pointSize = style => (parseFloat(style.getPropertyValue('--plot-point-radius')) || 1.2) * 2;
  scene.setState({ chamberColor: rgb(chamber.color), color: rgb(failure.color), chamberOpacity: Number(chamber.opacity) * .7, chamberPointSize: (parseFloat(chamber.getPropertyValue('--plot-point-radius')) || 1.4) * 2, opacity: Number(failure.opacity) * .72, pointSize: pointSize(failure), tensileColor: rgb(tensile.color), shearColor: rgb(shear.color), tensileOpacity: Number(tensile.opacity) * .72, shearOpacity: Number(shear.opacity) * .72, tensilePointSize: pointSize(tensile), shearPointSize: pointSize(shear) });
}

async function open({focus = true, showAcquisition = false} = {}) {
  const opening = ++openVersion;
  const wasOpen = !panel.hidden;
  if (!wasOpen) {
    opener = document.activeElement;
    terrainModeButton = document.querySelector('[data-terrain-mode].selected');
  }
  panel.hidden = false;
  document.body.classList.add('mechanics-open');
  document.querySelectorAll('[data-terrain-mode]').forEach(button => { button.classList.remove('selected'); button.setAttribute('aria-pressed', 'false'); });
  $('#open-mechanics').classList.add('selected');
  $('#open-mechanics').setAttribute('aria-pressed', 'true');
  if (focus) $('#close-mechanics').focus({preventScroll:true});
  setBusy(true);
  showStatus('Preparing the chamber…');
  try {
    manifest = await loadFailureCatalogue();
    viewer = await terrainReady;
    if (panel.hidden || opening !== openVersion) return;
    if (!viewer?.setMechanicsModel || !manifest.registration) throw new Error('Terrain registration is unavailable');
    scene ||= {setModel:model => {
      const result = viewer.setMechanicsModel(model,manifest.registration);
      if (!result?.available) throw new Error('Interactive terrain rendering is unavailable');
      return result;
    },setFrame:mask => viewer.setMechanicsFrame(mask),setState:options => viewer.setMechanicsState(options)};
    if (!current) { current = manifest.geometry;scene.setModel(current); }
    if (showAcquisition) {
      const linked = snapshotForAcquisition(manifest,currentEpoch) || manifest.snapshots.find(item => item.id === manifest.defaultSnapshotId);
      currentEpoch = {id:linked.acquisitionId,date:linked.acquisitionDate,track:linked.track};
    }
    updateStrengths();updateAppearance();updateFrame();
    if (!wasOpen) viewer.focusMechanics();
    showStatus('');setBusy(false);
    document.dispatchEvent(new CustomEvent('okmok-mechanics-opened'));
    if (showAcquisition) document.dispatchEvent(new CustomEvent('okmok-open-failure-acquisition',{detail:currentEpoch}));
  } catch (error) {
    if (panel.hidden || opening !== openVersion) return;
    current = null;
    showStatus('The chamber data could not be loaded. Close and reopen Chamber to retry.');
    console.error('Mechanical view:',error);
  }
}

function close({ restoreFocus = true } = {}) {
  openVersion++;
  acquisitionVersion++;
  panel.hidden = true;
  document.body.classList.remove('mechanics-open');
  $('#open-mechanics').classList.remove('selected');
  $('#open-mechanics').setAttribute('aria-pressed', 'false');
  if (terrainModeButton?.isConnected) { terrainModeButton.classList.add('selected'); terrainModeButton.setAttribute('aria-pressed', 'true'); }
  scene?.setState({ enabled: false, visible: false });
  viewer?.restoreMechanicsView();
  document.dispatchEvent(new CustomEvent('okmok-mechanics-closed'));
  if (restoreFocus && opener?.isConnected) opener.focus({ preventScroll: true });
}

$('#open-mechanics').addEventListener('click', () => open({showAcquisition:true}));
document.querySelectorAll('[data-terrain-mode]').forEach(button => button.addEventListener('click', () => { acquisitionVersion++;if (!panel.hidden) close({restoreFocus:false}); }, true));
$('#close-mechanics').addEventListener('click', close);
$('#mechanics-reset').addEventListener('click', () => viewer?.focusMechanics());
strengthSelect.addEventListener('change', () => { strengthIndex = Number(strengthSelect.value); strengthIndices[kind === 'cf' ? 'cf' : 'tf'] = strengthIndex; updateFrame(); if (panel.hidden) open({focus:false}); });
shearStrengthSelect.addEventListener('change', () => { strengthIndices.cf = Number(shearStrengthSelect.value); updateFrame(); if (panel.hidden) open({focus:false}); });
controls.querySelectorAll('[data-failure-kind]').forEach(button => button.addEventListener('click', () => {
  kind = button.dataset.failureKind;updateStrengths();updateAppearance();updateFrame();
  if (panel.hidden) open({focus:false});
}));
document.addEventListener('okmok-insar-selected', async event => {
  currentEpoch = event.detail;
  const version = ++acquisitionVersion;
  if (manifest && current && !panel.hidden) updateFrame();
  try {
    const data = await loadFailureCatalogue();
    if (version !== acquisitionVersion) return;
    manifest = data;
    if (snapshotForAcquisition(data,currentEpoch)) await open({focus:false});
    else if (!panel.hidden) updateFrame();
  } catch (error) {
    if (version === acquisitionVersion && !panel.hidden) showStatus('The dated failure data could not be loaded.');
  }
});
window.addEventListener('site-design-change', updateAppearance);
document.addEventListener('okmok-leave-mechanics', () => { acquisitionVersion++;if (!panel.hidden) close({restoreFocus:false}); });
$('.immersive-header .brand').addEventListener('click', () => { currentEpoch = null;acquisitionVersion++;if (!panel.hidden) close({restoreFocus:false}); }, true);
window.addEventListener('keydown', event => {
  if (panel.hidden || $('#explore-dialog').open || document.body.classList.contains('site-editing')) return;
  if (event.key === 'Escape') { event.preventDefault();event.stopImmediatePropagation();close(); }
}, true);
