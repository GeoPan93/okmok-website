const frame = document.querySelector('#okmok-scene');
const viewport = document.querySelector('#viewport-frame');
const referenceWidth = Number(frame.getAttribute('width'));
const referenceHeight = Number(frame.getAttribute('height'));
const route = () => location.hash === '#gnss' ? '#gnss' : '#overview';
function fitScene() {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  const scale = Math.min(width / referenceWidth, height / referenceHeight);
  frame.style.width = `${referenceWidth}px`;
  frame.style.height = `${referenceHeight}px`;
  frame.style.transform = `translate(${(width - referenceWidth * scale) / 2}px, ${(height - referenceHeight * scale) / 2}px) scale(${scale})`;
  frame.dataset.scale = String(scale);
}
if (location.protocol !== 'file:') {
  fitScene();
  new ResizeObserver(fitScene).observe(viewport);
  frame.addEventListener('load', () => {
    frame.dataset.ready = 'true';
    frame.contentWindow.postMessage({type:'okmok-navigate', hash:route()}, location.origin);
  });
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow || event.data?.type !== 'okmok-route') return;
    if (!['#overview', '#gnss'].includes(event.data.hash)) return;
    if (location.hash !== event.data.hash) history.replaceState(null, '', event.data.hash);
  });
  window.addEventListener('hashchange', () => {
    frame.contentWindow.postMessage({type:'okmok-navigate', hash:route()}, location.origin);
  });
  frame.src = frame.dataset.sceneSrc + route();
}
