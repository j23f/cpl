// net.js — 基于公共 MQTT(WSS) 的轻量联机层
// 房主(创建房间者)权威模拟；客人只发操作、收状态。
(function (global) {
  const BROKERS = [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt'
  ];
  let client = null, base = '', isHost = false, handlers = {}, brokerIdx = 0, everConnected = false;
  let myId = Math.random().toString(36).slice(2, 8);
  let presence = {};       // id -> 最近心跳时间(ms)
  let count = 1;

  function setCount() {
    const now = Date.now();
    let c = 0;
    for (const k in presence) { if (now - presence[k] < 3000) c++; }
    count = c;
    if (handlers.onPresence) handlers.onPresence(count);
  }

  function doConnect() {
    if (typeof global.mqtt === 'undefined') {
      if (handlers.onError) handlers.onError('mqtt 库未加载');
      return;
    }
    const url = BROKERS[brokerIdx % BROKERS.length];
    client = global.mqtt.connect(url, {
      clientId: 'tank_' + Math.random().toString(16).slice(2, 10),
      clean: true, reconnectPeriod: 1500, connectTimeout: 8000
    });
    client.on('connect', () => {
      everConnected = true;
      presence[myId] = Date.now();
      client.subscribe(base + '/#', { qos: 0 });
      if (handlers.onConnect) handlers.onConnect();
    });
    client.on('message', (topic, payload) => {
      try {
        const t = topic.slice(base.length + 1); // 去掉 "tankbattle/room/"
        if (t === 'presence') {
          const m = JSON.parse(payload.toString());
          presence[m.id] = Date.now();
          setCount();
        } else if (t === 'cmd') {
          const m = JSON.parse(payload.toString());
          if (m.type === 'start' && handlers.onStart) handlers.onStart();
        } else if (t === 'in/2') {
          if (handlers.onInput) handlers.onInput(JSON.parse(payload.toString()));
        } else if (t === 'state') {
          if (handlers.onState) handlers.onState(JSON.parse(payload.toString()));
        }
      } catch (e) { /* 忽略坏消息 */ }
    });
    client.on('error', () => {
      if (!everConnected) { brokerIdx++; if (client) client.end(true); doConnect(); }
    });
    client.on('close', () => { /* 库会自动重连 */ });
  }

  const Net = {
    init(opts) {
      isHost = opts.isHost;
      base = 'tankbattle/' + opts.room;
      handlers = opts;
      presence[myId] = Date.now();
      doConnect();
      setInterval(() => {
        if (client && client.connected) {
          presence[myId] = Date.now();
          client.publish(base + '/presence', JSON.stringify({ id: myId, t: Date.now() }), { qos: 0 });
          setCount();
        }
      }, 1000);
      setInterval(setCount, 1000);
    },
    sendInput(inp) { if (client && client.connected) client.publish(base + '/in/2', JSON.stringify(inp), { qos: 0 }); },
    sendStart() { if (client && client.connected) client.publish(base + '/cmd', JSON.stringify({ type: 'start' }), { qos: 0 }); },
    publishState(st) { if (client && client.connected) client.publish(base + '/state', JSON.stringify(st), { qos: 0 }); },
    get count() { return count; }
  };
  global.Net = Net;
})(window);
