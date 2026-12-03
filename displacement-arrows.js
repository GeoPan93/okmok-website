/** Translucent 3D surfaces, sharing the terrain camera and depth buffer. */
import { sceneDisplacement } from './station-displacement.js';
import { ARROW_DEFAULTS } from './arrow-appearance.js';

const dot = (a,b) => a.reduce((sum,v,i) => sum+v*b[i],0);
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit = a => { const n=Math.hypot(...a);return a.map(v=>v/n); };
const ease = t => 1-Math.pow(1-t,4);

/** A bevelled plate. Longitudinal endpoints remain EXACTLY anchor and anchor+delta.
 * Width/thickness are decorative dimensions; neither can rotate or lengthen data.
 * Each vertex remains xyz + normal xyz, shared with the independent ENU audit.
 */
export function arrowMesh(anchor, delta, appearance={}) {
  const length=Math.hypot(...delta);
  if(!(length>1e-9))return new Float32Array();
  const axis=unit(delta);
  const u=Math.abs(axis[1])>.9?[1,0,0]:unit(cross(axis,[0,1,0]));
  const n=unit(cross(u,axis));
  const width=appearance.width??1,thickness=appearance.thickness??1;
  const shaft=Math.min(.0115,length*.12)*width,head=Math.min(.035,length*.32)*width;
  const shoulder=length-Math.min(.085,length*.38);
  const depth=Math.min(.0048,length*.045)*thickness;
  const bevel=Math.min(depth*.7,length*.035);
  // Counterclockwise silhouette in (width, longitudinal) coordinates.
  const outer=[[-shaft,0],[shaft,0],[shaft,shoulder],[head,shoulder],[0,length],[-head,shoulder],[-shaft,shoulder]];
  const inner=outer.map(([x,y],i)=>[x*.88,i<2?bevel:i===4?length-bevel:y]);
  const point=(p,z)=>anchor.map((v,i)=>v+u[i]*p[0]+axis[i]*p[1]+n[i]*z);
  const out=[];
  function triangle(a,b,c,na,nb=na,nc=na){
    const normal=cross(b.map((v,i)=>v-a[i]),c.map((v,i)=>v-a[i]));
    if(dot(normal,na.map((v,i)=>v+nb[i]+nc[i]))<0){[b,c]=[c,b];[nb,nc]=[nc,nb];}
    out.push(...a,...na,...b,...nb,...c,...nc);
  }
  for(const side of [-1,1]) {
    const faceNormal=n.map(v=>v*side),face=inner.map(p=>point(p,side*depth*.5));
    triangle(face[0],face[1],face[2],faceNormal);triangle(face[0],face[2],face[6],faceNormal);
    triangle(face[3],face[4],face[5],faceNormal);
    for(let i=0;i<outer.length;i++){
      const j=(i+1)%outer.length,a=point(outer[i],i===4?0:side*depth*.24),b=point(outer[j],j===4?0:side*depth*.24);
      const edge=[outer[j][0]-outer[i][0],outer[j][1]-outer[i][1]];
      const outward=unit(u.map((v,k)=>v*edge[1]-axis[k]*edge[0]));
      const rimNormal=unit(outward.map((v,k)=>v*.7+faceNormal[k]*.7));
      triangle(a,b,face[j],rimNormal);triangle(a,face[j],face[i],rimNormal);
    }
  }
  // Real side walls are visible from above and from oblique angles. The apex
  // tapers to the exact signed displacement endpoint; no camera-facing proxy.
  for(let i=0;i<outer.length;i++){
    const j=(i+1)%outer.length;
    const edge=[outer[j][0]-outer[i][0],outer[j][1]-outer[i][1]];
    const outward=unit(u.map((v,k)=>v*edge[1]-axis[k]*edge[0]));
    const a=point(outer[i],i===4?0:-depth*.24),b=point(outer[j],j===4?0:-depth*.24);
    const c=point(outer[j],j===4?0:depth*.24),d=point(outer[i],i===4?0:depth*.24);
    triangle(a,b,c,outward);triangle(a,c,d,outward);
  }
  return new Float32Array(out);
}

export function createDisplacementArrows(gl, unitsPerMm, reducedMotion) {
  const shaders=[];
  const compile=(type,source)=>{
    const shader=gl.createShader(type);shaders.push(shader);
    gl.shaderSource(shader,source);gl.compileShader(shader);
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  };
  const program=gl.createProgram();
  gl.attachShader(program,compile(gl.VERTEX_SHADER,`
    attribute vec3 aPosition;attribute vec3 aNormal;uniform mat4 uMatrix;
    varying vec3 vPosition;varying vec3 vNormal;
    void main(){vPosition=aPosition;vNormal=aNormal;gl_Position=uMatrix*vec4(aPosition,1.0);}
  `));
  gl.attachShader(program,compile(gl.FRAGMENT_SHADER,`
    precision highp float;
    varying vec3 vPosition;varying vec3 vNormal;
    uniform vec3 uCamera,uColorStart,uColorMid,uColorEnd,uAnchor,uAxis,uAcross;
    uniform float uOpacity,uLength,uTime,uFlowSpeed,uFlowStrength,uIridescence;
    void main(){
      vec3 n=normalize(vNormal),eye=normalize(uCamera-vPosition);
      vec3 light=normalize(vec3(-.45,1.0,.65));
      float s=clamp(dot(vPosition-uAnchor,uAxis)/uLength,0.0,1.0);
      float across=dot(vPosition-uAnchor,uAcross)/max(uLength,.001);
      float rim=pow(1.0-abs(dot(n,eye)),2.4);
      float diffuse=abs(dot(n,light));
      float facet=1.0-abs(dot(n,normalize(cross(uAcross,uAxis))));
      float shine=pow(abs(dot(n,normalize(light+eye))),38.0);
      vec3 gradient=mix(mix(uColorStart,uColorMid,smoothstep(0.0,.54,s)),uColorEnd,smoothstep(.45,1.0,s));
      // Constant phase travels toward increasing s: ROOT -> TIP, including subsidence.
      float phase=s*3.0-uTime*uFlowSpeed;
      float band=pow(.5+.5*cos(6.2831853*(phase+across*.7)),10.0);
      float ribbon=pow(.5+.5*cos(6.2831853*(s*1.3-uTime*uFlowSpeed*.5-across*1.8)),4.0);
      vec3 pearl=.5+.5*cos(6.2831853*(vec3(.03,.35,.66)+s*.26+rim*.16+across*.35-uTime*uFlowSpeed*.09));
      vec3 color=mix(gradient,pearl,uIridescence*(.10+.22*rim+.16*band));
      // Preserve a clear center while the actual side/bevel holds colored contrast.
      // A glass edge darkens in its own hue, never with a black outline.
      color=mix(color,gradient*.72,facet*.42);
      color=mix(color,vec3(.97,.995,1.0),.035+.07*diffuse+.10*rim);
      color=mix(color,vec3(1.0),min(.72,shine*.42+uFlowStrength*(band*.48+ribbon*.08)));
      float alpha=uOpacity*(.52+.30*facet+.12*rim+.10*diffuse+uFlowStrength*band*.18+shine*.08);
      gl_FragColor=vec4(color,clamp(alpha,0.0,.96));
    }
  `));
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));
  const position=gl.getAttribLocation(program,'aPosition'),normal=gl.getAttribLocation(program,'aNormal');
  const uniforms=Object.fromEntries(['uMatrix','uCamera','uColorStart','uColorMid','uColorEnd','uOpacity','uAnchor','uAxis','uAcross','uLength','uTime','uFlowSpeed','uFlowStrength','uIridescence'].map(k=>[k,gl.getUniformLocation(program,k)]));
  let appearance=structuredClone(ARROW_DEFAULTS);
  // One material program shared by the entire network. Each site owns only its
  // anchor, signed displacements and two small retained geometry buffers.
  const records=new Map(),kinds=['horizontal','vertical'];
  function release(record){for(const buffer of Object.values(record.buffers))gl.deleteBuffer(buffer);}
  function rebuild(record) {
    for(const kind of kinds){
      record.meshes[kind]=record.current[kind]?arrowMesh(record.anchor,record.current[kind],appearance[kind]):new Float32Array();
      gl.bindBuffer(gl.ARRAY_BUFFER,record.buffers[kind]);
      gl.bufferData(gl.ARRAY_BUFFER,record.meshes[kind],gl.DYNAMIC_DRAW);
    }
  }
  function sample(record,time) {
    if(!record.moving)return;
    const t=reducedMotion.matches?1:Math.max(0,Math.min(1,(time-record.start)/950));
    for(const kind of kinds){
      const progress=ease(Math.min(1,t/(kind==='vertical'?1:.88)));
      record.current[kind]=record.to[kind]?.map(value=>value*progress)??null;
    }
    if(t>=1){record.current={...record.to};record.moving=false;}
    rebuild(record);
  }
  function setMany(entries=[],{animate=true}={}) {
    const keep=new Set(),now=performance.now();
    for(const {vector,point} of entries||[]){
      if(!vector?.stationId||!Array.isArray(point)||point.length!==3||!point.every(Number.isFinite))continue;
      if(!Number.isFinite(vector.horizontalMm)&&!Number.isFinite(vector.upMm))continue;
      const id=vector.stationId;
      if(keep.has(id))continue;
      keep.add(id);
      // The selected cutoff may advance without a new observation. Key geometry
      // by actual component sources; explicit null means that component is absent.
      // Only legacy exact-date vectors fall back to their single epoch/row.
      const source=(field,fallback)=>vector[field]===undefined?fallback:vector[field];
      const key=JSON.stringify([
        source('horizontalDate',vector.date),source('horizontalRowIndex',vector.rowIndex),
        source('verticalDate',vector.date),source('verticalRowIndex',vector.rowIndex),
        // Changing the interval establishes a new zero point even if the
        // observation and numerical displacement happen to stay identical.
        vector.referenceDate,vector.referenceRowIndex,vector.intervalStart,vector.intervalEnd,
        vector.eastMm,vector.northMm,vector.upMm,...point,
      ]);
      let record=records.get(id);
      if(record?.key===key){
        record.vector=vector;
        // Scrubbing can begin while the first appearance is still growing.
        // Snap even an unchanged epoch to its real endpoint in that case.
        if(!animate&&record.moving){record.moving=false;record.current={...record.to};rebuild(record);}
        continue;
      }
      if(!record){
        record={buffers:{horizontal:gl.createBuffer(),vertical:gl.createBuffer()},meshes:{}};
        records.set(id,record);
      }
      record.key=key;record.vector=vector;record.anchor=point.map((v,i)=>v+(i===1?.001:0));
      record.to=sceneDisplacement(vector,unitsPerMm*appearance.scale);record.start=now;
      record.moving=animate&&!reducedMotion.matches&&kinds.some(kind=>record.to[kind]&&Math.hypot(...record.to[kind])>1e-9);
      // A date update never retains or blends the preceding direction.
      // Instant scrub updates show the exact new observation on the first frame.
      record.current=record.moving?{horizontal:null,vertical:null}:{...record.to};
      rebuild(record);
    }
    for(const [id,record] of records)if(!keep.has(id)){release(record);records.delete(id);}
  }
  return {
    setAppearance(value) {
      if(JSON.stringify(value)===JSON.stringify(appearance))return;
      const old=appearance;appearance=value;
      const scaleChanged=old.scale!==value.scale;
      const geometryChanged=scaleChanged||kinds.some(kind=>old[kind].width!==value[kind].width||old[kind].thickness!==value[kind].thickness);
      for(const record of records.values()){
        if(scaleChanged){
          record.to=sceneDisplacement(record.vector,unitsPerMm*appearance.scale);
          for(const kind of kinds)record.current[kind]=record.current[kind]?.map(v=>v*appearance.scale/old.scale)??null;
        }
        if(geometryChanged)rebuild(record);
      }
    },
    set(vector,point){setMany(vector&&point?[{vector,point}]:[]);},
    setMany,
    draw(matrix,camera,time,visible,pitch,pixelRatio=1) {
      if(!visible||!records.size)return false;
      gl.useProgram(program);
      gl.uniformMatrix4fv(uniforms.uMatrix,false,matrix);gl.uniform3fv(uniforms.uCamera,camera);
      gl.enable(gl.BLEND);gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
      gl.enable(gl.CULL_FACE);gl.cullFace(gl.BACK);gl.depthMask(false);
      let active=false;
      for(const record of records.values()){
        sample(record,time);active ||= record.moving;
        const {anchor,current,meshes}=record;
        for(const kind of kinds) {
          const mesh=meshes[kind];if(!mesh.length)continue;
          gl.bindBuffer(gl.ARRAY_BUFFER,record.buffers[kind]);
          gl.enableVertexAttribArray(position);gl.vertexAttribPointer(position,3,gl.FLOAT,false,24,0);
          gl.enableVertexAttribArray(normal);gl.vertexAttribPointer(normal,3,gl.FLOAT,false,24,12);
          const a=appearance[kind],axis=unit(current[kind]);
          const across=Math.abs(axis[1])>.9?[1,0,0]:unit(cross(axis,[0,1,0]));
          gl.uniform3fv(uniforms.uAnchor,anchor);gl.uniform3fv(uniforms.uAxis,axis);gl.uniform3fv(uniforms.uAcross,across);
          gl.uniform1f(uniforms.uLength,Math.hypot(...current[kind]));
          for(const [key,value] of Object.entries({uColorStart:a.colorStart,uColorMid:a.colorMid,uColorEnd:a.colorEnd}))gl.uniform3fv(uniforms[key],value);
          gl.uniform1f(uniforms.uTime,reducedMotion.matches?0:time/1000);
          gl.uniform1f(uniforms.uFlowSpeed,a.flowSpeed);gl.uniform1f(uniforms.uFlowStrength,a.flowStrength);gl.uniform1f(uniforms.uIridescence,a.iridescence);
          active ||= !reducedMotion.matches&&a.flowSpeed>0&&(a.flowStrength>0||a.iridescence>0);
          // Terrain depth is shared across all sites; below-ground portions stay faint.
          gl.depthFunc(gl.GREATER);gl.uniform1f(uniforms.uOpacity,.40*a.opacity);gl.drawArrays(gl.TRIANGLES,0,mesh.length/6);
          gl.depthFunc(gl.LEQUAL);gl.uniform1f(uniforms.uOpacity,a.opacity);gl.drawArrays(gl.TRIANGLES,0,mesh.length/6);
        }
      }
      gl.depthFunc(gl.LESS);gl.depthMask(true);gl.disable(gl.CULL_FACE);gl.disable(gl.BLEND);
      return active;
    },
    destroy(){for(const record of records.values())release(record);records.clear();gl.deleteProgram(program);for(const shader of shaders)gl.deleteShader(shader);},
  };
}
