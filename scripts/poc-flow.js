const ws = new WebSocket(process.argv[2]);
const call = (id, method) => JSON.stringify({id: id, method: "Runtime.evaluate", params: {expression: "(function(){window.__r='pending';webOS.service.request('luna://com.juanan.tdlibpoc.service',{method:'" + method + "',parameters:{},onSuccess:function(d){window.__r='ok '+JSON.stringify(d);},onFailure:function(e){window.__r='fail '+JSON.stringify(e);}});return 'called';})()", returnByValue: true}});
ws.onopen = () => {
  ws.send(call(1, 'start'));
  setTimeout(() => ws.send(JSON.stringify({id: 2, method: "Runtime.evaluate", params: {expression: "window.__r", returnByValue: true}})), 2000);
  setTimeout(() => ws.send(call(3, 'getState')), 10000);
  setTimeout(() => ws.send(JSON.stringify({id: 4, method: "Runtime.evaluate", params: {expression: "window.__r", returnByValue: true}})), 12000);
};
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id === 2 || msg.id === 4) {
    console.log('RESULT:', msg.result && msg.result.result && msg.result.result.value);
    if (msg.id === 4) ws.close();
  }
};
ws.onerror = (e) => { console.error(e.message || "ws error"); process.exit(1); };
