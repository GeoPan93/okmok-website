import { chamberVolume, chamberVolumeProxy, chamberVolumeVertex, chamberVolumeFragment } from './chamber-volumes.js';
const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
const subtract=(a,b)=>a.map((value,index)=>value-b[index]);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const dot=(a,b)=>a.reduce((sum,value,index)=>sum+value*b[index],0);
const normalize=value=>{const length=Math.hypot(...value);return length>1e-14?value.map(item=>item/length):[0,1,0];};
const finiteTriple=value=>value?.length===3&&Array.from(value).every(Number.isFinite);
const fadeDuration=160;

function parseColor(value,fallback) {
  if(typeof value==='string'&&/^#[\da-f]{6}$/i.test(value))return [1,3,5].map(index=>parseInt(value.slice(index,index+2),16)/255);
  if(finiteTriple(value)&&Array.from(value).every(item=>item>=0&&item<=1))return Array.from(value);
  return fallback;
}

export function chamberMesh(chamber,toWorld) {
  if(!chamber)return new Float32Array();
  if(typeof toWorld!=='function')throw new TypeError('A model-to-world coordinate transform is required.');
  const center=chamber.center;
  if(!finiteTriple(center))throw new TypeError('Chamber center must contain three finite model coordinates.');
  const world=point=>{
    const result=toWorld(point);
    if(!finiteTriple(result))throw new TypeError('The model-to-world transform returned invalid coordinates.');
    return Array.from(result);
  };
  const worldCenter=world(center),vertices=[];
  const append=(a,b,c,na,nb,nc)=>{
    const face=cross(subtract(b,a),subtract(c,a));
    if(Math.hypot(...face)<1e-13)return;
    if(dot(face,na.map((value,index)=>value+nb[index]+nc[index]))<0){[b,c]=[c,b];[nb,nc]=[nc,nb];}
    vertices.push(...a,...na,...b,...nb,...c,...nc);
  };
  if(chamber.triangles!==undefined) {
    const triangles=chamber.triangles;
    if(!triangles||triangles.length%9||!Array.from(triangles).every(Number.isFinite))throw new TypeError('Explicit chamber triangles must contain finite XYZ triangle vertices.');
    for(let index=0;index<triangles.length;index+=9) {
      const a=world(Array.from(triangles.slice(index,index+3))),b=world(Array.from(triangles.slice(index+3,index+6))),c=world(Array.from(triangles.slice(index+6,index+9)));
      let normal=normalize(cross(subtract(b,a),subtract(c,a)));
      const outward=a.map((value,axis)=>(value+b[axis]+c[axis])/3-worldCenter[axis]);
      if(dot(normal,outward)<0)normal=normal.map(value=>-value);
      append(a,b,c,normal,normal,normal);
    }
    return new Float32Array(vertices);
  }
  const radii=chamber.radii;
  if(!finiteTriple(radii)||Array.from(radii).some(value=>value<=0))throw new TypeError('Chamber radii must contain three positive finite lengths.');
  const degrees=chamber.angleDegrees??0;
  if(!Number.isFinite(degrees))throw new TypeError('Chamber angle must be finite.');
  const angle=degrees*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
  const rotate=([x,y,z])=>[cos*x-sin*y,sin*x+cos*y,z];
  const basis=[0,1,2].map(axis=>subtract(world(center.map((value,index)=>value+(index===axis?1:0))),worldCenter));
  const cofactors=[cross(basis[1],basis[2]),cross(basis[2],basis[0]),cross(basis[0],basis[1])];
  const determinant=dot(basis[0],cofactors[0]);
  if(Math.abs(determinant)<1e-24)throw new TypeError('The model-to-world transform collapses chamber geometry.');
  const normalFor=normal=>normalize([0,1,2].map(axis=>cofactors.reduce((sum,column,index)=>sum+column[axis]*normal[index],0)/determinant));
  const point=(latitude,longitude)=>{
    const unit=[Math.sin(latitude)*Math.cos(longitude),Math.sin(latitude)*Math.sin(longitude),Math.cos(latitude)];
    const offset=rotate(unit.map((value,index)=>value*radii[index]));
    return {position:world(center.map((value,index)=>value+offset[index])),normal:normalFor(rotate(unit.map((value,index)=>value/radii[index])))};
  };
  const rows=28,columns=48;
  for(let row=0;row<rows;row++)for(let column=0;column<columns;column++) {
    const a=point(row*Math.PI/rows,column*2*Math.PI/columns);
    const b=point((row+1)*Math.PI/rows,column*2*Math.PI/columns);
    const c=point((row+1)*Math.PI/rows,(column+1)*2*Math.PI/columns);
    const d=point(row*Math.PI/rows,(column+1)*2*Math.PI/columns);
    append(a.position,b.position,c.position,a.normal,b.normal,c.normal);
    append(a.position,c.position,d.position,a.normal,c.normal,d.normal);
  }
  return new Float32Array(vertices);
}

export function createMechanicsLayer(gl,{toWorld,reducedMotion={matches:false}}={}) {
  if(typeof toWorld!=='function')throw new TypeError('A model-to-world coordinate transform is required.');
  const releases=[];
  let destroyed=false;
  const own=(value,release)=>{
    if(!value)throw new Error('Mechanical renderer resource allocation failed.');
    releases.push(()=>release(value));
    return value;
  };
  const destroy=()=>{if(destroyed)return;destroyed=true;for(const release of releases.splice(0).reverse())release();};
  const program=(vertex,fragment,attributes,uniforms)=>{
    const result=own(gl.createProgram(),value=>gl.deleteProgram(value));
    for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
      const shader=own(gl.createShader(type),value=>gl.deleteShader(value));
      gl.shaderSource(shader,source);gl.compileShader(shader);
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(shader)||'Mechanical shader compilation failed.');
      gl.attachShader(result,shader);
    }
    attributes.forEach((name,index)=>gl.bindAttribLocation(result,index,name));
    gl.linkProgram(result);
    if(!gl.getProgramParameter(result,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(result)||'Mechanical shader linking failed.');
    return {program:result,attributes:Object.fromEntries(attributes.map(name=>[name,gl.getAttribLocation(result,name)])),uniforms:Object.fromEntries(uniforms.map(name=>[name,gl.getUniformLocation(result,name)]))};
  };
  let shell,particles,shellBuffer,particleBuffer,tensileBuffer,shearBuffer,chamberPointBuffer,volume,volumeBuffer;
  try {
    volume=program(chamberVolumeVertex,chamberVolumeFragment,['aPosition'],['uMatrix','uVolume','uRay','uColor','uOpticalDepth']);
    volumeBuffer=own(gl.createBuffer(),value=>gl.deleteBuffer(value));
    gl.bindBuffer(gl.ARRAY_BUFFER,volumeBuffer);gl.bufferData(gl.ARRAY_BUFFER,chamberVolumeProxy,gl.STATIC_DRAW);
    shell=program(`
      attribute vec3 aPosition;
      attribute vec3 aNormal;
      uniform mat4 uMatrix;
      varying vec3 vPosition;
      varying vec3 vNormal;
      void main(){vPosition=aPosition;vNormal=aNormal;gl_Position=uMatrix*vec4(aPosition,1.0);}
    `,`
      precision highp float;
      varying vec3 vPosition;
      varying vec3 vNormal;
      uniform vec3 uCamera;
      uniform vec3 uColor;
      uniform float uOpacity;
      void main(){
        vec3 normal=normalize(vNormal),eye=normalize(uCamera-vPosition);
        vec3 light=normalize(vec3(-.45,1.0,.6));
        float rim=pow(1.0-abs(dot(normal,eye)),2.0);
        float shine=pow(abs(dot(normal,normalize(light+eye))),44.0);
        float sky=.5+.5*normal.y;
        vec3 color=mix(uColor,vec3(.95,.995,1.0),.18+.23*sky+.34*shine);
        color=mix(color,uColor*.8,rim*.34);
        float alpha=uOpacity*(.16+.62*rim+.16*shine);
        gl_FragColor=vec4(color,clamp(alpha,0.0,.72));
      }
    `,['aPosition','aNormal'],['uMatrix','uCamera','uColor','uOpacity']);
    particles=program(`
      attribute vec3 aPosition;
      attribute float aStart;
      uniform mat4 uMatrix;
      uniform float uSize;
      uniform float uTime;
      uniform float uImmediate;
      varying float vFade;
      void main(){
        gl_Position=uMatrix*vec4(aPosition,1.0);
        gl_PointSize=uSize;
        float progress=clamp((uTime-aStart)/.16,0.0,1.0);
        vFade=mix(progress*progress*(3.0-2.0*progress),1.0,uImmediate);
      }
    `,`
      precision mediump float;
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vFade;
      void main(){
        vec2 point=gl_PointCoord*2.0-1.0;
        float radius=dot(point,point);
        if(radius>=1.0||vFade<=.001)discard;
        float halo=1.0-smoothstep(.10,1.0,radius);
        float pearl=pow(1.0-radius,5.0);
        vec3 color=mix(uColor,vec3(1.0,.93,.73),pearl*.32);
        gl_FragColor=vec4(color,halo*uOpacity*vFade);
      }
    `,['aPosition','aStart'],['uMatrix','uSize','uTime','uImmediate','uColor','uOpacity']);
    shellBuffer=own(gl.createBuffer(),value=>gl.deleteBuffer(value));
    particleBuffer=own(gl.createBuffer(),value=>gl.deleteBuffer(value));
    tensileBuffer=own(gl.createBuffer(),value=>gl.deleteBuffer(value));
    shearBuffer=own(gl.createBuffer(),value=>gl.deleteBuffer(value));
    chamberPointBuffer=own(gl.createBuffer(),value=>gl.deleteBuffer(value));
  } catch(error) {
    destroy();throw error;
  }
  const limits=gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE);
  const maximumPointSize=limits?.length===2&&Number.isFinite(limits[1])?limits[1]:64;
  let worldPoints=new Float32Array(),frameMode='single',chamberVolumes=[];
  let shellVertexCount=0,chamberPointCount=0,pointCount=0,failedCount=0,sceneStart=-Infinity;
  const failureLayers=Object.fromEntries([['single',particleBuffer],['tf',tensileBuffer],['cf',shearBuffer]].map(([name,buffer])=>[name,{buffer,mask:new Uint8Array(),starts:new Float64Array(),count:0,lastNewPoint:-Infinity}]));
  let state={enabled:false,visible:true,kind:'tf',pressureIndex:null,strengthIndex:null,color:null,chamberColor:[.25,.57,.55],pointSize:3.8,chamberPointSize:2.8,opacity:.58,chamberOpacity:.60,tensileColor:[38/255,42/255,46/255],shearColor:[210/255,166/255,77/255],tensilePointSize:3.8,shearPointSize:3.8,tensileOpacity:.58,shearOpacity:.58};
  const now=()=>performance.now();
  const ensureAlive=()=>{if(destroyed)throw new Error('Mechanical renderer has been destroyed.');};
  function setModel(model={}) {
    ensureAlive();
    const points=model.points??[];
    if(points.length%3||!Array.from(points).every(Number.isFinite))throw new TypeError('Mechanical sample coordinates must be finite XYZ triples.');
    const nextPoints=new Float32Array(points.length);
    for(let index=0;index<points.length;index+=3) {
      const result=toWorld(Array.from(points.slice(index,index+3)));
      if(!finiteTriple(result))throw new TypeError('The model-to-world transform returned invalid sample coordinates.');
      nextPoints.set(result,index);
    }
    const members=model.isAggregate?model.memberModels:null;
    if(members&&(!members.length||members.length!==model.modelCount))throw new TypeError('Every ensemble member is required for chamber volumes.');
    const nextVolumes=members?members.map(member=>chamberVolume(member.chamber,toWorld)):[];
    const chamberPoints=model.isAggregate&&!members?(model.chamberPoints??[]):[];
    if(chamberPoints.length%3||!Array.from(chamberPoints).every(Number.isFinite))throw new TypeError('Chamber cloud coordinates must be finite XYZ triples.');
    const nextChamberPoints=new Float32Array(chamberPoints.length);
    for(let index=0;index<chamberPoints.length;index+=3) {
      const result=toWorld([chamberPoints[index],chamberPoints[index+1],chamberPoints[index+2]]);
      if(!finiteTriple(result))throw new TypeError('The model-to-world transform returned invalid chamber cloud coordinates.');
      nextChamberPoints.set(result,index);
    }
    const mesh=model.isAggregate?new Float32Array():chamberMesh(model.chamber,toWorld);
    chamberVolumes=nextVolumes;
    worldPoints=nextPoints;pointCount=points.length/3;frameMode='single';
    failedCount=0;shellVertexCount=mesh.length/6;chamberPointCount=chamberPoints.length/3;
    gl.bindBuffer(gl.ARRAY_BUFFER,shellBuffer);gl.bufferData(gl.ARRAY_BUFFER,mesh,gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER,chamberPointBuffer);gl.bufferData(gl.ARRAY_BUFFER,nextChamberPoints,gl.STATIC_DRAW);
    for(const layer of Object.values(failureLayers)) {
      layer.mask=new Uint8Array(pointCount);layer.starts=new Float64Array(pointCount);layer.count=0;layer.lastNewPoint=-Infinity;
      gl.bindBuffer(gl.ARRAY_BUFFER,layer.buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(),gl.DYNAMIC_DRAW);
    }
    return {pointCount,chamberVertexCount:shellVertexCount,chamberPointCount,...(chamberVolumes.length?{chamberVolumeCount:chamberVolumes.length}:{})};
  }
  function setFrame(values,{animate=true}={}) {
    ensureAlive();
    const dual=!(values instanceof Uint8Array);
    const entries=dual?[['tf',values?.tf],['cf',values?.cf]]:[['single',values]];
    const updates=[];
    for(const [name,mask] of entries) {
      if(!(mask instanceof Uint8Array)||mask.length!==pointCount)throw new TypeError('Failure mask must be a Uint8Array matching the sample count.');
      let count=0,changed=false;
      for(let index=0;index<mask.length;index++) {
        if(mask[index]!==0&&mask[index]!==1)throw new TypeError('Failure masks must contain only zero or one.');
        count+=mask[index];changed ||= mask[index]!==failureLayers[name].mask[index];
      }
      updates.push({name,mask,count,changed});
    }
    const nextMode=dual?'dual':'single',time=now(),immediate=!animate||reducedMotion.matches;
    let changed=nextMode!==frameMode;
    for(const update of updates) {
      if(!update.changed)continue;
      changed=true;
      const layer=failureLayers[update.name],data=new Float32Array(update.count*4);
      let offset=0;layer.lastNewPoint=-Infinity;
      for(let index=0;index<pointCount;index++) {
        if(!update.mask[index])continue;
        if(!layer.mask[index])layer.starts[index]=immediate?time-fadeDuration:time;
        if(immediate)layer.starts[index]=Math.min(layer.starts[index],time-fadeDuration);
        layer.lastNewPoint=Math.max(layer.lastNewPoint,layer.starts[index]);
        data.set(worldPoints.subarray(index*3,index*3+3),offset);
        data[offset+3]=layer.starts[index]/1000;offset+=4;
      }
      layer.mask=update.mask.slice();layer.count=update.count;
      gl.bindBuffer(gl.ARRAY_BUFFER,layer.buffer);gl.bufferData(gl.ARRAY_BUFFER,data,gl.DYNAMIC_DRAW);
    }
    for(const name of dual?['single']:['tf','cf']) {
      const layer=failureLayers[name];
      if(!layer.count)continue;
      layer.mask=new Uint8Array(pointCount);layer.starts=new Float64Array(pointCount);layer.count=0;layer.lastNewPoint=-Infinity;
      gl.bindBuffer(gl.ARRAY_BUFFER,layer.buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(),gl.DYNAMIC_DRAW);
    }
    frameMode=nextMode;
    failedCount=dual?values.tf.reduce((count,value,index)=>count+(value||values.cf[index]?1:0),0):updates[0].count;
    return {pointCount,failedCount,changed,...(dual?{tfCount:failureLayers.tf.count,cfCount:failureLayers.cf.count}:{})};
  }
  function setState(next={}) {
    ensureAlive();
    const wasVisible=state.enabled&&state.visible;
    const updated={...state};
    for(const key of ['enabled','visible'])if(key in next)updated[key]=Boolean(next[key]);
    if('kind' in next) {
      if(!['tf','cf','all'].includes(next.kind))throw new TypeError('Failure kind must be tf, cf or all.');
      updated.kind=next.kind;
    }
    for(const key of ['pressureIndex','strengthIndex'])if(key in next)updated[key]=next[key];
    for(const [key,min,max] of [['pointSize',1,24],['chamberPointSize',1,24],['tensilePointSize',1,24],['shearPointSize',1,24],['opacity',0,1],['chamberOpacity',0,1],['tensileOpacity',0,1],['shearOpacity',0,1]])if(Number.isFinite(next[key]))updated[key]=clamp(next[key],min,max);
    if('color' in next)updated.color=next.color===null?null:parseColor(next.color,state.color);
    if('chamberColor' in next)updated.chamberColor=parseColor(next.chamberColor,state.chamberColor);
    for(const key of ['tensileColor','shearColor'])if(key in next)updated[key]=parseColor(next[key],state[key]);
    state=updated;
    if(!wasVisible&&state.enabled&&state.visible)sceneStart=now();
    return {enabled:state.enabled,visible:state.visible,pointCount,failedCount,...(frameMode==='dual'?{tfCount:failureLayers.tf.count,cfCount:failureLayers.cf.count}:{})};
  }
  function draw(matrix,camera,time,dpr=1) {
    const names=frameMode==='dual'?(state.kind==='all'?['cf','tf']:[state.kind==='cf'?'cf':'tf']):['single'];
    const failureDraws=names.map(name=>{
      const prefix=name==='tf'?'tensile':'shear';
      const dualMaterial=frameMode==='dual'&&state.kind==='all';
      return {layer:failureLayers[name],pointSize:dualMaterial?state[`${prefix}PointSize`]:state.pointSize,opacity:dualMaterial?state[`${prefix}Opacity`]:state.opacity,color:dualMaterial?state[`${prefix}Color`]:state.color||(state.kind==='cf'?[.77,.36,.20]:[.86,.51,.22])};
    });
    if(destroyed||!state.enabled||!state.visible||(!shellVertexCount&&!chamberPointCount&&!chamberVolumes.length&&!failureDraws.some(draw=>draw.layer.count)))return false;
    const immediate=Boolean(reducedMotion.matches),progress=immediate?1:clamp((time-sceneStart)/fadeDuration,0,1);
    const fade=progress*progress*(3-2*progress);
    gl.enable(gl.DEPTH_TEST);gl.depthMask(false);gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    if(chamberVolumes.length&&state.chamberOpacity>0&&fade>0) {
      const {attributes:a,uniforms:u}=volume;
      const worldRay=normalize([matrix[2],matrix[6],matrix[10]]);
      gl.useProgram(volume.program);gl.bindBuffer(gl.ARRAY_BUFFER,volumeBuffer);
      gl.enableVertexAttribArray(a.aPosition);gl.vertexAttribPointer(a.aPosition,3,gl.FLOAT,false,12,0);
      gl.disableVertexAttribArray(1);
      gl.uniformMatrix4fv(u.uMatrix,false,matrix);gl.uniform3fv(u.uColor,state.chamberColor);
      gl.uniform1f(u.uOpticalDepth,2.6*state.chamberOpacity*fade/chamberVolumes.length);
      gl.disable(gl.DEPTH_TEST);gl.enable(gl.CULL_FACE);
      for(const member of chamberVolumes) {
        gl.cullFace(member.determinant>0?gl.BACK:gl.FRONT);
        gl.uniformMatrix4fv(u.uVolume,false,member.matrix);
        gl.uniform3fv(u.uRay,member.inverseRows.map(row=>dot(row,worldRay)));
        gl.drawArrays(gl.TRIANGLES,0,36);
      }
      gl.enable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);
    }
    if(shellVertexCount&&state.chamberOpacity>0&&fade>0) {
      const {attributes:a,uniforms:u}=shell;
      gl.useProgram(shell.program);gl.bindBuffer(gl.ARRAY_BUFFER,shellBuffer);
      gl.enableVertexAttribArray(a.aPosition);gl.vertexAttribPointer(a.aPosition,3,gl.FLOAT,false,24,0);
      gl.enableVertexAttribArray(a.aNormal);gl.vertexAttribPointer(a.aNormal,3,gl.FLOAT,false,24,12);
      gl.uniformMatrix4fv(u.uMatrix,false,matrix);gl.uniform3fv(u.uCamera,camera);gl.uniform3fv(u.uColor,state.chamberColor);
      gl.enable(gl.CULL_FACE);
      for(const [depth,opacity] of [[gl.GREATER,.76],[gl.LEQUAL,1]]) {
        gl.depthFunc(depth);gl.cullFace(gl.FRONT);gl.uniform1f(u.uOpacity,state.chamberOpacity*fade*opacity*.42);
        gl.drawArrays(gl.TRIANGLES,0,shellVertexCount);
        gl.cullFace(gl.BACK);gl.uniform1f(u.uOpacity,state.chamberOpacity*fade*opacity);
        gl.drawArrays(gl.TRIANGLES,0,shellVertexCount);
      }
    }
    for(const {layer,pointSize,opacity,color} of failureDraws) {
      if(!layer.count||opacity<=0||fade<=0)continue;
      const {attributes:a,uniforms:u}=particles;
      gl.useProgram(particles.program);gl.bindBuffer(gl.ARRAY_BUFFER,layer.buffer);
      gl.enableVertexAttribArray(a.aPosition);gl.vertexAttribPointer(a.aPosition,3,gl.FLOAT,false,16,0);
      gl.enableVertexAttribArray(a.aStart);gl.vertexAttribPointer(a.aStart,1,gl.FLOAT,false,16,12);
      gl.uniformMatrix4fv(u.uMatrix,false,matrix);gl.uniform1f(u.uTime,time/1000);gl.uniform1f(u.uImmediate,immediate?1:0);
      gl.uniform1f(u.uSize,Math.min(maximumPointSize,pointSize*(Number.isFinite(dpr)&&dpr>0?dpr:1)));
      gl.uniform3fv(u.uColor,color);
      gl.disable(gl.CULL_FACE);
      for(const [depth,visibility] of [[gl.GREATER,.82],[gl.LEQUAL,1]]) {
        gl.depthFunc(depth);gl.uniform1f(u.uOpacity,opacity*fade*visibility);gl.drawArrays(gl.POINTS,0,layer.count);
      }
    }
    if(chamberPointCount&&state.chamberOpacity>0&&fade>0) {
      const {attributes:a,uniforms:u}=particles;
      gl.useProgram(particles.program);gl.bindBuffer(gl.ARRAY_BUFFER,chamberPointBuffer);
      gl.enableVertexAttribArray(a.aPosition);gl.vertexAttribPointer(a.aPosition,3,gl.FLOAT,false,12,0);
      gl.disableVertexAttribArray(a.aStart);gl.vertexAttrib1f(a.aStart,0);
      gl.uniformMatrix4fv(u.uMatrix,false,matrix);gl.uniform1f(u.uTime,time/1000);gl.uniform1f(u.uImmediate,1);
      gl.uniform1f(u.uSize,Math.min(maximumPointSize,state.chamberPointSize*(Number.isFinite(dpr)&&dpr>0?dpr:1)));
      gl.uniform3fv(u.uColor,state.chamberColor);gl.disable(gl.CULL_FACE);
      for(const [depth,opacity] of [[gl.GREATER,.76],[gl.LEQUAL,1]]) {
        gl.depthFunc(depth);gl.uniform1f(u.uOpacity,state.chamberOpacity*fade*opacity);gl.drawArrays(gl.POINTS,0,chamberPointCount);
      }
    }
    gl.depthFunc(gl.LESS);gl.depthMask(false);gl.disable(gl.CULL_FACE);gl.disable(gl.BLEND);
    return !immediate&&(progress<1||failureDraws.some(({layer,opacity})=>layer.count>0&&opacity>0&&time-layer.lastNewPoint<fadeDuration));
  }
  return {setModel,setFrame,setState,draw,destroy};
}
