// Plain-text annotations in a stable layer, separate from scientific data.
export const textViews = {overview:'Home',network:'Station overview',gnss:'GNSS',insar:'InSAR'};
export function currentTextView() {
  if (document.body.classList.contains('gnss-open')) return document.querySelector('#insar-detail')?.hidden ? 'gnss' : 'insar';
  return document.body.classList.contains('network-overview') ? 'network' : 'overview';
}

export function createTextLayer() {
  const hosts = new Map(), nodes = new Map();
  for (const view of Object.keys(textViews)) {
    const host = document.createElement('div');
    host.className = 'custom-text-layer';host.dataset.textView = view;host.hidden = true;
    const parent = document.querySelector(['gnss','insar'].includes(view) ? '#explore-dialog' : '#overview');
    parent.append(host);hosts.set(view,host);
  }
  function updateVisibility() {
    const active = currentTextView();
    for (const [view,host] of hosts) host.hidden = view !== active;
  }
  function sync(items) {
    const approved = (Array.isArray(items) ? items : []).filter(item => /^text_[a-f0-9]{16}$/.test(item?.id) && typeof item.text === 'string' && item.text.length <= 2000 && Object.hasOwn(textViews,item.view)).slice(0,50);
    const ids = new Set(approved.map(item => item.id));
    for (const [id,node] of nodes) if (!ids.has(id)) { node.remove();nodes.delete(id); }
    for (const item of approved) {
      let node = nodes.get(item.id);
      if (!node) {
        node = document.createElement('div');node.className = 'custom-text-box';
        node.dataset.customText = item.id;node.dataset.editKey = item.id;
        nodes.set(item.id,node);
      }
      if (node.parentNode !== hosts.get(item.view)) hosts.get(item.view).append(node);
      // Keep the caret intact during direct on-page typing.
      if (!node.isContentEditable && node.textContent !== item.text) node.textContent = item.text;
    }
    updateVisibility();
    return approved.map((item,index) => ({id:item.id,selector:`[data-custom-text="${item.id}"]`,label:`Text box ${index+1} · ${textViews[item.view]}`,group:'Add text box',movable:true,resizable:true,deletable:true,custom:true,textKey:item.id,view:item.view,node:nodes.get(item.id)}));
  }
  return {sync,updateVisibility,nodes};
}
