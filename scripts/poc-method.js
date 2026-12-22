const ws = new WebSocket(process.argv[2]);
const method = process.argv[3];
const expr = "(function(){window.__r='pending';webOS.service.request('luna://com.juanan.tdlibpoc.service',{method:'" + method + "',parameters:{},onSuccess:function(d){window.__r='ok '+JSON.stringify(d);},onFailure:function(e){window.__r='fail '+JSON.stringify(e);}});return 'called';})()";
ws.onopen = () => {
  ws.send(JSON.stringify({id: 1, method: "Runtime.evaluate", params: {expression: expr, returnByValue: true}}));
  setTimeout(() => ws.send(JSON.stringify({id: 2, method: "Runtime.evaluate", params: {expression: "window.__r", returnByValue: true}})), 3000);
};
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id === 2) { console.log(msg.result && msg.result.result && msg.result.result.value); ws.close(); }
};
ws.onerror = (e) => { console.error(e.message || "ws error"); process.exit(1); };
