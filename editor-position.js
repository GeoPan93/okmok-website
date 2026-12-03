export function constrainEditorPosition(position,size,viewport,gutter=8) {
  const left=viewport.left+gutter,top=viewport.top+gutter;
  return {
    x:Math.max(left,Math.min(position.x,Math.max(left,viewport.left+viewport.width-size.width-gutter))),
    y:Math.max(top,Math.min(position.y,Math.max(top,viewport.top+viewport.height-size.height-gutter)))
  };
}

export function createEditorPositioner(panel,handle,view=window) {
  let position=null,drag=null;
  const viewport=()=>({left:view.visualViewport?.offsetLeft||0,top:view.visualViewport?.offsetTop||0,width:view.visualViewport?.width||view.innerWidth,height:view.visualViewport?.height||view.innerHeight});
  const place=next=>{
    if(panel.hidden)return;
    let rect=panel.getBoundingClientRect();
    position=constrainEditorPosition(next,rect,viewport());
    if(!Number.isFinite(parseFloat(panel.style.left))||!Number.isFinite(parseFloat(panel.style.top))) {
      panel.style.left='0px';panel.style.top='0px';panel.style.right='auto';panel.style.bottom='auto';
      rect=panel.getBoundingClientRect();
    }
    panel.style.left=`${parseFloat(panel.style.left)+position.x-rect.left}px`;
    panel.style.top=`${parseFloat(panel.style.top)+position.y-rect.top}px`;
    panel.style.right='auto';panel.style.bottom='auto';
  };
  const refresh=()=>{
    if(panel.hidden)return;
    const rect=panel.getBoundingClientRect();
    place(position||{x:rect.left,y:rect.top});
  };
  const stop=()=>{
    const pointerId=drag?.pointerId;
    drag=null;panel.classList.remove('is-dragging');
    if(pointerId!==undefined&&handle.hasPointerCapture?.(pointerId))handle.releasePointerCapture(pointerId);
  };
  handle.addEventListener('pointerdown',event=>{
    if(event.button!==0||event.isPrimary===false)return;
    refresh();
    if(!position)return;
    event.preventDefault();event.stopPropagation();
    handle.focus({preventScroll:true});
    drag={pointerId:event.pointerId,clientX:event.clientX,clientY:event.clientY,...position};
    handle.setPointerCapture(event.pointerId);panel.classList.add('is-dragging');
  });
  handle.addEventListener('pointermove',event=>{
    if(!drag||event.pointerId!==drag.pointerId)return;
    event.preventDefault();event.stopPropagation();
    place({x:drag.x+event.clientX-drag.clientX,y:drag.y+event.clientY-drag.clientY});
  });
  for(const type of ['pointerup','pointercancel','lostpointercapture'])handle.addEventListener(type,event=>{
    if(!drag||event.pointerId!==drag.pointerId)return;
    event.preventDefault();event.stopPropagation();stop();
  });
  handle.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();});
  handle.addEventListener('keydown',event=>{
    const direction={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if(!direction||event.metaKey||event.ctrlKey||event.altKey)return;
    event.preventDefault();event.stopPropagation();refresh();
    const amount=event.shiftKey?10:1;
    place({x:position.x+direction[0]*amount,y:position.y+direction[1]*amount});
  });
  view.addEventListener('resize',refresh);
  view.addEventListener('blur',stop);
  view.visualViewport?.addEventListener('resize',refresh);
  view.visualViewport?.addEventListener('scroll',refresh);
  const observer=view.ResizeObserver?new view.ResizeObserver(refresh):null;
  observer?.observe(panel);
  return {refresh,stop};
}
