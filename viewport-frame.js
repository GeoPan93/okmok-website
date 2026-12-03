const frame = document.querySelector('#okmok-scene');
const route = () => location.hash === '#gnss' ? '#gnss' : '#overview';
if (location.protocol !== 'file:') {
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
