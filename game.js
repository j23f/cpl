// game.js — 坦克大战：物理模拟 + 渲染 + 手机操控
(function () {
  if (typeof mqtt === 'undefined' && typeof Net === 'undefined') {
    document.getElementById('overlay').innerHTML =
      '<div class="card"><h2>通信库加载失败</h2><p>请检查网络后刷新页面</p></div>';
    return;
  }

  // ---------- 配置 ----------
  const WORLD = 1000, WALL_T = 20, CAR_R = 16, BALL_R = 6;
  const CAR_MAX_SPEED = 180, CAR_ACCEL = 420, CAR_TURN = 2.7;
  const BALL_SPEED = 360, MAX_HITS = 5, STEP = 1 / 60;

  // 围墙：外框 + 内部复杂地形
  const WALLS = [
    { x: 0, y: 0, w: WORLD, h: WALL_T },
    { x: 0, y: WORLD - WALL_T, w: WORLD, h: WALL_T },
    { x: 0, y: 0, w: WALL_T, h: WORLD },
    { x: WORLD - WALL_T, y: 0, w: WALL_T, h: WORLD },
    { x: 220, y: 160, w: 50, h: 320 },
    { x: 730, y: 520, w: 50, h: 320 },
    { x: 330, y: 470, w: 340, h: 50 },
    { x: 430, y: 200, w: 140, h: 140 },
    { x: 160, y: 660, w: 200, h: 50 },
    { x: 640, y: 160, w: 200, h: 50 }
  ];

  const canvas = document.getElementById('cv');
  const ctx = canvas.getContext('2d');
  let scale = 1, DPR = Math.min(window.devicePixelRatio || 1, 2);

  function resize() {
    const size = Math.min(window.innerWidth, window.innerHeight);
    canvas.style.width = size + 'px';
    canvas.style.height = size + 'px';
    canvas.width = Math.round(size * DPR);
    canvas.height = Math.round(size * DPR);
    scale = canvas.width / WORLD;
  }
  window.addEventListener('resize', resize);
  resize();

  // ---------- 房间与身份 ----------
  const params = new URLSearchParams(location.search);
  let room = params.get('room');
  let isHost = !room;
  let started = false;

  // ---------- 游戏状态 ----------
  let phase = 'waiting'; // waiting | playing | over
  let cars = [
    { x: 0, y: 0, angle: 0, speed: 0, hits: 0 },
    { x: 0, y: 0, angle: Math.PI, speed: 0, hits: 0 }
  ];
  let balls = [];
  let winner = null;
  let lastFire = [0, 0];
  let guestInput = { forward: false, backward: false, steer: 0, fireId: 0 };
  let myInput = { forward: false, backward: false, steer: 0, fireId: 0 };
  let onlineCount = 1;

  // 客人端插值
  let rPrev = null, rCurr = null, rTime = 0;

  // ---------- 物理 ----------
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function resolveCar(c) {
    for (let it = 0; it < 2; it++) {
      for (const w of WALLS) {
        const cx = clamp(c.x, w.x, w.x + w.w), cy = clamp(c.y, w.y, w.y + w.h);
        let dx = c.x - cx, dy = c.y - cy, d2 = dx * dx + dy * dy;
        if (d2 < CAR_R * CAR_R) {
          let d = Math.sqrt(d2), nx, ny;
          if (d > 0.0001) { nx = dx / d; ny = dy / d; }
          else {
            const l = c.x - w.x, r = (w.x + w.w) - c.x, t = c.y - w.y, b = (w.y + w.h) - c.y, m = Math.min(l, r, t, b);
            if (m === l) { nx = -1; ny = 0; } else if (m === r) { nx = 1; ny = 0; }
            else if (m === t) { nx = 0; ny = -1; } else { nx = 0; ny = 1; }
            d = 0;
          }
          const push = CAR_R - d + 0.5;
          c.x += nx * push; c.y += ny * push;
        }
      }
    }
    c.x = clamp(c.x, CAR_R, WORLD - CAR_R);
    c.y = clamp(c.y, CAR_R, WORLD - CAR_R);
  }

  function moveCar(c, input, dt) {
    const a = input.forward ? CAR_ACCEL : (input.backward ? -CAR_ACCEL * 0.7 : 0);
    c.speed += a * dt;
    if (!input.forward && !input.backward) c.speed *= Math.pow(0.05, dt);
    c.speed = clamp(c.speed, -CAR_MAX_SPEED * 0.6, CAR_MAX_SPEED);
    c.angle += input.steer * CAR_TURN * dt;
    c.x += Math.cos(c.angle) * c.speed * dt;
    c.y += Math.sin(c.angle) * c.speed * dt;
    resolveCar(c);
  }

  function tryFire(idx, input) {
    if (input.fireId > lastFire[idx]) {
      lastFire[idx] = input.fireId;
      const c = cars[idx];
      balls.push({
        x: c.x + Math.cos(c.angle) * (CAR_R + BALL_R + 4),
        y: c.y + Math.sin(c.angle) * (CAR_R + BALL_R + 4),
        vx: Math.cos(c.angle) * BALL_SPEED,
        vy: Math.sin(c.angle) * BALL_SPEED,
        bounces: 0, owner: idx, dead: false
      });
    }
  }

  function ballWall(b) {
    for (const w of WALLS) {
      const cx = clamp(b.x, w.x, w.x + w.w), cy = clamp(b.y, w.y, w.y + w.h);
      let dx = b.x - cx, dy = b.y - cy, d2 = dx * dx + dy * dy;
      if (d2 < BALL_R * BALL_R) {
        let d = Math.sqrt(d2), nx, ny;
        if (d > 0.0001) { nx = dx / d; ny = dy / d; }
        else {
          const l = b.x - w.x, r = (w.x + w.w) - b.x, t = b.y - w.y, bo = (w.y + w.h) - b.y, m = Math.min(l, r, t, bo);
          if (m === l) { nx = -1; ny = 0; } else if (m === r) { nx = 1; ny = 0; }
          else if (m === t) { nx = 0; ny = -1; } else { nx = 0; ny = 1; }
          d = 0;
        }
        const vdot = b.vx * nx + b.vy * ny;
        b.vx -= 2 * vdot * nx; b.vy -= 2 * vdot * ny;
        const push = BALL_R - d + 0.5;
        b.x += nx * push; b.y += ny * push;
        b.bounces++;
        if (b.bounces >= 3) b.dead = true; // 最多三次反弹后消失
        return;
      }
    }
  }

  function updateBalls(dt) {
    for (const b of balls) {
      b.x += b.vx * dt; b.y += b.vy * dt;
      ballWall(b);
      if (b.dead) continue;
      for (let i = 0; i < 2; i++) {
        if (i === b.owner) continue; // 不误伤自己
        const c = cars[i], dx = b.x - c.x, dy = b.y - c.y;
        if (dx * dx + dy * dy < (CAR_R + BALL_R) * (CAR_R + BALL_R)) {
          c.hits++; b.dead = true;
          if (c.hits >= MAX_HITS) { phase = 'over'; winner = b.owner; }
          break;
        }
      }
    }
    balls = balls.filter(b => !b.dead);
  }

  function pickSpawns() {
    const cand = [
      { x: 70, y: 70 }, { x: WORLD - 70, y: 70 },
      { x: 70, y: WORLD - 70 }, { x: WORLD - 70, y: WORLD - 70 }
    ];
    let best = [0, 1], bestD = -1;
    for (let i = 0; i < cand.length; i++)
      for (let j = i + 1; j < cand.length; j++) {
        const dx = cand[i].x - cand[j].x, dy = cand[i].y - cand[j].y, d = dx * dx + dy * dy;
        if (d > bestD) { bestD = d; best = [i, j]; }
      }
    return [cand[best[0]], cand[best[1]]];
  }

  function startGame() {
    const sp = pickSpawns();
    cars = [
      { x: sp[0].x, y: sp[0].y, angle: 0, speed: 0, hits: 0 },
      { x: sp[1].x, y: sp[1].y, angle: Math.PI, speed: 0, hits: 0 }
    ];
    balls = []; winner = null; lastFire = [0, 0]; phase = 'playing';
    updateOverlay();
  }

  // ---------- 大厅 / 联机 ----------
  function startNet() {
    if (started) return; started = true;
    Net.init({
      room: room,
      isHost: isHost,
      onPresence: (c) => { onlineCount = c; document.getElementById('online').textContent = '在线: ' + c; updateOverlay(); },
      onConnect: () => {},
      onStart: isHost ? () => { if (onlineCount >= 2 && phase !== 'playing') startGame(); } : undefined,
      onInput: isHost ? (m) => { guestInput = m; } : undefined,
      onState: isHost ? undefined : (s) => {
        rPrev = rCurr || s; rCurr = s; rTime = performance.now();
        phase = s.phase; winner = s.winner;
        updateOverlay();
      }
    });
    if (!isHost) setInterval(() => Net.sendInput(myInput), 33);
    updateOverlay();
  }

  function showLobby() {
    overlay.style.display = 'flex';
    overlay.innerHTML =
      '<div class="card"><h2>坦克大战 · 双人对战</h2>' +
      '<p>创建房间后把房间号发给好友；或在下方输入好友的房间号加入。</p>' +
      '<button id="createBtn">创建房间</button>' +
      '<div style="margin-top:14px"><input id="roomInput" placeholder="输入房间号" ' +
      'style="width:58%;padding:8px;border-radius:8px;border:0;font-size:14px"> ' +
      '<button id="joinBtn" style="padding:9px 14px;font-size:15px;border:0;border-radius:8px;background:#2196f3;color:#fff">加入</button></div></div>';
    document.getElementById('createBtn').onclick = () => {
      room = Math.random().toString(36).slice(2, 8);
      isHost = true; startNet();
    };
    document.getElementById('joinBtn').onclick = () => {
      const v = document.getElementById('roomInput').value.trim();
      if (!v) return;
      room = v; isHost = false; startNet();
    };
  }

  if (room) startNet(); else showLobby();

  // 房主模拟主循环
  let acc = 0, lastPublish = 0, lastT = performance.now();
  function frame(now) {
    const dt = Math.min((now - lastT) / 1000, 0.05); lastT = now;
    if (isHost && started) {
      if (phase === 'playing') {
        acc += dt;
        while (acc >= STEP) {
          moveCar(cars[0], myInput, STEP);
          moveCar(cars[1], guestInput, STEP);
          tryFire(0, myInput);
          tryFire(1, guestInput);
          updateBalls(STEP);
          acc -= STEP;
        }
        if (now - lastPublish > 33) {
          lastPublish = now;
          Net.publishState({
            cars: cars.map(c => ({ x: c.x, y: c.y, angle: c.angle, hits: c.hits })),
            balls: balls.map(b => ({ x: b.x, y: b.y, owner: b.owner })),
            phase, winner, online: onlineCount
          });
        }
      }
      if (onlineCount < 2 && phase !== 'waiting') { phase = 'waiting'; balls = []; updateOverlay(); }
    }
    render(now);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // ---------- 渲染 ----------
  function render(now) {
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.fillStyle = '#2e7d32'; ctx.fillRect(0, 0, WORLD, WORLD);
    ctx.strokeStyle = 'rgba(255,255,255,0.06)'; ctx.lineWidth = 2;
    for (let i = 0; i <= WORLD; i += 100) {
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, WORLD); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(WORLD, i); ctx.stroke();
    }
    ctx.fillStyle = '#5d4037';
    for (const w of WALLS) ctx.fillRect(w.x, w.y, w.w, w.h);
    ctx.strokeStyle = '#3e2723'; ctx.lineWidth = 2;
    for (const w of WALLS) ctx.strokeRect(w.x, w.y, w.w, w.h);

    let viewCars = cars, viewBalls = balls;
    if (!isHost && rCurr) {
      const a = clamp((now - rTime) / 33, 0, 1);
      viewCars = rCurr.cars.map((c, i) => {
        const p = rPrev ? rPrev.cars[i] : c;
        return { x: p.x + (c.x - p.x) * a, y: p.y + (c.y - p.y) * a, angle: c.angle, hits: c.hits };
      });
      viewBalls = rCurr.balls;
    }

    ctx.fillStyle = '#ffeb3b';
    for (const b of viewBalls) { ctx.beginPath(); ctx.arc(b.x, b.y, BALL_R, 0, 7); ctx.fill(); }

    const colors = ['#2196f3', '#ff5722'];
    for (let i = 0; i < 2; i++) {
      const c = viewCars[i]; if (!c) continue;
      ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(c.angle);
      ctx.fillStyle = colors[i];
      ctx.beginPath();
      ctx.moveTo(CAR_R, 0);
      ctx.lineTo(-CAR_R * 0.8, -CAR_R * 0.8);
      ctx.lineTo(-CAR_R * 0.4, 0);
      ctx.lineTo(-CAR_R * 0.8, CAR_R * 0.8);
      ctx.closePath(); ctx.fill();
      ctx.restore();
      ctx.fillStyle = '#fff'; ctx.font = '20px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('P' + (i + 1) + ' ' + (MAX_HITS - (c.hits || 0)), c.x, c.y - CAR_R - 8);
    }
  }

  // ---------- HUD / 覆盖层 ----------
  const overlay = document.getElementById('overlay');
  function updateOverlay() {
    if (phase === 'playing') { overlay.style.display = 'none'; return; }
    overlay.style.display = 'flex';
    if (phase === 'over') {
      const wp = winner === 0 ? '玩家1 (蓝)' : '玩家2 (橙)';
      overlay.innerHTML = '<div class="card"><h2>' + wp + ' 获胜!</h2><button id="again">再来一局</button></div>';
      document.getElementById('again').onclick = () => Net.sendStart();
      return;
    }
    if (onlineCount >= 2) {
      overlay.innerHTML = '<div class="card"><h2>两名玩家已就位</h2><button id="startBtn">开始游戏</button></div>';
      document.getElementById('startBtn').onclick = () => Net.sendStart();
    } else {
      let html = '<div class="card"><h2>请等待…</h2><p>在线玩家: ' + onlineCount + ' / 2</p>';
      if (isHost) {
        const link = location.origin + location.pathname + '?room=' + room;
        const useLink = location.protocol === 'http:' || location.protocol === 'https:';
        html += '<p>你的房间号: <b style="font-size:22px;color:#ffeb3b">' + room + '</b></p>';
        if (useLink) {
          html += '<p>分享链接给好友（自动加入）:</p>';
          html += '<input id="link" value="' + link + '" readonly style="width:100%;margin-top:6px;padding:8px;border-radius:8px;border:0;font-size:12px">';
          html += '<button id="copyLink">复制链接</button>';
        } else {
          html += '<p>把房间号发给好友，对方选“加入”并输入。</p><button id="copy">复制房间号</button>';
        }
      } else {
        html += '<p>已加入房间: <b>' + room + '</b>，等待房主开始…</p>';
      }
      html += '</div>';
      overlay.innerHTML = html;
      if (isHost) {
        const cpL = document.getElementById('copyLink');
        if (cpL) cpL.onclick = () => { if (navigator.clipboard) navigator.clipboard.writeText(link); cpL.textContent = '已复制'; };
        const cp = document.getElementById('copy');
        if (cp) cp.onclick = () => { if (navigator.clipboard) navigator.clipboard.writeText(room); cp.textContent = '已复制'; };
      }
    }
  }
  updateOverlay();

  // ---------- 操控 ----------
  const joy = document.getElementById('joystick'), knob = document.getElementById('knob');
  let joyId = null;
  function joyMove(e) {
    const r = joy.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const t = e.touches ? e.touches[0] : e;
    const dx = t.clientX - cx, dy = t.clientY - cy;
    const max = r.width / 2;
    const d = Math.min(Math.hypot(dx, dy), max);
    const ang = Math.atan2(dy, dx);
    knob.style.left = (max + Math.cos(ang) * d - knob.offsetWidth / 2) + 'px';
    knob.style.top = (max + Math.sin(ang) * d - knob.offsetWidth / 2) + 'px';
    myInput.steer = clamp(dx / max, -1, 1);
  }
  function joyEnd() { knob.style.left = ''; knob.style.top = ''; myInput.steer = 0; }

  joy.addEventListener('touchstart', e => { e.preventDefault(); joyMove(e); }, { passive: false });
  joy.addEventListener('touchmove', e => { e.preventDefault(); joyMove(e); }, { passive: false });
  joy.addEventListener('touchend', e => { e.preventDefault(); joyEnd(); }, { passive: false });
  joy.addEventListener('mousedown', e => { joyId = 1; joyMove(e); });
  window.addEventListener('mousemove', e => { if (joyId !== null) joyMove(e); });
  window.addEventListener('mouseup', () => { if (joyId !== null) { joyId = null; joyEnd(); } });

  function bindHold(id, key) {
    const el = document.getElementById(id);
    const on = e => { e.preventDefault(); myInput[key] = true; };
    const off = e => { e.preventDefault(); myInput[key] = false; };
    el.addEventListener('touchstart', on, { passive: false });
    el.addEventListener('touchend', off, { passive: false });
    el.addEventListener('mousedown', on);
    el.addEventListener('mouseup', off);
    el.addEventListener('mouseleave', off);
  }
  bindHold('fwd', 'forward');
  bindHold('back', 'backward');

  document.getElementById('fire').addEventListener('touchstart', e => { e.preventDefault(); myInput.fireId++; }, { passive: false });
  document.getElementById('fire').addEventListener('mousedown', e => { e.preventDefault(); myInput.fireId++; });
})();
