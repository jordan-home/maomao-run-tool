(function(){
  "use strict";

  // ================= Setup =================
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const screenEl = document.getElementById('screen');
  const distLabel = document.getElementById('distLabel');
  const stateLabel = document.getElementById('stateLabel');
  const bumpLabel = document.getElementById('bumpLabel');
  const speedLabelEl = document.getElementById('speedLabel');
  const toastEl = document.getElementById('toast');

  const introOverlay = document.getElementById('introOverlay');
  const bumpOverlay = document.getElementById('bumpOverlay');
  const endOverlay = document.getElementById('endOverlay');
  const polaroid = document.getElementById('polaroid');
  const polaroidImg = document.getElementById('polaroidImg');
  const polaroidCaption = document.getElementById('polaroidCaption');

  // Capped well below the raw devicePixelRatio (often 3 on Android) — canvas
  // backing-store pixel count grows with the square of this, and mobile
  // WebViews redraw the whole scene with gradients every frame.
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let cw = 0, ch = 0;

  function resize(){
    const rect = screenEl.getBoundingClientRect();
    cw = rect.width; ch = rect.height;
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    ctx.setTransform(dpr,0,0,dpr,0,0);
  }
  window.addEventListener('resize', resize);
  resize();

  // ================= Deterministic hash / noise =================
  function hashCell(cx, cy, salt){
    let h = (cx|0) * 374761393 + (cy|0) * 668265263 + (salt|0) * 2147483647;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = h ^ (h >>> 16);
    return ((h >>> 0) % 100000) / 100000;
  }
  function smooth(t){ return t*t*(3-2*t); }
  function valueNoise(x, y, salt){
    const x0=Math.floor(x), y0=Math.floor(y);
    const sx=smooth(x-x0), sy=smooth(y-y0);
    const n00=hashCell(x0,y0,salt), n10=hashCell(x0+1,y0,salt);
    const n01=hashCell(x0,y0+1,salt), n11=hashCell(x0+1,y0+1,salt);
    const ix0 = n00 + (n10-n00)*sx;
    const ix1 = n01 + (n11-n01)*sx;
    return ix0 + (ix1-ix0)*sy;
  }
  // layered noise for richer, less grid-like variation
  function fbm(x,y,salt){
    return valueNoise(x,y,salt)*0.6 + valueNoise(x*2.13,y*2.13,salt+7)*0.3 + valueNoise(x*4.7,y*4.7,salt+19)*0.1;
  }

  function hexToRgb(hex){
    hex = hex.replace('#','');
    const n = parseInt(hex,16);
    return [(n>>16)&255,(n>>8)&255,n&255];
  }
  function lerpRgb(hexA,hexB,t){
    const a=hexToRgb(hexA), b=hexToRgb(hexB);
    return [a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t, a[2]+(b[2]-a[2])*t];
  }
  function rgbStr(rgb,a){ return a===undefined ? `rgb(${rgb[0]|0},${rgb[1]|0},${rgb[2]|0})` : `rgba(${rgb[0]|0},${rgb[1]|0},${rgb[2]|0},${a})`; }
  function pick(arr, s){ return arr[Math.floor(s*arr.length) % arr.length]; }
  function hsl(h,s,l,a){
    h = ((h%360)+360)%360;
    return a===undefined ? `hsl(${h.toFixed(1)},${s.toFixed(1)}%,${l.toFixed(1)}%)` : `hsla(${h.toFixed(1)},${s.toFixed(1)}%,${l.toFixed(1)}%,${a})`;
  }

  // ================= Continuous generative palette field =================
  // Domain-warped, multi-octave noise fields drive color/mood/energy continuously
  // across the infinite world -- no fixed preset "biomes", every location is unique.
  function warp(x,y){
    const wx = x + (valueNoise(x*0.8+11.3, y*0.8+11.3, 401) - 0.5) * 2.6;
    const wy = y + (valueNoise(x*0.8+53.7, y*0.8+53.7, 402) - 0.5) * 2.6;
    return [wx, wy];
  }
  // A far lower-frequency field than hue/mood/energy: it changes only every few
  // thousand metres, so what *grows* here shifts (not just what colour it is).
  // Colour drift alone was why distant stretches still felt like the same place.
  const REGIONS = [
    { key:'bloom',  name:'花海',   bloomBias:1.9, rockBias:0.55, asteroidBias:0.8, duskBias:0.7 },
    { key:'barren', name:'枯木荒原', bloomBias:0.35, rockBias:1.9, asteroidBias:0.9, duskBias:1.1 },
    { key:'mist',   name:'浓雾地带', bloomBias:0.8, rockBias:1.0, asteroidBias:1.0, duskBias:1.6 },
    { key:'starlit',name:'星光旷野', bloomBias:0.7, rockBias:0.7, asteroidBias:2.6, duskBias:1.3 },
  ];
  function regionAt(wx, wy){
    const n = fbm(wx*0.00016 + 4100, wy*0.00016 + 4100, 1300);
    const idx = Math.min(REGIONS.length-1, Math.floor(n * REGIONS.length));
    return REGIONS[idx];
  }

  // Time layer: the same place looks different morning vs. night, which makes the
  // world feel fresh across days without needing more world.
  function timeOfDay(){
    const h = new Date().getHours() + new Date().getMinutes()/60;
    // 0 = deep night .. 1 = full daylight
    const day = Math.max(0, Math.min(1, Math.sin((h - 6) / 24 * Math.PI * 2) * 0.5 + 0.5));
    return {
      day,
      warmth: Math.max(0, Math.min(1, 1 - Math.abs(h - 18)/6)), // golden hour near dusk
      lift: (day - 0.5) * 14,   // lightness offset applied to the ground wash
      hueShift: (1 - day) * 24, // nights drift cooler/bluer
    };
  }
  let tod = timeOfDay();
  setInterval(()=>{ tod = timeOfDay(); }, 60000);

  // Time of day is deliberately kept OUT of the palette: cells cache their palette,
  // so baking it in meant clearing the whole cache every minute, which cost a
  // ~110ms hitch. It's light, not terrain — so it's applied as one tint pass below.
  function paletteAt(wx, wy){
    const p = warp(wx*0.0010, wy*0.0010);
    const hue = fbm(p[0], p[1], 500) * 360 * 2.4; // wide-range warped hue drift
    const mood = fbm(wx*0.00075 + 300, wy*0.00075 + 300, 600);   // 0 dark/moody .. 1 bright/airy
    const energy = fbm(wx*0.0016 + 700, wy*0.0016 + 700, 800);   // 0 calm/sparse .. 1 vivid/dense
    const accentHue = hue + 130 + fbm(wx*0.0021, wy*0.0021, 900) * 100;
    return { hue, mood, energy, accentHue };
  }

  // One full-screen pass: the same ground reads differently morning vs. night.
  function drawTimeWash(){
    const night = 1 - tod.day;
    if (night < 0.04 && tod.warmth < 0.04) return;
    ctx.save();
    if (night > 0.04){
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = `rgba(120,140,220,${0.10 + night*0.26})`;
      ctx.fillRect(0,0,cw,ch);
    }
    if (tod.warmth > 0.04){
      ctx.globalCompositeOperation = 'overlay';
      ctx.fillStyle = `rgba(255,176,90,${tod.warmth*0.20})`;
      ctx.fillRect(0,0,cw,ch);
    }
    ctx.restore();
  }

  // ================= World generation =================
  const CELL = 130;
  const WASH_CELL = 240;

  // World is deterministic — a cell's contents never change, so cache them.
  // Collision/zone checks and the render loop each re-scan overlapping grid
  // areas every frame; without this, the same ~56-hash-op palette noise gets
  // recomputed 5-10x per cell per frame, which is the actual cause of jank
  // (movement speed doesn't change render cost at all).
  const cellCache = new Map();
  function getCell(cx, cy){
    const key = cx + ',' + cy;
    const cached = cellCache.get(key);
    if (cached) return cached;
    if (cellCache.size > 20000) cellCache.clear();
    const result = computeCell(cx, cy);
    cellCache.set(key, result);
    return result;
  }
  function computeCell(cx, cy){
    const r = hashCell(cx, cy, 1);
    const jx = (hashCell(cx,cy,2) - 0.5) * (CELL*0.6);
    const jy = (hashCell(cx,cy,3) - 0.5) * (CELL*0.6);
    const worldCx = cx*CELL + CELL/2 + jx;
    const worldCy = cy*CELL + CELL/2 + jy;
    const pal = paletteAt(worldCx, worldCy);
    const e = pal.energy;
    const reg = regionAt(worldCx, worldCy);
    let type = 'empty';
    // Rare Little-Prince-flavored finds, ordered before the common decor bands.
    const tAsteroid = 0.003 * reg.asteroidBias;
    const tWell = tAsteroid + 0.005;
    const tSheep = tWell + 0.005;
    const tSnake = tSheep + 0.005;
    const tBaobab = tSnake + 0.008;
    const tRose = tBaobab + 0.006 * reg.bloomBias;
    // Fairytale passers-by — scene-bound ones live in the grid; the two who are
    // mid-journey in their own stories (Cinderella, Red Riding Hood) walk instead.
    // Deliberately rarer than the rose/well/sheep finds: meeting one should feel
    // like stumbling on someone else's story, not walking through a cast call.
    const tThumb = tRose + 0.0012 * reg.bloomBias;
    const tMermaid = tThumb + 0.0012;
    const tSleeping = tMermaid + 0.0012 * reg.duskBias;
    const tGinger = tSleeping + 0.0012;
    const t0 = tGinger + 0.04*reg.rockBias, t1=t0+0.03*reg.rockBias, t2=t1+0.035, t3=t2+0.035;
    const t4 = t3 + (0.02+e*0.05);
    const t5 = t4 + (0.10+e*0.22) * reg.bloomBias;
    const t6 = t5 + (0.10+e*0.16);
    const t7 = t6 + (0.05+e*0.05);
    const t8 = t7 + 0.04;
    if (r < tAsteroid) type = 'asteroid';
    else if (r < tWell) type = 'well';
    else if (r < tSheep) type = 'sheep';
    else if (r < tSnake) type = 'snake';
    else if (r < tBaobab) type = 'baobab';
    else if (r < tRose) type = 'rose';
    else if (r < tThumb) type = 'thumbelina';
    else if (r < tMermaid) type = 'mermaid';
    else if (r < tSleeping) type = 'sleeping';
    else if (r < tGinger) type = 'gingerbread';
    else if (r < t0) type = 'rock';
    else if (r < t1) type = 'log';
    else if (r < t2) type = 'speedUp';
    else if (r < t3) type = 'slowDown';
    else if (r < t4) type = 'crystal';
    else if (r < t5) type = 'flowers';
    else if (r < t6) type = 'grass';
    else if (r < t7) type = 'bush';
    else if (r < t8) type = 'patch';
    return {
      cx, cy, type,
      x: worldCx, y: worldCy,
      seed: hashCell(cx,cy,4), seed2: hashCell(cx,cy,5), seed3: hashCell(cx,cy,6),
      angle: hashCell(cx,cy,7) * Math.PI * 2,
      pal
    };
  }

  // ================= Fox / game state =================
  const state = {
    foxX:0, foxY:0, dir:{x:0,y:1}, running:false, started:false,
    distance:0, bumps:0, paused:false, facing:'down',
    blinkTimer: randRange(2,5), blinking:false,
    speedMultiplier:1, speedTarget:1, speedVelocity:0, lastSpeedCellKey:null,
    lastRoseCellKey:null, lastWhisperMilestone:0,
    lastWellCellKey:null, lastSheepCellKey:null, lastSnakeCellKey:null, lastAsteroidCellKey:null,
    lastFolkKeys:{},
    wander:false,
  };
  let wanderHeading = 0;
  function randRange(a,b){ return a + Math.random()*(b-a); }
  const SPEED = 145;
  const FOX_RADIUS = 15;
  let frameT = 0;
  const burstParticles = [];
  function spawnBurst(color, count){
    for (let i=0;i<count;i++){
      const a = Math.random()*Math.PI*2;
      const spd = randRange(40,110);
      burstParticles.push({
        x: state.foxX, y: state.foxY,
        vx: Math.cos(a)*spd, vy: Math.sin(a)*spd,
        life: 0.5, maxLife: 0.5,
        color, size: randRange(2,4.5)
      });
    }
  }

  // ================= Canvas grain texture (painted-canvas feel) =================
  const grain = document.createElement('canvas');
  grain.width = 96; grain.height = 96;
  (function(){
    const g = grain.getContext('2d');
    const img = g.createImageData(96,96);
    for (let i=0;i<img.data.length;i+=4){
      const v = 128 + (Math.random()-0.5)*70;
      img.data[i]=v; img.data[i+1]=v; img.data[i+2]=v; img.data[i+3]=255;
    }
    g.putImageData(img,0,0);
  })();
  let grainPattern = null;

  // ================= Firefly particles =================
  const FIREFLIES = [];
  for (let i=0;i<16;i++){
    FIREFLIES.push({
      wx: randRange(-600,600), wy: randRange(-600,600),
      phase: Math.random()*Math.PI*2,
      speed: randRange(0.4,0.9),
      amp: randRange(14,32),
      r: randRange(1.6,3.2),
    });
  }

  // ================= Drawing: ground wash =================
  function groundHsl(pal, jitter){
    return {
      h: pal.hue + (jitter-0.5)*46,
      s: 34 + pal.energy*30,
      l: 11 + pal.mood*28
    };
  }

  function drawGroundWash(camX,camY, t){
    const pal = paletteAt(camX,camY);
    const base = groundHsl(pal, 0.5);
    ctx.fillStyle = hsl(base.h, base.s, base.l);
    ctx.fillRect(0,0,cw,ch);

    const startCx = Math.floor((camX - cw/2) / WASH_CELL) - 1;
    const endCx = Math.floor((camX + cw/2) / WASH_CELL) + 1;
    const startCy = Math.floor((camY - ch/2) / WASH_CELL) - 1;
    const endCy = Math.floor((camY + ch/2) / WASH_CELL) + 1;

    for (let wy=startCy; wy<=endCy; wy++){
      for (let wx=startCx; wx<=endCx; wx++){
        const jx = (hashCell(wx,wy,11)-0.5) * WASH_CELL*0.7;
        const jy = (hashCell(wx,wy,12)-0.5) * WASH_CELL*0.7;
        const wcx = wx*WASH_CELL + WASH_CELL/2 + jx;
        const wcy = wy*WASH_CELL + WASH_CELL/2 + jy;
        const localPal = paletteAt(wcx,wcy);
        const colorSeed = hashCell(wx,wy,13);
        const c = groundHsl(localPal, colorSeed);
        const sx = wcx - camX + cw/2;
        const sy = wcy - camY + ch/2;
        const rad = WASH_CELL*0.62 + hashCell(wx,wy,14)*60;
        if (sx < -rad || sx > cw+rad || sy < -rad || sy > ch+rad) continue;
        const grad = ctx.createRadialGradient(sx,sy,0, sx,sy,rad);
        grad.addColorStop(0, hsl(c.h, c.s, c.l, 0.55));
        grad.addColorStop(1, hsl(c.h, c.s, c.l, 0));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(sx,sy,rad,0,Math.PI*2);
        ctx.fill();
      }
    }
    return pal;
  }

  function drawShadow(sx, sy, rx, ry, alpha){
    ctx.save();
    ctx.translate(sx, sy);
    ctx.scale(1, ry/rx);
    ctx.beginPath();
    ctx.arc(0,0,rx,0,Math.PI*2);
    ctx.fillStyle = `rgba(0,0,0,${alpha!==undefined?alpha:0.28})`;
    ctx.fill();
    ctx.restore();
  }

  function flowerColor(pal, seed){
    // rotate through hue + accent + a warm gold constant for a lacquer-gold accent note
    const pick3 = seed % 1;
    if (pick3 < 0.28) return hsl(pal.hue + 20, 65+pal.energy*20, 62+pal.mood*15);
    if (pick3 < 0.56) return hsl(pal.accentHue, 60+pal.energy*25, 66+pal.mood*12);
    if (pick3 < 0.78) return '#FFD9A8';
    return hsl(pal.hue - 40, 55, 78);
  }
  function foliageColor(pal, seed){
    return hsl(pal.hue + (seed-0.5)*36, 38+pal.energy*30, 30+pal.mood*26);
  }

  function drawFlowers(sx, sy, cell){
    const pal = cell.pal;
    const n = 3 + Math.floor(cell.seed2*3);
    for (let i=0;i<n;i++){
      const a = (i/n)*Math.PI*2 + cell.angle;
      const dist = 8 + hashCell(cell.cx,cell.cy,20+i)*14;
      const fx = sx + Math.cos(a)*dist;
      const fy = sy + Math.sin(a)*dist*0.6;
      const color = flowerColor(pal, hashCell(cell.cx,cell.cy,30+i));
      drawShadow(fx, fy+3, 5, 2.5, 0.22);
      ctx.fillStyle = color;
      for (let p=0;p<5;p++){
        const pa = (p/5)*Math.PI*2;
        ctx.beginPath();
        ctx.ellipse(fx+Math.cos(pa)*3.2, fy+Math.sin(pa)*3.2, 3, 2.1, pa, 0, Math.PI*2);
        ctx.fill();
      }
      ctx.fillStyle = '#FFE9A8';
      ctx.beginPath(); ctx.arc(fx, fy, 2, 0, Math.PI*2); ctx.fill();
      ctx.strokeStyle = foliageColor(pal, 0.2);
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(fx, fy+2); ctx.lineTo(fx, fy+8); ctx.stroke();
    }
  }

  function drawGrassTuft(sx, sy, cell){
    ctx.strokeStyle = foliageColor(cell.pal, cell.seed);
    ctx.lineCap = 'round';
    for (let i=0;i<4;i++){
      const off = (i-1.5)*4;
      const bend = 6 + hashCell(cell.cx,cell.cy,40+i)*6;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(sx+off, sy+6);
      ctx.quadraticCurveTo(sx+off+bend*0.4, sy-4, sx+off+bend*0.3, sy-12);
      ctx.stroke();
    }
  }

  function drawBush(sx, sy, cell){
    const pal = cell.pal;
    drawShadow(sx, sy+10, 16, 5, 0.25);
    ctx.fillStyle = foliageColor(pal, cell.seed);
    for (let i=0;i<4;i++){
      const a = (i/4)*Math.PI*2;
      ctx.beginPath();
      ctx.arc(sx+Math.cos(a)*8, sy+Math.sin(a)*5, 11, 0, Math.PI*2);
      ctx.fill();
    }
    ctx.fillStyle = foliageColor(pal, cell.seed2);
    ctx.beginPath(); ctx.arc(sx, sy-2, 13, 0, Math.PI*2); ctx.fill();
    // glowing flecks
    for (let i=0;i<3;i++){
      const bs = hashCell(cell.cx,cell.cy,50+i);
      const gx = sx+(bs-0.5)*16, gy = sy+(hashCell(cell.cx,cell.cy,60+i)-0.5)*10;
      const glow = ctx.createRadialGradient(gx,gy,0,gx,gy,6);
      glow.addColorStop(0, flowerColor(pal,bs));
      glow.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(gx,gy,6,0,Math.PI*2); ctx.fill();
    }
  }

  function drawPatch(sx, sy, cell){
    const c = groundHsl(cell.pal, cell.seed);
    const grad = ctx.createRadialGradient(sx,sy,0,sx,sy,34);
    grad.addColorStop(0, hsl(c.h,c.s,c.l,0.5));
    grad.addColorStop(1, hsl(c.h,c.s,c.l,0));
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.ellipse(sx,sy,34,20,0,0,Math.PI*2); ctx.fill();
  }

  function drawCrystal(sx, sy, cell){
    const pal = cell.pal;
    drawShadow(sx, sy+12, 14, 5, 0.25);
    const n = 3;
    for (let i=0;i<n;i++){
      const a = (i/n)*Math.PI*2 + cell.angle;
      const d = 4 + i*3;
      const cx2 = sx + Math.cos(a)*d, cy2 = sy + Math.sin(a)*d*0.5;
      const h = 14 + hashCell(cell.cx,cell.cy,70+i)*10;
      const col = i%2===0 ? hsl(pal.hue, 75+pal.energy*20, 62+pal.mood*15) : hsl(pal.accentHue, 75+pal.energy*20, 68+pal.mood*12);
      ctx.save();
      ctx.translate(cx2,cy2);
      ctx.rotate((hashCell(cell.cx,cell.cy,80+i)-0.5)*0.6);
      const grad = ctx.createLinearGradient(0,-h,0,4);
      grad.addColorStop(0, col);
      grad.addColorStop(1, 'rgba(255,255,255,0.15)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(0,-h); ctx.lineTo(5,0); ctx.lineTo(0,6); ctx.lineTo(-5,0); ctx.closePath();
      ctx.fill();
      ctx.restore();
      // glow
      const glow = ctx.createRadialGradient(cx2,cy2-h*0.4,0,cx2,cy2-h*0.4,16);
      glow.addColorStop(0, 'rgba(255,255,255,0.35)');
      glow.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(cx2,cy2-h*0.4,16,0,Math.PI*2); ctx.fill();
    }
  }

  function drawRose(sx, sy, cell, t){
    const pal = cell.pal;
    const roseHue = pal.hue < 0 ? pal.hue + 360 : pal.hue; // let rose keep its own warm identity mostly
    const petalColor = hsl(350 + Math.sin(cell.seed*10)*10, 70, 60);
    const petalDark = hsl(350 + Math.sin(cell.seed*10)*10, 65, 42);
    const stemColor = hsl(130, 35, 28);

    drawShadow(sx, sy+16, 15, 5, 0.28);

    // glass-dome shimmer, gently breathing
    const domePulse = 0.85 + Math.sin((t||0)*1.2 + cell.seed*6)*0.15;
    ctx.save();
    ctx.strokeStyle = hsl(pal.accentHue, 40, 85, 0.28*domePulse);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.ellipse(sx, sy-6, 22, 26, 0, Math.PI*1.08, Math.PI*1.92);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(sx, sy-6, 22, 26, 0, -0.35, 0.35);
    ctx.stroke();
    ctx.restore();

    // stem + leaves
    ctx.strokeStyle = stemColor;
    ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(sx, sy+2); ctx.lineTo(sx, sy+18); ctx.stroke();
    ctx.fillStyle = stemColor;
    ctx.beginPath();
    ctx.ellipse(sx-6, sy+11, 6, 2.6, 0.5, 0, Math.PI*2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(sx+6, sy+15, 6, 2.6, -0.5, 0, Math.PI*2);
    ctx.fill();

    // bloom: layered petal rings for a fuller flower than the small ambient flowers
    for (let ring=2; ring>=0; ring--){
      const rn = 6;
      const rr = 5 + ring*2.6;
      for (let i=0;i<rn;i++){
        const a = (i/rn)*Math.PI*2 + ring*0.4 + cell.angle;
        const px = sx + Math.cos(a)*rr*0.55;
        const py = sy - 4 + Math.sin(a)*rr*0.4;
        ctx.fillStyle = ring===0 ? petalDark : petalColor;
        ctx.beginPath();
        ctx.ellipse(px, py, 4.6-ring*0.6, 6.2-ring*0.8, a, 0, Math.PI*2);
        ctx.fill();
      }
    }
    ctx.fillStyle = '#FFD9A8';
    ctx.beginPath(); ctx.arc(sx, sy-4, 2.2, 0, Math.PI*2); ctx.fill();

    // soft ambient glow marking it as special
    const glow = ctx.createRadialGradient(sx,sy-6,0,sx,sy-6,32);
    glow.addColorStop(0, hsl(350,70,70,0.14*domePulse));
    glow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(sx,sy-6,32,0,Math.PI*2); ctx.fill();
  }

  function drawSpeedUp(sx, sy, cell){
    const pal = cell.pal;
    const col = hsl(pal.accentHue, 75+pal.energy*20, 68);
    const pulse = 0.7 + Math.sin(frameT*4 + cell.seed*10)*0.3;
    drawShadow(sx, sy+10, 16, 5, 0.2);
    // swirling wind arcs
    ctx.save();
    ctx.translate(sx, sy);
    ctx.strokeStyle = col;
    ctx.lineCap = 'round';
    for (let i=0;i<3;i++){
      const rot = frameT*2.4 + i*(Math.PI*2/3);
      const rad = 10 + i*5;
      ctx.globalAlpha = 0.75 - i*0.15;
      ctx.lineWidth = 2.6 - i*0.4;
      ctx.beginPath();
      ctx.arc(0,0,rad, rot, rot + Math.PI*1.15);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.restore();
    // glow core + feather
    const glow = ctx.createRadialGradient(sx,sy,0,sx,sy,20*pulse);
    glow.addColorStop(0, 'rgba(255,255,255,0.55)');
    glow.addColorStop(0.5, col);
    glow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(sx,sy,20*pulse,0,Math.PI*2); ctx.fill();
    ctx.save();
    ctx.translate(sx,sy);
    ctx.rotate(Math.sin(frameT*2+cell.seed*6)*0.3);
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.moveTo(0,-9); ctx.quadraticCurveTo(6,-2,0,9); ctx.quadraticCurveTo(-4,-2,0,-9);
    ctx.fill();
    ctx.restore();
  }

  function drawSlowDown(sx, sy, cell){
    const pal = cell.pal;
    const dh = pal.hue, ds = 30+pal.energy*15, dl = 8+pal.mood*8;
    drawShadow(sx, sy+8, 22, 8, 0.2);
    // murky puddle
    const grad = ctx.createRadialGradient(sx,sy,0,sx,sy,26);
    grad.addColorStop(0, hsl(dh,ds,dl,0.85));
    grad.addColorStop(1, hsl(dh,ds,dl,0));
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.ellipse(sx,sy,26,14,0,0,Math.PI*2); ctx.fill();
    ctx.fillStyle = hsl(dh,20,6,0.55);
    ctx.beginPath(); ctx.ellipse(sx,sy,18,9,0,0,Math.PI*2); ctx.fill();
    // thorny roots curling up
    ctx.strokeStyle = 'rgba(60,40,30,0.8)';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    for (let i=0;i<3;i++){
      const a = (i/3)*Math.PI*2 + cell.angle;
      const rx = sx + Math.cos(a)*10, ry = sy + Math.sin(a)*5;
      ctx.beginPath();
      ctx.moveTo(rx,ry);
      ctx.quadraticCurveTo(rx+Math.cos(a)*6, ry-14, rx+Math.cos(a)*2, ry-20);
      ctx.stroke();
    }
    // slow bubble
    const bob = Math.sin(frameT*1.5 + cell.seed*8)*2;
    ctx.fillStyle = 'rgba(180,160,200,0.35)';
    ctx.beginPath(); ctx.arc(sx+6, sy-2+bob, 2.6, 0, Math.PI*2); ctx.fill();
  }

  function drawRock(sx, sy, cell){
    const pal = cell.pal;
    const rh = pal.hue;
    const c = {
      dark: hsl(rh, 22+pal.energy*10, 8+pal.mood*6),
      base: hsl(rh, 20+pal.energy*12, 16+pal.mood*10),
      light: hsl(rh, 18+pal.energy*10, 28+pal.mood*14),
      vein: hsl(pal.accentHue, 65+pal.energy*20, 68)
    };
    drawShadow(sx, sy+14, 22, 7, 0.32);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(cell.angle*0.3);
    ctx.fillStyle = c.dark;
    ctx.beginPath(); ctx.ellipse(2,4,20,15,0,0,Math.PI*2); ctx.fill();
    ctx.fillStyle = c.base;
    ctx.beginPath(); ctx.ellipse(-3,-2,19,14,0,0,Math.PI*2); ctx.fill();
    ctx.fillStyle = c.light;
    ctx.beginPath(); ctx.ellipse(-7,-7,7,5,0,0,Math.PI*2); ctx.fill();
    // gold-toned crack vein (lacquer inlay), hue complementary to the rock
    ctx.strokeStyle = c.vein;
    ctx.lineWidth = 1.3;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.moveTo(-12,-4);
    ctx.lineTo(-2,2);
    ctx.lineTo(4,-3);
    ctx.lineTo(12,5);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  function drawLog(sx, sy, cell){
    const pal = cell.pal;
    const lh = pal.hue*0.35 + 26*0.65; // bias toward woody brown while keeping a hue tint
    const c = {
      base: hsl(lh, 30+pal.energy*15, 22+pal.mood*10),
      dark: hsl(lh, 32+pal.energy*15, 13+pal.mood*8),
      ring: hsl(pal.accentHue, 55+pal.energy*20, 72)
    };
    drawShadow(sx, sy+10, 26, 7, 0.3);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(cell.angle*0.5);
    ctx.fillStyle = c.base;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(-26,-9,52,18,9); else ctx.rect(-26,-9,52,18);
    ctx.fill();
    ctx.fillStyle = c.dark;
    ctx.beginPath(); ctx.ellipse(-26,0,7,9,0,0,Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(26,0,7,9,0,0,Math.PI*2); ctx.fill();
    ctx.strokeStyle = c.ring;
    ctx.lineWidth = 1.4;
    ctx.globalAlpha = 0.8;
    ctx.beginPath(); ctx.ellipse(-26,0,4,5.5,0,0,Math.PI*2); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(26,0,4,5.5,0,0,Math.PI*2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-18,-6); ctx.lineTo(15,4); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  // ================= Little-Prince-flavored rare finds =================
  function drawBaobab(sx, sy, cell){
    const pal = cell.pal;
    const trunkColor = hsl(pal.hue*0.3 + 24*0.7, 25+pal.energy*10, 14+pal.mood*8);
    const trunkDark = hsl(pal.hue*0.3 + 24*0.7, 28+pal.energy*10, 8+pal.mood*6);
    const canopyColor = foliageColor(pal, cell.seed);
    drawShadow(sx, sy+16, 24, 8, 0.35);
    ctx.save();
    ctx.translate(sx, sy);
    for (let i=0;i<3;i++){
      const off = (i-1)*9;
      const lean = (hashCell(cell.cx,cell.cy,90+i)-0.5)*6;
      ctx.fillStyle = i===1 ? trunkColor : trunkDark;
      ctx.beginPath();
      ctx.moveTo(off-5, 14);
      ctx.quadraticCurveTo(off-6+lean, -10, off-3+lean, -30);
      ctx.lineTo(off+3+lean, -30);
      ctx.quadraticCurveTo(off+6+lean, -10, off+5, 14);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = canopyColor;
    for (let i=0;i<3;i++){
      const off = (i-1)*9;
      ctx.beginPath();
      ctx.arc(off, -32 - (i%2)*4, 14, 0, Math.PI*2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawWell(sx, sy, cell){
    const pal = cell.pal;
    const stone = hsl(pal.hue*0.2+30, 12, 55);
    const stoneDark = hsl(pal.hue*0.2+30, 14, 38);
    drawShadow(sx, sy+12, 20, 7, 0.3);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.fillStyle = stoneDark;
    ctx.beginPath(); ctx.ellipse(0, 4, 18, 9, 0, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = stone;
    ctx.beginPath(); ctx.ellipse(0, 0, 18, 9, 0, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = stoneDark;
    ctx.beginPath(); ctx.ellipse(0, 0, 11, 5.5, 0, 0, Math.PI*2); ctx.fill();
    ctx.strokeStyle = 'rgba(60,45,30,0.8)';
    ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.moveTo(-14,-2); ctx.lineTo(-14,-22); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(14,-2); ctx.lineTo(14,-22); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-16,-22); ctx.lineTo(16,-22); ctx.stroke();
    const glow = ctx.createRadialGradient(0,0,0,0,0,10);
    glow.addColorStop(0, 'rgba(255,255,255,0.5)');
    glow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(0,0,10,0,Math.PI*2); ctx.fill();
    ctx.restore();
  }

  function drawSheepBox(sx, sy, cell){
    const wood = hsl(30, 35, 32);
    const woodDark = hsl(30, 35, 20);
    drawShadow(sx, sy+12, 16, 5, 0.28);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.fillStyle = wood;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(-15,-12,30,24,3); else ctx.rect(-15,-12,30,24);
    ctx.fill();
    ctx.strokeStyle = woodDark;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(-15,-12,30,24);
    ctx.beginPath(); ctx.moveTo(-15,0); ctx.lineTo(15,0); ctx.stroke();
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    [-8,0,8].forEach(dx=>{ ctx.beginPath(); ctx.arc(dx,-4,2.4,0,Math.PI*2); ctx.fill(); });
    ctx.restore();
  }

  function drawSnake(sx, sy, cell){
    const pal = cell.pal;
    const col = hsl(48+pal.hue*0.05, 55, 48);
    drawShadow(sx, sy+6, 22, 5, 0.22);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(cell.angle*0.3);
    ctx.strokeStyle = col;
    ctx.lineCap = 'round';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(-20, 4);
    ctx.quadraticCurveTo(-8, -8, 0, 2);
    ctx.quadraticCurveTo(8, 10, 20, -2);
    ctx.stroke();
    // the ambiguous bulge — a hat, or a boa digesting an elephant
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.ellipse(2, 1, 9, 6, -0.2, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.beginPath(); ctx.arc(-19, 3.5, 1.6, 0, Math.PI*2); ctx.fill();
    ctx.restore();
  }

  function drawAsteroid(sx, sy, cell){
    const pal = cell.pal;
    const bodyCol = hsl(pal.accentHue, 35+pal.energy*15, 30+pal.mood*10);
    const glow = ctx.createRadialGradient(sx, sy-6, 0, sx, sy-6, 30);
    glow.addColorStop(0, hsl(pal.accentHue, 60, 75, 0.3));
    glow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(sx, sy-6, 30, 0, Math.PI*2); ctx.fill();
    drawShadow(sx, sy+8, 14, 4, 0.2);
    ctx.save();
    ctx.translate(sx, sy-6);
    ctx.fillStyle = bodyCol;
    ctx.beginPath(); ctx.arc(0, 0, 13, 0, Math.PI*2); ctx.fill();
    ctx.strokeStyle = hsl(pal.accentHue, 60, 80, 0.6);
    ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.ellipse(0, 2, 20, 5, 0, 0, Math.PI*2); ctx.stroke();
    ctx.fillStyle = '#2A1B3D';
    ctx.beginPath(); ctx.ellipse(0, -13, 1.6, 4, 0, 0, Math.PI*2); ctx.fill();
    ctx.restore();
  }

  function drawObject(sx, sy, cell){
    switch(cell.type){
      case 'flowers': drawFlowers(sx,sy,cell); break;
      case 'grass': drawGrassTuft(sx,sy,cell); break;
      case 'bush': drawBush(sx,sy,cell); break;
      case 'patch': drawPatch(sx,sy,cell); break;
      case 'crystal': drawCrystal(sx,sy,cell); break;
      case 'rose': drawRose(sx,sy,cell,frameT); break;
      case 'speedUp': drawSpeedUp(sx,sy,cell); break;
      case 'slowDown': drawSlowDown(sx,sy,cell); break;
      case 'rock': drawRock(sx,sy,cell); break;
      case 'log': drawLog(sx,sy,cell); break;
      case 'baobab': drawBaobab(sx,sy,cell); break;
      case 'well': drawWell(sx,sy,cell); break;
      case 'sheep': drawSheepBox(sx,sy,cell); break;
      case 'snake': drawSnake(sx,sy,cell); break;
      case 'asteroid': drawAsteroid(sx,sy,cell); break;
      case 'thumbelina': drawThumbelina(sx,sy,cell,frameT); break;
      case 'mermaid': drawMermaid(sx,sy,cell,frameT); break;
      case 'sleeping': drawSleepingBeauty(sx,sy,cell,frameT); break;
      case 'gingerbread': drawGingerbread(sx,sy,cell,frameT); break;
    }
  }

  // ================= Aurora ribbons =================
  function drawAurora(pal, t){
    // aurora emerges naturally in darker, higher-energy stretches of the world --
    // a continuous function of the field, not an on/off biome flag
    const intensity = Math.min(0.95, Math.max(0, (1 - pal.mood) * 0.75 + pal.energy*0.4 - 0.35));
    if (intensity < 0.03) return;
    const cols = [
      hsl(pal.hue, 80, 72),
      hsl(pal.accentHue, 80, 72),
      hsl(pal.hue + 300, 80, 72)
    ];

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    // Faked softness via a wide low-alpha halo pass + a narrower core pass —
    // avoids ctx.filter blur, which is a CPU-bound, uncached, per-frame cost
    // on most mobile WebViews and was the main cause of dropped frames.
    for (let i=0;i<3;i++){
      const baseY = ch*0.16 + i*ch*0.09;
      const pts = [];
      const segs = 5;
      for (let s=0;s<=segs;s++){
        const px = (s/segs)*cw;
        const n = valueNoise(px*0.006 + t*0.06 + i*30, t*0.15 + i*10, 300+i);
        const py = baseY + (n-0.5)*70;
        pts.push([px,py]);
      }
      const buildPath = ()=>{
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let s=1;s<pts.length;s++){
          const mx = (pts[s-1][0]+pts[s][0])/2, my=(pts[s-1][1]+pts[s][1])/2;
          ctx.quadraticCurveTo(pts[s-1][0],pts[s-1][1],mx,my);
        }
      };
      ctx.strokeStyle = cols[i%cols.length];
      const baseAlpha = intensity * (0.22 - i*0.03);
      buildPath();
      ctx.lineWidth = (26 + i*6) * 2.1;
      ctx.globalAlpha = baseAlpha * 0.35;
      ctx.stroke();
      buildPath();
      ctx.lineWidth = 26 + i*6;
      ctx.globalAlpha = baseAlpha;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.restore();
  }

  // ================= Fireflies =================
  function drawFireflies(camX,camY,t,pal){
    const color = hsl(pal.accentHue, 60+pal.energy*25, 78);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const f of FIREFLIES){
      // wrap fireflies around the fox so they always stay near visible area
      let dx = f.wx - camX, dy = f.wy - camY;
      const range = 700;
      dx = ((dx + range) % (range*2) + range*2) % (range*2) - range;
      dy = ((dy + range) % (range*2) + range*2) % (range*2) - range;
      const sx = cw/2 + dx + Math.sin(t*f.speed + f.phase)*f.amp;
      const sy = ch/2 + dy + Math.cos(t*f.speed*0.8 + f.phase)*f.amp*0.7;
      if (sx<-20||sx>cw+20||sy<-20||sy>ch+20) continue;
      const glowAlpha = 0.35 + Math.sin(t*2 + f.phase)*0.25;
      const grad = ctx.createRadialGradient(sx,sy,0,sx,sy,f.r*6);
      grad.addColorStop(0, color);
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.globalAlpha = Math.max(0.1, glowAlpha);
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.arc(sx,sy,f.r*6,0,Math.PI*2); ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath(); ctx.arc(sx,sy,f.r*0.6,0,Math.PI*2); ctx.fill();
    }
    ctx.restore();
  }

  // ~5.5 breaths/min — a slow ambient pulse meant to be felt, not noticed.
  const BREATH_PERIOD = 11;
  function breathPhase(t){ return 0.5 + 0.5*Math.sin(t * (Math.PI*2/BREATH_PERIOD)); }

  function drawVignette(breath){
    const b = breath===undefined ? 0.5 : breath;
    const grad = ctx.createRadialGradient(cw/2,ch/2,ch*(0.23+b*0.03), cw/2,ch/2,ch*0.75);
    grad.addColorStop(0,'rgba(0,0,0,0)');
    grad.addColorStop(1,'rgba(0,0,0,'+(0.33+b*0.08)+')');
    ctx.fillStyle = grad;
    ctx.fillRect(0,0,cw,ch);
  }

  function drawGrain(){
    if (!grainPattern){ grainPattern = ctx.createPattern(grain,'repeat'); }
    ctx.save();
    ctx.globalAlpha = 0.05;
    ctx.globalCompositeOperation = 'overlay';
    ctx.fillStyle = grainPattern;
    ctx.fillRect(0,0,cw,ch);
    ctx.restore();
  }

  // ================= Fox drawing =================
  function drawFox(sx, sy, t, pal, speedFactor){
    const running = state.running && !state.paused;
    const sf = running ? (speedFactor || 1) : 1;
    const bob = running ? Math.abs(Math.sin(t*11*sf)) * (4 + Math.min(3, sf-1)*2) : Math.sin(t*1.6)*1.2;
    const legPhase = t*11*sf;
    const lean = running ? 6 + Math.min(6, (sf-1)*8) : 0;
    let tiltX = 0;
    if (state.facing==='left') tiltX = -lean;
    if (state.facing==='right') tiltX = lean;

    const glowColor = hsl(pal.accentHue, 60+pal.energy*25, 82);
    const breath = breathPhase(t);

    ctx.save();
    ctx.translate(sx, sy - bob);

    // ambient glow halo, gently breathing for legibility against dark painterly ground
    const halo = ctx.createRadialGradient(0,6,0,0,6,44+breath*6);
    halo.addColorStop(0, 'rgba(255,255,255,'+(0.13+breath*0.06)+')');
    halo.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(0,6,44+breath*6,0,Math.PI*2); ctx.fill();

    drawShadow(0, 26, 20, 6, 0.35);

    if (running){
      ctx.save();
      ctx.globalAlpha = 0.35;
      const puffCount = sf > 1.3 ? 4 : 2;
      for (let i=0;i<puffCount;i++){
        const ph = (t*4*sf + i*0.5) % 1;
        const dx = -state.dir.x * (10 + ph*20*sf);
        const dy = -state.dir.y * (6 + ph*12*sf) + 20;
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath(); ctx.arc(dx, dy, 4*(1-ph)+2, 0, Math.PI*2); ctx.fill();
      }
      ctx.restore();
    }

    ctx.rotate(tiltX*Math.PI/180);

    const wag = Math.sin(t*(running?9*sf:2.2)) * (running? 14: 6);
    ctx.save();
    ctx.translate(-16, 6);
    ctx.rotate((20+wag)*Math.PI/180);
    ctx.fillStyle = '#F4923B';
    ctx.beginPath(); ctx.ellipse(0,0,16,9,0,0,Math.PI*2); ctx.fill();
    ctx.fillStyle = '#FFF3E0';
    ctx.beginPath(); ctx.ellipse(10,0,7,5,0,0,Math.PI*2); ctx.fill();
    ctx.restore();

    ctx.fillStyle = '#DE7A28';
    const legLift = running ? Math.sin(legPhase)*4 : 0;
    const legLift2 = running ? Math.sin(legPhase+Math.PI)*4 : 0;
    ctx.beginPath(); ctx.ellipse(-9, 20+Math.max(0,legLift), 5, 6, 0,0,Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(9, 20+Math.max(0,legLift2), 5, 6, 0,0,Math.PI*2); ctx.fill();

    ctx.fillStyle = '#F4923B';
    ctx.beginPath(); ctx.ellipse(0, 4, 20, 17, 0, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = '#FFF3E0';
    ctx.beginPath(); ctx.ellipse(0, 11, 12, 9, 0, 0, Math.PI*2); ctx.fill();

    ctx.save();
    ctx.translate(0, -16);

    ctx.fillStyle = '#F4923B';
    ctx.beginPath();
    ctx.moveTo(-14,-4); ctx.lineTo(-19,-22); ctx.lineTo(-6,-10); ctx.closePath(); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(14,-4); ctx.lineTo(19,-22); ctx.lineTo(6,-10); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#FFC299';
    ctx.beginPath();
    ctx.moveTo(-13,-7); ctx.lineTo(-16,-18); ctx.lineTo(-8,-11); ctx.closePath(); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(13,-7); ctx.lineTo(16,-18); ctx.lineTo(8,-11); ctx.closePath(); ctx.fill();

    ctx.fillStyle = '#F4923B';
    ctx.beginPath(); ctx.arc(0,0,17,0,Math.PI*2); ctx.fill();
    ctx.fillStyle = '#FFF3E0';
    ctx.beginPath(); ctx.ellipse(0,7,10,7,0,0,Math.PI*2); ctx.fill();

    ctx.fillStyle = 'rgba(255,158,181,0.6)';
    ctx.beginPath(); ctx.ellipse(-11,4,4,2.6,0,0,Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(11,4,4,2.6,0,0,Math.PI*2); ctx.fill();

    const eyeOffX = state.facing==='left' ? -2 : state.facing==='right' ? 2 : 0;
    const blinkY = state.blinking ? 0.15 : 1;
    ctx.fillStyle = '#3A2A1E';
    ctx.save(); ctx.translate(-6+eyeOffX, -1); ctx.scale(1, blinkY);
    ctx.beginPath(); ctx.arc(0,0,3.4,0,Math.PI*2); ctx.fill(); ctx.restore();
    ctx.save(); ctx.translate(6+eyeOffX, -1); ctx.scale(1, blinkY);
    ctx.beginPath(); ctx.arc(0,0,3.4,0,Math.PI*2); ctx.fill(); ctx.restore();
    if (!state.blinking){
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath(); ctx.arc(-7+eyeOffX,-2.2,1,0,Math.PI*2); ctx.fill();
      ctx.beginPath(); ctx.arc(5+eyeOffX,-2.2,1,0,Math.PI*2); ctx.fill();
    }

    ctx.fillStyle = '#3A2A1E';
    ctx.beginPath();
    ctx.moveTo(-2.2,6); ctx.lineTo(2.2,6); ctx.lineTo(0,9.5); ctx.closePath(); ctx.fill();

    ctx.restore();
    ctx.restore();
  }

  // ================= Fairytale folk =================
  // Passers-by from other people's stories. They are *people*, so they reuse the
  // fox's chibi proportions (oversized round head, dot eyes, blush) rather than the
  // prop-riddle style used for the sheep-crate and the boa/hat — a spindle alone
  // doesn't read as Sleeping Beauty; a girl asleep beside one does.
  const SKIN = '#FFE2C4';

  const THUMBELINA_WHISPERS = [
    '花瓣合上的时候，她比谁都睡得安稳',
    '田鼠说她太小，配不上做邻居，她只是笑笑没接话',
    '燕子伤得很重那年，是她把自己的毯子让了出去',
    '别人替她安排的婚事，她一次都没答应过',
    '后来才知道，她的国王，翅膀比她还透明'
  ];
  const MERMAID_WHISPERS = [
    '走一步，像踩在刀尖上，她一声都没喊',
    '她本可以说，却一直没说',
    '姐姐们把头发剪短，换回一把刀，她没接',
    '黎明前，她纵身跳进了海里，没有回头',
    '浪花散开的地方，风比别处更轻一点'
  ];
  const CINDERELLA_WHISPERS = [
    '她数着钟声，第十二下之前必须跑出去',
    '留在台阶上的那只鞋，比她本人先被记住',
    '姐姐们削掉了脚跟，鞋还是不合脚',
    '灰烬里长出来的树，年年都替她开花',
    '鸽子说，谎话藏不住，鞋里有血'
  ];
  const REDHOOD_WHISPERS = [
    '篮子里的东西，是给外婆的，不是给陌生人看的',
    '狼问她走哪条路，她如实说了，后来常常想起这件事',
    '外婆的耳朵、眼睛、牙齿，一样一样地不对劲',
    '猎人经过时，天刚好还没黑透',
    '后来她学会了——礼貌，不等于要老实回答陌生人'
  ];
  const GINGERBREAD_WHISPERS = [
    '面包屑撒下去了，鸟比孩子先找到',
    '糖做的屋顶，第一口最甜，后面就说不好了',
    '她把弟弟推进炉子前，先把自己的手擦干净',
    '走出森林那天，两人谁都没回头看一眼',
    '后来家里桌上，再没缺过一顿饭'
  ];
  const SLEEPING_WHISPERS = [
    '纺锤只扎破了一根手指，代价是一百年',
    '宫殿里的时钟，停在了同一秒，谁都没再上发条',
    '荆棘长得比城墙高，倒也挡住了不该来的人',
    '睡着的这段时间，她其实什么梦都没做',
    '醒来第一句话不是"谢谢"，是"这是多久之后"'
  ];

  // The scene-bound folk: they belong to a place (a flower, sea-foam, briars, a
  // house), so they stay in the deterministic grid rather than wandering.
  const FOLK_ZONES = [
    { type:'thumbelina',  radius:34, icon:'🌷', whispers:THUMBELINA_WHISPERS },
    { type:'mermaid',     radius:34, icon:'🫧', whispers:MERMAID_WHISPERS },
    { type:'sleeping',    radius:40, icon:'🧵', whispers:SLEEPING_WHISPERS },
    { type:'gingerbread', radius:44, icon:'🍬', whispers:GINGERBREAD_WHISPERS },
  ];

  function chibiHead(x, y, r, opts){
    const o = opts || {};
    ctx.fillStyle = o.skin || SKIN;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = 'rgba(255,158,181,0.5)';
    ctx.beginPath(); ctx.ellipse(x-r*0.6, y+r*0.26, r*0.23, r*0.14, 0,0,Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(x+r*0.6, y+r*0.26, r*0.23, r*0.14, 0,0,Math.PI*2); ctx.fill();
    const ex = r*0.35, ey = -r*0.02;
    if (o.eyes === 'closed'){
      ctx.strokeStyle = '#3A2A1E';
      ctx.lineWidth = Math.max(1, r*0.1);
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(x-ex, y+ey, r*0.2, Math.PI*1.12, Math.PI*1.88); ctx.stroke();
      ctx.beginPath(); ctx.arc(x+ex, y+ey, r*0.2, Math.PI*1.12, Math.PI*1.88); ctx.stroke();
    } else {
      const er = r*0.18;
      ctx.fillStyle = '#3A2A1E';
      ctx.beginPath(); ctx.arc(x-ex, y+ey, er, 0, Math.PI*2); ctx.fill();
      ctx.beginPath(); ctx.arc(x+ex, y+ey, er, 0, Math.PI*2); ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath(); ctx.arc(x-ex-er*0.3, y+ey-er*0.42, er*0.33, 0, Math.PI*2); ctx.fill();
      ctx.beginPath(); ctx.arc(x+ex-er*0.3, y+ey-er*0.42, er*0.33, 0, Math.PI*2); ctx.fill();
    }
  }

  function specialGlow(sx, sy, rad, col){
    const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, rad);
    g.addColorStop(0, col);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(sx, sy, rad, 0, Math.PI*2); ctx.fill();
  }

  // 拇指姑娘 — a tulip held open like a cradle, a girl small enough to sleep in it
  function drawThumbelina(sx, sy, cell, t){
    const petalHue = 330 + Math.sin(cell.seed*9)*30;
    const sway = Math.sin((t||0)*0.9 + cell.seed*6) * 0.06;
    drawShadow(sx, sy+16, 14, 5, 0.26);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(sway);
    ctx.strokeStyle = hsl(130, 35, 30); ctx.lineWidth = 2.4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(0, 4); ctx.lineTo(0, 18); ctx.stroke();
    ctx.fillStyle = hsl(130, 35, 30);
    ctx.beginPath(); ctx.ellipse(-6, 12, 6, 2.6, 0.5, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = hsl(petalHue, 62, 44);
    ctx.beginPath(); ctx.ellipse(0, -3, 15, 13, 0, Math.PI, Math.PI*2); ctx.fill();
    chibiHead(0, -7, 6.2, { eyes:'closed' });
    ctx.fillStyle = hsl(petalHue+18, 45, 82);
    ctx.beginPath(); ctx.ellipse(0, -1, 6.5, 4, 0, 0, Math.PI*2); ctx.fill();
    ctx.strokeStyle = '#C98A4B'; ctx.lineWidth = 1.3;
    ctx.beginPath(); ctx.moveTo(-4,-11); ctx.quadraticCurveTo(-7,-14,-4.5,-15); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(4,-11); ctx.quadraticCurveTo(7,-14,4.5,-15); ctx.stroke();
    ctx.fillStyle = hsl(petalHue, 70, 62);
    ctx.beginPath();
    ctx.moveTo(-14,-3); ctx.quadraticCurveTo(-16,7,-7,8); ctx.quadraticCurveTo(-11,1,-9,-4); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(14,-3); ctx.quadraticCurveTo(16,7,7,8); ctx.quadraticCurveTo(11,1,9,-4); ctx.fill();
    ctx.beginPath(); ctx.ellipse(0, 2, 9, 7, 0, 0, Math.PI); ctx.fill();
    ctx.restore();
    specialGlow(sx, sy-8, 30, hsl(petalHue, 70, 78, 0.16));
  }

  // 小美人鱼 — girl above, fish below; the foam she is about to become underneath
  function drawMermaid(sx, sy, cell, t){
    const bob = Math.sin((t||0)*1.1 + cell.seed*7) * 1.6;
    drawShadow(sx, sy+12, 18, 5, 0.2);
    ctx.save();
    ctx.translate(sx, sy + bob);
    ctx.fillStyle = 'rgba(232,248,255,0.45)';
    [[-15,18,6],[-5,21,5],[8,19,6],[16,15,4]].forEach(f=>{
      ctx.beginPath(); ctx.arc(f[0], f[1], f[2], 0, Math.PI*2); ctx.fill();
    });
    // tail: a body that tapers at the waist, then flares into a split fluke —
    // without the taper and the notch it just reads as a coloured blob
    const tail = ctx.createLinearGradient(0, -2, 0, 22);
    tail.addColorStop(0, hsl(168, 58, 42));
    tail.addColorStop(0.55, hsl(190, 52, 52));
    tail.addColorStop(1, hsl(285, 48, 70));
    ctx.fillStyle = tail;
    ctx.beginPath();
    ctx.moveTo(-5, 1);
    ctx.quadraticCurveTo(-7, 9, -4, 14);   // taper down the tail
    ctx.quadraticCurveTo(-16, 15, -17, 24); // left fluke
    ctx.quadraticCurveTo(-8, 20, 0, 17);    // notch between the flukes
    ctx.quadraticCurveTo(8, 20, 17, 24);    // right fluke
    ctx.quadraticCurveTo(16, 15, 4, 14);
    ctx.quadraticCurveTo(7, 9, 5, 1);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0,3); ctx.lineTo(0,16); ctx.stroke();
    ctx.fillStyle = SKIN;
    ctx.beginPath(); ctx.ellipse(0, -5, 6.5, 8, 0, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = hsl(200, 45, 22);
    ctx.beginPath();
    ctx.moveTo(-2,-18);
    ctx.quadraticCurveTo(-19,-15,-21,2);
    ctx.quadraticCurveTo(-13,-6,-8,-12);
    ctx.fill();
    chibiHead(0, -17, 11, { eyes:'closed' });
    ctx.fillStyle = hsl(200, 45, 22);
    ctx.beginPath(); ctx.ellipse(0, -22, 11, 6, 0, Math.PI, Math.PI*2); ctx.fill();
    ctx.restore();
    specialGlow(sx, sy-6, 34, 'rgba(150,230,255,0.16)');
  }

  // 灰姑娘 — mid-flight, one foot bare, the slipper already behind her
  function drawCinderella(sx, sy, e, t){
    const step = Math.sin((t||0)*6 + e.seed*5);
    drawShadow(sx, sy+18, 15, 5, 0.26);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.save();
    ctx.translate(-24, 16);
    ctx.fillStyle = 'rgba(198,232,255,0.8)';
    ctx.beginPath();
    ctx.moveTo(-6,2); ctx.quadraticCurveTo(-6,-4,2,-4); ctx.quadraticCurveTo(7,-4,7,2);
    ctx.lineTo(6,3); ctx.lineTo(5,7); ctx.lineTo(3,7); ctx.lineTo(3,3); ctx.lineTo(-6,3);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.restore();
    ctx.fillStyle = 'rgba(240,140,50,0.75)';
    [[-34,19,2],[-30,22,1.5],[-38,22,1.6]].forEach(p=>{
      ctx.beginPath(); ctx.arc(p[0],p[1],p[2],0,Math.PI*2); ctx.fill();
    });
    ctx.strokeStyle = SKIN; ctx.lineWidth = 3.4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-3, 8); ctx.lineTo(-4, 18); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(4, 8); ctx.lineTo(9, 13 - Math.abs(step)*3); ctx.stroke();
    const gown = ctx.createLinearGradient(0,-8,0,12);
    gown.addColorStop(0, '#FFF4D6');
    gown.addColorStop(1, '#E8C486');
    ctx.fillStyle = gown;
    ctx.beginPath();
    ctx.moveTo(-6,-8); ctx.lineTo(6,-8);
    ctx.quadraticCurveTo(15, 8, 13, 11);
    ctx.quadraticCurveTo(0, 14, -13, 11);
    ctx.quadraticCurveTo(-15, 8, -6,-8);
    ctx.fill();
    chibiHead(0, -17, 11, {});
    ctx.fillStyle = '#E0B060';
    ctx.beginPath(); ctx.ellipse(0, -22, 11, 6.5, 0, Math.PI, Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(-11, -15, 4, 7, 0.2, 0, Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(11, -15, 4, 7, -0.2, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = '#FFD86B';
    ctx.beginPath();
    ctx.moveTo(-5,-26); ctx.lineTo(-2.5,-30); ctx.lineTo(0,-26); ctx.lineTo(2.5,-30); ctx.lineTo(5,-26);
    ctx.closePath(); ctx.fill();
    ctx.restore();
    specialGlow(sx, sy-10, 32, 'rgba(255,225,150,0.15)');
  }

  // 小红帽 — the hood is worn by a child, and the wolf waits a little way off
  function drawRedHood(sx, sy, e, t){
    const step = Math.sin((t||0)*5 + e.seed*4);
    drawShadow(sx, sy+18, 14, 5, 0.28);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.strokeStyle = '#6B4A32'; ctx.lineWidth = 3.4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-3,10); ctx.lineTo(-4+step*2, 18); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(3,10); ctx.lineTo(4-step*2, 18); ctx.stroke();
    ctx.fillStyle = '#8A5A32';
    ctx.beginPath(); ctx.moveTo(11,6); ctx.lineTo(21,6); ctx.lineTo(19,14); ctx.lineTo(13,14); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#8A5A32'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(16, 6, 4, Math.PI, 0); ctx.stroke();
    ctx.fillStyle = '#C8232C';
    ctx.beginPath();
    ctx.moveTo(-7,-10); ctx.lineTo(7,-10);
    ctx.quadraticCurveTo(13,6,11,11);
    ctx.lineTo(-11,11);
    ctx.quadraticCurveTo(-13,6,-7,-10);
    ctx.fill();
    chibiHead(0, -16, 10, {});
    ctx.fillStyle = '#E03A42';
    ctx.beginPath();
    ctx.moveTo(-12,-13);
    ctx.quadraticCurveTo(-11,-30, 0,-30);
    ctx.quadraticCurveTo(11,-30, 12,-13);
    ctx.quadraticCurveTo(6,-19, 0,-19);
    ctx.quadraticCurveTo(-6,-19, -12,-13);
    ctx.fill();
    ctx.fillStyle = 'rgba(140,20,26,0.5)';
    ctx.beginPath();
    ctx.moveTo(-12,-13); ctx.quadraticCurveTo(0,-20, 12,-13);
    ctx.quadraticCurveTo(0,-16,-12,-13);
    ctx.fill();
    ctx.restore();
    const wx = sx + 42, wy = sy + 8;
    ctx.save();
    ctx.fillStyle = 'rgba(12,16,14,0.7)';
    ctx.beginPath(); ctx.ellipse(wx, wy+4, 15, 8, 0, 0, Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(wx-7,wy-1); ctx.lineTo(wx-4,wy-9); ctx.lineTo(wx-1,wy-1); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(wx+1,wy-1); ctx.lineTo(wx+4,wy-9); ctx.lineTo(wx+7,wy-1); ctx.closePath(); ctx.fill();
    ctx.restore();
    const blink = 0.6 + Math.sin((t||0)*3 + e.seed*9)*0.4;
    specialGlow(wx-4, wy, 7, 'rgba(255,214,60,'+(0.5*blink).toFixed(3)+')');
    specialGlow(wx+4, wy, 7, 'rgba(255,214,60,'+(0.5*blink).toFixed(3)+')');
    ctx.fillStyle = 'rgba(255,226,90,'+(0.75*blink).toFixed(3)+')';
    ctx.beginPath(); ctx.arc(wx-4, wy, 1.7, 0, Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.arc(wx+4, wy, 1.7, 0, Math.PI*2); ctx.fill();
  }

  // 糖果屋 — Gretel reaching for a house that is too sweet to be safe
  function drawGingerbread(sx, sy, cell, t){
    drawShadow(sx+14, sy+16, 24, 7, 0.28);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.fillStyle = '#B5742F';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(2,-6,30,22,3); else ctx.rect(2,-6,30,22);
    ctx.fill();
    ctx.fillStyle = '#8E5620';
    ctx.beginPath(); ctx.moveTo(-1,-6); ctx.lineTo(17,-24); ctx.lineTo(35,-6); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#FFFDF6';
    for (let i=0;i<8;i++){
      ctx.beginPath(); ctx.arc(i*4.6, -5.5, 2.4, 0, Math.PI); ctx.fill();
    }
    ctx.save();
    ctx.translate(26,-20);
    ctx.lineWidth = 2.6; ctx.lineCap = 'round';
    for (let i=0;i<5;i++){
      ctx.strokeStyle = i%2 ? '#FFFFFF' : '#E23B3B';
      ctx.beginPath(); ctx.arc(0, 0, 4, Math.PI + i*0.32, Math.PI + (i+1)*0.32); ctx.stroke();
    }
    ctx.strokeStyle = '#E23B3B'; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(4,0); ctx.lineTo(4,7); ctx.stroke();
    ctx.restore();
    [['#FF7EB6',8,2],['#7EE8C0',17,6],['#FFE04D',26,3]].forEach(c=>{
      ctx.fillStyle = c[0];
      ctx.beginPath(); ctx.arc(c[1], c[2], 2.6, 0, Math.PI*2); ctx.fill();
    });
    ctx.fillStyle = '#6E3F17';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(13,4,8,12,2); else ctx.rect(13,4,8,12);
    ctx.fill();
    const reach = Math.sin((t||0)*1.4 + cell.seed*5)*2;
    ctx.translate(-20, 2);
    ctx.strokeStyle = '#5E4630'; ctx.lineWidth = 3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-2,8); ctx.lineTo(-3,15); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(2,8); ctx.lineTo(3,15); ctx.stroke();
    ctx.fillStyle = '#5B7FB0';
    ctx.beginPath();
    ctx.moveTo(-5,-6); ctx.lineTo(5,-6); ctx.quadraticCurveTo(9,6,7,9); ctx.lineTo(-7,9); ctx.quadraticCurveTo(-9,6,-5,-6);
    ctx.fill();
    ctx.fillStyle = '#FFFDF6';
    ctx.beginPath(); ctx.ellipse(0,4,4.5,4.5,0,0,Math.PI*2); ctx.fill();
    ctx.strokeStyle = SKIN; ctx.lineWidth = 2.8;
    ctx.beginPath(); ctx.moveTo(5,-3); ctx.lineTo(12,-6+reach); ctx.stroke();
    chibiHead(0,-14,9.5,{});
    ctx.fillStyle = '#7A4A20';
    ctx.beginPath(); ctx.ellipse(0,-19,9.5,5.5,0,Math.PI,Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.arc(-10,-16,4,0,Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.arc(10,-16,4,0,Math.PI*2); ctx.fill();
    ctx.restore();
    ctx.fillStyle = 'rgba(196,158,110,0.8)';
    for (let i=0;i<5;i++){
      ctx.beginPath(); ctx.arc(sx-32-i*9, sy+18+Math.sin(i)*3, 1.6, 0, Math.PI*2); ctx.fill();
    }
    specialGlow(sx+16, sy-6, 36, 'rgba(255,190,120,0.14)');
  }

  // 睡美人 — the sleeper is the subject; spindle and briars only explain why
  function drawSleepingBeauty(sx, sy, cell, t){
    const breath = Math.sin((t||0)*0.8 + cell.seed*5)*0.8;
    drawShadow(sx+4, sy+10, 26, 7, 0.3);
    ctx.save();
    ctx.translate(sx, sy + breath*0.3);
    ctx.fillStyle = '#4A3260';
    ctx.beginPath();
    ctx.moveTo(-14,-4);
    ctx.quadraticCurveTo(-34,-13,-39,2);
    ctx.quadraticCurveTo(-27,8,-14,8);
    ctx.fill();
    // gown lit brighter than the ground so the sleeper, not the spindle, reads first
    const gown = ctx.createLinearGradient(-12,-8,28,10);
    gown.addColorStop(0, '#7C6AA8');
    gown.addColorStop(1, '#42386A');
    ctx.fillStyle = gown;
    ctx.beginPath(); ctx.ellipse(9, 1, 23, 10, 0.04, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.beginPath(); ctx.ellipse(6, -3, 16, 4, 0.05, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = SKIN;
    ctx.beginPath(); ctx.arc(2, -3, 3, 0, Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.arc(7, -1.5, 3, 0, Math.PI*2); ctx.fill();
    ctx.save();
    ctx.translate(-15, -5);
    ctx.rotate(-0.38);
    chibiHead(0, 0, 12, { eyes:'closed' });
    ctx.fillStyle = '#4A3260';
    ctx.beginPath(); ctx.ellipse(0,-5,12,7,0,Math.PI,Math.PI*2); ctx.fill();
    ctx.restore();
    ctx.restore();
    specialGlow(sx-14, sy-6, 34, 'rgba(190,170,255,0.13)');
    const spx = sx + 32, spy = sy - 2;
    ctx.save();
    ctx.fillStyle = '#8A6034';
    ctx.beginPath(); ctx.ellipse(spx, spy+12, 7, 3, 0, 0, Math.PI*2); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(spx-3, spy+11); ctx.lineTo(spx, spy-16); ctx.lineTo(spx+3, spy+11);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#A87B49';
    ctx.beginPath(); ctx.ellipse(spx, spy+1, 4.5, 6, 0, 0, Math.PI*2); ctx.fill();
    ctx.restore();
    ctx.strokeStyle = '#1E3A2A'; ctx.lineWidth = 2; ctx.lineCap = 'round';
    for (let i=0;i<4;i++){
      const off = i*0.9 + cell.seed*3;
      ctx.beginPath();
      ctx.moveTo(spx-6+i*3, spy+12);
      ctx.quadraticCurveTo(spx-14+i*8, spy-2+Math.sin(off)*6, spx-20+i*10, spy-14+Math.cos(off)*5);
      ctx.stroke();
    }
    ctx.fillStyle = '#1E3A2A';
    for (let i=0;i<6;i++){
      const px = spx-18+i*7, py = spy-8+Math.sin(i*1.7+cell.seed*4)*7;
      ctx.beginPath(); ctx.moveTo(px,py); ctx.lineTo(px+2,py-4); ctx.lineTo(px+3.5,py+0.5); ctx.closePath(); ctx.fill();
    }
    const pulse = 0.7 + Math.sin((t||0)*1.6 + cell.seed*8)*0.3;
    specialGlow(spx, spy-16, 12*pulse, 'rgba(255,40,60,0.5)');
    ctx.fillStyle = '#E8102E';
    ctx.beginPath(); ctx.arc(spx, spy-16, 2.4, 0, Math.PI*2); ctx.fill();
  }

  // ================= Wandering folk, stardust, waymarks =================
  // A small session-only layer of things that actually move. Deliberately kept out
  // of the cell grid: a cell is a pure function of its coordinates and so cannot
  // hold "where is it walking right now" state.
  const NPC_KINDS = [
    { kind:'cinderella', draw:drawCinderella, speed:26, radius:34, icon:'👠', whispers:CINDERELLA_WHISPERS },
    { kind:'redhood',    draw:drawRedHood,    speed:22, radius:34, icon:'🧺', whispers:REDHOOD_WHISPERS },
  ];
  // One at a time: a lone passer-by reads as an encounter, a crowd reads as traffic.
  const NPC_MAX = 1;
  const NPC_DESPAWN = 1100;
  const npcs = [];

  function spawnNpc(){
    const def = NPC_KINDS[Math.floor(Math.random()*NPC_KINDS.length)];
    const a = Math.random()*Math.PI*2;
    const d = randRange(430, 640); // just off-screen, so nobody pops in while you watch
    npcs.push({
      def, seed: Math.random(),
      x: state.foxX + Math.cos(a)*d,
      y: state.foxY + Math.sin(a)*d,
      heading: Math.random()*Math.PI*2,
      wanderT: randRange(1.5, 4),
      met: false,
    });
  }

  function updateNpcs(dt){
    if (npcs.length < NPC_MAX && Math.random() < dt*0.09) spawnNpc();
    for (let i=npcs.length-1; i>=0; i--){
      const n = npcs[i];
      const dx = n.x - state.foxX, dy = n.y - state.foxY;
      const dist = Math.hypot(dx, dy);
      if (dist > NPC_DESPAWN){ npcs.splice(i,1); continue; }
      n.wanderT -= dt;
      if (n.wanderT <= 0){
        n.heading += randRange(-1.2, 1.2);
        n.wanderT = randRange(1.5, 4);
      }
      // they drift freely, but keep a polite distance rather than walking through you
      if (dist < 70 && dist > 0.01){
        const away = Math.atan2(dy, dx);
        let diff = ((away - n.heading + Math.PI) % (Math.PI*2)) - Math.PI;
        n.heading += diff * Math.min(1, dt*1.6);
      }
      n.x += Math.cos(n.heading) * n.def.speed * dt;
      n.y += Math.sin(n.heading) * n.def.speed * dt;
      if (!n.met && dist < n.def.radius + FOX_RADIUS){
        n.met = true;
        showWhisper(n.def.icon + ' ' + pick(n.def.whispers, n.seed));
        addBond(1);
        noteFolkMet(n.def.kind);
      } else if (n.met && dist > n.def.radius + FOX_RADIUS + 70){
        n.met = false;
      }
    }
  }

  // Stardust — the one thing you actively pick up, and the only spendable resource.
  const DUST_MAX = 3;
  const dustMotes = [];

  function spawnDust(){
    // Seeded into the path ahead rather than all around: a pickup you can never
    // reach is just scenery, and the fox only ever travels one way at a time.
    const heading = Math.atan2(state.dir.y, state.dir.x);
    const a = heading + randRange(-0.55, 0.55);
    const d = randRange(320, 520);
    dustMotes.push({
      x: state.foxX + Math.cos(a)*d,
      y: state.foxY + Math.sin(a)*d,
      seed: Math.random(),
      born: frameT,
    });
  }

  function updateDust(dt){
    if (dustMotes.length < DUST_MAX && Math.random() < dt*0.22) spawnDust();
    for (let i=dustMotes.length-1; i>=0; i--){
      const m = dustMotes[i];
      const dx = m.x - state.foxX, dy = m.y - state.foxY;
      const dist = Math.hypot(dx, dy);
      if (dist > 1500){ dustMotes.splice(i,1); continue; }
      // gentle magnetism once you are close enough to have clearly aimed for it
      if (dist < 90 && dist > 0.01){
        m.x -= (dx/dist) * 150 * dt;
        m.y -= (dy/dist) * 150 * dt;
      }
      if (dist < FOX_RADIUS + 12){
        dustMotes.splice(i,1);
        const first = stardust === 0;
        addStardust(1);
        spawnBurst('#FFE9A8', 10);
        // the first one has to say where it gets spent, or it reads as pure decor
        showWhisper(first ? '⭐ 拾到一粒星尘 · 在「日记」里可以花掉' : '⭐ 拾到一粒星尘');
      }
    }
  }

  function drawDust(sx, sy, m, t){
    const pulse = 0.7 + Math.sin((t||0)*3 + m.seed*9)*0.3;
    specialGlow(sx, sy, 16*pulse, 'rgba(255,228,150,0.55)');
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate((t||0)*0.8 + m.seed*6);
    ctx.fillStyle = '#FFF6D8';
    ctx.beginPath();
    for (let i=0;i<4;i++){
      const a = i*Math.PI/2;
      ctx.lineTo(Math.cos(a)*5.5, Math.sin(a)*5.5);
      ctx.lineTo(Math.cos(a+Math.PI/4)*1.8, Math.sin(a+Math.PI/4)*1.8);
    }
    ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  // Waymarks — a post carrying the lifetime distance you just crossed. Placed
  // ahead of the fox when a milestone lands, so everyone meets theirs at the
  // same number rather than at the same coordinates.
  const waymarks = [];

  function placeWaymark(meters){
    const a = Math.random()*Math.PI*2;
    const d = randRange(260, 420);
    waymarks.push({
      x: state.foxX + Math.cos(a)*d,
      y: state.foxY + Math.sin(a)*d,
      meters, seed: Math.random(), read:false, lit:false,
    });
  }

  function updateWaymarks(dt){
    for (let i=waymarks.length-1; i>=0; i--){
      const w = waymarks[i];
      const dist = Math.hypot(w.x - state.foxX, w.y - state.foxY);
      if (dist > 2200){ waymarks.splice(i,1); continue; }
      if (!w.read && dist < 46){
        w.read = true;
        recordWaymark(w);
        showWhisper('🪧 ' + w.meters + ' 米 · ' + waymarkLine(w.meters));
      }
    }
  }

  function drawWaymark(sx, sy, w, t){
    drawShadow(sx, sy+16, 13, 5, 0.3);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.fillStyle = '#6E4A2A';
    ctx.fillRect(-2.5, -6, 5, 22);
    ctx.fillStyle = '#9A6E3E';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(-19,-26,38,22,3); else ctx.rect(-19,-26,38,22);
    ctx.fill();
    ctx.strokeStyle = '#5E3C1E'; ctx.lineWidth = 1.6;
    ctx.strokeRect(-19,-26,38,22);
    ctx.fillStyle = w.lit ? '#FFE9A8' : '#F3E2C4';
    ctx.font = 'bold 13px -apple-system, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(w.meters), 0, -15);
    // vines gather on the older, farther posts
    const vines = Math.min(5, 1 + Math.floor(w.meters/2000));
    ctx.strokeStyle = '#2E5A38'; ctx.lineWidth = 1.6; ctx.lineCap = 'round';
    for (let i=0;i<vines;i++){
      const s = i*1.3 + w.seed*5;
      ctx.beginPath();
      ctx.moveTo(-2, 14 - i*4);
      ctx.quadraticCurveTo(-9 + Math.sin(s)*6, 8 - i*5, -3 + Math.cos(s)*7, 2 - i*5);
      ctx.stroke();
    }
    ctx.restore();
    if (w.lit){
      const pulse = 0.75 + Math.sin((t||0)*1.5 + w.seed*7)*0.25;
      specialGlow(sx, sy-14, 40*pulse, 'rgba(255,220,130,0.3)');
    }
  }

  // ================= Collision =================
  function checkCollision(){
    const cx0 = Math.floor((state.foxX - CELL) / CELL);
    const cx1 = Math.floor((state.foxX + CELL) / CELL);
    const cy0 = Math.floor((state.foxY - CELL) / CELL);
    const cy1 = Math.floor((state.foxY + CELL) / CELL);
    for (let cy=cy0; cy<=cy1; cy++){
      for (let cx=cx0; cx<=cx1; cx++){
        const cell = getCell(cx,cy);
        if (cell.type==='rock' || cell.type==='log' || cell.type==='baobab'){
          const rad = cell.type==='rock' ? 19 : cell.type==='log' ? 20 : 26;
          const dx = state.foxX - cell.x, dy = state.foxY - cell.y;
          const minDist = FOX_RADIUS + rad;
          if (dx*dx+dy*dy < minDist*minDist) return true;
        }
      }
    }
    return false;
  }

  // Generic proximity check for a single-type discoverable zone (rose/well/sheep/snake/asteroid).
  function checkZone(type, rad){
    const cx0 = Math.floor((state.foxX - CELL) / CELL);
    const cx1 = Math.floor((state.foxX + CELL) / CELL);
    const cy0 = Math.floor((state.foxY - CELL) / CELL);
    const cy1 = Math.floor((state.foxY + CELL) / CELL);
    for (let cy=cy0; cy<=cy1; cy++){
      for (let cx=cx0; cx<=cx1; cx++){
        const cell = getCell(cx,cy);
        if (cell.type===type){
          const dx = state.foxX - cell.x, dy = state.foxY - cell.y;
          if (dx*dx+dy*dy < rad*rad){
            return { cell, key: cx+','+cy };
          }
        }
      }
    }
    return null;
  }

  function checkSpeedZones(){
    const cx0 = Math.floor((state.foxX - CELL) / CELL);
    const cx1 = Math.floor((state.foxX + CELL) / CELL);
    const cy0 = Math.floor((state.foxY - CELL) / CELL);
    const cy1 = Math.floor((state.foxY + CELL) / CELL);
    for (let cy=cy0; cy<=cy1; cy++){
      for (let cx=cx0; cx<=cx1; cx++){
        const cell = getCell(cx,cy);
        if (cell.type==='speedUp' || cell.type==='slowDown'){
          const dx = state.foxX - cell.x, dy = state.foxY - cell.y;
          const rad = 24;
          if (dx*dx+dy*dy < rad*rad){
            return { cell, key: cx+','+cy };
          }
        }
      }
    }
    return null;
  }

  function applySpeedEffect(cell){
    if (cell.type === 'speedUp'){
      state.speedTarget = Math.min(2.6, state.speedTarget * 1.35);
      showToast('⚡ →' + state.speedTarget.toFixed(1) + 'x');
      spawnBurst(flowerColor(cell.pal, cell.seed), 12);
    } else {
      state.speedTarget = Math.max(0.35, state.speedTarget * 0.7);
      showToast('🐌 →' + state.speedTarget.toFixed(1) + 'x');
      spawnBurst('rgba(90,70,100,0.9)', 10);
    }
  }

  function updateSpeedChip(){
    const m = state.speedMultiplier;
    const chip = document.getElementById('speedChip');
    chip.classList.remove('boost','slow','neutral');
    if (m > 1.02){ chip.classList.add('boost'); }
    else if (m < 0.98){ chip.classList.add('slow'); }
    else { chip.classList.add('neutral'); }
    speedLabelEl.textContent = m.toFixed(1) + 'x';
  }

  function isB612(pal){ return pal.mood < 0.1 && pal.energy < 0.1; }
  let seenB612 = false;

  let lastT = 0;
  function loop(ts){
    if (!lastT) lastT = ts;
    let dt = (ts - lastT)/1000;
    if (dt > 0.05) dt = 0.05;
    lastT = ts;
    const t = ts/1000;

    state.blinkTimer -= dt;
    if (state.blinkTimer <= 0){
      state.blinking = true;
      if (state.blinkTimer < -0.12){
        state.blinking = false;
        state.blinkTimer = randRange(2.5, 5.5);
      }
    }

    if (state.running && !state.paused){
      if (state.wander){
        wanderHeading += (valueNoise(t*0.12, 0, 555) - 0.5) * dt * 1.4;
        setDir(Math.cos(wanderHeading), Math.sin(wanderHeading));
      }

      // speed target slowly relaxes back toward the mode's resting pace
      const restTarget = state.wander ? 0.55 : 1;
      state.speedTarget = restTarget + (state.speedTarget - restTarget) * Math.pow(0.5, dt/50);

      // actual multiplier eases toward the target with gentle spring elasticity
      const springK = 60, springDamp = 14;
      const accel = (state.speedTarget - state.speedMultiplier) * springK - state.speedVelocity * springDamp;
      state.speedVelocity += accel * dt;
      state.speedMultiplier += state.speedVelocity * dt;
      state.speedMultiplier = Math.max(0.15, Math.min(3.0, state.speedMultiplier));
      updateSpeedChip();

      const eff = SPEED * state.speedMultiplier;
      state.foxX += state.dir.x * eff * dt;
      state.foxY += state.dir.y * eff * dt;
      state.distance += eff * dt;
      distLabel.textContent = Math.floor(state.distance/8) + ' m';

      const sz = checkSpeedZones();
      if (sz){
        if (sz.key !== state.lastSpeedCellKey){
          applySpeedEffect(sz.cell);
          state.lastSpeedCellKey = sz.key;
        }
      } else {
        state.lastSpeedCellKey = null;
      }

      const rz = checkZone('rose', 36);
      if (rz){
        if (rz.key !== state.lastRoseCellKey){
          state.lastRoseCellKey = rz.key;
          showWhisper('🌹 ' + pick(ROSE_WHISPERS, rz.cell.seed));
          addBond(1);
        }
      } else {
        state.lastRoseCellKey = null;
      }

      const wz = checkZone('well', 32);
      if (wz){
        if (wz.key !== state.lastWellCellKey){
          state.lastWellCellKey = wz.key;
          showWhisper('💧 ' + pick(WELL_WHISPERS, wz.cell.seed));
        }
      } else {
        state.lastWellCellKey = null;
      }

      const shz = checkZone('sheep', 28);
      if (shz){
        if (shz.key !== state.lastSheepCellKey){
          state.lastSheepCellKey = shz.key;
          showWhisper('🐑 ' + pick(SHEEP_WHISPERS, shz.cell.seed));
        }
      } else {
        state.lastSheepCellKey = null;
      }

      const snz = checkZone('snake', 30);
      if (snz){
        if (snz.key !== state.lastSnakeCellKey){
          state.lastSnakeCellKey = snz.key;
          showWhisper('🐍 ' + pick(SNAKE_WHISPERS, snz.cell.seed));
        }
      } else {
        state.lastSnakeCellKey = null;
      }

      const az = checkZone('asteroid', 34);
      if (az){
        if (az.key !== state.lastAsteroidCellKey){
          state.lastAsteroidCellKey = az.key;
          visitAsteroid();
        }
      } else {
        state.lastAsteroidCellKey = null;
      }

      for (const f of FOLK_ZONES){
        const fz = checkZone(f.type, f.radius);
        if (fz){
          if (fz.key !== state.lastFolkKeys[f.type]){
            state.lastFolkKeys[f.type] = fz.key;
            showWhisper(f.icon + ' ' + pick(f.whispers, fz.cell.seed));
            addBond(1);
            noteFolkMet(f.type);
          }
        } else {
          state.lastFolkKeys[f.type] = null;
        }
      }

      updateNpcs(dt);
      updateDust(dt);
      updateWaymarks(dt);
      trackLifetime(eff * dt);

      const whisperMilestone = Math.floor(state.distance / (8*450)); // roughly every ~450m
      if (whisperMilestone > state.lastWhisperMilestone){
        state.lastWhisperMilestone = whisperMilestone;
        if (Math.random() < 0.5){
          showWhisper('✨ ' + AMBIENT_WHISPERS[Math.floor(Math.random()*AMBIENT_WHISPERS.length)]);
        }
      }

      if (checkCollision()) triggerCollision();
    }
    frameT = t;

    ctx.clearRect(0,0,cw,ch);
    const pal = drawGroundWash(state.foxX, state.foxY, t);

    if (!seenB612 && isB612(pal)){
      seenB612 = true;
      showWhisper('✨ B612 ✨');
    }

    const startCx = Math.floor((state.foxX - cw/2) / CELL) - 1;
    const endCx = Math.floor((state.foxX + cw/2) / CELL) + 1;
    const startCy = Math.floor((state.foxY - ch/2) / CELL) - 1;
    const endCy = Math.floor((state.foxY + ch/2) / CELL) + 1;

    const items = [];
    for (let cy=startCy; cy<=endCy; cy++){
      for (let cx=startCx; cx<=endCx; cx++){
        const cell = getCell(cx,cy);
        if (cell.type==='empty') continue;
        items.push(cell);
      }
    }
    for (const n of npcs) items.push({ x:n.x, y:n.y, npc:n });
    for (const m of dustMotes) items.push({ x:m.x, y:m.y, dust:m });
    for (const w of waymarks) items.push({ x:w.x, y:w.y, mark:w });
    items.sort((a,b)=> a.y - b.y);

    const paint = (it)=>{
      const sx = it.x - state.foxX + cw/2;
      const sy = it.y - state.foxY + ch/2;
      if (it.npc) it.npc.def.draw(sx, sy, it.npc, t);
      else if (it.dust) drawDust(sx, sy, it.dust, t);
      else if (it.mark) drawWaymark(sx, sy, it.mark, t);
      else drawObject(sx, sy, it);
    };

    for (const it of items){
      if (it.y > state.foxY) continue;
      paint(it);
    }

    drawFox(cw/2, ch/2, t, pal, state.speedMultiplier);

    for (const it of items){
      if (it.y <= state.foxY) continue;
      paint(it);
    }

    // burst particles (speed zone feedback)
    for (let i=burstParticles.length-1; i>=0; i--){
      const p = burstParticles[i];
      p.life -= dt;
      if (p.life <= 0){ burstParticles.splice(i,1); continue; }
      p.x += p.vx*dt; p.y += p.vy*dt;
      p.vx *= 0.92; p.vy *= 0.92;
      const a = Math.max(0, p.life/p.maxLife);
      const psx = p.x - state.foxX + cw/2, psy = p.y - state.foxY + ch/2;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(psx,psy,p.size,0,Math.PI*2); ctx.fill();
      ctx.restore();
    }

    drawFireflies(state.foxX, state.foxY, t, pal);
    drawAurora(pal, t);
    drawTimeWash();
    drawVignette(breathPhase(t));
    drawGrain();

    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  // ================= Collision handling & capture =================
  // ================= Capture flourishes (one unique generative burst per photo) =================
  function palHue(pal){
    const h = pal ? pal.hue : Math.random()*360;
    return ((h % 360) + 360) % 360;
  }

  const CAPTURE_STYLES = [
    { name:'极光乍现', caption:'极光掠过 🌌',
      draw(cx,cy,pal){
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(8px)';
        const hueBase = palHue(pal);
        const rays = 5 + Math.floor(Math.random()*4);
        for (let i=0;i<rays;i++){
          const ang = Math.random()*Math.PI*2;
          const len = Math.max(cw,ch)*0.95;
          const w = 40 + Math.random()*70;
          const hue = (hueBase + i*37 + Math.random()*30) % 360;
          const grad = ctx.createLinearGradient(cx,cy,cx+Math.cos(ang)*len, cy+Math.sin(ang)*len);
          grad.addColorStop(0, `hsla(${hue},85%,65%,0.30)`);
          grad.addColorStop(1, `hsla(${hue},85%,65%,0)`);
          ctx.strokeStyle = grad;
          ctx.lineWidth = w;
          ctx.beginPath(); ctx.moveTo(cx,cy); ctx.lineTo(cx+Math.cos(ang)*len, cy+Math.sin(ang)*len); ctx.stroke();
        }
        ctx.filter = 'none';
        ctx.restore();
      }
    },
    { name:'花瓣风暴', caption:'花瓣纷飞 🌸',
      draw(cx,cy,pal){
        ctx.save();
        const n = 45 + Math.floor(Math.random()*35);
        for (let i=0;i<n;i++){
          const x = Math.random()*cw, y = Math.random()*ch;
          const s = 4 + Math.random()*9;
          ctx.save();
          ctx.translate(x,y);
          ctx.rotate(Math.random()*Math.PI*2);
          ctx.globalAlpha = 0.5 + Math.random()*0.4;
          ctx.fillStyle = `hsl(${palHue(pal)+ (Math.random()-0.5)*70},75%,68%)`;
          ctx.beginPath(); ctx.ellipse(0,0,s,s*0.5,0,0,Math.PI*2); ctx.fill();
          ctx.restore();
        }
        ctx.restore();
      }
    },
    { name:'墨彩飞溅', caption:'颜料四溅 🎨',
      draw(cx,cy,pal){
        ctx.save();
        const blobs = 10 + Math.floor(Math.random()*10);
        for (let i=0;i<blobs;i++){
          const ang = Math.random()*Math.PI*2;
          const dist = Math.random()*Math.max(cw,ch)*0.55;
          const x = cx+Math.cos(ang)*dist, y = cy+Math.sin(ang)*dist;
          const r = 6 + Math.random()*22;
          ctx.globalAlpha = 0.3 + Math.random()*0.35;
          ctx.fillStyle = `hsl(${palHue(pal)+ (Math.random()-0.5)*80},70%,55%)`;
          const pts = 6 + Math.floor(Math.random()*4);
          ctx.beginPath();
          for (let p=0;p<pts;p++){
            const a = (p/pts)*Math.PI*2;
            const rr = r*(0.5+Math.random()*0.9);
            const px = x+Math.cos(a)*rr, py = y+Math.sin(a)*rr;
            if (p===0) ctx.moveTo(px,py); else ctx.lineTo(px,py);
          }
          ctx.closePath(); ctx.fill();
        }
        ctx.restore();
      }
    },
    { name:'金裂绽放', caption:'金纹绽放 ✨',
      draw(cx,cy){
        ctx.save();
        ctx.strokeStyle = '#FFD9A8';
        ctx.shadowColor = '#F2B705';
        ctx.shadowBlur = 10;
        const cracks = 5 + Math.floor(Math.random()*5);
        for (let i=0;i<cracks;i++){
          let ang = Math.random()*Math.PI*2;
          let x=cx, y=cy;
          ctx.lineWidth = 1.5 + Math.random()*1.5;
          ctx.beginPath(); ctx.moveTo(x,y);
          const segs = 5 + Math.floor(Math.random()*4);
          for (let s=0;s<segs;s++){
            ang += (Math.random()-0.5)*1.1;
            const len = 20 + Math.random()*40;
            x += Math.cos(ang)*len; y += Math.sin(ang)*len;
            ctx.lineTo(x,y);
          }
          ctx.stroke();
        }
        ctx.shadowBlur = 0;
        ctx.restore();
      }
    },
    { name:'星尘漩涡', caption:'星尘旋绕 🌀',
      draw(cx,cy,pal){
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const hueBase = palHue(pal);
        const n = 60 + Math.floor(Math.random()*30);
        for (let i=0;i<n;i++){
          const theta = i*0.35;
          const r = i*2.2;
          const x = cx+Math.cos(theta)*r, y = cy+Math.sin(theta)*r*0.7;
          if (x<-20||x>cw+20||y<-20||y>ch+20) continue;
          const hue = (hueBase + i*4) % 360;
          ctx.fillStyle = `hsl(${hue},85%,70%)`;
          ctx.globalAlpha = 0.8;
          ctx.beginPath(); ctx.arc(x,y,1+Math.random()*2.4,0,Math.PI*2); ctx.fill();
        }
        ctx.restore();
      }
    },
    { name:'棱光风暴', caption:'棱光碎裂 🔮',
      draw(cx,cy,pal){
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const shards = 6 + Math.floor(Math.random()*6);
        for (let i=0;i<shards;i++){
          const x = Math.random()*cw, y = Math.random()*ch;
          const w = 60 + Math.random()*140, h = 20 + Math.random()*50;
          ctx.save();
          ctx.translate(x,y);
          ctx.rotate(Math.random()*Math.PI*2);
          ctx.globalAlpha = 0.16 + Math.random()*0.16;
          ctx.fillStyle = `hsl(${palHue(pal)+ (Math.random()-0.5)*90},80%,65%)`;
          ctx.beginPath();
          ctx.moveTo(-w/2,0); ctx.lineTo(0,-h/2); ctx.lineTo(w/2,0); ctx.lineTo(0,h/2); ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
        ctx.restore();
      }
    }
  ];

  // Unlocked once the bond with the fox runs deep enough — warm gold light sweeping
  // like wind through a wheat field, the color a good friend leaves behind.
  const UNLOCKABLE_STYLES = [
    { name:'麦田信笺', caption:'风过麦田 🌾',
      draw(cx,cy){
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const rows = 8;
        for (let r=0;r<rows;r++){
          const baseY = (r/rows)*ch + Math.random()*20;
          const hue = 40 + Math.random()*16;
          ctx.strokeStyle = `hsla(${hue},80%,68%,${0.16+Math.random()*0.14})`;
          ctx.lineWidth = 2 + Math.random()*3;
          ctx.beginPath();
          let x = -20;
          ctx.moveTo(x, baseY);
          while (x < cw+20){
            const nx = x + 30 + Math.random()*20;
            const ny = baseY + (Math.random()-0.5)*30;
            ctx.quadraticCurveTo(x+15, ny, nx, baseY + (Math.random()-0.5)*14);
            x = nx;
          }
          ctx.stroke();
        }
        const glow = ctx.createRadialGradient(cx,cy,0,cx,cy,Math.max(cw,ch)*0.6);
        glow.addColorStop(0, 'hsla(45,90%,75%,0.35)');
        glow.addColorStop(1, 'hsla(45,90%,75%,0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0,0,cw,ch);
        ctx.restore();
      }
    }
  ];

  // Radial "zoom blur" behind the fox: the frame reads as a caught moment rather
  // than a flat screenshot, and the eye lands on the fox instead of wandering
  // over an evenly-busy field of particles.
  function snapshotFrame(){
    const snap = document.createElement('canvas');
    snap.width = canvas.width; snap.height = canvas.height;
    snap.getContext('2d').drawImage(canvas, 0, 0);
    return snap;
  }

  function paintFocusPull(snap, cx, cy){
    ctx.save();
    ctx.globalAlpha = 0.13;
    for (let i=1;i<=5;i++){
      const s = 1 + i*0.022;
      ctx.setTransform(dpr,0,0,dpr,0,0);
      ctx.translate(cx, cy);
      ctx.scale(s, s);
      ctx.translate(-cx, -cy);
      ctx.drawImage(snap, 0, 0, cw, ch);
    }
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.restore();
  }

  // Re-seat the fox on top of the flourish. Without this the burst — especially
  // the additive ones — swallows the subject and the photo is just light.
  function paintSubjectPunch(snap, cx, cy){
    const rings = [[76,0.22],[60,0.28],[46,0.42]]; // feathered, so no hard cut-out edge
    for (const [r, a] of rings){
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI*2); ctx.clip();
      ctx.globalAlpha = a;
      ctx.drawImage(snap, 0, 0, cw, ch);
      ctx.restore();
    }
  }

  // Shared post pass — one film finish every style inherits, so photos read as
  // developed frames rather than raw canvas renders.
  function paintFilmFinish(){
    ctx.save();
    const vig = ctx.createRadialGradient(cw/2,ch/2,Math.min(cw,ch)*0.28, cw/2,ch/2,Math.max(cw,ch)*0.72);
    vig.addColorStop(0,'rgba(0,0,0,0)');
    vig.addColorStop(1,'rgba(0,0,0,0.42)');
    ctx.fillStyle = vig;
    ctx.fillRect(0,0,cw,ch);
    if (!grainPattern) grainPattern = ctx.createPattern(grain,'repeat');
    ctx.globalAlpha = 0.085;
    ctx.globalCompositeOperation = 'overlay';
    ctx.fillStyle = grainPattern;
    ctx.fillRect(0,0,cw,ch);
    ctx.restore();
  }

  function paintCaptureFlourish(cx, cy){
    const pool = CAPTURE_STYLES.concat(
      UNLOCKABLE_STYLES.filter(s => unlockedStyles.includes(s.name) || bondLevel >= BOND_UNLOCK_STYLE_AT)
    );
    const style = pool[Math.floor(Math.random()*pool.length)];
    const snap = snapshotFrame();
    paintFocusPull(snap, cx, cy);
    // the flourish borrows this stretch of world's own colour, so the photo looks
    // like it belongs to where it was taken instead of a filter dropped on top
    const pal = paletteAt(state.foxX, state.foxY);
    style.draw(cx, cy, pal);
    paintSubjectPunch(snap, cx, cy);
    const hue = pal.hue + (Math.random()-0.5)*50;
    const grad = ctx.createLinearGradient(0,0,cw,ch);
    grad.addColorStop(0, `hsla(${hue},70%,60%,0.10)`);
    grad.addColorStop(1, `hsla(${(hue+60)%360},70%,55%,0.10)`);
    ctx.save();
    ctx.globalCompositeOperation = 'overlay';
    ctx.fillStyle = grad;
    ctx.fillRect(0,0,cw,ch);
    ctx.restore();
    paintFilmFinish();
    return style;
  }

  function triggerCollision(){
    if (state.paused) return;
    state.paused = true;
    state.running = false;
    state.speedMultiplier = 1; state.speedTarget = 1; state.speedVelocity = 0;
    state.lastSpeedCellKey = null;
    updateSpeedChip();
    state.bumps += 1;
    bumpLabel.textContent = state.bumps;
    stateLabel.textContent = '💫';

    screenEl.classList.add('shake');
    setTimeout(()=>{
      screenEl.classList.remove('shake');
      const style = paintCaptureFlourish(cw/2, ch/2);
      captureAndShow(style);
    }, 320);
  }

  const captions = ['哎呀 💫', '嘭～🌀', '定格 📸', '这一瞬 💫'];

  const CAPTURE_SIZE = 640; // fixed square output — independent of screen size/orientation

  function captureAndShow(style){
    const side = Math.min(cw, ch) * dpr;
    const sx = (canvas.width - side) / 2;
    const sy = (canvas.height - side) / 2;
    const off = document.createElement('canvas');
    off.width = CAPTURE_SIZE; off.height = CAPTURE_SIZE;
    off.getContext('2d').drawImage(canvas, sx, sy, side, side, 0, 0, CAPTURE_SIZE, CAPTURE_SIZE);
    const dataUrl = off.toDataURL('image/png');
    const caption = (style && style.caption) ? style.caption : captions[Math.floor(Math.random()*captions.length)];
    polaroidImg.src = dataUrl;
    polaroidCaption.textContent = caption;
    bumpOverlay.classList.add('show');
    polaroid.classList.remove('show');
    requestAnimationFrame(()=>{ requestAnimationFrame(()=> polaroid.classList.add('show')); });
    // Kept only if you say so — an album of every scrape is a log, not a collection.
    pendingPhoto = { dataUrl, caption };
    const keepBtn = document.getElementById('keepPhotoBtn');
    const hint = document.getElementById('saveHint');
    if (keepBtn){ keepBtn.disabled = false; keepBtn.style.display = ''; }
    if (hint) hint.textContent = '要把这一张留下来吗？';
    addBond(1);
    if (state.wander){
      clearTimeout(captureAndShow._wanderTimer);
      captureAndShow._wanderTimer = setTimeout(()=>{
        if (bumpOverlay.classList.contains('show')) resumeFromBump();
      }, 1700);
    }
  }

  let pendingPhoto = null;
  document.getElementById('keepPhotoBtn').addEventListener('click', ()=>{
    if (!pendingPhoto) return;
    savePhotoToAlbum(pendingPhoto.dataUrl, pendingPhoto.caption);
    pendingPhoto = null;
    const keepBtn = document.getElementById('keepPhotoBtn');
    keepBtn.disabled = true; keepBtn.style.display = 'none';
    document.getElementById('saveHint').textContent = '已收藏进相册 📔';
  });

  function showToast(msg){
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(()=> toastEl.classList.remove('show'), 1800);
  }

  const whisperEl = document.getElementById('whisper');
  const whisperTxtEl = document.getElementById('whisperTxt');
  function showWhisper(msg){
    whisperTxtEl.textContent = msg;
    whisperEl.classList.add('show');
    clearTimeout(showWhisper._t);
    showWhisper._t = setTimeout(()=> whisperEl.classList.remove('show'), 4200);
  }

  // ================= Photo album (IndexedDB — local-only, per §1 of device-capabilities.md) =================
  const ALBUM_DB_NAME = 'maomaoRunAlbum';
  const ALBUM_STORE = 'photos';
  const META_STORE = 'meta';
  const ALBUM_MAX = 60; // cap stored photos so local storage doesn't grow unbounded

  // ================= Bond of taming (羁绊) — a quiet nod to "you become responsible
  // forever for what you have tamed." Grows slowly across sessions, never resets. =================
  let bondLevel = 0;
  let bondLoaded = false;
  const BOND_MILESTONES = [3, 8, 15, 25, 40];
  const BOND_UNLOCK_STYLE_AT = 8;

  async function loadBond(){
    const db = await getAlbumDB();
    if (!db){ bondLoaded = true; return; }
    try{
      const tx = db.transaction(META_STORE, 'readonly');
      const req = tx.objectStore(META_STORE).get('bond');
      req.onsuccess = ()=>{ bondLevel = req.result ? req.result.value : 0; bondLoaded = true; };
      req.onerror = ()=>{ bondLoaded = true; };
    }catch(e){ bondLoaded = true; }
  }

  async function saveBond(){
    const db = await getAlbumDB();
    if (!db) return;
    try{
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).put({ key:'bond', value: bondLevel });
    }catch(e){}
  }

  function addBond(amount){
    const before = bondLevel;
    bondLevel += amount;
    saveBond();
    const crossed = BOND_MILESTONES.find(m => before < m && bondLevel >= m);
    if (crossed){
      unlockChapter(crossed);
    }
  }

  // ================= Lifetime record, stardust, waymarks =================
  // The world itself is a pure function of coordinates and never needs saving —
  // only how far you and the fox have come together does.
  let lifetime = { meters:0, runs:0, days:0, lastDay:null, marks:[], folk:[] };
  let stardust = 0;
  let unlockedStyles = [];
  let lifetimeLoaded = false;
  let carriedMeters = 0; // this run's metres, already folded into the lifetime total

  const WAYMARK_LINES = [
    '第一次遇见你的时候，毛毛还不敢跟太近',
    '这条路你们已经走熟了，风也认得',
    '回头看，起点已经看不见了',
    '毛毛说，走到这里的人不多',
    '星星好像近了一点点，也可能是错觉',
    '你们一起走过的，比很多人的一生还长',
  ];
  function waymarkLine(meters){
    return WAYMARK_LINES[Math.min(WAYMARK_LINES.length-1, Math.floor(meters/2000))];
  }

  // 1000m, then every 2000m, widening to every 5000m once the early ones are past
  function nextMilestone(after){
    if (after < 1000) return 1000;
    if (after < 9000) return Math.floor(after/2000)*2000 + 2000;
    return Math.floor(after/5000)*5000 + 5000;
  }

  function todayKey(){
    const d = new Date();
    return d.getFullYear()+'-'+(d.getMonth()+1)+'-'+d.getDate();
  }

  async function loadLifetime(){
    const db = await getAlbumDB();
    if (!db) { lifetimeLoaded = true; return; }
    try{
      const tx = db.transaction(META_STORE, 'readonly');
      const store = tx.objectStore(META_STORE);
      store.get('lifetime').onsuccess = (e)=>{
        if (e.target.result) lifetime = Object.assign(lifetime, e.target.result.value);
        if (lifetime.lastDay !== todayKey()){
          lifetime.days = (lifetime.days||0) + 1;
          lifetime.lastDay = todayKey();
        }
        lifetimeLoaded = true;
        saveLifetime();
        refreshDiaryBtnVisibility();
      };
      store.get('stardust').onsuccess = (e)=>{
        stardust = e.target.result ? e.target.result.value : 0;
        updateDustChip();
      };
      store.get('styles').onsuccess = (e)=>{
        unlockedStyles = e.target.result ? e.target.result.value : [];
      };
    }catch(e){ lifetimeLoaded = true; }
  }

  async function saveLifetime(){
    const db = await getAlbumDB();
    if (!db) return;
    try{
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).put({ key:'lifetime', value: lifetime });
    }catch(e){}
  }

  async function saveStardust(){
    const db = await getAlbumDB();
    if (!db) return;
    try{
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).put({ key:'stardust', value: stardust });
    }catch(e){}
  }

  async function saveStyles(){
    const db = await getAlbumDB();
    if (!db) return;
    try{
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).put({ key:'styles', value: unlockedStyles });
    }catch(e){}
  }

  let lifetimeSaveT = 0;
  function trackLifetime(deltaWorldUnits){
    if (!lifetimeLoaded) return;
    const runMeters = Math.floor(state.distance/8);
    const gained = runMeters - carriedMeters;
    if (gained > 0){
      const before = lifetime.meters;
      lifetime.meters += gained;
      carriedMeters = runMeters;
      const target = nextMilestone(before);
      if (before < target && lifetime.meters >= target) placeWaymark(target);
    }
    lifetimeSaveT += deltaWorldUnits;
    if (lifetimeSaveT > 4000){ lifetimeSaveT = 0; saveLifetime(); }
  }

  function recordWaymark(w){
    if (!lifetime.marks) lifetime.marks = [];
    if (lifetime.marks.some(m => m.meters === w.meters)) return;
    lifetime.marks.push({ meters:w.meters, day:todayKey(), bond:bondLevel, lit:false });
    saveLifetime();
    refreshDiaryBtnVisibility();
  }

  function noteFolkMet(kind){
    if (!lifetime.folk) lifetime.folk = [];
    if (lifetime.folk.includes(kind)) return;
    lifetime.folk.push(kind);
    saveLifetime();
  }

  function addStardust(n){
    stardust += n;
    saveStardust();
    updateDustChip();
  }

  function spendStardust(n){
    if (stardust < n) return false;
    stardust -= n;
    saveStardust();
    updateDustChip();
    return true;
  }

  function updateDustChip(){
    const el = document.getElementById('dustLabel');
    if (el) el.textContent = stardust;
  }

  // ================= Story diary — narrative beats unlocked by bond level =================
  // Always available: why the fox is running at all. The diary used to open on
  // "认出脚步声" with the premise never stated anywhere.
  const PROLOGUE = {
    level: 0,
    title: '序章 · 那颗没有熄灭的星',
    stage: '还没有人陪它跑的时候',
    text: '很久以前，有个从很小的星球来的男孩，驯养了一只狐狸。分别那天，男孩说，麦田的颜色会让他想起狐狸的毛色，这就够了。\n\n男孩回到了自己的星球，狐狸没有等到他回来——但它记住了"被驯养"的感觉：世界从此有了颜色，风也有了方向。这份记挂，它一代代传给了愿意陪它奔跑的人。\n\n毛毛，就是这样传下来的狐狸。它在追一颗星星，那颗星星白天看不见，但从没熄灭过。至于会不会真的抵达，毛毛好像没那么在乎——它更在乎的是，这一路有没有人愿意陪它一起跑。'
  };

  const STORY_CHAPTERS = [
    { level:3, title:'认出脚步声', stage:'星星还很远，但已经不是一个人在跑了',
      text:'起初，毛毛只是远远地跟着，绕开你，又忍不住悄悄靠近。今天它第一次没有躲开——原来被记住的感觉，是这样的。' },
    { level:8, title:'学会等待', stage:'开始明白，等待本身也是在靠近',
      text:'你离开的时候，毛毛会一直望着你来的方向。它开始明白，等待也是陪伴的一种。往后的相框里，或许会多一点只属于你们的颜色。' },
    { level:15, title:'专属的秘密', stage:'麦田有了颜色，风开始有方向',
      text:'毛毛开始在草丛里给你留一些小记号——只有你能看懂的那种。它说，被驯养后的世界，连风的颜色都不一样了。' },
    { level:25, title:'练习说告别', stage:'越靠近星星，越明白离别不是终点',
      text:'毛毛忽然安静下来，蹭了蹭你的手心。它说，麦田的颜色以后会让它想起你——所以离别没那么可怕，只是提前学会想念。' },
    { level:40, title:'你负责的星球', stage:'这一次，换毛毛陪你走剩下的路',
      text:'你已经跑了很久很久。毛毛说，你驯养的不只是一只狐狸，是从此对这片土地多了一份记挂——这份记挂，往后都是你的了。' },
  ];
  let unlockedChapters = [];

  function refreshDiaryBtnVisibility(){
    // The diary now always holds the prologue and the lifetime record, so it is
    // never empty — it stops being a locked-looking button from the first run.
    document.getElementById('diaryBtn').classList.remove('unearned');
  }

  async function loadChapters(){
    const db = await getAlbumDB();
    if (!db) return;
    try{
      const tx = db.transaction(META_STORE, 'readonly');
      const req = tx.objectStore(META_STORE).get('chapters');
      req.onsuccess = ()=>{ unlockedChapters = req.result ? req.result.value : []; refreshDiaryBtnVisibility(); };
    }catch(e){}
  }

  async function saveChapters(){
    const db = await getAlbumDB();
    if (!db) return;
    try{
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).put({ key:'chapters', value: unlockedChapters });
    }catch(e){}
  }

  // Bump-photo capture already owns the overlay stack when a milestone lands
  // mid-collision — queue the chapter instead of stacking two overlays at once.
  let pendingChapter = null;
  let pendingThenEnd = false;

  function unlockChapter(level){
    const chapter = STORY_CHAPTERS.find(c => c.level === level);
    if (!chapter || unlockedChapters.includes(level)) return;
    unlockedChapters.push(level);
    saveChapters();
    refreshDiaryBtnVisibility();
    if (level === BOND_UNLOCK_STYLE_AT){
      showToast('🌾 新的定格效果已解锁');
    }
    const entry = { badge: '🐾❤ Lv.' + chapter.level, title: chapter.title, text: chapter.text };
    if (bumpOverlay.classList.contains('show')){
      pendingChapter = entry;
    } else {
      showStoryOverlay(entry);
    }
  }

  const storyOverlay = document.getElementById('storyOverlay');
  const storyBadgeEl = document.getElementById('storyBadge');
  const storyTitleEl = document.getElementById('storyTitle');
  const storyTextEl = document.getElementById('storyText');
  let storyWasRunning = false;

  function showStoryOverlay(entry){
    storyBadgeEl.textContent = entry.badge;
    storyTitleEl.textContent = entry.title;
    storyTextEl.textContent = entry.text;
    storyWasRunning = state.running;
    state.paused = true;
    state.running = false;
    stateLabel.textContent = '📖';
    storyOverlay.classList.add('show');
  }

  document.getElementById('storyContinueBtn').addEventListener('click', ()=>{
    storyOverlay.classList.remove('show');
    state.paused = false;
    if (pendingThenEnd){
      pendingThenEnd = false;
      showEndScreen();
    } else if (storyWasRunning){
      state.running = true; stateLabel.textContent = '💨';
    } else {
      stateLabel.textContent = '🐾';
    }
  });

  // Original aphorisms in the spirit of the story of a fox who asked to be tamed —
  // written in my own words, not quotations from any translation.
  const ROSE_WHISPERS = [
    '心看得见，眼看不见',
    '陪伴久了，便不再一样',
    '驯养了，就要负责',
    '脆弱，才更值得珍惜',
    '离别才懂，早已在乎',
    '星星里，藏着秘密',
    '小麻烦，要趁早拔',
    '走得远，才觉得甜'
  ];
  const AMBIENT_WHISPERS = [
    '大人只问数字',
    '一颗星星，因你不同',
    '风过麦田，像在低语',
    '认真的时光，不会白费',
    '遇见了谁，便不再孤独'
  ];
  const WELL_WHISPERS = [
    '沙漠之所以美丽，是因为它藏着一口井',
    '摇一摇轱辘，井绳会唱起歌来',
    '找到水的人，都记得那一刻的甜'
  ];
  const SHEEP_WHISPERS = [
    '盒子上有几个小孔，够它呼吸就好',
    '真正的羊，箱子里那只，用心才看得见',
    '它睡着了，别摇醒它'
  ];
  const SNAKE_WHISPERS = [
    '远处那团影子——像帽子，也像吞了大象的蟒蛇，都对，也都不对',
    '沙漠上的脚印很浅，风一吹就没了',
    '它说能送谁回到很远的星球，只是没人敢问'
  ];

  // ================= Asteroid visits — the "grown-ups" the little prince met,
  // rendered as tiny drifting planets. Encountered once each, in order. =================
  const ASTEROID_CHARACTERS = [
    { key:'king', title:'只统治虚空的国王', text:'他的星球上什么都没有，却依然一本正经地下令。毛毛说，命令的意义，从来不在有没有人听。' },
    { key:'vain', title:'只想被鼓掌的人', text:'他举着帽子，等一个不存在的观众欢呼。毛毛说，一直等别人说好，自己就会越来越小声。' },
    { key:'drunkard', title:'为了忘记羞愧而喝酒的人', text:'他说自己喝酒，是因为羞愧于喝酒。这句话绕了一整圈，最后绕回了他自己。' },
    { key:'businessman', title:'数星星的人', text:'他一颗一颗数星星，说数完了它们就归他。毛毛问，拥有一颗星星，和抬头看看它，哪个更难。' },
    { key:'lamplighter', title:'守着约定的点灯人', text:'星球转得越来越快，他却还在认真地点灯、熄灯，一分钟一次，从不敷衍。毛毛说，这是遇到的第一个不为自己活的人。' },
    { key:'geographer', title:'从不出门的地理学家', text:'他把远方都记进厚厚的书里，却从没亲自去看过一朵花。毛毛说，记录和抵达，是两件事。' },
  ];
  let asteroidIndex = 0;
  let metAsteroids = [];

  async function loadAsteroids(){
    const db = await getAlbumDB();
    if (!db) return;
    try{
      const tx = db.transaction(META_STORE, 'readonly');
      const req = tx.objectStore(META_STORE).get('asteroids');
      req.onsuccess = ()=>{
        const v = req.result ? req.result.value : null;
        asteroidIndex = v ? v.index : 0;
        metAsteroids = v ? v.met : [];
        refreshDiaryBtnVisibility();
      };
    }catch(e){}
  }

  async function saveAsteroids(){
    const db = await getAlbumDB();
    if (!db) return;
    try{
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).put({ key:'asteroids', value: { index: asteroidIndex, met: metAsteroids } });
    }catch(e){}
  }

  function visitAsteroid(){
    if (asteroidIndex >= ASTEROID_CHARACTERS.length){
      showToast('🪐 这片星域的人，你都拜访过了');
      return;
    }
    const character = ASTEROID_CHARACTERS[asteroidIndex];
    asteroidIndex += 1;
    metAsteroids.push(character.key);
    saveAsteroids();
    refreshDiaryBtnVisibility();
    const entry = { badge: '🪐 ' + asteroidIndex + '/' + ASTEROID_CHARACTERS.length, title: character.title, text: character.text };
    if (bumpOverlay.classList.contains('show')){
      pendingChapter = entry;
    } else {
      showStoryOverlay(entry);
    }
  }

  let albumDB = null;
  let albumMemoryFallback = []; // used only if IndexedDB is unavailable in this container

  function openAlbumDB(){
    return new Promise((resolve)=>{
      if (!window.indexedDB){ resolve(null); return; }
      try{
        const req = indexedDB.open(ALBUM_DB_NAME, 1);
        req.onupgradeneeded = ()=>{
          const db = req.result;
          if (!db.objectStoreNames.contains(ALBUM_STORE)){
            const store = db.createObjectStore(ALBUM_STORE, { keyPath:'id' });
            store.createIndex('ts','ts',{unique:false});
          }
          if (!db.objectStoreNames.contains(META_STORE)){
            db.createObjectStore(META_STORE, { keyPath:'key' });
          }
        };
        req.onsuccess = ()=> resolve(req.result);
        req.onerror = ()=> resolve(null);
      }catch(e){ resolve(null); }
    });
  }

  async function getAlbumDB(){
    if (albumDB) return albumDB;
    albumDB = await openAlbumDB();
    return albumDB;
  }

  async function savePhotoToAlbum(dataUrl, caption){
    const entry = { id: 'p' + Date.now() + '_' + Math.floor(Math.random()*1000), dataUrl, caption, ts: Date.now() };
    const db = await getAlbumDB();
    if (!db){
      albumMemoryFallback.unshift(entry);
      if (albumMemoryFallback.length > ALBUM_MAX) albumMemoryFallback.length = ALBUM_MAX;
      return;
    }
    try{
      const tx = db.transaction(ALBUM_STORE, 'readwrite');
      tx.objectStore(ALBUM_STORE).put(entry);
      tx.oncomplete = ()=> trimAlbum(db);
    }catch(e){ /* ignore — capture still shown in-session even if persistence fails */ }
  }

  async function trimAlbum(db){
    try{
      const tx = db.transaction(ALBUM_STORE, 'readonly');
      const idx = tx.objectStore(ALBUM_STORE).index('ts');
      const all = [];
      idx.openCursor(null,'prev').onsuccess = (e)=>{
        const cursor = e.target.result;
        if (cursor){ all.push(cursor.primaryKey); cursor.continue(); }
        else if (all.length > ALBUM_MAX){
          const toDelete = all.slice(ALBUM_MAX);
          const tx2 = db.transaction(ALBUM_STORE,'readwrite');
          const store2 = tx2.objectStore(ALBUM_STORE);
          toDelete.forEach(id=> store2.delete(id));
        }
      };
    }catch(e){}
  }

  async function getAllPhotos(){
    const db = await getAlbumDB();
    if (!db) return albumMemoryFallback.slice();
    return new Promise((resolve)=>{
      try{
        const tx = db.transaction(ALBUM_STORE, 'readonly');
        const idx = tx.objectStore(ALBUM_STORE).index('ts');
        const results = [];
        idx.openCursor(null,'prev').onsuccess = (e)=>{
          const cursor = e.target.result;
          if (cursor){ results.push(cursor.value); cursor.continue(); }
          else resolve(results);
        };
        tx.onerror = ()=> resolve(results);
      }catch(e){ resolve([]); }
    });
  }

  async function deletePhoto(id){
    const db = await getAlbumDB();
    if (!db){
      albumMemoryFallback = albumMemoryFallback.filter(p=>p.id!==id);
      return;
    }
    try{
      const tx = db.transaction(ALBUM_STORE, 'readwrite');
      tx.objectStore(ALBUM_STORE).delete(id);
    }catch(e){}
  }

  async function clearAlbum(){
    const db = await getAlbumDB();
    if (!db){ albumMemoryFallback = []; return; }
    try{
      const tx = db.transaction(ALBUM_STORE, 'readwrite');
      tx.objectStore(ALBUM_STORE).clear();
    }catch(e){}
  }

  const galleryGridEl = document.getElementById('galleryGrid');
  const galleryEmptyEl = document.getElementById('galleryEmpty');
  const galleryOverlay = document.getElementById('galleryOverlay');
  const photoViewOverlay = document.getElementById('photoViewOverlay');
  const photoViewImg = document.getElementById('photoViewImg');
  const photoViewCaption = document.getElementById('photoViewCaption');
  const photoViewPolaroid = document.getElementById('photoViewPolaroid');
  let currentViewedPhotoId = null;

  let galleryOrigin = 'free'; // 'free' | 'bump' | 'end' — where to return to on close

  async function openGallery(){
    state.paused = true; // freeze the sim while browsing photos, regardless of origin
    const photos = await getAllPhotos();
    const bondLine = document.getElementById('galleryBondLine');
    if (bondLine) bondLine.textContent = '🐾❤ Lv.' + bondLevel;
    galleryGridEl.innerHTML = '';
    if (photos.length === 0){
      galleryEmptyEl.style.display = 'block';
      galleryGridEl.style.display = 'none';
    } else {
      galleryEmptyEl.style.display = 'none';
      galleryGridEl.style.display = 'grid';
      photos.forEach(p=>{
        const cell = document.createElement('div');
        cell.className = 'gallery-thumb';
        const img = document.createElement('img');
        img.src = p.dataUrl;
        img.alt = '📷';
        cell.appendChild(img);
        cell.addEventListener('click', ()=> openPhotoView(p));
        galleryGridEl.appendChild(cell);
      });
    }
    galleryOverlay.classList.add('show');
  }

  function closeGallery(){
    galleryOverlay.classList.remove('show');
    if (galleryOrigin === 'bump'){
      bumpOverlay.classList.add('show');
    } else if (galleryOrigin === 'end'){
      endOverlay.classList.add('show');
    } else {
      state.paused = false;
    }
    galleryOrigin = 'free';
  }

  function openPhotoView(photo){
    currentViewedPhotoId = photo.id;
    photoViewImg.src = photo.dataUrl;
    photoViewCaption.textContent = photo.caption || '';
    galleryOverlay.classList.remove('show');
    photoViewOverlay.classList.add('show');
    photoViewPolaroid.classList.remove('show');
    requestAnimationFrame(()=>{ requestAnimationFrame(()=> photoViewPolaroid.classList.add('show')); });
  }

  document.getElementById('galleryBtn').addEventListener('click', ()=>{
    galleryOrigin = 'free';
    openGallery();
  });
  document.getElementById('galleryFromBumpBtn').addEventListener('click', ()=>{
    galleryOrigin = 'bump';
    bumpOverlay.classList.remove('show');
    openGallery();
  });
  document.getElementById('galleryFromEndBtn').addEventListener('click', ()=>{
    galleryOrigin = 'end';
    endOverlay.classList.remove('show');
    openGallery();
  });
  document.getElementById('galleryCloseBtn').addEventListener('click', closeGallery);

  // ================= Diary overlay (readable log of unlocked story chapters) =================
  const diaryOverlay = document.getElementById('diaryOverlay');
  const diaryListEl = document.getElementById('diaryList');
  const diaryEmptyEl = document.getElementById('diaryEmpty');
  let diaryWasRunning = false;

  function openDiary(){
    diaryWasRunning = state.running;
    state.paused = true;
    state.running = false;
    document.getElementById('diaryBondLevel').textContent = bondLevel;
    diaryListEl.innerHTML = '';
    const chapters = STORY_CHAPTERS.filter(c => unlockedChapters.includes(c.level));
    const asteroids = ASTEROID_CHARACTERS.filter(a => metAsteroids.includes(a.key));
    diaryEmptyEl.style.display = 'none';
    diaryListEl.style.display = 'flex';

    const addCard = (label, title, text, stage)=>{
      const card = document.createElement('div');
      card.className = 'diary-card';
      const t = document.createElement('div');
      t.className = 'dc-title';
      t.textContent = label + ' · ' + title;
      card.appendChild(t);
      if (stage){
        const s = document.createElement('div');
        s.className = 'dc-text';
        s.style.opacity = '0.62';
        s.style.fontStyle = 'italic';
        s.textContent = stage;
        card.appendChild(s);
      }
      const p = document.createElement('div');
      p.className = 'dc-text';
      p.textContent = text;
      card.appendChild(p);
      diaryListEl.appendChild(card);
      return card;
    };

    // Lifetime summary always leads — "how far have we come" is the question the
    // per-run distance counter can never answer.
    const km = (lifetime.meters/1000).toFixed(2);
    const summary = addCard('🏞️', '一起走过的路',
      `累计 ${lifetime.meters} 米（约 ${km} 公里）· 陪伴 ${lifetime.days||1} 天 · 路标 ${(lifetime.marks||[]).length} 座 · 遇见过 ${(lifetime.folk||[]).length} 位路人`);
    summary.style.borderColor = 'rgba(242,183,5,0.4)';

    if ((lifetime.marks||[]).length){
      const marks = lifetime.marks.slice().sort((a,b)=>a.meters-b.meters);
      addCard('🪧', '路标回顾',
        marks.map(m => `${m.lit?'✨':'·'} ${m.meters}m — ${m.day}（当时 Lv.${m.bond}）`).join('\n'));
    }

    addCard('📖', PROLOGUE.title.replace('序章 · ',''), PROLOGUE.text, PROLOGUE.stage);
    chapters.forEach(c => addCard('Lv.' + c.level, c.title, c.text, c.stage));
    asteroids.forEach(a => addCard('🪐', a.title, a.text));

    // The stardust counter is always shown, with every use listed whether or not
    // it is available yet — otherwise you pick up stardust and find nowhere at all
    // to spend it, with nothing explaining why.
    const dustCard = addCard('⭐', '星尘', `你现在有 ${stardust} 粒。星尘只在这里花掉。`);
    dustCard.style.borderColor = 'rgba(255,228,150,0.4)';

    const addUse = (label, cost, desc, ready, reason, onBuy)=>{
      const row = document.createElement('div');
      row.className = 'dc-text';
      row.style.marginTop = '10px';
      row.style.opacity = ready ? '1' : '0.55';
      row.textContent = `${label} · ${cost} 粒 — ${ready ? desc : reason}`;
      dustCard.appendChild(row);
      if (!ready) return;
      const btn = document.createElement('button');
      btn.className = 'bigbtn iconbtn';
      btn.style.marginTop = '8px';
      btn.innerHTML = `<span class="bi">✨</span>${label}`;
      btn.disabled = stardust < cost;
      if (btn.disabled) btn.style.opacity = '0.45';
      btn.addEventListener('click', ()=>{ if (spendStardust(cost)){ onBuy(); openDiary(); } });
      dustCard.appendChild(btn);
    };

    const unlit = (lifetime.marks||[]).filter(m => !m.lit);
    addUse('点亮路标', 5,
      `点亮 ${unlit[0] ? unlit[0].meters+'m' : ''} 那座路标，它会在回顾里一直亮着`,
      unlit.length > 0,
      (lifetime.marks||[]).length ? '所有路标都已经亮着了' : '还没走到路标（累计 1000 米时出现第一座）',
      ()=>{
        unlit[0].lit = true;
        const live = waymarks.find(w => w.meters === unlit[0].meters);
        if (live) live.lit = true;
        saveLifetime();
      });

    const lockable = UNLOCKABLE_STYLES.filter(s => !unlockedStyles.includes(s.name));
    const alreadyByBond = lockable.length && bondLevel >= BOND_UNLOCK_STYLE_AT;
    addUse('解锁相框', 8,
      `提前解锁「${lockable[0] ? lockable[0].name : ''}」这种拍照风格`,
      lockable.length > 0 && !alreadyByBond,
      alreadyByBond ? `羁绊已到 Lv.${BOND_UNLOCK_STYLE_AT}，这个风格自己解锁了` : '相框都已经解锁了',
      ()=>{ unlockedStyles.push(lockable[0].name); saveStyles(); });

    diaryOverlay.classList.add('show');
  }

  document.getElementById('diaryBtn').addEventListener('click', openDiary);
  // the counter is the obvious thing to reach for when you wonder what it's worth
  document.getElementById('dustChip').addEventListener('click', openDiary);
  document.getElementById('diaryCloseBtn').addEventListener('click', ()=>{
    diaryOverlay.classList.remove('show');
    state.paused = false;
    if (diaryWasRunning){ state.running = true; stateLabel.textContent = '💨'; }
  });

  // Icon-only double-tap confirm (avoids native confirm()'s language-dependent text)
  function armDoubleTapConfirm(btn, onConfirm){
    let armed = false;
    let timer = null;
    const originalHTML = btn.innerHTML;
    btn.addEventListener('click', ()=>{
      if (!armed){
        armed = true;
        btn.innerHTML = '<span class="bi">✅</span>确定？';
        timer = setTimeout(()=>{ armed = false; btn.innerHTML = originalHTML; }, 2600);
      } else {
        clearTimeout(timer);
        armed = false;
        btn.innerHTML = originalHTML;
        onConfirm();
      }
    });
  }

  armDoubleTapConfirm(document.getElementById('galleryClearBtn'), async ()=>{
    await clearAlbum();
    openGallery();
  });

  document.getElementById('photoViewCloseBtn').addEventListener('click', ()=>{
    photoViewOverlay.classList.remove('show');
    openGallery();
  });

  armDoubleTapConfirm(document.getElementById('photoDeleteBtn'), async ()=>{
    if (currentViewedPhotoId){ await deletePhoto(currentViewedPhotoId); }
    photoViewOverlay.classList.remove('show');
    openGallery();
  });

  function resumeFromBump(){
    bumpOverlay.classList.remove('show');
    state.foxX -= state.dir.x * 40;
    state.foxY -= state.dir.y * 40;
    state.paused = false;
    if (state.wander){
      wanderHeading += Math.PI * (0.6 + Math.random()*0.8) * (Math.random()<0.5 ? -1 : 1);
      state.running = true;
      stateLabel.textContent = '🍃';
    } else {
      state.running = false;
      stateLabel.textContent = '🐾';
    }
    if (pendingChapter){ const c = pendingChapter; pendingChapter = null; showStoryOverlay(c); }
  }
  document.getElementById('continueBtn').addEventListener('click', resumeFromBump);

  document.getElementById('endBtn').addEventListener('click', ()=>{
    bumpOverlay.classList.remove('show');
    if (pendingChapter){
      const c = pendingChapter; pendingChapter = null;
      pendingThenEnd = true;
      showStoryOverlay(c);
      return;
    }
    showEndScreen();
  });

  function showEndScreen(){
    state.paused = true;
    state.running = false;
    const meters = Math.floor(state.distance/8);
    document.getElementById('endSummary').innerHTML =
      `<span>📏 ${meters}m</span><span>💫 ${state.bumps}</span><span>🐾❤ Lv.${bondLevel}</span>`;
    endOverlay.classList.add('show');
    stateLabel.textContent = '💤';
  }

  document.getElementById('restartBtn').addEventListener('click', ()=>{
    endOverlay.classList.remove('show');
    state.foxX = randRange(-2000,2000);
    state.foxY = randRange(-2000,2000);
    carriedMeters = 0;
    lifetime.runs = (lifetime.runs||0) + 1;
    saveLifetime();
    npcs.length = 0; dustMotes.length = 0; waymarks.length = 0;
    state.lastFolkKeys = {};
    state.distance = 0; state.bumps = 0;
    state.speedMultiplier = 1; state.speedTarget = 1; state.speedVelocity = 0; state.lastSpeedCellKey = null;
    updateSpeedChip();
    bumpLabel.textContent = 0; distLabel.textContent = '0 m';
    state.paused = false; state.running = false;
    stateLabel.textContent = '🐾';
  });

  document.getElementById('startBtn').addEventListener('click', ()=>{
    introOverlay.classList.remove('show');
    screenEl.classList.add('started');
    state.started = true;
    setDir(0,1);
    state.running = true;
    stateLabel.textContent = '💨';
  });

  // ================= Input =================
  function setDir(x,y){
    state.dir.x = x; state.dir.y = y;
    if (x<0) state.facing='left';
    else if (x>0) state.facing='right';
    else if (y<0) state.facing='up';
    else state.facing='down';
  }
  function go(x,y){
    if (state.paused) return;
    if (state.wander) setWander(false);
    setDir(x,y);
    state.running = true;
    stateLabel.textContent = '💨';
  }
  function stopRun(){
    if (state.paused) return;
    if (state.wander) setWander(false);
    state.running = false;
    state.speedMultiplier = 1; state.speedTarget = 1; state.speedVelocity = 0;
    state.lastSpeedCellKey = null;
    updateSpeedChip();
    stateLabel.textContent = '🐾';
  }
  function toggleStop(){
    if (state.paused) return;
    if (state.running) stopRun();
    else { state.running = true; stateLabel.textContent = '💨'; }
  }

  // ================= Wander mode — hands-off, meandering, zero-pressure =================
  const wanderBtn = document.getElementById('wanderBtn');
  function setWander(on){
    state.wander = on;
    wanderBtn.classList.toggle('on', on);
    if (on){
      if (!state.started || state.paused) { state.wander = false; wanderBtn.classList.remove('on'); return; }
      wanderHeading = Math.atan2(state.dir.y, state.dir.x) || Math.PI/2;
      state.speedTarget = 0.55;
      state.running = true;
      stateLabel.textContent = '🍃';
    }
  }
  wanderBtn.addEventListener('click', ()=> setWander(!state.wander));

  window.addEventListener('keydown', (e)=>{
    if (!state.started) return;
    switch(e.key){
      case 'ArrowUp': case 'w': case 'W': go(0,-1); e.preventDefault(); break;
      case 'ArrowDown': case 's': case 'S': go(0,1); e.preventDefault(); break;
      case 'ArrowLeft': case 'a': case 'A': go(-1,0); e.preventDefault(); break;
      case 'ArrowRight': case 'd': case 'D': go(1,0); e.preventDefault(); break;
      case ' ': toggleStop(); e.preventDefault(); break;
    }
  });

  // ================= Tap-to-steer: tap a screen zone to run that way,
  // tap the fox (screen center) or double-tap anywhere to stop. =================
  const FOX_TAP_RADIUS = 50;
  const DOUBLE_TAP_MS = 320;
  const DOUBLE_TAP_DIST = 60;
  let lastTapTime = 0, lastTapX = 0, lastTapY = 0;

  function zoneDir(x, y){
    const dx = x - cw/2, dy = y - ch/2;
    if (Math.abs(dx) > Math.abs(dy)) return [dx > 0 ? 1 : -1, 0];
    return [0, dy > 0 ? 1 : -1];
  }

  function handleScreenTap(x, y){
    if (!state.started || state.paused) return;
    const now = performance.now();
    const dx = x - cw/2, dy = y - ch/2;
    if (Math.hypot(dx, dy) <= FOX_TAP_RADIUS){
      stopRun();
      lastTapTime = 0;
      return;
    }
    const dt = now - lastTapTime;
    const moved = Math.hypot(x - lastTapX, y - lastTapY);
    if (dt < DOUBLE_TAP_MS && moved < DOUBLE_TAP_DIST){
      stopRun();
      lastTapTime = 0;
      return;
    }
    lastTapTime = now; lastTapX = x; lastTapY = y;
    const [dxn, dyn] = zoneDir(x, y);
    go(dxn, dyn);
  }

  function screenTapAt(clientX, clientY){
    const rect = canvas.getBoundingClientRect();
    handleScreenTap(clientX - rect.left, clientY - rect.top);
  }
  if (window.PointerEvent){
    canvas.addEventListener('pointerdown', (e)=> screenTapAt(e.clientX, e.clientY));
  } else {
    canvas.addEventListener('touchstart', (e)=>{
      const t = e.changedTouches[0];
      if (t) screenTapAt(t.clientX, t.clientY);
    }, {passive:true});
    canvas.addEventListener('mousedown', (e)=> screenTapAt(e.clientX, e.clientY));
  }


  loadBond();
  loadChapters();
  loadAsteroids();
  loadLifetime();
})();
