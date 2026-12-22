const ws = new WebSocket(process.argv[2]);
let step = 0;
ws.onopen = () => {
  ws.send(JSON.stringify({id: 1, method: "Runtime.evaluate", params: {expression: "document.getElementById('start').click(); 'clicked'", returnByValue: true}}));
  setTimeout(() => {
    ws.send(JSON.stringify({id: 2, method: "Runtime.evaluate", params: {expression: "JSON.stringify({status:document.getElementById('status').textContent,link:document.getElementById('link').textContent})", returnByValue: true}}));
  }, 8000);
};
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id === 1) console.log('CLICK:', JSON.stringify(msg.result));
  if (msg.id === 2) {
    console.log('STATE:', msg.result && msg.result.result && msg.result.result.value);
    ws.close();
  }
};
ws.onerror = (e) => { console.error(e.message || "ws error"); process.exit(1); };
