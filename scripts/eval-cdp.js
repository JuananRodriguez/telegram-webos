const ws = new WebSocket(process.argv[2]);
ws.onopen = () => ws.send(JSON.stringify({id: 1, method: "Runtime.evaluate", params: {expression: process.argv[3], returnByValue: true}}));
ws.onmessage = (e) => { console.log(e.data); ws.close(); };
ws.onerror = (e) => { console.error(e.message || "ws error"); process.exit(1); };
