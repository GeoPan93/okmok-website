/** Cache the terrain's color and depth while only the glass material is moving.
 * WebGL 1 has no depth blit: two color targets deliberately share one immutable
 * depth renderbuffer. Overlay passes must never clear or write that depth.
 */
export function createTerrainFrameCache(gl) {
  const releases=[];
  let program,quad,position,sampler;
  let sceneTarget,overlayTarget,depth;
  let width=0,height=0,sceneKey=null,failedSize=null,destroyed=false;
  let maxSize=0,maxAttributes=0;
  const own=(value,release)=>{if(!value)throw new Error('WebGL allocation failed');releases.push(()=>release(value));return value;};
  const destroy=()=>{if(destroyed)return;destroyed=true;for(const release of releases.splice(0).reverse())release();};
  try {
    maxSize=Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE),gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
    maxAttributes=gl.getParameter(gl.MAX_VERTEX_ATTRIBS);
    const shader=(type,source)=>{
      const item=own(gl.createShader(type),value=>gl.deleteShader(value));
      gl.shaderSource(item,source);gl.compileShader(item);
      if(!gl.getShaderParameter(item,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(item));
      return item;
    };
    program=own(gl.createProgram(),value=>gl.deleteProgram(value));
    gl.attachShader(program,shader(gl.VERTEX_SHADER,`
      attribute vec2 aPosition;varying vec2 vUV;
      void main(){vUV=aPosition*.5+.5;gl_Position=vec4(aPosition,0.0,1.0);}
    `));
    gl.attachShader(program,shader(gl.FRAGMENT_SHADER,`
      precision highp float;varying vec2 vUV;uniform sampler2D uColor;
      void main(){gl_FragColor=texture2D(uColor,vUV);}
    `));
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));
    position=gl.getAttribLocation(program,'aPosition');sampler=gl.getUniformLocation(program,'uColor');
    quad=own(gl.createBuffer(),value=>gl.deleteBuffer(value));
    gl.bindBuffer(gl.ARRAY_BUFFER,quad);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),gl.STATIC_DRAW);
    depth=own(gl.createRenderbuffer(),value=>gl.deleteRenderbuffer(value));
    const target=()=>({
      framebuffer:own(gl.createFramebuffer(),value=>gl.deleteFramebuffer(value)),
      texture:own(gl.createTexture(),value=>gl.deleteTexture(value)),
    });
    sceneTarget=target();overlayTarget=target();
  } catch(error) {
    destroy();
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    return null;
  }
  function resize(w,h) {
    if(destroyed||!(w>0&&h>0)||w>maxSize||h>maxSize)return false;
    if(w===width&&h===height)return true;
    if(failedSize===`${w}:${h}`)return false;
    sceneKey=null;
    try {
      gl.bindRenderbuffer(gl.RENDERBUFFER,depth);
      gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT16,w,h);
      for(const target of [sceneTarget,overlayTarget]) {
        gl.bindTexture(gl.TEXTURE_2D,target.texture);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
        gl.bindFramebuffer(gl.FRAMEBUFFER,target.framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,target.texture,0);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depth);
        if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw new Error('Incomplete cache target');
      }
      width=w;height=h;failedSize=null;
      return true;
    } catch(error) {
      failedSize=`${w}:${h}`;width=height=0;
      return false;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      gl.bindTexture(gl.TEXTURE_2D,null);
      gl.bindRenderbuffer(gl.RENDERBUFFER,null);
    }
  }
  function copy(texture) {
    gl.viewport(0,0,width,height);
    gl.disable(gl.DEPTH_TEST);gl.depthMask(false);
    gl.disable(gl.BLEND);gl.disable(gl.CULL_FACE);
    gl.colorMask(true,true,true,true);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER,quad);
    // Old terrain attributes may point at a different buffer; the copy owns
    // its complete attribute setup, and each following renderer rebinds its own.
    for(let index=0;index<maxAttributes;index++)if(index!==position)gl.disableVertexAttribArray(index);
    gl.enableVertexAttribArray(position);gl.vertexAttribPointer(position,2,gl.FLOAT,false,8,0);
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture);gl.uniform1i(sampler,0);
    // Copies preserve the already composited RGBA, without another alpha blend.
    gl.drawArrays(gl.TRIANGLES,0,6);
    gl.bindTexture(gl.TEXTURE_2D,null);
  }
  return {
    render(w,h,key,drawTerrain,drawOverlay) {
      if(!resize(w,h))return {cached:false};
      try {
        if(key!==sceneKey) {
          gl.bindFramebuffer(gl.FRAMEBUFFER,sceneTarget.framebuffer);
          gl.depthMask(true);gl.depthFunc(gl.LESS);
          drawTerrain();
          sceneKey=key;
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER,overlayTarget.framebuffer);
        copy(sceneTarget.texture);
        gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LESS);
        // Keep the shared terrain depth read-only throughout the overlay.
        gl.depthMask(false);
        const overlayResult=drawOverlay();
        gl.bindFramebuffer(gl.FRAMEBUFFER,null);
        copy(overlayTarget.texture);
        return {cached:true,overlayResult};
      } finally {
        gl.bindFramebuffer(gl.FRAMEBUFFER,null);
        gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LESS);gl.depthMask(true);
        gl.disable(gl.BLEND);gl.disable(gl.CULL_FACE);
      }
    },
    destroy,
  };
}
