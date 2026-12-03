const subtract=(a,b)=>a.map((value,index)=>value-b[index]);
const dot=(a,b)=>a.reduce((sum,value,index)=>sum+value*b[index],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const finiteTriple=value=>value?.length===3&&Array.from(value).every(Number.isFinite);

export function chamberVolume(chamber,toWorld) {
  const {center,radii,angleDegrees=0}=chamber||{};
  if(!finiteTriple(center)||!finiteTriple(radii)||radii.some(value=>value<=0)||!Number.isFinite(angleDegrees))throw new TypeError('Chamber volumes require finite centers, positive radii and a finite rotation.');
  const angle=angleDegrees*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
  const offsets=[[radii[0]*cos,radii[0]*sin,0],[-radii[1]*sin,radii[1]*cos,0],[0,0,radii[2]]];
  const worldCenter=toWorld(center);
  const axes=offsets.map(offset=>{
    const high=toWorld(center.map((value,index)=>value+offset[index]));
    const low=toWorld(center.map((value,index)=>value-offset[index]));
    if(!finiteTriple(high)||!finiteTriple(low))throw new TypeError('Invalid chamber volume coordinate transform.');
    return subtract(high,low).map(value=>value/2);
  });
  if(!finiteTriple(worldCenter))throw new TypeError('Invalid chamber volume center transform.');
  const cofactors=[cross(axes[1],axes[2]),cross(axes[2],axes[0]),cross(axes[0],axes[1])];
  const determinant=dot(axes[0],cofactors[0]);
  if(!Number.isFinite(determinant)||Math.abs(determinant)<1e-24)throw new TypeError('The coordinate transform collapses a chamber volume.');
  const inverseRows=cofactors.map(row=>row.map(value=>value/determinant));
  const matrix=new Float32Array([...axes[0],0,...axes[1],0,...axes[2],0,...worldCenter,1]);
  return {center:Array.from(worldCenter),axes,inverseRows,matrix,determinant};
}

export function chamberRayThickness(origin,direction) {
  const length=Math.hypot(...direction);
  if(!finiteTriple(origin)||!finiteTriple(direction)||length<1e-14)throw new TypeError('A finite nonzero chamber ray is required.');
  const ray=direction.map(value=>value/length);
  const along=dot(origin,ray);
  const closest=origin.map((value,index)=>value-along*ray[index]);
  return Math.sqrt(Math.max(0,1-dot(closest,closest)));
}

export function chamberOpticalAlpha(thickness,opacity,memberCount) {
  if(!Number.isFinite(thickness)||thickness<0||!Number.isFinite(opacity)||opacity<0||opacity>1||!Number.isInteger(memberCount)||memberCount<1)throw new TypeError('Invalid chamber optical parameters.');
  return 1-Math.exp(-2.6*opacity*thickness/memberCount);
}

const corners=[[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]];
export const chamberVolumeProxy=new Float32Array([[0,3,2,1],[4,5,6,7],[0,4,7,3],[1,2,6,5],[0,1,5,4],[3,7,6,2]].flatMap(([a,b,c,d])=>[a,b,c,a,c,d].flatMap(index=>corners[index])));

export const chamberVolumeVertex=`
  attribute vec3 aPosition;
  uniform mat4 uMatrix;
  uniform mat4 uVolume;
  varying vec3 vLocal;
  void main(){
    vLocal=aPosition;
    gl_Position=uMatrix*uVolume*vec4(aPosition,1.0);
  }
`;

export const chamberVolumeFragment=`
  precision highp float;
  uniform vec3 uRay;
  uniform vec3 uColor;
  uniform float uOpticalDepth;
  varying vec3 vLocal;
  void main(){
    vec3 ray=normalize(uRay);
    vec3 closest=vLocal-dot(vLocal,ray)*ray;
    float radiusSquared=dot(closest,closest);
    if(radiusSquared>=1.0)discard;
    float thickness=sqrt(max(0.0,1.0-radiusSquared));
    float alpha=1.0-exp(-uOpticalDepth*thickness);
    gl_FragColor=vec4(uColor,alpha);
  }
`;
