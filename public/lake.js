// 《发如雪》意境 · 纯程序化国风古筝与洞箫声景合成器（E 羽五声音阶，100% 原生 Web Audio API）
let audioCtx = null, soundEnabled = false, windGain = null, windSource = null, lastHoverAudio = 0;
const E_YU_SCALE = [329.63, 392.00, 440.00, 493.88, 587.33, 659.25, 783.99]; // E4, G4, A4, B4, D5, E5, G5
const E_YU_BASS = { E3: 164.81, B3: 246.94, B4: 493.88, D5: 587.33, E5: 659.25, G5: 783.99 };

function ensureAudio() {
  if (audioCtx) return audioCtx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  audioCtx = new AC();
  return audioCtx;
}

function noiseBuffer(ac, seconds = 2) {
  const len = Math.floor(ac.sampleRate * seconds);
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  return buf;
}

function startWind() {
  const ac = ensureAudio();
  if (!ac || windSource) return;
  const src = ac.createBufferSource();
  src.buffer = noiseBuffer(ac, 3); src.loop = true;
  const filter = ac.createBiquadFilter();
  filter.type = 'bandpass'; filter.frequency.value = 340; filter.Q.value = 0.9;
  const gain = ac.createGain();
  gain.gain.value = 0.0001;
  src.connect(filter); filter.connect(gain); gain.connect(ac.destination);
  src.start();
  gain.gain.setTargetAtTime(0.013, ac.currentTime, 0.4);
  windSource = src; windGain = gain;
}

function stopWind() {
  if (audioCtx && windGain) windGain.gain.setTargetAtTime(0.0001, audioCtx.currentTime, 0.18);
}

// 古筝丝弦拨弦（基频 + 2x/3x 高频泛音瞬态 + 低通衰减 + 立体声声像）
function pluckGuzheng(freq, { pan = 0, amp = 0.055, dur = 1.4, delay = 0 } = {}) {
  if (!soundEnabled || document.hidden) return;
  const ac = ensureAudio();
  if (!ac) return;
  const t0 = ac.currentTime + delay;

  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(Math.min(freq * 5.2, 6800), t0);
  lp.frequency.exponentialRampToValueAtTime(Math.max(freq * 1.35, 260), t0 + dur * 0.65);

  const out = ac.createStereoPanner ? ac.createStereoPanner() : null;
  if (out) {
    out.pan.setValueAtTime(Math.max(-0.85, Math.min(0.85, pan)), t0);
    lp.connect(out);
    out.connect(ac.destination);
  } else {
    lp.connect(ac.destination);
  }

  for (const [mult, weight, d] of [[1, 1.0, dur], [2, 0.42, dur * 0.6], [3, 0.18, dur * 0.35]]) {
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = mult === 1 ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(freq * mult, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(amp * weight, t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
    osc.connect(g); g.connect(lp);
    osc.start(t0); osc.stop(t0 + d + 0.04);
  }
}

// 洞箫幽咽长音（双正弦 + 5.2Hz 颤音 + 带通气流噪声，慢起音 0.25s，长释音 1.4s）
function playXiao(fromFreq, toFreq, { amp = 0.038, hold = 0.45, delay = 0 } = {}) {
  if (!soundEnabled || document.hidden) return;
  const ac = ensureAudio();
  if (!ac) return;
  const t0 = ac.currentTime + delay;
  const total = 0.25 + hold + 1.4;

  const master = ac.createGain();
  master.gain.setValueAtTime(0.0001, t0);
  master.gain.linearRampToValueAtTime(amp, t0 + 0.25);
  master.gain.setValueAtTime(amp * 0.9, t0 + 0.25 + hold);
  master.gain.exponentialRampToValueAtTime(0.0001, t0 + total);
  master.connect(ac.destination);

  const lfo = ac.createOscillator();
  const lfoDepth = ac.createGain();
  lfo.frequency.value = 5.2;
  lfoDepth.gain.value = 3.6;
  lfo.connect(lfoDepth);
  lfo.start(t0); lfo.stop(t0 + total + 0.05);

  for (const [detune, weight] of [[0, 1.0], [1.8, 0.35]]) {
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(fromFreq + detune, t0);
    osc.frequency.exponentialRampToValueAtTime(toFreq + detune, t0 + 0.38);
    lfoDepth.connect(osc.frequency);
    g.gain.value = weight;
    osc.connect(g); g.connect(master);
    osc.start(t0); osc.stop(t0 + total + 0.05);
  }

  // 轻微带通气流噪声
  const breath = ac.createBufferSource();
  breath.buffer = noiseBuffer(ac, Math.min(2.5, total));
  const bp = ac.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.setValueAtTime(toFreq * 2.1, t0); bp.Q.value = 4.2;
  const bg = ac.createGain(); bg.gain.value = 0.16;
  breath.connect(bp); bp.connect(bg); bg.connect(master);
  breath.start(t0); breath.stop(t0 + total);
}

export const sound = {
  isEnabled: () => soundEnabled,
  toggle() {
    const ac = ensureAudio();
    if (!ac) return false;
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    soundEnabled = !soundEnabled;
    if (soundEnabled && !document.hidden) {
      startWind();
      // 《发如雪》四音古筝前奏动机：B4 → D5 → E5 → B4（间距 180ms）
      [E_YU_BASS.B4, E_YU_BASS.D5, E_YU_BASS.E5, E_YU_BASS.B4].forEach((f, idx) => {
        pluckGuzheng(f, { pan: -0.25 + idx * 0.18, amp: 0.052, dur: 1.5, delay: idx * 0.18 });
      });
    } else {
      stopWind();
    }
    return soundEnabled;
  },
  syncVisibility() {
    if (!audioCtx || !windGain) return;
    if (document.hidden || !soundEnabled) stopWind();
    else windGain.gain.setTargetAtTime(0.013, audioCtx.currentTime, 0.25);
  },
  // 悬停水下墨玉节点：120ms 节流 + 立体声声像
  playHoverNode(index, normX = 0.5) {
    if (!soundEnabled || document.hidden) return;
    const now = performance.now();
    if (now - lastHoverAudio < 120) return;
    lastHoverAudio = now;
    const freq = E_YU_SCALE[(index + 2) % E_YU_SCALE.length];
    pluckGuzheng(freq, { pan: (normX - 0.5) * 1.4, amp: 0.042, dur: 1.25 });
    return true;
  },
  // 破水刮奏 Glissando（G5 → E3，320ms）+ 低频水滴落湖声
  playSplash() {
    if (!soundEnabled || document.hidden) return;
    const ac = ensureAudio();
    if (!ac) return;
    const gliss = [E_YU_BASS.G5, E_YU_BASS.E5, E_YU_BASS.D5, E_YU_BASS.B4, 440.0, 392.0, 329.63, E_YU_BASS.B3, E_YU_BASS.E3];
    gliss.forEach((f, i) => {
      pluckGuzheng(f, { pan: 0.35 - i * 0.08, amp: 0.036, dur: 0.9, delay: i * 0.036 });
    });

    const now = ac.currentTime;
    const osc = ac.createOscillator(), oscGain = ac.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(62, now + 0.28);
    oscGain.gain.setValueAtTime(0.001, now);
    oscGain.gain.linearRampToValueAtTime(0.09, now + 0.02);
    oscGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
    osc.connect(oscGain); oscGain.connect(ac.destination);
    osc.start(now); osc.stop(now + 0.36);
  },
  // 真言浮出水面 / 棱镜折射完成：E3 + B3 + E5 + G5 古筝和弦 + 洞箫 B4 → E5 滑音收束
  playPrismChord() {
    if (!soundEnabled || document.hidden) return;
    [E_YU_BASS.E3, E_YU_BASS.B3, E_YU_BASS.E5, E_YU_BASS.G5].forEach((f, i) => {
      pluckGuzheng(f, { pan: -0.3 + i * 0.2, amp: 0.048, dur: 1.8, delay: i * 0.055 });
    });
    playXiao(E_YU_BASS.B4, E_YU_BASS.E5, { amp: 0.034, hold: 0.45, delay: 0.14 });
  }
};

// 宣纸上的山石、枯柳、亭子与余舟只在窗口改变尺寸时重绘。水墨、粒子与雪使用独立画布。
const byId = id => document.getElementById(id);
const canvas = byId('snow-canvas'), ctx = canvas.getContext('2d');
const mountains = document.createElement('canvas');
const ink = byId('ink'), bank = document.createElement('canvas');
const motion = matchMedia('(prefers-reduced-motion: reduce)');

const vertex = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}`;

// WebGL2：实时波浪水面线 + 菲涅尔高光 + 4-octave Domain Warping + 丁达尔体积光 + 胭脂朱砂墨花
const fragment = `#version 300 es
precision highp float;
uniform vec2 size, mouse, velocity, hook;
uniform float time, bloom;
out vec4 color;

vec3 mod289(vec3 x){return x-floor(x*(1./289.))*289.;}
vec2 mod289(vec2 x){return x-floor(x*(1./289.))*289.;}
vec3 permute(vec3 x){return mod289(((x*34.)+1.)*x);}

float snoise(vec2 v){
  const vec4 C=vec4(.211324865405187,.366025403784439,-.577350269189626,.024390243902439);
  vec2 i=floor(v+dot(v,C.yy));
  vec2 x0=v-i+dot(i,C.xx);
  vec2 i1=(x0.x>x0.y)?vec2(1.,0.):vec2(0.,1.);
  vec4 x12=x0.xyxy+C.xxzz;
  x12.xy-=i1;
  i=mod289(i);
  vec3 p=permute(permute(i.y+vec3(0.,i1.y,1.))+i.x+vec3(0.,i1.x,1.));
  vec3 m=max(.5-vec3(dot(x0,x0),dot(x12.xy,x12.xy),dot(x12.zw,x12.zw)),0.);
  m=m*m; m=m*m;
  vec3 x=2.*fract(p*C.www)-1.;
  vec3 h=abs(x)-.5;
  vec3 ox=floor(x+.5);
  vec3 a0=x-ox;
  m*=1.79284291400159-.85373472095314*(a0*a0+h*h);
  vec3 g;
  g.x=a0.x*x0.x+h.x*x0.y;
  g.yz=a0.yz*x12.xz+h.yz*x12.yw;
  return 130.*dot(m,g);
}

float hash12(vec2 p){
  vec3 p3=fract(vec3(p.xyx)*.1031);
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.x+p3.y)*p3.z);
}

float waterHorizon(float x, float t, vec2 m, vec2 vel){
  float wave=.0042*sin(x*9.+t*1.25)+.0024*sin(x*19.-t*1.85)+.0014*cos(x*33.+t*2.6);
  float swell=exp(-38.*pow(x-m.x,2.))*clamp(vel.y*.02,-.012,.012);
  return .48+wave+swell;
}

void main(){
  vec2 uv=gl_FragCoord.xy/size;
  uv.y=1.-uv.y;
  float h=waterHorizon(uv.x, time, mouse, velocity);
  vec3 sky=mix(vec3(.86,.875,.855),vec3(.976,.968,.945),smoothstep(0.,.48,uv.y));
  vec3 c=sky;

  if(uv.y>h){
    float depth=clamp((uv.y-h)/(1.-h),0.,1.);
    vec2 p=uv*vec2(1.4,4.5);
    p.x-=time*.014;
    float bend=.12*snoise(p*.78);
    float silk=snoise(vec2(p.x*.85,p.y*2.8+bend));
    float veil=snoise(vec2(p.x*.58,p.y*1.4+bend));
    vec3 shallow=vec3(.285,.342,.335);
    vec3 soot=vec3(.064,.080,.080);
    c=mix(shallow,soot,smoothstep(0.,.95,depth));
    c+=vec3(.018,.022,.020)*(silk+.38*veil)*(1.-.68*depth);
    float reflection=(1.-smoothstep(0.,.15,depth))*(.48+.065*silk);
    c=mix(c,vec3(.85,.87,.84),reflection);
    vec2 delta=(uv-hook)*vec2(size.x/size.y,1.);
    c+=vec3(.14,.048,.036)*exp(-dot(delta,delta)*95.)*bloom;

  }

  float fresnel=exp(-abs(uv.y-h)*165.);
  c=mix(c,vec3(.88,.91,.89),.46*fresnel);

  color=vec4(c+(hash12(gl_FragCoord.xy)-.5)*.013,1.);
}`;

function gpu() {
  const gl = ink.getContext('webgl2',{alpha:false,antialias:false,powerPreference:'low-power'});
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type,code] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
    const shader=gl.createShader(type); gl.shaderSource(shader,code); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) return null;
    gl.attachShader(program,shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const [size,mouse,velocity,hook,time,bloom]=['size','mouse','velocity','hook','time','bloom'].map(key=>gl.getUniformLocation(program,key));
  return (t, hx, hy, bl)=>{
    gl.viewport(0,0,ink.width,ink.height);
    gl.uniform2f(size,ink.width,ink.height);
    gl.uniform2f(mouse,px/w,py/h);
    gl.uniform2f(velocity,vx/100,vy/100);
    gl.uniform2f(hook,hx/w,hy/h);
    gl.uniform1f(time,t);
    gl.uniform1f(bloom,bl);
    gl.drawArrays(gl.TRIANGLES,0,3);
  };
}

let paintGPU=gpu(), w=1,h=1,px=0,py=0,vx=0,vy=0;
ink.dataset.renderer=paintGPU?'webgl2':'canvas2d';
let points=[],nodes=[],active,hoverNode,lastSoundNode=null,castStart=-Infinity,castOrigin,homeItems,homeClick,frame,last=0;
export const castDuration=900;
let splashes=[], snowRipples=[];
let prismPanel=null, caseGroups=0;

function horizonY(x, t) {
  const nx = x / Math.max(w, 1);
  const swell=Math.exp(-38*(nx-px/w)**2)*Math.max(-.012,Math.min(.012,vy*.0002));
  return h * (0.48 + swell + 0.0042 * Math.sin(nx * 9 + t * 1.25) + 0.0024 * Math.sin(nx * 19 - t * 1.85) + 0.0014 * Math.cos(nx * 33 + t * 2.6));
}

function path(c,pts,fill,stroke,width=1) {
  c.beginPath(); c.moveTo(...pts[0]); for(const p of pts.slice(1)) c.lineTo(...p);
  if(fill){c.closePath();c.fillStyle=fill;c.fill();}
  if(stroke){c.strokeStyle=stroke;c.lineWidth=width;c.stroke();}
}

const rodTip = {x:0,y:0};
const kanshan = Object.fromEntries(['tail','body','feet','face','paws'].map(part => [
  part, new Path2D(byId('kanshan-'+part).getAttribute('d'))
]));

// 三脊共用宣纸底色；山腰的云以擦墨留白画出，透出当帧雪空。
function paintMountains(c, shore) {
  const ridges = [
    [[0,.52],[.055,.78],[.092,.73],[.14,.88],[.17,.69],[.20,.74],[.26,.49],[.32,.53],[.37,.34],[.47,.42],[.60,.19],[.69,.29],[.79,.13],[.91,.20],[1,.10]],
    [[0,.38],[.055,.49],[.12,.33],[.20,.62],[.243,.70],[.266,.57],[.29,.60],[.36,.27],[.403,.35],[.46,.18],[.55,.26],[.64,.10],[.76,.17],[.86,.09],[.96,.13],[1,.07]],
    [[0,.31],[.033,.41],[.067,.44],[.10,.32],[.13,.34],[.19,.18],[.24,.22],[.29,.13],[.35,.19],[.41,.10],[.50,.15],[.64,.055],[.73,.095],[.81,.045],[.91,.07],[1,.035]]
  ];
  let seed = 4107;
  const random = () => ((seed = (Math.imul(seed,1664525) + 1013904223) >>> 0) / 4294967296);
  const relief = Math.min(shore*.92, w*.50);
  const margin = Math.max(8, w*.025);
  for (const [layer, knots] of ridges.entries()) {
    let segment = 0;
    const ridge = new Path2D(), heights = [];
    for (let x = 0; x <= w; x++) {
      const u = Math.max(0, Math.min(1, (x-margin)/(w-2*margin)));
      while (segment < knots.length-2 && u > knots[segment+1][0]) segment++;
      const [a, high] = knots[segment], [b, low] = knots[segment+1];
      const f = (u-a)/(b-a);
      const rock = Math.sin(u*105+layer) + .47*Math.sin(u*257+layer*7) + .16*Math.cos(u*631);
      const edge = Math.max(0, Math.min(1,u/.09,(1-u)/.085));
      const taper=edge*edge*(3-2*edge);
      const y = shore - relief * taper * (high+(low-high)*f + rock*.013*(1-.68*u));
      heights.push(y);
      if (x === 0) ridge.moveTo(x,y); else ridge.lineTo(x,y);
    }
    ridge.lineTo(w,shore+20); ridge.lineTo(0,shore+20); ridge.closePath();
    c.save();
    c.clip(ridge);
    const wash=c.createLinearGradient(0,shore-relief*.9,0,shore+20);
    wash.addColorStop(0,['#d2d8d2','#bec7c2','#aab6af'][layer]);
    wash.addColorStop(.74,['#e3e6df','#cdd4cc','#b7c3bb'][layer]);
    wash.addColorStop(1,'#dde2da');
    c.fillStyle=wash; c.fillRect(0,0,w,shore+20);
    // 朝光的缓坡积雪厚，陡崖只剩窄白棱。雪下沿沿石缝自然收断。
    const snowCap=new Path2D();
    for(let x=0;x<=w;x++) {
      if(x===0) snowCap.moveTo(0,heights[0]); else snowCap.lineTo(x,heights[x]);
    }
    for(let x=w;x>=0;x--){
      const slope=(heights[Math.max(0,x-4)]-heights[Math.min(w,x+4)])/8;
      const drift=Math.max(0,Math.min(1,slope+.16))*(.55+.45*Math.cos(x/w*131+layer));
      snowCap.lineTo(x,heights[x]+relief*(.002+.029*drift));
    }
    snowCap.closePath(); c.fillStyle='rgba(250,250,242,.52)'; c.fill(snowCap);
    // 侧锋沿背阴坡落笔：一笔浓根、淡尾，山脊上留不等宽的雪边。
    for(let i=0;i<Math.ceil(w/3);i++){
      const x=Math.floor(random()*w), u=x/w;
      const foot=heights[x]+2+random()**2*relief*.23;
      const len=(.028+random()*.18)*relief*(1-.6*u);
      const breadth=(.04+random()*.19)*len;
      const lean=(.20+random()*.49)*len;
      const inkWash=c.createLinearGradient(x,foot,x+lean,foot+len);
      inkWash.addColorStop(0,'rgba(42,48,52,0.14)');
      inkWash.addColorStop(1,'rgba(42,48,52,0)');
      c.globalAlpha=(.25+random()*.63)*(1-.60*u);
      path(c,[[x,foot],[x+breadth,foot+len*.24],[x+lean,foot+len],
        [x+lean*.31,foot+len*.56]],inkWash);
    }
    c.restore();
    // 云带有弯折与断续，擦去山腰的色层，下一叠近山自然遮住远雾。
    c.save();
    c.globalCompositeOperation='destination-out';
    for (let i=0;i<35;i++){
      const u=i/34;
      const y=shore-relief*([.40,.25,.083][layer]+.036*Math.sin(u*9+layer));
      c.save(); c.translate(w*u,y); c.scale(w*.11,relief*(.042+.033*(1+Math.cos(u*13))));
      const cloud=c.createRadialGradient(0,0,0,0,0,1);
      cloud.addColorStop(0,'rgba(0,0,0,.68)'); cloud.addColorStop(1,'transparent');
      c.fillStyle=cloud; c.fillRect(-1,-1,2,2); c.restore();
    }
    c.restore();
  }
}

function landscape(){
  bank.width=w;bank.height=h;
  const c=bank.getContext('2d'), shore=h*.48;
  c.save();
  // 同一变换安置亭、舟、狐和竿尖；窄屏按整段岸景的边界等比收放。
  const inset=Math.max(10,Math.min(w*.045,h*.055));
  const frontage=Math.min(w-2*inset, w<660 ? w*.77 : w*.50);
  const scale=Math.min(frontage/355,shore*.44/85,1.44);
  c.translate(inset,shore);
  mountains.width=w; mountains.height=h;
  const far=mountains.getContext('2d');
  paintMountains(far,shore);
  c.scale(scale,scale);
  path(c,[[-2,-8],[32,-16],[76,-12],[105,-23],[153,-19],[194,-10],[218,-8],[265,-1],[192,1],[30,4]],'#455552');
  path(c,[[0,-10],[38,-20],[73,-15],[108,-26],[155,-21],[192,-13],[218,-9],[170,-12],[111,-19],[44,-13]],'#f4f2e8');

  c.save();
  path(c,[[1,-11],[40,-18],[73,-15],[109,-24],[151,-21],[188,-14],[211,-10]],null,'#fffdf5',2.4);
  c.translate(115,-21);
  const refGlow=c.createRadialGradient(0,26,1,0,34,26);
  refGlow.addColorStop(0,'rgba(234,185,113,0.34)');
  refGlow.addColorStop(1,'transparent');
  c.fillStyle=refGlow; c.fillRect(-26,18,52,32);
  c.fillStyle='#364744';
  for(const x of [-28,-17,17,28])c.fillRect(x,-31,2.5,32);
  path(c,[[-42,-36],[-28,-37],[-9,-47],[0,-59],[9,-47],[28,-37],[42,-36],[34,-30],[-34,-30]],'#364744');
  path(c,[[-44,-39],[-26,-40],[-8,-50],[0,-62],[9,-51],[29,-40],[44,-39],[33,-36],[6,-43],[-2,-49],[-9,-44],[-33,-35]],'#faf9ef','#808e84',.8);
  path(c,[[-43,-39],[-27,-40],[-9,-50],[0,-60],[10,-51],[29,-40],[43,-39]],null,'#fffef7',2.8);
  path(c,[[-34,0],[34,0],[38,4],[-38,4]],'#58615b'); path(c,[[-26,-10],[28,-10]],null,'#444f49',2);
  const light=c.createRadialGradient(0,-21,1,0,-21,16);light.addColorStop(0,'#eab971');light.addColorStop(1,'transparent');c.fillStyle=light;c.fillRect(-16,-38,32,32);
  c.fillStyle='#ecc986';c.fillRect(-3,-26,6,8);
  c.restore();

  // 左侧寒冬枯柳 / 疏枝
  c.save();
  c.translate(28,-4);
  c.lineCap='round';
  c.shadowColor='rgba(56,73,66,.24)'; c.shadowBlur=1.8;
  for(const side of [-1,1]){
    c.beginPath(); c.moveTo(0,0);
    c.bezierCurveTo(-3,-12,-7,-37,side*22,-47);
    c.strokeStyle='#525e55'; c.lineWidth=2.4; c.stroke();
    for(let i=0;i<8;i++){
      const x=side*(6+i*2.4), y=-35-i*1.65;
      c.beginPath(); c.moveTo(x,y);
      c.bezierCurveTo(x+side*12,y-5,x+side*7,y+11,x+side*11,y+15+8*Math.sin(i*2));
      c.strokeStyle='rgba(66,86,75,.60)'; c.lineWidth=.76; c.stroke();
    }
  }
  c.restore();

  // 右前方「余舟一芥」
  c.save();
  c.translate(232,10);
  const boatGlow=c.createRadialGradient(42,-3,1,42,2,14);
  boatGlow.addColorStop(0,'rgba(234,185,113,0.45)');
  boatGlow.addColorStop(1,'transparent');
  c.fillStyle=boatGlow; c.fillRect(28,-12,28,24);
  path(c,[[0,1],[11,4],[36,3],[47,-2],[39,6],[10,7]],'#2c3734');
  path(c,[[15,2],[18,-5],[28,-5],[31,2]],'#3a4743');
  path(c,[[16,-3],[18,-6],[28,-6],[30,-3]],'#f5f3ea');
  path(c,[[15,-3],[19,-7],[28,-7],[31,-3]],null,'#fffdf6',2);
  // 舟头的刘看山沿用印章的轮廓，着色取自雪岸与墨线。
  c.save();
  c.translate(23,-26);
  c.scale(.82,.82);
  c.fillStyle='#e5e6da';
  c.strokeStyle='#414c46';
  c.lineWidth=1.15;
  c.lineJoin='round';
  c.lineCap='round';
  c.stroke(kanshan.tail);
  c.fill(kanshan.body);
  c.stroke(kanshan.body);
  c.stroke(kanshan.feet);
  c.fillStyle=c.strokeStyle;
  c.fill(kanshan.face);
  c.stroke(kanshan.paws);
  c.restore();

  // 竹竿从外侧前爪伸出，竹梢固定钓丝的起点。
  c.beginPath(); c.moveTo(48.4,-15.4); c.quadraticCurveTo(73,-46,109,-48);
  c.strokeStyle='#646c58'; c.lineWidth=1; c.stroke();
  const anchor=c.getTransform().transformPoint({x:109,y:-48});
  Object.assign(rodTip,{x:anchor.x,y:anchor.y});
  c.fillStyle='#f3cf8a';
  c.beginPath(); c.arc(43,-2.5,1.6,0,Math.PI*2); c.fill();
  c.restore();

  c.restore();
}

function resize(){
  const bounds=byId('lake').getBoundingClientRect();
  w=Math.max(1,Math.round(bounds.width));h=Math.max(1,Math.round(bounds.height));
  const d=Math.min(devicePixelRatio,1.5);
  canvas.width=w*d;canvas.height=h*d;ctx.setTransform(d,0,0,d,0,0);
  ink.width=Math.ceil(w*.5);ink.height=Math.ceil(h*.5);landscape();
  points=Array.from({length:14},(_,i)=>({x:rodTip.x,y:rodTip.y+(h*.48-rodTip.y)*i/13,ox:rodTip.x,oy:rodTip.y+(h*.48-rodTip.y)*i/13}));
  layoutNodes();
  wake();
}

function emitSplash(x, y, count = 28) {
  if (motion.matches) return;
  for (let i = 0; i < count; i++) {
    const angle = -Math.PI * (0.12 + Math.random() * 0.76);
    const speed = 1.8 + Math.random() * 4.4;
    splashes.push({
      x, y,
      vx: Math.cos(angle) * speed + (Math.random() - 0.5) * 1.2,
      vy: Math.sin(angle) * speed - 1.0,
      r: 1.1 + Math.random() * 1.8,
      life: 1.0,
      decay: 0.018 + Math.random() * 0.016,
      tint: i % 4 === 0 ? '214,96,86' : '228,236,226'
    });
  }
}

function placeNodes(items,label,click,questions=false){
  hoverNode=null; lastSoundNode=null;
  const container=byId('nodes');
  container.classList.toggle('question-bank',questions);
  container.replaceChildren();
  nodes=items.map((item,i)=>{
    const b=document.createElement('button');
    b.type='button';
    const caption=document.createElement('span'); caption.textContent=label(item); b.append(caption);
    b.title=item.title||label(item);
    b.onclick=()=>{cast(node);click(item);};container.append(b);
    if (item.rank) b.dataset.rank = item.rank;
    const node={b,i,item,questions,x:0,y:0,dx:0,dy:0};
    if(questions) b.dataset.depth=i<4 ? '1' : i<7 ? '2' : '3';
    b.onfocus=b.onpointerenter=()=>{
      px=node.x;py=node.y;hoverNode=node;
      if(!questions && lastSoundNode!==node){lastSoundNode=node;sound.playHoverNode(i, node.x/Math.max(w,1));}
      wake();
    };
    b.onblur=b.onpointerleave=()=>{if(hoverNode===node)hoverNode=null;if(lastSoundNode===node)lastSoundNode=null;wake();};
    return node;
  });
  layoutNodes();
}

// 题款、判断笺与搜索栏占掉的首屏高度：题签从它下面起排，避免被压住。
function questionTop(){
  const bank=document.querySelector('#workspace');
  const bottom=bank ? bank.offsetTop+bank.offsetHeight : 0;
  return Math.max(w<660?h*.52:h*.544, bottom+12);
}

function questionRows(){
  return w<660 ? Math.ceil(nodes.length/2) : 4;
}

function questionPitch(){
  // 窄屏的湖面随笔增长，题签用整片湖的高度排；宽屏仍以视口为界。
  const area=(w<660?h:Math.min(h,window.innerHeight))-questionTop()-16;
  return Math.max(24,area/questionRows());
}

function layoutNodes(){
  const container=byId('nodes');
  container.classList.remove('short-rows');
  if(nodes[0]?.questions){
    const pitch=questionPitch();
    // 桌面题签还留 16px 斥力间距，行距不够时收成单行，避免互推越界。
    const room=w<660?5:14;
    if(nodes.some(n=>n.b.offsetHeight+room>pitch)) container.classList.add('short-rows');
  }
  for(const n of nodes){
    n.width=n.b.offsetWidth;
    n.height=n.b.offsetHeight;
    [n.x,n.y]=base(n);
    n.dx=n.dy=0;
    position(n);
  }
}

// 首屏占整片湖，检索后的候选节点仍为右侧考据笺留出空间。
function base(n){
  if(n.questions){
    const top=questionTop(), pitch=questionPitch();
    if(w<660){
      const col=n.i%2, row=Math.floor(n.i/2);
      return [w*(.026+col*.49), top+row*pitch+Math.max(0,(pitch-n.height)/2)];
    }
    // 近水一排、中水一排，七枚深水节点分为两道错落的星带。
    const [row,column,count] = n.i<4 ? [0,n.i,4]
      : n.i<7 ? [1,n.i-4,3] : n.i<11 ? [2,n.i-7,4] : [3,n.i-11,3];
    const x=count===4 ? .042+column*.24+(row===2?.013:0) : .136+column*.266;
    return [w*x,top+row*pitch+Math.max(0,(pitch-n.height)/2)+(column%2)*4];
  }
  if (nodes.length <= 3) {
    const cols=w<660?2:3;
    const column=n.i%cols, row=Math.floor(n.i/cols);
    return [w*(w<660?.08:.055)+column*w*(w<660?.44:.15), h*.58+row*Math.min(62,h*.075)+(column%2)*18];
  }
  const cols=2;
  const column=n.i%cols, row=Math.floor(n.i/cols);
  return [w*(w<660?.07:.055)+column*w*(w<660?.46:.215), h*.56+row*Math.min(72,h*.088)+(column%2)*28];
}
function position(n){n.b.style.transform='translate('+n.x+'px,'+n.y+'px)';}

function cast(node){
  if(!node && performance.now()-castStart<90)return;
  aimCast(node);
  const tip=points.at(-1);
  if(tip) emitSplash(tip.x, horizonY(tip.x, performance.now()/1000), 30);
  sound.playSplash();
  wake();
}

function aimCast(node){
  active=node||nodes.find(n=>n.b.matches(':hover'))||nodes[0];
  castStart=performance.now();
  castOrigin={...points.at(-1)};
}

function optics(){
  const start=points.at(-1), r=w<660?15:29;
  const lakeRect=byId('lake').getBoundingClientRect();
  const x=lakeRect.left+Math.min(w-r-12,Math.max(w*.43,rodTip.x+r*.75));
  const y=lakeRect.top+h*.417;
  // 没有分流面板时收起棱镜，首屏水面留白。
  const crystal=byId('crystal');
  crystal.toggleAttribute('hidden',!prismPanel);
  crystal.setAttribute('points',[[x,y-r],[x-r,y+r],[x+r,y+r]].map(p=>p.join(',')).join(' '));
  const lead=byId('incident');
  lead.toggleAttribute('hidden',!prismPanel);
  if(prismPanel) lead.setAttribute('d','M'+(start.x+lakeRect.left)+' '+(start.y+lakeRect.top)+' Q'+(x-r*2)+' '+y+' '+x+' '+y);
  const panel=prismPanel?.getBoundingClientRect();
  const targets=prismPanel?.id==='fixed-case'
    ? [...byId('case-versions').querySelectorAll('button')].slice(0,caseGroups)
    : [...document.querySelectorAll('.divergence-entry:not([hidden]) .branch-choice')];
  if(prismPanel?.id==='results' && targets.length===1 && !byId('evidence-view').hidden) targets.push(byId('cards'));
  for(const [i,id] of ['gold','blue'].entries()){
    const beam=byId(id), rect=targets[i]?.getBoundingClientRect();
    const visible=panel && rect && rect.bottom>panel.top && rect.top<panel.bottom;
    beam.toggleAttribute('hidden',!visible);
    if(!visible) continue;
    const targetY=Math.max(panel.top,rect.top);
    const edge=w<660 ? (id==='gold'?9:w-9) : rect.left-35;
    const end=w<660 && id==='blue' ? rect.right : rect.left;
    beam.setAttribute('d','M'+x+' '+y+' Q'+edge+' '+(y-10)+' '+edge+' '+(y+42)+' T'+edge+' '+targetY+' Q'+edge+' '+(targetY+10)+' '+end+' '+(targetY+10));
  }
}

// 一枚带实心雪芯的斜向粉点，三层景深复用。外缘随同色 alpha 褪尽。
const snowDust=document.createElement('canvas');
snowDust.width=snowDust.height=32;
{
  const brush=snowDust.getContext('2d');
  brush.translate(16,16); brush.rotate(-.48); brush.scale(.76,1);
  const gradient=brush.createRadialGradient(0,0,0,0,0,14);
  for(const [stop,alpha] of [[0,1],[.27,.97],[.55,.54],[.80,.14],[1,0]])
    gradient.addColorStop(stop,'rgba(255,255,252,'+alpha+')');
  brush.fillStyle=gradient; brush.fillRect(-16,-16,32,32);
}

function draw(now){
  frame=0;if(document.hidden)return;
  if(!motion.matches && now-last<15.5){wake();return;}
  const dt=Math.min(2,Math.max(.35,(now-last)/16.67));last=now;
  const t=motion.matches?0:now/1000, phase=(now-castStart)/castDuration;
  ctx.clearRect(0,0,w,h);

  let nearNode = hoverNode;
  if (!nearNode && !motion.matches) {
    let bestD = Infinity;
    for (const n of nodes) {
      if(n.sunk) continue;
      const d = n.questions
        ? Math.hypot(Math.max(n.x-px,0,px-n.x-n.width),Math.max(n.y-py,0,py-n.y-n.height))
        : Math.hypot(px-(n.x+12),py-(n.y+14));
      if (d < (n.questions?15:95) && d < bestD) { bestD = d; nearNode = n; }
    }
  }
  if(nodes[0]?.questions){
    if(!nearNode) lastSoundNode=null;
    else if(lastSoundNode!==nearNode && sound.playHoverNode(nearNode.i,nearNode.x/w)) lastSoundNode=nearNode;
  }
  const pull=!motion.matches && phase>=0 && phase<1;
  const castNode=phase>=0 && phase<1 ? active : null;
  const bloomLevel = pull ? Math.sin(Math.PI * Math.min(1, phase / 0.9)) : (nearNode ? 0.55 : 0.08);

  const tip=points.at(-1);
  if(paintGPU)paintGPU(t, tip.x, tip.y, bloomLevel);
  else {
    const g=ctx.createLinearGradient(0,0,0,h);for(const [stop,col] of [[0,'#d5dad5'],[.48,'#f5f2e9'],[.481,'#3c4b49'],[1,'#091619']])g.addColorStop(stop,col);
    ctx.fillStyle=g;ctx.fillRect(0,0,w,h);
    for(let i=0;i<20;i++){const y=h*.48+i*i*.7;ctx.beginPath();ctx.ellipse(w*.35+Math.sin(i+t*.2)*20,y,w*.39,2+i*.12,0,0,Math.PI);ctx.strokeStyle='#b8c5b322';ctx.stroke();}
  }
  // 让缓存的远山延伸到当帧的波面，前景舟亭另绘，避免水线上露出白色天空。
  ctx.save();
  ctx.beginPath(); ctx.moveTo(0,0); ctx.lineTo(w,0);
  for(let x=w;x>0;x-=8) ctx.lineTo(x,paintGPU?horizonY(x,t)+1:h*.481);
  ctx.lineTo(0,paintGPU?horizonY(0,t)+1:h*.481); ctx.closePath(); ctx.clip();
  ctx.drawImage(mountains,0,0); ctx.restore();
  // 三层独立的浅雾只经过远山脚，前景飞檐和舟篷仍清晰。
  for(let i=0;i<3;i++){
    const x=w*(.12+i*.36+.06*Math.sin(t*.07+i)), y=h*(.473+i*.004);
    ctx.save(); ctx.translate(x,y); ctx.scale(w*.42,9+i*3);
    const fog=ctx.createRadialGradient(0,0,0,0,0,1);
    fog.addColorStop(0,'rgba(250,251,243,.40)'); fog.addColorStop(1,'rgba(250,251,243,0)');
    ctx.fillStyle=fog; ctx.fillRect(-1,-1,2,2); ctx.restore();
  }
  ctx.drawImage(bank,0,0);

  const restTarget=nearNode ? nearNode.x+23.2 : rodTip.x+(px-rodTip.x)*.035;
  const targetX=active ? active.x+23.2 : w*.32;
  const depth=active ? active.y+17.2 : h*.62;
  const targetY=phase<.48 ? depth : depth+(h*.34-depth)*Math.min(1,(phase-.48)/.32);
  const dip=pull?Math.sin(Math.PI*Math.min(1,phase/.95)):0;
  const approach=1-Math.pow(1-Math.min(1,Math.max(0,phase/.38)),2);
  const reel=Math.max(0,(phase-.8)/.2);
  const origin=castOrigin??tip;
  const guidedX=origin.x+(targetX-origin.x)*approach;
  const guidedY=origin.y+(targetY-origin.y)*approach;
  for(let i=1;i<points.length;i++){const p=points[i],x=p.x,y=p.y;
    p.x+=(p.x-p.ox)*.94+(vx*.015+Math.sin(t+i*.12)*.035)*dt;
    p.y+=(p.y-p.oy)*.96+.45*dt;p.ox=x;p.oy=y;}
  const ropeLength=h*.48-rodTip.y+dip*h*.33;
  const reach=active && pull ? Math.max(ropeLength,Math.hypot(guidedX-rodTip.x,guidedY-rodTip.y)) : ropeLength;
  for(let k=0;k<7;k++){
    for(let i=1;i<14;i++){const a=points[i-1],b=points[i],dx=b.x-a.x,dy=b.y-a.y;
      const stretch=1-reach/13/(Math.hypot(dx,dy)||1);
      if(i>1){a.x+=dx*stretch*.5;a.y+=dy*stretch*.5;}
      b.x-=dx*stretch*(i===1?1:.5);b.y-=dy*stretch*(i===1?1:.5);}
    if(pull && active){
      tip.x=guidedX+(restTarget-guidedX)*reel;
      tip.y=guidedY+(h*.48-guidedY)*reel;
    }
    else if(pull){tip.x+=(targetX-tip.x)*dip*.14;tip.y+=(targetY-tip.y)*dip*.14;}
    else tip.x+=(restTarget-tip.x)*(nearNode?.065:.035);
  }

  // 钓丝与 1.4x 青铜墨钩
  path(ctx,points.map(p=>[p.x,p.y]),null,nearNode?'#78716c':'#5a6256',nearNode?1.4:1.1);
  ctx.save();
  ctx.beginPath(); ctx.arc(tip.x,tip.y-1,2.2,0,Math.PI*2);
  ctx.strokeStyle='#6e5f44'; ctx.lineWidth=1.4; ctx.stroke();
  ctx.beginPath(); ctx.arc(tip.x-7,tip.y+2,7,0,Math.PI*1.22);
  ctx.strokeStyle='#6e5f44'; ctx.lineWidth=2.8; ctx.lineCap='round'; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(tip.x-13.2,tip.y-2.2); ctx.lineTo(tip.x-10.2,tip.y+0.5);
  ctx.strokeStyle='#6e5f44'; ctx.lineWidth=1.8; ctx.stroke();

  const tipX=tip.x-13.2, tipY=tip.y-2.2;
  const glowR=nearNode?19:12;
  const halo=ctx.createRadialGradient(tipX,tipY,0.5,tipX,tipY,glowR);
  halo.addColorStop(0,nearNode?'rgba(196,54,44,0.85)':'rgba(196,54,44,0.55)');
  halo.addColorStop(1,'transparent');
  ctx.fillStyle=halo; ctx.beginPath(); ctx.arc(tipX,tipY,glowR,0,Math.PI*2); ctx.fill();
  ctx.fillStyle='#c4362c';
  ctx.beginPath(); ctx.arc(tipX,tipY,nearNode?3.0:2.4,0,Math.PI*2); ctx.fill();
  ctx.restore();

  // 水面交界 4 圈透视压缩同心椭圆涟漪
  const hy=horizonY(tip.x, t);
  for(let i=0;i<4;i++){
    const r=((t*(nearNode?16:11)+i*15)%64)+5;
    const alpha=(1-r/69)*(nearNode?.82:.58);
    ctx.beginPath();
    ctx.ellipse(tip.x,hy,r,r*.11,0,0,Math.PI*2);
    ctx.strokeStyle=i===0 ? `rgba(218,120,108,${alpha*.9})` : `rgba(225,234,218,${alpha})`;
    ctx.lineWidth=nearNode?1.25:1; ctx.stroke();
  }

  for(let i=splashes.length-1;i>=0;i--){
    const s=splashes[i];
    s.x+=s.vx*dt; s.y+=s.vy*dt; s.vy+=0.18*dt; s.life-=s.decay*dt;
    if(s.life<=0){splashes.splice(i,1);continue;}
    ctx.fillStyle=`rgba(${s.tint},${s.life*.9})`;
    ctx.beginPath(); ctx.arc(s.x,s.y,s.r*s.life,0,Math.PI*2); ctx.fill();
  }

  // 水下发光墨玉星尘节点 + 排斥力防重叠
  for(const n of nodes){
    const [bx,by]=base(n);
    if(n.questions && w<660){
      // 题签在自己的行内漂浮，移动浏览器地址栏变化时也不会互相覆盖。
      const drift=Math.min(2,Math.max(0,(questionPitch()-n.height-5)/2));
      n.x=bx+Math.sin(t*.48+n.i*1.3)*2;
      n.y=by+Math.cos(t*.62+n.i*1.7)*drift;
      position(n);
    }else{
      let tx=bx+Math.sin(t*.48+n.i*1.3)*5, ty=by+Math.cos(t*.62+n.i*1.7)*3.5;
      if(n.sunk) ty+=Math.min(26,h*.035);
      if(nearNode===n && !pull){
        tx+=Math.max(-10,Math.min(10,(tipX-tx)*.075));
        ty+=Math.max(-7,Math.min(7,(tipY+35-ty)*.06));
      }
      if(pull && active===n && phase>.48) ty+=Math.min(0,tip.y-depth)*.25;
      // 以标签实际外框计算斥力。逐轴检测下一位置，弹簧有余速时也保留字间距。
      const gap=6;
      for(const m of nodes){
        if(m===n) continue;
        const dx=n.x+n.width/2-m.x-m.width/2, dy=n.y+n.height/2-m.y-m.height/2;
        const overlapX=(n.width+m.width)/2+16-Math.abs(dx);
        const overlapY=(n.height+m.height)/2+16-Math.abs(dy);
        if(overlapX>0 && overlapY>0){
          if(overlapX<overlapY) tx+=Math.sign(dx)*overlapX*.32;
          else ty+=Math.sign(dy)*overlapY*.32;
        }
      }
      n.dx=motion.matches?tx-n.x:(n.dx+(tx-n.x)*.025)*.75;
      n.dy=motion.matches?ty-n.y:(n.dy+(ty-n.y)*.025)*.75;
      for(const m of nodes){
        if(m===n || n.y+n.height+gap<=m.y || m.y+m.height+gap<=n.y) continue;
        if(n.x<m.x) n.dx=Math.min(n.dx,m.x-n.width-gap-n.x);
        else n.dx=Math.max(n.dx,m.x+m.width+gap-n.x);
      }
      n.x+=n.dx;
      if(n.questions) n.x=Math.max(4,Math.min(w-n.width-4,n.x));
      for(const m of nodes){
        if(m===n || n.x+n.width+gap<=m.x || m.x+m.width+gap<=n.x) continue;
        if(n.y<m.y) n.dy=Math.min(n.dy,m.y-n.height-gap-n.y);
        else n.dy=Math.max(n.dy,m.y+m.height+gap-n.y);
      }
      n.y+=n.dy;
      // 题签被相邻签挤动时也不越过判断笺底边，保持首屏留白。
      if(n.questions) n.y=Math.max(questionTop(),n.y);
      position(n);
    }

    ctx.save();
    const ox=n.x+10, oy=n.y+15;
    const isNear=nearNode===n || castNode===n;
    if(n.sunk && !isNear) ctx.globalAlpha=.56;
    n.b.classList.toggle('illuminated',isNear);
    if(n.questions){
      if(!isNear && n.b.dataset.depth==='3') ctx.globalAlpha=.68;
    }
    const pulse=((t*0.55+n.i*0.33)%1);
    ctx.beginPath();
    ctx.arc(ox,oy,5+pulse*17,0,Math.PI*2);
    ctx.strokeStyle=isNear?`rgba(218,120,108,${(1-pulse)*.58})`:`rgba(234,201,130,${(1-pulse)*.38})`;
    ctx.lineWidth=1; ctx.stroke();

    const og=ctx.createRadialGradient(ox,oy,0.5,ox,oy,isNear?20:13);
    og.addColorStop(0,isNear?'rgba(244,185,165,0.95)':'rgba(234,201,130,0.85)');
    og.addColorStop(0.45,isNear?'rgba(196,54,44,0.42)':'rgba(162,190,178,0.22)');
    og.addColorStop(1,'transparent');
    ctx.fillStyle=og; ctx.beginPath(); ctx.arc(ox,oy,isNear?20:13,0,Math.PI*2); ctx.fill();
    ctx.fillStyle=isNear?'#fff4ed':'#f5e4b8';
    ctx.beginPath(); ctx.arc(ox,oy,isNear?3.2:2.4,0,Math.PI*2); ctx.fill();

    for(let s=0;s<4;s++){
      const ang=t*(0.9+s*0.2)+n.i*1.9+s*1.57;
      const rad=11+s*2.5;
      ctx.fillStyle=s%2?'rgba(234,201,130,0.65)':'rgba(225,241,237,0.55)';
      ctx.beginPath(); ctx.arc(ox+Math.cos(ang)*rad,oy+Math.sin(ang)*rad*0.72,1.1,0,Math.PI*2); ctx.fill();
    }
    ctx.restore();
  }

  // 悬停胭脂红磁力引力丝线
  if(nearNode && !pull && !motion.matches){
    const ox=nearNode.x+10, oy=nearNode.y+15;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(tipX,tipY);
    const segs=6;
    for(let i=1;i<segs;i++){
      const u=i/segs;
      const jx=Math.sin(t*14+i*2.7)*3.5*Math.sin(u*Math.PI);
      const jy=Math.cos(t*12+i*3.1)*3.5*Math.sin(u*Math.PI);
      ctx.lineTo(tipX+(ox-tipX)*u+jx, tipY+(oy-tipY)*u+jy);
    }
    ctx.lineTo(ox,oy);
    const arcGrad=ctx.createLinearGradient(tipX,tipY,ox,oy);
    arcGrad.addColorStop(0,'rgba(196,54,44,0.92)');
    arcGrad.addColorStop(0.55,'rgba(244,238,225,0.75)');
    arcGrad.addColorStop(1,'rgba(234,201,130,0.9)');
    ctx.strokeStyle=arcGrad; ctx.lineWidth=1.45; ctx.stroke();
    ctx.restore();
  }

  // 三层雪点受同一道斜风牵引；近处雪片大而软，远处为细密雪粉。
  for(let i=0;i<110;i++){
    const layer=i<18?2:i%2;
    const r=[1.9,3.4,5.8+1.3*Math.sin(i)][layer];
    const span=h*(layer===2?.54:.66);
    const speed=layer+1;
    const prevY=((Math.sin(i*27.7)*71439%1+1)*h+(t-0.016)*speed*12)%span;
    const x=((Math.sin(i*79.1)*43658%1+1)*w+t*speed*(12+layer*4)+Math.sin(t*(.58+layer*.08)+i)*(8+layer*5))%w;
    const y=((Math.sin(i*27.7)*71439%1+1)*h+t*speed*12)%span;
    const sy=horizonY(x,t);
    if(layer===1 && prevY<sy && y>=sy && snowRipples.length<14){
      snowRipples.push({x, y:sy, r:2, life:1});
    }
    ctx.drawImage(snowDust,x-r,y-r,2*r,2*r);
  }
  for(let i=snowRipples.length-1;i>=0;i--){
    const sr=snowRipples[i];
    sr.r+=0.38*dt; sr.life-=0.025*dt;
    if(sr.life<=0){snowRipples.splice(i,1);continue;}
    ctx.beginPath(); ctx.ellipse(sr.x,sr.y,sr.r,sr.r*0.18,0,0,Math.PI*2);
    ctx.strokeStyle=`rgba(235,240,234,${sr.life*0.28})`; ctx.lineWidth=0.7; ctx.stroke();
  }

  vx*=.91;vy*=.91;optics();if(!motion.matches)wake();
}

function wake(){if(!frame&&!document.hidden)frame=requestAnimationFrame(draw);}
addEventListener('resize',resize);addEventListener('scroll',wake,{passive:true,capture:true});motion.addEventListener('change',wake);
document.addEventListener('visibilitychange',()=>{cancelAnimationFrame(frame);frame=0;wake();});
addEventListener('pointermove',e=>{
  const bounds=byId('lake').getBoundingClientRect();
  const x=e.clientX-bounds.left, y=e.clientY-bounds.top;
  vx=Math.max(-40,Math.min(40,x-px));vy=Math.max(-40,Math.min(40,y-py));px=x;py=y;
},{passive:true});
ink.addEventListener('webglcontextlost',e=>{e.preventDefault();paintGPU=null;wake();});
ink.addEventListener('webglcontextrestored',()=>{paintGPU=gpu();wake();});
resize();
new ResizeObserver(()=>{
  const bounds=byId('lake').getBoundingClientRect();
  if(Math.round(bounds.width)!==w || Math.round(bounds.height)!==h)resize();
}).observe(byId('lake'));

export const lake={
  cast,
  // 湖面高度随岸线变化时，同步重算画布与题签，避免用旧尺寸排一次。
  refit(){ resize(); },
  home(items,click){homeItems=items;homeClick=click;this.showHome();},
  showHome(){
    prismPanel=null;
    active=null; castStart=-Infinity;
    placeNodes(homeItems,q=>q,homeClick,true);
    wake();
  },
  reset(){
    prismPanel=null;
    active=null;
    placeNodes([],null,null);
    wake();
  },
  showCase(groups){
    caseGroups=groups;
    prismPanel=groups>=2 ? byId('fixed-case') : null;
    wake();
  },
  filter(matches){
    for(const node of nodes){
      if(!node.item.rank) continue;
      node.sunk=!matches(node.item);
      node.b.classList.toggle('sunk',node.sunk);
    }
    wake();
  },
  // 左半屏水下墨渊最多展示 5 个核心候选节点（优先命中前提节点），防止拥挤重叠
  pool(items,click,prism,representatives){
    const hits=items.filter(i=>i.evidence);
    const rest=items.filter(i=>!i.evidence);
    const core=[...hits.filter(i=>representatives.has(i.rank)),...hits.filter(i=>!representatives.has(i.rank)),...rest].slice(0,5);
    placeNodes(core,i=>'#'+String(i.rank).padStart(2,'0')+' '+i.title,click);
    const hit=nodes.find(n=>n.item.evidence);if(hit) aimCast(hit);
    prismPanel=prism ? byId('results') : null;
    if(prism) sound.playPrismChord();
    wake();
  }
};
